# Seabed size action

Upload the sizes of files to Seabed, in bytes. What to build and measure is up to you: binaries,
libraries, WebAssembly modules, archives, bundles. Seabed stores the sizes as the `size` metric and
compares them like any other metric: each pull request with its base, each push with the commits
before it.

```yaml
jobs:
  size:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
      id-token: write # Authenticates the upload.
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      # Build whatever you want to track.
      - run: cargo build --release
      - uses: oxc-project/seabed/actions/size@<commit-sha>
        with:
          files: |
            app=target/release/app
            dist/**/*.wasm
```

- Each line of `files` is `name=path`, or a glob pattern whose files are each named by their path
  relative to `working-directory`. `**` matches any number of directories. Use the same names on
  every upload.
- A line is a single pattern, so a path may contain spaces. Put each pattern on its own line.
- A pattern that matches no files fails the step, so a renamed file doesn't silently drop out.
- The architecture comes from the runner. Set `arch` to store the sizes under the other one.
- Pull requests from forks work as with the [upload action](../upload): the sizes go to Seabed as an
  artifact.
- A run on the default branch whose file has no measurement in its 100 nearest ancestors compares
  with the latest earlier default-branch run that measured it, so sizes uploaded now and then, such
  as by a release workflow, still have a baseline.

| Input               | Default                       | Description                                       |
| ------------------- | ----------------------------- | ------------------------------------------------- |
| `files`             | required                      | `name=path` or glob pattern lines, one per line.  |
| `working-directory` | `.`                           | The directory patterns and paths are relative to. |
| `url`               | `https://oxc-seabed.void.app` | The Seabed app to upload to.                      |
| `arch`              | detected                      | `amd64` or `arm64`, to override the detection.    |
