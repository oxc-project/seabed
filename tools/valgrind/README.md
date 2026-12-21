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

## Measured sections

A program limits the count to the code it measures with callgrind's
`CALLGRIND_START_INSTRUMENTATION` and `CALLGRIND_STOP_INSTRUMENTATION` client requests, the same
way inscount reads them. For example, the [criterion2](https://github.com/Boshen/criterion2.rs)
`callgrind` feature marks each benchmark's routine. A program that marks nothing is counted
whole. Callgrind's `--seabed-sections` option, another of Seabed's changes, decides this in a single
run: it counts from the start and discards everything before the first marked section.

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
`futex_waitv` aren't supported. Futexes are
kept per process, so one shared with another process through shared memory never wakes. A signal
sent to a thread that's waiting on a futex may not arrive until the futex is woken, and
`sigsuspend`, `pause`, `ppoll` and `pselect` hold the turn while they wait for a signal, so they
can hang. When timed waits run out, the longest-waiting one goes first, not the earliest deadline.

Entropy from elsewhere, such as the clock, can still change an estimate. So can the environment
when the whole process is counted: the dynamic loader and libc walk every variable before `main`.
Mark measured sections to leave that work out.

## GitHub Actions

Download the published archive for the runner, confirm its checksum, and add it to the path, as
the [inscount README](../inscount/README.md#github-actions) shows with `inscount` replaced by
`valgrind` throughout. The [criterion action](../../actions/criterion) does this with
`tool: valgrind`. Upload the estimates with the [upload action](../../actions/upload) and
`metric: cycles`.

## Build on Linux

From this directory, use a C compiler, make, autoconf, automake, curl and GNU coreutils. The
build takes 5 to 10 minutes. Pass a directory as the second argument to keep the build and reuse it
while the source is unchanged.

```sh
bash package.sh /tmp/seabed-valgrind.tar.gz /tmp/valgrind-build
bash test/smoke.sh /tmp/seabed-valgrind.tar.gz
```

Valgrind's own regression tests run against the kept build:

```sh
cd /tmp/valgrind-build
make -C tests check && make -C callgrind/tests check && make -C none/tests check
perl tests/vg_regtest callgrind none/tests/cmdline1.vgtest none/tests/cmdline2.vgtest
```

## Source and license

[`src/`](src) is Valgrind 3.26.0 with Seabed's changes. [UPSTREAM.md](UPSTREAM.md) records where
it came from and how to import a new release; `git log -- tools/valgrind/src` lists the changes.
Valgrind and Seabed's changes to it are licensed under the GNU General Public License, version 3
or later ([`src/COPYING`](src/COPYING)). Each archive includes it as `LICENSE-Valgrind`.
