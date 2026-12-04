#!/usr/bin/env bash
# Real archive drill in a disposable local PostgreSQL cluster; never connects to a remote host.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
tmp="$(mktemp -d /tmp/crm-recovery.XXXXXX)"
pgbin="${CRM_PG_SERVER_BIN:-$PWD/node_modules/@embedded-postgres/linux-x64/native/bin}"
client="${CRM_PG_CLIENT_BIN:-$(dirname "$(command -v pg_dump)")}"
port="$(node -e 'const s=require("net").createServer().listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')"
started=false
cleanup() {
  if "$started"; then "$pgbin/pg_ctl" -D "$tmp/data" -m fast -w stop >/dev/null || true; fi
  rm -rf "$tmp"
}
trap cleanup EXIT
unset PGDATABASE PGOPTIONS PGSERVICE PGSERVICEFILE PGHOSTADDR PGUSER PGHOST PGPORT PGCLIENTENCODING PGSSLMODE PGREQUIREAUTH PGPASSFILE PGPASSWORD
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=postgres PGSSLMODE=disable
"$pgbin/initdb" -D "$tmp/data" -U postgres --auth=trust --encoding=UTF8 --locale=C >/dev/null
if ! "$pgbin/pg_ctl" -D "$tmp/data" -l "$tmp/server.log" -o "-h 127.0.0.1 -k '' -p $port" -w start >/dev/null; then
  cat "$tmp/server.log" >&2
  exit 1
fi
started=true
psql() { "$client/psql" -X -v ON_ERROR_STOP=1 "$@"; }
psql -d postgres -c 'create role anon nologin; create role authenticated nologin;' >/dev/null
psql -d postgres -c 'create database crm_source' -c 'create database crm_restored' >/dev/null
# The archive includes CREATE SCHEMA public; remove only the empty disposable target namespace.
psql -d crm_restored -c 'drop schema public restrict' >/dev/null
for db in crm_source crm_restored; do psql -d "$db" -f tests/fixtures/restore/auth.sql >/dev/null; done
# Stress the clean-install path with broad legacy API defaults. The empty
# restore destination must not silently inject extra grants into the archive.
psql -d crm_source -c 'alter default privileges grant all on tables to anon, authenticated; alter default privileges grant execute on functions to anon, authenticated;' >/dev/null
psql -d crm_source -f supabase/bootstrap/20261027_orders.sql >/dev/null
for migration in supabase/migrations/*.sql; do
  psql -d crm_source -f "$migration" >/dev/null
done
psql -d crm_source -f tests/fixtures/restore/seed.sql >/dev/null
psql -d crm_source -f tests/fixtures/restore/verify.sql >/dev/null
"$client/pg_dump" -d crm_source -Fc -n public -n crm_equipment_private -n crm_meter_private -n crm_payments_private -f "$tmp/crm.dump"
"$client/pg_restore" -d crm_restored --single-transaction --exit-on-error --no-owner "$tmp/crm.dump"
psql -d crm_restored -f tests/fixtures/restore/verify.sql >/dev/null

snapshot() {
  while IFS= read -r table; do
    printf '%s ' "$table"
    psql -At -d "$1" -c "select count(*),md5(coalesce(string_agg(to_jsonb(t)::text,E'\\n' order by to_jsonb(t)::text),'')) from $table t"
  done < <(psql -At -d "$1" -c "select format('%I.%I',schemaname,tablename) from pg_tables where schemaname in
    ('public','crm_equipment_private','crm_meter_private','crm_payments_private') order by 1")
}
snapshot crm_source >"$tmp/source.txt"
snapshot crm_restored >"$tmp/restored.txt"
test "$(wc -l < "$tmp/source.txt")" -eq 13
diff -u "$tmp/source.txt" "$tmp/restored.txt"
echo 'PASS clean bootstrap + six migrations, PostgreSQL archive restored, all 13 CRM tables match, operations and isolation verified.'
