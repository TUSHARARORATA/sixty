#!/bin/zsh
# Deploys worker/ to Cloudflare (personal account). npx runs from a folder with a working npm config.
set -e
CONFIG="${0:A:h}/../worker/wrangler.toml"
cd "${WRANGLER_CWD:-$HOME/hackathon-manager/worker}" && npx --yes wrangler deploy --config "${CONFIG:A}"
