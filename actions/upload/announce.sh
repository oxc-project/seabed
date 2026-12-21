#!/usr/bin/env bash
# Announces a fork's workflow run to Seabed, which reads the run's seabed-fork-* artifacts from
# GitHub once it finishes. The request carries no credentials and nothing Seabed trusts: only
# which run to read. A failed announcement warns rather than failing the contributor's job.
set -euo pipefail

url=${SEABED_URL:-https://oxc-seabed.void.app}

payload=$(jq -cn \
    --arg repository "${GITHUB_REPOSITORY:?run this step in GitHub Actions}" \
    --arg run_id "${GITHUB_RUN_ID:?}" \
    --argjson run_attempt "${GITHUB_RUN_ATTEMPT:-1}" \
    '{repository: $repository, run_id: $run_id, run_attempt: $run_attempt}')

response=$(mktemp)
trap 'rm -f -- "$response"' EXIT
# Announcements are idempotent, so retrying is safe.
status=$(curl --silent --show-error --retry 3 --output "$response" --write-out '%{http_code}' \
    -H 'Content-Type: application/json' --data-binary @- "${url%/}/api/v1/fork-runs" <<< "$payload") || status=000

case "$status" in
    200 | 202)
        message="Seabed will read this run's counts from GitHub once it finishes, and report on the pull request."
        echo "::notice::$message"
        echo "$message" >> "$GITHUB_STEP_SUMMARY"
        ;;
    *)
        echo "::warning::Seabed didn't accept the announcement (HTTP $status): $(cat -- "$response" 2> /dev/null)"
        ;;
esac
