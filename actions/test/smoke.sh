#!/usr/bin/env bash
# Runs the criterion and size actions' scripts as a pull request from a fork would, with fake tools
# and a fake criterion executable, and checks the files they save for Seabed. Nothing is uploaded:
# a fork's step only writes files, which the action would upload as an artifact.
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
actions=$(dirname -- "$test_dir")
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT

case "$(uname -m)" in
    x86_64) arch=amd64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *)
        echo "Unsupported architecture: $(uname -m)" >&2
        exit 1
        ;;
esac
head_sha=1111111111111111111111111111111111111111
base_sha=2222222222222222222222222222222222222222
merge_sha=3333333333333333333333333333333333333333

fail() {
    echo "FAIL: $*" >&2
    exit 1
}

mkdir -- "$temp/bin"
for tool in seabed-inscount seabed-valgrind seabed-memory; do
    ln -s -- "$test_dir/fake-tool" "$temp/bin/$tool"
done

# Runs an action's script as one step of a fork's job, which has no OIDC token. The job sets the
# variables upload.sh reads, which the script must not pass on. Arguments before the script are
# NAME=VALUE pairs for the step. Sets `step` to the step's directory.
run_step() {
    local script=${*: -1}
    step=$(mktemp -d "$temp/step.XXXXXXXX")
    mkdir -- "$step/runner"
    : > "$step/output"
    env -u ACTIONS_ID_TOKEN_REQUEST_URL -u ACTIONS_ID_TOKEN_REQUEST_TOKEN \
        PATH="$temp/bin:$PATH" RUNNER_TEMP="$step/runner" GITHUB_OUTPUT="$step/output" \
        GITHUB_STEP_SUMMARY="$step/summary" GITHUB_EVENT_PATH="$test_dir/fork-event.json" \
        GITHUB_REPOSITORY=oxc-project/seabed GITHUB_SHA=$merge_sha GITHUB_JOB=smoke GITHUB_RUN_ATTEMPT=1 \
        SEABED_METRIC=cycles SEABED_ARCH=s390x SEABED_FORK_DIR="$temp/job-fork-dir" \
        SEABED_URL=http://127.0.0.1:9 "${@:1:$#-1}" bash "$script"
}

