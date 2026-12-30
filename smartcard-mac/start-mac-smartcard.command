#!/bin/zsh
DIR="$(cd "$(dirname "$0")" && pwd)"
BIN="$DIR/thai-id-smartcard-bridge"

clear
echo "🏥 Thai ID Smart Card Bridge for macOS (Doctor Assist / NHSO Port 8189)"
echo "-----------------------------------------------------------------------"

if curl -fsS http://127.0.0.1:8189/api/health >/dev/null 2>&1; then
  echo "✅ Smart Card Bridge กำลังทำงานอยู่แล้วที่พอร์ต 8189"
  echo "   กลับไปกดปุ่ม 💳 อ่านบัตรประชาชน ใน Chrome/Edge ได้เลยครับ"
  echo ""
  read -r "?กด Enter เพื่อปิดหน้าต่างนี้..."
  exit 0
fi

if [ ! -x "$BIN" ]; then
  echo "⏳ กำลังคอมไพล์โปรแกรมครั้งแรกด้วย Swift..."
  swiftc -O -framework CryptoTokenKit "$DIR/ThaiIdSmartCardBridge.swift" -o "$BIN" || exit 1
  chmod +x "$BIN"
fi

echo "▶️ เริ่มทำงานที่ 127.0.0.1:8189 (และ localhost:8189)"
echo "   ทำงานเฉพาะภายในเครื่องนี้ 100% (เปิดหน้าต่างนี้ค้างไว้ขณะใช้งาน)"
echo ""
"$BIN"
