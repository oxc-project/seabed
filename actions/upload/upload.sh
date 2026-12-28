#!/usr/bin/env bash
set -euo pipefail

results=${SEABED_RESULTS:?pass the results input}
url=${SEABED_URL:-https://oxc-seabed.void.app}
event=${GITHUB_EVENT_PATH:?run this step in GitHub Actions}

# shellcheck source=actions/upload/oidc.sh
source "$(dirname -- "${BASH_SOURCE[0]}")/oidc.sh"
seabed_auth_mode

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

# The input wins over the file's "metric"; counts are instructions unless either says otherwise.
metric=${SEABED_METRIC:-$(jq -r '.metric // "instructions"' "$results")}
case "$metric" in
    instructions | cycles | size | peak | memory | allocations) ;;
    *)
        echo "::error::metric must be instructions, cycles, size, peak, memory or allocations, not '$metric'." >&2
        exit 1
        ;;
esac

# The base is the pull request's base commit, or the previous tip for a push.
payload=$(jq -cn --arg arch "$arch" --arg metric "$metric" --slurpfile event "$event" --slurpfile results "$results" '
    ($event[0]) as $e
    | {arch: $arch, metric: $metric, benchmarks: $results[0].benchmarks}
    + (if $e.pull_request.head.sha then {head_sha: $e.pull_request.head.sha} else {} end)
    + (($e.pull_request.base.sha // $e.before // "") as $base
        | if ($base | test("^[0-9a-f]{40}$")) and ($base | test("^0+$") | not)
          then {base_sha: $base} else {} end)')

# A fork's job can't authenticate, so it saves the upload with the merge commit and pull request
# it measured. The action uploads the directory as an artifact and announces the run; Seabed checks
# both claims against GitHub before it stores anything.
if [[ $seabed_mode == fork ]]; then
    seabed_fork_dir
    file=$(mktemp "$SEABED_FORK_DIR/$metric-$arch-XXXXXXXX")
    jq -c --arg sha "$GITHUB_SHA" --slurpfile event "$event" \
        '. + {sha: $sha, pr_number: $event[0].pull_request.number}' <<< "$payload" > "$file"
    mv -- "$file" "$file.json"
    echo "Saved $metric counts for Seabed to read from this run: pull requests from forks get no OIDC token to upload with."
    exit 0
fi

seabed_token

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
