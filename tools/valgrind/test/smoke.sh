#!/usr/bin/env bash
set -euo pipefail

archive=$(realpath -- "${1:?pass the archive to test}")
test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# The fixture is shared with inscount, so both tools are checked against the same program.
fixture_source="$test_dir/../../inscount/test/fixture.c"
# When set, the baseline counts are written here for the Seabed upload action.
results=${SEABED_RESULTS:+$(realpath -m -- "$SEABED_RESULTS")}
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
mkdir -- "$temp/relocated bundle" "$temp/workload"

(cd -- "$(dirname -- "$archive")" && sha256sum --check -- "$(basename -- "$archive").sha256")
tar -xzf "$archive" -C "$temp/relocated bundle"
cc -O2 -Wall -Wextra -Werror -pthread "$fixture_source" -o "$temp/workload/fixture"
# Valgrind's regression test for the emulated futexes, run here under the packaged tool too, so a
# wrong answer shows what it printed.
futex_test="$test_dir/../src/none/tests/seabed-futex"
cc -O2 -Wall -Wextra -Werror -pthread "$futex_test.c" -o "$temp/workload/seabed-futex"
tool="$temp/relocated bundle/seabed-valgrind"
cd -- "$temp/workload"

"$tool" -- ./seabed-futex > futex.log 2> stderr.log || {
    cat futex.log stderr.log >&2
    exit 1
}
if ! diff -u -- "$futex_test.stdout.exp" futex.log >&2; then
    cat stderr.log >&2
    exit 1
fi
echo 'seabed-futex printed what Valgrind'"'"'s regression test expects'

# Runs the tool and sets `cycles`, `instructions` and `sections` from its report.
measure() {
    "$tool" -- ./fixture "$@" > stdout.log 2> stderr.log || {
        cat stderr.log >&2
        return 1
    }
    if [[ $(cat stdout.log) != "fixture complete" ]]; then
        cat stdout.log stderr.log >&2
        return 1
    fi
    cycles=$(sed -n 's/^seabed\.cycles=\([0-9][0-9]*\)$/\1/p' stderr.log)
    instructions=$(sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' stderr.log)
    sections=$(sed -n 's/^seabed\.sections=\([0-9][0-9]*\)$/\1/p' stderr.log)
    if [[ ! $cycles =~ ^[0-9]+$ || ! $instructions =~ ^[0-9]+$ || ! $sections =~ ^[0-9]+$ ]] ||
        ((cycles == 0 || cycles < instructions)); then
        cat stderr.log >&2
        return 1
    fi
}

benchmarks=()
for workers in 0 4; do
    measure "$workers" 200000 'argument with spaces'
    baseline=$cycles
    baseline_instructions=$instructions
    ((sections == 0)) || { echo "workers=$workers reported $sections sections" >&2; exit 1; }
    measure "$workers" 200000 'argument with spaces'
    repeat=$cycles
    repeat_instructions=$instructions
    measure "$workers" 400000 'argument with spaces'
    larger=$cycles
    # Threads take turns in a fixed order, so several repeat exactly, as a single one does.
    if ((baseline != repeat || baseline_instructions != repeat_instructions || larger <= baseline)); then
        printf 'workers=%s baseline=%s (%s instructions) repeat=%s (%s) larger=%s\n' "$workers" "$baseline" \
            "$baseline_instructions" "$repeat" "$repeat_instructions" "$larger" >&2
        exit 1
    fi
    printf 'workers=%s cycles=%s, %s with twice the work\n' "$workers" "$baseline" "$larger"
    benchmarks+=("\"fixture/workers=$workers\":$baseline")
done

# Random bytes and heap and stack addresses must not change the count.
measure random
first=$cycles
measure random
second=$cycles
if ((first != second)); then
    printf 'random fixture counted %s, then %s\n' "$first" "$second" >&2
    exit 1
fi
printf 'random fixture=%s on every run\n' "$first"

# Threads that wait for each other through mutexes, condition variables, timed waits and joins,
# and spin with sched_yield while idle, still repeat exactly.
pool=()
for run in 1 2 3 4 5; do
    measure pool 4 200
    pool+=("$cycles/$instructions")
done
if [[ $(printf '%s\n' "${pool[@]}" | sort -u | wc -l) != 1 ]]; then
    printf 'pool fixture counted %s across runs\n' "${pool[*]}" >&2
    exit 1
fi
printf 'pool fixture=%s cycles on every run\n' "${pool[0]%/*}"
benchmarks+=("\"fixture/pool\":${pool[0]%/*}")

# Once a program marks a measured section, only that section counts.
measure marked 1000 200000
marked=$cycles
marked_instructions=$instructions
((sections == 1)) || { echo "marked fixture reported $sections sections" >&2; exit 1; }
measure marked 50000 200000
more_outside=$cycles
measure marked 1000 200010
more_inside=$cycles
more_inside_instructions=$instructions
# The dynamic loader and libc walk the whole environment, so a larger one adds work to the process,
# but it mustn't move the stack under a measured section.
export SEABED_SMOKE_PADDING
SEABED_SMOKE_PADDING=$(printf '%04096d' 0)
measure marked 1000 200000
unset SEABED_SMOKE_PADDING
padded=$cycles
# The section spins 200,000 times at two instructions each, plus a few instructions around it.
if ((marked != more_outside)) || ((marked != padded)) || ((more_inside <= marked ||
    more_inside_instructions - marked_instructions != 20 ||
    marked_instructions < 400000 || marked_instructions > 400100)); then
    printf 'marked fixture counted %s cycles (%s instructions), %s with more spins outside, %s with a larger environment, and %s (%s) with 10 more inside\n' \
        "$marked" "$marked_instructions" "$more_outside" "$padded" "$more_inside" "$more_inside_instructions" >&2
    exit 1
fi
printf 'marked fixture=%s cycles, counting only its measured section\n' "$marked"
benchmarks+=("\"fixture/marked\":$marked")

# Threads that all wait for each other can't continue. The run fails instead of hanging.
status=0
timeout 300 "$tool" -- ./fixture deadlock > stdout.log 2> stderr.log || status=$?
if [[ $status != 1 ]] || ! grep -q 'seabed: every thread is waiting on a futex' stderr.log; then
    cat stderr.log >&2
    printf 'expected the deadlocked fixture to fail with status 1, got %s\n' "$status" >&2
    exit 1
fi

status=0
"$tool" -- ./fixture fail > stdout.log 2> stderr.log || status=$?
if [[ $status != 42 ]]; then
    cat stderr.log >&2
    printf 'expected exit status 42, got %s\n' "$status" >&2
    exit 1
fi

if [[ -n $results ]]; then
    (IFS=,; printf '{"metric":"cycles","benchmarks":{%s}}\n' "${benchmarks[*]}") > "$results"
fi
