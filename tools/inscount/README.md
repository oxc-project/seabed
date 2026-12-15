# inscount

Measure a benchmark executable with DynamoRIO on Linux x86-64 or Arm64. The tool counts
instructions executed by the main executable across all of its threads, including code linked
into that executable. Shared libraries and subprocesses are excluded. Compare runs on the
same architecture with the same input and executable arguments.

The count is reproducible. The tool runs the target with address randomization off and answers
`getrandom` from a fixed sequence, so random hash seeds and tables keyed by pointers count the same
on every run. Entropy from elsewhere, such as `/dev/urandom` or the clock, can still change a count.

Pass a native benchmark binary directly.

```sh
seabed-inscount -- ./target/release/benchmark input.ts
```

The target's output goes to its normal streams. On a successful run, read the one
`seabed.instructions=<decimal>` line from stderr. Treat a failed target or a missing count
as a failed measurement. The count measures executed instructions. Wall time depends on
other factors, including memory access latency.

## Measured sections

A program can limit the count to the code it measures. It marks that code with callgrind's
`CALLGRIND_START_INSTRUMENTATION` and `CALLGRIND_STOP_INSTRUMENTATION` client requests, the same
way it would for `valgrind --tool=callgrind --instr-atstart=no`. For example, the
[criterion2](https://github.com/Boshen/criterion2.rs) `callgrind` feature marks each benchmark's
routine.

Once a program issues these requests, the count covers only the instructions a thread executes
between its own start and stop requests. A section that's still open when its thread exits ends
there. stderr also reports `seabed.sections=<decimal>`, the number of sections counted. Without
requests, it's `seabed.sections=0` and the count covers the whole process.

## GitHub Actions

Download the published archive for the runner, confirm its checksum, and add it to the
path for subsequent steps. The archive includes everything needed by the tool on the
GitHub-hosted Ubuntu 24.04 runners.

```yaml
- name: Install Seabed inscount
  shell: bash
  run: |
    version=v0.3.0
    case "$(uname -m)" in
      x86_64) arch=amd64 ;;
      aarch64) arch=arm64 ;;
      *) echo "Unsupported architecture" >&2; exit 1 ;;
    esac
    archive="seabed-inscount-$version-linux-$arch.tar.gz"
    release="https://github.com/oxc-project/seabed/releases/download/inscount-$version"
    install_dir="$RUNNER_TEMP/seabed-inscount"
    mkdir -p -- "$install_dir"
    cd -- "$install_dir"
    curl --fail --silent --show-error --location --retry 3 "$release/$archive" -o "$archive"
    curl --fail --silent --show-error --location --retry 3 "$release/$archive.sha256" -o "$archive.sha256"
    sha256sum --check -- "$archive.sha256"
    tar -xzf "$archive"
    echo "$install_dir" >> "$GITHUB_PATH"
- name: Count instructions
  shell: bash
  run: |
    seabed-inscount -- ./target/release/benchmark input.ts 2> count.log ||
      { cat count.log >&2; exit 1; }
    cat count.log >&2
    count=$(sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' count.log)
    [[ $count =~ ^[0-9]+$ ]]
    echo "Instructions: $count" >> "$GITHUB_STEP_SUMMARY"
```

To compare counts across commits and report them on pull requests, upload them with the
[Seabed upload action](../../actions/upload).

## Build on Linux

From this directory, use a C compiler, CMake, curl, and GNU coreutils.

```sh
bash package.sh /tmp/seabed-inscount.tar.gz
bash test/smoke.sh /tmp/seabed-inscount.tar.gz
```

The client draws on DynamoRIO's `inscount` and `instrace_simple` samples.
See [their license notices](LICENSE-DynamoRIO-samples).
