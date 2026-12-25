#!/bin/bash
# Builds Pi Bot's window driver from the pinned commit of Pi Bot's fork, on a Mac.
#   build.sh <empty folder> [darwin-arm64|darwin-x64|linux-arm64|linux-x64]
# Result: <folder>/<target>/cua-driver for a Mac, <folder>/<target>/libcua_driver_sdk.so for Linux.
# Linux also needs cargo-zigbuild, zig and PIBOT_LINUX_LIBS: see README.md.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
out=${1:?Usage: build.sh <empty folder> [target]}
key=${2:-darwin-arm64}
case $key in
  darwin-arm64) triple=aarch64-apple-darwin ;;
  darwin-x64) triple=x86_64-apple-darwin ;;
  linux-arm64) triple=aarch64-unknown-linux-gnu ;;
  linux-x64) triple=x86_64-unknown-linux-gnu ;;
  *) echo "Unknown target: $key" >&2; exit 1 ;;
esac
libs=
if [[ $key == linux-* ]]; then
  libs=$(cd "${PIBOT_LINUX_LIBS:?Set it to the folder with lib/ and pc/ for this target}" && pwd)
fi
field() { /usr/bin/plutil -extract "$1" raw -o - "$here/manifest.json"; }
repository=$(field source.repository)
commit=$(field source.commit)
mkdir -p "$out"
[ -z "$(ls -A "$out")" ] || { echo "$out is not empty." >&2; exit 1; }
out=$(cd "$out" && pwd)

git clone --filter=blob:none --no-checkout "$repository" "$out/src"
git -C "$out/src" checkout --detach "$commit"
rust="$out/src/libs/cua-driver/rust"

# The compilers write source paths into the file; the builder's own folders do not belong in the
# app. The last matching prefix wins, so the most specific comes last.
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$out/src=/cua"
export CFLAGS="-ffile-prefix-map=$HOME=/build" CXXFLAGS="-ffile-prefix-map=$HOME=/build"
# The Rust version comes from the fork's rust-toolchain.toml, which only rustup's cargo follows.
(cd "$rust" && rustup target add "$triple")
mkdir -p "$out/$key"

# Only one package each: Rust picks the features of shared crates from everything it builds together.
if [[ $key == darwin-* ]]; then
  built="$out/$key/cua-driver"
  # Cargo's own stripping, with Xcode 27, leaves a file that macOS refuses to load; see strip below.
  export MACOSX_DEPLOYMENT_TARGET=13.0 CARGO_PROFILE_RELEASE_STRIP=none
  (cd "$rust" && cargo build --locked -p cua-driver --release --target "$triple")
  cp "$rust/target/$triple/release/cua-driver" "$built"
  # Debug and local symbols only, and before signing.
  strip -S -x "$built"
  # Packaging signs it again, with the app's identity and the same three exceptions.
  codesign --force --sign - --identifier cua-driver --options runtime \
    --entitlements "$here/../../../build/developer-id-inherit.entitlements.plist" "$built"
else
  built="$out/$key/libcua_driver_sdk.so"
  export RUSTFLAGS="-L native=$libs/lib $RUSTFLAGS"
  # Named after the target, so that build programs for this Mac do not get them.
  suffix=${triple//-/_}
  export "PKG_CONFIG_ALLOW_CROSS_$suffix=1"
  export "PKG_CONFIG_LIBDIR_$suffix=$libs/pc" "PKG_CONFIG_PATH_$suffix=$libs/pc"
  # portal-input is input under GNOME and KDE on Wayland; the official library has it too. glibc 2.30
  # is what that library needs, so the app keeps running on the same systems.
  (cd "$rust" && cargo zigbuild --locked -p cua-driver-sdk --release \
    --features cua-driver-sdk/portal-input --target "$triple.2.30")
  cp "$rust/target/$triple/release/libcua_driver_sdk.so" "$built"
fi

for folder in "$HOME" "$out" "${CARGO_HOME:-$HOME/.cargo}" ${libs:+"$libs"}; do
  if LC_ALL=C grep -qaF "$folder" "$built"; then
    echo "The file still contains paths of this computer." >&2
    exit 1
  fi
done
git -C "$out/src" rev-parse HEAD > "$out/$key/commit"
node "$here/../cua-program.ts" "$built"
