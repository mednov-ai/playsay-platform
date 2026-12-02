#!/bin/sh
set -eu

[ "$#" -eq 1 ] || {
  echo "Usage: $0 release/NN.NNN.NN" >&2
  exit 2
}

release_ref="$1"
script_dir="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"
manifest="$script_dir/production-database-workloads.json"
launcher="$script_dir/run-production-liquibase-job.sh"
parallelism="${PLAYSAY_SCHEMA_CHECK_PARALLELISM:-4}"

case "$parallelism" in
  ''|*[!0-9]*|0) echo "PLAYSAY_SCHEMA_CHECK_PARALLELISM must be a positive integer." >&2; exit 2 ;;
esac
[ "$parallelism" -le 7 ] || { echo "PLAYSAY_SCHEMA_CHECK_PARALLELISM must not exceed 7." >&2; exit 2; }

for command_name in jq mktemp rm date; do
  command -v "$command_name" >/dev/null 2>&1 || { echo "Missing command: $command_name" >&2; exit 1; }
done
[ -f "$manifest" ] && [ -x "$launcher" ] || {
  echo "Production schema convergence tooling is incomplete." >&2
  exit 1
}
[ "$(jq -r '.namespace' "$manifest")" = "playsay-prod" ] || {
  echo "Production workload manifest must target playsay-prod." >&2
  exit 1
}
jq -e '.schemaVersion == 1 and (.workloads | length > 0)' "$manifest" >/dev/null

work_dir="$(mktemp -d)"
manifest_rows="$work_dir/rows"
running_pids=""

cleanup() {
  case "$work_dir" in
    /tmp/*|"${TMPDIR:-/tmp}"/*) rm -rf -- "$work_dir" ;;
  esac
}
interrupt() {
  # Each launcher owns its Job/ConfigMap cleanup trap; signal them and wait for it to run.
  for pid in $running_pids; do kill -TERM "$pid" 2>/dev/null || true; done
  for pid in $running_pids; do wait "$pid" 2>/dev/null || true; done
  echo "Production schema convergence interrupted; launched checks were stopped and cleaned up." >&2
  cleanup
  exit 130
}
trap cleanup EXIT
trap interrupt HUP INT TERM

jq -r '.workloads[] | [.module, .changelogDir, .dbSecret] | @tsv' "$manifest" > "$manifest_rows"
total="$(wc -l < "$manifest_rows" | tr -d ' ')"

# Modules start in manifest order and are reaped in the same order, so output stays
# readable. After a failure no further module starts; the run fails once the
# already started checks finish.
queue=""
failed=""
not_checked=""
index=0
started_at="$(date +%s)"

reap_oldest() {
  set -- $queue
  oldest_pid="$1"; oldest_index="$2"; oldest_module="$3"; oldest_started="$4"
  shift 4
  queue="$*"
  rc=0
  wait "$oldest_pid" || rc=$?
  running_pids="$(printf '%s\n' $running_pids | grep -vx "$oldest_pid" | tr '\n' ' ' || true)"
  echo "Checking production schema convergence for $oldest_module"
  cat "$work_dir/$oldest_index.log"
  echo "Schema check $oldest_module finished with exit $rc in $(( $(date +%s) - oldest_started ))s"
  if [ "$rc" -ne 0 ]; then
    failed="$failed $oldest_module"
  fi
}

while IFS="$(printf '\t')" read -r module_name changelog_dir db_secret; do
  index=$((index + 1))
  if [ -n "$failed" ]; then
    not_checked="$not_checked $module_name"
    continue
  fi
  while [ "$(printf '%s\n' $running_pids | grep -c .)" -ge "$parallelism" ]; do
    reap_oldest
  done
  if [ -n "$failed" ]; then
    not_checked="$not_checked $module_name"
    continue
  fi
  "$launcher" status "$module_name" "$changelog_dir" "$db_secret" "$release_ref" \
    </dev/null >"$work_dir/$index.log" 2>&1 &
  pid=$!
  running_pids="$running_pids $pid"
  queue="$queue $pid $index $module_name $(date +%s)"
done < "$manifest_rows"

while [ -n "$(printf '%s' "$queue" | tr -d ' ')" ]; do
  reap_oldest
done

elapsed="$(( $(date +%s) - started_at ))"
if [ -n "$failed" ] || [ -n "$not_checked" ]; then
  echo "Production schema convergence blocked for $release_ref." >&2
  [ -z "$failed" ] || echo "Failed or not converged:$failed" >&2
  [ -z "$not_checked" ] || echo "Not checked after the failure:$not_checked" >&2
  exit 1
fi

echo "All $total declared production database workloads are schema-converged for $release_ref (parallelism $parallelism, ${elapsed}s)."
