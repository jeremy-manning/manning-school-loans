-- ============================================================================
-- 02 — email alerts for the school-loan tracker. Run after 01.
--
--   * Both parents get an email when a borrower requests money, reports a
--     payment, or sets up, changes or removes a payment plan.
--   * The borrower gets an email when a parent approves or rejects their
--     entry, or removes one that had been approved, with the new balance.
--
-- Emails go out through Resend's API, called from the database with pg_net.
-- Two things are deliberately NOT in this file:
--   * the Resend API key — add it in the Supabase dashboard under
--     Integrations > Vault as a secret named  resend_api_key
--   * the site address and sender email — they are loaded by the generated,
--     uncommitted 03_seed.sql (see make_seed.py)
-- Until both exist, alerts are skipped quietly. A failed or skipped email
-- never blocks saving or approving anything.
--
-- Safe to run again.
-- ============================================================================


-- 1. SETTINGS -----------------------------------------------------------------

create table if not exists loans.email_settings (
  id            int primary key default 1 check (id = 1),
  site_url      text not null,
  sender_email  text not null,
  sender_name   text not null default 'Family School Loans'
);
alter table loans.email_settings enable row level security;   -- no policies, no grants: not reachable from the page
revoke all on loans.email_settings from public, anon, authenticated;


-- 2. LETS THE DATABASE MAKE WEB REQUESTS -----------------------------------------
do $$
begin
  if not exists (select 1 from pg_namespace where nspname = 'net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;


-- 3. HELPERS ------------------------------------------------------------------

create or replace function loans.html_escape(t text)
returns text language sql immutable set search_path = loans, pg_temp as $$
  select replace(replace(replace(replace(coalesce(t, ''), '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;')
$$;

create or replace function loans.term_label(t text)
returns text language sql immutable set search_path = loans, pg_temp as $$
  select case when split_part(t, '-', 2) = 'FA' then 'Fall ' else 'Spring ' end || split_part(t, '-', 1)
$$;

create or replace function loans.money(n numeric)
returns text language sql immutable set search_path = loans, pg_temp as $$
  select to_char(n, 'FM$999,999,990.00')
$$;

-- Sends one email through Resend. Only the database itself can call this.
create or replace function loans.send_email(to_emails text[], subject text, body_html text)
returns void language plpgsql security definer set search_path = loans, pg_temp as $$
declare
  api_key text;
  s       loans.email_settings;
begin
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'resend_api_key';
  select * into s from loans.email_settings where id = 1;
  if api_key is null or s.sender_email is null or coalesce(array_length(to_emails, 1), 0) = 0 then
    return;
  end if;

  perform net.http_post(
    url     := 'https://api.resend.com/emails',
    headers := jsonb_build_object('Authorization', 'Bearer ' || api_key, 'Content-Type', 'application/json'),
    body    := jsonb_build_object(
      'from',    s.sender_name || ' <' || s.sender_email || '>',
      'to',      to_jsonb(to_emails),
      'subject', subject,
      'html',    '<div style="font-family:Arial,sans-serif;font-size:15px;color:#1f2a27">' || body_html ||
                     '<p><a href="' || loans.html_escape(s.site_url) || '">Open the loan tracker</a></p></div>'
    ),
    timeout_milliseconds := 5000   -- pg_net's default is 2 seconds
  );
end $$;

create or replace function loans.balance_of(b uuid)
returns numeric language sql stable security definer set search_path = loans, pg_temp as $$
  select coalesce(sum(case when kind = 'draw' then amount else -amount end), 0)
    from loans.transactions where borrower_id = b and status = 'approved'
$$;


-- 4. THE ALERTS ---------------------------------------------------------------

create or replace function loans.notify_loan_activity()
returns trigger language plpgsql security definer set search_path = loans, pg_temp as $$
declare
  b        loans.borrowers;
  parent_emails text[];
  amt      text := loans.money(new.amount);
  note     text := loans.html_escape(new.note);
  hello    text;
  bal_line text;
begin
  select * into b from loans.borrowers where id = new.borrower_id;
  hello := '<p>Hi ' || loans.html_escape(b.name) || ',</p>';

  -- A borrower asked for money or reported a payment -> tell the parents.
  if tg_op = 'INSERT' and new.status = 'pending' then
    select array_agg(email) into parent_emails from loans.parents;
    if new.kind = 'draw' then
      perform loans.send_email(parent_emails,
        b.name || ' is asking for ' || amt,
        '<p><b>' || loans.html_escape(b.name) || '</b> asked for <b>' || amt || '</b> for ' || loans.term_label(new.term) || '.</p>' ||
        case when note <> '' then '<p>What it''s for: ' || note || '</p>' else '' end ||
        '<p>It''s waiting for you to approve or reject it.</p>');
    elsif new.kind = 'payment' then
      perform loans.send_email(parent_emails,
        b.name || ' reported a ' || amt || ' payment',
        '<p><b>' || loans.html_escape(b.name) || '</b> says they paid you <b>' || amt || '</b> on ' ||
        to_char(new.txn_date, 'FMMonth FMDD, YYYY') || '.</p>' ||
        case when note <> '' then '<p>How: ' || note || '</p>' else '' end ||
        '<p>Please confirm once you''ve received it.</p>');
    end if;

  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    bal_line := '<p>Your balance is now <b>' || loans.money(loans.balance_of(new.borrower_id)) || '</b>.</p>';

    -- A parent approved or rejected something the borrower entered -> tell the borrower.
    if old.status = 'pending' and new.status = 'approved' then
      perform loans.send_email(array[b.email],
        case when new.kind = 'draw' then 'Approved: your ' || amt || ' request'
             else 'Confirmed: your ' || amt || ' payment' end,
        hello ||
        case when new.kind = 'draw'
             then '<p>Your request for <b>' || amt || '</b> for ' || loans.term_label(new.term) || ' was approved.</p>'
             else '<p>Your payment of <b>' || amt || '</b> was received. Thank you!</p>' end ||
        bal_line);
    elsif old.status = 'pending' and new.status = 'rejected' then
      perform loans.send_email(array[b.email],
        case when new.kind = 'draw' then 'Not approved: your ' || amt || ' request'
             else 'Not confirmed: your ' || amt || ' payment' end,
        hello ||
        case when new.kind = 'draw'
             then '<p>Your request for <b>' || amt || '</b> for ' || loans.term_label(new.term) || ' wasn''t approved. Talk to Mom or Dad if you have questions.</p>'
             else '<p>Your payment of <b>' || amt || '</b> couldn''t be confirmed. Talk to Mom or Dad if you think that''s a mistake.</p>' end);

    -- A parent removed an entry that had counted -> tell the borrower.
    elsif old.status = 'approved' and new.status = 'voided' then
      perform loans.send_email(array[b.email],
        'Removed: a ' || amt || ' entry on your loan',
        hello ||
        '<p>Mom or Dad removed this entry from your loan: <b>' ||
        case new.kind when 'draw' then 'money taken' when 'payment' then 'payment' else 'balance reduction' end ||
        ' of ' || amt || '</b>, dated ' || to_char(new.txn_date, 'FMMonth FMDD, YYYY') || '.</p>' ||
        bal_line);
    end if;
  end if;

  return new;
exception when others then
  -- Never let an email problem block saving or approving.
  raise warning 'Loan email alert failed: %', sqlerrm;
  return new;
end $$;

drop trigger if exists notify_loan_activity on loans.transactions;
create trigger notify_loan_activity
  after insert or update on loans.transactions
  for each row execute function loans.notify_loan_activity();


-- 5. PAYMENT PLAN ALERTS --------------------------------------------------------

create or replace function loans.notify_plan_change()
returns trigger language plpgsql security definer set search_path = loans, pg_temp as $$
declare
  r             loans.payment_plans;
  b             loans.borrowers;
  parent_emails text[];
  summary       text;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  if loans.is_parent() then
    return r;   -- only alert when a borrower makes the change
  end if;
  select * into b from loans.borrowers where id = r.borrower_id;
  select array_agg(email) into parent_emails from loans.parents;

  if tg_op = 'DELETE' then
    perform loans.send_email(parent_emails, b.name || ' removed their payment plan',
      '<p><b>' || loans.html_escape(b.name) || '</b> removed their payment plan.</p>');
  else
    summary := case when r.mode = 'amount'
      then loans.money(r.monthly_amount) || ' a month'
      else 'paid off by ' || to_char(r.end_date, 'FMMonth YYYY') end;
    perform loans.send_email(parent_emails,
      b.name || case when tg_op = 'INSERT' then ' set up a payment plan' else ' changed their payment plan' end,
      '<p><b>' || loans.html_escape(b.name) || '</b> ' ||
      case when tg_op = 'INSERT' then 'set up' else 'changed' end || ' their payment plan: <b>' || summary ||
      '</b>, with the first payment on ' || to_char(r.first_due, 'FMMonth FMDD, YYYY') || '.</p>');
  end if;
  return r;
exception when others then
  raise warning 'Plan email alert failed: %', sqlerrm;
  return r;
end $$;

drop trigger if exists notify_plan_change on loans.payment_plans;
create trigger notify_plan_change
  after insert or update or delete on loans.payment_plans
  for each row execute function loans.notify_plan_change();


-- 6. LOCK THE NEW FUNCTIONS DOWN --------------------------------------------------
-- None of these are for the page to call.
revoke all on function loans.send_email(text[], text, text), loans.balance_of(uuid),
                       loans.html_escape(text), loans.term_label(text), loans.money(numeric),
                       loans.notify_loan_activity(), loans.notify_plan_change()
  from public, anon, authenticated;
