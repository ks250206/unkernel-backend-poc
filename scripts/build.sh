#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
umask 022

target=aarch64-unknown-linux-musl
export CARGO_TARGET_DIR="$PWD/.build/cargo"
export CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER=rust-lld
export CC_aarch64_unknown_linux_musl="$PWD/scripts/musl-cc"

cargo build --locked --release --target "$target" --manifest-path backend/Cargo.toml
cargo build --locked --release --target "$target" --manifest-path worker/Cargo.toml

mkdir -p .build/downloads
stage=$(mktemp -d "$PWD/.build/image.XXXXXX")
trap 'rm -rf "$stage"' EXIT
rootfs="$stage/guest"
host="$stage/host"
mkdir -p "$rootfs" "$host"
release=3.24.4
base=https://dl-cdn.alpinelinux.org/alpine/v3.24/releases

unpack_alpine() {
  local arch=$1 dest=$2 sum archive
  case "$arch" in
    aarch64) sum=4b14c18f7e90a063b61462ea1462a5732c154bf6adad594974fe6487cd98a8de ;;
    x86_64) sum=cdaa38cb8de3537967ee5b6c9b6cd00cc962da2b018e6eea48696bb274923012 ;;
    *) echo "Unsupported Linux build architecture: $arch" >&2; return 1 ;;
  esac
  archive=".build/downloads/alpine-minirootfs-$release-$arch.tar.gz"
  if ! echo "$sum  $archive" | sha256sum --check --status 2>/dev/null; then
    curl -fsSL --retry 3 "$base/$arch/${archive##*/}" -o "$stage/download"
    echo "$sum  $stage/download" | sha256sum --check --status
    mv "$stage/download" "$archive"
  fi
  tar -xzpf "$archive" --no-same-owner -C "$dest"
}

host_arch=$(uname -m)
unpack_alpine "$host_arch" "$host"
unpack_alpine aarch64 "$rootfs"
# Run the host build of apk with its own musl libraries. It reads the guest's
# signed package indexes and unpacks aarch64 packages without executing them.
"$host/lib/ld-musl-$host_arch.so.1" --library-path "$host/lib:$host/usr/lib" "$host/sbin/apk" \
  --root "$rootfs" --arch aarch64 --no-scripts --usermode --no-cache add ca-certificates-bundle libgcc libstdc++ git

install -d "$rootfs/usr/local/bin" "$rootfs/usr/local/sbin" "$rootfs/data" "$rootfs/home/user" "$rootfs/opt/agents"
install -m755 "$CARGO_TARGET_DIR/$target/release/kodama-server" "$CARGO_TARGET_DIR/$target/release/kodama-reply" "$rootfs/usr/local/bin/"
install -m644 guest/inittab "$rootfs/etc/inittab"
install -m755 guest/start.sh "$rootfs/usr/local/sbin/kodama-start"
echo 'user:x:1000:1000:Kodama:/home/user:/bin/sh' >> "$rootfs/etc/passwd"
echo 'kodama:x:1000:' >> "$rootfs/etc/group"
echo alpine > "$rootfs/usr/lib/kw-distro"
echo kodama-v1 > "$rootfs/usr/lib/kw-image"
mkfs.erofs -d0 --all-root -L kwroot "$stage/alpine.erofs" "$rootfs"
mv "$stage/alpine.erofs" .build/alpine.erofs
node scripts/assets.mjs
