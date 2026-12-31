#!/usr/bin/env python3
"""
Automated test suite, PDPA/secret scanner, and clean ZIP release packager
for Doctor Assist Thai ID Helper (Open Source).
Uses 100% synthetic dummy test data — ZERO real citizen/staff PII.
"""
import base64
import json
import re
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EXT = ROOT / "extension"
DIST = ROOT / "dist"
DIST.mkdir(parents=True, exist_ok=True)
JSC = "/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc"


def make_valid_synthetic_cid(first12: str) -> str:
    assert len(first12) == 12 and first12.isdigit()
    total = sum(int(first12[i]) * (13 - i) for i in range(12))
    check = (11 - (total % 11)) % 10
    return first12 + str(check)


SYNTHETIC_CID_1 = make_valid_synthetic_cid("110070000001")  # synthetic test CID
SYNTHETIC_CID_2 = make_valid_synthetic_cid("110070000002")  # synthetic test CID

# 1. Validate manifest.json and referenced assets
manifest = json.loads((EXT / "manifest.json").read_text(encoding="utf-8"))
assert manifest["manifest_version"] == 3, "Must be Manifest V3"
assert manifest["background"]["service_worker"] == "background.js"
for _sz, rel in manifest["icons"].items():
    p = EXT / rel
    assert p.exists() and p.read_bytes().startswith(b"\x89PNG\r\n\x1a\n"), f"Invalid PNG icon: {rel}"
for cs in manifest["content_scripts"]:
    for rel in cs.get("js", []) + cs.get("css", []):
        assert (EXT / rel).exists(), f"Missing content script asset: {rel}"
assert (EXT / manifest["action"]["default_popup"]).exists(), "Missing popup.html"
print(f"MANIFEST & ASSETS CHECK OK (v{manifest['version']})")

# 2. Verify popup.html IDs vs popup.js & content.js self-IDs
popup_html = (EXT / "popup.html").read_text(encoding="utf-8")
popup_js = (EXT / "popup.js").read_text(encoding="utf-8")
popup_html_ids = set(re.findall(r'id=["\']([^"\']+)["\']', popup_html))
popup_js_ids = set(re.findall(r'getElementById\(["\']([^"\']+)["\']\)', popup_js))
assert not (popup_js_ids - popup_html_ids), f"Missing popup IDs: {popup_js_ids - popup_html_ids}"

content_js = (EXT / "content.js").read_text(encoding="utf-8")
content_html_ids = set(re.findall(r'id=["\'](nph-[^"\']+)["\']', content_js))
content_sel_ids = set(re.findall(r'querySelector\(["\']#(nph-[^"\']+)["\']\)', content_js))
assert not (content_sel_ids - content_html_ids), f"Missing content.js IDs: {content_sel_ids - content_html_ids}"
print(f"UI ID INTEGRITY OK (popup={len(popup_js_ids)}, content={len(content_sel_ids)})")

# 3. Strict Open-Source PDPA & Secret Scanner across the entire repository
SECRET_PATTERNS = [
    ("GitHub PAT", re.compile(r"github" + r"_pat_[A-Za-z0-9_]+|gh" + r"p_[A-Za-z0-9]{20,}")),
    ("Meta Token", re.compile(r"\bEA" + r"A[A-Za-z0-9]{30,}\b")),
    ("Private Key", re.compile(r"BEGIN [A-Z ]*PRIVATE KEY")),
    ("Generic API Key", re.compile(r"\bAI" + r"za[A-Za-z0-9_-]{30,}\b")),
]
ALLOWED_DUMMY_CIDS = {"1100700000001", "1100700000002", SYNTHETIC_CID_1, SYNTHETIC_CID_2}
TEXT_EXTS = {".js", ".css", ".html", ".json", ".md", ".swift", ".sh", ".command", ".py", ".txt", ".cs", ".bat", ".yml", ".yaml"}

for req_bridge in [
    "smartcard-mac/ThaiIdSmartCardBridge.swift",
    "smartcard-mac/build.sh",
    "smartcard-mac/start-mac-smartcard.command",
    "smartcard-windows/ThaiIdSmartCardBridge.cs",
    "smartcard-windows/build.bat",
    "smartcard-windows/start-windows-smartcard.bat",
]:
    assert (ROOT / req_bridge).exists(), f"Missing bridge file: {req_bridge}"

for path in sorted(ROOT.rglob("*")):
    if not path.is_file():
        continue
    if ".git" in path.parts or "dist" in path.parts:
        continue
    assert "staff" not in path.name.lower() and "roster" not in path.name.lower(), f"Forbidden staff file: {path}"
    if path.suffix.lower() in TEXT_EXTS:
        txt = path.read_text(encoding="utf-8", errors="ignore")
        for label, pat in SECRET_PATTERNS:
            assert not pat.search(txt), f"PDPA/Secret leak ({label}) found in {path.relative_to(ROOT)}"
        for m in re.finditer(r"(?<!\d)(\d{13})(?!\d)", txt):
            val = m.group(1)
            if val in ALLOWED_DUMMY_CIDS or val.startswith("17") or val.startswith("18") or val.startswith("19"):
                continue
            raise AssertionError(f"Unexpected 13-digit number ({val}) in {path.relative_to(ROOT)}")
