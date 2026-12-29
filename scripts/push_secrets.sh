#!/bin/zsh
# Copies ANTHROPIC_API_KEY, STRIPE_SECRET_KEY (from .env) and MAKER_CODE (from .maker-code)
# into the Cloudflare Worker as secrets. Values are piped, never printed.
set -e
cd "${0:A:h}/.."
CONFIG="$PWD/worker/wrangler.toml"
get() { sed -n "s/^$1=//p" .env | head -1 | tr -d '"'"'"' \r'; }
put() {
  local name=$1 value=$2
  if [[ -z "$value" ]]; then echo "SKIP $name (empty)"; return; fi
  # Run npx from a folder whose npm config points at the public registry (this Mac's default npm config is broken).
  print -rn -- "$value" | (cd "${WRANGLER_CWD:-$HOME/hackathon-manager/worker}" && npx --yes wrangler secret put "$name" --config "$CONFIG") >/dev/null && echo "OK   $name"
}
stripe_key=$(get STRIPE_SECRET_KEY)
if [[ -n "$stripe_key" && "$stripe_key" != sk_test_* ]]; then echo "STOP: STRIPE_SECRET_KEY is not a test key (sk_test_...)"; exit 1; fi
put ANTHROPIC_API_KEY "$(get ANTHROPIC_API_KEY)"
put GEMINI_API_KEY "$(get GEMINI_API_KEY)"
[[ -f gcp-key.json ]] && put GCP_SA_JSON "$(cat gcp-key.json)"
[[ -n "$(get CLAUDE_MODEL)" ]] && put CLAUDE_MODEL "$(get CLAUDE_MODEL)"
put STRIPE_SECRET_KEY "$stripe_key"
put MAKER_CODE "$(cat .maker-code)"
