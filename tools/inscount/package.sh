#!/usr/bin/env bash
set -euo pipefail

archive=$(realpath -m -- "${1:?pass the output archive path}")
source_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
version=11.92.20791

case "$(uname -m)" in
    x86_64)
        asset="DynamoRIO-Linux-$version.tar.gz"
        checksum=e9a97280cd2a11448a448689bac951d8f27caa183967eae24ba82fd3ddc212af
        ;;
    aarch64)
        asset="DynamoRIO-AArch64-Linux-$version.tar.gz"
        checksum=8f01aea39c060ab4cfa390fd5d421b0d78d133473928d4b723cd1b8a75e908d9
        ;;
    *)
        echo "Unsupported architecture: $(uname -m)" >&2
        exit 1
        ;;
esac

temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT
dr="$temp/dynamorio"
bundle="$temp/bundle"
mkdir -p -- "$dr" "$bundle" "$(dirname -- "$archive")"

url="https://github.com/DynamoRIO/dynamorio/releases/download/cronbuild-$version/$asset"
curl --fail --silent --show-error --location --retry 3 "$url" -o "$temp/$asset"
printf '%s  %s\n' "$checksum" "$temp/$asset" | sha256sum --check
tar -xzf "$temp/$asset" -C "$dr" --strip-components=1

cmake -S "$source_dir" -B "$temp/build" -DCMAKE_BUILD_TYPE=Release -DDynamoRIO_DIR="$dr/cmake"
cmake --build "$temp/build" --parallel

install -m 755 "$source_dir/seabed-inscount" "$bundle/seabed-inscount"
install -m 644 "$temp/build/libseabed_inscount.so" "$bundle/libseabed_inscount.so"
install -D -m 755 "$dr/bin64/drrun" "$bundle/dynamorio/bin64/drrun"
# Linux drrun starts this shared object with execve.
install -D -m 755 "$dr/lib64/release/libdynamorio.so" "$bundle/dynamorio/lib64/release/libdynamorio.so"
install -m 644 "$source_dir/../../LICENSE" "$bundle/LICENSE"
install -m 644 "$source_dir/LICENSE-DynamoRIO-samples" "$bundle/LICENSE-DynamoRIO-samples"
install -m 644 "$dr/License.txt" "$bundle/LICENSE-DynamoRIO"

tar -czf "$archive" -C "$bundle" .
cd -- "$(dirname -- "$archive")"
name=$(basename -- "$archive")
sha256sum -- "$name" > "$name.sha256"
