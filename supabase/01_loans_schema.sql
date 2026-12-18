-- ============================================================================
-- 01 — `loans` schema for the family school-loan tracker.
--
-- Lives in the shared Supabase project next to `bills` and `home`, in its own
-- schema. Same access model as those two: nothing is granted to anon at all,
-- and every policy keys off the signed-in user's email.
--
--   * Parents (loans.parents) see and manage everything.
--   * Each borrower sees only their own rows.
--   * Borrowers can only request money or report a payment, and those always
--     start as "pending" until a parent approves them.
--   * Money requests must be for a Fall or Spring semester, no later than
--     graduation and (for borrowers) not one that has already ended, and a semester's requests (pending + approved) cannot go
--     over that borrower's limit.
--   * Nothing is ever silently erased: parents "void" an entry instead of
--     deleting it, and every change is copied to loans.transactions_history.
--
-- Safe to run again; it keeps existing data. No email addresses or names are
-- in this file — the family is loaded from the generated, uncommitted
-- 03_seed.sql (see make_seed.py).
-- ============================================================================

create schema if not exists loans;


-- 1. TABLES ------------------------------------------------------------------

create table if not exists loans.parents (
  email text primary key
);

create table if not exists loans.borrowers (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  email         text not null unique,
  grad_term     text not null check (grad_term ~ '^[0-9]{4}-(SP|FA)$'),   -- '2028-SP' = Spring 2028
  semester_cap  numeric(10,2) not null default 5000
);

-- kind:   draw = money borrowed, payment = money paid back,
--         adjustment = balance lowered by a parent
-- status: pending  = entered by a borrower, waiting for a parent
--         approved = counts toward the balance
--         rejected = a parent said no to a pending entry
--         voided   = a parent removed an entry that had been approved
create table if not exists loans.transactions (
  id           uuid primary key default gen_random_uuid(),
  borrower_id  uuid not null references loans.borrowers(id) on delete cascade,
  kind         text not null check (kind in ('draw','payment','adjustment')),
  amount       numeric(10,2) not null check (amount > 0),
  term         text,                                -- semester, draws only
  txn_date     date not null default current_date,
  note         text check (note is null or length(note) <= 500),
  status       text not null default 'pending'
               check (status in ('pending','approved','rejected','voided')),
  created_by   text,
  created_at   timestamptz not null default now(),
  reviewed_by  text,
  reviewed_at  timestamptz
);

create index if not exists transactions_borrower_idx on loans.transactions (borrower_id);

-- Every insert, change and removal, kept. Written by an AFTER trigger so it
-- only records rows that were really written.
create table if not exists loans.transactions_history (
  history_id  bigserial primary key,
  txn_id      uuid not null,
  borrower_id uuid not null,
  op          text not null,                        -- INSERT / UPDATE / DELETE
  row_data    jsonb not null,
  changed_by  text,
  changed_at  timestamptz not null default now()
);

create index if not exists transactions_history_txn_idx on loans.transactions_history (txn_id);

-- One payment plan per borrower. The page works out the schedule from the
-- balance and the payments made since the plan was saved.
create table if not exists loans.payment_plans (
  borrower_id     uuid primary key references loans.borrowers(id) on delete cascade,
  mode            text not null check (mode in ('amount','by_date')),
  monthly_amount  numeric(10,2) check (monthly_amount > 0),   -- 'amount': this much each month
  end_date        date,                                        -- 'by_date': last payment date
  first_due       date not null,                               -- first payment; repeats monthly on this day
  updated_by      text,
  updated_at      timestamptz not null default now(),
  check ((mode = 'amount' and monthly_amount is not null) or
         (mode = 'by_date' and end_date is not null and end_date >= first_due))
);


-- 2. HELPER FUNCTIONS --------------------------------------------------------

-- The signed-in user's email, or NULL when nobody is signed in. Guards the
-- empty string BEFORE casting to jsonb, so a missing claim denies cleanly
-- instead of raising.
create or replace function loans.current_email()
returns text language sql stable set search_path = loans, pg_temp as $$
  select lower(nullif(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email',
    ''))
