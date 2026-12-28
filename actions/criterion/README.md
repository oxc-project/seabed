# Seabed criterion action

Measure each [criterion2](https://github.com/Boshen/criterion2.rs) benchmark with Seabed's tools,
then upload the results to Seabed with the [upload action](../upload). By default it counts the
instructions each benchmark executes with [`seabed-inscount`](../../tools/inscount);
[estimated cycles](#estimated-cycles), [peak memory and allocations](#peak-memory-and-allocations)
and [executable sizes](#executable-sizes) are one word each in `tools`.

```yaml
jobs:
  benchmark:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      id-token: write # Authenticates the upload.
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - name: Build benchmarks
        id: build
        run: |
          benches=$(cargo build --release --benches --features criterion2/callgrind --message-format=json \
            | jq -r 'select(.reason == "compiler-artifact" and .target.kind == ["bench"]) | .executable')
          [[ -n $benches ]]
          { echo 'benches<<EOF'; echo "$benches"; echo 'EOF'; } >> "$GITHUB_OUTPUT"
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.benches }}
```

How it counts:

- `--list` names each executable's benchmarks. Listing happens before any count, so inputs that a
  benchmark downloads or caches on first use stay out of the counts.
- Each benchmark runs in its own process with `--test --exact <name>`, which runs its setup and one
  iteration.
- With criterion2's `callgrind` feature, each benchmark marks its routine, and the count covers one
  iteration of the routine alone. Enable it on the build, for example with
  `--features criterion2/callgrind` when criterion2 is a direct dependency.
- Without that feature, the count covers the whole process: criterion's startup, loading inputs, the
  setup, and the iteration. It's the same on every run of the same code, but changes to setup code
  show up in every benchmark that shares it. The action warns when it counts a whole process.
- inscount counts only the thread that runs the routine. A routine that hands its work to other
  threads, such as a rayon pool, would count little more than the handoff, so leave it out of
  inscount's counts with `exclude`, or measure it with the valgrind and memory tools, which count
  every thread.
- inscount keeps random seeds and addresses fixed, so code that seeds hash tables randomly or hashes
  pointers counts the same on every run.
- Benchmark names are criterion's ids, such as `parser/react.development.js`.
- The benchmarks run from `$GITHUB_WORKSPACE`, the checkout by default. A `uses:` step takes no
  `working-directory`, so list the executables by absolute path or relative to it.
- The action uses `seabed-inscount` from the path when it's there. Otherwise it installs v0.3.0 and
  checks the archive's SHA-256.
- Pull requests from forks are counted too. Their job gets no OIDC token, so the step saves every
  tool's counts as one `seabed-fork-*` artifact and announces the run, as the
  [upload action](../upload#readme) describes. Seabed reports them on the pull request, but they
  never become a baseline.

| Input        | Default                       | Description                                                          |
| ------------ | ----------------------------- | -------------------------------------------------------------------- |
| `benchmarks` | required                      | Criterion bench executables, one per line.                           |
| `tools`      | `inscount`                    | The tools to run, separated by spaces, commas or newlines.           |
| `url`        | `https://oxc-seabed.void.app` | The Seabed app to upload to.                                         |
| `repeat`     | `1`                           | Count each benchmark this many times, and fail if the counts differ. |
| `exclude`    |                               | Skip benchmarks whose names match this extended regular expression.  |

The `url` output links to the full report. On a pull request from a fork it's empty, since the
counts reach Seabed after the job.

To reproduce one count on Linux, run the executable's `--list` once, then:

```sh
seabed-inscount -- path/to/parser-<hash> --test --exact parser/react.development.js
```

## Estimated cycles

With `valgrind` in `tools`, each benchmark also runs under [`seabed-valgrind`](../../tools/valgrind),
and Seabed stores the estimated cycles as a separate `cycles` metric. Callgrind simulates the caches,
so a change that keeps the instruction count but misses the cache more shows up as a regression.
It runs each benchmark 20 to 50 times slower than inscount. One step runs every listed tool on the
same build, and the report shows each metric:

```yaml
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.benches }}
          tools: inscount valgrind
```

The step lists and filters the benchmarks once, installs every tool, and counts each benchmark with
each tool in turn. It uploads only after every tool has counted, so a tool that fails uploads
nothing. `exclude` and `repeat` apply to every tool. A tool Seabed adds later becomes one more word
in `tools`.

The same `callgrind` feature marks each routine, and each benchmark runs in its own process. Unlike
inscount, callgrind counts every thread, and includes code in shared libraries such as libc. The
action uses `seabed-valgrind` from the path when it's there. Otherwise it installs the
valgrind-v0.3.0 archive and checks its SHA-256.

## Peak memory and allocations

With `memory` in `tools`, each benchmark also runs under
[`seabed-memory`](../../tools/valgrind#peak-memory-and-allocations), and Seabed stores two more
metrics: `peak`, the most bytes the live heap rose above its level when the routine started, and
`allocations`, how many heap blocks the routine allocated.

```yaml
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.benches }}
          tools: inscount valgrind memory
```

- The peak leaves out what setup allocated and kept, such as the inputs and an arena reused across
  iterations, so a change in a small routine shows however large its setup is. It's 0 when the
  routine allocates nothing, or frees setup's memory and allocates no more than that. In test mode
  criterion2 runs the routine once unmarked before the marked run, so an arena that the routine
  resets keeps the chunks it grew to, and the marked run allocates few or none: its chunks count
  towards neither metric.
- Earlier versions of the action uploaded a `memory` metric instead of `peak`: the most bytes live
  at once, setup included. The two aren't comparable, so `peak` starts with its own baselines.
- The counts cover every thread, and only memory that goes through `malloc` and its relatives.
  Build the benchmarks with the system allocator; a statically linked allocator such as mimalloc
  isn't seen.
- The action uses `seabed-memory` from the path when it's there. Otherwise it installs the
  valgrind-v0.3.0 archive, which includes it, and checks the archive's SHA-256.

## Executable sizes

With `size` in `tools`, the action also uploads the size in bytes of each executable in
`benchmarks`, as the `size` metric that the [size action](../size) uploads. The executables are
already built, so this costs no build time and no run: it tracks how much code the benchmarked
crates compile to, without building release binaries separately.

```yaml
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.benches }}
          tools: inscount valgrind size
```

- Each size is named after its executable's file name, without the hash cargo appends, so
  `target/release/deps/parser-0123456789abcdef` is `parser`. Two executables with the same name fail
  the step.
- A bench executable includes criterion and the benchmark code, and is built with the benchmark's
  features and profile, so its size tracks changes to the code it links rather than what ships. Use
  the size action for a released binary, library or WebAssembly module.
- `size` alone installs no tool and runs nothing.
- When a job runs the action more than once, as with a second build for `memory`, list `size` in
  one of them: sizes under the same name replace each other.
