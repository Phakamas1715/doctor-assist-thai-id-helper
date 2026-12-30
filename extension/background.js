/**
 * Background Service Worker (Manifest V3) for Namphong Hospital Doctor Assist Extension.
 * - Auto-injects the floating panel into already-open doctor-assist.moph.go.th tabs on install/reload/popup click.
 * - Handles local Thai National ID Smart Card reading via NHSO Smart Card Agent (Windows)
 *   or NPH macOS Smart Card Bridge (macOS) on loopback port 8189 without mixed-content blocks.
 */
function safeSendResponse(sendResponse, payload) {
  try {
    sendResponse(payload);
  } catch (_) {}
}

async function ensureContentInjected(tabId) {
  if (!tabId) return false;
  try {
    await chrome.scripting.insertCSS({
      target: { tabId },
      files: ["content.css"],
    });
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["lib/xlsx-engine.js", "lib/parsers.js", "content.js"],
    });
    return true;
  } catch (_) {
    return false;
  }
}

function buildSmartCardCandidates(customUrl) {
  const defaults = [
    "http://127.0.0.1:8189/api/smartcard/read?readImageFlag=false",
    "http://localhost:8189/api/smartcard/read?readImageFlag=false",
    "https://localhost:8189/api/smartcard/read?readImageFlag=false",
    "https://127.0.0.1:8189/api/smartcard/read?readImageFlag=false",
  ];
  const clean = String(customUrl || "").trim();
  const list = [];
  if (clean && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//i.test(clean)) {
    list.push(clean);
  }
  for (const url of defaults) {
    if (!list.includes(url)) list.push(url);
  }
  return list;
}

async function fetchJsonWithTimeout(url, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { method: "GET", signal: controller.signal, cache: "no-store" });
    const text = await resp.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch (_) {
      json = null;
    }
    return { ok: resp.ok, status: resp.status, json };
  } finally {
    clearTimeout(timer);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: "https://doctor-assist.moph.go.th/*" });
    for (const tab of tabs || []) {
      if (tab.id) await ensureContentInjected(tab.id);
    }
  } catch (_) {}
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "NPH_ENSURE_AND_OPEN_PANEL") {
    (async () => {
      const ok = await ensureContentInjected(message.tabId);
      if (ok && message.tabId) {
        try {
          await chrome.tabs.sendMessage(message.tabId, {
            type: "NPH_TOGGLE_PANEL",
            collapsed: false,
            tab: message.tab || "autofill",
          });
        } catch (_) {}
      }
      safeSendResponse(sendResponse, { ok });
    })();
    return true;
  }

  if (message.type === "NPH_CHECK_SMARTCARD_AGENT") {
    (async () => {
      const healthUrls = [
        "http://127.0.0.1:8189/api/health",
        "http://localhost:8189/api/health",
        "https://localhost:8189/api/health",
      ];
      for (const endpoint of healthUrls) {
        try {
          const res = await fetchJsonWithTimeout(endpoint, 2000);
          if (res.ok && res.json && res.json.ok) {
            safeSendResponse(sendResponse, {
              ok: true,
              running: true,
              service: res.json.service || "smartcard-agent",
              readers: Array.isArray(res.json.readers) ? res.json.readers : [],
              cardPresent: Boolean(res.json.cardPresent),
            });
            return;
          }
        } catch (_) {}
      }
      safeSendResponse(sendResponse, { ok: true, running: false, readers: [], cardPresent: false });
    })();
    return true;
  }

  if (message.type === "NPH_READ_SMARTCARD") {
    const candidates = buildSmartCardCandidates(message.url);
    (async () => {
      let sawTimeout = false;
      for (const endpoint of candidates) {
        try {
          const res = await fetchJsonWithTimeout(endpoint, 4500);
          if (res.ok && res.json && (res.json.pid || res.json.cid || res.json.citizenId || res.json.data?.pid)) {
            safeSendResponse(sendResponse, { ok: true, agentRunning: true, endpoint, data: res.json });
            return;
          }
          // Agent IS running but returned structured status (e.g. NO_READER / NO_CARD)
          if (res.json && (res.json.error || res.json.code)) {
            safeSendResponse(sendResponse, {
              ok: false,
              agentRunning: true,
              code: res.json.code || `HTTP_${res.status}`,
              error: String(res.json.error || `เครื่องอ่านบัตรตอบกลับสถานะ ${res.status}`),
            });
            return;
          }
          if (!res.ok) {
            safeSendResponse(sendResponse, {
              ok: false,
              agentRunning: true,
              code: `HTTP_${res.status}`,
              error: `เครื่องอ่านบัตรตอบกลับสถานะ HTTP ${res.status} (กรุณาตรวจสอบว่าเสียบบัตรประชาชนแน่นแล้ว)`,
            });
            return;
          }
        } catch (err) {
          if (err && err.name === "AbortError") sawTimeout = true;
        }
      }

      safeSendResponse(sendResponse, {
        ok: false,
        agentRunning: false,
        code: sawTimeout ? "TIMEOUT" : "NO_AGENT",
        error: sawTimeout
          ? "หมดเวลาเชื่อมต่อเครื่องอ่านบัตร (พอร์ต 8189) กรุณาตรวจสอบโปรแกรมอ่านบัตรหรือใช้วิธีวางข้อความจากรูปบัตรด้านล่างแทน"
          : "ยังไม่พบโปรแกรมอ่านบัตรพอร์ต 8189 — เสียบเครื่องอ่านแล้วเปิดโปรแกรม หรือวางข้อความจากรูปบัตรประชาชนด้านล่างได้เลยครับ",
      });
    })();
    return true;
  }

  return false;
});
