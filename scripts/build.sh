#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Builders behind an HTTPS proxy may supply an extra trust bundle at build time.
# The build secret is never copied to the guest image.
args=()
if [[ -n "${KODAMA_BUILD_CA:-}" ]]; then
  args+=(--secret "id=build_ca,src=$KODAMA_BUILD_CA")
fi
docker buildx build "${args[@]}" --output type=local,dest=.build .
node scripts/assets.mjs
