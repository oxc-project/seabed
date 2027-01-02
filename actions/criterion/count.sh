#!/usr/bin/env bash
set -euo pipefail

benchmarks=${SEABED_BENCHMARKS:?pass the benchmarks input}
repeat=${SEABED_REPEAT:-1}
exclude=${SEABED_EXCLUDE:-}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=actions/upload/lib.sh
source "$here/../upload/lib.sh"
# upload.sh reads these too. Only the action's own values reach it, not ones the job set: each
# upload names its metric, the architecture is the runner's, and a fork's step saves into a
# directory of its own, which every upload from this step shares.
unset SEABED_METRIC SEABED_ARCH SEABED_FORK_DIR

# The tools to run, separated by spaces, commas or newlines.
read -r -a tools <<< "$(tr ',\n' '  ' <<< "${SEABED_TOOLS:-inscount}")"
if ((${#tools[@]} == 0)); then
    seabed_fail "tools lists no tools."
fi
duplicate_tools=$(printf '%s\n' "${tools[@]}" | sort | uniq -d)
if [[ -n $duplicate_tools ]]; then
    seabed_fail "tools lists $(paste -sd, - <<< "$duplicate_tools") more than once."
fi

# `size` uploads each executable's size in bytes. It runs nothing, so it isn't one of the tools that
# measure benchmarks, and listing only `size` neither installs nor runs anything.
size=false
measuring=()
for tool in "${tools[@]}"; do
    if [[ $tool == size ]]; then
        size=true
    else
        measuring+=("$tool")
    fi
done
tools=(${measuring[@]+"${measuring[@]}"})

# `describe` and the pinned releases.
# shellcheck source=actions/criterion/tools.sh
source "$here/tools.sh"
for tool in ${tools[@]+"${tools[@]}"}; do
    if ! describe "$tool"; then
        seabed_fail "Unknown tool '$tool'. Seabed's tools are inscount, valgrind, memory and size."
    fi
done

# upload.sh checks too, but checking first fails on missing permissions before counting. A fork's
# tools all save into one directory, which the action uploads as one artifact.
seabed_auth_mode
if [[ $seabed_mode == fork ]]; then
    seabed_fork_dir
fi

if [[ ! $repeat =~ ^[1-9][0-9]*$ ]]; then
    seabed_fail "repeat must be a positive integer, not '$repeat'."
fi

# grep exits with 2 on an invalid pattern, and with 1 when nothing matches.
if [[ -n $exclude ]]; then
    status=0
    grep -qE -- "$exclude" <<< "" 2> /dev/null || status=$?
    if ((status > 1)); then
        seabed_fail "exclude isn't a valid extended regular expression: '$exclude'."
    fi
fi

machine=$(uname -m)
# The directory each release archive is installed in, by archive name.
declare -A installed=()
# Sets `tool_path` to the tool's executable: the one on the path when it's there, or else the one
# from its pinned release, which it installs. Each step downloads into a new directory and checks
# the archive's SHA-256, so files left elsewhere in the runner's temporary directory are never
# used, and the tool isn't added to the path, so it doesn't hide another tool's executable there.
install_tool() {
    local tool=$1 version='' arch='' sha256=''
    describe "$tool"
    if tool_path=$(command -v "$bin"); then
        return
    fi
    if ! pin_tool "$tool" "$machine"; then
        seabed_fail "$bin has no release for $machine to install. Put it on the path first."
    fi
    local archive="seabed-$release-$version-linux-$arch.tar.gz" install_dir
    # Tools from the same archive share one download.
    install_dir=${installed[$archive]:-}
    if [[ -z $install_dir ]]; then
        install_dir=$(mktemp -d "$temp/seabed-$release-$version.XXXXXXXX")
        curl --fail --silent --show-error --location --retry 3 -o "$install_dir/$archive" \
            "$(release_url "$release" "$version" "$archive")"
        echo "$sha256  $install_dir/$archive" | sha256sum --check --quiet -
        tar -xzf "$install_dir/$archive" -C "$install_dir"
        installed[$archive]=$install_dir
    fi
    if [[ ! -x $install_dir/$bin ]]; then
        seabed_fail "$archive doesn't include $bin."
    fi
    tool_path=$install_dir/$bin
}
# The executable for each of `tools`, at the same position.
tool_paths=()
for i in "${!tools[@]}"; do
    install_tool "${tools[i]}"
    tool_paths[i]=$tool_path
    echo "${tools[i]}: $tool_path"
done

work=$(mktemp -d)
out="$work/out"
err="$work/err"
# The benchmarks to count, as executable<TAB>name, in order.
selected="$work/selected"
: > "$selected"
trap 'rm -rf -- "$work"' EXIT
# name<TAB>bytes for each executable, for `size`.
sizes="$work/sizes"
: > "$sizes"

# An executable's name for `size`: its file name without the hash cargo appends to bench
# executables in target/*/deps, so `parser-0123456789abcdef` is `parser` on every commit.
size_name() {
    local name=${1##*/}
    if [[ $name =~ ^(.+)-[0-9a-f]{16}$ ]]; then
        name=${BASH_REMATCH[1]}
    fi
    printf '%s' "$name"
}
# Benchmarks that match `exclude`.
excluded=0

# Sets `counts` to what one run of the named benchmark measures, one number for each of `keys`
# separated by tabs, and `sections` to the number of measured sections it marked.
measure() {
    local exe=$1 name=$2
    if ! "$tool_path" -- "$exe" --test --exact "$name" < /dev/null > "$out" 2> "$err"; then
        cat -- "$out" "$err"
        echo "::endgroup::"
        seabed_fail "$name failed under $bin."
    fi
    cat -- "$out" "$err"
    # Criterion exits successfully without running anything when no benchmark matches.
    if ! grep -qxF "Testing $name" "$out"; then
        echo "::endgroup::"
        seabed_fail "$exe --test --exact '$name' didn't run that benchmark."
    fi
    local key count
    counts=
    for key in "${keys[@]}"; do
        count=$(sed -n "s/^seabed\\.$key=\\([0-9][0-9]*\\)\$/\\1/p" "$err")
        if [[ ! $count =~ ^[0-9]+$ ]]; then
            echo "::endgroup::"
            seabed_fail "$bin didn't report $key for $name."
        fi
        counts+=${counts:+$'\t'}$count
    done
    sections=$(sed -n 's/^seabed\.sections=\([0-9][0-9]*\)$/\1/p' "$err")
}

while IFS= read -r exe; do
    [[ -n $exe ]] || continue
    if [[ ! -x $exe ]]; then
        seabed_fail "$exe isn't an executable."
    fi
    if [[ $size == true ]]; then
        bytes=$(wc -c < "$exe" | tr -d '[:space:]')
        echo "$(size_name "$exe"): $bytes bytes"
        printf '%s\t%s\n' "$(size_name "$exe")" "$bytes" >> "$sizes"
    fi
    # Only `size`: nothing to list or run.
    ((${#tools[@]} > 0)) || continue

    # Listing also downloads and caches the inputs, which keeps network work out of the counts.
    echo "::group::List $exe"
    if ! listing=$("$exe" --list < /dev/null); then
        echo "::endgroup::"
        seabed_fail "$exe --list failed."
    fi
    echo "$listing"
    echo "::endgroup::"
    names=$(sed -n 's/: benchmark$//p' <<< "$listing")
    if [[ -z $names ]]; then
        seabed_fail "$exe lists no benchmarks."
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

if [[ $size == true ]]; then
    duplicates=$(cut -f1 -- "$sizes" | sort | uniq -d)
    if [[ -n $duplicates ]]; then
        seabed_fail "Executables with the same name for size: $(paste -sd, - <<< "$duplicates"). Measure them with the size action and name each one."
    fi
fi

duplicates=$(cut -f2 -- "$selected" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    seabed_fail "Benchmarks listed more than once: $(paste -sd, - <<< "$duplicates")"
fi

if [[ -n $exclude ]] && ((${#tools[@]} > 0 && excluded == 0)); then
    echo "::warning::exclude matched no benchmarks: '$exclude'." >&2
fi

if ((${#tools[@]} > 0)) && [[ ! -s $selected ]]; then
    seabed_fail "exclude skipped every benchmark, so there is nothing to upload."
fi

# Prints tab-separated counts, one for each of `keys`, with their units, as "9 bytes of peak growth, 2 allocations".
spell() {
    local values i out=
    read -r -a values <<< "$1"
    for i in "${!keys[@]}"; do
        out+="${out:+, }${values[i]} ${units[i]}"
    done
    echo "$out"
}

# Every metric to upload. Each has its results in $temp/seabed-criterion-<metric>.json.
results=()
if [[ $size == true ]]; then
    seabed_results size 1 < "$sizes" > "$temp/seabed-criterion-size.json"
    results+=(size)
fi
# Counts every benchmark with each tool. Uploads wait until every tool has counted, so a tool
# that fails leaves nothing half uploaded.
for i in "${!tools[@]}"; do
    tool=${tools[i]} tool_path=${tool_paths[i]}
    describe "$tool"
    # name<TAB>count for each of `keys`.
    table="$work/$tool.tsv"
    : > "$table"
    # Benchmarks that don't mark their routine, so their counts cover the whole process.
    unmarked=0
    while IFS=$'\t' read -r exe name; do
        echo "::group::$name ($tool)"
        first=
        for ((run = 1; run <= repeat; run++)); do
            measure "$exe" "$name"
            if [[ -z $first ]]; then
                first=$counts
            elif [[ $counts != "$first" ]]; then
                echo "::endgroup::"
                seabed_fail "$name measured $(spell "$first") and then $(spell "$counts"), so it isn't deterministic."
            fi
        done
        echo "::endgroup::"
        summary=$(spell "$first")
        if [[ ${sections:-0} == 0 ]]; then
            unmarked=$((unmarked + 1))
            echo "$name: $summary in the whole process"
        else
            echo "$name: $summary in its routine"
        fi
        printf '%s\t%s\n' "$name" "$first" >> "$table"
    done < "$selected"

    if ((unmarked > 0)); then
        echo "::warning::$unmarked benchmarks counted their whole process under $bin, setup included. Build them with criterion2's callgrind feature to count only each routine." >&2
    fi

    for m in "${!metrics[@]}"; do
        seabed_results "${metrics[m]}" "$((m + 1))" < "$table" > "$temp/seabed-criterion-${metrics[m]}.json"
        results+=("${metrics[m]}")
    done
done

for metric in "${results[@]}"; do
    SEABED_RESULTS="$temp/seabed-criterion-$metric.json" SEABED_METRIC=$metric bash "$here/../upload/upload.sh"
done
