#!/usr/bin/env bash
set -euo pipefail

benchmarks=${SEABED_BENCHMARKS:?pass the benchmarks input}
repeat=${SEABED_REPEAT:-1}
exclude=${SEABED_EXCLUDE:-}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}

# The tools to run, separated by spaces, commas or newlines. `tool` is the older single-tool input.
if [[ -n ${SEABED_TOOLS:-} && -n ${SEABED_TOOL:-} ]]; then
    echo "::error::Set tools or tool, not both." >&2
    exit 1
fi
read -r -a tools <<< "$(tr ',\n' '  ' <<< "${SEABED_TOOLS:-${SEABED_TOOL:-inscount}}")"
if ((${#tools[@]} == 0)); then
    echo "::error::tools lists no tools." >&2
    exit 1
fi
duplicate_tools=$(printf '%s\n' "${tools[@]}" | sort | uniq -d)
if [[ -n $duplicate_tools ]]; then
    echo "::error::tools lists $(paste -sd, - <<< "$duplicate_tools") more than once." >&2
    exit 1
fi

# Every tool Seabed supports. Each reports one number per benchmark as `seabed.<key>=<n>` on stderr,
# which Seabed stores as <metric>. To add a tool, add it here and pin its release in `install_tool`.
describe() {
    case "$1" in
        inscount) bin=seabed-inscount key=instructions metric=instructions unit=instructions ;;
        valgrind) bin=seabed-valgrind key=cycles metric=cycles unit="estimated cycles" ;;
        *) return 1 ;;
    esac
}
for tool in "${tools[@]}"; do
    if ! describe "$tool"; then
        echo "::error::Unknown tool '$tool'. Seabed's tools are inscount and valgrind." >&2
        exit 1
    fi
done

# upload.sh checks too, but checking first fails on missing permissions before counting. A fork's
# tools all save into one directory, which the action uploads as one artifact.
source "$(dirname -- "${BASH_SOURCE[0]}")/../upload/oidc.sh"
seabed_auth_mode
if [[ $seabed_mode == fork ]]; then
    seabed_fork_dir
fi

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
# Puts the tool on the path, from its pinned release unless it's there already.
install_tool() {
    local tool=$1 version='' arch='' sha256=''
    describe "$tool"
    command -v "$bin" > /dev/null && return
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
    local archive="$bin-$version-linux-$arch.tar.gz" install_dir="$temp/$bin"
    mkdir -p -- "$install_dir"
    curl --fail --silent --show-error --location --retry 3 -o "$install_dir/$archive" \
        "https://github.com/oxc-project/seabed/releases/download/$tool-$version/$archive"
    echo "$sha256  $install_dir/$archive" | sha256sum --check --quiet -
    tar -xzf "$install_dir/$archive" -C "$install_dir"
    PATH="$install_dir:$PATH"
}
for tool in "${tools[@]}"; do
    install_tool "$tool"
done

work=$(mktemp -d)
out="$work/out"
err="$work/err"
# The benchmarks to count, as executable<TAB>name, in order.
selected="$work/selected"
: > "$selected"
trap 'rm -rf -- "$work"' EXIT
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
        printf '%s\t%s\n' "$exe" "$name" >> "$selected"
    done <<< "$names"
done <<< "$benchmarks"

duplicates=$(cut -f2 -- "$selected" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    echo "::error::Benchmarks listed more than once: $(paste -sd, - <<< "$duplicates")" >&2
    exit 1
fi

if [[ -n $exclude ]] && ((excluded == 0)); then
    echo "::warning::exclude matched no benchmarks: '$exclude'." >&2
fi

if [[ ! -s $selected ]]; then
    echo "::error::exclude skipped every benchmark, so there is nothing to upload." >&2
    exit 1
fi

# Counts every benchmark with each tool. Uploads wait until every tool has counted, so a tool
# that fails leaves nothing half uploaded.
for tool in "${tools[@]}"; do
    describe "$tool"
    counts="$work/$tool.tsv"
    : > "$counts"
    # Benchmarks that don't mark their routine, so their counts cover the whole process.
    unmarked=0
    while IFS=$'\t' read -r exe name; do
        echo "::group::$name ($tool)"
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
    done < "$selected"

    if ((unmarked > 0)); then
        echo "::warning::$unmarked benchmarks counted their whole process under $bin, setup included. Build them with criterion2's callgrind feature to count only each routine." >&2
    fi

    jq -Rn --arg metric "$metric" \
        '{metric: $metric, benchmarks: [inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries}' \
        < "$counts" > "$temp/seabed-criterion-$tool.json"
done

for tool in "${tools[@]}"; do
    SEABED_RESULTS="$temp/seabed-criterion-$tool.json" bash "$(dirname -- "${BASH_SOURCE[0]}")/../upload/upload.sh"
done
