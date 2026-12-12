#!/usr/bin/env bash
# Starts the "Update prices & deploy site" GitHub Actions workflow through the
# API (workflow_dispatch). Use it from cron instead of relying on GitHub's own
# schedule, which can start runs many hours late.
#
# Does nothing if the live site already has tomorrow's prices, so it is safe
# to schedule several times a day. Pass --force to trigger anyway.
#
# Token: a fine-grained personal access token limited to this repository,
# with the "Actions: Read and write" permission. Give it in $GH_TOKEN, or put it
# in ~/.config/nordpool/gh-token (chmod 600).
#
# Example crontab (this machine's local time is Europe/Vilnius):
#   50 13 * * *  /path/to/nordpool/scripts/trigger-update.sh >> ~/.local/state/nordpool-trigger.log 2>&1
#   30 14 * * *  /path/to/nordpool/scripts/trigger-update.sh >> ~/.local/state/nordpool-trigger.log 2>&1
#   30 15 * * *  /path/to/nordpool/scripts/trigger-update.sh >> ~/.local/state/nordpool-trigger.log 2>&1

set -euo pipefail

REPO="liucijus/nordpool.github.io"
WORKFLOW="deploy.yml"
REF="main"
INDEX_URL="https://nordpool.pilkauskas.lt/history/index.json"
TOKEN_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/nordpool/gh-token"

log() { echo "$(date '+%F %T %Z') $*"; }

force=false
[ "${1:-}" = "--force" ] && force=true

if ! $force; then
  tomorrow=$(TZ=Europe/Vilnius date -d tomorrow +%F)
  # Cache-buster: GitHub Pages serves files with a 10-minute cache.
  last_day=$(curl -fsSL --max-time 20 "$INDEX_URL?t=$(date +%s)" 2>/dev/null \
    | grep -oE '"lastDay"[[:space:]]*:[[:space:]]*"[0-9-]+"' | grep -oE '[0-9]{4}-[0-9]{2}-[0-9]{2}' || true)
  # Compare as numbers (YYYYMMDD); POSIX-safe, so it also works under `sh`.
  if [ -n "$last_day" ] && [ "$(echo "$last_day" | tr -d -)" -ge "$(echo "$tomorrow" | tr -d -)" ]; then
    log "Site already has $tomorrow (lastDay=$last_day); nothing to do."
    exit 0
  fi
  log "Site lastDay=${last_day:-unknown}, tomorrow=$tomorrow; triggering workflow."
fi

token="${GH_TOKEN:-}"
if [ -z "$token" ] && [ -r "$TOKEN_FILE" ]; then
  # Ignore comment lines (starting with #) and whitespace.
  token=$(grep -v '^[[:space:]]*#' "$TOKEN_FILE" | tr -d '[:space:]' || true)
fi
if [ -z "$token" ]; then
  log "ERROR: no token; set GH_TOKEN or paste it into $TOKEN_FILE" >&2
  exit 2
fi

resp=$(mktemp)
trap 'rm -f "$resp"' EXIT
status=$(curl -sS --max-time 30 -o "$resp" -w '%{http_code}' \
  -X POST \
  -H "Accept: application/vnd.github+json" \
  -H "Authorization: Bearer $token" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "https://api.github.com/repos/$REPO/actions/workflows/$WORKFLOW/dispatches" \
  -d "{\"ref\":\"$REF\"}") || status="curl-failed"
body=$(cat "$resp" 2>/dev/null || true)

if [ "$status" = "204" ]; then
  log "Workflow dispatched: https://github.com/$REPO/actions/workflows/$WORKFLOW"
else
  log "ERROR: dispatch failed (HTTP $status): $body" >&2
  exit 1
fi
