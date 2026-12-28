# shellcheck shell=bash
# The scripts that source this file read the variables it sets.
# shellcheck disable=SC2034
# Sourced by count.sh, and by actions/test/pins.sh, which checks every pinned archive.

# Every tool Seabed supports. Each reports numbers per benchmark as `seabed.<key>=<n>` on stderr,
# and Seabed stores the number for each of `keys` as the metric at the same position in `metrics`,
# described by the unit at the same position in `units`. To add a tool, add it here and pin its
# release in `pin_tool`.
seabed_tools=(inscount valgrind memory)
describe() {
    case "$1" in
        inscount) bin=seabed-inscount release=inscount keys=(instructions) metrics=(instructions) units=(instructions) ;;
        valgrind) bin=seabed-valgrind release=valgrind keys=(cycles) metrics=(cycles) units=("estimated cycles") ;;
        # `peak` is how far the heap grew. The old `memory` metric was the most bytes live at once, setup
        # included, so never upload `peak_growth_bytes` as `memory`: it would compare with those baselines.
        memory)
            bin=seabed-memory release=valgrind
            keys=(peak_growth_bytes allocations) metrics=(peak allocations) units=("bytes of peak growth" allocations)
            ;;
        *) return 1 ;;
    esac
}

# The machines, as `uname -m` names them, that the tools have releases for.
seabed_machines=(x86_64 aarch64)
# Sets `version`, `arch` and `sha256` to the release archive a tool installs from on a machine, or
# returns 1 when there's none. Take each SHA-256 from the release's .sha256 file. seabed-memory
# ships in the valgrind archive, so both tools pin the same release.
pin_tool() {
    # TODO: before merging, pin the first valgrind release whose seabed-memory reports
    # seabed.peak_growth_bytes: set version and both SHA-256s below, and replace valgrind-vTODO in
    # README.md and version=vTODO in tools/valgrind/README.md. actions/test/pins.sh fails until then.
    case "$1/$2" in
        inscount/x86_64) version=v0.3.0 arch=amd64 sha256=d739a355b68d51919daf905333cc8e0b1e81e8f7d247e75e9d6d515d41582b84 ;;
        inscount/aarch64) version=v0.3.0 arch=arm64 sha256=0bca9ddb986d3a50328616fffe790ab46224f7702134ad34c00ec74a450aa72a ;;
        valgrind/x86_64 | memory/x86_64) version=vTODO arch=amd64 sha256=TODO ;;
        valgrind/aarch64 | memory/aarch64) version=vTODO arch=arm64 sha256=TODO ;;
        *) return 1 ;;
    esac
}

# The URL of a release archive.
release_url() {
    local release=$1 version=$2 archive=$3
    echo "https://github.com/oxc-project/seabed/releases/download/$release-$version/$archive"
}
