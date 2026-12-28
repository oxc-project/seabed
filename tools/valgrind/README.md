# valgrind

Estimate how many CPU cycles a benchmark executable takes, on Linux x86-64 or Arm64, with
Seabed's build of Valgrind's callgrind. Callgrind runs the program on a simulated CPU with
fixed caches, and the tool turns its counts into one number:

```text
L1 hits  = Ir + Dr + Dw − (I1mr + D1mr + D1mw)
LL hits  = (I1mr + D1mr + D1mw) − (ILmr + DLmr + DLmw)
RAM      = ILmr + DLmr + DLmw
cycles   = L1 hits + 5 × LL hits + 35 × RAM
```

These are the weights [iai](https://github.com/bheisler/iai) and CodSpeed use. Unlike an
instruction count, the estimate rises when a change keeps the instructions but misses the cache
more. It's still a model: it leaves out branch prediction, pipelining and out-of-order execution.
Compare runs on the same architecture with the same input and executable arguments.

The caches are fixed at a 32 KiB 8-way L1 for instructions and for data, and an 8 MiB 16-way last
level, all with 64-byte lines, so the runner's CPU doesn't change the estimate. The count covers
every thread of the main executable, including code in shared libraries such as libc, which
[inscount](../inscount) leaves out. Subprocesses are excluded.

```sh
seabed-valgrind -- ./target/release/benchmark input.ts
```

The program's output goes to its normal streams; Valgrind's own messages are shown only when the
run fails. On success, read these lines from stderr:

- `seabed.cycles=<decimal>`: the estimate.
- `seabed.instructions=<decimal>`: callgrind's instruction count, for reference. It includes
  shared libraries, so it doesn't match inscount's.
- `seabed.sections=<decimal>`: `1` when the program marked what to measure, `0` when the count
  covers the whole process.

The tool exits with the program's exit status. Treat a failed program or a missing count as a
failed measurement. It runs the program 20 to 50 times slower than natively.

## Peak memory and allocations

`seabed-memory`, in the same archive, runs the program under Seabed's build of Valgrind's DHAT, which
replaces `malloc` and its relatives and tracks every live heap block:

```sh
seabed-memory -- ./target/release/benchmark input.ts
```

On success, it prints these lines to stderr:

- `seabed.peak_bytes=<decimal>`: the most bytes live on the heap at once, counting the sizes the
  program asked for, not what the allocator rounded them up to.
- `seabed.peak_growth_bytes=<decimal>`: the most the live heap rose above its level when a measured
  section started. When the program marks nothing, it's the same as `seabed.peak_bytes`.
- `seabed.allocations=<decimal>`: how many blocks the program allocated. A `realloc` counts as one
  allocation of its new size.
- `seabed.allocated_bytes=<decimal>`: the bytes those allocations asked for, in total.
- `seabed.sections=<decimal>`: as for `seabed-valgrind`.

Within measured sections, the peak counts every live block, including those allocated before the
section began, and the allocations count only what the sections allocate. So a routine that reuses an
arena allocated earlier has the arena's chunks in its peak but allocates nothing new.

The peak growth leaves out what was live when the section started, so it shows a change in a small
routine that a large setup would hide in the peak: after a setup that keeps 36.8 MB, a routine that
allocates 5.7 KB peaks at 36.8 MB and grows by 5.7 KB. It's 0 when the live heap never passes its
level at the start, as when the routine frees setup's memory and allocates no more than that. With
several sections, it's the largest growth of any one of them, each measured from its own start. A
start mark inside a section starts another section, and the next stop mark ends both.

The counts cover every thread, and memory from `mmap` that doesn't go through `malloc`, such as an
allocator like mimalloc or jemalloc linked into the program, isn't seen. Use the system allocator,
as Oxc's benchmarks do.

The run uses the same reproducibility settings as `seabed-valgrind`, so threads allocate in the
same order on every run, and the counts repeat exactly. DHAT's tracking of every read and write is
off (`--seabed-accesses=no`, another of Seabed's changes), since the counts don't need it and it
slows the run several times over. The [criterion action](../../actions/criterion) runs it with
`tools: memory`, and uploads the peak growth as the `peak` metric and the allocation count as
`allocations`.

## Measured sections

A program limits the count to the code it measures with callgrind's
`CALLGRIND_START_INSTRUMENTATION` and `CALLGRIND_STOP_INSTRUMENTATION` client requests, the same
way inscount reads them. For example, the [criterion2](https://github.com/Boshen/criterion2.rs)
`callgrind` feature marks each benchmark's routine. A program that marks nothing is counted
whole. The `--seabed-sections` option, one of Seabed's changes to callgrind and DHAT, decides this
in a single run: it counts from the start and discards everything before the first marked section.

## Reproducibility

The tool runs the program with address randomization off and passes Valgrind
`--seabed-deterministic=yes`, one of Seabed's changes to Valgrind:

- `getrandom`, and reads from `/dev/urandom` and `/dev/random`, return bytes from a fixed stream
  per thread.
- The 16 `AT_RANDOM` bytes are fixed, so glibc's stack protector and pointer guard don't vary.
- The simulated CPU doesn't offer RDRAND or RDSEED, so programs fall back to `getrandom`.
- The initial stack reserves the same 256 KiB for arguments, environment and auxv, so the
  environment's size doesn't move stack addresses.
- Threads take turns in a fixed order. Valgrind runs one thread at a time and switches after a
  fixed number of blocks; Seabed's change makes the next thread the one that's waited longest,
  never the one the kernel wakes first. Futex waits and wakes, which mutexes, condition variables,
  joins and thread pools such as rayon's are built on, are handled inside Valgrind instead of the
  kernel, and so is the wake when a thread exits. `sched_yield` sends a thread to the back of the
  queue. A timed wait times out only when no other thread can run. So multi-threaded programs
  repeat exactly, as single-threaded ones do.

Other blocking calls, such as `read`, `poll`, `waitpid` or `nanosleep`, keep the turn while they
wait, so a program whose threads wait for each other through pipes, sockets, `epoll` or a child
process hangs. One whose threads all wait on futexes that no thread will wake fails with
`seabed: every thread is waiting on a futex that no thread will wake`. PI futexes and
`futex_waitv` aren't supported. Futexes are kept per process, so one shared with another process
through shared memory never wakes. A signal
sent to a thread that's waiting on a futex may not arrive until the futex is woken, and
`sigsuspend`, `pause`, `ppoll` and `pselect` hold the turn while they wait for a signal, so they
can hang. When timed waits run out, the longest-waiting one goes first, not the earliest deadline.

Entropy from elsewhere, such as the clock, can still change an estimate. So can the environment
when the whole process is counted: the dynamic loader and libc walk every variable before `main`.
Mark measured sections to leave that work out.

## GitHub Actions

The [criterion action](../../actions/criterion) installs the archive itself with
`tools: valgrind` or `tools: memory`. To run the tools in your own steps, download the published
archive for the runner, confirm its checksum, and add it to the path:

```yaml
- name: Install Seabed valgrind
  shell: bash
  run: |
    version=v0.3.0
    case "$(uname -m)" in
      x86_64) arch=amd64 ;;
      aarch64) arch=arm64 ;;
      *) echo "Unsupported architecture" >&2; exit 1 ;;
    esac
    archive="seabed-valgrind-$version-linux-$arch.tar.gz"
    release="https://github.com/oxc-project/seabed/releases/download/valgrind-$version"
    install_dir="$RUNNER_TEMP/seabed-valgrind-$version"
    mkdir -p -- "$install_dir"
    cd -- "$install_dir"
    curl --fail --silent --show-error --location --retry 3 "$release/$archive" -o "$archive"
    curl --fail --silent --show-error --location --retry 3 "$release/$archive.sha256" -o "$archive.sha256"
    sha256sum --check -- "$archive.sha256"
    tar -xzf "$archive"
    echo "$install_dir" >> "$GITHUB_PATH"
- name: Estimate cycles
  shell: bash
  run: |
    seabed-valgrind -- ./target/release/benchmark input.ts 2> cycles.log ||
      { cat cycles.log >&2; exit 1; }
    cycles=$(sed -n 's/^seabed\.cycles=\([0-9][0-9]*\)$/\1/p' cycles.log)
    [[ $cycles =~ ^[0-9]+$ ]]
    echo "Estimated cycles: $cycles" >> "$GITHUB_STEP_SUMMARY"
```

Upload the estimates with the [upload action](../../actions/upload) and `metric: cycles`, and
`seabed-memory`'s peak growth with `metric: peak` and allocations with `metric: allocations`.

## Build on Linux

From this directory, use a C compiler, make, autoconf, automake and GNU coreutils. On Debian and
Ubuntu, also install `libc6-dbg`, as the [workflow](../../.github/workflows/valgrind.yml) does, for
Valgrind's regression tests. The build takes 5 to 10 minutes. Pass a directory as the second
argument to keep the build and reuse it while the source and `package.sh` are unchanged. The script
only replaces a directory that's empty or holds an earlier build.

```sh
bash package.sh /tmp/seabed-valgrind.tar.gz /tmp/valgrind-build
bash test/smoke.sh /tmp/seabed-valgrind.tar.gz
bash test/memory.sh /tmp/seabed-valgrind.tar.gz
```

Valgrind's own regression tests run against the kept build, as the workflow runs them:

```sh
cd /tmp/valgrind-build
make -j"$(nproc)" -C tests check
make -j"$(nproc)" -C callgrind/tests check
make -j"$(nproc)" -C dhat/tests check
make -j"$(nproc)" -C none/tests check
# callgrind/tests/bug497723 profiles one of memcheck's test programs.
make -C memcheck/tests bug445235_ada_demangle
perl tests/vg_regtest callgrind dhat none/tests/cmdline1.vgtest none/tests/cmdline2.vgtest \
  none/tests/seabed-*.vgtest
```

## Source and license

[`src/`](src) is Valgrind 3.26.0 with Seabed's changes. [UPSTREAM.md](UPSTREAM.md) records where
it came from and how to import a new release; `git log -- tools/valgrind/src` lists the changes.
Valgrind and Seabed's changes to it are licensed under the GNU General Public License, version 3
or later ([`src/COPYING`](src/COPYING)). Each archive includes it as `LICENSE-Valgrind`.
