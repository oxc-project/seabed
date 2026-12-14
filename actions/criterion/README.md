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
      - name: Build benchmark
        id: build
        run: |
          bench=$(cargo build --release --bench parser --message-format=json \
            | jq -r 'select(.reason == "compiler-artifact" and .target.kind == ["bench"]) | .executable')
          echo "bench=$bench" >> "$GITHUB_OUTPUT"
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.bench }}
```

How it counts:

- `--list` names each executable's benchmarks. Listing happens before any count, so inputs that a
  benchmark downloads or caches on first use stay out of the counts.
- Each benchmark runs in its own process with `--test --exact <name>`, which runs its setup and one
  iteration. The count covers that whole process: criterion's startup, loading inputs, the setup,
  and the iteration. It's larger than the iteration alone, but the same on every run of the same
  code.
- inscount keeps random seeds and addresses fixed, so code that seeds hash tables randomly or hashes
  pointers counts the same on every run.
- Benchmark names are criterion's ids, such as `parser/react.development.js`.
- The benchmarks run from the step's working directory, which is the checkout by default.
- The action uses `seabed-inscount` from the path when it's there. Otherwise it installs v0.2.0 and
  checks the archive's SHA-256.
- Pull requests from forks are skipped with a notice, before anything is counted.
- When several jobs count benchmarks for the same commit, set `publish: false` in each and run the
  [publish action](../publish) after them, so Seabed comments once.

| Input        | Default                       | Description                                                          |
| ------------ | ----------------------------- | -------------------------------------------------------------------- |
| `benchmarks` | required                      | Criterion bench executables, one per line.                           |
| `url`        | `https://oxc-seabed.void.app` | The Seabed app to upload to.                                         |
| `repeat`     | `1`                           | Count each benchmark this many times, and fail if the counts differ. |
| `publish`    | `true`                        | `false` to leave reporting to the publish action.                    |

The `url` output links to the full report.

To reproduce one count on Linux, run the executable's `--list` once, then:

```sh
seabed-inscount -- path/to/parser-<hash> --test --exact parser/react.development.js
```
