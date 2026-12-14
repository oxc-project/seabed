# Seabed

Tools for benchmarking Oxc.

- [inscount](tools/inscount) counts executed machine instructions on GitHub-hosted Linux runners.
- [The upload action](actions/upload) sends those counts to Seabed from GitHub Actions.
- [The criterion action](actions/criterion) counts every benchmark in criterion executables and uploads them.
- [The publish action](actions/publish) comments once after several jobs upload counts for the same commit.
- [The Seabed app](app) compares each pull request with its base and reports on the pull request.
