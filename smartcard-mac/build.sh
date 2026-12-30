#!/bin/zsh
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
BIN="$DIR/thai-id-smartcard-bridge"

echo "🔨 Compiling Thai ID Smart Card Bridge for macOS..."
swiftc -O -framework CryptoTokenKit "$DIR/ThaiIdSmartCardBridge.swift" -o "$BIN"
chmod +x "$BIN" "$DIR/start-mac-smartcard.command"
echo "✅ Built: $BIN"

if [[ "${1:-}" == "--self-test" ]]; then
  "$BIN" --self-test
fi
