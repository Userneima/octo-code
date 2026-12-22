# yuchao-code packages

These scripts make the two downloads on the release page: a local web app for Apple Silicon Macs and one for Windows x64. Both are built on an Apple Silicon Mac. Neither is notarized or code signed.

## What you need

- An Apple Silicon Mac with Xcode command line tools.
- The repository's toolchain: run `vp i` once (see [docs/operations/00_development.md](../../docs/operations/00_development.md)). The scripts run under Node 26 via `vp env exec --node 26.14.0`.
- Rust with the `aarch64-apple-darwin` target. For Windows, also `rustup target add x86_64-pc-windows-msvc` and `cargo install --locked cargo-xwin`. The first Windows build downloads the Microsoft C runtime and Windows SDK files, which are covered by Microsoft's license terms.

## Build and package

Keep the checkout outside your home folder, for example in `/Users/Shared/yuchao-code`. The server executable records the path it was built from, and `package.sh` refuses to ship your home folder path.

From the repository root:

```bash
vp env exec --node 26.14.0 -- bash packaging/yuchao-code/build.sh 0.1.15-fork.5 all
bash packaging/yuchao-code/package.sh 0.1.15-fork.5 "$(git rev-parse HEAD)" all
```

`build.sh` writes the runtimes to `release-packages/` and puts the version-bumped `package.json` files back when it finishes. Use `mac` or `win` instead of `all` to build one platform. The Mac runtime is smoke-tested during the build; the Windows runtime cannot run on macOS, so test it on Windows before sharing it.

`package.sh` adds the launcher, README, LICENSE and TRADEMARK.md from this folder, scans each package for your home folder path, tokens and private keys, then writes `yuchao-code-mac-arm64.zip`, `yuchao-code-windows-x64.zip` and `SHA256SUMS`. Put any other private strings that must not ship in `PACKAGE_SCAN_PATTERN` as a regular expression.

## What the packages contain

- `Start.command` (Mac) or `Start.cmd` (Windows) starts the server on `127.0.0.1:47832` with data in `~/.yuchao-code` (or an existing `~/.octo-code` from before the rename), separate from an official T3 Code install.
- `runtime/` is the single-executable `t3` server with its client, native modules and resource monitor.
- `README.txt` explains how to start it and what to do when the system blocks an unsigned download.
