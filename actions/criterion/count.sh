#!/usr/bin/env bash
set -euo pipefail

benchmarks=${SEABED_BENCHMARKS:?pass the benchmarks input}
repeat=${SEABED_REPEAT:-1}
exclude=${SEABED_EXCLUDE:-}
tool=${SEABED_TOOL:-inscount}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}

# Each tool reports one number per benchmark, as `seabed.<key>=<n>` on stderr.
case "$tool" in
    inscount) bin=seabed-inscount key=instructions metric=instructions unit=instructions ;;
    valgrind) bin=seabed-valgrind key=cycles metric=cycles unit="estimated cycles" ;;
    *)
        echo "::error::tool must be inscount or valgrind, not '$tool'." >&2
        exit 1
        ;;
esac

# upload.sh checks too, but checking first skips forks and missing permissions before counting.
source "$(dirname -- "${BASH_SOURCE[0]}")/../upload/oidc.sh"
seabed_require_oidc

if [[ ! $repeat =~ ^[1-9][0-9]*$ ]]; then
    echo "::error::repeat must be a positive integer, not '$repeat'." >&2
    exit 1
fi

# grep exits with 2 on an invalid pattern, and with 1 when nothing matches.
if [[ -n $exclude ]]; then
    status=0
    grep -qE -- "$exclude" <<< "" 2> /dev/null || status=$?
    if ((status > 1)); then
        echo "::error::exclude isn't a valid extended regular expression: '$exclude'." >&2
        exit 1
    fi
fi

machine=$(uname -m)
if ! command -v "$bin" > /dev/null; then
    # The pinned release of each tool. A tool without one must already be on the path.
    version=
    case "$tool/$machine" in
        inscount/x86_64) version=v0.3.0 arch=amd64 sha256=d739a355b68d51919daf905333cc8e0b1e81e8f7d247e75e9d6d515d41582b84 ;;
        inscount/aarch64) version=v0.3.0 arch=arm64 sha256=0bca9ddb986d3a50328616fffe790ab46224f7702134ad34c00ec74a450aa72a ;;
        valgrind/x86_64) version=v0.1.0 arch=amd64 sha256=a0e892969714de538629105954c62e595095c547f5b92726af24a1ba30e274b2 ;;
        valgrind/aarch64) version=v0.1.0 arch=arm64 sha256=e5a06027a016bca6a1ab31b6de343b39b35fc85270cd1d7a62c48c3918f8005f ;;
        *) ;;
    esac
    if [[ -z $version ]]; then
        echo "::error::$bin has no release for $machine to install. Put it on the path first." >&2
        exit 1
    fi
    archive="$bin-$version-linux-$arch.tar.gz"
    install_dir="$temp/$bin"
    mkdir -p -- "$install_dir"
    curl --fail --silent --show-error --location --retry 3 -o "$install_dir/$archive" \
        "https://github.com/oxc-project/seabed/releases/download/$tool-$version/$archive"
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
# Benchmarks that match `exclude`.
excluded=0

# Sets `count` to what one run of the named benchmark measures, and `sections` to the number of
# measured sections it marked.
measure() {
    local exe=$1 name=$2
    if ! "$bin" -- "$exe" --test --exact "$name" < /dev/null > "$out" 2> "$err"; then
        cat -- "$out" "$err"
        echo "::endgroup::"
        echo "::error::$name failed under $bin." >&2
        exit 1
    fi
    cat -- "$out" "$err"
    # Criterion exits successfully without running anything when no benchmark matches.
    if ! grep -qxF "Testing $name" "$out"; then
        echo "::endgroup::"
        echo "::error::$exe --test --exact '$name' didn't run that benchmark." >&2
        exit 1
    fi
    count=$(sed -n "s/^seabed\\.$key=\\([0-9][0-9]*\\)\$/\\1/p" "$err")
    sections=$(sed -n 's/^seabed\.sections=\([0-9][0-9]*\)$/\1/p' "$err")
    if [[ ! $count =~ ^[0-9]+$ ]]; then
        echo "::endgroup::"
        echo "::error::$bin didn't report a count for $name." >&2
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
    if [[ -n $exclude ]]; then
        skipped=$(grep -E -- "$exclude" <<< "$names" || true)
        names=$(grep -Ev -- "$exclude" <<< "$names" || true)
        if [[ -n $skipped ]]; then
            while IFS= read -r name; do
                excluded=$((excluded + 1))
                echo "$name: excluded"
            done <<< "$skipped"
        fi
        [[ -n $names ]] || continue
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
                echo "::error::$name counted $first and then $count $unit, so it isn't deterministic." >&2
                exit 1
            fi
        done
        echo "::endgroup::"
        if [[ ${sections:-0} == 0 ]]; then
            unmarked=$((unmarked + 1))
            echo "$name: $first $unit in the whole process"
        else
            echo "$name: $first $unit in its routine"
        fi
        printf '%s\t%s\n' "$name" "$first" >> "$counts"
    done <<< "$names"
done <<< "$benchmarks"

duplicates=$(cut -f1 -- "$counts" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    echo "::error::Benchmarks listed more than once: $(paste -sd, - <<< "$duplicates")" >&2
    exit 1
fi

if [[ -n $exclude ]] && ((excluded == 0)); then
    echo "::warning::exclude matched no benchmarks: '$exclude'." >&2
fi

if [[ ! -s $counts ]]; then
    echo "::error::exclude skipped every benchmark, so there is nothing to upload." >&2
    exit 1
fi

if ((unmarked > 0)); then
    echo "::warning::$unmarked benchmarks counted their whole process, setup included. Build them with criterion2's callgrind feature to count only each routine." >&2
fi

results="$temp/seabed-criterion.json"
jq -Rn --arg metric "$metric" \
    '{metric: $metric, benchmarks: [inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries}' \
    < "$counts" > "$results"

SEABED_RESULTS=$results bash "$(dirname -- "${BASH_SOURCE[0]}")/../upload/upload.sh"
