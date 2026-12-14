#!/usr/bin/env bash
set -euo pipefail

url=${SEABED_URL:-https://oxc-seabed.void.app}

source "$(dirname -- "${BASH_SOURCE[0]}")/../upload/oidc.sh"
seabed_require_oidc
seabed_token

response=$(mktemp)
trap 'rm -f -- "$response"' EXIT
# Publishing is idempotent, so retrying a POST is safe.
status=$(curl --silent --show-error --retry 3 --output "$response" --write-out '%{http_code}' \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    --data-binary '{}' "${url%/}/api/v1/publish")
case $status in
    200) jq -r '.runs[] | "Seabed report (\(.arch)): \(.url)"' "$response" ;;
    404)
        echo "::warning::Seabed has no counts for $GITHUB_SHA, so there's nothing to publish."
        ;;
    *)
        echo "::error::Seabed rejected the publish with HTTP $status: $(cat -- "$response")" >&2
        exit 1
        ;;
esac
