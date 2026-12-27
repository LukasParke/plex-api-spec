#!/usr/bin/env bash
# Run a throwaway Plex Media Server for the contract tests.
#
#   test/server.sh up      start the server and wait until it is ready
#   test/server.sh down    stop it and delete its data
#   test/server.sh logs    print its log
#
# The server is never claimed, so no Plex account or token is involved. It
# listens on localhost only and keeps its data inside the container.
#
# Settings: ENGINE (docker or podman), PLEX_TEST_PORT (default 32499),
# PLEX_IMAGE (default: the version the spec describes).
set -euo pipefail

# Pinned by digest. Tag: 1.43.3.10828-00f62d37d
IMAGE="${PLEX_IMAGE:-docker.io/plexinc/pms-docker@sha256:a2b03d75aa16f422488c692935cab476d966b75f2af3c93bb6d910c6051906f5}"
NAME="plex-api-test"
PORT="${PLEX_TEST_PORT:-32499}"
BASE="http://127.0.0.1:$PORT"
ROOT="$(cd "$(dirname "$0")" && pwd)"

if [ -z "${ENGINE:-}" ]; then
  if docker info >/dev/null 2>&1; then ENGINE=docker
  elif command -v podman >/dev/null; then ENGINE=podman
  else echo "Install Docker or Podman to run the test server." >&2; exit 1; fi
fi

case "${1:-}" in
up)
  "$ENGINE" rm -f "$NAME" >/dev/null 2>&1 || true
  # ALLOWED_NETWORKS lets the host reach an unclaimed server without a token.
  "$ENGINE" run -d --name "$NAME" -p "127.0.0.1:$PORT:32400" -e TZ=UTC \
    -e ALLOWED_NETWORKS=127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16 \
    -v "$ROOT/media:/data/media:ro" --security-opt label=disable "$IMAGE" >/dev/null
  for _ in $(seq 120); do
    # The server answers before its plugins are loaded; `startState` is gone when it is done.
    if state=$(curl -sf -m 3 -H 'Accept: application/json' "$BASE/identity") && [[ "$state" != *startState* ]]; then
      echo "Plex Media Server is ready at $BASE"
      exit 0
    fi
    sleep 2
  done
  echo "Plex Media Server was not ready after 4 minutes." >&2
  "$ENGINE" logs "$NAME" 2>&1 | tail -30 >&2
  exit 1
  ;;
down) "$ENGINE" rm -f -v "$NAME" >/dev/null ;;
logs) "$ENGINE" logs "$NAME" ;;
*) sed -n '2,14s/^# \{0,1\}//p' "$0"; exit 2 ;;
esac
