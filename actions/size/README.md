# Seabed size action

Upload the sizes of built files, such as release binaries, to Seabed in bytes. Seabed stores them as
the `size` metric, compares each pull request with its base like any other metric, and reports them
in the same pull request comment.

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
      - run: cargo build --release --bin oxlint --bin oxfmt
      - uses: oxc-project/seabed/actions/size@<commit-sha>
        with:
          files: |
            oxlint=target/release/oxlint
            oxfmt=target/release/oxfmt
```

- Each line of `files` is `name=path`. A bare path is named after its file. Use the same names on
  every commit.
- The architecture comes from the runner. Set `arch` when the files are cross-compiled for the other
  one.
- Pull requests from forks work as with the [upload action](../upload): the sizes go to Seabed as an
  artifact.

## Measure what you ship

Build with the profile you release with. Sizes are deterministic for the same profile and source,
but a cheaper profile doesn't track the release binary's changes. Measured on Oxc over 40 commits,
building `oxlint` and `oxfmt`:

| Profile                     | Rebuild | `oxlint` change | `oxfmt` change |
| --------------------------- | ------: | --------------: | -------------: |
| Release: fat LTO, 1 CGU     |   173 s |   +33,088 bytes |      +16 bytes |
| Fat LTO, 16 codegen units   |   144 s |  +231,936 bytes |      +16 bytes |
| Thin LTO, 16 codegen units  |    67 s |   +68,912 bytes |  +16,272 bytes |
| No LTO, 16 codegen units    |    48 s |   +50,816 bytes |  +17,200 bytes |

More codegen units change how code is partitioned and inlined from commit to commit, and without fat
LTO, code that whole-program optimization removes stays in. Either reports growth that never ships.

To keep a release-profile build from slowing anything down:

- Measure sizes in their own workflow. Seabed merges the uploads for a commit into one report and
  waits only for the workflow that uploaded them, so a slow size build doesn't hold back the
  instruction counts.
- Build every measured binary in one `cargo build`, so their link-time optimizations run in
  parallel.
- Skip changes that can't affect the binary with a `paths` filter, and cache dependencies.
