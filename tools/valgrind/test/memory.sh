#!/usr/bin/env bash
# Checks seabed-memory from a packaged archive against the shared fixture.
set -euo pipefail

archive=$(realpath -- "${1:?pass the archive to test}")
test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
fixture_source="$test_dir/../../inscount/test/fixture.c"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
mkdir -- "$temp/relocated bundle" "$temp/workload"

(cd -- "$(dirname -- "$archive")" && sha256sum --check -- "$(basename -- "$archive").sha256")
tar -xzf "$archive" -C "$temp/relocated bundle"
cc -O2 -Wall -Wextra -Werror -pthread "$fixture_source" -o "$temp/workload/fixture"
tool="$temp/relocated bundle/seabed-memory"
cd -- "$temp/workload"

# Runs the tool and sets `peak`, `growth`, `allocations`, `allocated` and `sections` from its report.
measure() {
    "$tool" -- ./fixture "$@" > stdout.log 2> stderr.log || {
        cat stderr.log >&2
        return 1
    }
    if [[ $(cat stdout.log) != "fixture complete" ]]; then
        cat stdout.log stderr.log >&2
        return 1
    fi
    peak=$(sed -n 's/^seabed\.peak_bytes=\([0-9][0-9]*\)$/\1/p' stderr.log)
    growth=$(sed -n 's/^seabed\.peak_growth_bytes=\([0-9][0-9]*\)$/\1/p' stderr.log)
    allocations=$(sed -n 's/^seabed\.allocations=\([0-9][0-9]*\)$/\1/p' stderr.log)
    allocated=$(sed -n 's/^seabed\.allocated_bytes=\([0-9][0-9]*\)$/\1/p' stderr.log)
    sections=$(sed -n 's/^seabed\.sections=\([0-9][0-9]*\)$/\1/p' stderr.log)
    if [[ ! $peak =~ ^[0-9]+$ || ! $growth =~ ^[0-9]+$ || ! $allocations =~ ^[0-9]+$ ||
        ! $allocated =~ ^[0-9]+$ || ! $sections =~ ^[0-9]+$ ]]; then
        cat stderr.log >&2
        return 1
    fi
}

# A marked section counts only its own allocations, and its peak includes the blocks that were
# already live when it started: 100,000 bytes kept, then 1,000,000 allocated inside. Its growth
# leaves those out.
measure allocate 100000 1000000
if ((peak != 1100000 || growth != 1000000 || allocations != 2 || allocated != 1500000 || sections != 1)); then
    printf 'allocate fixture: peak=%s growth=%s allocations=%s allocated=%s sections=%s\n' \
        "$peak" "$growth" "$allocations" "$allocated" "$sections" >&2
    exit 1
fi
measure allocate 200000 1000000
if ((peak != 1200000 || growth != 1000000 || allocations != 2)); then
    printf 'allocate fixture with more kept: peak=%s growth=%s allocations=%s\n' \
        "$peak" "$growth" "$allocations" >&2
    exit 1
fi
echo 'allocate fixture: peak 1,100,000 bytes, up 1,000,000, in 2 allocations, counting only its measured section'

# Growth shows what a small routine allocates after a large setup, where the peak barely moves.
for inside in 5700 11400; do
    measure allocate 36800000 "$inside"
    if ((peak != 36800000 + inside || growth != inside)); then
        printf 'large setup fixture: inside=%s peak=%s growth=%s\n' "$inside" "$peak" "$growth" >&2
        exit 1
    fi
    printf 'large setup fixture: peak %s bytes, up %s\n' "$peak" "$growth"
done

# Memory from setup that the routine frees makes room for what it allocates next: growth is zero
# until the live heap passes its level at the section's start.
while read -r inside want_peak want_growth; do
    measure release 1000000 "$inside"
    if ((peak != want_peak || growth != want_growth || allocations != 1 || sections != 1)); then
        printf 'release fixture: inside=%s peak=%s growth=%s allocations=%s sections=%s\n' \
            "$inside" "$peak" "$growth" "$allocations" "$sections" >&2
        exit 1
    fi
    printf 'release fixture: frees 1000000 bytes, allocates %s: peak %s bytes, up %s\n' \
        "$inside" "$peak" "$growth"
done << 'EOF'
400000 1000000 0
1000000 1000000 0
1250000 1250000 250000
EOF

# Without marks, the whole run counts, stdout's buffer included, and grows from an empty heap.
measure 0 200000 'argument with spaces'
if ((sections != 0 || allocations == 0 || peak == 0 || growth != peak)); then
    printf 'unmarked fixture: peak=%s growth=%s allocations=%s sections=%s\n' \
        "$peak" "$growth" "$allocations" "$sections" >&2
    exit 1
fi
printf 'unmarked fixture: peak %s bytes in %s allocations\n' "$peak" "$allocations"

# Threads that wait for each other allocate the same on every run.
pool=()
for _ in 1 2 3; do
    measure pool 4 200
    pool+=("$peak/$growth/$allocations/$allocated")
done
if [[ $(printf '%s\n' "${pool[@]}" | sort -u | wc -l) != 1 ]]; then
    printf 'pool fixture measured %s across runs\n' "${pool[*]}" >&2
    exit 1
fi
printf 'pool fixture: %s bytes peak, %s allocations on every run\n' "${pool[0]%%/*}" "$(cut -d/ -f3 <<< "${pool[0]}")"

status=0
"$tool" -- ./fixture fail > stdout.log 2> stderr.log || status=$?
if [[ $status != 42 ]]; then
    cat stderr.log >&2
    printf 'expected exit status 42, got %s\n' "$status" >&2
    exit 1
fi
