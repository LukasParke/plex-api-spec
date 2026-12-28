#!/usr/bin/env bash
# Generate the SDKs from this spec, then build each one the way its users do
# and run the examples it ships. The examples need no server.
#
#   npm run sdk                       generate and build every SDK
#   npm run sdk -- python go          generate every SDK, build these
#   npm run sdk -- --generate-only    generate, build nothing
#   npm run sdk -- --build-only go    build what is already in out/sdks
#
# Generating needs `suspect` (on PATH, or set SUSPECT). Building needs only
# Docker or Podman: every toolchain runs in a container. The SDKs are written to
# out/sdks/<language>, the build logs to out/logs.
set -euo pipefail
cd "$(dirname "$0")/.."

ALL=(typescript python go java csharp ruby php rust dart cpp kotlin swift)
SUSPECT="${SUSPECT:-suspect}"
SPEC=out/plex-api-spec.yaml
# sdk/update.mjs sets its own, for one SDK with its next version.
TARGETS="${TARGETS:-sdk/targets.yaml}"

# Toolchains, pinned by digest.
NODE=docker.io/library/node:24@sha256:94e2ee3f505eff24c7ce2b866a6df9285f9652c42c9beefd1070ec3effc13e1f
PYTHON=docker.io/library/python:3.13@sha256:c755b9da2bbf247d2ee0b9ea65436657f28b6e16fe086a8f5a3db99eea1d46de
GO=docker.io/library/golang:1.25@sha256:699337d620559a59b4a2bb298ad59611e535d2ee755a34cf2d2a98f37578dc80
MAVEN=docker.io/library/maven:3-eclipse-temurin-21@sha256:f730a52ec8fe6a7d1de467e7e06f5dc002691ef6c631ef6b7fb166f56b6e1ba2
DOTNET=mcr.microsoft.com/dotnet/sdk:8.0@sha256:1b955f179b02df4f0eb5fadedaa898cbe44d620a64aab52eec72c8e91d1355b5
RUBY=docker.io/library/ruby:3.4@sha256:91a3d72825fc895c2dc4a3216a5c354e67a6989ae1d009229bb6904d25ac9bf0
COMPOSER=docker.io/library/composer:2@sha256:e9b7acaf51666397cca0df2e570b7e1bf01a3bb8154737244025b6e215baaa0e
RUST=docker.io/library/rust:1.92@sha256:f58923369ba295ae1f60bc49d03f2c955a5c93a0b7d49acfb2b2a65bebaf350d
DART=docker.io/library/dart:stable@sha256:c2fab5fa611722bc911f4efb2f9d10d2460cd9ce78c47d3a84039833ddd258ef
SWIFT=docker.io/library/swift:6.2@sha256:0c3cb5ee1d26d362bed002529027e9eda5389bd67319a2bb0734ede78be6e122
GCC=docker.io/library/gcc:15@sha256:3a120d6c620cdd4d7d7a1e431383f78b33ceba3750b181343309219504f12bab

# The GCC image has no CMake.
CMAKE=cmake-4.5.2-linux
install_cmake() {
  arch=$(uname -m)
  case $arch in
  x86_64) sum=0a00a79ae6bf9f829d9b88a9b1a770db7a5d6fc188cc18cdec698916ec9c257a ;;
  aarch64) sum=293b43e1be5c99147cdbe5eac3b217991df9da70657f45f04bf017d809faf553 ;;
  esac
  if [ ! -x "/root/$CMAKE-$arch/bin/cmake" ]; then
    curl -fsSL "https://github.com/Kitware/CMake/releases/download/v4.5.2/$CMAKE-$arch.tar.gz" -o /tmp/cmake.tar.gz
    echo "$sum  /tmp/cmake.tar.gz" | sha256sum -c -
    tar -xzf /tmp/cmake.tar.gz -C /root
  fi
  PATH="/root/$CMAKE-$arch/bin:$PATH"
}

# PHP stops a program at 128 MB by default, but the Composer image has no limit.
# The errors example calls a server that isn't there, and must say so.
php='PLEX_TOKEN=none API_SERVER=http://127.0.0.1:9 php -d memory_limit=128M'

