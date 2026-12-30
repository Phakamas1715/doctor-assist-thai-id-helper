/**
 * Thai citizen & Doctor Assist data parsers, validators, and queue mapper.
 * Designed specifically for https://doctor-assist.moph.go.th/patient-registration
 * and Namphong Hospital (โรงพยาบาลน้ำพอง อ.น้ำพอง จ.ขอนแก่น).
 */
(function (root) {
  "use strict";

  const ALLOWED_PREFIXES = ["นาย", "นาง", "นางสาว", "เด็กชาย", "เด็กหญิง"];

  const THAI_MONTHS_FULL = [
    "มกราคม",
    "กุมภาพันธ์",
    "มีนาคม",
    "เมษายน",
    "พฤษภาคม",
    "มิถุนายน",
    "กรกฎาคม",
    "สิงหาคม",
    "กันยายน",
    "ตุลาคม",
    "พฤศจิกายน",
    "ธันวาคม",
  ];

  const THAI_MONTH_MAP = {
    "ม.ค.": 1, "มค": 1, "มกราคม": 1, "jan": 1, "january": 1,
    "ก.พ.": 2, "กพ": 2, "กุมภาพันธ์": 2, "feb": 2, "february": 2,
    "มี.ค.": 3, "มีค": 3, "มีนาคม": 3, "mar": 3, "march": 3,
    "เม.ย.": 4, "เมย": 4, "เมษายน": 4, "apr": 4, "april": 4,
    "พ.ค.": 5, "พค": 5, "พฤษภาคม": 5, "may": 5,
    "มิ.ย.": 6, "มิย": 6, "มิถุนายน": 6, "jun": 6, "june": 6,
    "ก.ค.": 7, "กค": 7, "กรกฎาคม": 7, "jul": 7, "july": 7,
    "ส.ค.": 8, "สค": 8, "สิงหาคม": 8, "aug": 8, "august": 8,
    "ก.ย.": 9, "กย": 9, "กันยายน": 9, "sep": 9, "sept": 9, "september": 9,
    "ต.ค.": 10, "ตค": 10, "ตุลาคม": 10, "oct": 10, "october": 10,
    "พ.ย.": 11, "พย": 11, "พฤศจิกายน": 11, "nov": 11, "november": 11,
    "ธ.ค.": 12, "ธค": 12, "ธันวาคม": 12, "dec": 12, "december": 12,
  };

  function normalizeDigits(str) {
    const thaiMap = { "๐": "0", "๑": "1", "๒": "2", "๓": "3", "๔": "4", "๕": "5", "๖": "6", "๗": "7", "๘": "8", "๙": "9" };
    return String(str == null ? "" : str).replace(/[๐-๙]/g, (ch) => thaiMap[ch] || ch);
  }

  function cleanCid(raw) {
    return normalizeDigits(raw).replace(/\D/g, "");
  }

  function isValidThaiCid(raw) {
    const cid = cleanCid(raw);
    if (!/^\d{13}$/.test(cid)) return false;
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      sum += Number(cid[i]) * (13 - i);
    }
    const check = (11 - (sum % 11)) % 10;
    return check === Number(cid[12]);
  }

  function formatCid(raw) {
    const d = cleanCid(raw).slice(0, 13);
    if (d.length !== 13) return d;
    return `${d.slice(0, 1)} ${d.slice(1, 5)} ${d.slice(5, 10)} ${d.slice(10, 12)} ${d.slice(12)}`;
  }

  function normalizePrefix(raw) {
    const s = String(raw || "").trim().replace(/\s+/g, " ");
    if (!s) return { prefix: "", guessed: false };
    if (ALLOWED_PREFIXES.includes(s)) return { prefix: s, guessed: false };
    const compact = s.replace(/\s+/g, "").toLowerCase();
    if (/^(น\.?ส\.?|นางสาว|miss|ms\.?)$/.test(compact)) return { prefix: "นางสาว", guessed: false };
    if (/^(ด\.?ช\.?|เด็กชาย|master)$/.test(compact)) return { prefix: "เด็กชาย", guessed: false };
    if (/^(ด\.?ญ\.?|เด็กหญิง)$/.test(compact)) return { prefix: "เด็กหญิง", guessed: false };
    if (/^(นาย|mr\.?)$/.test(compact)) return { prefix: "นาย", guessed: false };
    if (/^(นาง|mrs\.?)$/.test(compact)) return { prefix: "นาง", guessed: false };
    // Professional/military titles -> map to closest Doctor Assist gender prefix & mark guessed=true
    if (/^(พญ\.?|ทพญ\.?|ภญ\.?|สพ\.?ญ\.?|นางสาว)/.test(compact)) return { prefix: "นางสาว", guessed: true };
    if (/^(นพ\.?|ทพ\.?|ภก\.?|สพ\.?ช\.?|ว่าที่ร\.?ต\.?|ร\.?ต\.?|จ\.?ส\.?อ\.?|พ\.?ต\.?)/.test(compact)) {
      return { prefix: "นาย", guessed: true };
    }
    return { prefix: "", guessed: false };
  }

  function splitThaiFullName(fullName) {
    let clean = String(fullName || "").trim().replace(/\s+/g, " ");
    if (!clean) return { prefix: "", firstName: "", lastName: "", prefixGuessed: false };

    let prefix = "";
    let prefixGuessed = false;
    const prefixPatterns = [
      { re: /^(นางสาว)\s*/i, val: "นางสาว", guessed: false },
      { re: /^(น\.?\s*ส\.?)\s*/i, val: "นางสาว", guessed: false },
      { re: /^(เด็กชาย)\s*/i, val: "เด็กชาย", guessed: false },
      { re: /^(ด\.?\s*ช\.?)\s*/i, val: "เด็กชาย", guessed: false },
      { re: /^(เด็กหญิง)\s*/i, val: "เด็กหญิง", guessed: false },
      { re: /^(ด\.?\s*ญ\.?)\s*/i, val: "เด็กหญิง", guessed: false },
      { re: /^(นาง)\s*/i, val: "นาง", guessed: false },
      { re: /^(นาย)\s*/i, val: "นาย", guessed: false },
      { re: /^(ว่าที่\s*ร\.?\s*ต\.?\s*หญิง|พญ\.?|ทพญ\.?|ภญ\.?)\s*/i, val: "นางสาว", guessed: true },
      { re: /^(ว่าที่\s*ร\.?\s*ต\.?|นพ\.?|ทพ\.?|ภก\.?)\s*/i, val: "นาย", guessed: true },
    ];

    for (const p of prefixPatterns) {
      const m = clean.match(p.re);
      if (m) {
        prefix = p.val;
        prefixGuessed = p.guessed;
        clean = clean.slice(m[0].length).trim();
        break;
      }
    }

    const parts = clean.split(" ").filter(Boolean);
    const firstName = (parts[0] || "").replace(/[^\u0E00-\u0E7FA-Za-z]/g, "");
    const lastName = parts.slice(1).join(" ").replace(/[^\u0E00-\u0E7F A-Za-z]/g, "").trim();
    return { prefix, firstName, lastName, prefixGuessed };
  }

  function normalizeYearBE(yearNum) {
    let y = Number(yearNum);
    if (!Number.isFinite(y) || y <= 0) return 0;
    if (y < 100) {
      // 2-digit Thai BE year like 25 -> 2525, 65 -> 2565, 95 -> 2495
      y = y >= 80 ? 2400 + y : 2500 + y;
    } else if (y < 2300) {
      y = y + 543;
    }
    return y;
  }

  function validateCalendarDate(yearAD, month, day) {
    if (yearAD < 1900 || yearAD > 2100) return false;
    if (month < 1 || month > 12) return false;
    const maxDay = new Date(yearAD, month, 0).getDate();
    return day >= 1 && day <= maxDay;
  }

  /**
   * Parse Thai BE or AD birth date from Excel serial, ISO, DD/MM/YYYY, YYYYMMDD, or Thai text.
   * Returns { day: "15", month: "5", yearBE: "2520", yearAD: 1977, iso: "1977-05-15" } or null.
   */
  function parseBirthDate(raw, sepDay, sepMonth, sepYear) {
    // Support separate Day / Month / Year columns
    if (!raw && (sepDay || sepMonth || sepYear)) {
      const d = Number(normalizeDigits(sepDay).replace(/\D/g, ""));
      const rawM = normalizeDigits(sepMonth).trim().toLowerCase();
      const m = /^\d+$/.test(rawM) ? Number(rawM) : (THAI_MONTH_MAP[rawM] || 0);
      const yBE = normalizeYearBE(Number(normalizeDigits(sepYear).replace(/\D/g, "")));
      const yAD = yBE - 543;
      if (validateCalendarDate(yAD, m, d)) {
        return {
          day: String(d),
          month: String(m),
          yearBE: String(yBE),
          yearAD: yAD,
          iso: `${yAD}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`,
        };
      }
      return null;
    }

    const s = normalizeDigits(raw).trim();
    if (!s) return null;

    // 1. Excel serial number (e.g. 28259)
    if (/^\d{4,6}(\.\d+)?$/.test(s)) {
      const num = Number(s);
      if (num >= 1000 && num <= 90000 && root.NphXlsxEngine?.excelSerialToIso) {
        const iso = root.NphXlsxEngine.excelSerialToIso(num);
        if (iso) return parseBirthDate(iso);
      }
    }

    // 2. Compact 8 digits: YYYYMMDD (AD or BE) or DDMMYYYY
    if (/^\d{8}$/.test(s)) {
      const p1 = Number(s.slice(0, 4));
      const p2 = Number(s.slice(4, 6));
      const p3 = Number(s.slice(6, 8));
      if (p1 >= 1900 && p1 <= 2600) {
        const yBE = normalizeYearBE(p1);
        const yAD = yBE - 543;
        if (validateCalendarDate(yAD, p2, p3)) {
          return { day: String(p3), month: String(p2), yearBE: String(yBE), yearAD: yAD, iso: `${yAD}-${String(p2).padStart(2, "0")}-${String(p3).padStart(2, "0")}` };
        }
      }
      const d = Number(s.slice(0, 2));
      const m = Number(s.slice(2, 4));
      const yBE = normalizeYearBE(Number(s.slice(4, 8)));
      const yAD = yBE - 543;
      if (validateCalendarDate(yAD, m, d)) {
        return { day: String(d), month: String(m), yearBE: String(yBE), yearAD: yAD, iso: `${yAD}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
      }
    }

    // 3. YYYY-MM-DD or YYYY/MM/DD (both AD and BE)
    let match = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
    if (match) {
      const yBE = normalizeYearBE(Number(match[1]));
      const yAD = yBE - 543;
      const m = Number(match[2]);
      const d = Number(match[3]);
      if (validateCalendarDate(yAD, m, d)) {
        return { day: String(d), month: String(m), yearBE: String(yBE), yearAD: yAD, iso: `${yAD}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
      }
    }

    // 4. DD/MM/YYYY or DD-MM-YYYY or DD.MM.YYYY (both BE & AD)
    match = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
    if (match) {
      const d = Number(match[1]);
      const m = Number(match[2]);
      const yBE = normalizeYearBE(Number(match[3]));
      const yAD = yBE - 543;
      if (validateCalendarDate(yAD, m, d)) {
        return { day: String(d), month: String(m), yearBE: String(yBE), yearAD: yAD, iso: `${yAD}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
      }
    }

    // 5. Thai or English month text: "15 พ.ค. 2520", "4 มกราคม 2570", "15 May 1977"
    match = s.match(/(\d{1,2})\s+([ก-๙A-Za-z.]+)\s+(\d{2,4})/);
    if (match) {
      const d = Number(match[1]);
      const mKey = match[2].toLowerCase().trim();
      const m = THAI_MONTH_MAP[mKey] || THAI_MONTH_MAP[mKey.replace(/\.$/, "")] || 0;
      const yBE = normalizeYearBE(Number(match[3]));
      const yAD = yBE - 543;
      if (validateCalendarDate(yAD, m, d)) {
        return { day: String(d), month: String(m), yearBE: String(yBE), yearAD: yAD, iso: `${yAD}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` };
      }
    }

    return null;
  }

  function parseAppointmentDate(raw, fallbackIso) {
    const parsed = parseBirthDate(raw);
    if (parsed && parsed.iso) return parsed.iso;
    return fallbackIso || "2027-01-04";
  }

  function normalizePhone(raw, fallbackPhone) {
    let digits = normalizeDigits(raw).replace(/\D/g, "");
    if (digits.startsWith("66") && digits.length === 11) {
      digits = "0" + digits.slice(2);
    }
    if (digits.length === 9 && /^[689]/.test(digits)) {
      digits = "0" + digits;
    }
    if (/^0\d{9}$/.test(digits)) return digits;
    if (fallbackPhone) {
      const fb = normalizeDigits(fallbackPhone).replace(/\D/g, "");
      if (/^0\d{9}$/.test(fb)) return fb;
    }
    return digits;
  }

  function normalizeLocationType(raw, fallback) {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return fallback || "hospital";
    if (s.includes("รพ.สต") || s.includes("pcu") || s.includes("อนามัย") || s.includes("ปฐมภูมิ")) return "pcu";
    if (s.includes("โรงพยาบาล") || s.includes("รพ.") || s.includes("hospital")) return "hospital";
    return fallback || "hospital";
  }

  function normalizePlaceName(s) {
    return String(s || "")
      .trim()
      .replace(/^(จังหวัด|จ\.|อำเภอ|อ\.|เขต)\s*/g, "")
      .replace(/\s+/g, "")
      .toLowerCase();
  }

  // ---- Flexible Column Header Detector ----
  const HEADER_ALIASES = {
    cid: ["เลขบัตรประชาชน", "เลขประจำตัวประชาชน", "เลขบัตร", "บัตรประชาชน", "cid", "idcard", "id_card", "national_id", "pid"],
    prefix: ["คำนำหน้า", "คำนำหน้าชื่อ", "prefix", "title", "pname"],
    firstName: ["ชื่อ", "ชื่อจริง", "first_name", "firstname", "fname"],
    lastName: ["นามสกุล", "สกุล", "last_name", "lastname", "lname"],
    fullName: ["ชื่อ-นามสกุล", "ชื่อ-สกุล", "ชื่อ นามสกุล", "ชื่อ สกุล", "ผู้รับบริการ", "ชื่อเจ้าหน้าที่", "fullname", "full_name", "name"],
    birthDate: ["วันเดือนปีเกิด", "วันเกิด", "ว/ด/ป เกิด", "ว/ด/ป", "birthdate", "birth_date", "dob", "birthday"],
    birthDay: ["วันที่เกิด", "วัน(เกิด)", "birth_day", "bday"],
    birthMonth: ["เดือนเกิด", "birth_month", "bmonth"],
    birthYear: ["ปีเกิด", "ปีพ.ศ.เกิด", "พ.ศ.เกิด", "birth_year", "byear"],
    phone: ["เบอร์โทรศัพท์", "เบอร์โทร", "เบอร์มือถือ", "โทรศัพท์", "โทร", "phone", "mobile", "tel"],
    locationType: ["ประเภทสถานพยาบาล", "ประเภทหน่วยบริการ", "location_type", "facility_type"],
    province: ["จังหวัด", "province"],
    district: ["อำเภอ", "อำเภอ/เขต", "เขต", "district", "amphur"],
    hospital: ["สถานพยาบาล", "ชื่อสถานพยาบาล", "โรงพยาบาล", "หน่วยบริการ", "hospital", "hname"],
    appointmentDate: ["วันนัดหมาย", "วันที่นัด", "วันนัดตรวจ", "วันตรวจ", "รอบนัดหมาย", "รอบนัดหมาย/หมายเหตุ", "appointment_date", "appoint_date", "date"],
    department: ["แผนก", "หน่วยงาน", "กลุ่มงาน", "department", "dept"],
    note: ["หมายเหตุ", "note", "remark"],
  };

  function detectColumnMap(headerRow) {
    const map = {};
    const normHeaders = (headerRow || []).map((h) => String(h || "").trim().toLowerCase().replace(/\s+/g, " "));

    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      // Exact match first
      let found = -1;
      for (const alias of aliases) {
        const a = alias.toLowerCase();
        found = normHeaders.findIndex((h) => h === a);
        if (found >= 0) break;
      }
      // Substring match fallback (careful so "ชื่อ-นามสกุล" doesn't match "ชื่อ" first)
      if (found < 0 && field !== "firstName") {
        for (const alias of aliases) {
          const a = alias.toLowerCase();
          found = normHeaders.findIndex((h) => h.includes(a));
          if (found >= 0) break;
        }
      }
      if (found >= 0) map[field] = found;
    }
    return map;
  }

  /**
   * Map 2D spreadsheet rows (header + data rows) into structured queue items.
   */
  function mapSpreadsheetRowsToQueue(allRows, defaults) {
    const cfg = Object.assign(
      {
        locationType: "hospital",
        province: "ขอนแก่น",
        district: "น้ำพอง",
        hospital: "โรงพยาบาลน้ำพอง",
        appointmentDate: "2027-01-04",
        fallbackPhone: "",
      },
      defaults || {}
    );

    if (!Array.isArray(allRows) || allRows.length < 2) {
      return { ok: false, error: "ไฟล์ไม่มีข้อมูลรายชื่อ (ต้องมีอย่างน้อยแถวหัวตารางและข้อมูล 1 แถว)", items: [] };
    }

    // Find best header row within first 5 rows
    let headerRowIdx = 0;
    let colMap = {};
    let bestScore = -1;
    for (let i = 0; i < Math.min(5, allRows.length); i++) {
      const m = detectColumnMap(allRows[i]);
      const score = Object.keys(m).length;
      if (score > bestScore) {
        bestScore = score;
        headerRowIdx = i;
        colMap = m;
      }
    }

    if (bestScore < 2) {
      return {
        ok: false,
        error: "ไม่พบคอลัมน์มาตรฐาน (เช่น เลขบัตรประชาชน, ชื่อ, นามสกุล, วันเดือนปีเกิด) กรุณาใช้แม่แบบ Excel ของ รพ.น้ำพอง",
        items: [],
      };
    }

    const items = [];
    for (let r = headerRowIdx + 1; r < allRows.length; r++) {
      const row = allRows[r] || [];
      const get = (k) => (colMap[k] !== undefined && row[colMap[k]] !== undefined ? String(row[colMap[k]]).trim() : "");

      const rawCid = get("cid");
      const rawPrefix = get("prefix");
      const rawFirst = get("firstName");
      const rawLast = get("lastName");
      const rawFull = get("fullName");

      // Skip blank/example instruction rows
      if (!rawCid && !rawFirst && !rawFull) continue;

      let prefix = "";
      let firstName = rawFirst.replace(/[^\u0E00-\u0E7F A-Za-z]/g, "").trim();
      let lastName = rawLast.replace(/[^\u0E00-\u0E7F A-Za-z]/g, "").trim();
      let prefixGuessed = false;

      if (rawPrefix) {
        const np = normalizePrefix(rawPrefix);
        prefix = np.prefix;
        prefixGuessed = np.guessed;
      }

      if ((!firstName || !lastName || !prefix) && rawFull) {
        const sp = splitThaiFullName(rawFull);
        if (!prefix) {
          prefix = sp.prefix;
          prefixGuessed = sp.prefixGuessed;
        }
        if (!firstName) firstName = sp.firstName;
        if (!lastName) lastName = sp.lastName;
      }

      const cid = cleanCid(rawCid);
      const dob = parseBirthDate(get("birthDate"), get("birthDay"), get("birthMonth"), get("birthYear"));
      const phone = normalizePhone(get("phone"), cfg.fallbackPhone);
      const locationType = normalizeLocationType(get("locationType"), cfg.locationType);
      const province = get("province") || cfg.province;
      const district = get("district") || cfg.district;
      const hospital = get("hospital") || cfg.hospital;
      const appointmentDate = parseAppointmentDate(get("appointmentDate"), cfg.appointmentDate);
      const department = get("department");
      const note = get("note");

      const issues = [];
      if (!isValidThaiCid(cid)) issues.push(cid.length === 13 ? "เลขบัตรฯ ไม่ผ่าน Checksum" : "เลขบัตรฯ ไม่ครบ 13 หลัก");
      if (!prefix) issues.push("ไม่มีคำนำหน้า");
      if (!firstName) issues.push("ไม่มีชื่อ");
      if (!lastName) issues.push("ไม่มีนามสกุล");
      if (!dob) issues.push("ไม่มีวันเดือนปีเกิด");
      if (!/^0\d{9}$/.test(phone)) issues.push("เบอร์โทรไม่ครบ 10 หลัก");
      if (prefixGuessed) issues.push("กรุณาตรวจคำนำหน้า");

      items.push({
        id: `row_${r + 1}_${cid.slice(-4) || r}`,
        rowNumber: r + 1,
        cid,
        prefix,
        firstName,
        lastName,
        fullName: `${prefix}${firstName} ${lastName}`.trim(),
        birthDay: dob ? dob.day : "",
        birthMonth: dob ? dob.month : "",
        birthYearBE: dob ? dob.yearBE : "",
        birthIso: dob ? dob.iso : "",
        phone,
        locationType,
        province,
        district,
        hospital,
        appointmentDate,
        department,
        note,
        issues,
        status: issues.filter((x) => x !== "กรุณาตรวจคำนำหน้า").length > 0 ? "warning" : "pending",
        registeredAppointmentNo: "",
        registeredDate: "",
      });
    }

    return { ok: true, headerRowIdx, colMap, items };
  }

  /**
   * Parse NHSO Smart Card Agent JSON (http://localhost:8189/api/smartcard/read?readImageFlag=false)
   */
  function parseNhsoSmartCardPayload(raw) {
    if (!raw || typeof raw !== "object") return null;
    const data = raw.data && typeof raw.data === "object" && (raw.data.pid || raw.data.cid) ? raw.data : raw;
    const cid = cleanCid(data.pid || data.cid || data.citizenId || "");
    if (!cid) return null;
    const fullName = String(data.fullName || data.thFullName || "").trim();
    let prefix = "";
    let firstName = String(data.fname || data.firstName || data.thFirstName || "").trim();
    let lastName = String(data.lname || data.lastName || data.thLastName || "").trim();
    if (data.titleName || data.prefix) {
      prefix = normalizePrefix(data.titleName || data.prefix).prefix;
    }
    if ((!firstName || !lastName || !prefix) && fullName) {
      const sp = splitThaiFullName(fullName);
      if (!prefix) prefix = sp.prefix;
      if (!firstName) firstName = sp.firstName;
      if (!lastName) lastName = sp.lastName;
    }
    const dob = parseBirthDate(data.birthDate || data.dob || "");
    return {
      cid,
      prefix,
      firstName,
      lastName,
      birthDay: dob ? dob.day : "",
      birthMonth: dob ? dob.month : "",
      birthYearBE: dob ? dob.yearBE : "",
      birthIso: dob ? dob.iso : "",
      phone: normalizePhone(data.phone || "", ""),
    };
  }

  /**
   * Parse free-form text copied from a Thai National ID card photo / Gemini OCR / LINE message.
   * 100% local in-browser parser — works even without a USB smart card reader!
   */
  function parseThaiIdCardFreeText(rawText, defaults) {
    const text = normalizeDigits(rawText || "").replace(/\r/g, "\n").trim();
    if (!text) return { ok: false, error: "กรุณาวางข้อความจากบัตรประชาชนก่อนครับ" };

    // 1. Extract 13-digit CID (handles "1 1007 00000 00 1", "1-1007-00000-00-1", or "1100700000001")
    let cid = "";
    const cidMatch = text.match(/(?<!\d)(\d[\s-]*\d{4}[\s-]*\d{5}[\s-]*\d{2}[\s-]*\d)(?!\d)/);
    if (cidMatch) {
      cid = cleanCid(cidMatch[1]);
    } else {
      const raw13 = text.match(/(?<!\d)\d{13}(?!\d)/);
      if (raw13) cid = raw13[0];
    }

    // 2. Extract 10-digit Thai mobile phone (after removing CID so CID digits aren't mistaken for phone)
    const textWithoutCid = cidMatch ? text.replace(cidMatch[0], " ") : text.replace(/(?<!\d)\d{13}(?!\d)/g, " ");
    let phone = "";
    const phoneMatch = textWithoutCid.match(/(?<!\d)(0[689]\d[\s-]?\d{3}[\s-]?\d{4}|0\d[\s-]?\d{4}[\s-]?\d{4})(?!\d)/);
    if (phoneMatch) {
      phone = normalizePhone(phoneMatch[1], "");
    }
    if (!phone && defaults?.fallbackPhone) {
      phone = normalizePhone("", defaults.fallbackPhone);
    }

    // 3. Extract birth date (supports Thai month, DD/MM/YYYY, YYYY-MM-DD)
    let dob = null;
    const dobPatterns = [
      /(?:เกิดวันที่|วันเดือนปีเกิด|วันเกิด|Date of Birth|DOB)[^\n:]*[:\s]*(\d{1,2}\s+[ก-๙A-Za-z.]+\s+\d{2,4}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/i,
      /(\d{1,2}\s+(?:ม\.?ค\.?|ก\.?พ\.?|มี\.?ค\.?|เม\.?ย\.?|พ\.?ค\.?|มิ\.?ย\.?|ก\.?ค\.?|ส\.?ค\.?|ก\.?ย\.?|ต\.?ค\.?|พ\.?ย\.?|ธ\.?ค\.?|มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม|Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z.]*\s+\d{2,4})/i,
      /(\d{1,2}[-/.]\d{1,2}[-/.]\d{4})/,
      /(\d{4}[-/.]\d{1,2}[-/.]\d{1,2})/,
    ];
    for (const re of dobPatterns) {
      const m = textWithoutCid.match(re);
      if (m && m[1]) {
        const candidate = parseBirthDate(m[1]);
        if (candidate && candidate.yearAD >= 1900 && candidate.yearAD <= 2026) {
          dob = candidate;
          break;
        }
      }
    }

    // 4. Extract prefix + first name + last name (labeled fields first, then Thai prefix pattern)
    let prefix = "";
    let firstName = "";
    let lastName = "";
    let prefixGuessed = false;

    const lblPrefix = text.match(/(?:คำนำหน้าชื่อ|คำนำหน้า)\s*[:：]\s*([ก-๙.\s]+)/i);
    const lblFirst = text.match(/(?:^|\n)\s*(?:ชื่อจริง|ชื่อตัว|ชื่อ)\s*[:：]\s*([ก-๙A-Za-z]+)/i);
    const lblLast = text.match(/(?:^|\n)\s*(?:นามสกุล|ชื่อสกุล|สกุล)\s*[:：]\s*([ก-๙A-Za-z\s]+)/i);
    const lblFull = text.match(/(?:ชื่อตัวและชื่อสกุล|ชื่อ[\s-]*นามสกุล|ชื่อ[\s-]*สกุล)\s*[:：]?\s*([ก-๙.\s]{4,80})/i);

    if (lblPrefix) {
      const np = normalizePrefix(lblPrefix[1].trim().split(/\s+/)[0]);
      prefix = np.prefix;
      prefixGuessed = np.guessed;
    }
    if (lblFirst) firstName = lblFirst[1].trim();
    if (lblLast) lastName = lblLast[1].trim().split(/\n/)[0].trim().split(/\s+/)[0];

    if ((!firstName || !lastName) && lblFull) {
      const cleanLine = lblFull[1].split(/\n/)[0].replace(/(?:เกิด|วัน|เลข|โทร|ที่อยู่|Name).*$/i, "").trim();
      const sp = splitThaiFullName(cleanLine);
      if (!prefix && sp.prefix) {
        prefix = sp.prefix;
        prefixGuessed = sp.prefixGuessed;
      }
      if (!firstName) firstName = sp.firstName;
      if (!lastName) lastName = sp.lastName;
    }

    if (!firstName || !lastName) {
      const inlineThaiName = textWithoutCid.match(
        /(นางสาว|น\.?\s*ส\.?|เด็กชาย|ด\.?\s*ช\.?|เด็กหญิง|ด\.?\s*ญ\.?|นาง|นาย)\s*([ก-๙]{2,30})\s+([ก-๙]{2,35})/
      );
      if (inlineThaiName) {
        const np = normalizePrefix(inlineThaiName[1]);
        if (!prefix) prefix = np.prefix;
        if (!firstName) firstName = inlineThaiName[2].trim();
        if (!lastName) lastName = inlineThaiName[3].trim();
      }
    }

    if (!cid && !firstName) {
      return {
        ok: false,
        error: "ยังไม่พบเลขบัตรประชาชน 13 หลัก หรือชื่อ-นามสกุล ในข้อความที่วาง กรุณาตรวจสอบข้อความอีกครั้ง",
      };
    }

    const issues = [];
    if (!isValidThaiCid(cid)) issues.push(cid.length === 13 ? "เลขบัตรฯ ไม่ผ่าน Checksum" : "เลขบัตรฯ ไม่ครบ 13 หลัก");
    if (!prefix) issues.push("ไม่มีคำนำหน้า");
    if (!firstName) issues.push("ไม่มีชื่อ");
    if (!lastName) issues.push("ไม่มีนามสกุล");
    if (!dob) issues.push("ไม่มีวันเดือนปีเกิด");
    if (!/^0\d{9}$/.test(phone)) issues.push("กรุณากรอกเบอร์โทร 10 หลัก");
    if (prefixGuessed) issues.push("กรุณาตรวจคำนำหน้า");

    const cfg = defaults || {};
    return {
      ok: true,
      id: `card_${Date.now()}_${cid.slice(-4) || "0000"}`,
      cid,
      prefix,
      firstName,
      lastName,
      fullName: `${prefix}${firstName} ${lastName}`.trim(),
      birthDay: dob ? dob.day : "",
      birthMonth: dob ? dob.month : "",
      birthYearBE: dob ? dob.yearBE : "",
      birthIso: dob ? dob.iso : "",
      phone,
      locationType: cfg.locationType || "hospital",
      province: cfg.province || "ขอนแก่น",
      district: cfg.district || "น้ำพอง",
      hospital: cfg.hospital || "โรงพยาบาลน้ำพอง",
      appointmentDate: cfg.appointmentDate || "2027-01-04",
      department: "อ่านบัตรประชาชน",
      note: "วางข้อความจากบัตร",
      issues,
      status: issues.filter((x) => x !== "กรุณาตรวจคำนำหน้า" && x !== "กรุณากรอกเบอร์โทร 10 หลัก").length > 0 ? "warning" : "pending",
      registeredAppointmentNo: "",
      registeredDate: "",
    };
  }

  /**
   * Cross-check imported queue items against fetched Doctor Assist registered patients.
   */
  function crossCheckQueueWithRegistry(queueItems, registryItems) {
    const byCid = new Map();
    const byName = new Map();
    for (const reg of registryItems || []) {
      const c = cleanCid(reg.cid || "");
      if (c) byCid.set(c, reg);
      const nameKey = `${String(reg.first_name || "").trim()} ${String(reg.last_name || "").trim()}`.replace(/\s+/g, " ").toLowerCase();
      if (nameKey.trim()) byName.set(nameKey, reg);
    }
    let matchedCount = 0;
    const updated = (queueItems || []).map((item) => {
      const hit =
        (item.cid && byCid.get(cleanCid(item.cid))) ||
        byName.get(`${item.firstName} ${item.lastName}`.replace(/\s+/g, " ").toLowerCase());
      if (hit) {
        matchedCount++;
        return {
          ...item,
          status: "already_in_system",
          registeredAppointmentNo: hit.appointment_no || "",
          registeredDate: hit.appointment_date || hit._fetched_date || "",
        };
      }
      return item;
    });
    return { items: updated, matchedCount };
  }

  function formatThaiDateShort(isoDate) {
    const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return String(isoDate || "-");
    const yBE = Number(m[1]) + 543;
    const mon = THAI_MONTHS_FULL[Number(m[2]) - 1] || m[2];
    return `${Number(m[3])} ${mon} ${yBE}`;
  }

  // ---- Safe Same-Origin Session & API Helpers (Zero Token/PII Exposure) ----
  const JWT_RE = /^[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/;
  const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

  function decodeBase64UrlToAscii(seg) {
    const b64 = String(seg || "").replace(/-/g, "+").replace(/_/g, "/");
    let out = "";
    let bc = 0;
    let bs = 0;
    for (let i = 0; i < b64.length; i++) {
      const idx = BASE64_CHARS.indexOf(b64[i]);
      if (idx < 0) continue;
      bs = bc % 4 ? bs * 64 + idx : idx;
      if (bc++ % 4) out += String.fromCharCode(255 & (bs >> ((-2 * bc) & 6)));
    }
    return out;
  }

  function stripBearerPrefix(raw) {
    return String(raw || "").trim().replace(/^Bearer\s+/i, "").trim();
  }

  function parseJwtMetaSafe(raw, nowMs) {
    const tok = stripBearerPrefix(raw);
    if (!JWT_RE.test(tok)) return { isJwt: false, expired: false, exp: null };
    try {
      const parts = tok.split(".");
      const payloadStr = decodeBase64UrlToAscii(parts[1]);
      const obj = JSON.parse(payloadStr);
      const exp = typeof obj?.exp === "number" && Number.isFinite(obj.exp) ? obj.exp : null;
      const now = typeof nowMs === "number" ? nowMs : Date.now();
      const expired = exp !== null && exp * 1000 < now - 5000;
      return { isJwt: true, expired, exp };
    } catch (_) {
      return { isJwt: true, expired: false, exp: null };
    }
  }

  function extractCsrfToken(cookieString, metaToken) {
    const meta = String(metaToken || "").trim();
    if (meta && meta.length >= 8 && meta.length <= 512) return meta;
    const rawCookie = String(cookieString || "");
    if (!rawCookie) return "";
    const preferred = ["xsrf-token", "csrf_token", "csrftoken", "csrf-token", "_csrf"];
    const found = new Map();
    for (const part of rawCookie.split(";")) {
      const eq = part.indexOf("=");
      if (eq <= 0) continue;
      const name = part.slice(0, eq).trim().toLowerCase();
      if (!preferred.includes(name)) continue;
      let val = part.slice(eq + 1).trim();
      try {
        val = decodeURIComponent(val);
      } catch (_) {}
      if (val && val.length >= 8 && val.length <= 512) found.set(name, val);
    }
    for (const key of preferred) {
      if (found.has(key)) return found.get(key);
    }
    return "";
  }

  function scoreAuthKey(keyPath) {
    const k = String(keyPath || "").toLowerCase();
    if (/refresh/.test(k)) return -1000;
    if (/csrf|xsrf|captcha|recaptcha|theme|color|language|locale|nph_da_ext/.test(k)) return -1000;
    let score = 0;
    if (/provider|doctor|staff|officer|admin/.test(k)) score += 50;
    if (/access[_-]?token|auth[_-]?token|id[_-]?token|bearer|authorization/.test(k)) score += 30;
    else if (/token|jwt|session|auth/.test(k)) score += 15;
    if (/patient|health[_-]?id|payment/.test(k)) score -= 25;
    return score;
  }

  function isLikelyOpaqueAuthToken(str, keyPath) {
    const clean = stripBearerPrefix(str);
    if (clean.length < 20 || clean.length > 4096) return false;
    if (/\s/.test(clean) || /^https?:\/\//i.test(clean) || clean.startsWith("{") || clean.startsWith("[")) return false;
    const k = String(keyPath || "").toLowerCase();
    return /(access[_-]?token|auth[_-]?token|provider[_-]?token|doctor[_-]?token|staff[_-]?token|bearer|authorization|^token$|_token$|token$)/.test(k);
  }

  /**
   * Collect unique non-expired same-origin Bearer token candidates from storage/cookie entries.
   * Caller must keep returned tokens strictly in-memory for same-origin fetch() only — never log or persist.
   */
  function extractTokenCandidatesFromEntries(entries, nowMs) {
    const now = typeof nowMs === "number" ? nowMs : Date.now();
    const candidates = new Map();

    const considerString = (rawVal, keyPath, source) => {
      const s = String(rawVal || "").trim();
      if (!s) return;
      const baseScore = scoreAuthKey(keyPath);
      if (baseScore <= -500) return;

      const clean = stripBearerPrefix(s);
      const jwt = parseJwtMetaSafe(clean, now);
      if (jwt.isJwt) {
        if (jwt.expired) return;
        const pri = baseScore + 20 + (source === "sessionStorage" ? 6 : source === "cookie" ? 3 : 0);
        const prev = candidates.get(clean);
        if (prev === undefined || pri > prev) candidates.set(clean, pri);
        return;
      }

      if (isLikelyOpaqueAuthToken(clean, keyPath)) {
        const pri = baseScore + (source === "sessionStorage" ? 4 : 0);
        const prev = candidates.get(clean);
        if (prev === undefined || pri > prev) candidates.set(clean, pri);
      }
    };

    const walk = (val, keyPath, source, depth) => {
      if (depth > 4 || val == null) return;
      if (typeof val === "string") {
        const trimmed = val.trim();
        if (!trimmed) return;
        if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
          try {
            const parsed = JSON.parse(trimmed);
            walk(parsed, keyPath, source, depth + 1);
            return;
          } catch (_) {}
        }
        considerString(trimmed, keyPath, source);
        return;
      }
      if (Array.isArray(val)) {
        for (let i = 0; i < Math.min(val.length, 15); i++) {
          walk(val[i], keyPath, source, depth + 1);
        }
        return;
      }
      if (typeof val === "object") {
        for (const [k, v] of Object.entries(val)) {
          walk(v, keyPath ? `${keyPath}.${k}` : k, source, depth + 1);
        }
      }
    };

    for (const entry of entries || []) {
      if (!entry || !entry.key) continue;
      if (scoreAuthKey(entry.key) <= -500) continue;
      walk(entry.value, entry.key, entry.source || "storage", 0);
    }

    return Array.from(candidates.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([token, priority]) => ({ token, priority }));
  }

  function buildSameOriginFetchInit(path, options, sessionAuth, origin) {
    const baseOrigin = String(origin || "https://doctor-assist.moph.go.th").replace(/\/+$/, "");
    const rawPath = String(path || "");
    if (!rawPath) throw new Error("API path is required");
    if (/^https?:\/\//i.test(rawPath)) {
      if (!rawPath.startsWith(baseOrigin + "/") && rawPath !== baseOrigin) {
        throw new Error("Cross-origin API request blocked");
      }
    } else if (!rawPath.startsWith("/")) {
      throw new Error("API path must be a same-origin absolute path");
    }

    const opts = options && typeof options === "object" ? options : {};
    const { headers: extraHeaders, ...restOptions } = opts;
    const method = String(restOptions.method || "GET").toUpperCase();
    const hasBody = restOptions.body !== undefined && restOptions.body !== null;

    const headers = {
      Accept: "application/json",
      "X-Requested-With": "XMLHttpRequest",
    };
    if (hasBody && method !== "GET" && method !== "HEAD") {
      headers["Content-Type"] = "application/json";
    }
    if (extraHeaders && typeof extraHeaders === "object") {
      for (const [k, v] of Object.entries(extraHeaders)) {
        if (v !== undefined && v !== null) headers[k] = String(v);
      }
    }

    const csrfToken = sessionAuth && sessionAuth.csrfToken ? String(sessionAuth.csrfToken).trim() : "";
    if (csrfToken && method !== "GET" && method !== "HEAD") {
      if (!headers["X-XSRF-TOKEN"] && !headers["x-xsrf-token"]) headers["X-XSRF-TOKEN"] = csrfToken;
      if (!headers["X-CSRF-TOKEN"] && !headers["x-csrf-token"]) headers["X-CSRF-TOKEN"] = csrfToken;
    }

    const bearer = sessionAuth && sessionAuth.bearerToken ? stripBearerPrefix(sessionAuth.bearerToken) : "";
    if (bearer && !headers.Authorization && !headers.authorization) {
      headers.Authorization = `Bearer ${bearer}`;
    }

    return {
      url: rawPath.startsWith("/") ? `${baseOrigin}${rawPath}` : rawPath,
      init: {
        ...restOptions,
        method,
        credentials: "include",
        mode: "same-origin",
        headers,
      },
    };
  }

  function sanitizeApiErrorText(rawBodyText) {
    const raw = String(rawBodyText || "").trim();
    if (!raw || raw.startsWith("<")) return "";
    let msg = "";
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        msg = String(
          parsed.message ||
            parsed.error_description ||
            (typeof parsed.error === "string" ? parsed.error : parsed.error?.message) ||
            parsed.detail ||
            parsed.status_message ||
            ""
        ).trim();
      }
    } catch (_) {
      msg = "";
    }
    if (!msg) return "";
    return msg
      .replace(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, "[REDACTED]")
      .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
      .replace(/\b\d{13}\b/g, "[REDACTED]")
      .replace(/\b0\d{2}-?\d{3}-?\d{4}\b/g, "[REDACTED]")
      .replace(/[A-Za-z0-9_+/=-]{28,}/g, "[REDACTED]")
      .slice(0, 140)
      .trim();
  }

  function formatApiAuthError(status, endpointPath, sanitizedDetail) {
    const shortEp = String(endpointPath || "")
      .split("?")[0]
      .split("/")
      .filter(Boolean)
      .slice(-1)[0] || "api";
    const suffix = sanitizedDetail ? ` (${sanitizedDetail})` : "";
    if (/account\s*blocked|blocked|suspend|locked/i.test(String(sanitizedDetail || ""))) {
      return `⛔ บัญชีถูกระงับการเข้าถึงชั่วคราวจากระบบ Doctor Assist (HTTP ${status} ที่ ${shortEp})${suffix} — กรุณาหยุดกดดึงข้อมูล รอระบบปลดล็อกอัตโนมัติ หรือติดต่อผู้ดูแลระบบ Doctor Assist / สสจ. เพื่อปลดล็อกบัญชี Provider ID ครับ`;
    }
    if (Number(status) === 429) {
      return `⏳ ระบบ Doctor Assist จำกัดจำนวนคำขอชั่วคราว (HTTP 429 ที่ ${shortEp})${suffix} — ส่วนขยายหยุดคำขอทันทีเพื่อความปลอดภัย กรุณารอสักครู่แล้วค่อยลองใหม่โดยเลือกดึงทีละช่วงวันที่ครับ`;
    }
    if (Number(status) === 403) {
      return `บัญชีนี้ไม่มีสิทธิ์เข้าถึงข้อมูลส่วนนี้ (HTTP 403 ที่ ${shortEp})${suffix} — เซสชันไม่ได้หมดอายุ แต่บทบาท/สิทธิ์ของบัญชี Provider ID นี้อาจไม่ได้รับอนุญาตให้ดึงรายชื่อผู้ลงทะเบียน`;
    }
    return `เซิร์ฟเวอร์ไม่รับรองสิทธิ์เจ้าหน้าที่สำหรับคำขอนี้ (HTTP 401 ที่ ${shortEp})${suffix} — กรุณารีเฟรชหน้า Doctor Assist 1 ครั้งหรือตรวจสอบว่าเข้าสู่ระบบด้วย Provider ID ในแท็บนี้แล้ว`;
  }

  function extractRegistryItemsFromPayload(payload) {
    if (!payload || typeof payload !== "object") return [];
    if (Array.isArray(payload.result?.items)) return payload.result.items;
    if (Array.isArray(payload.result?.appointments)) return payload.result.appointments;
    if (Array.isArray(payload.data?.items)) return payload.data.items;
    if (Array.isArray(payload.result)) return payload.result;
    if (Array.isArray(payload.data)) return payload.data;
    if (Array.isArray(payload.items)) return payload.items;
    return [];
  }

  function groupActiveDatesByMonth(activeDates) {
    const map = new Map();
    const sorted = (activeDates || [])
      .filter((d) => d && d.date && Number(d.count || 0) > 0)
      .slice()
      .sort((a, b) => String(a.date).localeCompare(String(b.date)));
    for (const d of sorted) {
      const ym = String(d.date).slice(0, 7);
      if (!map.has(ym)) {
        map.set(ym, { ym, startDate: d.date, endDate: d.date, expectedCount: 0, days: [] });
      }
      const g = map.get(ym);
      g.endDate = d.date;
      g.expectedCount += Number(d.count || 0);
      g.days.push(d);
    }
    return Array.from(map.values());
  }

  function parseRetryAfterSeconds(headerVal, fallbackSec) {
    const fb = Number(fallbackSec) || 15;
    if (!headerVal) return fb;
    const raw = String(headerVal).trim();
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      return Math.min(Math.max(n, 3), 65);
    }
    const ts = Date.parse(raw);
    if (!Number.isNaN(ts)) {
      const diff = Math.ceil((ts - Date.now()) / 1000);
      if (diff > 0) return Math.min(Math.max(diff, 3), 65);
    }
    return fb;
  }

  root.NphParsers = {
    ALLOWED_PREFIXES,
    THAI_MONTHS_FULL,
    cleanCid,
    isValidThaiCid,
    formatCid,
    normalizePrefix,
    splitThaiFullName,
    parseBirthDate,
    parseAppointmentDate,
    normalizePhone,
    normalizeLocationType,
    normalizePlaceName,
    detectColumnMap,
    mapSpreadsheetRowsToQueue,
    parseNhsoSmartCardPayload,
    parseThaiIdCardFreeText,
    crossCheckQueueWithRegistry,
    formatThaiDateShort,
    parseJwtMetaSafe,
    extractCsrfToken,
    extractTokenCandidatesFromEntries,
    buildSameOriginFetchInit,
    sanitizeApiErrorText,
    formatApiAuthError,
    extractRegistryItemsFromPayload,
    groupActiveDatesByMonth,
    parseRetryAfterSeconds,
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
