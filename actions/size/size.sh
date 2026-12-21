#!/usr/bin/env bash
set -euo pipefail

files=${SEABED_FILES:?pass the files input}
temp=${RUNNER_TEMP:?run this step in GitHub Actions}

results="$temp/seabed-size.json"
sizes=$(mktemp)
trap 'rm -f -- "$sizes"' EXIT

trim() {
    local value=$1
    value=${value#"${value%%[![:space:]]*}"}
    printf '%s' "${value%"${value##*[![:space:]]}"}"
}

# Each line is `name=path`, or a bare path named after its file. Blank lines are skipped.
while IFS= read -r line; do
    line=$(trim "$line")
    [[ -n $line ]] || continue
    if [[ $line == *=* ]]; then
        name=$(trim "${line%%=*}") path=$(trim "${line#*=}")
    else
        name=$(basename -- "$line") path=$line
    fi
    if [[ -z $name || -z $path ]]; then
        echo "::error::'$line' needs a name and a path, as name=path." >&2
        exit 1
    fi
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
    echo "$name: $bytes bytes ($path)"
    printf '%s\t%s\n' "$name" "$bytes" >> "$sizes"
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

SEABED_RESULTS=$results bash "$(dirname -- "${BASH_SOURCE[0]}")/../upload/upload.sh"
