-- Proves the access rules by acting as each person in turn.
-- Run by run_db_tests.sh against a throwaway local database.
\set ON_ERROR_STOP on
\set QUIET on
set client_min_messages = warning;

insert into loans.parents values ('mom@example.com'), ('dad@example.com');
insert into loans.borrowers (id, name, email, grad_term) values
  ('00000000-0000-0000-0000-00000000000a', 'Alex', 'alex@example.com', '2099-SP'),
  ('00000000-0000-0000-0000-00000000000b', 'Sam',  'sam@example.com',  '2099-SP');
insert into loans.email_settings (id, site_url, sender_email) values (1, 'https://example.test/loans/', 'mom@example.com');

create schema t;
create table t.results (n serial, name text, ok boolean, detail text);
grant usage on schema t to authenticated, anon;
grant all on t.results, t.results_n_seq to authenticated, anon;

-- Become a signed-in person (or nobody, with role anon).
create procedure t.as_user(who text) language plpgsql as $$
begin
  if who is null then
    perform set_config('request.jwt.claims', '', false);
    set role anon;
  else
    perform set_config('request.jwt.claims', json_build_object('email', who, 'role', 'authenticated')::text, false);
    set role authenticated;
  end if;
end $$;
grant execute on procedure t.as_user(text) to authenticated, anon;

-- check(name, sql that returns one value, expected text)
create function t.check_eq(name text, q text, want text) returns void language plpgsql as $$
declare got text;
begin
  begin execute q into got; exception when others then got := 'ERROR: ' || sqlerrm; end;
  insert into t.results (name, ok, detail) values (name, got is not distinct from want, 'got ' || coalesce(got, 'NULL') || ', want ' || coalesce(want, 'NULL'));
end $$;
-- fails(name, sql, pattern the error must match)
create function t.check_fails(name text, q text, pattern text) returns void language plpgsql as $$
declare n bigint;
begin
  begin
    execute q; get diagnostics n = row_count;
    insert into t.results (name, ok, detail) values (name, n = 0 and pattern = 'NO ROWS', 'ran without error, ' || n || ' row(s) affected');
  exception when others then
    insert into t.results (name, ok, detail) values (name, pattern <> 'NO ROWS' and sqlerrm ~* pattern, sqlerrm);
  end;
end $$;

\o /dev/null
-- ---------------------------------------------------------------- nobody signed in
call t.as_user(null);
select t.check_fails('anon cannot read borrowers', 'select count(*) from loans.borrowers', 'permission denied');
select t.check_fails('anon cannot read transactions', 'select count(*) from loans.transactions', 'permission denied');
select t.check_fails('anon cannot call is_parent', 'select loans.is_parent()', 'permission denied');
reset role;

-- ---------------------------------------------------------------- a stranger with an account
call t.as_user('stranger@example.com');
select t.check_eq('stranger sees no borrowers', 'select count(*) from loans.borrowers', '0');
select t.check_eq('stranger sees no parents', 'select count(*) from loans.parents', '0');
select t.check_fails('stranger cannot add an entry',
  $$insert into loans.transactions (borrower_id, kind, amount, term) values ('00000000-0000-0000-0000-00000000000a','draw',10,loans.current_term())$$, 'row-level security');
reset role;

-- ---------------------------------------------------------------- Alex (a borrower)
call t.as_user('alex@example.com');
select t.check_eq('Alex sees only Alex', 'select string_agg(name, '','') from loans.borrowers', 'Alex');
select t.check_eq('Alex cannot see who the parents are', 'select count(*) from loans.parents', '0');
select t.check_eq('Alex requests money', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, note, status)
  values ('00000000-0000-0000-0000-00000000000a','draw',3000,loans.current_term(),'tuition','pending') returning status, created_by) select status || ' by ' || created_by from i$$, 'pending by alex@example.com');
select t.check_eq('Alex inserting an entry as "approved" still lands as pending', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, status, reviewed_by)
  values ('00000000-0000-0000-0000-00000000000a','draw',10,loans.current_term(),'approved','mom@example.com') returning status || '/' || coalesce(reviewed_by, 'nobody') as r) select r from i$$, 'pending/nobody');
select t.check_eq('Alex withdraws it', $$with d as (delete from loans.transactions where amount = 10 returning 1) select count(*) from d$$, '1');
select t.check_fails('Alex cannot lower their own balance',
  $$insert into loans.transactions (borrower_id, kind, amount, status) values ('00000000-0000-0000-0000-00000000000a','adjustment',500,'pending')$$, 'row-level security|only parents');
