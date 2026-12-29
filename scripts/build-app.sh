#!/bin/bash
# WSL2 から Windows アプリ(exe 1 つ)を作る。要るものは README の「Windows アプリ」を参照
set -euo pipefail
cd "$(dirname "$0")/.."
target=x86_64-pc-windows-msvc

npm run build
# /usr/bin/llvm-rc が古いとアイコンを埋め込めないので、14 を先に探させる
export PATH="/usr/lib/llvm-14/bin:$PATH"
(cd src-tauri && cargo build --release --target "$target" --features tauri/custom-protocol)

mkdir -p dist-app
cp "${CARGO_TARGET_DIR:-src-tauri/target}/$target/release/ccpaint.exe" dist-app/ccpaint.exe
echo "できました: $PWD/dist-app/ccpaint.exe"
