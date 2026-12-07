#!/bin/sh
# Link the Linux turn controller for glibc 2.28.
# Source builds keep the host linker. Call this only for a release artifact.
# ZIG may name an existing zig 0.15.2 binary; otherwise the official tarball is unpacked in a temp directory.
# The installable file stays at Cargo's --target path: target/<triple>/release/librsh_native_turn_control.so.
set -eu
target="${1:-x86_64-unknown-linux-gnu}"
case "$target" in
  x86_64-unknown-linux-gnu)
    triple=x86_64-linux-gnu.2.28
    zig_arch=x86_64
    zig_sha=02aa270f183da276e5b5920b1dac44a63f1a49e55050ebde3aecc9eb82f93239
    ;;
  aarch64-unknown-linux-gnu)
    triple=aarch64-linux-gnu.2.28
    zig_arch=aarch64
    zig_sha=958ed7d1e00d0ea76590d27666efbf7a932281b3d7ba0c6b01b0ff26498f667f
    ;;
  *) echo "unsupported rust target $target" >&2; exit 1 ;;
esac
root=$(CDPATH= cd -- "$(dirname "$0")/../../.." && pwd)
crate="$root/rsh/Engine/core/native-headless/rust-turn-control"
workdir=$(mktemp -d)
cleanup() { rm -rf "$workdir"; }
trap cleanup EXIT
absolute() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *)
      dir=$(CDPATH= cd -- "$(dirname "$1")" && pwd)
      printf '%s\n' "$dir/$(basename "$1")"
      ;;
  esac
}
if [ -n "${ZIG:-}" ]; then
  zig=$(absolute "$ZIG")
else
  archive="$workdir/zig.tar.xz"
  url="https://ziglang.org/download/0.15.2/zig-${zig_arch}-linux-0.15.2.tar.xz"
  curl --proto '=https' --tlsv1.2 -fsSL "$url" -o "$archive"
  printf '%s  %s\n' "$zig_sha" "$archive" | sha256sum -c -
  tar -xJf "$archive" -C "$workdir"
  zig="$workdir/zig-${zig_arch}-linux-0.15.2/zig"
fi
zig_version=$("$zig" version)
if [ "$zig_version" != "0.15.2" ]; then
  echo "zig 0.15.2 required, found $zig_version" >&2
  exit 1
fi
export RSH_TURN_ZIG="$zig"
export RSH_TURN_ZIG_TRIPLE="$triple"
linker="$workdir/linker"
cat > "$linker" << 'EOF'
#!/bin/sh
exec "$RSH_TURN_ZIG" cc -target "$RSH_TURN_ZIG_TRIPLE" "$@"
EOF
chmod +x "$linker"
env_key=$(printf '%s' "$target" | tr '[:lower:]-' '[:upper:]_')
export "CARGO_TARGET_${env_key}_LINKER=$linker"
cargo build --locked --release --target "$target" --manifest-path "$crate/Cargo.toml"
source_addon="$crate/target/$target/release/librsh_native_turn_control.so"
node_addon="$crate/target/$target/release/turn-control.node"
cp "$source_addon" "$node_addon"
versions="$workdir/glibc-versions.txt"
readelf --version-info "$source_addon" | tee "$versions"
maximum=$(sed -n 's/.*Name: GLIBC_\([0-9.]*\).*/\1/p' "$versions" | sort -V | tail -1)
test -n "$maximum"
dpkg --compare-versions "$maximum" le 2.28
printf '%s\n' "$source_addon"
