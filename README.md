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

Seabed is MIT licensed, except `tools/valgrind/src`, which is Valgrind's source with Seabed's
changes and is licensed under the GNU General Public License, version 3 or later.