select t.check_fails('Alex cannot request for Sam',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000b','draw',10,loans.current_term(),'pending')$$, 'row-level security');
select t.check_fails('Alex cannot go over the semester limit (pending counts)',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000a','draw',2000.01,loans.current_term(),'pending')$$, 'over the \$5000.00 limit');
select t.check_eq('Alex can use exactly what is left', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, status)
  values ('00000000-0000-0000-0000-00000000000a','draw',2000,loans.current_term(),'pending') returning 1) select count(*) from i$$, '1');
select t.check_fails('Alex cannot borrow for summer',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000a','draw',10,'2027-SU','pending')$$, 'Fall or Spring');
select t.check_fails('Alex cannot borrow after graduation',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000a','draw',10,'2099-FA','pending')$$, 'after graduation');
select t.check_fails('Alex cannot request for a semester that has ended',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000a','draw',10,'2020-SP','pending')$$, 'already ended');
select t.check_fails('Alex cannot post-date an entry',
  $$insert into loans.transactions (borrower_id, kind, amount, txn_date, status) values ('00000000-0000-0000-0000-00000000000a','payment',10,current_date + 30,'pending')$$, 'future');
select t.check_fails('Alex cannot approve (update changes nothing)',
  $$update loans.transactions set status = 'approved' where kind = 'draw'$$, 'NO ROWS');
select t.check_fails('Alex cannot change an amount',
  $$update loans.transactions set amount = 1$$, 'permission denied');
select t.check_fails('Alex cannot read the change history', 'select count(*) from loans.transactions_history having count(*) > 0', 'NO ROWS');
select t.check_fails('Alex cannot read email settings', 'select * from loans.email_settings', 'permission denied');
select t.check_fails('Alex cannot send email', $$select loans.send_email(array['x@example.com'],'s','b')$$, 'permission denied');
select t.check_fails('Alex cannot edit their borrower row', $$update loans.borrowers set semester_cap = 99999$$, 'permission denied');
reset role;

-- ---------------------------------------------------------------- Sam (the other borrower)
call t.as_user('sam@example.com');
select t.check_eq('Sam sees none of Alex''s entries', 'select count(*) from loans.transactions', '0');
select t.check_eq('Sam sees only Sam', 'select string_agg(name, '','') from loans.borrowers', 'Sam');
select t.check_fails('Sam cannot cancel Alex''s request', 'delete from loans.transactions', 'NO ROWS');
select t.check_fails('Sam cannot set a plan for Alex',
  $$insert into loans.payment_plans (borrower_id, mode, monthly_amount, first_due) values ('00000000-0000-0000-0000-00000000000a','amount',50,current_date)$$, 'row-level security');
select t.check_eq('Sam sets their own plan', $$with i as (insert into loans.payment_plans (borrower_id, mode, monthly_amount, first_due)
  values ('00000000-0000-0000-0000-00000000000b','amount',50,current_date) returning updated_by) select updated_by from i$$, 'sam@example.com');
select t.check_eq('Sam reports a payment', $$with i as (insert into loans.transactions (borrower_id, kind, amount, note, status)
  values ('00000000-0000-0000-0000-00000000000b','payment',40,'Venmo','pending') returning status) select status from i$$, 'pending');
select t.check_eq('Sam can cancel their own pending entry', $$with d as (delete from loans.transactions where kind = 'payment' returning 1) select count(*) from d$$, '1');
reset role;

-- ---------------------------------------------------------------- Mom (a parent)
call t.as_user('mom@example.com');
select t.check_eq('Mom sees both borrowers', 'select count(*) from loans.borrowers', '2');
select t.check_eq('Mom sees Alex''s two requests', 'select count(*) from loans.transactions', '2');
select t.check_eq('Mom approves the first', $$with u as (update loans.transactions set status = 'approved' where amount = 3000 returning reviewed_by) select reviewed_by from u$$, 'mom@example.com');
select t.check_eq('Mom rejects the second', $$with u as (update loans.transactions set status = 'rejected' where amount = 2000 returning 1) select count(*) from u$$, '1');
select t.check_eq('Mom records money given, approved at once', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, txn_date, status)
  values ('00000000-0000-0000-0000-00000000000a','draw',2000,loans.current_term(),'2027-01-05'::date - 400,'approved') returning status) select status from i$$, 'approved');
select t.check_eq('Mom can record money for a semester that has ended', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, txn_date, status)
  values ('00000000-0000-0000-0000-00000000000a','draw',1200,'2020-SP','2020-02-01','approved') returning status) select status from i$$, 'approved');
