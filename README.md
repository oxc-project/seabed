# Seabed

Tools for benchmarking Oxc.

- [inscount](tools/inscount) counts executed machine instructions on GitHub-hosted Linux runners.
- [valgrind](tools/valgrind) estimates cycles with Seabed's build of Valgrind's callgrind, which
  simulates the caches, and measures peak heap memory and allocations with its build of DHAT
  ([`seabed-memory`](tools/valgrind#peak-memory-and-allocations)).
- [The upload action](actions/upload) sends those counts to Seabed from GitHub Actions.
- [The criterion action](actions/criterion) counts every benchmark in criterion executables and uploads them.
- [The size action](actions/size) uploads the sizes of whatever files you build.
- [The Seabed app](app) compares each pull request with its base and reports on the pull request.

## Using Seabed in a repository

1. Install the [oxc-seabed](https://github.com/apps/oxc-seabed) GitHub App on the repository.
   Seabed reports on pull requests and sets commit statuses through it.
2. The repository's owner must be in the app's `SEABED_ALLOWED_OWNERS`, which a Seabed maintainer
   sets, as the [app's README](app/README.md#deploy) describes. Uploads from other owners are
   rejected.
3. Give the benchmark job `id-token: write`, which authenticates the upload. Pull requests from
   forks get no token and need nothing extra: their results go to Seabed as an artifact.
4. Use the actions by the commit SHA of a commit on `main`, as in
   `oxc-project/seabed/actions/criterion@<commit-sha>`, not by branch.
5. Run on GitHub-hosted `ubuntu-24.04` (amd64) or `ubuntu-24.04-arm` (arm64) runners. The tools
   are built and tested only for those.
6. Build [criterion2](https://github.com/Boshen/criterion2.rs) benchmarks with its `callgrind`
   feature, so each count covers the routine alone. The memory tool sees only allocations that go
   through `malloc`, so build those benchmarks with the system allocator.

The [criterion action's README](actions/criterion) has a complete workflow.

## Releasing

The tools are released from tags: `inscount-vX.Y.Z` for inscount and `valgrind-vX.Y.Z` for valgrind,
which ships both `seabed-valgrind` and `seabed-memory`.

1. Push the tag on a commit on `main`, for example `git tag valgrind-v0.3.0 && git push origin
   valgrind-v0.3.0`. Use plain `X.Y.Z` versions; the publish job rejects anything else. The tag's
   workflow builds and tests each architecture, then publishes the archives and their `.sha256`
   files as a release.
2. Tags and releases are immutable. To fix a bad release, release a new version; don't move or
   reuse the tag.
3. Update the pins in [`actions/criterion/tools.sh`](actions/criterion/tools.sh): the version and
   each architecture's SHA-256, taken from the release's `.sha256` files. Update the version in the
   tool's README and in the [criterion action's README](actions/criterion). The `actions` workflow
   downloads every pinned archive and checks its SHA-256.
4. Once that's merged, repositories that use the criterion action move their pinned commit SHA to
   pick up the new release.

## License

Seabed is MIT licensed, except:

- `tools/valgrind/src`, which is Valgrind's source with Seabed's changes and is licensed under the
  GNU General Public License, version 3 or later. The valgrind archives ship binaries built from it
  under the same license.
- `tools/inscount` draws on DynamoRIO's samples, which are BSD licensed
  ([notices](tools/inscount/LICENSE-DynamoRIO-samples)). The inscount archives ship DynamoRIO's
  binaries under DynamoRIO's license, included in each archive as `LICENSE-DynamoRIO`.