$$;

-- SECURITY DEFINER so policies can consult these tables without the tables'
-- own row security getting in the way.
create or replace function loans.is_parent()
returns boolean language sql stable security definer set search_path = loans, pg_temp as $$
  select exists (select 1 from loans.parents where lower(email) = loans.current_email())
$$;

create or replace function loans.my_borrower_ids()
returns setof uuid language sql stable security definer set search_path = loans, pg_temp as $$
  select id from loans.borrowers where lower(email) = loans.current_email()
$$;

-- Ranks semesters in order: Spring 2028 < Fall 2028 < Spring 2029 ...
create or replace function loans.term_rank(t text)
returns int language sql immutable set search_path = loans, pg_temp as $$
  select split_part(t, '-', 1)::int * 2 + case when split_part(t, '-', 2) = 'FA' then 1 else 0 end
$$;

-- The semester we are in now: January to June is Spring, July to December Fall.
create or replace function loans.current_term()
returns text language sql stable set search_path = loans, pg_temp as $$
  select to_char(current_date, 'YYYY') || case when extract(month from current_date) <= 6 then '-SP' else '-FA' end
$$;


-- 3. RULES ENFORCED BY THE DATABASE -------------------------------------------

create or replace function loans.txn_guard()
returns trigger language plpgsql security definer set search_path = loans, pg_temp as $$
declare
  b       loans.borrowers;
  used    numeric;
  parent  boolean := loans.is_parent();
  counts  boolean;
begin
  select * into b from loans.borrowers where id = new.borrower_id;
  if not found then
    raise exception 'Unknown borrower';
  end if;

  if tg_op = 'INSERT' then
    new.created_by := loans.current_email();
    new.created_at := now();
    if not parent then
      if new.kind not in ('draw','payment') then
        raise exception 'Only parents can lower a balance';
      end if;
      new.status := 'pending';
    end if;
    if new.status = 'voided' then
      raise exception 'A new entry cannot start out removed';
    end if;
    if new.txn_date > current_date + 1 then
      raise exception 'The date cannot be in the future';
    end if;
    if new.status <> 'pending' then
      new.reviewed_by := loans.current_email();
      new.reviewed_at := now();
    else
      new.reviewed_by := null;
      new.reviewed_at := null;
    end if;
  elsif tg_op = 'UPDATE' and new.status is distinct from old.status then
    new.reviewed_by := loans.current_email();
    new.reviewed_at := now();
  end if;

  counts := new.status in ('pending','approved');

  if new.kind = 'draw' then
    if new.term is null or new.term !~ '^[0-9]{4}-(SP|FA)$' then
      raise exception 'Money requests need a Fall or Spring semester';
    end if;
    if loans.term_rank(new.term) > loans.term_rank(b.grad_term) then
      raise exception 'That semester is after graduation';
    end if;
    -- A borrower can only ask for this semester onward. A parent can still
    -- record money that was given for a semester that has ended.
    if tg_op = 'INSERT' and not parent
       and loans.term_rank(new.term) < loans.term_rank(loans.current_term()) then
      raise exception 'That semester has already ended';
    end if;
    if counts then
      select coalesce(sum(amount), 0) into used
        from loans.transactions
       where borrower_id = new.borrower_id
         and kind = 'draw'
         and term = new.term
         and status in ('pending','approved')
         and id <> new.id;
      if used + new.amount > b.semester_cap then
        raise exception 'That would go over the $% limit for this semester ($% already taken or requested)',
          b.semester_cap, used;
      end if;
    end if;
  else
    new.term := null;
  end if;

  return new;
end $$;

drop trigger if exists txn_guard on loans.transactions;
create trigger txn_guard
  before insert or update on loans.transactions
  for each row execute function loans.txn_guard();


create or replace function loans.txn_history()
returns trigger language plpgsql security definer set search_path = loans, pg_temp as $$
declare
  r loans.transactions;