# Checks that the step saved one file per metric, each with the expected benchmarks. Arguments are
# metric and benchmarks (a JSON object) pairs.
check_saved() {
    local fork_dir artifact files metric expected file
    fork_dir=$(sed -n 's/^fork-dir=//p' "$step/output")
    artifact=$(sed -n 's/^fork-artifact=//p' "$step/output")
    [[ $fork_dir == "$step/runner/seabed-fork."* && -d $fork_dir ]] || fail "fork-dir is '$fork_dir'"
    [[ $(grep -c '^fork-dir=' "$step/output") == 1 ]] || fail "the step set fork-dir more than once"
    [[ $artifact =~ ^seabed-fork-smoke-1-[A-Za-z0-9]+$ ]] || fail "fork-artifact is '$artifact'"
    [[ ! -e $temp/job-fork-dir ]] || fail "the step used the job's SEABED_FORK_DIR"
    files=$(find "$fork_dir" -type f | wc -l | tr -d '[:space:]')
    [[ $files == $(($# / 2)) ]] || fail "the step saved $files files, not $(($# / 2))"
    while (($# > 0)); do
        metric=$1 expected=$2
        shift 2
        file=$(find "$fork_dir" -type f -name "$metric-$arch-*.json")
        [[ -n $file && $file != *$'\n'* ]] || fail "no single $metric file for $arch in $fork_dir"
        jq -e --arg arch "$arch" --arg metric "$metric" --argjson benchmarks "$expected" \
            --arg head "$head_sha" --arg base "$base_sha" --arg sha "$merge_sha" '
            . == {arch: $arch, metric: $metric, benchmarks: $benchmarks, head_sha: $head,
                  base_sha: $base, sha: $sha, pr_number: 42}' "$file" > /dev/null ||
            fail "$file is $(cat -- "$file")"
        echo "ok: $metric"
    done
}

echo "== results"
# The criterion and size actions write every results file with seabed_results.
# shellcheck source=actions/upload/results.sh
source "$actions/upload/results.sh"
table=$'parser/react.js\t11\t12\nlexer/with space.ts\t21\t22'
[[ $(seabed_results peak 2 <<< "$table" | jq -c .) == \
    '{"metric":"peak","benchmarks":{"parser/react.js":12,"lexer/with space.ts":22}}' ]] ||
    fail "seabed_results printed $(seabed_results peak 2 <<< "$table")"
echo "ok: results"

echo "== criterion"
# A copy named like a cargo bench executable, whose hash `size` drops from the name.
cp -- "$test_dir/fake-bench" "$temp/parser-0123456789abcdef"
bench_bytes=$(wc -c < "$test_dir/fake-bench" | tr -d '[:space:]')
run_step SEABED_BENCHMARKS="$temp/parser-0123456789abcdef" SEABED_TOOLS="inscount, valgrind memory size" \
    SEABED_REPEAT=2 SEABED_EXCLUDE='^skipped/' "$actions/criterion/count.sh" > "$temp/log" 2>&1 ||
    { cat -- "$temp/log" >&2; fail "count.sh failed"; }
grep -qxF "inscount: $temp/bin/seabed-inscount" "$temp/log" || fail "count.sh didn't use seabed-inscount from the path"
check_saved \
    instructions '{"parser/react.js": 1001, "lexer/with space.ts": 2001}' \
    cycles '{"parser/react.js": 1002, "lexer/with space.ts": 2002}' \
    peak '{"parser/react.js": 1004, "lexer/with space.ts": 2004}' \
    allocations '{"parser/react.js": 1005, "lexer/with space.ts": 2005}' \
    size "{\"parser\": $bench_bytes}"

grep -qxF "parser/react.js: 1004 bytes of peak growth, 1005 allocations in its routine" "$temp/log" ||
    { cat -- "$temp/log" >&2; fail "count.sh didn't print the memory tool's counts"; }

echo "== criterion size only"
# Only `size` neither installs a tool nor runs the executable, which would fail here.
printf '#!/bin/sh\nexit 3\n' > "$temp/never-run"
chmod +x -- "$temp/never-run"
run_step SEABED_BENCHMARKS="$temp/never-run" SEABED_TOOLS=size SEABED_EXCLUDE=nothing \
    "$actions/criterion/count.sh" > "$temp/log" 2>&1 ||
    { cat -- "$temp/log" >&2; fail "count.sh failed with only size"; }
! grep -q '^seabed-\|: /' "$temp/log" || { cat -- "$temp/log" >&2; fail "count.sh set up a tool for only size"; }
! grep -q '::warning::' "$temp/log" || { cat -- "$temp/log" >&2; fail "count.sh warned with only size"; }
check_saved size "{\"never-run\": $(wc -c < "$temp/never-run" | tr -d '[:space:]')}"

echo "== size"
work="$temp/work"
mkdir -p -- "$work/dist/nested" "$work/my files" "$work/bin"
printf 'wasm' > "$work/dist/app.wasm"
printf 'nested wasm' > "$work/dist/nested/lib.wasm"
printf 'spaced' > "$work/my files/a b.bin"
printf 'executable' > "$work/bin/tool"
files='tool = bin/tool
  dist/**/*.wasm

my files/*.bin'
run_step SEABED_FILES="$files" SEABED_DIRECTORY="$work" SEABED_ARCH= "$actions/size/size.sh" > "$temp/log" 2>&1 ||
    { cat -- "$temp/log" >&2; fail "size.sh failed"; }
check_saved size '{"tool": 10, "dist/app.wasm": 4, "dist/nested/lib.wasm": 11, "my files/a b.bin": 6}'

# Each line is one pattern, so two patterns on a line match nothing together, and a pattern that
# matches nothing fails.
for files in 'dist/*.wasm bin/tool' $'dist/*.wasm\nmissing/*.so'; do
    if run_step SEABED_FILES="$files" SEABED_DIRECTORY="$work" SEABED_ARCH= "$actions/size/size.sh" > "$temp/log" 2>&1; then
        cat -- "$temp/log" >&2
        fail "size.sh accepted a pattern that matches no files: $files"
    fi
    grep -q 'matches no files' "$temp/log" || { cat -- "$temp/log" >&2; fail "size.sh failed for another reason"; }
    echo "ok: size fails on $(head -c 40 <<< "${files//$'\n'/\\n}")"
done

echo "All smoke tests passed."
