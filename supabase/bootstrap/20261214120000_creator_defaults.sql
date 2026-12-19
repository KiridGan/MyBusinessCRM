-- SEPARATE approval required. Only for a dedicated CRM object creator.
-- The global PUBLIC function default cannot be revoked at schema scope alone.
begin;
do $creator$
begin
  if current_setting('crm.reviewed_creator',true) is distinct from current_user::text or
     not exists(select from pg_class where oid='public.orders'::regclass and relowner=current_user::regrole) then
    raise exception 'Review creator and all schemas first' using errcode='55000';
  end if;
end $creator$;
alter default privileges in schema public revoke all on tables from public,anon,authenticated;
alter default privileges in schema public revoke all on sequences from public,anon,authenticated;
alter default privileges in schema public revoke execute on functions from public,anon,authenticated;
alter default privileges revoke execute on functions from public,anon,authenticated;
commit;
