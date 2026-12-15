#!/usr/bin/env bash
set -euo pipefail

benchmarks=${SEABED_BENCHMARKS:?pass the benchmarks input}
repeat=${SEABED_REPEAT:-1}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}

# upload.sh checks too, but checking first skips forks and missing permissions before counting.
source "$(dirname -- "${BASH_SOURCE[0]}")/../upload/oidc.sh"
seabed_require_oidc

if [[ ! $repeat =~ ^[1-9][0-9]*$ ]]; then
    echo "::error::repeat must be a positive integer, not '$repeat'." >&2
    exit 1
fi

machine=$(uname -m)
if ! command -v seabed-inscount > /dev/null; then
    version=v0.2.0
    case "$machine" in
        x86_64) arch=amd64 sha256=765afb7545ba5945f905ba4cda4b101b767864f706b5bc913faee4c765e5fa61 ;;
        aarch64) arch=arm64 sha256=4ba5cd1767d2350bc8c0ddc5ad4f93742e4ddba08f65c08f5f9cd290a7ea3fe7 ;;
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
# Benchmarks that don't mark their routine, so their counts cover the whole process.
unmarked=0

# Sets `count` to the instructions one run of the named benchmark executes, and `sections` to the
# number of measured sections it marked.
measure() {
    local exe=$1 name=$2
    if ! seabed-inscount -- "$exe" --test --exact "$name" < /dev/null > "$out" 2> "$err"; then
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
    sections=$(sed -n 's/^seabed\.sections=\([0-9][0-9]*\)$/\1/p' "$err")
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
        if [[ ${sections:-0} == 0 ]]; then
            unmarked=$((unmarked + 1))
            echo "$name: $first instructions in the whole process"
        else
            echo "$name: $first instructions in its routine"
        fi
        printf '%s\t%s\n' "$name" "$first" >> "$counts"
    done <<< "$names"
done <<< "$benchmarks"

duplicates=$(cut -f1 -- "$counts" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    echo "::error::Benchmarks listed more than once: $(paste -sd, - <<< "$duplicates")" >&2
    exit 1
fi

if ((unmarked > 0)); then
    echo "::warning::$unmarked benchmarks counted their whole process, setup included. Build them with criterion2's callgrind feature to count only each routine." >&2
fi

results="$temp/seabed-criterion.json"
jq -Rn '{benchmarks: [inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries}' \
    < "$counts" > "$results"

SEABED_RESULTS=$results bash "$(dirname -- "${BASH_SOURCE[0]}")/../upload/upload.sh"
