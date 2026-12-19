-- Only for the reviewed pre-revision installation. Abort on a partial installation.
begin;
do $guard$
declare f record; rel regclass;
begin
  if to_regclass('supabase_migrations.schema_migrations') is not null
     or to_regprocedure('public.crm_delete_order_at_revision(uuid,uuid)') is not null then
    raise exception 'Unexpected migration history or revisions. Re-audit' using errcode='55000';
  end if;
  foreach rel in array array['public.orders','public.equipment','public.equipment_order_links',
    'public.equipment_expenses','public.order_contractors','public.equipment_meter_accounts',
    'public.equipment_meter_entries','public.equipment_meter_events','public.crm_order_payments',
    'public.crm_order_payment_voids','crm_meter_private.guards','crm_equipment_private.order_budgets',
    'crm_payments_private.order_balance']::regclass[] loop
    execute format('lock table %s in share row exclusive mode',rel);
    if not exists(select from pg_class where oid=rel and relkind='r' and relrowsecurity)
      or exists(select from pg_attribute where attrelid=rel and attname='crm_revision' and not attisdropped)
      or exists(select from pg_trigger where tgrelid=rel and tgenabled not in ('A','O'))
      or exists(select from pg_index where indrelid=rel and not (indisvalid and indisready))
      or exists(select from pg_constraint where conrelid=rel and not convalidated) then
      raise exception 'Schema drift on %',rel using errcode='55000';
    end if;
  end loop;
  for f in select * from (values
    ('public.crm_equipment_check_expense()','54c90d397b53cb1d902d838476216ce685a77933931de00146e67d69c9262919',true),
    ('public.crm_equipment_check_order_budget()','d727cd7a0551fa642272429bb42ad183f76878c99a654a6c91b31303c6e05470',true),
    ('public.crm_equipment_check_meter_kind()','b91843482414d035629c0e7aba3520df9c33b3b0b5f2a3ddff818db147eab07a',false),
    ('public.crm_meter_sync_pair(uuid,uuid,uuid)','bdc5a8bc39efd257c10a215e59af3da87a4274fb78f7ca59f058d69b7d4bb979',true),
    ('public.crm_meter_link_changed()','7b37baa640a0fa4a39ae643a19c8f2d7f0a08251cf1a8cf02145c978d3ccfdda',true),
    ('public.crm_meter_order_changed()','e59c1a03a6e017c13eed9e202d822bbf1c4481cdf0ea1d1111a5d6b00824a4e4',true),
    ('public.crm_meter_protect_base()','8fdb16521fa9814adad6e5c1d8cab865c0d664051c761f9b7cf956fae799ab32',true),
    ('public.crm_meter_snapshot()','90dad83a6c36939af976be6b013f781721331e61ef01fd64b6ec45ce66989d6c',true),
    ('public.crm_meter_confirm(uuid,text,numeric,bigint,text,uuid)','095483c6971345335dd79cc367132017a55a5f7ac79a5f242bad25dffdee5113',true),
    ('public.crm_delete_order_with_meter(uuid)','fc874cdfcf96785d90d45de3884912855e36fde0f8a0cc3a06ae2d1278759d43',false),
    ('public.crm_record_order_payment(uuid,uuid,text,date,numeric,text,text)','f0e05b15a1fd80b2d391943821add172772d77c01122956555b12d5fd73c4ded',true),
    ('public.crm_void_order_payment(uuid,text)','b62c447f4c699b1b44f34cb3b5e9ae3149067cfec8730d74d1f83e06677131bd',true),
    ('public.crm_create_order_for_machine(jsonb,uuid)','489345aef14330e6c393700356570cc0f82d22540f57f52a0dadaebf37794665',false)
  ) expected(signature,digest,definer) loop
    if not exists(select from pg_proc where oid=to_regprocedure(f.signature)
      and prosecdef=f.definer and encode(sha256(convert_to(prosrc,'UTF8')),'hex')=f.digest
      and (not prosecdef or 'search_path=pg_catalog, pg_temp'=any(proconfig))) then
      raise exception 'Unexpected definition for %',f.signature using errcode='55000';
    end if;
  end loop;
end $guard$;
commit;