print("PDPA & SECRET AUDIT PASSED (0 leaks)")

# 4. Syntax check & unit tests in macOS JSC (if available)
if Path(JSC).exists():
    with tempfile.TemporaryDirectory() as td:
        td_path = Path(td)
        for rel in ["lib/xlsx-engine.js", "lib/parsers.js", "background.js", "content.js", "popup.js"]:
            code = (EXT / rel).read_text(encoding="utf-8")
            check_file = td_path / f"syntax_{Path(rel).name}"
            check_file.write_text(f"new Function({json.dumps(code)}); print('SYNTAX OK: {rel}');", encoding="utf-8")
            subprocess.run([JSC, str(check_file)], check=True)

        xlsx_js = (EXT / "lib" / "xlsx-engine.js").read_text(encoding="utf-8")
        parsers_js = (EXT / "lib" / "parsers.js").read_text(encoding="utf-8")

        def rezip_store(src_xlsx: Path) -> str:
            out_path = td_path / ("store_" + src_xlsx.name)
            with zipfile.ZipFile(src_xlsx, "r") as zin, zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_STORED) as zout:
                for item in zin.infolist():
                    zout.writestr(item.filename, zin.read(item.filename))
            return base64.b64encode(out_path.read_bytes()).decode("ascii")

        tpl_b64 = rezip_store(EXT / "templates" / "template_doctor_assist.xlsx")
        cid1_bad = SYNTHETIC_CID_1[:-1] + str((int(SYNTHETIC_CID_1[-1]) + 1) % 10)
        cid1_fmt = f"{SYNTHETIC_CID_1[0]} {SYNTHETIC_CID_1[1:5]} {SYNTHETIC_CID_1[5:10]} {SYNTHETIC_CID_1[10:12]} {SYNTHETIC_CID_1[12]}"

        unit_test_js = f"""
if (typeof TextEncoder === "undefined") {{
  globalThis.TextEncoder = class {{
    encode(str) {{
      const utf8 = unescape(encodeURIComponent(String(str)));
      const out = new Uint8Array(utf8.length);
      for (let i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
      return out;
    }}
  }};
}}
if (typeof TextDecoder === "undefined") {{
  globalThis.TextDecoder = class {{
    decode(bytes) {{
      const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      let s = "";
      for (let i = 0; i < arr.length; i++) s += String.fromCharCode(arr[i]);
      return decodeURIComponent(escape(s));
    }}
  }};
}}
function b64ToBytes(b64) {{
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const str = b64.replace(/=+$/, "");
  const out = [];
  let bc = 0, bs = 0;
  for (let i = 0; i < str.length; i++) {{
    const idx = chars.indexOf(str[i]);
    if (idx < 0) continue;
    bs = bc % 4 ? bs * 64 + idx : idx;
    if (bc++ % 4) out.push(255 & (bs >> ((-2 * bc) & 6)));
  }}
  return new Uint8Array(out);
}}
function assertEq(a, b, msg) {{
  if (a !== b) throw new Error(msg + ": got [" + a + "] expected [" + b + "]");
}}

{xlsx_js}
{parsers_js}

(async () => {{
  const X = globalThis.NphXlsxEngine;
  const P = globalThis.NphParsers;
  const CID1 = {json.dumps(SYNTHETIC_CID_1)};
  const CID1_BAD = {json.dumps(cid1_bad)};
  const CID1_FMT = {json.dumps(cid1_fmt)};
  const CID2 = {json.dumps(SYNTHETIC_CID_2)};

  // A. XLSX round-trip
  const bytes = X.buildXlsxBytes([
    {{
      name: "รายชื่อผู้ลงทะเบียน",
      rows: [
        ["เลขบัตรประชาชน", "คำนำหน้า", "ชื่อ", "นามสกุล", "วันเดือนปีเกิด", "เบอร์โทรศัพท์"],
        [CID1, "นางสาว", "สมหญิง", "ตัวอย่าง", "15/05/2525", "0812345678"],
        [CID2, "นาย", "สมชาย", "ทดสอบ", "1988-09-20", "0898765432"],
      ],
    }},
  ]);
  const parsedRows = await X.parseXlsxBytes(bytes);
  assertEq(parsedRows.length, 3, "XLSX round-trip row count");
  assertEq(parsedRows[1][0], CID1, "XLSX preserves 13-digit CID");
  assertEq(parsedRows[1][5], "0812345678", "XLSX preserves leading-zero phone");

  // B. Sample template check
  const tplRows = await X.parseXlsxBytes(b64ToBytes({json.dumps(tpl_b64)}));
  assertEq(tplRows.length, 3, "Sample template has header + 2 dummy rows");

  // C. Parsers & Thai ID free-text OCR
  assertEq(P.isValidThaiCid(CID1), true, "Valid synthetic CID");
  assertEq(P.isValidThaiCid(CID1_BAD), false, "Invalid checksum CID");
  assertEq(P.formatCid(CID1), CID1_FMT, "Formatted CID");

  const ft = P.parseThaiIdCardFreeText(
    "เลขประจำตัวประชาชน " + CID1_FMT + "\\nชื่อตัวและชื่อสกุล นางสาว สมหญิง ตัวอย่าง\\nเกิดวันที่ 15 พ.ค. 2525\\nโทร 081-234-5678",
    {{}}
  );
  assertEq(ft.ok && ft.cid === CID1 && ft.prefix === "นางสาว" && ft.firstName === "สมหญิง" && ft.birthYearBE === "2525", true, "Free-text Thai ID parser");

  // D. Auth & redaction helpers
  const csrf = P.extractCsrfToken("XSRF-TOKEN=demo%2Btoken12345", "");
  assertEq(csrf, "demo+token12345", "CSRF cookie extraction");
  const req = P.buildSameOriginFetchInit("/doctor_assist_api/v1/doctor/checkup-calendar", {{ method: "GET" }}, {{ csrfToken: csrf }}, "https://doctor-assist.moph.go.th");
  assertEq(req.init.headers["Content-Type"], undefined, "GET omits Content-Type");
  const red = P.sanitizeApiErrorText(JSON.stringify({{ message: "Error for " + CID1 + " tel 0812345678" }}));
  assertEq(red.includes(CID1) || red.includes("0812345678"), false, "Redacts CID and phone from error messages");

  const mGroups = P.groupActiveDatesByMonth([
    {{ date: "2027-02-03", count: 5 }},
    {{ date: "2027-01-04", count: 10 }},
    {{ date: "2027-01-31", count: 12 }},
  ]);
  assertEq(mGroups.length === 2 && mGroups[0].ym === "2027-01" && mGroups[0].expectedCount === 22, true, "Groups active calendar dates by month");
  assertEq(P.parseRetryAfterSeconds("20", 15), 20, "Parses Retry-After header");
  assertEq(P.formatApiAuthError(403, "/doctor_assist_api/v1/doctor/checkup-calendar", "Account Blocked").includes("ระงับการเข้าถึงชั่วคราว"), true, "Flags Account Blocked 403");

  print("ALL OPEN-SOURCE UNIT TESTS PASSED!");
}})().catch((err) => {{
  print("TEST FAILED:", err && err.message ? err.message : err);
  quit(1);
}});
"""
        test_file = td_path / "run_tests.js"
        test_file.write_text(unit_test_js, encoding="utf-8")
        proc = subprocess.run([JSC, str(test_file)], check=True, capture_output=True, text=True)
        print(proc.stdout, end="")
        assert "ALL OPEN-SOURCE UNIT TESTS PASSED!" in proc.stdout

