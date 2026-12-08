#!/usr/bin/env bash
# Build the web app against a deployed Notes stack and publish it to S3/CloudFront.
# Usage: scripts/deploy-web.sh <dev|prod>
set -euo pipefail

REGION=us-east-1
STAGE="${1:-}"
case "$STAGE" in
  dev | prod) ;;
  *)
    echo "usage: $0 <dev|prod>" >&2
    exit 2
    ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
STACK="Notes-${STAGE}"
cd "$ROOT"

# One describe-stacks call; outputs come back as "Key<TAB>Value" lines.
echo "==> Reading outputs of ${STACK}"
OUTPUTS="$(aws cloudformation describe-stacks \
  --region "$REGION" --stack-name "$STACK" \
  --query 'Stacks[0].Outputs[].[OutputKey,OutputValue]' --output text)"

output() {
  local value
  value="$(awk -F'\t' -v k="$1" '$1 == k { print $2 }' <<<"$OUTPUTS")"
  if [[ -z "$value" ]]; then
    echo "error: output '$1' missing from stack ${STACK}" >&2
    exit 1
  fi
  printf '%s' "$value"
}

POOL_ID="$(output UserPoolId)"
CLIENT_ID="$(output UserPoolClientId)"
AUTH_DOMAIN="$(output AuthDomainName)"
BUCKET="$(output WebBucketName)"
DIST_ID="$(output DistributionId)"
MCP_URL="$(output McpUrl)"
MCP_CLIENT_ID="$(output McpClientId)"

echo "==> Building web (bucket=${BUCKET}, distribution=${DIST_ID})"
rm -rf "$ROOT/web/dist"
VITE_POOL_ID="$POOL_ID" \
  VITE_CLIENT_ID="$CLIENT_ID" \
  VITE_AUTH_DOMAIN="$AUTH_DOMAIN" \
  VITE_MCP_URL="$MCP_URL" \
  VITE_MCP_CLIENT_ID="$MCP_CLIENT_ID" \
  pnpm --filter web build

DIST="$ROOT/web/dist"
if [[ ! -f "$DIST/index.html" ]]; then
  echo "error: $DIST/index.html not found after build" >&2
  exit 1
fi

# 1) Hashed assets: immutable, long-lived. Done first so index.html never
#    references files that are not yet uploaded.
if [[ -d "$DIST/assets" ]]; then
  echo "==> Syncing hashed assets"
  aws s3 sync "$DIST/assets" "s3://${BUCKET}/assets" --delete \
    --cache-control 'public,max-age=31536000,immutable'
fi

# 2) Other non-hashed top-level files (favicon, manifest, ...): always revalidate.
echo "==> Syncing other top-level files"
aws s3 sync "$DIST" "s3://${BUCKET}" --delete \
  --exclude 'assets/*' --exclude 'index.html' \
  --cache-control 'no-cache'

# 3) index.html last, never cached.
echo "==> Uploading index.html"
aws s3 cp "$DIST/index.html" "s3://${BUCKET}/index.html" \
  --cache-control 'no-cache' --content-type 'text/html; charset=utf-8'

echo "==> Invalidating CloudFront"
INVALIDATION_ID="$(aws cloudfront create-invalidation \
  --distribution-id "$DIST_ID" --paths '/*' \
  --query 'Invalidation.Id' --output text)"
echo "Invalidation: ${INVALIDATION_ID}"

if [[ "${WAIT:-0}" == "1" ]]; then
  echo "==> Waiting for invalidation to complete"
  aws cloudfront wait invalidation-completed \
    --distribution-id "$DIST_ID" --id "$INVALIDATION_ID"
  echo "Invalidation complete"
fi

echo "Deployed ${STAGE}. Run: scripts/smoke.sh <domain>"
