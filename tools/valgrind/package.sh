#!/usr/bin/env bash
# Builds Valgrind from tools/valgrind/src and packages callgrind and DHAT with the seabed-valgrind
# and seabed-memory wrappers.
#
#   bash package.sh <archive> [build-dir]
#
# With a build directory, the build is kept there and reused when the source hasn't changed, so CI
# can cache it and run Valgrind's regression tests against it.
set -euo pipefail

archive=$(realpath -m -- "${1:?pass the output archive path}")
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
src="$source_dir/src"

case "$(uname -m)" in
    x86_64) platform=amd64-linux ;;
    aarch64) platform=arm64-linux ;;
    *)
        echo "Unsupported architecture: $(uname -m)" >&2
        exit 1
        ;;
esac

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
build=$(realpath -m -- "${2:-$temp/build}")
stage="$temp/stage"
bundle="$temp/bundle"
mkdir -p -- "$stage" "$bundle" "$(dirname -- "$archive")"

# Valgrind's regression tests expect an in-tree build, so build in a copy of the source. The hash
# covers this script too, so a change to how it configures or builds rebuilds.
hash=$(
    cd -- "$src" && find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum
    sha256sum < "$source_dir/package.sh"
)
hash=$(sha256sum <<< "$hash" | cut -d' ' -f1)
if [[ -f $build/.seabed-source-hash && $(cat -- "$build/.seabed-source-hash") == "$hash" ]]; then
    echo "Reusing the build in $build"
else
    # Only replace a directory this script built, or an empty one, never one with other files.
    if [[ -e $build && ! -f $build/.seabed-source-hash ]] &&
        { [[ ! -d $build ]] || [[ -n $(ls -A -- "$build") ]]; }; then
        echo "$build isn't empty and isn't a build from package.sh, so it won't be replaced." >&2
        exit 1
    fi
    rm -rf -- "$build"
    mkdir -p -- "$build"
    cp -R -- "$src/." "$build/"
    (
        cd -- "$build"
        ./autogen.sh
        ./configure --prefix=/seabed-valgrind --enable-only64bit
        make -j"$(nproc)"
    )
    echo "$hash" > "$build/.seabed-source-hash"
fi
make -C "$build" install DESTDIR="$stage" > /dev/null

prefix="$stage/seabed-valgrind"
lib="$prefix/libexec/valgrind"
install -m 755 "$source_dir/seabed-valgrind" "$bundle/seabed-valgrind"
install -m 755 "$source_dir/seabed-memory" "$bundle/seabed-memory"
install -D -m 755 "$prefix/bin/valgrind" "$bundle/valgrind/bin/valgrind"
# VALGRIND_LIB points the launcher here. Callgrind needs only the tool and the core preload; DHAT
# also preloads its replacement malloc.
install -D -m 755 "$lib/callgrind-$platform" "$bundle/valgrind/lib/callgrind-$platform"
install -m 755 "$lib/dhat-$platform" "$bundle/valgrind/lib/dhat-$platform"
install -m 755 "$lib/vgpreload_core-$platform.so" "$bundle/valgrind/lib/vgpreload_core-$platform.so"
install -m 755 "$lib/vgpreload_dhat-$platform.so" "$bundle/valgrind/lib/vgpreload_dhat-$platform.so"
install -m 644 "$lib/default.supp" "$bundle/valgrind/lib/default.supp"
install -m 644 "$source_dir/../../LICENSE" "$bundle/LICENSE"
install -m 644 "$src/COPYING" "$bundle/LICENSE-Valgrind"

tar -czf "$archive" -C "$bundle" .
cd -- "$(dirname -- "$archive")"
name=$(basename -- "$archive")
sha256sum -- "$name" > "$name.sha256"
