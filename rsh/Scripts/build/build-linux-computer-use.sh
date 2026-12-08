#!/bin/sh
# Stage RSH's pinned, window-scoped CUA SDK for the Linux host architecture.
set -eu

root=$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)
package="$root/rsh/Modules/Official/computer-use/computer-use"
upstream=f1bb398202c1bdb8faba26f7e0b504fe14e6610b
archive_sha=269996f744a6e02f000d0aacc35a114c390936f1dc1bf36ad11c59848044fb0c
patch="$package/native/cua-0.73.6-rsh-x11.patch"

case "$(uname -sm)" in
  'Linux x86_64') arch=x64 ;;
  'Linux aarch64') arch=arm64 ;;
  *) echo "Computer Use requires Linux x64 or arm64" >&2; exit 1 ;;
esac

out="$package/lib/native/linux-$arch"
cache="$root/.artifacts/computer-use-build"
mkdir -p "$cache" "$package/lib/native"
exec 9>"$cache/linux-$arch.lock"
flock 9

build_key=$(
  for input in "$patch" "$0" "$root/rsh/Scripts/build/stage-linux-computer-use.mjs"; do
    sha256sum < "$input"
  done | sha256sum | cut -d ' ' -f 1
)
if [ -z "${RSH_CUA_DRIVER_SO:-}" ] && [ -f "$out/build-id" ] \
  && [ "$(cat "$out/build-id")" = "$build_key" ] \
  && [ -f "$out/libcua_driver_sdk.so" ] && [ -f "$out/index.js" ]; then
  exit 0
fi

work=$(mktemp -d "$cache/build-$arch.XXXXXX")
trap 'rm -rf "$work"' EXIT
source="$work/source"
mkdir "$source"

archive="$cache/cua-$upstream.tar.gz"
if [ ! -f "$archive" ]; then
  curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location \
    "https://codeload.github.com/trycua/cua/tar.gz/$upstream" -o "$work/archive"
  printf '%s  %s\n' "$archive_sha" "$work/archive" | sha256sum -c -
  mv "$work/archive" "$archive"
fi
printf '%s  %s\n' "$archive_sha" "$archive" | sha256sum -c -

prefix="cua-$upstream"
tar -xzf "$archive" -C "$source" --strip-components=1 --wildcards \
  "$prefix/LICENSE.md" "$prefix/libs/cua/*" "$prefix/libs/cua-driver/rust/*" \
  "$prefix/libs/cua-driver/wayland-helper/*" "$prefix/libs/cua-driver/docs/*"
crate="$source/libs/cua-driver/rust"
patch --batch --forward --fuzz=0 --directory "$crate" -p1 --dry-run < "$patch"
patch --batch --forward --fuzz=0 --directory "$crate" -p1 < "$patch"

if [ -n "${RSH_CUA_DRIVER_SO:-}" ]; then
  addon="$RSH_CUA_DRIVER_SO"
else
  target="$cache/target-$arch"
  (
    cd "$crate"
    CARGO_TARGET_DIR="$target" cargo build --locked --release --package cua-driver-sdk --lib
  )
  addon="$target/release/libcua_driver_sdk.so"
fi

case "$arch" in
  x64) machine='Advanced Micro Devices X86-64' ;;
  arm64) machine=AArch64 ;;
esac
LC_ALL=C readelf --file-header "$addon" | grep -F "$machine" >/dev/null

stage="$work/stage"
node "$root/rsh/Scripts/build/stage-linux-computer-use.mjs" "$package" "$addon" "$source/LICENSE.md" "$stage"
if [ -n "${RSH_CUA_DRIVER_SO:-}" ]; then
  printf 'override %s\n' "$build_key" > "$stage/build-id"
else
  printf '%s\n' "$build_key" > "$stage/build-id"
fi
if [ -d "$out" ]; then
  mv "$out" "$work/previous"
fi
if ! mv "$stage" "$out"; then
  if [ -d "$work/previous" ]; then mv "$work/previous" "$out"; fi
  exit 1
fi
printf 'build: staged the Linux %s Computer Use driver\n' "$arch"
