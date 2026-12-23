#!/usr/bin/env bash
set -euo pipefail

files=${SEABED_FILES:?pass the files input}
directory=${SEABED_DIRECTORY:-.}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}
# upload.sh reads these too. Only the action's own values reach it, not ones the job set: the
# metric is always size, and a fork's step saves into a directory of its own.
unset SEABED_METRIC SEABED_FORK_DIR

here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
results="$temp/seabed-size.json"
sizes=$(mktemp)
trap 'rm -f -- "$sizes"' EXIT

if ! cd -- "$directory"; then
    echo "::error::working-directory $directory doesn't exist." >&2
    exit 1
fi
# A pattern that matches nothing expands to nothing, and `**` matches any number of directories
# (bash 4 and later; GitHub's runners all have it).
shopt -s nullglob
shopt -s globstar 2> /dev/null || echo "::warning::This bash has no globstar, so ** matches a single directory." >&2

trim() {
    local value=$1
    value=${value#"${value%%[![:space:]]*}"}
    printf '%s' "${value%"${value##*[![:space:]]}"}"
}

# Records one file's size under a name.
measure() {
    local name=$1 path=$2 bytes
    if [[ $name == *$'\t'* ]]; then
        echo "::error::'$name' contains a tab." >&2
        exit 1
    fi
    if [[ ! -f $path ]]; then
        echo "::error::$path isn't a file." >&2
        exit 1
    fi
    bytes=$(wc -c < "$path" | tr -d '[:space:]')
    if [[ ! $bytes =~ ^[1-9][0-9]*$ ]]; then
        echo "::error::$path is empty." >&2
        exit 1
    fi
    echo "$name: $bytes bytes"
    printf '%s\t%s\n' "$name" "$bytes" >> "$sizes"
}

# Each line is `name=path`, or one glob pattern whose files are each named by their path. Blank
# lines are skipped.
default_ifs=$IFS
while IFS= read -r line; do
    line=$(trim "$line")
    [[ -n $line ]] || continue
    if [[ $line == *=* ]]; then
        name=$(trim "${line%%=*}") path=$(trim "${line#*=}")
        if [[ -z $name || -z $path ]]; then
            echo "::error::'$line' needs a name and a path, as name=path." >&2
            exit 1
        fi
        measure "$name" "$path"
        continue
    fi
    matched=0
    # The line is one pattern: it expands unquoted, but with IFS empty, so it isn't split on
    # spaces and a path with spaces matches.
    IFS=
    # shellcheck disable=SC2206 # Unquoted so that the pattern expands; IFS is empty.
    paths=($line)
    IFS=$default_ifs
    # The `+` form keeps an empty array from tripping `set -u` in older bash.
    for path in ${paths[@]+"${paths[@]}"}; do
        [[ -f $path ]] || continue
        matched=$((matched + 1))
        measure "${path#./}" "$path"
    done
    if ((matched == 0)); then
        echo "::error::$line matches no files in $directory." >&2
        exit 1
    fi
done <<< "$files"

if [[ ! -s $sizes ]]; then
    echo "::error::files lists no files." >&2
    exit 1
fi
duplicates=$(cut -f1 -- "$sizes" | sort | uniq -d)
if [[ -n $duplicates ]]; then
    echo "::error::Names listed more than once: $(paste -sd, - <<< "$duplicates")" >&2
    exit 1
fi

jq -Rn '{metric: "size", benchmarks: [inputs | split("\t") | {key: .[0], value: (.[1] | tonumber)}] | from_entries}' \
    < "$sizes" > "$results"

SEABED_RESULTS=$results SEABED_METRIC=size bash "$here/../upload/upload.sh"
