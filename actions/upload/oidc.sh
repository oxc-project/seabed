# Sourced by the Seabed actions' scripts.

# Returns when the job can get an OIDC token. Exits successfully with a notice on pull requests
# from forks, which GitHub gives no token, and fails when the job lacks `id-token: write`.
seabed_require_oidc() {
    [[ -n ${ACTIONS_ID_TOKEN_REQUEST_URL:-} ]] && return
    local head_repo
    head_repo=$(jq -r '.pull_request.head.repo.full_name // empty' "${GITHUB_EVENT_PATH:?run this step in GitHub Actions}")
    if [[ -n $head_repo && $head_repo != "$GITHUB_REPOSITORY" ]]; then
        echo "::notice::Skipping Seabed: GitHub doesn't issue OIDC tokens to pull requests from forks."
        exit 0
    fi
    echo "::error::Grant the job 'id-token: write' so it can authenticate to Seabed." >&2
    exit 1
}

# Sets `token` to a masked OIDC token for Seabed.
seabed_token() {
    token=$(curl --fail --silent --show-error --retry 3 \
        -H "Authorization: bearer $ACTIONS_ID_TOKEN_REQUEST_TOKEN" \
        "$ACTIONS_ID_TOKEN_REQUEST_URL&audience=seabed" | jq -r .value)
    echo "::add-mask::$token"
}
