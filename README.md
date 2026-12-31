# 🏥 Doctor Assist Thai ID Helper (Open Source)

[![License: MIT](https://img.shields.io/badge/License-MIT-emerald.svg)](LICENSE)
[![Release v1.0.7](https://img.shields.io/badge/Release-v1.0.7-047857.svg)](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/tag/v1.0.7)
[![Manifest V3](https://img.shields.io/badge/Chrome%20%2F%20Edge-Manifest%20V3-blue.svg)](#1-ติดตั้งส่วนขยาย-chrome--edge-3-ขั้นตอน)
[![macOS + Windows Smart Card](https://img.shields.io/badge/Smart%20Card%20Bridge-macOS%20%2B%20Windows-black.svg)](#2-ใช้งานเครื่องอ่านบัตรประชาชน-usb-smart-card-reader)
[![PDPA Safe](https://img.shields.io/badge/PDPA-100%25%20Local%20Processing-green.svg)](SECURITY.md)

ชุดเครื่องมือ **Open Source (MIT)** สำหรับบุคลากรสาธารณสุข โรงพยาบาล และ รพ.สต. ทั่วประเทศ เพื่อช่วยลดภาระการกรอกข้อมูลประชาชนและนัดหมายตรวจสุขภาพบนระบบ **Doctor Assist (`https://doctor-assist.moph.go.th`)**

### ⬇️ ดาวน์โหลดไปใช้งานทันที (`v1.0.7` — Flat Root แตกไฟล์แล้วใช้ได้ทันที ไม่ซ้อนโฟลเดอร์)

| ชุดไฟล์ที่ต้องการ | ดาวน์โหลดตรง (`v1.0.7`) | วิธีใช้งานหลังแตกไฟล์ (Extract All) |
| --- | --- | --- |
| **🧩 ส่วนขยาย Chrome / Edge (หลัก)** | [doctor-assist-thai-id-helper-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/doctor-assist-thai-id-helper-v1.0.7.zip) | แตกไฟล์แล้วกด **Load unpacked** เลือกโฟลเดอร์ที่แตกออกมาได้ทันที (`manifest.json` อยู่ชั้นแรกเลย) |
| **💳 ตัวอ่านบัตรประชาชน (Windows 10/11)** | [smartcard-windows-bridge-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/smartcard-windows-bridge-v1.0.7.zip) | แตกไฟล์แล้วดับเบิลคลิก `start-windows-smartcard.bat` (ไม่ต้องลงโปรแกรมเพิ่ม / ไม่ต้องใช้สิทธิ์ Admin) |
| **💳 ตัวอ่านบัตรประชาชน (macOS)** | [smartcard-mac-bridge-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/smartcard-mac-bridge-v1.0.7.zip) | แตกไฟล์แล้วดับเบิลคลิก `start-mac-smartcard.command` (รองรับ Apple Silicon & Intel) |

- **หน้ารวมเวอร์ชัน (GitHub Releases):** https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/tag/v1.0.7
- **โคลนซอร์สโค้ดสำหรับนักพัฒนา (Git Clone):**
  ```bash
  git clone https://github.com/Phakamas1715/doctor-assist-thai-id-helper.git
  cd doctor-assist-thai-id-helper
  ```

> ริเริ่มพัฒนาเพื่อใช้งานจริงที่โรงพยาบาลน้ำพอง จ.ขอนแก่น และเปิดเผยซอร์สโค้ดเป็นสาธารณประโยชน์ให้ทุกหน่วยบริการนำไปใช้ ปรับแต่ง และต่อยอดได้ฟรี (ไม่ใช่ซอฟต์แวร์ทางการของกระทรวงสาธารณสุข เจ้าหน้าที่ต้องใช้สิทธิ์บัญชีตนเองและตรวจสอบความถูกต้องก่อนบันทึกทุกครั้ง)

---

## ✨ ความสามารถหลัก

### 1. ส่วนขยายเบราว์เซอร์ Chrome / Edge (`extension/`)
- **📋 นำเข้า Excel (`.xlsx`) และ CSV อัตโนมัติ** — รองรับวันเกิดทั้ง พ.ศ., ค.ศ., ชื่อเดือนไทย, เลขไทย และรูปแบบวันที่ของ Excel โดยไม่ใช้ไลบรารีภายนอก (Zero-dependency OOXML Engine)
- **⚡ กรอกฟอร์ม Doctor Assist ทีละขั้นตอน** — ช่วยกรอกเลขบัตร 13 หลัก, คำนำหน้า, ชื่อ–นามสกุล, วัน/เดือน/ปี พ.ศ. เกิด, เบอร์โทร, เลือกประเภทสถานพยาบาล (`โรงพยาบาล` / `รพ.สต.`), จังหวัด, อำเภอ, สถานพยาบาล และวันนัดหมาย จากนั้น **หยุดรอเจ้าหน้าที่ตรวจสอบก่อนกดยืนยันบันทึกทุกครั้ง** และเลื่อนคิวถัดไปอัตโนมัติเมื่อบันทึกสำเร็จ
- **💳 อ่านบัตรประชาชน 2 วิธีในปุ่มเดียว:**
  1. **เสียบบัตรผ่านเครื่องอ่าน USB (พอร์ต `8189`)** — รองรับทั้ง **Windows (NHSO Smart Card Agent)** และ **macOS (Thai ID Smart Card Bridge ในโปรเจกต์นี้)**
  2. **วางข้อความจากรูปบัตร / OCR / Gemini / LINE** — กรณีไม่มีเครื่องอ่านบัตร สามารถวางข้อความแล้วแยกเลขบัตร ชื่อ–นามสกุล วันเกิด เบอร์โทร กรอกลงฟอร์มทันที
- **📊 ดึงรายชื่อผู้ลงทะเบียน & ส่งออก Excel (`.xlsx` / `.csv`)** — ใช้เซสชันล็อกอิน Provider ID ของเจ้าหน้าที่บนแท็บเดียวกัน ดึงรายชื่อทั้งหมด แยกชีตสรุปโควต้ารายวัน และเทียบตัดรายชื่อซ้ำกับคิว Excel ได้ทันที โดยคงเลขบัตรประชาชน 13 หลักไม่ให้เพี้ยนเป็น `1.4E+12`
- **🧭 แผงไม่บังหน้าเว็บ** — เมื่อเปิดแผงจะดันหน้าเว็บหลบอัตโนมัติ สลับซ้าย/ขวาได้ (`⇄`) และพับเก็บที่มุมขวาล่างได้ในคลิกเดียว

### 2. โปรแกรมเชื่อมเครื่องอ่านบัตรประชาชน (รองรับทั้ง Windows และ macOS)
- **Windows (`smartcard-windows/`):** เขียนด้วย **C# + `winscard.dll` เนทีฟของ Windows** — **ไม่ต้องติดตั้งโปรแกรมเสริม, ไม่ต้องลง Java/Python/Node และไม่ต้องใช้สิทธิ์ Admin (UAC)** ใช้ `.NET Framework 4.x` ที่มีมากับ Windows 10/11 ทุกเครื่อง ดับเบิลคลิก `start-windows-smartcard.bat` ครั้งเดียวพร้อมอ่านบัตรทันที (หรือใช้ร่วมกับ NHSO Smart Card Agent ที่มีอยู่เดิมได้เช่นกัน)
- **macOS (`smartcard-mac/`):** เขียนด้วย **Swift + Apple `PCSC.framework` / `CryptoTokenKit`** แบบเนทีฟ ไม่ต้องติดตั้งไดรเวอร์เสริมและไม่ต้องรัน `sudo`
- **แก้ปัญหาชิปยอดนิยม `Alcor Micro AU9540` (`0x058f:0x9540` / `Generic EMV Smartcard Reader`)** ที่มักติด `0x80100066 (SCARD_W_UNRESPONSIVE_CARD)` ด้วยการเชื่อมต่อโปรโตคอล **`T=0` (`SCARD_PROTOCOL_T0`)** ก่อนตามมาตรฐานบัตรประชาชนไทย (`TH NID 18`) ทั้งบน Windows และ macOS
- เปิด API มาตรฐานเดียวกับ **NHSO Smart Card Agent** บนพอร์ต `8189` (`127.0.0.1:8189` และ `localhost:8189` เฉพาะภายในเครื่องเท่านั้น):
  - `GET /api/health` — ตรวจสถานะเครื่องอ่านและการเสียบบัตร (ไม่คืนข้อมูลส่วนบุคคล)
  - `GET /api/smartcard/read?readImageFlag=false` — อ่านข้อมูลหน้าบัตรประชาชน (เลขบัตร, คำนำหน้า, ชื่อ, นามสกุล, วันเกิด พ.ศ., เพศ) เป็น JSON UTF-8

---

## 🚀 วิธีติดตั้งและใช้งาน

### 1. ติดตั้งส่วนขยาย Chrome / Edge (3 ขั้นตอน)
1. ดาวน์โหลดไฟล์พร้อมติดตั้ง **[doctor-assist-thai-id-helper-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/doctor-assist-thai-id-helper-v1.0.7.zip)** แล้วแตกไฟล์ (Windows: คลิกขวา → **Extract All...** / macOS: ดับเบิลคลิก)
2. เปิดหน้า `chrome://extensions` (หรือ `edge://extensions`) แล้วเปิดสวิตช์ **โหมดนักพัฒนาซอฟต์แวร์ (Developer mode)** มุมขวาบน
3. กด **โหลดส่วนขยายที่ไม่ได้แพ็กเกจ (Load unpacked)** แล้วเลือกโฟลเดอร์ `doctor-assist-thai-id-helper-v1.0.7` ที่แตกออกมาได้เลยทันที
4. เปิดเว็บ https://doctor-assist.moph.go.th/patient-registration แผงผู้ช่วยจะแสดงขึ้นอัตโนมัติ (ตั้งค่าจังหวัด/อำเภอ/ชื่อสถานพยาบาลเริ่มต้นของหน่วยงานท่านได้ในแท็บ **⚙️ ตั้งค่า**)

> [!IMPORTANT]
> **วิธีป้องกันข้อความ `ไฟล์ Manifest หายไปหรืออ่านไม่ได้` (Manifest file is missing or unreadable)**
> - **กรณีดาวน์โหลดจาก Release (`doctor-assist-thai-id-helper-v1.0.7.zip`) — แนะนำ:** ไฟล์ถูกจัดโครงสร้างแบบ **Flat Root** (`manifest.json` อยู่ชั้นนอกสุด) หลังแตกไฟล์แล้วเลือกโฟลเดอร์นั้นใน Chrome/Edge ได้ทันที ไม่เกิดโฟลเดอร์ซ้อน 2 ชั้น
> - **กรณีดาวน์โหลดจากปุ่มสีเขียว `Code → Download ZIP` หรือ `git clone`:** ห้ามเลือกโฟลเดอร์นอกสุด (`doctor-assist-thai-id-helper-main/`) — ให้กดเข้าไปเลือกโฟลเดอร์ย่อย **`extension/`** ที่มีไฟล์ `manifest.json` อยู่ข้างใน
>
> ```text
> 📦 1) แตกไฟล์จาก Release: doctor-assist-thai-id-helper-v1.0.7.zip (แนะนำ)
> └── doctor-assist-thai-id-helper-v1.0.7/   ✅ เลือกโฟลเดอร์นี้ใน Load unpacked
>     ├── manifest.json                      (อยู่ชั้นแรกทันที)
>     ├── background.js / content.js / popup.html
>     └── icons/ / lib/ / templates/
>
> 📦 2) แตกไฟล์จากปุ่ม Code → Download ZIP หรือ git clone
> └── doctor-assist-thai-id-helper-main/     ❌ อย่าเลือกโฟลเดอร์นี้ (ไม่มี manifest.json)
>     ├── extension/                         ✅ ต้องกดเข้ามาเลือกโฟลเดอร์ extension/ นี้
>     │   └── manifest.json
>     ├── smartcard-windows/                 (ตัวอ่านบัตรสำหรับ Windows)
>     └── smartcard-mac/                     (ตัวอ่านบัตรสำหรับ macOS)
> ```

### 2. ใช้งานเครื่องอ่านบัตรประชาชน USB (Smart Card Reader)

#### สำหรับ macOS (Apple Silicon / Intel)
1. ดาวน์โหลดชุดตัวอ่านบัตรพร้อมรัน **[smartcard-mac-bridge-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/smartcard-mac-bridge-v1.0.7.zip)** แล้วแตกไฟล์ (หรือใช้โฟลเดอร์ `smartcard-mac/` จาก `git clone`)
2. เสียบเครื่องอ่านบัตรประชาชน USB (ทดสอบจริงแล้วกับ **Alcor Micro AU9540** `0x058f:0x9540` / `Generic EMV Smartcard Reader` และรองรับเครื่องอ่านมาตรฐาน CCID / ACS ฯลฯ)
3. ดับเบิลคลิกไฟล์ **`start-mac-smartcard.command`** (หรือรันใน Terminal):
   ```bash
   ./build.sh --self-test
   ./thai-id-smartcard-bridge
   ```
4. ตรวจสอบสถานะเครื่องอ่านและชิปบัตร (ไม่คืนข้อมูลส่วนบุคคล):
   ```bash
   curl http://127.0.0.1:8189/api/health
   ```
   เมื่อขึ้น `"cardConnected": true, "protocol": "T0"` ให้กลับไปกดปุ่ม **💳 อ่านบัตรประชาชน** ใน Chrome/Edge ได้ทันที (หากขึ้น `0x80100066` ให้ลองพลิกด้านชิปทองของบัตรประชาชนแล้วเสียบใหม่)

#### สำหรับ Windows (Windows 10 / 11 — เลือกได้ 2 วิธี)
- **วิธีที่ 1 (แนะนำ — Open Source Bridge ไม่ต้องลงโปรแกรมเพิ่ม/ไม่ต้องใช้สิทธิ์ Admin):**
  1. ดาวน์โหลดชุดตัวอ่านบัตรพร้อมรัน **[smartcard-windows-bridge-v1.0.7.zip](https://github.com/Phakamas1715/doctor-assist-thai-id-helper/releases/download/v1.0.7/smartcard-windows-bridge-v1.0.7.zip)** แล้วแตกไฟล์ (หรือใช้โฟลเดอร์ `smartcard-windows/` จาก `git clone`)
  2. เสียบเครื่องอ่านบัตรประชาชน USB (รองรับ Alcor AU9540, Generic EMV, ACS ACR38/ACR39, Identiv ฯลฯ)
  3. ดับเบิลคลิกไฟล์ **`start-windows-smartcard.bat`** (โปรแกรมจะคอมไพล์ตัวเองใน 1 วินาทีด้วย `.NET` ที่มีอยู่ใน Windows แล้วเปิดพอร์ต `127.0.0.1:8189` ทันที)
  4. ตรวจสถานะที่ `http://127.0.0.1:8189/api/health` แล้วกดปุ่ม **💳 อ่านบัตรประชาชน** ใน Chrome/Edge ได้เลย
- **วิธีที่ 2 (ใช้ NHSO Smart Card Agent เดิม):**
  - หากเครื่องโรงพยาบาลมีโปรแกรม **NHSO Smart Card Agent** (พอร์ต `8189`) เปิดใช้งานอยู่แล้ว สามารถกดปุ่ม **💳 อ่านบัตรประชาชน** ในส่วนขยายได้ทันทีโดยไม่ต้องรันตัวอื่นซ้ำครับ

#### กรณีไม่มีเครื่องอ่านบัตร USB
- กดปุ่ม **💳 อ่านบัตรประชาชน** ในส่วนขยาย แล้ววางข้อความที่คัดลอกจากรูปบัตรประชาชน / OCR / LINE ในช่องด้านล่าง จากนั้นกด **✨ แยกข้อมูล & กรอกทันที** ได้เลยครับ

---

## 🗂️ โครงสร้างโปรเจกต์ (Repository Structure)

```text
doctor-assist-thai-id-helper/
├── extension/                     # ซอร์สโค้ดส่วนขยาย Chrome / Edge (Manifest V3 — มี manifest.json อยู่ข้างใน)
│   ├── manifest.json
│   ├── background.js / content.js / content.css / popup.html / popup.js
│   ├── icons/                     # ไอคอนส่วนขยาย PNG 16/48/128
│   ├── lib/                       # xlsx-engine.js (Zero-dependency OOXML) + parsers.js
│   └── templates/                 # แม่แบบ Excel ตัวอย่าง (ข้อมูลสมมติ 100%)
├── smartcard-windows/             # โปรแกรมเชื่อมเครื่องอ่านบัตรสำหรับ Windows (C# + winscard.dll, T=0)
├── smartcard-mac/                 # โปรแกรมเชื่อมเครื่องอ่านบัตรสำหรับ macOS (Swift + PCSC, T=0)
├── scripts/test_and_package.py    # ชุดทดสอบอัตโนมัติ + สแกน PDPA/ความลับ + สร้างไฟล์ Release ZIP แบบ Flat Root
└── .github/workflows/ci.yml       # GitHub Actions CI ทดสอบอัตโนมัติทั้ง macOS และ Windows
```

---

## 📄 โครงสร้างไฟล์แม่แบบ Excel (`.xlsx` / `.csv`)

ดูตัวอย่างได้ที่ `extension/templates/template_doctor_assist.xlsx` (ข้อมูลสมมติทั้งหมด) หรือกดปุ่ม **📥 โหลดแม่แบบ Excel** ในส่วนขยาย

| คอลัมน์ | ตัวอย่าง | หมายเหตุ |
| --- | --- | --- |
| `เลขบัตรประชาชน` | `1100700000001` | 13 หลัก (มีหรือไม่มีขีดก็ได้ ตรวจ Checksum อัตโนมัติ) |
| `คำนำหน้า` | `นาย`, `นาง`, `นางสาว` | หรือรวมไว้ในคอลัมน์ `ชื่อ-นามสกุล` ได้ |
| `ชื่อ` / `นามสกุล` | `ตัวอย่าง` / `ใจดี` | แยกคอลัมน์หรือรวมใน `ชื่อ-นามสกุล` ก็ได้ |
| `วันเดือนปีเกิด` | `15/05/2525` หรือ `1982-05-15` | รองรับทั้ง พ.ศ., ค.ศ., ชื่อเดือนไทย และ Excel Date |
| `เบอร์โทรศัพท์` | `0812345678` | 10 หลัก (หากว่างจะใช้เบอร์สำรองในหน้าตั้งค่า) |
| `ประเภทสถานพยาบาล` | `โรงพยาบาล` หรือ `รพ.สต.` | เว้นว่างได้ (ใช้ค่าเริ่มต้นในหน้าตั้งค่า) |
| `จังหวัด` / `อำเภอ` / `สถานพยาบาล` | `ขอนแก่น` / `น้ำพอง` / `โรงพยาบาลน้ำพอง` | เว้นว่างได้ (ใช้ค่าเริ่มต้นของหน่วยงานท่าน) |
| `วันนัดหมาย` | `04/01/2570` หรือ `2027-01-04` | เว้นว่างได้ |

---

## 🔒 ความปลอดภัยและ PDPA

- **ประมวลผลภายในเครื่อง 100%:** ไม่มีการส่งเลขบัตรประชาชน ชื่อ เบอร์โทร หรือโทเค็นใดๆ ออกไปยังเซิร์ฟเวอร์ภายนอก
- **Smart Card Bridge ฟังเฉพาะ Loopback (`127.0.0.1` / `[::1]`):** ไม่เปิดพอร์ตออกเครือข่าย LAN และไม่พิมพ์ข้อมูลประชาชนลง log
- **ไม่ข้ามการตรวจสิทธิ์:** ใช้เฉพาะเซสชันของเจ้าหน้าที่ที่ล็อกอินบน `doctor-assist.moph.go.th` และหยุดให้เจ้าหน้าที่ตรวจสอบหน้ายืนยันสุดท้ายทุกครั้ง

---

## 🧪 การทดสอบ แพ็กไฟล์ และการนำไปปรับใช้ต่อ (Fork & Customize)

```bash
# รันชุดทดสอบส่วนขยาย + สแกนตรวจ PDPA/ความลับ + แพ็กไฟล์ .zip
python3 scripts/test_and_package.py

# คอมไพล์และทดสอบโปรแกรมเครื่องอ่านบัตร macOS
./smartcard-mac/build.sh --self-test

# คอมไพล์และทดสอบโปรแกรมเครื่องอ่านบัตร Windows (บน Windows Command Prompt)
smartcard-windows\build.bat --self-test
```

### ข้อควรระวังสำหรับผู้ที่ Fork ไปใช้ในโรงพยาบาลของตนเอง
- **ห้าม** commit ไฟล์ Excel รายชื่อประชาชน/เจ้าหน้าที่จริง (`.xlsx`/`.csv`) หรือไฟล์ความลับ/Token (`.env`, GitHub PAT, API Key) ขึ้น GitHub สาธารณะ (ไฟล์ `.gitignore` และ `scripts/test_and_package.py` มีตัวป้องกันให้ในระดับหนึ่ง)
- เปลี่ยนค่าเริ่มต้นของจังหวัด/อำเภอ/ชื่อโรงพยาบาลได้ในแท็บ **⚙️ ตั้งค่า** ของส่วนขยาย หรือปรับค่า `DEFAULT_SETTINGS` ใน `extension/content.js`

## 📜 สัญญาอนุญาต (License)
เผยแพร่ภายใต้สัญญาอนุญาต [MIT License](LICENSE) — สามารถนำไปใช้ แจกจ่าย ปรับแต่ง และต่อยอดเพื่อประโยชน์ของงานสาธารณสุขได้ฟรี ดูแนวทางร่วมพัฒนาได้ที่ [CONTRIBUTING.md](CONTRIBUTING.md) และนโยบายความปลอดภัยที่ [SECURITY.md](SECURITY.md)
