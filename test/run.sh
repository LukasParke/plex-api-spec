#!/usr/bin/env bash
# Check the spec against a real Plex Media Server, from nothing to verdict:
#
#   npm test
#
# 1. Start a throwaway server (test/server.sh).
# 2. Send it requests through a recording proxy (test/exercise.mjs), then run
#    the Arazzo workflows.
# 3. Compare every response and event with the spec. Fail on any contradiction
#    and on any operation, status or field the spec doesn't mention.
#
# Needs Docker or Podman, Node, and `suspect` (on PATH, or set SUSPECT).
# Set KEEP=1 to leave the server running. Results go to test/results.
set -euo pipefail
cd "$(dirname "$0")/.."

SUSPECT="${SUSPECT:-suspect}"
PROXY_PORT="${PROXY_PORT:-8099}"
SERVER="http://127.0.0.1:${PLEX_TEST_PORT:-32499}"
PROXY="http://127.0.0.1:$PROXY_PORT"
SPEC=plex-api-spec.yaml
OUT=test/results
SUSPECT_REV=$(sed -n 's/^ *default: \([0-9a-f]\{40\}\)$/\1/p' .github/actions/setup-suspect/action.yml)

if ! command -v "$SUSPECT" >/dev/null; then
  echo "suspect is not installed. Get the version CI uses with:" >&2
  echo "  cargo install --locked --git https://github.com/LukasParke/suspect --rev $SUSPECT_REV suspect-cli" >&2
  exit 2
fi

gateway=
cleanup() {
  [ -n "$gateway" ] && kill "$gateway" 2>/dev/null || true
  [ -n "${KEEP:-}" ] || test/server.sh down || true
}
trap cleanup EXIT

rm -rf "$OUT" && mkdir -p "$OUT"
test/server.sh up

"$SUSPECT" traffic gateway "$SPEC" --mode record --upstream "$SERVER" --port "$PROXY_PORT" \
  --cassette "$OUT/traffic.scj" --journal "$OUT/journal.jsonl" 2>"$OUT/gateway.log" &
gateway=$!
for _ in $(seq 30); do
  curl -sf -m 5 -o /dev/null "$PROXY/identity" && break
  kill -0 "$gateway" 2>/dev/null || { cat "$OUT/gateway.log" >&2; exit 1; }
  sleep 1
done

node test/exercise.mjs --server "$SERVER" --via "$PROXY" --events "$OUT/events.scj" --verbose >"$OUT/requests.txt" || { cat "$OUT/requests.txt"; exit 1; }
grep -E '^(Sent|Received|[2-5]xx|No response)' "$OUT/requests.txt"

failed=0
# user-management.yaml talks to plex.tv and needs an account, so it is only linted.
for workflow in workflows/*.yaml; do
  [ "$workflow" = workflows/user-management.yaml ] && continue
  name=$(basename "$workflow" .yaml)
  if "$SUSPECT" test run "$workflow" --base-url "$PROXY" --input plexToken=none --conformance strict >"$OUT/$name.txt" 2>&1; then
    echo "Workflow $name passed."
  else
    echo "Workflow $name failed:"
    sed -n '/^====/,$p' "$OUT/$name.txt"
    failed=1
  fi
done

kill "$gateway" && wait "$gateway" 2>/dev/null || true
gateway=

"$SUSPECT" traffic audit "$SPEC" "$OUT/traffic.scj" "$OUT/events.scj" >"$OUT/audit.txt"
"$SUSPECT" traffic audit "$SPEC" "$OUT/traffic.scj" "$OUT/events.scj" --format json >"$OUT/audit.json"
# Everything up to the list of fields that could be required, which is advice.
sed '/^Optional, but present every time/,$d' "$OUT/audit.txt"

node -e '
  const { findings, coverage } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (!coverage.responses) { console.log("No response was audited."); process.exit(1); }
  const undeclared = Object.entries(coverage.skipped).filter(([reason]) => reason.includes("does not declare"));
  for (const [reason, count] of undeclared) console.log(`${count} responses came ${reason}.`);
  if (findings.length) { console.log(`The spec and the server disagree in ${findings.length} places (listed above). Correct plex-api-spec.yaml.`); process.exit(1); }
  if (undeclared.length) process.exit(1);
  console.log(`The spec matches the server in all ${coverage.responses} responses and events.`);
' "$OUT/audit.json" || failed=1
exit "$failed"
