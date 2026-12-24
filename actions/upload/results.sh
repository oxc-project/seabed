# shellcheck shell=bash
# Sourced by the criterion and size actions' scripts.

# Reads name<TAB>number lines on stdin and prints the results file upload.sh reads,
# {"metric": <metric>, "benchmarks": {<name>: <number>}}, taking each number from the given
# tab-separated field after the name, counting from 1.
seabed_results() {
    jq -Rn --arg metric "$1" --argjson field "$2" \
        '{metric: $metric, benchmarks: [inputs | split("\t") | {key: .[0], value: (.[$field] | tonumber)}] | from_entries}'
}