begin
  if tg_op = 'DELETE' then r := old; else r := new; end if;
  insert into loans.transactions_history (txn_id, borrower_id, op, row_data, changed_by)
  values (r.id, r.borrower_id, tg_op, to_jsonb(r), coalesce(loans.current_email(), 'database'));
  return null;
end $$;

drop trigger if exists txn_history on loans.transactions;
create trigger txn_history
  after insert or update or delete on loans.transactions
  for each row execute function loans.txn_history();


create or replace function loans.plan_stamp()
returns trigger language plpgsql set search_path = loans, pg_temp as $$
begin
  new.updated_by := loans.current_email();
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists plan_stamp on loans.payment_plans;
create trigger plan_stamp
  before insert or update on loans.payment_plans
  for each row execute function loans.plan_stamp();


-- 4. GRANTS -------------------------------------------------------------------
-- anon gets nothing, not even USAGE on the schema. Signed-in users get only
-- what the page needs; row security then narrows it to their own rows.

revoke all on schema loans from public, anon;
revoke all on all tables    in schema loans from public, anon, authenticated;
revoke all on all sequences in schema loans from public, anon, authenticated;
revoke all on all functions in schema loans from public, anon, authenticated;

grant usage on schema loans to authenticated;

grant select on loans.parents, loans.borrowers, loans.transactions_history to authenticated;
grant select, insert, delete on loans.transactions to authenticated;
-- From the page, the only thing that can be changed on an existing entry is
-- its status. Amounts, dates and kinds are fixed once entered.
grant update (status) on loans.transactions to authenticated;
grant select, insert, update, delete on loans.payment_plans to authenticated;

grant execute on function loans.current_email(), loans.is_parent(), loans.my_borrower_ids(),
                          loans.term_rank(text), loans.current_term() to authenticated;


-- 5. ROW LEVEL SECURITY (who can see what) --------------------------------------

alter table loans.parents               enable row level security;
alter table loans.borrowers             enable row level security;
alter table loans.transactions          enable row level security;
alter table loans.transactions_history  enable row level security;
alter table loans.payment_plans         enable row level security;

drop policy if exists parents_read on loans.parents;
create policy parents_read on loans.parents
  for select to authenticated using (loans.is_parent());

-- Borrower rows (name, email, graduation, limit) are edited in the Supabase
-- Table Editor, not from the page, so there is no write policy.
drop policy if exists borrowers_read on loans.borrowers;
create policy borrowers_read on loans.borrowers
  for select to authenticated
  using (loans.is_parent() or lower(email) = loans.current_email());

drop policy if exists txn_read on loans.transactions;
create policy txn_read on loans.transactions
  for select to authenticated
  using (loans.is_parent() or borrower_id in (select loans.my_borrower_ids()));

drop policy if exists txn_insert on loans.transactions;
create policy txn_insert on loans.transactions
  for insert to authenticated
  with check (
    loans.is_parent()
    or (borrower_id in (select loans.my_borrower_ids())
        and kind in ('draw','payment')
        and status = 'pending')
  );

drop policy if exists txn_parent_update on loans.transactions;
create policy txn_parent_update on loans.transactions
  for update to authenticated
  using (loans.is_parent()) with check (loans.is_parent());

-- Parents never delete: they reject or void, and the entry stays in the
-- record. A borrower may withdraw their own request while it is still pending.
drop policy if exists txn_delete on loans.transactions;
create policy txn_delete on loans.transactions
  for delete to authenticated
  using (status = 'pending'
         and not loans.is_parent()
         and borrower_id in (select loans.my_borrower_ids()));

drop policy if exists history_read on loans.transactions_history;
create policy history_read on loans.transactions_history
  for select to authenticated using (loans.is_parent());

drop policy if exists plans_all on loans.payment_plans;
create policy plans_all on loans.payment_plans
  for all to authenticated
  using (loans.is_parent() or borrower_id in (select loans.my_borrower_ids()))
  with check (loans.is_parent() or borrower_id in (select loans.my_borrower_ids()));
