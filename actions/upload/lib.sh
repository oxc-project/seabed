# shellcheck shell=bash
# The scripts that source this file read the variables it sets.
# shellcheck disable=SC2034
# Sourced by the Seabed actions' scripts.

# Reports an error on the job and ends the script.
seabed_fail() {
    echo "::error::$1" >&2
    exit 1
}

# Sets `seabed_mode`: `oidc` when the job can get an OIDC token, or `fork` on a pull request from a
# fork, which GitHub gives no token. A fork's counts go into an artifact that Seabed reads from
# GitHub once the run finishes. Fails when any other job lacks `id-token: write`.
seabed_auth_mode() {
    if [[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL:-} ]]; then
        seabed_mode=oidc
        return
    fi
    local head_repo
    head_repo=$(jq -r '.pull_request.head.repo.full_name // empty' "${GITHUB_EVENT_PATH:?run this step in GitHub Actions}")
    if [[ -n $head_repo && $head_repo != "$GITHUB_REPOSITORY" ]]; then
        seabed_mode=fork
        return
    fi
    seabed_fail "Grant the job 'id-token: write' so it can authenticate to Seabed."
}

# Creates the directory a fork's step saves its counts in, once per step, and names the artifact
# the action uploads it as. Names are unique, since a run's artifacts must be.
seabed_fork_dir() {
    [[ -n ${SEABED_FORK_DIR:-} ]] && return
    SEABED_FORK_DIR=$(mktemp -d "${RUNNER_TEMP:?run this step in GitHub Actions}/seabed-fork.XXXXXXXX")
    export SEABED_FORK_DIR
    {
        echo "fork-dir=$SEABED_FORK_DIR"
        echo "fork-artifact=seabed-fork-${GITHUB_JOB}-${GITHUB_RUN_ATTEMPT}-${SEABED_FORK_DIR##*.}"
    } >> "$GITHUB_OUTPUT"
}

# Sets `token` to a masked OIDC token for Seabed.
seabed_token() {
    token=$(curl --fail --silent --show-error --retry 3 \
        -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
        "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=seabed" | jq -r '.value // empty')
    if [[ -z $token ]]; then
        seabed_fail "GitHub's OIDC token response has no token."
    fi
    echo "::add-mask::$token"
}

# Reads name<TAB>number lines on stdin and prints the results file upload.sh reads,
# {"metric": <metric>, "benchmarks": {<name>: <number>}}, taking each number from the given
# tab-separated field after the name, counting from 1.
seabed_results() {
    jq -Rn --arg metric "$1" --argjson field "$2" \
        '{metric: $metric, benchmarks: [inputs | split("\t") | {key: .[0], value: (.[$field] | tonumber)}] | from_entries}'
}
