const STORAGE_KEY = "nph_da_ext_state_v1";

async function getActiveTab() {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  } catch (_) {
    return null;
  }
}

async function safeSendMessage(payload) {
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch (_) {
    return null;
  }
}

async function initPopup() {
  const tabStatus = document.getElementById("tabStatus");
  const queueSummary = document.getElementById("queueSummary");

  try {
    chrome.storage.local.get([STORAGE_KEY], (res) => {
      try {
        if (chrome.runtime?.lastError) return;
        const saved = res && res[STORAGE_KEY];
        const q = Array.isArray(saved?.queue) ? saved.queue : [];
        const done = q.filter((x) => x.status === "registered" || x.status === "already_in_system").length;
        queueSummary.textContent = `${done} / ${q.length} คน`;
      } catch (_) {}
    });
  } catch (_) {}

  const tab = await getActiveTab();
  const isDoctorAssist = Boolean(tab?.url && tab.url.startsWith("https://doctor-assist.moph.go.th"));
  if (isDoctorAssist) {
    tabStatus.textContent = "✅ เชื่อมต่อหน้า Doctor Assist แล้ว";
    tabStatus.style.color = "#065f46";
  } else {
    tabStatus.textContent = "ℹ️ ยังไม่ได้เปิดหน้า doctor-assist.moph.go.th";
    tabStatus.style.color = "#b45309";
  }

  document.getElementById("btnOpenReg").addEventListener("click", async () => {
    try {
      if (isDoctorAssist && tab?.id) {
        await chrome.tabs.update(tab.id, { url: "https://doctor-assist.moph.go.th/patient-registration" });
      } else {
        await chrome.tabs.create({ url: "https://doctor-assist.moph.go.th/patient-registration" });
      }
    } catch (_) {}
    window.close();
  });

  document.getElementById("btnOpenPanel").addEventListener("click", async () => {
    try {
      if (isDoctorAssist && tab?.id) {
        await safeSendMessage({ type: "NPH_ENSURE_AND_OPEN_PANEL", tabId: tab.id, tab: "autofill" });
      } else {
        await chrome.tabs.create({ url: "https://doctor-assist.moph.go.th/patient-registration" });
      }
    } catch (_) {}
    window.close();
  });

  document.getElementById("btnOpenExport").addEventListener("click", async () => {
    try {
      if (isDoctorAssist && tab?.id) {
        await safeSendMessage({ type: "NPH_ENSURE_AND_OPEN_PANEL", tabId: tab.id, tab: "export" });
      } else {
        await chrome.tabs.create({ url: "https://doctor-assist.moph.go.th/appointment-schedule" });
      }
    } catch (_) {}
    window.close();
  });

  document.getElementById("btnOpenChecklist").addEventListener("click", async () => {
    try {
      await chrome.tabs.create({ url: "https://doctor-assist.moph.go.th/appointment-schedule" });
    } catch (_) {}
    window.close();
  });
}

initPopup();
