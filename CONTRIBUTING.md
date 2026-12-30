# Contributing Guide (แนวทางการร่วมพัฒนา)

ยินดีต้อนรับบุคลากรสาธารณสุข นักพัฒนาระบบโรงพยาบาล และนักพัฒนาอิสระทุกท่านครับ!

## โครงสร้างโปรเจกต์
- `extension/` — ส่วนขยาย Chrome / Edge (Manifest V3, Zero-dependency JavaScript)
- `smartcard-mac/` — โปรแกรมเชื่อมเครื่องอ่านบัตรประชาชนสำหรับ macOS (Swift + PCSC/CryptoTokenKit, พอร์ต `8189`)
- `smartcard-windows/` — โปรแกรมเชื่อมเครื่องอ่านบัตรประชาชนสำหรับ Windows (C# + `winscard.dll`, ใช้ `.NET` ในตัว Windows ไม่ต้องใช้สิทธิ์ Admin, พอร์ต `8189`)
- `scripts/test_and_package.py` — ชุดทดสอบอัตโนมัติ + ตัวตรวจ PDPA/ความลับ + ตัวแพ็กไฟล์ `.zip`

## แนวทางการส่ง Pull Request
1. **ห้ามใส่ข้อมูลจริงของประชาชน/เจ้าหน้าที่ หรือคีย์ลับใดๆ** (ใช้เฉพาะข้อมูลจำลองในการทดสอบ)
2. รันทดสอบทุกครั้งก่อนส่ง PR:
   ```bash
   python3 scripts/test_and_package.py
   ```
3. หากแก้ไขโค้ด macOS Smart Card Bridge ให้คอมไพล์และรัน `--self-test`:
   ```bash
   ./smartcard-mac/build.sh --self-test
   ```
4. ตัวอย่างการร่วมพัฒนาที่เป็นประโยชน์มาก:
   - ทดสอบและเพิ่มรายชื่อเครื่องอ่านบัตรประชาชน USB รุ่นต่างๆ บน macOS / Windows / Linux
   - ปรับปรุงตัวเลือก DOM เมื่อเว็บ Doctor Assist อัปเดตหน้าจอใหม่
   - เพิ่มตัวช่วยสร้างรายงานสรุป Excel แยกตามกลุ่มวัย / รพ.สต.