select t.check_fails('Even a parent cannot exceed the limit',
  $$insert into loans.transactions (borrower_id, kind, amount, term, status) values ('00000000-0000-0000-0000-00000000000a','draw',1,loans.current_term(),'approved')$$, 'over the');
select t.check_fails('A rejected request cannot be revived past the limit',
  $$update loans.transactions set status = 'approved' where status = 'rejected'$$, 'over the');
select t.check_eq('Mom lowers the balance', $$with i as (insert into loans.transactions (borrower_id, kind, amount, note, status)
  values ('00000000-0000-0000-0000-00000000000a','adjustment',500,'gift','approved') returning 1) select count(*) from i$$, '1');
select t.check_fails('Mom cannot delete an entry', 'delete from loans.transactions', 'NO ROWS');
select t.check_fails('Mom cannot rewrite an amount from the page', 'update loans.transactions set amount = 1', 'permission denied');
select t.check_eq('Mom removes (voids) the $2,000 entry', $$with u as (update loans.transactions set status = 'voided' where amount = 2000 and status = 'approved' returning 1) select count(*) from u$$, '1');
select t.check_eq('The removed entry is still on file', $$select count(*) from loans.transactions where status = 'voided'$$, '1');
select t.check_eq('Removing it frees the semester room', $$with i as (insert into loans.transactions (borrower_id, kind, amount, term, status)
  values ('00000000-0000-0000-0000-00000000000a','draw',2000,loans.current_term(),'approved') returning 1) select count(*) from i$$, '1');
select t.check_eq('Mom can read the change history', 'select (count(*) >= 9)::text from loans.transactions_history', 'true');
select t.check_eq('History kept Sam''s cancelled payment', $$select count(*) from loans.transactions_history where op = 'DELETE'$$, '2');
select t.check_fails('Mom cannot read email settings from the page', 'select * from loans.email_settings', 'permission denied');
reset role;

-- ---------------------------------------------------------------- the emails that went out
select t.check_eq('request -> both parents', $$select body->>'subject' || ' -> ' || (select string_agg(x, ',' order by x) from jsonb_array_elements_text(body->'to') x)
  from net.sent order by id limit 1$$, 'Alex is asking for $3,000.00 -> dad@example.com,mom@example.com');
select t.check_eq('approval -> the borrower, with balance', $$select (body->'to'->>0) || ' / ' || (body->>'html' ~ 'balance is now <b>\$3,000.00')::text
  from net.sent where body->>'subject' = 'Approved: your $3,000.00 request'$$, 'alex@example.com / true');
select t.check_eq('rejection -> the borrower', $$select count(*) from net.sent where body->>'subject' = 'Not approved: your $2,000.00 request'$$, '1');
select t.check_eq('removal -> the borrower', $$select count(*) from net.sent where body->>'subject' = 'Removed: a $2,000.00 entry on your loan'$$, '1');
select t.check_eq('plan set up by a borrower -> parents', $$select count(*) from net.sent where body->>'subject' = 'Sam set up a payment plan'$$, '1');
select t.check_eq('parent-entered items send nothing extra', 'select count(*) from net.sent', '8');
select t.check_eq('emails carry the stored key and sender', $$select count(*) from net.sent where headers->>'Authorization' = 'Bearer test-key' and body->>'from' = 'Family School Loans <mom@example.com>' and url = 'https://api.resend.com/emails'$$, '8');

-- ---------------------------------------------------------------- running the files twice keeps the data
\i 01_loans_schema.sql
\i 02_email_alerts.sql
select t.check_eq('re-running setup keeps the data', 'select count(*) from loans.transactions', '6');
call t.as_user('alex@example.com');
select t.check_eq('...and Alex still sees only their own', 'select count(distinct borrower_id) from loans.transactions', '1');
reset role;

\o
\pset tuples_only on
\pset format unaligned
select case when ok then 'ok    ' else 'FAIL  ' end || name || case when ok then '' else '   [' || detail || ']' end from t.results order by n;
select count(*) filter (where ok) || ' passed, ' || count(*) filter (where not ok) || ' failed' from t.results;
