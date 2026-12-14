#!/usr/bin/env bash
set -euo pipefail

benchmarks=${SEABED_BENCHMARKS:?pass the benchmarks input}
repeat=${SEABED_REPEAT:-1}
event=${GITHUB_EVENT_PATH:?run this step in GitHub Actions}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}

# The same check as upload.sh, made first so that forks and missing permissions fail fast.
if [[ -z ${ACTIONS_ID_TOKEN_REQUEST_URL:-} ]]; then
    head_repo=$(jq -r '.pull_request.head.repo.full_name // empty' "$event")
    if [[ -n $head_repo && $head_repo != "$GITHUB_REPOSITORY" ]]; then
        echo "::notice::Skipping Seabed: GitHub doesn't issue OIDC tokens to pull requests from forks."
        exit 0
    fi
    echo "::error::Grant the job 'id-token: write' so it can authenticate to Seabed." >&2
    exit 1
fi

if [[ ! $repeat =~ ^[1-9][0-9]*$ ]]; then
    echo "::error::repeat must be a positive integer, not '$repeat'." >&2
    exit 1
fi

machine=$(uname -m)
if ! command -v seabed-inscount > /dev/null; then
    version=v0.1.0
    case "$machine" in
        x86_64) arch=amd64 sha256=da8ad414ee38f39db1153fffe4e7e62bf151d4ec069b343853056b5b85f49eba ;;
        aarch64) arch=arm64 sha256=50f6abb30d7a5cda9fc8ab28537e4fac3ea89ba095299aa0345d1298b0fcf5b1 ;;
        *)
            echo "::error::seabed-inscount doesn't support $machine." >&2
            exit 1
            ;;
    esac
    archive="seabed-inscount-$version-linux-$arch.tar.gz"
    install_dir="$temp/seabed-inscount"
    mkdir -p -- "$install_dir"
    curl --fail --silent --show-error --location --retry 3 -o "$install_dir/$archive" \
        "https://github.com/oxc-project/seabed/releases/download/inscount-$version/$archive"
    echo "$sha256  $install_dir/$archive" | sha256sum --check --quiet -
    tar -xzf "$install_dir/$archive" -C "$install_dir"
    PATH="$install_dir:$PATH"
fi

out=$(mktemp)
err=$(mktemp)
counts=$(mktemp)
trap 'rm -f -- "$out" "$err" "$counts"' EXIT

# Sets `count` to the instructions one run of the named benchmark executes.
measure() {
    local exe=$1 name=$2
    # The transformer hashes arena addresses, so randomized addresses would change the count.
    if ! setarch "$machine" -R seabed-inscount -- "$exe" --test --exact "$name" < /dev/null > "$out" 2> "$err"; then
        cat -- "$out" "$err"
        echo "::endgroup::"
        echo "::error::$name failed under seabed-inscount." >&2
        exit 1
    fi
    cat -- "$out" "$err"
    # Criterion exits successfully without running anything when no benchmark matches.
    if ! grep -qxF "Testing $name" "$out"; then
        echo "::endgroup::"
        echo "::error::$exe --test --exact '$name' didn't run that benchmark." >&2
        exit 1
    fi
    count=$(sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' "$err")
    if [[ ! $count =~ ^[0-9]+$ ]]; then
        echo "::endgroup::"
        echo "::error::seabed-inscount didn't report a count for $name." >&2
        exit 1
    fi
}

while IFS= read -r exe; do
    [[ -n $exe ]] || continue
    if [[ ! -x $exe ]]; then
        echo "::error::$exe isn't an executable." >&2
        exit 1
    fi

    # Listing also downloads and caches the inputs, which keeps network work out of the counts.
    echo "::group::List $exe"
    if ! listing=$("$exe" --list < /dev/null); then
        echo "::endgroup::"
        echo "::error::$exe --list failed." >&2
        exit 1
    fi
    echo "$listing"
    echo "::endgroup::"
    names=$(sed -n 's/: benchmark$//p' <<< "$listing")
    if [[ -z $names ]]; then
        echo "::error::$exe lists no benchmarks." >&2
        exit 1
    fi

    while IFS= read -r name; do
        echo "::group::$name"
        first=
        for ((run = 1; run <= repeat; run++)); do
            measure "$exe" "$name"
            if [[ -z $first ]]; then
                first=$count
            elif [[ $count != "$first" ]]; then
                echo "::endgroup::"
                echo "::error::$name counted $first and then $count instructions, so it isn't deterministic." >&2
                exit 1
            fi
        done
        echo "::endgroup::"
        echo "$name: $first instructions"
        printf '%s\t%s\n' "$name" "$first" >> "$counts"
    done <<< "$names"
done <<< "$benchmarks"

duplicates=$(cut -f1 -- "$counts" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    echo "::error::Benchmarks listed more than once: $(paste -sd, - <<< "$duplicates")" >&2
    exit 1
fi

results="$temp/seabed-criterion.json"
jq -Rn '{benchmarks: [inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries}' \
    < "$counts" > "$results"

SEABED_RESULTS=$results bash "$(dirname -- "${BASH_SOURCE[0]}")/../upload/upload.sh"
