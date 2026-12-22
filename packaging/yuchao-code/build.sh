#!/usr/bin/env bash
# Builds the yuchao-code local web runtimes on an Apple Silicon Mac.
# Usage: packaging/yuchao-code/build.sh <version> [mac|win|all]
# Needs Node 26 (vp env exec --node 26.14.0), Rust with the aarch64-apple-darwin target and,
# for Windows, the x86_64-pc-windows-msvc target plus cargo-xwin (cargo install --locked cargo-xwin).
set -euo pipefail
version="${1:?usage: packaging/yuchao-code/build.sh <version> [mac|win|all]}"
targets="${2:-all}"
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
out="$root/release-packages"
cd "$root"

unset T3CODE_CLI_MAC_SIGN_IDENTITY APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
export RUSTFLAGS="--remap-path-prefix=$HOME=/build --remap-path-prefix=$root=/src"

# The version bump touches tracked package.json files; put them back afterwards.
versioned=(apps/desktop/package.json apps/server/package.json apps/web/package.json packages/contracts/package.json)
backup="$(mktemp -d)"
for file in "${versioned[@]}"; do mkdir -p "$backup/$(dirname "$file")"; cp -p "$file" "$backup/$file"; done
trap 'for file in "${versioned[@]}"; do cp -p "$backup/$file" "$file"; done' EXIT

node scripts/update-release-package-versions.ts "$version"
APP_VERSION="$version" vp run --filter t3 build
mkdir -p "$out"

if [[ "$targets" == mac || "$targets" == all ]]; then
  cargo build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target aarch64-apple-darwin
  mkdir -p "$out/monitor-mac/darwin-arm64"
  cp native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor "$out/monitor-mac/darwin-arm64/"
  node apps/server/scripts/cli.ts build-exe
  node scripts/build-cli-archive.ts --platform mac --arch arm64 --version "$version" \
    --resource-monitor-dir "$out/monitor-mac" --output-dir "$out"
  node scripts/smoke-cli-archive.ts --archive "$out/t3-$version-darwin-arm64.tar.gz" --expect-version "$version"
fi

if [[ "$targets" == win || "$targets" == all ]]; then
  cargo xwin build --locked --release --manifest-path native/resource-monitor/Cargo.toml --target x86_64-pc-windows-msvc
  mkdir -p "$out/monitor-win/win32-x64"
  cp native/resource-monitor/target/x86_64-pc-windows-msvc/release/t3-resource-monitor.exe "$out/monitor-win/win32-x64/"
  node apps/server/scripts/cli.ts build-exe --target win-x64
  node scripts/build-cli-archive.ts --platform win --arch x64 --version "$version" \
    --resource-monitor-dir "$out/monitor-win" --output-dir "$out"
  # The Windows archive cannot be smoke-tested on macOS; test it on Windows before trusting it.
fi
