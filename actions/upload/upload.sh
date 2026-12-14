#!/usr/bin/env bash
set -euo pipefail

results=${SEABED_RESULTS:?pass the results input}
url=${SEABED_URL:-https://oxc-seabed.void.app}
event=${GITHUB_EVENT_PATH:?run this step in GitHub Actions}

if [[ -z ${ACTIONS_ID_TOKEN_REQUEST_URL:-} ]]; then
    head_repo=$(jq -r '.pull_request.head.repo.full_name // empty' "$event")
    if [[ -n $head_repo && $head_repo != "$GITHUB_REPOSITORY" ]]; then
        echo "::notice::Skipping the Seabed upload: GitHub doesn't issue OIDC tokens to pull requests from forks."
        exit 0
    fi
    echo "::error::Grant the job 'id-token: write' so it can authenticate to Seabed." >&2
    exit 1
fi

arch=${SEABED_ARCH:-}
if [[ -z $arch ]]; then
    case "$(uname -m)" in
        x86_64) arch=amd64 ;;
        aarch64 | arm64) arch=arm64 ;;
        *)
            echo "::error::Unsupported architecture: $(uname -m)" >&2
            exit 1
            ;;
    esac
fi

if ! jq -e '.benchmarks | type == "object" and length > 0' "$results" > /dev/null; then
    echo "::error::$results must contain a non-empty \"benchmarks\" object." >&2
    exit 1
fi

token=$(curl --fail --silent --show-error --retry 3 \
    -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
    "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=seabed" | jq -r .value)
echo "::add-mask::$token"

# The base is the pull request's base commit, or the previous tip for a push.
payload=$(jq -cn --arg arch "$arch" --slurpfile event "$event" --slurpfile results "$results" '
    ($event[0]) as $e
    | {arch: $arch, benchmarks: $results[0].benchmarks}
    + (if $e.pull_request.head.sha then {head_sha: $e.pull_request.head.sha} else {} end)
    + (($e.pull_request.base.sha // $e.before // "") as $base
        | if ($base | test("^[0-9a-f]{40}$")) and ($base | test("^0+$") | not)
          then {base_sha: $base} else {} end)')

response=$(mktemp)
trap 'rm -f -- "$response"' EXIT
# Uploads are idempotent, so retrying a POST is safe.
status=$(curl --silent --show-error --retry 3 --output "$response" --write-out '%{http_code}' \
    -H "Authorization: Bearer $token" -H 'Content-Type: application/json' \
    --data-binary @- "${url%/}/api/v1/uploads" <<< "$payload")
if [[ $status != 200 ]]; then
    echo "::error::Seabed rejected the upload with HTTP $status: $(cat -- "$response")" >&2
    exit 1
fi

report=$(jq -r .url "$response")
echo "Seabed report: $report"
echo "url=$report" >> "$GITHUB_OUTPUT"
jq -r .markdown "$response" >> "$GITHUB_STEP_SUMMARY"
