-- Minimal simulated Supabase Auth for the isolated restore test only.
create schema auth;
create table auth.users(id uuid primary key);
insert into auth.users values ('11111111-1111-4111-a111-111111111111'), ('22222222-2222-4222-a222-222222222222');
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
grant usage on schema auth to anon, authenticated;
