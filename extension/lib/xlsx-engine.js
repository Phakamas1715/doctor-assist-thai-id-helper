/**
 * Pure zero-dependency OOXML (.xlsx) Reader/Writer & CSV Engine for Namphong Hospital Extension.
 * - Zero external CDN/libraries: 100% offline, local-only processing (PDPA safe).
 * - Uses inlineStr cells on export so 13-digit Thai CIDs and 10-digit phones NEVER lose leading zeros
 *   or turn into scientific notation (1.4E+12) in Microsoft Excel.
 * - Uses browser-native DecompressionStream('deflate-raw') to read standard .xlsx workbooks.
 */
(function (root) {
  "use strict";

  const encoder = new TextEncoder();

  // ---- CRC-32 table for ZIP generation ----
  const CRC_TABLE = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    CRC_TABLE[n] = c >>> 0;
  }

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function escapeXml(val) {
    return String(val == null ? "" : val)
      .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  function unescapeXml(str) {
    return String(str || "")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
      .replace(/&amp;/g, "&");
  }

  function colIndexToLetter(idx) {
    let n = idx + 1;
    let s = "";
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function colLetterToIndex(letters) {
    let n = 0;
    const up = String(letters || "").toUpperCase();
    for (let i = 0; i < up.length; i++) {
      n = n * 26 + (up.charCodeAt(i) - 64);
    }
    return n - 1;
  }

  function sanitizeSheetName(name, idx) {
    const clean = String(name || `Sheet${idx + 1}`)
      .replace(/[\\/*?:[\]]/g, " ")
      .trim()
      .slice(0, 31);
    return clean || `Sheet${idx + 1}`;
  }

  // ---- Pure STORE ZIP Builder (works everywhere, valid OOXML) ----
  function buildZipBytes(entries) {
    const localParts = [];
    const centralParts = [];
    let offset = 0;
    const now = new Date();
    const dosTime =
      ((now.getHours() & 0x1f) << 11) |
      ((now.getMinutes() & 0x3f) << 5) |
      ((now.getSeconds() >> 1) & 0x1f);
    const dosDate =
      (((Math.max(1980, now.getFullYear()) - 1980) & 0x7f) << 9) |
      (((now.getMonth() + 1) & 0x0f) << 5) |
      (now.getDate() & 0x1f);

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const dataBytes = entry.data instanceof Uint8Array ? entry.data : encoder.encode(String(entry.data));
      const crc = crc32(dataBytes);
      const size = dataBytes.length;

      const local = new Uint8Array(30 + nameBytes.length);
      const lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 flag
      lv.setUint16(8, 0, true); // STORE
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      localParts.push(local, dataBytes);

      const central = new Uint8Array(46 + nameBytes.length);
      const cv = new DataView(central.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      central.set(nameBytes, 46);

      centralParts.push(central);
      offset += local.length + dataBytes.length;
    }

    const centralOffset = offset;
    let centralSize = 0;
    for (const c of centralParts) centralSize += c.length;

    const eocd = new Uint8Array(22);
    const ev = new DataView(eocd.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, centralOffset, true);
    ev.setUint16(20, 0, true);

    const totalLen = centralOffset + centralSize + eocd.length;
    const out = new Uint8Array(totalLen);
    let pos = 0;
    for (const p of localParts) {
      out.set(p, pos);
      pos += p.length;
    }
    for (const c of centralParts) {
      out.set(c, pos);
      pos += c.length;
    }
    out.set(eocd, pos);
    return out;
  }

  function buildWorksheetXml(sheet) {
    const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
    const maxCols = rows.reduce((m, r) => Math.max(m, Array.isArray(r) ? r.length : 0), 1);

    // Estimate column widths (account for Thai vowel/tone combining marks)
    const colWidths = Array.isArray(sheet.colWidths) ? sheet.colWidths.slice() : [];
    for (let c = 0; c < maxCols; c++) {
      if (colWidths[c]) continue;
      let w = 12;
      for (let r = 0; r < Math.min(rows.length, 250); r++) {
        const val = rows[r] && rows[r][c] != null ? String(rows[r][c]) : "";
        const visibleLen = val.replace(/[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, "").length;
        w = Math.max(w, Math.min(48, visibleLen + 4));
      }
      colWidths[c] = w;
    }

    const colsXml = colWidths
      .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${Number(w).toFixed(1)}" customWidth="1"/>`)
      .join("");

    const rowXmlParts = [];
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r] || [];
      const rowNum = r + 1;
      const isHeader = r === 0 && sheet.hasHeader !== false;
      const styleId = isHeader ? 1 : (r % 2 === 0 ? 3 : 2);
      const cells = [];
      for (let c = 0; c < maxCols; c++) {
        const ref = `${colIndexToLetter(c)}${rowNum}`;
        const rawVal = row[c];
        if (rawVal === null || rawVal === undefined || rawVal === "") {
          cells.push(`<c r="${ref}" s="${styleId}"/>`);
        } else if (typeof rawVal === "number" && Number.isFinite(rawVal) && !isHeader) {
          cells.push(`<c r="${ref}" s="${styleId}" t="n"><v>${rawVal}</v></c>`);
        } else {
          const text = escapeXml(String(rawVal));
          cells.push(`<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`);
        }
      }
      const htAttr = isHeader ? ' ht="26" customHeight="1"' : ' ht="20" customHeight="1"';
      rowXmlParts.push(`<row r="${rowNum}"${htAttr}>${cells.join("")}</row>`);
    }

    const lastColLetter = colIndexToLetter(maxCols - 1);
    const lastRowNum = Math.max(1, rows.length);
    const autoFilter =
      sheet.hasHeader !== false && rows.length > 0
        ? `<autoFilter ref="A1:${lastColLetter}${lastRowNum}"/>`
        : "";
    const freezePane =
      sheet.hasHeader !== false
        ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
        : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;

    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<dimension ref="A1:${lastColLetter}${lastRowNum}"/>` +
      freezePane +
      `<cols>${colsXml}</cols>` +
      `<sheetData>${rowXmlParts.join("")}</sheetData>` +
      autoFilter +
      `</worksheet>`
    );
  }

  function buildStylesXml() {
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<fonts count="2">` +
      `<font><sz val="11"/><name val="Sarabun"/><color rgb="FF0F172A"/></font>` +
      `<font><b/><sz val="11"/><name val="Sarabun"/><color rgb="FFFFFFFF"/></font>` +
      `</fonts>` +
      `<fills count="4">` +
      `<fill><patternFill patternType="none"/></fill>` +
      `<fill><patternFill patternType="gray125"/></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FF065F46"/><bgColor indexed="64"/></patternFill></fill>` +
      `<fill><patternFill patternType="solid"><fgColor rgb="FFF8FAFC"/><bgColor indexed="64"/></patternFill></fill>` +
      `</fills>` +
      `<borders count="2">` +
      `<border><left/><right/><top/><bottom/><diagonal/></border>` +
      `<border>` +
      `<left style="thin"><color rgb="FFE2E8F0"/></left>` +
      `<right style="thin"><color rgb="FFE2E8F0"/></right>` +
      `<top style="thin"><color rgb="FFE2E8F0"/></top>` +
      `<bottom style="thin"><color rgb="FFE2E8F0"/></bottom>` +
      `<diagonal/></border>` +
      `</borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="4">` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
      `<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>` +
      `<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
      `<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>` +
      `</cellXfs>` +
      `</styleSheet>`
    );
  }

  /**
   * Build real .xlsx binary (Uint8Array) from an array of sheets:
   * [{ name: "Sheet1", rows: [[header1, ...], [v1, ...]], colWidths?: [..], hasHeader?: true }]
   */
  function buildXlsxBytes(sheets) {
    const list = (Array.isArray(sheets) && sheets.length > 0 ? sheets : [{ name: "Sheet1", rows: [[]] }]).map(
      (sh, i) => ({ ...sh, safeName: sanitizeSheetName(sh.name, i) })
    );

    const contentTypeOverrides = list
      .map(
        (_, i) =>
          `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join("");

    const contentTypesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      contentTypeOverrides +
      `</Types>`;

    const rootRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
      `</Relationships>`;

    const sheetsXml = list
      .map((sh, i) => `<sheet name="${escapeXml(sh.safeName)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("");

    const workbookXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
      `<sheets>${sheetsXml}</sheets>` +
      `</workbook>`;

    const wbRelsList = list
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      )
      .join("");

    const wbRelsXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      wbRelsList +
      `<Relationship Id="rId${list.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      `</Relationships>`;

    const zipEntries = [
      { name: "[Content_Types].xml", data: contentTypesXml },
      { name: "_rels/.rels", data: rootRelsXml },
      { name: "xl/workbook.xml", data: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", data: wbRelsXml },
      { name: "xl/styles.xml", data: buildStylesXml() },
    ];

    list.forEach((sh, i) => {
      zipEntries.push({
        name: `xl/worksheets/sheet${i + 1}.xml`,
        data: buildWorksheetXml(sh),
      });
    });

    return buildZipBytes(zipEntries);
  }

  function buildXlsxBlob(sheets) {
    const bytes = buildXlsxBytes(sheets);
    return new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });
  }

  function buildCsvBlob(rows) {
    const lines = (rows || []).map((row) =>
      (row || [])
        .map((cell) => {
          const s = String(cell == null ? "" : cell);
          if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
          return s;
        })
        .join(",")
    );
    return new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  }

  // ---- CSV Parser (RFC-4180 compliant + Thai UTF-8 / Windows-874 auto-decode) ----
  function parseCsvText(text) {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    const firstLine = clean.split(/\r?\n/, 1)[0] || "";
    const delimiter =
      (firstLine.match(/\t/g) || []).length > (firstLine.match(/,/g) || []).length ? "\t" : ",";
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;

    for (let i = 0; i < clean.length; i++) {
      const ch = clean[i];
      if (inQuotes) {
        if (ch === '"') {
          if (clean[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === delimiter) {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" || ch === "\n") {
        if (ch === "\r" && clean[i + 1] === "\n") i++;
        row.push(field.trim());
        if (row.some((cell) => cell !== "")) rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
    row.push(field.trim());
    if (row.some((cell) => cell !== "")) rows.push(row);
    return rows;
  }

  function decodeCsvBytes(uint8) {
    let text = new TextDecoder("utf-8", { fatal: false }).decode(uint8);
    if (text.includes("\uFFFD")) {
      try {
        const tis = new TextDecoder("windows-874").decode(uint8);
        if (!tis.includes("\uFFFD")) text = tis;
      } catch (_) {}
    }
    return parseCsvText(text);
  }

  // ---- Pure Browser-Native ZIP Reader + .xlsx Parser ----
  async function inflateRaw(compressedBytes) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("เบราว์เซอร์ไม่รองรับ DecompressionStream กรุณาอัปเดต Chrome/Edge หรือใช้ไฟล์ .csv");
    }
    const ds = new DecompressionStream("deflate-raw");
    const stream = new Blob([compressedBytes]).stream().pipeThrough(ds);
    const ab = await new Response(stream).arrayBuffer();
    return new Uint8Array(ab);
  }

  async function unzipEntries(uint8) {
    const view = new DataView(uint8.buffer, uint8.byteOffset, uint8.byteLength);
    // Locate End of Central Directory (EOCD) scanning backwards
    let eocdPos = -1;
    const minPos = Math.max(0, uint8.length - 65557);
    for (let i = uint8.length - 22; i >= minPos; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocdPos = i;
        break;
      }
    }
    if (eocdPos < 0) throw new Error("ไฟล์ .xlsx ไม่ถูกต้อง (ไม่พบโครงสร้าง ZIP)");

    const cdCount = view.getUint16(eocdPos + 10, true);
    const cdOffset = view.getUint32(eocdPos + 16, true);
    const files = new Map();
    const decoder = new TextDecoder("utf-8");

    let pos = cdOffset;
    for (let i = 0; i < cdCount; i++) {
      if (pos + 46 > uint8.length || view.getUint32(pos, true) !== 0x02014b50) break;
      const method = view.getUint16(pos + 10, true);
      const compSize = view.getUint32(pos + 20, true);
      const nameLen = view.getUint16(pos + 28, true);
      const extraLen = view.getUint16(pos + 30, true);
      const commentLen = view.getUint16(pos + 32, true);
      const localOffset = view.getUint32(pos + 42, true);
      const name = decoder.decode(uint8.subarray(pos + 46, pos + 46 + nameLen));
      pos += 46 + nameLen + extraLen + commentLen;

      if (localOffset + 30 > uint8.length) continue;
      const lNameLen = view.getUint16(localOffset + 26, true);
      const lExtraLen = view.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + lNameLen + lExtraLen;
      const compSlice = uint8.subarray(dataStart, dataStart + compSize);

      if (method === 0) {
        files.set(name, compSlice);
      } else if (method === 8) {
        files.set(name, await inflateRaw(compSlice));
      }
    }
    return files;
  }

  function parseSharedStringsXml(xmlText) {
    const out = [];
    if (!xmlText) return out;
    const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(xmlText)) !== null) {
      const inner = m[1];
      let combined = "";
      const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
      let tm;
      while ((tm = tRe.exec(inner)) !== null) {
        combined += unescapeXml(tm[1]);
      }
      out.push(combined);
    }
    return out;
  }

  function parseDateStyleIndices(stylesXml) {
    // Built-in Excel date numFmtIds: 14..22, 45..47, and custom formats containing y/m/d
    const builtInDates = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);
    const customDateFmts = new Set();
    if (stylesXml) {
      const nfRe = /<numFmt\b[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
      let m;
      while ((m = nfRe.exec(stylesXml)) !== null) {
        const id = Number(m[1]);
        const code = unescapeXml(m[2]).replace(/"[^"]*"/g, "").toLowerCase();
        if (/[ymd]/.test(code) && !/0\.0|#/.test(code)) {
          customDateFmts.add(id);
        }
      }
    }
    const dateStyleIdx = new Set();
    if (stylesXml) {
      const xfsMatch = stylesXml.match(/<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/);
      if (xfsMatch) {
        const xfRe = /<xf\b([^>]*?)(?:\/>|>[\s\S]*?<\/xf>)/g;
        let idx = 0;
        let m;
        while ((m = xfRe.exec(xfsMatch[1])) !== null) {
          const numFmtMatch = m[1].match(/numFmtId="(\d+)"/);
          const nfId = numFmtMatch ? Number(numFmtMatch[1]) : 0;
          if (builtInDates.has(nfId) || customDateFmts.has(nfId)) {
            dateStyleIdx.add(idx);
          }
          idx++;
        }
      }
    }
    return dateStyleIdx;
  }

  function excelSerialToIso(serial) {
    const n = Number(serial);
    if (!Number.isFinite(n) || n < 1 || n > 120000) return "";
    // Excel epoch: 1899-12-30 UTC (accounts for Excel 1900 leap-year bug)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(n) * 86400000;
    const d = new Date(utcMs);
    if (Number.isNaN(d.getTime())) return "";
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function parseSheetXml(sheetXml, sharedStrings, dateStyleIdx) {
    const rows = [];
    const rowRe = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
    let rm;
    while ((rm = rowRe.exec(sheetXml)) !== null) {
      const rowContent = rm[1];
      const cells = [];
      const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      let autoCol = 0;
      while ((cm = cellRe.exec(rowContent)) !== null) {
        const attrs = cm[1] || "";
        const body = cm[2] || "";
        const refMatch = attrs.match(/\br="([A-Z]+)\d+"/i);
        const colIdx = refMatch ? colLetterToIndex(refMatch[1]) : autoCol;
        autoCol = colIdx + 1;

        const typeMatch = attrs.match(/\bt="([^"]+)"/);
        const styleMatch = attrs.match(/\bs="(\d+)"/);
        const cellType = typeMatch ? typeMatch[1] : "";
        const styleId = styleMatch ? Number(styleMatch[1]) : -1;

        let val = "";
        if (cellType === "s") {
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
          const si = vMatch ? Number(vMatch[1]) : -1;
          val = si >= 0 && si < sharedStrings.length ? sharedStrings[si] : "";
        } else if (cellType === "inlineStr") {
          let combined = "";
          const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
          let tm;
          while ((tm = tRe.exec(body)) !== null) combined += unescapeXml(tm[1]);
          val = combined;
        } else if (cellType === "str" || cellType === "e") {
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
          val = vMatch ? unescapeXml(vMatch[1]) : "";
        } else if (cellType === "b") {
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
          val = vMatch && vMatch[1] === "1" ? "TRUE" : "FALSE";
        } else {
          const vMatch = body.match(/<v>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const rawNum = vMatch[1].trim();
            if (styleId >= 0 && dateStyleIdx.has(styleId) && /^\d+(\.\d+)?$/.test(rawNum)) {
              val = excelSerialToIso(Number(rawNum)) || rawNum;
            } else {
              // Avoid scientific notation for large integer IDs (like 13-digit CIDs)
              if (/^[1-9]\.\d+e\+\d+$/i.test(rawNum)) {
                const asNum = Number(rawNum);
                val = Number.isFinite(asNum) ? String(Math.round(asNum)) : rawNum;
              } else {
                val = rawNum;
              }
            }
          }
        }
        while (cells.length <= colIdx) cells.push("");
        cells[colIdx] = String(val == null ? "" : val).trim();
      }
      if (cells.some((c) => c !== "")) rows.push(cells);
    }
    return rows;
  }

  async function parseXlsxBytes(uint8) {
    const entries = await unzipEntries(uint8);
    const dec = new TextDecoder("utf-8");

    const ssBytes = entries.get("xl/sharedStrings.xml");
    const sharedStrings = ssBytes ? parseSharedStringsXml(dec.decode(ssBytes)) : [];

    const stylesBytes = entries.get("xl/styles.xml");
    const dateStyleIdx = stylesBytes ? parseDateStyleIndices(dec.decode(stylesBytes)) : new Set();

    // Find first worksheet path via workbook.xml + rels, or fallback to xl/worksheets/sheet1.xml
    let sheetPath = "xl/worksheets/sheet1.xml";
    const wbBytes = entries.get("xl/workbook.xml");
    const relsBytes = entries.get("xl/_rels/workbook.xml.rels");
    if (wbBytes && relsBytes) {
      const wbXml = dec.decode(wbBytes);
      const relsXml = dec.decode(relsBytes);
      const firstSheet = wbXml.match(/<sheet\b[^>]*r:id="([^"]+)"/);
      if (firstSheet) {
        const rid = firstSheet[1];
        const relMatch = relsXml.match(new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`));
        if (relMatch) {
          const target = relMatch[1].replace(/^\/+/, "");
          sheetPath = target.startsWith("xl/") ? target : `xl/${target}`;
        }
      }
    }
    if (!entries.has(sheetPath)) {
      for (const k of entries.keys()) {
        if (/^xl\/worksheets\/sheet\d+\.xml$/i.test(k)) {
          sheetPath = k;
          break;
        }
      }
    }
    const sheetBytes = entries.get(sheetPath);
    if (!sheetBytes) {
      throw new Error("ไม่พบชีตข้อมูลภายในไฟล์ Excel (.xlsx)");
    }
    return parseSheetXml(dec.decode(sheetBytes), sharedStrings, dateStyleIdx);
  }

  async function parseSpreadsheetArrayBuffer(arrayBuffer, fileName) {
    const uint8 = new Uint8Array(arrayBuffer);
    const lower = String(fileName || "").toLowerCase();
    // ZIP magic bytes PK\x03\x04 -> XLSX
    const isZip = uint8.length >= 4 && uint8[0] === 0x50 && uint8[1] === 0x4b && uint8[2] === 0x03 && uint8[3] === 0x04;
    if (isZip || lower.endsWith(".xlsx")) {
      return await parseXlsxBytes(uint8);
    }
    if (lower.endsWith(".xls")) {
      throw new Error("รองรับไฟล์ .xlsx และ .csv ครับ (หากเป็น .xls รุ่นเก่า กรุณา Save As เป็น .xlsx ใน Excel ก่อน)");
    }
    return decodeCsvBytes(uint8);
  }

  const api = {
    buildXlsxBytes,
    buildXlsxBlob,
    buildCsvBlob,
    parseCsvText,
    decodeCsvBytes,
    parseXlsxBytes,
    parseSpreadsheetArrayBuffer,
    excelSerialToIso,
  };

  root.NphXlsxEngine = api;
})(typeof globalThis !== "undefined" ? globalThis : window);
