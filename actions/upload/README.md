# Seabed upload action

Upload instruction counts from [`seabed-inscount`](../../tools/inscount), estimated cycles from
[`seabed-valgrind`](../../tools/valgrind), or peak heap growth and allocations from
[`seabed-memory`](../../tools/valgrind#peak-memory-and-allocations), to Seabed. Seabed compares
each pull request with its base on `main`, comments on the pull request, and sets a
`seabed/<arch>` commit status. Pushes to `main` become the baselines. The
[criterion action](../criterion) and the [size action](../size) measure and upload through this
action's script, so most repositories use one of those instead.

Write the counts to a JSON file. Use the same benchmark names on every commit.

```json
{ "benchmarks": { "parser[checker.ts]": 123456789, "linter[checker.ts]": 98765432 } }
```

Seabed keeps each metric separately and compares a metric only with the same metric. Set `metric`
to `cycles` for counts from `seabed-valgrind`. For counts from `seabed-memory`, set it to `peak` for
`seabed.peak_growth_bytes`, `memory` for `seabed.peak_bytes`, or `allocations`. Set it either as the
input or as a `"metric"` field in the file. A job can upload several metrics for the same commit, and
the report shows each.
For the sizes of files in bytes, use the [size action](../size), which uploads them as `size`.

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
      # Build the benchmarks and install seabed-inscount as its README shows.
      - name: Count instructions
        shell: bash
        run: |
          # The program's own output goes to /dev/null, so only the count is captured.
          count() {
            seabed-inscount -- "$@" > /dev/null 2> count.log || { cat count.log >&2; return 1; }
            sed -n 's/^seabed\.instructions=\([0-9][0-9]*\)$/\1/p' count.log
          }
          jq -n \
            --argjson parser "$(count ./target/release/parser checker.ts)" \
            --argjson linter "$(count ./target/release/linter checker.ts)" \
            '{benchmarks: {"parser[checker.ts]": $parser, "linter[checker.ts]": $linter}}' > results.json
      - uses: oxc-project/seabed/actions/upload@<commit-sha>
        with:
          results: results.json
```

- Benchmark the default checkout. For a pull request, that's GitHub's merge commit, which is what
  Seabed compares with the base.
- Jobs that measure different benchmarks for the same commit, such as one job per component, each
  upload their own file. Seabed merges them into one run, and comments once the workflow run
  finishes, with whatever its jobs uploaded.
- The architecture comes from the runner (`amd64` or `arm64`). Seabed only compares runs on the same
  architecture.
- GitHub doesn't give pull requests from forks an OIDC token. On those, the action saves the counts
  as an artifact named `seabed-fork-*`, kept for 7 days, and announces the run to Seabed, which
  reads the artifact from GitHub once the run finishes. Fork results report on their pull request
  but never become a baseline, and set no commit status. See
  [Pull requests from forks](../../app/README.md#pull-requests-from-forks). Give the benchmark job
  no condition that skips forks; the job needs nothing beyond `pull_request`'s read-only token.
- The step writes the comparison to the job summary and sets the `url` output to the full report.
  On a pull request from a fork, nothing is uploaded during the job, so `url` is empty and the
  report appears on the pull request once Seabed reads the artifact.

| Input     | Default                       | Description                                              |
| --------- | ----------------------------- | -------------------------------------------------------- |
| `results` | required                      | Path to the JSON file.                                   |
| `metric`  | the file's, or `instructions` | `instructions`, `cycles`, `size`, `peak`, `memory` or `allocations`. |
| `url`     | `https://oxc-seabed.void.app` | The Seabed app to upload to.                             |
| `arch`    | detected                      | `amd64` or `arm64`, to override the detection.           |
