#!/usr/bin/env bash
# Run the Flutter app against an environment.
#   ./run.sh dev                 # dev stack
#   ./run.sh prod -d linux       # extra args go to `flutter run`
#   APPLE_ENABLED=true ./run.sh dev   # also offer Sign in with Apple (needs the IdP in Cognito)
# The values are public identifiers (Cognito public client, no secret).
set -euo pipefail

env="${1:-}"
case "$env" in
  dev)
    API_BASE=https://dev.assistant-mcp.com
    AUTH_DOMAIN=auth.dev.assistant-mcp.com
    CLIENT_ID=1sv5jobhq9763svjh14niicru
    ;;
  prod)
    API_BASE=https://assistant-mcp.com
    AUTH_DOMAIN=auth.assistant-mcp.com
    CLIENT_ID=5mfpaf9h9stuhvnviuga3vstv2
    ;;
  *)
    echo "usage: $0 <dev|prod> [flutter run args...]" >&2
    exit 2
    ;;
esac
shift

cd "$(dirname "$0")"
exec flutter run \
  --dart-define=API_BASE="$API_BASE" \
  --dart-define=AUTH_DOMAIN="$AUTH_DOMAIN" \
  --dart-define=CLIENT_ID="$CLIENT_ID" \
  --dart-define=APPLE_ENABLED="${APPLE_ENABLED:-false}" \
  "$@"
