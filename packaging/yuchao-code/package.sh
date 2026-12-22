#!/usr/bin/env bash
# Wraps the runtimes from build.sh into the downloadable yuchao-code zips plus SHA256SUMS.
# Usage: packaging/yuchao-code/package.sh <version> <source-commit> [mac|win|all]
# Set PACKAGE_SCAN_PATTERN to an extra regex of private strings that must not ship.
set -euo pipefail
version="${1:?usage: packaging/yuchao-code/package.sh <version> <source-commit> [mac|win|all]}"
source_sha="${2:?source commit required}"
targets="${3:-all}"
here="$(cd "$(dirname "$0")" && pwd -P)"
root="$(cd "$here/../.." && pwd -P)"
out="$root/release-packages"
cd "$out"

stage() {
  local platform="$1" zip="$2"
  rm -rf "$out/$platform" "$out/$zip"
  mkdir -p "$out/$platform/yuchao-code/runtime"
  local dir="$out/$platform/yuchao-code"
  cp -p "$root/LICENSE" "$root/TRADEMARK.md" "$dir/"
  sed "s/@SOURCE_SHA@/$source_sha/" "$here/$platform/README.txt" > "$dir/README.txt"
  if [[ "$platform" == mac ]]; then
    cp -p "$here/mac/Start.command" "$dir/"
    tar xzf "$out/t3-$version-darwin-arm64.tar.gz" --strip-components=1 -C "$dir/runtime"
    codesign --verify --strict "$dir/runtime/t3"
  else
    cp -p "$here/win/Start.cmd" "$dir/"
    local unpack; unpack="$(mktemp -d)"
    unzip -q "$out/t3-$version-win32-x64.zip" -d "$unpack"
    cp -Rp "$unpack"/*/. "$dir/runtime/"
    test -f "$dir/runtime/t3.exe"
  fi
  grep -q '<title>yuchao-code' "$dir/runtime/client/index.html"
  grep -q 'yuchao-code' "$dir/runtime/client/manifest.webmanifest"
  test -s "$dir/runtime/client/third-party-licenses.json"
  PACKAGE_SCAN_ROOT="$dir" python3 - <<'PY'
import os, re
from pathlib import Path
root = Path(os.environ["PACKAGE_SCAN_ROOT"]).resolve()
patterns = [re.escape(os.environ["HOME"]).encode(), rb"github_pat_[A-Za-z0-9_]{40,}", rb"ghp_[A-Za-z0-9]{30,}",
            rb"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----\s+[A-Za-z0-9+/]{32,}"]
if os.environ.get("PACKAGE_SCAN_PATTERN"):
    patterns.append(os.environ["PACKAGE_SCAN_PATTERN"].encode())
pattern = re.compile(b"|".join(patterns))
bad = []
for p in root.rglob("*"):
    if p.is_symlink():
        assert p.resolve().is_relative_to(root), p
    elif p.is_file() and (p.name in (".env", ".npmrc", ".DS_Store") or pattern.search(p.read_bytes())):
        bad.append(str(p.relative_to(root)))
assert not bad, f"private data in package: {bad[:15]}"
PY
  (cd "$out/$platform" && COPYFILE_DISABLE=1 zip -qry -y "$out/$zip" yuchao-code)
  unzip -tq "$out/$zip"
}

[[ "$targets" == mac || "$targets" == all ]] && stage mac yuchao-code-mac-arm64.zip
[[ "$targets" == win || "$targets" == all ]] && stage win yuchao-code-windows-x64.zip
shasum -a 256 yuchao-code-*.zip > SHA256SUMS
cat SHA256SUMS
