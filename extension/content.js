/**
 * Namphong Hospital Doctor Assist Chrome/Edge Extension — Content Script.
 * Runs exclusively on https://doctor-assist.moph.go.th/*
 *
 * Features:
 * 1. Import Excel (.xlsx) & CSV -> auto-fill /patient-registration, Step 1 (package),
 *    Step 2 (Hospital/PCU, Province, District, Hospital, Appointment Date), pause at Step 3 (Confirm)
 *    for officer verification, detect "ลงทะเบียนสำเร็จ", and auto-advance to next person.
 * 2. Read Thai National ID Smart Card via local NHSO Smart Card Agent (localhost:8189).
 * 3. Fetch ALL registered health checkup appointments from Doctor Assist (using the tab's own
 *    logged-in session), cross-check against imported Excel queue, and export multi-sheet .xlsx / .csv.
 */
(function () {
  "use strict";

  const EXT_VERSION = "1.0.5";
  if (typeof window.__NPH_DA_CLEANUP__ === "function") {
    try {
      window.__NPH_DA_CLEANUP__();
    } catch (_) {}
  } else if (window.__NPH_DOCTOR_ASSIST_LOADED__) {
    // Clean up any legacy v1.0.0/v1.0.1 DOM node before remounting fresh v1.0.2
    document.querySelectorAll("#nph-da-root").forEach((el) => el.remove());
  }
  window.__NPH_DOCTOR_ASSIST_LOADED__ = EXT_VERSION;

  const Xlsx = window.NphXlsxEngine;
  const P = window.NphParsers;

  const STORAGE_KEY = "nph_da_ext_state_v1";

  function isRuntimeAlive() {
    try {
      return typeof chrome !== "undefined" && Boolean(chrome.runtime && chrome.runtime.id);
    } catch (_) {
      return false;
    }
  }

  const DEFAULT_SETTINGS = {
    locationType: "hospital", // "hospital" (โรงพยาบาล) or "pcu" (รพ.สต.)
    province: "ขอนแก่น",
    district: "น้ำพอง",
    hospital: "โรงพยาบาลน้ำพอง",
    appointmentDate: "2027-01-04",
    fallbackPhone: "",
    autoAdvanceStep1And2: true,
    pauseBeforeFinalSubmit: true,
    autoJumpNextAfterSuccess: false,
    smartcardUrl: "http://127.0.0.1:8189/api/smartcard/read?readImageFlag=false",
  };

  let state = {
    collapsed: false,
    side: "right",
    activeTab: "autofill",
    settings: { ...DEFAULT_SETTINGS },
    queue: [],
    currentIndex: 0,
    sourceFileName: "",
    queueSearch: "",
    registry: [],
    calendarDays: [],
    registrySearch: "",
    registryMode: "all",
    registryStartDate: "2027-01-04",
    registryEndDate: "2027-03-31",
    partialFetchedDates: [],
    partialFetchedAt: 0,
    busy: false,
    statusText: "พร้อมใช้งาน • นำเข้าไฟล์ Excel/CSV หรือดึงรายชื่อผู้ลงทะเบียนจากระบบได้เลย",
    statusTone: "ok",
    lastSuccessHandledKey: "",
  };

  let rootEl = null;
  let routeWatchTimer = null;
  let domObserver = null;
  let runtimeMessageHandler = null;
  let lastPathname = location.pathname;
  let lastGoodBearerToken = null; // In-memory only for current same-origin tab; never persisted or logged

  function syncPageDock() {
    const html = document.documentElement;
    if (!html) return;
    const isOpen = Boolean(rootEl) && !state.collapsed;
    html.classList.toggle("nph-da-docked-right", isOpen && state.side !== "left");
    html.classList.toggle("nph-da-docked-left", isOpen && state.side === "left");
    if (rootEl) {
      rootEl.classList.toggle("nph-side-left", state.side === "left");
      const sideBtn = rootEl.querySelector("#nph-btn-side");
      if (sideBtn) sideBtn.title = state.side === "left" ? "ย้ายแผงไปด้านขวา" : "ย้ายแผงไปด้านซ้าย";
    }
  }

  // ---- Storage Persistence ----
  function saveState() {
    if (!isRuntimeAlive()) return;
    try {
      if (!chrome.storage || !chrome.storage.local) return;
      const payload = {
        collapsed: state.collapsed,
        side: state.side,
        activeTab: state.activeTab,
        settings: state.settings,
        queue: state.queue,
        currentIndex: state.currentIndex,
        sourceFileName: state.sourceFileName,
      };
      chrome.storage.local.set({ [STORAGE_KEY]: payload }, () => {
        try {
          void chrome.runtime?.lastError;
        } catch (_) {}
      });
    } catch (_) {}
  }

  function loadState() {
    return new Promise((resolve) => {
      if (!isRuntimeAlive()) return resolve();
      try {
        if (!chrome.storage || !chrome.storage.local) return resolve();
        chrome.storage.local.get([STORAGE_KEY], (res) => {
          try {
            if (chrome.runtime?.lastError) return resolve();
            const saved = res && res[STORAGE_KEY];
            if (saved && typeof saved === "object") {
              state.collapsed = Boolean(saved.collapsed);
              state.side = saved.side === "left" ? "left" : "right";
              state.activeTab = saved.activeTab || "autofill";
              state.settings = { ...DEFAULT_SETTINGS, ...(saved.settings || {}) };
              state.queue = Array.isArray(saved.queue) ? saved.queue : [];
              state.currentIndex = Number.isInteger(saved.currentIndex) ? saved.currentIndex : 0;
              state.sourceFileName = saved.sourceFileName || "";
              clampCurrentIndex();
            }
          } catch (_) {}
          resolve();
        });
      } catch (_) {
        resolve();
      }
    });
  }

  function clampCurrentIndex() {
    if (state.queue.length === 0) {
      state.currentIndex = 0;
    } else if (state.currentIndex < 0) {
      state.currentIndex = 0;
    } else if (state.currentIndex >= state.queue.length) {
      state.currentIndex = state.queue.length - 1;
    }
  }

  function getCurrentPerson() {
    if (!state.queue.length) return null;
    clampCurrentIndex();
    return state.queue[state.currentIndex] || null;
  }

  function findNextPendingIndex(fromIdx) {
    for (let i = fromIdx + 1; i < state.queue.length; i++) {
      if (state.queue[i].status !== "registered" && state.queue[i].status !== "already_in_system") {
        return i;
      }
    }
    for (let i = 0; i <= Math.min(fromIdx, state.queue.length - 1); i++) {
      if (state.queue[i].status !== "registered" && state.queue[i].status !== "already_in_system") {
        return i;
      }
    }
    return -1;
  }

  function setStatus(text, tone = "ok") {
    state.statusText = text;
    state.statusTone = tone;
    const bar = rootEl && rootEl.querySelector("#nph-status-bar");
    if (bar) {
      bar.textContent = text;
      bar.className = "nph-status-bar" + (tone !== "ok" ? ` ${tone}` : "");
    }
  }

  // ---- DOM & React / MUI Automation Helpers ----
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function waitFor(fn, timeoutMs = 4500, intervalMs = 120) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const val = fn();
      if (val) return val;
      await sleep(intervalMs);
    }
    return null;
  }

  function setReactInputValue(inputEl, value) {
    if (!inputEl) return false;
    inputEl.focus();
    const proto = inputEl.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) {
      setter.call(inputEl, String(value == null ? "" : value));
    } else {
      inputEl.value = String(value == null ? "" : value);
    }
    inputEl.dispatchEvent(new Event("input", { bubbles: true }));
    inputEl.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function isVisible(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function findPageButtons(textMatch) {
    const btns = Array.from(document.querySelectorAll("button")).filter(
      (b) => !rootEl?.contains(b) && isVisible(b)
    );
    return btns.filter((b) => {
      const txt = (b.textContent || "").trim();
      return typeof textMatch === "function" ? textMatch(txt) : txt === textMatch;
    });
  }

  function findPageComboboxes() {
    return Array.from(document.querySelectorAll('[role="combobox"]')).filter(
      (el) => !rootEl?.contains(el) && isVisible(el)
    );
  }

  async function selectMuiSelect(comboboxEl, targetText) {
    if (!comboboxEl || !targetText) return false;
    const want = String(targetText).trim();
    if ((comboboxEl.textContent || "").trim() === want) return true;

    comboboxEl.scrollIntoView({ block: "center", behavior: "instant" });
    comboboxEl.focus();
    comboboxEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));

    const listbox = await waitFor(
      () => Array.from(document.querySelectorAll('ul[role="listbox"]')).find((u) => !rootEl?.contains(u) && isVisible(u)),
      2500
    );
    if (!listbox) return false;

    const options = Array.from(listbox.querySelectorAll('li[role="option"]'));
    let match = options.find((li) => (li.textContent || "").trim() === want);
    if (!match) {
      match = options.find((li) => (li.textContent || "").trim().includes(want));
    }
    if (!match) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await sleep(120);
      return false;
    }
    match.scrollIntoView({ block: "nearest" });
    match.click();
    await waitFor(() => !document.querySelector('ul[role="listbox"]'), 1500);
    await sleep(140);
    return true;
  }

  async function selectMuiAutocomplete(placeholderText, targetValue) {
    const cleanTarget = String(targetValue || "").trim();
    if (!cleanTarget) return false;

    const inputEl = await waitFor(
      () =>
        Array.from(document.querySelectorAll(`input[placeholder="${placeholderText}"]`)).find(
          (inp) => !rootEl?.contains(inp) && isVisible(inp) && !inp.disabled
        ),
      5500
    );
    if (!inputEl) return false;

    const normTarget = P.normalizePlaceName(cleanTarget);
    if (P.normalizePlaceName(inputEl.value) === normTarget) return true;

    inputEl.scrollIntoView({ block: "center", behavior: "instant" });
    inputEl.focus();
    inputEl.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
    inputEl.click();
    setReactInputValue(inputEl, cleanTarget);
    await sleep(320);

    const picked = await waitFor(() => {
      const opts = Array.from(document.querySelectorAll('ul[role="listbox"] li[role="option"]')).filter(
        (li) => !rootEl?.contains(li) && isVisible(li)
      );
      if (!opts.length) return null;
      const exact = opts.find((li) => P.normalizePlaceName(li.textContent) === normTarget);
      if (exact) return exact;
      const contains = opts.find((li) => P.normalizePlaceName(li.textContent).includes(normTarget));
      if (contains) return contains;
      const revContains = opts.find((li) => normTarget.includes(P.normalizePlaceName(li.textContent)));
      return revContains || null;
    }, 6000);

    if (!picked) {
      // Retry with shorter keyword (strip "โรงพยาบาล")
      const shortKw = cleanTarget.replace(/^โรงพยาบาล\s*/, "").trim();
      if (shortKw && shortKw !== cleanTarget) {
        setReactInputValue(inputEl, shortKw);
        await sleep(350);
        const picked2 = await waitFor(() => {
          const opts = Array.from(document.querySelectorAll('ul[role="listbox"] li[role="option"]')).filter(
            (li) => !rootEl?.contains(li) && isVisible(li)
          );
          return opts.find((li) => P.normalizePlaceName(li.textContent).includes(P.normalizePlaceName(shortKw))) || null;
        }, 4000);
        if (picked2) {
          picked2.click();
          await sleep(420);
          return true;
        }
      }
      return false;
    }

    picked.scrollIntoView({ block: "nearest" });
    picked.click();
    await sleep(450);
    return true;
  }

  async function selectLocationTypeCard(locationType) {
    const wantTitle = locationType === "pcu" ? "รพ.สต." : "โรงพยาบาล";
    const candidates = Array.from(document.querySelectorAll("div, p")).filter(
      (el) => !rootEl?.contains(el) && isVisible(el) && (el.textContent || "").trim() === wantTitle
    );
    for (const el of candidates) {
      // Walk up to the clickable card container (cursor: pointer)
      let cur = el;
      for (let i = 0; i < 4 && cur; i++) {
        if (window.getComputedStyle(cur).cursor === "pointer") {
          cur.scrollIntoView({ block: "center", behavior: "instant" });
          cur.click();
          await sleep(320);
          return true;
        }
        cur = cur.parentElement;
      }
    }
    return false;
  }

  async function selectCalendarAppointmentDate(isoDate) {
    const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { ok: false, reason: "รูปแบบวันนัดไม่ถูกต้อง" };
    const targetYearAD = Number(m[1]);
    const targetMonthIdx = Number(m[2]) - 1; // 0-based
    const targetDay = Number(m[3]);
    const targetYearBE = targetYearAD + 543;
    const targetHeaderText = `${P.THAI_MONTHS_FULL[targetMonthIdx]} ${targetYearBE}`;

    // Wait for calendar header to appear
    const findCalHeader = () =>
      Array.from(document.querySelectorAll("p, div, span")).find((el) => {
        if (rootEl?.contains(el) || !isVisible(el)) return false;
        const t = (el.textContent || "").trim();
        return /^(มกราคม|กุมภาพันธ์|มีนาคม)\s+25\d{2}$/.test(t);
      });

    let hdrEl = await waitFor(findCalHeader, 4000);
    if (!hdrEl) return { ok: false, reason: "ไม่พบปฏิทินเลือกวันนัดหมายบนหน้าจอ" };

    // Navigate calendar months (Jan–Mar 2570)
    for (let step = 0; step < 4; step++) {
      hdrEl = findCalHeader();
      if (!hdrEl) break;
      const curText = (hdrEl.textContent || "").trim();
      if (curText === targetHeaderText) break;
      const parts = curText.split(/\s+/);
      const curMonthIdx = P.THAI_MONTHS_FULL.indexOf(parts[0]);
      const curYearBE = Number(parts[1]) || 2570;
      const diff = (targetYearBE - curYearBE) * 12 + (targetMonthIdx - curMonthIdx);
      const navRow = hdrEl.parentElement;
      const navBtns = navRow ? Array.from(navRow.querySelectorAll("button")) : [];
      if (navBtns.length >= 2) {
        const btn = diff > 0 ? navBtns[navBtns.length - 1] : navBtns[0];
        if (btn && !btn.disabled) {
          btn.click();
          await sleep(450);
        } else {
          break;
        }
      } else {
        break;
      }
    }

    // Wait for quota cells to load (green available cells #E8F5EB = rgb(232, 245, 235))
    const calContainer = hdrEl.closest(".MuiPaper-root") || hdrEl.parentElement?.parentElement || document.body;
    await waitFor(() => {
      const cells = Array.from(calContainer.querySelectorAll("div")).filter((d) => {
        const bg = window.getComputedStyle(d).backgroundColor;
        return bg === "rgb(232, 245, 235)" || bg === "rgb(49, 95, 245)" || bg === "rgb(253, 234, 234)";
      });
      return cells.length > 0;
    }, 5000);

    const dayStr = String(targetDay);
    const matchingCells = Array.from(calContainer.querySelectorAll("div")).filter((d) => {
      if (rootEl?.contains(d) || !isVisible(d)) return false;
      if (d.children.length > 0) return false;
      return (d.textContent || "").trim() === dayStr;
    });

    for (const cell of matchingCells) {
      const bg = window.getComputedStyle(cell).backgroundColor;
      // Available (#E8F5EB) or already selected (#315FF5)
      if (bg === "rgb(232, 245, 235)" || bg === "rgb(49, 95, 245)") {
        cell.scrollIntoView({ block: "center", behavior: "instant" });
        cell.click();
        await sleep(250);
        return { ok: true };
      }
      if (bg === "rgb(253, 234, 234)") {
        return { ok: false, reason: `วันที่ ${P.formatThaiDateShort(isoDate)} คิวเต็มแล้ว กรุณาเลือกวันสีเขียวที่ว่างบนปฏิทิน` };
      }
    }

    return { ok: false, reason: `วันที่ ${P.formatThaiDateShort(isoDate)} ไม่เปิดรับนัด/ยังไม่พร้อม กรุณาเลือกวันสีเขียวบนปฏิทินด้วยตนเอง` };
  }

  // ---- Step-Aware Fill Flows ----
  async function fillStep0PatientForm(person) {
    const cidInput = await waitFor(
      () => Array.from(document.querySelectorAll('input[placeholder="X XXXX XXXXX XX X"]')).find((i) => !rootEl?.contains(i) && isVisible(i)),
      3500
    );
    if (!cidInput) {
      setStatus("ไม่พบฟอร์มลงทะเบียน กรุณาเปิดหน้า /patient-registration ก่อนครับ", "warn");
      return false;
    }

    setStatus(`กำลังกรอกข้อมูล: ${person.fullName || person.cid}...`, "info");

    // 1. CID
    if (person.cid) {
      setReactInputValue(cidInput, P.formatCid(person.cid));
      await sleep(120);
    }

    // 2. Comboboxes on /patient-registration appear in exact order:
    //    [0] คำนำหน้า, [1] วัน, [2] เดือน, [3] ปี พ.ศ.
    const combos = findPageComboboxes();
    if (combos.length >= 1 && person.prefix) {
      await selectMuiSelect(combos[0], person.prefix);
    }

    // 3. First Name & Last Name
    const firstInput = Array.from(document.querySelectorAll('input[placeholder="ชื่อ"]')).find((i) => !rootEl?.contains(i) && isVisible(i));
    const lastInput = Array.from(document.querySelectorAll('input[placeholder="นามสกุล"]')).find((i) => !rootEl?.contains(i) && isVisible(i));
    if (firstInput && person.firstName) {
      setReactInputValue(firstInput, person.firstName);
      await sleep(80);
    }
    if (lastInput && person.lastName) {
      setReactInputValue(lastInput, person.lastName);
      await sleep(80);
    }

    // 4. Birth Date: CRITICAL ORDER -> Year BE -> Month -> Day (so React doesn't clamp/clear day!)
    if (combos.length >= 4 && person.birthYearBE && person.birthMonth && person.birthDay) {
      await selectMuiSelect(combos[3], String(person.birthYearBE));
      const monthLabel = P.THAI_MONTHS_FULL[Number(person.birthMonth) - 1] || "";
      if (monthLabel) {
        await selectMuiSelect(combos[2], monthLabel);
      }
      await selectMuiSelect(combos[1], String(Number(person.birthDay)));
    }

    // 5. Phone
    const phoneInput = Array.from(document.querySelectorAll('input[placeholder="08X-XXX-XXXX"]')).find((i) => !rootEl?.contains(i) && isVisible(i));
    const effectivePhone = P.normalizePhone(person.phone, state.settings.fallbackPhone);
    if (phoneInput && effectivePhone) {
      setReactInputValue(phoneInput, effectivePhone);
      await sleep(120);
    }

    if (person.status === "pending") {
      person.status = "filled";
      saveState();
      renderQueueSection();
    }

    // Check if "ถัดไป" button is enabled
    await sleep(220);
    const nextBtn = findPageButtons("ถัดไป")[0];
    if (!nextBtn || nextBtn.disabled) {
      setStatus("กรอกข้อมูลเบื้องต้นแล้ว แต่ยังมีช่องที่ต้องตรวจสอบ/กรอกเพิ่ม (เช่น วันเกิด หรือ เบอร์โทร 10 หลัก)", "warn");
      return false;
    }

    if (state.settings.autoAdvanceStep1And2) {
      nextBtn.click();
      setStatus("กรอกข้อมูลประชาชนสำเร็จ • กำลังไปขั้นตอนเลือกแพ็กเกจและสถานที่...", "info");
      return true;
    }

    setStatus("กรอกข้อมูลประชาชนเรียบร้อยแล้ว • กดปุ่ม 'ถัดไป' บนหน้าเว็บเพื่อดำเนินการต่อ", "ok");
    return true;
  }

  async function handleStep1Package() {
    setStatus("ขั้นตอนที่ 1: กำลังรอโหลดแพ็กเกจตรวจสุขภาพ...", "info");
    const ready = await waitFor(() => {
      const loading = document.body.innerText.includes("กำลังโหลดแพ็กเกจ");
      const notFound = document.body.innerText.includes("ไม่พบแพ็กเกจตรวจสุขภาพ");
      if (notFound) return "NOT_FOUND";
      if (loading) return null;
      const btn = findPageButtons("ถัดไป")[0];
      return btn && !btn.disabled ? btn : null;
    }, 10000);

    if (ready === "NOT_FOUND") {
      setStatus("ไม่พบแพ็กเกจตรวจสุขภาพสำหรับบุคคลนี้ กรุณาตรวจสอบวันเกิดหรืออายุ", "error");
      return false;
    }
    if (!ready) {
      setStatus("โหลดแพ็กเกจไม่ทันเวลา กรุณากดปุ่ม 'ถัดไป' ด้วยตนเอง", "warn");
      return false;
    }
    if (state.settings.autoAdvanceStep1And2) {
      await sleep(300);
      ready.click();
      setStatus("ผ่านขั้นตอนแพ็กเกจแล้ว • กำลังไปหน้าเลือกสถานพยาบาลและวันนัด...", "info");
      return true;
    }
    setStatus("แพ็กเกจพร้อมแล้ว • กดปุ่ม 'ถัดไป' เพื่อเลือกสถานที่และวันนัด", "ok");
    return true;
  }

  async function handleStep2LocationAndDate(person) {
    const locType = person.locationType || state.settings.locationType || "hospital";
    const prov = person.province || state.settings.province || "ขอนแก่น";
    const dist = person.district || state.settings.district || "น้ำพอง";
    const hosp = person.hospital || state.settings.hospital || "โรงพยาบาลน้ำพอง";
    const apptDate = person.appointmentDate || state.settings.appointmentDate || "2027-01-04";

    setStatus(`ขั้นตอนที่ 2: กำลังเลือก ${locType === "pcu" ? "รพ.สต." : "โรงพยาบาล"} • ${hosp}...`, "info");

    // 1. Hospital category card (โรงพยาบาล vs รพ.สต.)
    await selectLocationTypeCard(locType);

    // 2. Province -> District -> Hospital Autocompletes
    const provOk = await selectMuiAutocomplete("เลือกจังหวัด", prov);
    if (!provOk) {
      setStatus(`เลือกจังหวัด "${prov}" ไม่สำเร็จ กรุณาเลือกด้วยตนเอง`, "warn");
      return false;
    }
    const distOk = await selectMuiAutocomplete("เลือกอำเภอ", dist);
    if (!distOk) {
      setStatus(`เลือกอำเภอ "${dist}" ไม่สำเร็จ กรุณาเลือกด้วยตนเอง`, "warn");
      return false;
    }
    const hospOk = await selectMuiAutocomplete("ค้นหาชื่อสถานพยาบาล", hosp);
    if (!hospOk) {
      setStatus(`เลือกสถานพยาบาล "${hosp}" ไม่สำเร็จ กรุณาเลือกด้วยตนเอง`, "warn");
      return false;
    }

    // 3. Appointment Date on Jan–Mar 2570 calendar
    setStatus(`กำลังเลือกวันนัดหมาย ${P.formatThaiDateShort(apptDate)}...`, "info");
    const dateRes = await selectCalendarAppointmentDate(apptDate);
    if (!dateRes.ok) {
      setStatus(dateRes.reason, "warn");
      return false;
    }

    // 4. Advance to Step 3 (Confirm)
    await sleep(250);
    const nextBtn = findPageButtons("ถัดไป")[0];
    if (nextBtn && !nextBtn.disabled && state.settings.autoAdvanceStep1And2) {
      nextBtn.click();
      setStatus("เลือกสถานที่และวันนัดสำเร็จ • กำลังไปหน้าตรวจสอบและยืนยัน...", "info");
      return true;
    }
    setStatus("เลือกสถานที่และวันนัดเรียบร้อยแล้ว • กรุณาตรวจสอบแล้วกด 'ถัดไป'", "ok");
    return true;
  }

  async function runAutoFillForCurrent() {
    if (state.busy) return;
    const person = getCurrentPerson();
    if (!person) {
      setStatus("ยังไม่มีรายชื่อในคิว กรุณานำเข้าไฟล์ Excel หรือ CSV ก่อนครับ", "warn");
      return;
    }
    state.busy = true;
    updateActionButtons();
    try {
      const path = location.pathname;
      if (path === "/patient-registration") {
        const ok = await fillStep0PatientForm(person);
        if (!ok || !state.settings.autoAdvanceStep1And2) return;
        // Wait for SPA route transition to /staff/patient-registration
        const onStep1 = await waitFor(() => location.pathname.startsWith("/staff/patient-registration"), 5000);
        if (!onStep1) return;
        await sleep(300);
      }

      if (
        location.pathname === "/staff/patient-registration" ||
        location.pathname === "/staff/patient-registration/package"
      ) {
        const ok1 = await handleStep1Package();
        if (!ok1 || !state.settings.autoAdvanceStep1And2) return;
        const onStep2 = await waitFor(() => location.pathname === "/staff/patient-registration/select-location", 6000);
        if (!onStep2) return;
        await sleep(350);
      }

      if (location.pathname === "/staff/patient-registration/select-location") {
        const ok2 = await handleStep2LocationAndDate(person);
        if (!ok2 || !state.settings.autoAdvanceStep1And2) return;
        const onStep3 = await waitFor(() => location.pathname === "/staff/patient-registration/confirm", 6000);
        if (!onStep3) return;
        await sleep(250);
      }

      if (location.pathname === "/staff/patient-registration/confirm") {
        setStatus(
          `✅ พร้อมยืนยันสำหรับ ${person.fullName} — กรุณาตรวจสอบข้อมูลแล้วกดปุ่ม "ลงทะเบียน" สีน้ำเงินด้วยตนเอง`,
          "ok"
        );
      } else if (
        location.pathname !== "/patient-registration" &&
        !location.pathname.startsWith("/staff/patient-registration")
      ) {
        setStatus('กรุณากดปุ่ม "ไปหน้าลงทะเบียน" เพื่อเปิดหน้า /patient-registration ก่อนครับ', "warn");
      }
    } finally {
      state.busy = false;
      updateActionButtons();
    }
  }

  // ---- Detect Registration Success Dialog & Auto-Advance Queue ----
  function checkRegistrationSuccessDialog() {
    if (location.pathname !== "/staff/patient-registration/confirm") return;
    const dialog = Array.from(document.querySelectorAll('[role="dialog"]')).find(
      (d) => !rootEl?.contains(d) && isVisible(d) && (d.textContent || "").includes("ลงทะเบียนสำเร็จ")
    );
    if (!dialog) return;

    const person = getCurrentPerson();
    if (!person) return;
    const key = `${person.id}_${state.currentIndex}`;
    if (state.lastSuccessHandledKey === key) return;
    state.lastSuccessHandledKey = key;

    person.status = "registered";
    person.registeredDate = person.appointmentDate || state.settings.appointmentDate;
    const nextIdx = findNextPendingIndex(state.currentIndex);
    if (nextIdx >= 0) {
      state.currentIndex = nextIdx;
      const nextPerson = state.queue[nextIdx];
      setStatus(
        `🎉 บันทึก "${person.fullName}" สำเร็จ! เลื่อนไปคิวถัดไป: ${nextPerson.fullName} (กด "ไปหน้าลงทะเบียน" เพื่อกรอกต่อ)`,
        "ok"
      );
    } else {
      setStatus(`🎉 บันทึก "${person.fullName}" สำเร็จ! ครบทุกรายชื่อในคิวแล้ว`, "ok");
    }
    saveState();
    renderQueueSection();

    if (state.settings.autoJumpNextAfterSuccess && nextIdx >= 0) {
      setTimeout(() => {
        window.location.href = "/patient-registration";
      }, 1600);
    }
  }

  // ---- NHSO / macOS Smart Card Reader + Instant ID Card Text Paste ----
  function setSmartCardDrawerOpen(open) {
    const box = rootEl && rootEl.querySelector("#nph-smartcard-box");
    if (!box) return;
    box.style.display = open ? "flex" : "none";
  }

  function updateSmartCardBadge(text, tone) {
    const badge = rootEl && rootEl.querySelector("#nph-sc-agent-badge");
    if (!badge) return;
    badge.textContent = text;
    badge.className = "nph-sc-badge" + (tone ? ` ${tone}` : "");
  }

  function upsertCardPersonInQueue(person) {
    const existingIdx = person.cid ? state.queue.findIndex((q) => P.cleanCid(q.cid) === P.cleanCid(person.cid)) : -1;
    if (existingIdx >= 0) {
      state.queue[existingIdx] = { ...state.queue[existingIdx], ...person, status: "pending" };
      state.currentIndex = existingIdx;
    } else {
      state.queue.unshift(person);
      state.currentIndex = 0;
    }
    saveState();
    renderQueueSection();
  }

  async function applyCardPerson(person, mode) {
    upsertCardPersonInQueue(person);
    if (mode === "queue") {
      setStatus(`➕ เพิ่ม "${person.fullName || person.cid}" เข้าคิวแล้ว (ทั้งหมด ${state.queue.length} คน)`, "ok");
      return;
    }
    if (location.pathname === "/patient-registration") {
      setSmartCardDrawerOpen(false);
      await fillStep0PatientForm(person);
      setStatus(
        `💳 กรอกข้อมูลบัตรสำเร็จ: ${person.fullName || person.cid}` +
          (person.phone ? "" : " — กรุณากรอกเบอร์โทร 10 หลักแล้วกดถัดไป"),
        "ok"
      );
    } else {
      setStatus(
        `💳 อ่านข้อมูล "${person.fullName || person.cid}" เข้าคิวแล้ว — กด "ไปหน้าลงทะเบียน" แล้วกด "▶ กรอกข้อมูลคนนี้" ได้เลยครับ`,
        "ok"
      );
    }
  }

  function checkSmartCardAgentStatus() {
    if (!isRuntimeAlive() || !chrome.runtime.sendMessage) {
      updateSmartCardBadge("⚠️ กรุณารีเฟรชหน้านี้ 1 ครั้ง", "warn");
      return;
    }
    try {
      chrome.runtime.sendMessage({ type: "NPH_CHECK_SMARTCARD_AGENT" }, (resp) => {
        const lastErr = isRuntimeAlive() ? chrome.runtime.lastError : null;
        if (lastErr || !resp || !resp.running) {
          updateSmartCardBadge("🟡 ยังไม่เปิดโปรแกรมอ่านบัตร (พอร์ต 8189)", "warn");
          return;
        }
        if (resp.cardPresent) {
          updateSmartCardBadge("🟢 พบเครื่องอ่าน + เสียบบัตรพร้อมอ่าน", "ok");
        } else if (resp.readers && resp.readers.length > 0) {
          updateSmartCardBadge(`🟢 เชื่อมเครื่องอ่านแล้ว (${resp.readers[0]}) • รอเสียบบัตร`, "info");
        } else {
          updateSmartCardBadge("🟢 เปิดโปรแกรมอ่านบัตรแล้ว • กรุณาเสียบเครื่องอ่าน USB", "info");
        }
      });
    } catch (_) {}
  }

  async function readFromNhsoSmartCard(openDrawerOnClick = true) {
    if (openDrawerOnClick) setSmartCardDrawerOpen(true);
    if (!isRuntimeAlive() || !chrome.runtime.sendMessage) {
      updateSmartCardBadge("⚠️ กรุณารีเฟรชหน้านี้ 1 ครั้ง", "warn");
      setStatus("ส่วนขยายเพิ่งถูกอัปเดต กรุณารีเฟรชหน้านี้ 1 ครั้งแล้วกดอ่านบัตรอีกครั้งครับ", "warn");
      return;
    }
    updateSmartCardBadge("⏳ กำลังเชื่อมต่อเครื่องอ่านบัตร (พอร์ต 8189)...", "info");
    setStatus("กำลังอ่านข้อมูลจากเครื่องอ่านบัตรประชาชน (พอร์ต 8189)...", "info");
    try {
      chrome.runtime.sendMessage(
        { type: "NPH_READ_SMARTCARD", url: state.settings.smartcardUrl },
        async (resp) => {
          const lastErr = isRuntimeAlive() ? chrome.runtime.lastError : null;
          if (lastErr || !resp || !resp.ok) {
            const agentRunning = Boolean(resp && resp.agentRunning);
            updateSmartCardBadge(
              agentRunning ? "🟢 โปรแกรมอ่านบัตรพร้อม • รอเสียบเครื่องอ่าน/บัตร" : "🟡 ยังไม่พบโปรแกรมอ่านบัตร (ใช้วางข้อความด้านล่างได้)",
              agentRunning ? "info" : "warn"
            );
            setStatus(
              (resp && resp.error) ||
                "ยังไม่พบโปรแกรมอ่านบัตรพอร์ต 8189 — วางข้อความจากรูปบัตรด้านล่างเพื่อกรอกทันทีได้เลยครับ",
              agentRunning ? "warn" : "info"
            );
            return;
          }
          const parsed = P.parseNhsoSmartCardPayload(resp.data);
          if (!parsed) {
            updateSmartCardBadge("⚠️ อ่านข้อมูลจากชิปบัตรไม่ครบ", "warn");
            setStatus("อ่านข้อมูลบัตรไม่ครบ (กรุณาเสียบบัตรประชาชนให้แน่นแล้วลองใหม่)", "warn");
            return;
          }
          updateSmartCardBadge("🟢 อ่านบัตรจากเครื่องอ่าน USB สำเร็จ", "ok");
          const person = {
            id: `usb_${Date.now()}_${parsed.cid.slice(-4)}`,
            ...parsed,
            fullName: `${parsed.prefix}${parsed.firstName} ${parsed.lastName}`.trim(),
            locationType: state.settings.locationType || "hospital",
            province: state.settings.province || "ขอนแก่น",
            district: state.settings.district || "น้ำพอง",
            hospital: state.settings.hospital || "โรงพยาบาลน้ำพอง",
            appointmentDate: state.settings.appointmentDate || "2027-01-04",
            department: "เครื่องอ่านบัตรประชาชน",
            note: "อ่านจากชิปบัตรประชาชน",
            issues: parsed.phone ? [] : ["กรุณากรอกเบอร์โทร 10 หลัก"],
            status: "pending",
          };
          await applyCardPerson(person, "fill");
        }
      );
    } catch (_) {
      setStatus("ส่วนขยายเพิ่งถูกอัปเดต กรุณารีเฟรชหน้านี้ 1 ครั้งแล้วลองใหม่ครับ", "warn");
    }
  }

  async function handleIdCardTextPaste(mode) {
    const ta = rootEl && rootEl.querySelector("#nph-idpaste-input");
    const raw = ta ? ta.value : "";
    const parsed = P.parseThaiIdCardFreeText(raw, state.settings);
    if (!parsed.ok) {
      setStatus(parsed.error, "warn");
      return;
    }
    if (ta) ta.value = "";
    await applyCardPerson(parsed, mode);
  }

  // ---- Doctor Assist Registered Patient Fetcher & Excel Export ----
  function readSameOriginStorageEntries() {
    const entries = [];
    if (location.origin !== "https://doctor-assist.moph.go.th") return entries;
    const readStore = (store, sourceName) => {
      try {
        if (!store) return;
        for (let i = 0; i < store.length; i++) {
          try {
            const key = store.key(i);
            if (!key) continue;
            entries.push({ source: sourceName, key, value: store.getItem(key) });
          } catch (_) {}
        }
      } catch (_) {}
    };
    readStore(window.sessionStorage, "sessionStorage");
    readStore(window.localStorage, "localStorage");
    try {
      const rawCookie = document.cookie || "";
      for (const part of rawCookie.split(";")) {
        const eq = part.indexOf("=");
        if (eq <= 0) continue;
        const key = part.slice(0, eq).trim();
        let value = part.slice(eq + 1).trim();
        try {
          value = decodeURIComponent(value);
        } catch (_) {}
        if (key && value) entries.push({ source: "cookie", key, value });
      }
    } catch (_) {}
    return entries;
  }

  function readPageCsrfToken() {
    try {
      const meta =
        document.querySelector('meta[name="csrf-token"]')?.getAttribute("content") ||
        document.querySelector('meta[name="xsrf-token"]')?.getAttribute("content") ||
        "";
      return P.extractCsrfToken(document.cookie || "", meta);
    } catch (_) {
      return "";
    }
  }

  function detectSoftAuthStatus(json) {
    if (!json || typeof json !== "object") return 0;
    const hasData =
      Array.isArray(json.result?.items) ||
      Array.isArray(json.result?.months) ||
      Array.isArray(json.result) ||
      Array.isArray(json.data?.items) ||
      Array.isArray(json.data);
    if (hasData) return 0;
    const code = Number(json.status || json.statusCode || json.code || 0);
    if (code === 401 || code === 403) return code;
    return 0;
  }

  async function apiFetchJson(path, options = {}) {
    const csrfToken = readPageCsrfToken();

    const executeAttempt = async (bearerToken) => {
      const { url, init } = P.buildSameOriginFetchInit(
        path,
        options,
        { csrfToken, bearerToken },
        location.origin
      );
      const resp = await fetch(url, init);
      const text = await resp.text();
      let parsed = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch (_) {
          parsed = null;
        }
      }
      const softAuth = resp.ok ? detectSoftAuthStatus(parsed) : 0;
      const effectiveStatus = softAuth || resp.status;
      return { resp, text, parsed, effectiveStatus };
    };

    const triedTokens = new Set();
    const initialToken = lastGoodBearerToken || null;
    triedTokens.add(initialToken);

    let outcome = await executeAttempt(initialToken);

    // If initial request gets HTTP 401, retry with legitimate same-origin session credentials (cookie-only or active Bearer token)
    if (outcome.effectiveStatus === 401) {
      lastGoodBearerToken = null;
      const fallbackQueue = [];
      if (initialToken !== null) fallbackQueue.push(null);
      const candidates = P.extractTokenCandidatesFromEntries(readSameOriginStorageEntries());
      for (const cand of candidates) {
        if (cand.token && !triedTokens.has(cand.token)) {
          fallbackQueue.push(cand.token);
        }
      }

      for (const nextToken of fallbackQueue) {
        if (triedTokens.has(nextToken)) continue;
        triedTokens.add(nextToken);
        outcome = await executeAttempt(nextToken);
        if (outcome.effectiveStatus !== 401) {
          if (outcome.resp.ok && !detectSoftAuthStatus(outcome.parsed) && nextToken) {
            lastGoodBearerToken = nextToken;
          }
          break;
        }
      }
    }

    if (outcome.effectiveStatus === 401 || outcome.effectiveStatus === 403) {
      const detail = P.sanitizeApiErrorText(outcome.text);
      const err = new Error(P.formatApiAuthError(outcome.effectiveStatus, path, detail));
      err.status = outcome.effectiveStatus;
      throw err;
    }

    if (!outcome.resp.ok) {
      const detail = P.sanitizeApiErrorText(outcome.text);
      const err = new Error(
        `เซิร์ฟเวอร์ Doctor Assist ตอบกลับสถานะ HTTP ${outcome.resp.status}${detail ? ` (${detail})` : ""}`
      );
      err.status = outcome.resp.status;
      if (outcome.resp.status === 429) {
        err.retryAfterSec = P.parseRetryAfterSeconds(outcome.resp.headers?.get("Retry-After"), 15);
      }
      throw err;
    }

    if (!outcome.text) return {};
    if (outcome.parsed !== null) return outcome.parsed;
    const err = new Error("ไม่สามารถอ่านข้อมูล JSON จากระบบได้ (อาจถูกเปลี่ยนเส้นทางไปหน้าเข้าสู่ระบบ กรุณารีเฟรชหน้าเว็บแล้วลองใหม่)");
    err.status = outcome.resp.status;
    throw err;
  }

  async function apiFetchWithRateLimitRetry(path, options, getProgressText) {
    const backoffSecs = [15, 30];
    for (let attempt = 0; attempt <= backoffSecs.length; attempt++) {
      try {
        return await apiFetchJson(path, options);
      } catch (err) {
        if (err && err.status === 429 && attempt < backoffSecs.length) {
          const waitSec = err.retryAfterSec || backoffSecs[attempt];
          for (let s = waitSec; s > 0; s--) {
            const extra = typeof getProgressText === "function" ? getProgressText() : "";
            setStatus(
              `⏳ เซิร์ฟเวอร์จำกัดความถี่ชั่วคราว (HTTP 429) กำลังรอ ${s} วินาทีก่อนดึงต่ออัตโนมัติ${extra ? ` • ${extra}` : ""}...`,
              "warn"
            );
            await sleep(1000);
          }
          continue;
        }
        throw err;
      }
    }
  }

  async function fetchRegisteredPatients() {
    if (state.busy) return;
    state.busy = true;
    updateActionButtons();

    const byUid = new Map();
    const gotCountByDate = new Map();
    const completedDates = new Set();

    const ingestItems = (items, fallbackDate) => {
      let added = 0;
      for (const it of items || []) {
        const dt = String(it.appointment_date || fallbackDate || "").slice(0, 10);
        const uid = String(it.uid || `${it.cid || ""}_${it.appointment_no || ""}_${dt}`);
        if (!byUid.has(uid)) {
          byUid.set(uid, {
            ...it,
            _fetched_date: dt,
          });
          if (dt) gotCountByDate.set(dt, (gotCountByDate.get(dt) || 0) + 1);
          added++;
        }
      }
      return added;
    };

    const syncRegistryLive = () => {
      const list = Array.from(byUid.values()).sort((a, b) => {
        const da = String(a.appointment_date || a._fetched_date || "");
        const db = String(b.appointment_date || b._fetched_date || "");
        if (da !== db) return da.localeCompare(db);
        return String(a.appointment_no || "").localeCompare(String(b.appointment_no || ""));
      });
      state.registry = list;
      renderRegistrySection();
      return list;
    };

    const canResumePartial =
      state.registryMode === "all" &&
      state.partialFetchedAt > 0 &&
      Date.now() - state.partialFetchedAt < 5 * 60 * 1000 &&
      state.registry.length > 0 &&
      Array.isArray(state.partialFetchedDates) &&
      state.partialFetchedDates.length > 0;
    if (canResumePartial) {
      ingestItems(state.registry, "");
      for (const d of state.partialFetchedDates) completedDates.add(d);
    }

    let totalActiveDays = 0;
    try {
      setStatus("กำลังดึงปฏิทินและยอดลงทะเบียนตรวจสุขภาพจาก Doctor Assist...", "info");

      // 1. Fetch calendar summary (GET /doctor_assist_api/v1/doctor/checkup-calendar)
      const calDays = [];
      try {
        const calJson = await apiFetchWithRateLimitRetry(
          "/doctor_assist_api/v1/doctor/checkup-calendar",
          { method: "GET" },
          () => "กำลังโหลดปฏิทิน"
        );
        const months = calJson?.result?.months || [];
        for (const mon of months) {
          for (const d of mon.days || []) {
            calDays.push({
              date: d.date || "",
              count: Number(d.count || 0),
              limit: Number(d.limit || 0),
              density: d.density || "",
              closed: Boolean(d.closed),
              holiday: d.holiday || "",
            });
          }
        }
      } catch (e) {
        if (e && e.status === 401) throw e;
        if (e && e.status === 429) throw e;
        console.warn("[NPH] checkup-calendar HTTP", (e && e.status) || "error");
      }
      state.calendarDays = calDays;

      if (state.registryMode === "range") {
        state.partialFetchedDates = [];
        state.partialFetchedAt = 0;
        const qs = new URLSearchParams({
          search: "",
          start_date: state.registryStartDate || "2027-01-04",
          end_date: state.registryEndDate || "2027-03-31",
        });
        setStatus(`กำลังดึงรายชื่อช่วงวันที่ ${state.registryStartDate} ถึง ${state.registryEndDate}...`, "info");
        const res = await apiFetchWithRateLimitRetry(
          `/doctor_assist_api/v1/doctor/checkup-appointments?${qs.toString()}`,
          { method: "POST", body: "{}" }
        );
        ingestItems(P.extractRegistryItemsFromPayload(res), res?.result?.date || "");
      } else {
        const activeDates = calDays.filter((d) => d.count > 0 && d.date);
        totalActiveDays = activeDates.length;

        if (activeDates.length > 0) {
          // 2A. Try efficient monthly range queries FIRST (3 calls instead of 59 calls — avoids HTTP 429!)
          const monthGroups = P.groupActiveDatesByMonth(activeDates);
          let rangeSupported = true;
          if (!canResumePartial) {
            for (let mIdx = 0; mIdx < monthGroups.length && rangeSupported; mIdx++) {
              const mg = monthGroups[mIdx];
              setStatus(
                `กำลังดึงรายชื่อรายเดือน (${mIdx + 1}/${monthGroups.length} • ${mg.ym})...`,
                "info"
              );
              const qs = new URLSearchParams({
                search: "",
                start_date: mg.startDate,
                end_date: mg.endDate,
              });
              const res = await apiFetchWithRateLimitRetry(
                `/doctor_assist_api/v1/doctor/checkup-appointments?${qs.toString()}`,
                { method: "POST", body: "{}" },
                () => `ได้แล้ว ${byUid.size.toLocaleString()} คน`
              );
              const items = P.extractRegistryItemsFromPayload(res);
              ingestItems(items, "");
              syncRegistryLive();

              let matchedDaysInMonth = 0;
              for (const d of mg.days) {
                if ((gotCountByDate.get(d.date) || 0) >= d.count) {
                  completedDates.add(d.date);
                  matchedDaysInMonth++;
                }
              }
              if (matchedDaysInMonth === 0 && mg.days.length > 1) {
                rangeSupported = false;
              } else if (mIdx + 1 < monthGroups.length) {
                await sleep(350);
              }
            }
          }

          // 2B. Gently fetch only remaining days not yet complete (with polite pacing + 429 backoff)
          const remainingDates = activeDates.filter((d) => !completedDates.has(d.date));
          for (let i = 0; i < remainingDates.length; i++) {
            const day = remainingDates[i];
            const doneDaysCount = activeDates.length - remainingDates.length + i;
            setStatus(
              `กำลังดึงรายชื่อทั้งหมด (${doneDaysCount + 1}/${activeDates.length} วัน • ${P.formatThaiDateShort(day.date)} • ได้แล้ว ${byUid.size.toLocaleString()} คน)...`,
              "info"
            );
            const qs = new URLSearchParams({ date: day.date, search: "" });
            const res = await apiFetchWithRateLimitRetry(
              `/doctor_assist_api/v1/doctor/checkup-appointments?${qs.toString()}`,
              { method: "POST", body: "{}" },
              () => `ได้แล้ว ${byUid.size.toLocaleString()} คน (${doneDaysCount}/${activeDates.length} วัน)`
            );
            ingestItems(P.extractRegistryItemsFromPayload(res), day.date);
            completedDates.add(day.date);

            if ((i + 1) % 5 === 0 || i + 1 === remainingDates.length) {
              syncRegistryLive();
            }
            if (i + 1 < remainingDates.length) {
              await sleep((i + 1) % 25 === 0 ? 3000 : 600);
            }
          }
        } else {
          const qs = new URLSearchParams({ search: "", start_date: "2027-01-01", end_date: "2027-03-31" });
          const res = await apiFetchWithRateLimitRetry(
            `/doctor_assist_api/v1/doctor/checkup-appointments?${qs.toString()}`,
            { method: "POST", body: "{}" }
          );
          ingestItems(P.extractRegistryItemsFromPayload(res), res?.result?.date || "");
          if (byUid.size === 0) {
            await sleep(450);
            const resAll = await apiFetchWithRateLimitRetry(
              "/doctor_assist_api/v1/doctor/checkup-appointments?search=",
              { method: "POST", body: "{}" }
            );
            ingestItems(P.extractRegistryItemsFromPayload(resAll), resAll?.result?.date || "");
          }
        }
      }

      state.partialFetchedDates = [];
      state.partialFetchedAt = 0;
      const list = syncRegistryLive();
      setStatus(`✅ ดึงรายชื่อผู้ลงทะเบียนตรวจสุขภาพสำเร็จทั้งหมด ${list.length.toLocaleString()} คน`, "ok");
    } catch (err) {
      if (byUid.size > 0) {
        const partialList = syncRegistryLive();
        if (err && err.status === 429) {
          state.partialFetchedDates = Array.from(completedDates);
          state.partialFetchedAt = Date.now();
          setStatus(
            `⚠️ ดึงมาได้แล้ว ${partialList.length.toLocaleString()} คน (${completedDates.size}/${totalActiveDays || completedDates.size} วัน) — เซิร์ฟเวอร์จำกัดความถี่ชั่วคราว (HTTP 429) ส่งออกไฟล์ได้เลย หรือรอ 1 นาทีแล้วกด "ดึงรายชื่อทั้งหมด" เพื่อดึงต่อจากจุดเดิม`,
            "warn"
          );
        } else {
          setStatus(
            `⚠️ ดึงมาได้แล้ว ${partialList.length.toLocaleString()} คน แต่หยุดกลางคัน: ${(err && err.message) || "เกิดข้อผิดพลาด"}`,
            "warn"
          );
        }
      } else {
        setStatus(err && err.message ? err.message : "ดึงรายชื่อไม่สำเร็จ กรุณาตรวจสอบว่าล็อกอินบัญชีเจ้าหน้าที่แล้ว", "error");
      }
    } finally {
      state.busy = false;
      updateActionButtons();
    }
  }

  function buildRegistryExportRows() {
    const header = [
      "ลำดับ",
      "วันที่นัดตรวจ",
      "วันที่นัด (ไทย)",
      "ช่วงเวลา",
      "เลขนัด",
      "คำนำหน้า",
      "ชื่อ",
      "นามสกุล",
      "ชื่อ-นามสกุล",
      "เลขบัตรประชาชน",
      "HN",
      "เพศ",
      "อายุ (ปี)",
      "เบอร์โทรศัพท์",
      "สิทธิการรักษา",
      "แพ็กเกจตรวจสุขภาพ",
      "จำนวนรายการตรวจ",
      "สถานะนัด/ตรวจ",
      "UID",
    ];
    const rows = [header];
    state.registry.forEach((it, idx) => {
      const apptIso = it.appointment_date || it._fetched_date || "";
      const fullName = `${it.prefix || ""}${it.first_name || ""} ${it.last_name || ""}`.trim();
      const statusText =
        it.status === "Registered"
          ? it.status_th || "ยังไม่ได้ยืนยันนัดหมาย"
          : it.exam_status_th || it.queue_status_th || it.status_th || it.status || "-";
      rows.push([
        idx + 1,
        apptIso,
        P.formatThaiDateShort(apptIso),
        it.slot?.label || "",
        it.appointment_no || "",
        it.prefix || "",
        it.first_name || "",
        it.last_name || "",
        fullName,
        String(it.cid || ""),
        String(it.hn || ""),
        it.gender || "",
        it.age != null ? Number(it.age) : "",
        String(it.phone || ""),
        it.rights || it.inscl || "",
        it.package?.name || "",
        it.package?.item_count != null ? Number(it.package.item_count) : "",
        statusText,
        String(it.uid || ""),
      ]);
    });
    return rows;
  }

  function triggerBlobDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(url);
    }, 1000);
  }

  function exportRegistryXlsx() {
    if (!state.registry.length) {
      setStatus("ยังไม่มีข้อมูลรายชื่อให้ส่งออก กรุณากด 'ดึงรายชื่อทั้งหมด' ก่อนครับ", "warn");
      return;
    }
    const sheets = [
      {
        name: "รายชื่อผู้ลงทะเบียน",
        rows: buildRegistryExportRows(),
      },
    ];

    if (state.calendarDays.length > 0) {
      const calRows = [["วันที่", "วันที่ (ไทย)", "ลงทะเบียนแล้ว (คน)", "โควต้าสูงสุด", "คงเหลือ", "ความหนาแน่น", "สถานะ/วันหยุด"]];
      for (const d of state.calendarDays) {
        if (!d.date) continue;
        calRows.push([
          d.date,
          P.formatThaiDateShort(d.date),
          d.count,
          d.limit,
          Math.max(0, d.limit - d.count),
          d.density,
          d.holiday || (d.closed ? "ปิดรับนัด" : "เปิดรับนัด"),
        ]);
      }
      sheets.push({ name: "สรุปโควต้ารายวัน", rows: calRows });
    }

    if (state.queue.length > 0) {
      const statusMap = {
        pending: "รอดำเนินการ",
        filled: "กรอกฟอร์มแล้ว",
        registered: "ลงทะเบียนสำเร็จ (ผ่านส่วนขยาย)",
        already_in_system: "มีรายชื่อในระบบแล้ว",
        warning: "ข้อมูลไม่ครบ/ต้องตรวจสอบ",
      };
      const qRows = [["ลำดับ", "แผนก", "ชื่อ-นามสกุล", "เลขบัตรประชาชน", "วันเกิด (พ.ศ.)", "เบอร์โทร", "วันนัดเป้าหมาย", "สถานะ", "เลขนัดในระบบ", "หมายเหตุ/ปัญหา"]];
      state.queue.forEach((q, idx) => {
        qRows.push([
          idx + 1,
          q.department || "",
          q.fullName || "",
          q.cid || "",
          q.birthYearBE ? `${q.birthDay}/${q.birthMonth}/${q.birthYearBE}` : "",
          q.phone || "",
          q.appointmentDate || "",
          statusMap[q.status] || q.status,
          q.registeredAppointmentNo || "",
          (q.issues || []).join("; ") || q.note || "",
        ]);
      });
      sheets.push({ name: "เทียบคิว_Excel", rows: qRows });
    }

    const today = new Date().toISOString().slice(0, 10);
    const blob = Xlsx.buildXlsxBlob(sheets);
    triggerBlobDownload(blob, `doctor_assist_namphong_${today}.xlsx`);
    setStatus(`📥 ส่งออกไฟล์ Excel (.xlsx) สำเร็จ (${state.registry.length.toLocaleString()} รายชื่อ)`, "ok");
  }

  function exportRegistryCsv() {
    if (!state.registry.length) {
      setStatus("ยังไม่มีข้อมูลรายชื่อให้ส่งออก กรุณากด 'ดึงรายชื่อทั้งหมด' ก่อนครับ", "warn");
      return;
    }
    const today = new Date().toISOString().slice(0, 10);
    const blob = Xlsx.buildCsvBlob(buildRegistryExportRows());
    triggerBlobDownload(blob, `doctor_assist_namphong_${today}.csv`);
    setStatus(`📄 ส่งออกไฟล์ CSV สำเร็จ (${state.registry.length.toLocaleString()} รายชื่อ)`, "ok");
  }

  function downloadNamphongTemplate() {
    const sheets = [
      {
        name: "รายชื่อลงทะเบียน",
        rows: [
          [
            "เลขบัตรประชาชน",
            "คำนำหน้า",
            "ชื่อ",
            "นามสกุล",
            "วันเดือนปีเกิด",
            "เบอร์โทรศัพท์",
            "ประเภทสถานพยาบาล",
            "จังหวัด",
            "อำเภอ",
            "สถานพยาบาล",
            "วันนัดหมาย",
            "แผนก",
          ],
          [
            "1100700000001",
            "นาย",
            "ตัวอย่าง",
            "น้ำพอง",
            "15/05/2525",
            "0812345678",
            "โรงพยาบาล",
            "ขอนแก่น",
            "น้ำพอง",
            "โรงพยาบาลน้ำพอง",
            "04/01/2570",
            "กลุ่มงานบริการปฐมภูมิ",
          ],
          [
            "1100700000002",
            "นางสาว",
            "สมหญิง",
            "ใจดี",
            "1988-09-20",
            "0898765432",
            "โรงพยาบาล",
            "ขอนแก่น",
            "น้ำพอง",
            "โรงพยาบาลน้ำพอง",
            "2027-01-05",
            "OPD",
          ],
        ],
      },
      {
        name: "คำแนะนำการใช้งาน",
        rows: [
          ["หัวข้อ", "รายละเอียด"],
          ["เลขบัตรประชาชน", "กรอกตัวเลข 13 หลัก (ไม่ต้องมีขีดก็ได้) ระบบจะตรวจสอบ Checksum ให้อัตโนมัติ"],
          ["คำนำหน้า", "รองรับ นาย, นาง, นางสาว (หรือ น.ส./นส.), เด็กชาย, เด็กหญิง หรือรวมในคอลัมน์ 'ชื่อ-นามสกุล' ได้"],
          ["วันเดือนปีเกิด", "รองรับทั้ง พ.ศ. (15/05/2525) และ ค.ศ. (1988-09-20) รวมถึงช่องวันที่ของ Excel"],
          ["เบอร์โทรศัพท์", "เบอร์มือถือ 10 หลักขึ้นต้นด้วย 0 (หากว่าง ระบบสามารถใช้เบอร์สำรองที่ตั้งค่าไว้ในส่วนขยายได้)"],
          ["สถานที่และวันนัดหมาย", "หากเว้นว่าง จะใช้ค่าเริ่มต้นของ รพ.น้ำพอง (โรงพยาบาล / ขอนแก่น / น้ำพอง / โรงพยาบาลน้ำพอง)"],
        ],
      },
    ];
    const blob = Xlsx.buildXlsxBlob(sheets);
    triggerBlobDownload(blob, "template_doctor_assist_namphong.xlsx");
    setStatus("ดาวน์โหลดแม่แบบ Excel รพ.น้ำพอง เรียบร้อยแล้ว", "ok");
  }

  function crossCheckNow() {
    if (!state.queue.length) {
      setStatus("ยังไม่มีคิว Excel ที่นำเข้า กรุณานำเข้าไฟล์ในแท็บ 'กรอกอัตโนมัติ' ก่อนเทียบครับ", "warn");
      return;
    }
    if (!state.registry.length) {
      setStatus("กรุณากด 'ดึงรายชื่อทั้งหมด' จากระบบก่อนเทียบครับ", "warn");
      return;
    }
    const res = P.crossCheckQueueWithRegistry(state.queue, state.registry);
    state.queue = res.items;
    const nextPending = findNextPendingIndex(-1);
    if (nextPending >= 0) state.currentIndex = nextPending;
    saveState();
    renderQueueSection();
    setStatus(
      `🔍 เทียบข้อมูลเสร็จสิ้น: พบลงทะเบียนในระบบแล้ว ${res.matchedCount} คน (ระบบข้ามให้อัตโนมัติ) • คงเหลือรอคิว ${state.queue.filter((x) => x.status !== "registered" && x.status !== "already_in_system").length} คน`,
      "ok"
    );
  }

  // ---- File Upload Handler ----
  async function handleFileImport(file) {
    if (!file) return;
    try {
      setStatus(`กำลังอ่านไฟล์ ${file.name}...`, "info");
      const ab = await file.arrayBuffer();
      const rawRows = await Xlsx.parseSpreadsheetArrayBuffer(ab, file.name);
      const mapped = P.mapSpreadsheetRowsToQueue(rawRows, state.settings);
      if (!mapped.ok) {
        setStatus(mapped.error, "error");
        return;
      }
      state.queue = mapped.items;
      state.currentIndex = 0;
      state.sourceFileName = file.name;
      state.lastSuccessHandledKey = "";
      saveState();
      renderQueueSection();
      const warnCount = state.queue.filter((x) => x.status === "warning").length;
      setStatus(
        `✅ นำเข้าสำเร็จ ${state.queue.length} รายชื่อจาก "${file.name}"` +
          (warnCount > 0 ? ` (พบข้อมูลต้องตรวจสอบ ${warnCount} รายชื่อ)` : " • พร้อมเริ่มกรอกทันที"),
        warnCount > 0 ? "warn" : "ok"
      );
    } catch (err) {
      setStatus(err && err.message ? err.message : "ไม่สามารถอ่านไฟล์ได้ กรุณาตรวจสอบว่าเป็นไฟล์ .xlsx หรือ .csv", "error");
    }
  }

  // ---- Render UI ----
  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function updateActionButtons() {
    if (!rootEl) return;
    rootEl.querySelectorAll("[data-busy-disable]").forEach((btn) => {
      btn.disabled = state.busy;
    });
  }

  function renderQueueSection() {
    if (!rootEl) return;
    const total = state.queue.length;
    const done = state.queue.filter((q) => q.status === "registered" || q.status === "already_in_system").length;
    const warn = state.queue.filter((q) => q.status === "warning").length;
    const pending = Math.max(0, total - done);

    const setText = (sel, val) => {
      const el = rootEl.querySelector(sel);
      if (el) el.textContent = String(val);
    };
    setText("#nph-fab-count", total ? `${done}/${total}` : "รพ.น้ำพอง");
    setText("#nph-kpi-total", total);
    setText("#nph-kpi-done", done);
    setText("#nph-kpi-pending", pending);
    setText("#nph-kpi-warn", warn);

    const curBox = rootEl.querySelector("#nph-current-box");
    const cur = getCurrentPerson();
    if (curBox) {
      if (!cur) {
        curBox.innerHTML = `<div style="font-size:12.5px;color:#64748b;text-align:center;padding:4px 0;">ยังไม่มีรายชื่อในคิว — นำเข้าไฟล์ Excel/CSV ด้านบนได้เลย</div>`;
      } else {
        const issuesHtml =
          cur.issues && cur.issues.length
            ? `<div style="margin-top:4px;font-size:11.5px;color:#b45309;font-weight:700;">⚠️ ${escapeHtml(cur.issues.join(" • "))}</div>`
            : "";
        curBox.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
            <span style="font-size:11.5px;font-weight:700;color:#047857;">คิวที่ ${state.currentIndex + 1} / ${total}${cur.department ? ` • ${escapeHtml(cur.department)}` : ""}</span>
            ${renderStatusPill(cur.status)}
          </div>
          <div class="nph-current-name">${escapeHtml(cur.fullName || "(ไม่ระบุชื่อ)")}</div>
          <div class="nph-current-meta">
            บัตรฯ: <strong>${escapeHtml(P.formatCid(cur.cid) || "-")}</strong> •
            เกิด: <strong>${cur.birthYearBE ? `${cur.birthDay}/${cur.birthMonth}/${cur.birthYearBE}` : "-"}</strong>
          </div>
          <div class="nph-current-meta">
            โทร: <strong>${escapeHtml(cur.phone || state.settings.fallbackPhone || "-")}</strong> •
            นัด: <strong>${escapeHtml(P.formatThaiDateShort(cur.appointmentDate || state.settings.appointmentDate))}</strong>
          </div>
          ${issuesHtml}
        `;
      }
    }

    const listEl = rootEl.querySelector("#nph-queue-list");
    if (listEl) {
      const q = state.queueSearch.trim().toLowerCase();
      const filtered = state.queue
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => {
          if (!q) return true;
          return `${item.fullName} ${item.cid} ${item.department} ${item.phone}`.toLowerCase().includes(q);
        });

      if (!filtered.length) {
        listEl.innerHTML = `<div style="font-size:12px;color:#94a3b8;text-align:center;padding:10px;">ไม่พบรายชื่อในคิว</div>`;
      } else {
        listEl.innerHTML = filtered
          .slice(0, 120)
          .map(
            ({ item, idx }) => `
            <div class="nph-queue-item ${idx === state.currentIndex ? "active" : ""}" data-q-idx="${idx}">
              <div class="nph-queue-item-main">
                <div class="nph-queue-item-name">${idx + 1}. ${escapeHtml(item.fullName || "(ไม่ระบุชื่อ)")}</div>
                <div class="nph-queue-item-sub">${escapeHtml(item.cid || "ไม่มีเลขบัตร")} • ${escapeHtml(item.department || item.hospital || "")}${item.registeredAppointmentNo ? ` • เลขนัด ${escapeHtml(item.registeredAppointmentNo)}` : ""}</div>
              </div>
              ${renderStatusPill(item.status)}
            </div>`
          )
          .join("");
      }
    }
  }

  function renderStatusPill(status) {
    const map = {
      pending: ["รอคิว", "nph-pill-pending"],
      filled: ["กรอกแล้ว", "nph-pill-filled"],
      registered: ["สำเร็จ ✓", "nph-pill-registered"],
      already_in_system: ["มีในระบบ", "nph-pill-already"],
      warning: ["ตรวจข้อมูล", "nph-pill-warning"],
    };
    const [label, cls] = map[status] || ["รอคิว", "nph-pill-pending"];
    return `<span class="nph-pill ${cls}">${label}</span>`;
  }

  function renderRegistrySection() {
    if (!rootEl) return;
    const list = state.registry || [];
    const unconfirmed = list.filter((x) => x.status === "Registered").length;
    const examined = list.filter((x) => x.exam_status === "examined" || x.exam_status === "recorded").length;
    const activeDays = (state.calendarDays || []).filter((d) => d.count > 0).length;

    const setText = (sel, val) => {
      const el = rootEl.querySelector(sel);
      if (el) el.textContent = String(val);
    };
    setText("#nph-reg-total", list.length);
    setText("#nph-reg-unconfirmed", unconfirmed);
    setText("#nph-reg-examined", examined);
    setText("#nph-reg-days", activeDays);

    const wrap = rootEl.querySelector("#nph-reg-list");
    if (!wrap) return;
    const q = state.registrySearch.trim().toLowerCase();
    const filtered = list.filter((it) => {
      if (!q) return true;
      return `${it.prefix || ""}${it.first_name || ""} ${it.last_name || ""} ${it.cid || ""} ${it.hn || ""} ${it.appointment_no || ""}`
        .toLowerCase()
        .includes(q);
    });

    if (!list.length) {
      wrap.innerHTML = `<div style="padding:14px;text-align:center;color:#94a3b8;font-size:12px;">กด "ดึงรายชื่อทั้งหมด" เพื่อโหลดรายชื่อผู้ลงทะเบียนจากระบบ Doctor Assist</div>`;
      return;
    }
    if (!filtered.length) {
      wrap.innerHTML = `<div style="padding:12px;text-align:center;color:#94a3b8;font-size:12px;">ไม่พบรายชื่อที่ตรงกับคำค้นหา</div>`;
      return;
    }

    wrap.innerHTML = filtered
      .slice(0, 100)
      .map((it, idx) => {
        const name = `${it.prefix || ""}${it.first_name || ""} ${it.last_name || ""}`.trim();
        const dt = P.formatThaiDateShort(it.appointment_date || it._fetched_date || "");
        const st = it.status === "Registered" ? it.status_th || "รอยืนยัน" : it.exam_status_th || it.status_th || "-";
        return `
          <div class="nph-reg-row">
            <div><strong>${idx + 1}. ${escapeHtml(name)}</strong> <span style="color:#64748b;">(${escapeHtml(it.gender || "-")} ${it.age ?? "-"} ปี)</span></div>
            <div style="color:#475569;font-size:11.5px;">
              บัตร: ${escapeHtml(it.cid || "-")} • นัด: ${escapeHtml(dt)} ${it.appointment_no ? `(${escapeHtml(it.appointment_no)})` : ""}
            </div>
            <div style="color:#065f46;font-size:11px;font-weight:700;">
              ${escapeHtml(it.package?.name || "-")} • ${escapeHtml(st)}
            </div>
          </div>`;
      })
      .join("");
  }

  function syncSettingsInputs() {
    if (!rootEl) return;
    const s = state.settings;
    const setVal = (id, val) => {
      const el = rootEl.querySelector(`#${id}`);
      if (el) el.value = val ?? "";
    };
    const setChk = (id, val) => {
      const el = rootEl.querySelector(`#${id}`);
      if (el) el.checked = Boolean(val);
    };
    setVal("nph-set-loctype", s.locationType);
    setVal("nph-set-province", s.province);
    setVal("nph-set-district", s.district);
    setVal("nph-set-hospital", s.hospital);
    setVal("nph-set-date", s.appointmentDate);
    setVal("nph-set-phone", s.fallbackPhone);
    setVal("nph-set-scurl", s.smartcardUrl);
    setChk("nph-set-autostep", s.autoAdvanceStep1And2);
    setChk("nph-set-autojump", s.autoJumpNextAfterSuccess);
  }

  function switchTab(tabName) {
    state.activeTab = tabName;
    saveState();
    rootEl.querySelectorAll(".nph-tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
    rootEl.querySelectorAll(".nph-tab-pane").forEach((p) => p.classList.toggle("active", p.dataset.pane === tabName));
  }

  function toggleCollapsed(forceVal) {
    state.collapsed = typeof forceVal === "boolean" ? forceVal : !state.collapsed;
    rootEl.classList.toggle("nph-collapsed", state.collapsed);
    syncPageDock();
    saveState();
  }

  function toggleSide() {
    state.side = state.side === "left" ? "right" : "left";
    syncPageDock();
    saveState();
  }

  function mountUi() {
    if (document.getElementById("nph-da-root")) return;
    rootEl = document.createElement("div");
    rootEl.id = "nph-da-root";
    if (state.collapsed) rootEl.classList.add("nph-collapsed");
    if (state.side === "left") rootEl.classList.add("nph-side-left");

    rootEl.innerHTML = `
      <button id="nph-da-fab" type="button" title="เปิดผู้ช่วย Doctor Assist รพ.น้ำพอง">
        <span>🏥 ผู้ช่วย Dr.Assist</span>
        <span id="nph-fab-count" class="nph-fab-badge">รพ.น้ำพอง</span>
      </button>

      <div id="nph-da-panel" role="complementary" aria-label="ผู้ช่วย Doctor Assist รพ.น้ำพอง">
        <div class="nph-header">
          <div>
            <div class="nph-header-title">🏥 ผู้ช่วย Doctor Assist รพ.น้ำพอง</div>
            <div class="nph-header-sub">กรอกอัตโนมัติ Excel/บัตรฯ • ดึงรายชื่อ &amp; ส่งออก .xlsx</div>
          </div>
          <div class="nph-header-actions">
            <button id="nph-btn-side" class="nph-icon-btn" type="button" title="สลับฝั่งซ้าย/ขวา">⇄</button>
            <button id="nph-btn-collapse" class="nph-icon-btn" type="button">ย่อ ▾</button>
          </div>
        </div>

        <div class="nph-tabs">
          <button class="nph-tab active" data-tab="autofill" type="button">📋 กรอกอัตโนมัติ</button>
          <button class="nph-tab" data-tab="export" type="button">📊 ดึงรายชื่อ/Excel</button>
          <button class="nph-tab" data-tab="settings" type="button">⚙️ ตั้งค่า</button>
        </div>

        <div class="nph-body">
          <div id="nph-status-bar" class="nph-status-bar">${escapeHtml(state.statusText)}</div>

          <!-- TAB 1: AUTO-FILL -->
          <div class="nph-tab-pane active" data-pane="autofill">
            <div id="nph-dropzone" class="nph-dropzone">
              <strong>📂 คลิกหรือลากไฟล์ Excel (.xlsx) / CSV มาวางที่นี่</strong>
              <small>รองรับวันเกิด พ.ศ./ค.ศ. • เลือกจังหวัด/อำเภอ/รพ.น้ำพอง ให้อัตโนมัติ</small>
              <input id="nph-file-input" type="file" accept=".xlsx,.csv,.txt" style="display:none;" />
            </div>

            <div class="nph-row">
              <button id="nph-btn-template" class="nph-btn nph-btn-outline nph-btn-sm" type="button">📥 โหลดแม่แบบ Excel</button>
              <button id="nph-btn-smartcard" class="nph-btn nph-btn-amber nph-btn-sm" type="button" data-busy-disable>💳 อ่านบัตรประชาชน</button>
            </div>

            <div id="nph-smartcard-box" class="nph-card nph-sc-drawer" style="display:none;">
              <div class="nph-card-title">
                <span>💳 อ่านบัตรประชาชน (2 วิธี)</span>
                <button id="nph-btn-sc-close" class="nph-btn nph-btn-ghost nph-btn-sm" type="button" style="padding:2px 8px;font-size:11px;">✕ ปิด</button>
              </div>
              <div id="nph-sc-agent-badge" class="nph-sc-badge info">กำลังตรวจสอบเครื่องอ่านบัตรพอร์ต 8189...</div>
              <button id="nph-btn-sc-retry" class="nph-btn nph-btn-amber nph-btn-sm" type="button" data-busy-disable>🔄 อ่านจากเครื่องอ่านบัตร USB อีกครั้ง</button>
              <div class="nph-sc-divider">หรือวางข้อความจากรูปบัตร / Gemini / LINE (ไม่ต้องใช้เครื่องอ่าน)</div>
              <textarea id="nph-idpaste-input" class="nph-textarea" rows="3" placeholder="วางข้อความจากบัตรประชาชน เช่น 1 1007 00000 00 1 นางสาว สมหญิง ใจดี เกิด 15 พ.ค. 2525 โทร 081-234-5678"></textarea>
              <div class="nph-row">
                <button id="nph-btn-idpaste-fill" class="nph-btn nph-btn-primary nph-btn-sm" type="button" style="flex:2;">✨ แยกข้อมูล &amp; กรอกทันที</button>
                <button id="nph-btn-idpaste-queue" class="nph-btn nph-btn-outline nph-btn-sm" type="button" style="flex:1;">➕ เข้าคิว</button>
              </div>
            </div>

            <div class="nph-kpi-grid">
              <div class="nph-kpi"><div id="nph-kpi-total" class="nph-kpi-val">0</div><div class="nph-kpi-lbl">ทั้งหมด</div></div>
              <div class="nph-kpi"><div id="nph-kpi-done" class="nph-kpi-val" style="color:#15803d;">0</div><div class="nph-kpi-lbl">สำเร็จแล้ว</div></div>
              <div class="nph-kpi"><div id="nph-kpi-pending" class="nph-kpi-val" style="color:#1d4ed8;">0</div><div class="nph-kpi-lbl">รอคิว</div></div>
              <div class="nph-kpi"><div id="nph-kpi-warn" class="nph-kpi-val" style="color:#b45309;">0</div><div class="nph-kpi-lbl">ตรวจข้อมูล</div></div>
            </div>

            <div id="nph-current-box" class="nph-current-box"></div>

            <div class="nph-row">
              <button id="nph-btn-fill" class="nph-btn nph-btn-primary" type="button" data-busy-disable style="flex:2;">▶ กรอกข้อมูลคนนี้</button>
              <button id="nph-btn-goto-reg" class="nph-btn nph-btn-blue nph-btn-sm" type="button" style="flex:1;">ไปหน้าลงทะเบียน</button>
            </div>

            <div class="nph-row">
              <button id="nph-btn-prev" class="nph-btn nph-btn-ghost nph-btn-sm" type="button">◀ ก่อนหน้า</button>
              <button id="nph-btn-mark-done" class="nph-btn nph-btn-outline nph-btn-sm" type="button">✓ ข้าม/ทำแล้ว</button>
              <button id="nph-btn-next" class="nph-btn nph-btn-ghost nph-btn-sm" type="button">ถัดไป ▶</button>
            </div>

            <div class="nph-card">
              <div class="nph-card-title">
                <span>คิวรายชื่อที่นำเข้า</span>
                <button id="nph-btn-clear-queue" class="nph-btn nph-btn-ghost nph-btn-sm" type="button" style="padding:3px 8px;font-size:11px;">ล้างคิว</button>
              </div>
              <input id="nph-queue-search" class="nph-input" type="text" placeholder="ค้นหาชื่อ / เลขบัตร / แผนก..." />
              <div id="nph-queue-list" class="nph-queue-list"></div>
            </div>
          </div>

          <!-- TAB 2: REGISTRY VIEW & EXPORT -->
          <div class="nph-tab-pane" data-pane="export">
            <div class="nph-card">
              <div class="nph-card-title"><span>ดึงรายชื่อผู้ลงทะเบียนตรวจสุขภาพ</span></div>
              <div class="nph-row">
                <select id="nph-reg-mode" class="nph-select">
                  <option value="all">ทั้งหมด (ทุกวันที่มีนัด ม.ค.–มี.ค. 2570)</option>
                  <option value="range">เลือกช่วงวันที่เอง</option>
                </select>
              </div>
              <div id="nph-reg-range-box" class="nph-row" style="display:none;">
                <div class="nph-field"><label>ตั้งแต่</label><input id="nph-reg-start" class="nph-input" type="date" value="2027-01-04" /></div>
                <div class="nph-field"><label>ถึงวันที่</label><input id="nph-reg-end" class="nph-input" type="date" value="2027-03-31" /></div>
              </div>
              <button id="nph-btn-fetch-reg" class="nph-btn nph-btn-primary" type="button" data-busy-disable>🔄 ดึงรายชื่อผู้ลงทะเบียนทั้งหมด</button>
              <div class="nph-row">
                <button id="nph-btn-export-xlsx" class="nph-btn nph-btn-blue nph-btn-sm" type="button">📥 ส่งออก Excel (.xlsx)</button>
                <button id="nph-btn-export-csv" class="nph-btn nph-btn-outline nph-btn-sm" type="button">📄 ส่งออก CSV</button>
              </div>
              <button id="nph-btn-crosscheck" class="nph-btn nph-btn-amber nph-btn-sm" type="button">🔍 เทียบกับคิว Excel (ตัดคนลงทะเบียนแล้วออก)</button>
            </div>

            <div class="nph-kpi-grid">
              <div class="nph-kpi"><div id="nph-reg-total" class="nph-kpi-val">0</div><div class="nph-kpi-lbl">ลงทะเบียน</div></div>
              <div class="nph-kpi"><div id="nph-reg-unconfirmed" class="nph-kpi-val" style="color:#b45309;">0</div><div class="nph-kpi-lbl">รอยืนยัน</div></div>
              <div class="nph-kpi"><div id="nph-reg-examined" class="nph-kpi-val" style="color:#15803d;">0</div><div class="nph-kpi-lbl">ตรวจแล้ว</div></div>
              <div class="nph-kpi"><div id="nph-reg-days" class="nph-kpi-val" style="color:#1d4ed8;">0</div><div class="nph-kpi-lbl">วันที่มีนัด</div></div>
            </div>

            <input id="nph-reg-search" class="nph-input" type="text" placeholder="ค้นหารายชื่อ / เลขบัตร / HN / เลขนัด..." />
            <div id="nph-reg-list" class="nph-reg-table-wrap"></div>
          </div>

          <!-- TAB 3: SETTINGS -->
          <div class="nph-tab-pane" data-pane="settings">
            <div class="nph-card">
              <div class="nph-card-title"><span>ค่าเริ่มต้น รพ.น้ำพอง (กรณีใน Excel ไม่ระบุ)</span></div>
              <div class="nph-field">
                <label>ประเภทสถานพยาบาล</label>
                <select id="nph-set-loctype" class="nph-select">
                  <option value="hospital">โรงพยาบาล (โรงพยาบาลน้ำพอง)</option>
                  <option value="pcu">รพ.สต. (โรงพยาบาลส่งเสริมสุขภาพตำบล)</option>
                </select>
              </div>
              <div class="nph-row">
                <div class="nph-field"><label>จังหวัด</label><input id="nph-set-province" class="nph-input" type="text" /></div>
                <div class="nph-field"><label>อำเภอ/เขต</label><input id="nph-set-district" class="nph-input" type="text" /></div>
              </div>
              <div class="nph-field"><label>ชื่อสถานพยาบาล</label><input id="nph-set-hospital" class="nph-input" type="text" /></div>
              <div class="nph-row">
                <div class="nph-field"><label>วันนัดเริ่มต้น</label><input id="nph-set-date" class="nph-input" type="date" min="2027-01-01" max="2027-03-31" /></div>
                <div class="nph-field"><label>เบอร์โทรสำรอง (10 หลัก)</label><input id="nph-set-phone" class="nph-input" type="text" placeholder="08XXXXXXXX" /></div>
              </div>
              <label class="nph-check">
                <input id="nph-set-autostep" type="checkbox" />
                <span>กด "ถัดไป" อัตโนมัติจากขั้นตอนกรอกข้อมูล → แพ็กเกจ → สถานที่/วันนัด และหยุดรอเจ้าหน้าที่ตรวจสอบก่อนกด "ลงทะเบียน"</span>
              </label>
              <label class="nph-check">
                <input id="nph-set-autojump" type="checkbox" />
                <span>เมื่อลงทะเบียนสำเร็จ ให้เปิดหน้า /patient-registration สำหรับคนถัดไปอัตโนมัติ</span>
              </label>
              <div class="nph-field">
                <label>URL เครื่องอ่านบัตรประชาชน (NHSO Smart Card Agent)</label>
                <input id="nph-set-scurl" class="nph-input" type="text" />
              </div>
              <button id="nph-btn-save-settings" class="nph-btn nph-btn-primary nph-btn-sm" type="button">💾 บันทึกการตั้งค่า</button>
            </div>
            <div class="nph-card" style="font-size:12px;color:#334155;">
              <div class="nph-card-title"><span>ความปลอดภัย &amp; PDPA</span></div>
              <div>• ทำงานภายในเบราว์เซอร์ของเครื่องท่าน 100% ไม่ส่งข้อมูลประชาชนออกเซิร์ฟเวอร์ภายนอก</div>
              <div>• เจ้าหน้าที่ตรวจสอบความถูกต้องหน้าสุดท้ายก่อนกดยืนยันบันทึกทุกครั้ง</div>
              <a class="nph-btn nph-btn-outline nph-btn-sm" href="https://doctor-assist.moph.go.th/appointment-schedule" target="_blank" rel="noopener">📅 เปิดหน้าตารางนัดหมาย Doctor Assist</a>
            </div>
          </div>
        </div>

        <div class="nph-footer-note">
          Doctor Assist Open Source (MIT • ริเริ่มโดย รพ.น้ำพอง) • v1.0.5 (ทำงานในเครื่อง 100%)
        </div>
      </div>
    `;

    document.body.appendChild(rootEl);
    bindUiEvents();
    syncSettingsInputs();
    switchTab(state.activeTab);
    renderQueueSection();
    renderRegistrySection();
    syncPageDock();
  }

  function bindUiEvents() {
    rootEl.querySelector("#nph-da-fab").addEventListener("click", () => toggleCollapsed(false));
    rootEl.querySelector("#nph-btn-collapse").addEventListener("click", () => toggleCollapsed(true));
    rootEl.querySelector("#nph-btn-side").addEventListener("click", () => toggleSide());

    rootEl.querySelectorAll(".nph-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // File upload / drag-drop
    const dz = rootEl.querySelector("#nph-dropzone");
    const fileInput = rootEl.querySelector("#nph-file-input");
    dz.addEventListener("click", () => fileInput.click());
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      const f = e.dataTransfer?.files?.[0];
      if (f) handleFileImport(f);
    });
    fileInput.addEventListener("change", () => {
      const f = fileInput.files?.[0];
      if (f) handleFileImport(f);
      fileInput.value = "";
    });

    // Queue & Smart Card actions
    rootEl.querySelector("#nph-btn-template").addEventListener("click", downloadNamphongTemplate);
    rootEl.querySelector("#nph-btn-smartcard").addEventListener("click", () => {
      setSmartCardDrawerOpen(true);
      checkSmartCardAgentStatus();
      readFromNhsoSmartCard(true);
    });
    rootEl.querySelector("#nph-btn-sc-close").addEventListener("click", () => setSmartCardDrawerOpen(false));
    rootEl.querySelector("#nph-btn-sc-retry").addEventListener("click", () => readFromNhsoSmartCard(true));
    rootEl.querySelector("#nph-btn-idpaste-fill").addEventListener("click", () => handleIdCardTextPaste("fill"));
    rootEl.querySelector("#nph-btn-idpaste-queue").addEventListener("click", () => handleIdCardTextPaste("queue"));
    rootEl.querySelector("#nph-btn-fill").addEventListener("click", runAutoFillForCurrent);
    rootEl.querySelector("#nph-btn-goto-reg").addEventListener("click", () => {
      window.location.href = "/patient-registration";
    });
    rootEl.querySelector("#nph-btn-prev").addEventListener("click", () => {
      if (!state.queue.length) return;
      state.currentIndex = Math.max(0, state.currentIndex - 1);
      saveState();
      renderQueueSection();
    });
    rootEl.querySelector("#nph-btn-next").addEventListener("click", () => {
      if (!state.queue.length) return;
      state.currentIndex = Math.min(state.queue.length - 1, state.currentIndex + 1);
      saveState();
      renderQueueSection();
    });
    rootEl.querySelector("#nph-btn-mark-done").addEventListener("click", () => {
      const cur = getCurrentPerson();
      if (!cur) return;
      cur.status = "registered";
      const next = findNextPendingIndex(state.currentIndex);
      if (next >= 0) state.currentIndex = next;
      saveState();
      renderQueueSection();
      setStatus(`ทำเครื่องหมาย "${cur.fullName}" เสร็จแล้ว และเลื่อนคิวถัดไปเรียบร้อย`, "ok");
    });
    rootEl.querySelector("#nph-btn-clear-queue").addEventListener("click", () => {
      if (!state.queue.length) return;
      if (!window.confirm(`ต้องการล้างคิวรายชื่อทั้งหมด ${state.queue.length} รายชื่อใช่หรือไม่?`)) return;
      state.queue = [];
      state.currentIndex = 0;
      state.sourceFileName = "";
      saveState();
      renderQueueSection();
      setStatus("ล้างคิวรายชื่อเรียบร้อยแล้ว", "ok");
    });
    rootEl.querySelector("#nph-queue-search").addEventListener("input", (e) => {
      state.queueSearch = e.target.value || "";
      renderQueueSection();
    });
    rootEl.querySelector("#nph-queue-list").addEventListener("click", (e) => {
      const item = e.target.closest("[data-q-idx]");
      if (!item) return;
      state.currentIndex = Number(item.dataset.qIdx) || 0;
      saveState();
      renderQueueSection();
    });

    // Registry & Export actions
    const modeSel = rootEl.querySelector("#nph-reg-mode");
    const rangeBox = rootEl.querySelector("#nph-reg-range-box");
    modeSel.addEventListener("change", () => {
      state.registryMode = modeSel.value;
      rangeBox.style.display = state.registryMode === "range" ? "flex" : "none";
    });
    rootEl.querySelector("#nph-reg-start").addEventListener("change", (e) => {
      state.registryStartDate = e.target.value;
    });
    rootEl.querySelector("#nph-reg-end").addEventListener("change", (e) => {
      state.registryEndDate = e.target.value;
    });
    rootEl.querySelector("#nph-btn-fetch-reg").addEventListener("click", fetchRegisteredPatients);
    rootEl.querySelector("#nph-btn-export-xlsx").addEventListener("click", exportRegistryXlsx);
    rootEl.querySelector("#nph-btn-export-csv").addEventListener("click", exportRegistryCsv);
    rootEl.querySelector("#nph-btn-crosscheck").addEventListener("click", crossCheckNow);
    rootEl.querySelector("#nph-reg-search").addEventListener("input", (e) => {
      state.registrySearch = e.target.value || "";
      renderRegistrySection();
    });

    // Settings save
    rootEl.querySelector("#nph-btn-save-settings").addEventListener("click", () => {
      state.settings = {
        locationType: rootEl.querySelector("#nph-set-loctype").value || "hospital",
        province: rootEl.querySelector("#nph-set-province").value.trim() || "ขอนแก่น",
        district: rootEl.querySelector("#nph-set-district").value.trim() || "น้ำพอง",
        hospital: rootEl.querySelector("#nph-set-hospital").value.trim() || "โรงพยาบาลน้ำพอง",
        appointmentDate: rootEl.querySelector("#nph-set-date").value || "2027-01-04",
        fallbackPhone: P.normalizePhone(rootEl.querySelector("#nph-set-phone").value, ""),
        autoAdvanceStep1And2: rootEl.querySelector("#nph-set-autostep").checked,
        pauseBeforeFinalSubmit: true,
        autoJumpNextAfterSuccess: rootEl.querySelector("#nph-set-autojump").checked,
        smartcardUrl: rootEl.querySelector("#nph-set-scurl").value.trim() || DEFAULT_SETTINGS.smartcardUrl,
      };
      saveState();
      renderQueueSection();
      setStatus("💾 บันทึกการตั้งค่าเริ่มต้น รพ.น้ำพอง เรียบร้อยแล้ว", "ok");
    });
  }

  // ---- Listen to Popup Messages ----
  if (isRuntimeAlive() && chrome.runtime.onMessage && chrome.runtime.onMessage.addListener) {
    runtimeMessageHandler = (msg, _sender, sendResponse) => {
      if (!msg || typeof msg !== "object") return false;
      if (msg.type === "NPH_TOGGLE_PANEL") {
        toggleCollapsed(msg.collapsed);
        if (msg.tab) switchTab(msg.tab);
        sendResponse({ ok: true });
      } else if (msg.type === "NPH_DOWNLOAD_TEMPLATE") {
        downloadNamphongTemplate();
        sendResponse({ ok: true });
      } else if (msg.type === "NPH_GET_STATUS") {
        sendResponse({
          ok: true,
          version: EXT_VERSION,
          pathname: location.pathname,
          total: state.queue.length,
          done: state.queue.filter((x) => x.status === "registered" || x.status === "already_in_system").length,
          registryCount: state.registry.length,
        });
      }
      return false;
    };
    try {
      chrome.runtime.onMessage.addListener(runtimeMessageHandler);
    } catch (_) {}
  }

  window.__NPH_DA_CLEANUP__ = function cleanup() {
    try {
      if (domObserver) domObserver.disconnect();
    } catch (_) {}
    try {
      if (routeWatchTimer) clearInterval(routeWatchTimer);
    } catch (_) {}
    try {
      if (runtimeMessageHandler && isRuntimeAlive() && chrome.runtime.onMessage && chrome.runtime.onMessage.removeListener) {
        chrome.runtime.onMessage.removeListener(runtimeMessageHandler);
      }
    } catch (_) {}
    try {
      document.documentElement?.classList.remove("nph-da-docked-right", "nph-da-docked-left");
    } catch (_) {}
    try {
      if (rootEl) rootEl.remove();
      document.querySelectorAll("#nph-da-root").forEach((el) => el.remove());
    } catch (_) {}
    lastGoodBearerToken = null;
    rootEl = null;
  };

  // ---- Init & Observers ----
  async function init() {
    await loadState();
    mountUi();

    domObserver = new MutationObserver(() => {
      checkRegistrationSuccessDialog();
    });
    domObserver.observe(document.body, { childList: true, subtree: true });

    routeWatchTimer = setInterval(() => {
      if (location.pathname !== lastPathname) {
        lastPathname = location.pathname;
        checkRegistrationSuccessDialog();
      }
    }, 500);
  }

  init();
})();
