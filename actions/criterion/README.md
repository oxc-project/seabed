# Seabed criterion action

Count the instructions each [criterion2](https://github.com/Boshen/criterion2.rs) benchmark executes
with [`seabed-inscount`](../../tools/inscount), then upload the counts to Seabed with the
[upload action](../upload).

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
- A count covers only the thread that runs the routine. A routine that hands its work to other
  threads, such as a rayon pool, would count little more than the handoff, so leave it out with
  `exclude`.
- inscount keeps random seeds and addresses fixed, so code that seeds hash tables randomly or hashes
  pointers counts the same on every run.
- Benchmark names are criterion's ids, such as `parser/react.development.js`.
- The benchmarks run from the step's working directory, which is the checkout by default.
- The action uses `seabed-inscount` from the path when it's there. Otherwise it installs v0.3.0 and
  checks the archive's SHA-256.
- Pull requests from forks are skipped with a notice, before anything is counted.

| Input        | Default                       | Description                                                          |
| ------------ | ----------------------------- | -------------------------------------------------------------------- |
| `benchmarks` | required                      | Criterion bench executables, one per line.                           |
| `tool`       | `inscount`                    | `inscount` counts instructions; `valgrind` estimates cycles.         |
| `url`        | `https://oxc-seabed.void.app` | The Seabed app to upload to.                                         |
| `repeat`     | `1`                           | Count each benchmark this many times, and fail if the counts differ. |
| `exclude`    |                               | Skip benchmarks whose names match this extended regular expression.  |

The `url` output links to the full report.

To reproduce one count on Linux, run the executable's `--list` once, then:

```sh
seabed-inscount -- path/to/parser-<hash> --test --exact parser/react.development.js
```

## Estimated cycles

With `tool: valgrind`, each benchmark runs under [`seabed-valgrind`](../../tools/valgrind) instead,
and Seabed stores the estimated cycles as a separate `cycles` metric. Callgrind simulates the caches,
so a change that keeps the instruction count but misses the cache more shows up as a regression.
It runs each benchmark 20 to 50 times slower than inscount. To measure both, use the action twice
in the same job, once with each tool; the report shows both.

```yaml
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.benches }}
          tool: valgrind
```

Everything above applies: the same `callgrind` feature marks each routine, and each benchmark runs in
its own process. Callgrind's count includes code in shared libraries such as libc, which inscount
leaves out.
