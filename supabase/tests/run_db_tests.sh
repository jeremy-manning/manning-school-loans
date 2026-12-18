#!/bin/bash
# Runs the database-rule tests against a throwaway database on a local
# Postgres (nothing here touches Supabase). Needs psql and a running local
# server:  ./run_db_tests.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DB="school_loans_test_$$"
made_roles=()
for r in anon authenticated; do
  if [ "$(psql -d postgres -Atc "select 1 from pg_roles where rolname='$r'")" != "1" ]; then
    psql -d postgres -qc "create role $r nologin"; made_roles+=("$r")
  fi
done
cleanup() {
  psql -d postgres -qc "drop database if exists $DB" || true
  for r in "${made_roles[@]:-}"; do [ -n "$r" ] && psql -d postgres -qc "drop role if exists $r" || true; done
}
trap cleanup EXIT
psql -d postgres -qc "create database $DB"
P="psql -d $DB -q -v ON_ERROR_STOP=1"
$P -c "set client_min_messages=warning" -f tests/local_stubs.sql -f 01_loans_schema.sql -f 02_email_alerts.sql >/dev/null
OUT="$($P -f tests/test_rules.sql)"
echo "$OUT"
echo "$OUT" | grep -q "passed, 0 failed"
