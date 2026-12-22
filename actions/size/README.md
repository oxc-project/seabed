# Seabed size action

Upload the sizes of any files to Seabed, in bytes: release binaries, Node-API addons, WebAssembly
modules, archives, bundles. Seabed stores them as the `size` metric, charts each file's history on
the repository page, and compares every upload with the last one.

The cheapest way to track what you ship is to measure it where you already build it: in the release
workflow. Add a job after the builds that downloads their artifacts and uploads their sizes.

```yaml
jobs:
  # ... the jobs that build and upload the release artifacts ...

  size:
    needs: [build]
    runs-on: ubuntu-latest
    # Sizes are for tracking. A Seabed outage shouldn't fail the release.
    continue-on-error: true
    permissions:
      id-token: write # Authenticates the upload.
    steps:
      - uses: actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2
        with:
          path: artifacts
      - uses: oxc-project/seabed/actions/size@<commit-sha>
        with:
          working-directory: artifacts
          files: |
            **/*.node
            **/*.wasm
            **/*.tar.gz
            **/*.zip
```

- Each line of `files` is a glob pattern, and each file it matches is named by its path relative to
  `working-directory`, such as `bindings-x86_64-unknown-linux-gnu/app.linux-x64-gnu.node`. Or write
  `name=path` to name one file yourself. Use names that stay the same from release to release, so
  leave versions out of them.
- A pattern that matches no files fails the step, so a renamed artifact doesn't silently drop out.
- Files for every target can come from one job. The upload's architecture is the runner's; put the
  target in the name, as artifact names usually do.
- Runs on the default branch compare each file with the latest earlier run that measured it, even
  hundreds of commits back. That's the previous release. Pull requests compare with their base, as
  for every metric, so a workflow can also upload sizes on pull requests.
- Pull requests from forks work as with the [upload action](../upload): the sizes go to Seabed as an
  artifact.

| Input               | Default                       | Description                                          |
| ------------------- | ----------------------------- | ---------------------------------------------------- |
| `files`             | required                      | Glob patterns or `name=path` lines, one per line.    |
| `working-directory` | `.`                           | The directory patterns and paths are relative to.    |
| `url`               | `https://oxc-seabed.void.app` | The Seabed app to upload to.                         |
| `arch`              | detected                      | `amd64` or `arm64`, to override the detection.       |

## Why not measure every pull request

Measuring a pull request means building it the way you release it, and a cheaper profile doesn't
track the release binary. Built at two Oxc commits 40 apart:

| Profile                    | Rebuild | `oxlint` change | `oxfmt` change |
| -------------------------- | ------: | --------------: | -------------: |
| Release: fat LTO, 1 CGU    |   173 s |   +33,088 bytes |      +16 bytes |
| Fat LTO, 16 codegen units  |   144 s |  +231,936 bytes |      +16 bytes |
| Thin LTO, 16 codegen units |    67 s |   +68,912 bytes |  +16,272 bytes |
| No LTO, 16 codegen units   |    48 s |   +50,816 bytes |  +17,200 bytes |

Uploading from the release costs a download and a few seconds, and measures exactly what users get.
