#!/usr/bin/env bash
# Downloads every release archive the criterion action pins, for every machine, and checks it
# against the pinned SHA-256 and the release's .sha256 file, and that it includes the tool.
set -euo pipefail

test_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
# shellcheck source=actions/criterion/tools.sh
source "$test_dir/../criterion/tools.sh"
temp=$(mktemp -d)
trap 'rm -rf -- "$temp"' EXIT

checked=0
for tool in "${seabed_tools[@]}"; do
    describe "$tool"
    for machine in "${seabed_machines[@]}"; do
        version='' arch='' sha256=''
        if ! pin_tool "$tool" "$machine"; then
            echo "FAIL: $tool has no pinned release for $machine." >&2
            exit 1
        fi
        archive="seabed-$release-$version-linux-$arch.tar.gz"
        url=$(release_url "$release" "$version" "$archive")
        dir="$temp/$archive.d"
        if [[ ! -d $dir ]]; then
            mkdir -- "$dir"
            curl --fail --silent --show-error --location --retry 3 -o "$dir/$archive" "$url"
            curl --fail --silent --show-error --location --retry 3 -o "$dir/$archive.sha256" "$url.sha256"
        fi
        published=$(cut -d' ' -f1 < "$dir/$archive.sha256")
        if [[ $published != "$sha256" ]]; then
            echo "FAIL: $tool on $machine pins $sha256, but $archive.sha256 says $published." >&2
            exit 1
        fi
        echo "$sha256  $dir/$archive" | sha256sum --check --quiet -
        tar -tzf "$dir/$archive" > "$dir/files"
        if ! grep -qxE "(\./)?$bin" "$dir/files"; then
            echo "FAIL: $archive doesn't include $bin." >&2
            exit 1
        fi
        echo "ok: $tool on $machine: $archive"
        checked=$((checked + 1))
    done
done
echo "Checked $checked pins."
