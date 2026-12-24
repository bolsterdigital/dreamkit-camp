#!/bin/sh
# agent.sh cli|mcp [args] - de CLI `samen` of de MCP-server voor een lokale agent,
# tegen camp.dreamkit.eu en zonder Touch-ID (SAM-95, besluit Jaap 2026-12-17).
#
# Het eigenaarstoken komt uit de agentkluis: `op-agent read` op het op://-pad in
# SAMEN_TOKEN_REF, uit de omgeving of uit ~/.config/samen/env. Een SAMEN_TOKEN,
# SAMEN_URL of SAMEN_AGENT in de omgeving wint, zodat dezelfde aanroep ook met
# een projecttoken of tegen een lokale server werkt. Het log zegt standaard
# agent:claude, zodat agentwerk te onderscheiden blijft van wat Jaap zelf doet.
set -eu

mode="${1:-}"
case "$mode" in
  cli) entry=src/api/cli.ts ;;
  mcp) entry=src/api/mcp.ts ;;
  *)
    echo "gebruik: agent.sh cli|mcp [argumenten]" >&2
    exit 2
    ;;
esac
shift

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

if [ -z "${SAMEN_TOKEN:-}" ]; then
  env_file="${SAMEN_ENV_FILE:-$HOME/.config/samen/env}"
  if [ -z "${SAMEN_TOKEN_REF:-}" ] && [ -r "$env_file" ]; then
    SAMEN_TOKEN_REF=$(sed -n 's/^SAMEN_TOKEN_REF=//p' "$env_file" | tail -n 1)
  fi
  if [ -z "${SAMEN_TOKEN_REF:-}" ]; then
    echo "samen: geen SAMEN_TOKEN en geen SAMEN_TOKEN_REF (omgeving of $env_file)." >&2
    exit 3
  fi
  # stderr van op-agent blijft zichtbaar: een lege token zou anders een 401 worden.
  SAMEN_TOKEN=$(op-agent read "$SAMEN_TOKEN_REF") || {
    echo "samen: geen token uit de agentkluis (op-agent). Zet anders SAMEN_TOKEN." >&2
    exit 3
  }
fi
SAMEN_URL="${SAMEN_URL:-https://camp.dreamkit.eu}"
SAMEN_AGENT="${SAMEN_AGENT:-claude}"
export SAMEN_TOKEN SAMEN_URL SAMEN_AGENT

exec node --disable-warning=ExperimentalWarning "$repo/$entry" "$@"
