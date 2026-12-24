#!/bin/bash
set -euo pipefail
trap 'rc=$?; echo ""; echo "El proceso terminó con código $rc."; read -r -p "Pulsa Intro para cerrar..." _ || true' EXIT
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$HOME/.bun/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
echo "ContaPlus Pro Rust · 0.7.0 para Apple Silicon"
if [[ "$(uname -s)" != Darwin || "$(uname -m)" != arm64 ]]; then
  echo "Este instalador de compilación requiere macOS Apple Silicon."; exit 1
fi
if ! xcode-select -p >/dev/null 2>&1; then
  echo "Necesitas las herramientas oficiales de Apple (Command Line Tools)."
  echo "Instálalas ejecutando: xcode-select --install"
  echo "Después vuelve a abrir este archivo."; exit 1
fi
if ! command -v cargo >/dev/null || ! command -v rustup >/dev/null; then
  echo "Instala Rust desde https://rustup.rs/ siguiendo las instrucciones oficiales."
  echo "Después vuelve a abrir este archivo."; exit 1
fi
if ! command -v bun >/dev/null; then
  echo "Instala Bun desde https://bun.sh/ siguiendo las instrucciones oficiales."
  echo "Después vuelve a abrir este archivo."; exit 1
fi
if ! command -v node >/dev/null; then
  echo "Instala una versión LTS de Node.js desde https://nodejs.org/."
  echo "Después vuelve a abrir este archivo."; exit 1
fi
echo "Se descargarán las dependencias de desarrollo y se construirá la aplicación."
echo "No se modificará ContaPlus Pro 0.6.0 ni sus datos."
read -r -p "¿Continuar? [s/N] " choice
[[ "$choice" = s || "$choice" = S ]] || exit 0
rustup target add aarch64-apple-darwin
bun install --frozen-lockfile
bun run typecheck
bun test
cargo test --release --manifest-path rust-core/Cargo.toml --locked
bun run rust:package:mac
APP="src-tauri/target/aarch64-apple-darwin/release/bundle/macos/ContaPlus Pro Rust.app"
test -d "$APP"
codesign --force --deep --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
echo "Compilación completada. Arrastra la app a Aplicaciones si quieres instalarla."
open -R "$APP"