# 5. Package FLAT-ROOT release ZIPs so Extract All on Windows & macOS never creates double-nested folders!
ver = manifest["version"]
zip_out = DIST / f"doctor-assist-thai-id-helper-v{ver}.zip"
with zipfile.ZipFile(zip_out, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for p in sorted(EXT.rglob("*")):
        if p.is_file() and not p.name.startswith("."):
            # Flat root: manifest.json sits directly at top level of ZIP
            arcname = p.relative_to(EXT).as_posix()
            zf.write(p, arcname)

with zipfile.ZipFile(zip_out, "r") as zf:
    names = zf.namelist()
    assert "manifest.json" in names, f"Release ZIP must have flat-root manifest.json, got: {names[:5]}"
    assert not any(n.startswith("doctor-assist-thai-id-helper/") for n in names), "Release ZIP must not wrap in extra folder"
print(f"PACKAGED FLAT-ROOT EXTENSION ZIP: {zip_out} ({zip_out.stat().st_size:,} bytes)")

win_zip = DIST / f"smartcard-windows-bridge-v{ver}.zip"
with zipfile.ZipFile(win_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for fname in ["ThaiIdSmartCardBridge.cs", "build.bat", "start-windows-smartcard.bat"]:
        zf.write(ROOT / "smartcard-windows" / fname, fname)
print(f"PACKAGED WINDOWS BRIDGE ZIP: {win_zip} ({win_zip.stat().st_size:,} bytes)")

mac_zip = DIST / f"smartcard-mac-bridge-v{ver}.zip"
with zipfile.ZipFile(mac_zip, "w", compression=zipfile.ZIP_DEFLATED) as zf:
    for fname in ["ThaiIdSmartCardBridge.swift", "build.sh", "start-mac-smartcard.command"]:
        zf.write(ROOT / "smartcard-mac" / fname, fname)
print(f"PACKAGED MACOS BRIDGE ZIP: {mac_zip} ({mac_zip.stat().st_size:,} bytes)")