recipe() {
  case "$1" in
  typescript) image=$NODE run='npm ci --no-audit --no-fund && npm run build && node dist/examples/validated.js' ;;
  python) image=$PYTHON run='pip install --quiet --root-user-action=ignore . mypy==2.5.0 && python examples/validated.py && mypy --strict examples/quickstart.py examples/errors.py' ;;
  go) image=$GO run='go build ./... && go vet . && go run ./examples/validated' ;;
  java | kotlin) image=$MAVEN run='mvn -q -B --no-transfer-progress package' ;;
  csharp) image=$DOTNET run='dotnet run --project examples/Examples.csproj -v q && dotnet build examples/quickstart -v q && dotnet build examples/errors -v q' ;;
  ruby) image=$RUBY run='gem build -q *.gemspec && ruby -Ilib examples/contract_examples.rb && ruby -wc examples/quickstart.rb && ruby -wc examples/errors.rb' ;;
  php) image=$COMPOSER run="composer install -q --no-interaction && $php examples/codecs.php && php -l examples/quickstart.php && $php examples/errors.php" ;;
  rust) image=$RUST run='cargo build -q --all-features --examples && cargo run -q --all-features --example validated' ;;
  dart) image=$DART run='dart pub get && dart analyze lib example && dart run example/source_examples.dart' ;;
  cpp) image=$GCC run="CMAKE=$CMAKE; $(declare -f install_cmake); install_cmake"'; cmake -S . -B build -DCMAKE_BUILD_TYPE=Debug && cmake --build build -j "$JOBS" && ctest --test-dir build --output-on-failure' ;;
  swift) image=$SWIFT run='swift build --build-tests && swift test --skip-build' ;;
  *) echo "Unknown language: $1. Choose from: ${ALL[*]}" >&2; exit 2 ;;
  esac
}

generate=1 build=1
while [[ "${1:-}" == --* ]]; do
  case "$1" in
  --generate-only) build= ;;
  --build-only) generate= ;;
  *) sed -n '2,/^set/s/^# \{0,1\}//p' "$0"; exit 2 ;;
  esac
  shift
done
languages=("$@")
[ $# -gt 0 ] || languages=("${ALL[@]}")
for language in "${languages[@]}"; do recipe "$language"; done

if [ -n "$generate" ]; then
  if ! command -v "$SUSPECT" >/dev/null; then
    rev=$(sed -n 's/^ *default: \([0-9a-f]\{40\}\)$/\1/p' .github/actions/setup-suspect/action.yml)
    echo "suspect is not installed. Get the version CI uses with:" >&2
    echo "  cargo install --locked --git https://github.com/LukasParke/suspect --rev $rev suspect-cli" >&2
    exit 2
  fi
  mkdir -p out
  "$SUSPECT" overlay apply overlays/suspect.overlay.yaml plex-api-spec.yaml -o "$SPEC"
  # Start clean: builds leave files in here that aren't part of an SDK.
  rm -rf out/sdks
  "$SUSPECT" gen session --config "$TARGETS" --output out/sdks
  # Registries want the licence inside each package.
  for sdk in out/sdks/*/; do cp LICENSE "$sdk"; done
  (cd out/sdks && du -sm -- * | awk '{ printf "  %-12s %s MB\n", $2, $1 }')
fi
[ -n "$build" ] || exit 0

if [ -z "${ENGINE:-}" ]; then
  if docker info >/dev/null 2>&1; then ENGINE=docker
  elif command -v podman >/dev/null; then ENGINE=podman
  else echo "Install Docker or Podman to build the SDKs." >&2; exit 1; fi
fi
# Docker runs as root on the host too, so give the files back afterwards.
owner=0:0
[ "$ENGINE" = docker ] && owner=$(id -u):$(id -g)

mkdir -p out/logs
failed=()
for language in "${languages[@]}"; do
  recipe "$language"
  mkdir -p "out/cache/$language"
  log=out/logs/$language.log
  start=$SECONDS
  if "$ENGINE" run --rm --security-opt label=disable --pids-limit=-1 \
    -v "$PWD/out/sdks/$language:/sdk" -v "$PWD/out/cache/$language:/root" -w /sdk \
    -e HOME=/root -e CARGO_HOME=/root/cargo -e COMPOSER_HOME=/root/composer -e GOFLAGS=-buildvcs=false \
    -e DOTNET_CLI_TELEMETRY_OPTOUT=1 -e MAVEN_OPTS=-Xmx6g -e JOBS="${JOBS:-4}" -e OWNER="$owner" -e RUN="$run" \
    --entrypoint sh "$image" -c 'sh -ec "$RUN"; code=$?; chown -R "$OWNER" /sdk /root; exit $code' >"$log" 2>&1; then
    echo "$language: built, examples passed ($((SECONDS - start)) s)"
  else
    failed+=("$language")
    echo "$language: failed. The end of $log:"
    tail -n 40 "$log" | cut -c1-400 | sed 's/^/    /'
  fi
done
if [ ${#failed[@]} -gt 0 ]; then
  echo "These SDKs don't work: ${failed[*]}"
  exit 1
fi
