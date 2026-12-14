#!/usr/bin/env bash
set -euo pipefail

archive=$(realpath -- "${1:?pass the archive to test}")
test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# When set, the baseline counts are written here for the Seabed upload action.
results=${SEABED_RESULTS:+$(realpath -m -- "$SEABED_RESULTS")}
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
mkdir -- "$temp/relocated bundle" "$temp/workload"

(cd -- "$(dirname -- "$archive")" && sha256sum --check -- "$(basename -- "$archive").sha256")
tar -xzf "$archive" -C "$temp/relocated bundle"
cc -O2 -Wall -Wextra -Werror -pthread "$test_dir/fixture.c" -o "$temp/workload/fixture"
tool="$temp/relocated bundle/seabed-inscount"
cd -- "$temp/workload"

measure() {
    "$tool" -- ./fixture "$1" "$2" 'argument with spaces' > stdout.log 2> stderr.log || {
        cat stderr.log >&2
        return 1
    }
    [[ $(cat stdout.log) == "fixture complete" ]] || return 1
    local count
    count=$(sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' stderr.log)
    if [[ ! $count =~ ^[0-9]+$ || $count == 0 ]]; then
        cat stderr.log >&2
        return 1
    fi
    printf '%s\n' "$count"
}

benchmarks=()
for workers in 0 4; do
    baseline=$(measure "$workers" 200000)
    benchmarks+=("\"fixture/workers=$workers\":$baseline")
    repeat=$(measure "$workers" 200000)
    candidate=$(measure "$workers" 200010)
    active_threads=$((workers == 0 ? 1 : workers))
    expected_delta=$((2 * 10 * active_threads))
    if (( baseline != repeat || candidate - baseline != expected_delta )); then
        printf 'workers=%s baseline=%s repeat=%s candidate=%s expected delta=%s\n' \
            "$workers" "$baseline" "$repeat" "$candidate" "$expected_delta" >&2
        exit 1
    fi
    printf 'workers=%s baseline=%s candidate=%s delta=%s\n' \
        "$workers" "$baseline" "$candidate" "$expected_delta"
done

# Random bytes and addresses must not change the count.
random_count() {
    "$tool" -- ./fixture random > stdout.log 2> stderr.log || {
        cat stderr.log >&2
        return 1
    }
    [[ $(cat stdout.log) == "fixture complete" ]] || return 1
    sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' stderr.log
}
first=$(random_count)
second=$(random_count)
if [[ ! $first =~ ^[0-9]+$ || $first != "$second" ]]; then
    printf 'random fixture counted %s and then %s\n' "$first" "$second" >&2
    exit 1
fi
printf 'random fixture=%s on both runs\n' "$first"

status=0
"$tool" -- ./fixture fail > stdout.log 2> stderr.log || status=$?
if [[ $status != 42 ]]; then
    cat stderr.log >&2
    printf 'expected exit status 42, got %s\n' "$status" >&2
    exit 1
fi

if [[ -n $results ]]; then
    (IFS=,; printf '{"benchmarks":{%s}}\n' "${benchmarks[*]}") > "$results"
fi
