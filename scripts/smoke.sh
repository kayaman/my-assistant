#!/usr/bin/env bash
# Smoke-test a deployed Notes environment.
# Usage: scripts/smoke.sh <domain>   e.g. dev.notes.magj.dev
set -uo pipefail

DOMAIN="${1:-}"
if [[ -z "$DOMAIN" ]]; then
  echo "usage: $0 <domain>" >&2
  exit 2
fi

FAILS=0
CODE=""
CTYPE=""

# fetch <url>: sets CODE and CTYPE; returns curl's exit status.
fetch() {
  local out rc
  out="$(curl -sS --max-time 20 -o /dev/null -w '%{http_code} %{content_type}' "$1")"
  rc=$?
  CODE="${out%% *}"
  CTYPE="${out#* }"
  return "$rc"
}

pass() { echo "PASS  $1 ($2)"; }
fail() {
  echo "FAIL  $1 ($2)"
  FAILS=$((FAILS + 1))
}

# check_html <label> <url>: expects 200 and text/html
check_html() {
  if ! fetch "$2"; then
    fail "$1" "curl error"
  elif [[ "$CODE" == "200" && "$CTYPE" == text/html* ]]; then
    pass "$1" "$CODE $CTYPE"
  else
    fail "$1" "$CODE $CTYPE"
  fi
}

# check_401 <label> <url>
check_401() {
  if ! fetch "$2"; then
    fail "$1" "curl error"
  elif [[ "$CODE" == "401" ]]; then
    pass "$1" "$CODE"
  else
    fail "$1" "expected 401, got $CODE $CTYPE"
  fi
}

check_html "GET /" "https://${DOMAIN}/"
check_html "GET /callback (SPA rewrite)" "https://${DOMAIN}/callback"
check_401 "GET /api/me without token" "https://${DOMAIN}/api/me"
check_401 "GET /api/me again (not cached into 200)" "https://${DOMAIN}/api/me"

# API paths must never be swallowed by the SPA fallback.
if ! fetch "https://${DOMAIN}/api/nope"; then
  fail "GET /api/nope not HTML" "curl error"
elif [[ "$CTYPE" == text/html* ]]; then
  fail "GET /api/nope not HTML" "$CODE $CTYPE"
else
  pass "GET /api/nope not HTML" "$CODE $CTYPE"
fi

# M9 public links: no authorizer on /api/public, and an unknown token is a JSON 404, not the
# SPA fallback. The token is random so it can't collide with a real one.
PUBLIC_TOKEN="smoke$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
if ! fetch "https://${DOMAIN}/api/public/${PUBLIC_TOKEN}"; then
  fail "GET /api/public/<random> without auth" "curl error"
elif [[ "$CODE" == "404" && "$CTYPE" == application/json* ]]; then
  pass "GET /api/public/<random> without auth" "$CODE $CTYPE"
else
  fail "GET /api/public/<random> without auth" "expected 404 JSON, got $CODE $CTYPE"
fi

# MCP server (Claude): its protected resource metadata is public JSON naming the authorization
# server, and an unauthenticated call is a 401 that points MCP clients at that metadata.
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
PRM_URL="https://${DOMAIN}/.well-known/oauth-protected-resource/mcp"
if ! PRM="$(curl -sS --max-time 20 -o "$TMP/prm" -w '%{http_code} %{content_type}' "$PRM_URL")"; then
  fail "GET /.well-known/oauth-protected-resource/mcp" "curl error"
elif [[ "${PRM%% *}" == "200" && "${PRM#* }" == application/json* ]] &&
  grep -q '"authorization_servers"' "$TMP/prm"; then
  pass "GET /.well-known/oauth-protected-resource/mcp" "$PRM"
else
  fail "GET /.well-known/oauth-protected-resource/mcp" \
    "expected 200 JSON with authorization_servers, got $PRM"
fi

if ! MCP_CODE="$(curl -sS --max-time 20 -o /dev/null -D "$TMP/mcp-headers" -w '%{http_code}' \
  -X POST -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"ping"}' "https://${DOMAIN}/mcp")"; then
  fail "POST /mcp without token" "curl error"
elif [[ "$MCP_CODE" == "401" ]] &&
  grep -i '^www-authenticate:' "$TMP/mcp-headers" | grep -q 'resource_metadata'; then
  pass "POST /mcp without token" "$MCP_CODE + WWW-Authenticate resource_metadata"
else
  fail "POST /mcp without token" "expected 401 with WWW-Authenticate resource_metadata, got $MCP_CODE"
fi

# Hosted UI: any HTTP response proves DNS + TLS work.
AUTH_URL="https://auth.${DOMAIN}/login?client_id=x&response_type=code&redirect_uri=https://${DOMAIN}/callback"
if fetch "$AUTH_URL"; then
  pass "auth.${DOMAIN} /login responds" "$CODE"
else
  fail "auth.${DOMAIN} /login responds" "curl error"
fi

if ((FAILS > 0)); then
  echo "${FAILS} check(s) failed"
  exit 1
fi
echo "All checks passed"
