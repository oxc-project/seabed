# Seabed publish action

Report counts that several jobs uploaded for the same commit: comment once on the pull request and
set the `seabed/<arch>` commit statuses. Pushes to `main` also refresh the pull requests that were
waiting on that commit as their baseline.

Upload from each job with `publish: false`, which stores the counts without reporting, then run this
action in a job that needs them all:

```yaml
jobs:
  benchmark:
    strategy:
      matrix:
        component: [parser, linter]
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      id-token: write # Authenticates the upload.
    steps:
      # Check out, then build the component's benchmark.
      - uses: oxc-project/seabed/actions/criterion@<commit-sha>
        with:
          benchmarks: ${{ steps.build.outputs.bench }}
          publish: false

  seabed-publish:
    needs: benchmark
    # Publish what was counted even when a job failed.
    if: ${{ !cancelled() && needs.benchmark.result != 'skipped' }}
    runs-on: ubuntu-24.04
    permissions:
      id-token: write # Authenticates to Seabed.
    steps:
      - uses: oxc-project/seabed/actions/publish@<commit-sha>
```

- The action publishes every architecture uploaded for the job's commit.
- It warns, without failing, when nothing was uploaded for the commit.
- GitHub doesn't give pull requests from forks an OIDC token, so the action skips them with a notice.

| Input | Default                       | Description                                 |
| ----- | ----------------------------- | ------------------------------------------- |
| `url` | `https://oxc-seabed.void.app` | The Seabed app the counts were uploaded to. |
