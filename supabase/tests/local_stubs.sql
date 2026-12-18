-- Stand-ins for the pieces Supabase provides, so 01 and 02 can be run against
-- a plain local Postgres. Test-only; never run this on Supabase.
create schema extensions;
create schema vault;
create table vault._secrets (name text primary key, decrypted_secret text);
create view vault.decrypted_secrets as select * from vault._secrets;
insert into vault._secrets values ('resend_api_key', 'test-key');
create schema net;
create table net.sent (id bigserial primary key, url text, headers jsonb, body jsonb);
create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds int default 2000) returns bigint language sql as
  $$ insert into net.sent (url, headers, body) values (url, headers, body) returning id $$;
