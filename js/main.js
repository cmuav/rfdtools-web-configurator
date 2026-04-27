import { SerialPort } from "./serial.js";
import { ATSession, _sleep as sleep } from "./atclient.js";
import { buildSettings, parseATI5Query } from "./parser.js";
import { boardName, freqName } from "./board.js";
import { labelFor } from "./labels.js";

// ---------- shared state ----------
const state = {
  port: new SerialPort(),
  session: null,
  connected: false,
  localSettings: {},   // name -> setting object (with .value, .options, .range, .designator)
  remoteSettings: {},
  hasRemote: false,
  rssiTimer: null,
  rssiPlot: null,
  termHandler: null,
  busy: false,
};

// ---------- helpers ----------
const $ = (id) => document.getElementById(id);
const log = (msg, cls = "") => {
  // Update statusbar last-message field; fall back to console.
  const el = $("lbl_log");
  if (el) {
    el.textContent = msg;
    el.style.color = cls === "err" ? "#800000" : (cls === "ok" ? "#006000" : "#000");
  }
  if (cls === "err") console.error(msg);
  else console.log(msg);
};
const setStatus = (text, cls = "") => {
  // Top status (next to Connect button) + main statusbar status field.
  const s = $("status"); if (s) { s.textContent = text; s.className = "status-text " + cls; }
  const sb = $("lbl_status"); if (sb) {
    sb.textContent = text;
    sb.style.color = cls === "err" ? "#800000" : (cls === "ok" ? "#006000" : "#000");
  }
};

function setBusy(b) {
  state.busy = b;
  for (const id of ["btnGetCurrent", "btnSave", "btnResetDefaults", "btnSaveFile", "btnLoadFile",
                    "btnRemoteSaveFile", "btnRemoteLoadFile",
                    "btnConnect", "btnRssiStart", "btnRssiStop", "btnSyncOptions"]) {
    const el = $(id);
    if (!el) continue;
    if (b) el.disabled = true;
  }
  if (!b) updateButtonsForConnection();
}

function updateButtonsForConnection() {
  $("btnConnect").disabled = false;
  $("btnConnect").textContent = state.connected ? "Disconnect" : "Connect";
  for (const id of ["btnGetCurrent", "btnEnterAT", "btnExitAT", "btnRssiStart"]) {
    if ($(id)) $(id).disabled = !state.connected;
  }
  const haveLocal = Object.keys(state.localSettings).length > 0;
  const haveRemote = Object.keys(state.remoteSettings).length > 0;
  $("btnSave").disabled = !state.connected || !haveLocal;
  $("btnResetDefaults").disabled = !state.connected;
  $("btnSaveFile").disabled = !haveLocal;
  $("btnLoadFile").disabled = !state.connected;
  $("btnRemoteSaveFile").disabled = !haveRemote;
  $("btnRemoteLoadFile").disabled = !state.connected || !haveRemote;
  $("btnSyncOptions").disabled = !state.connected || !haveLocal || !haveRemote;
  $("btnSetPPMFailSafe").disabled = !state.connected || !haveLocal;
  $("btnSetPPMFailSafeRemote").disabled = !state.connected || !haveRemote;
}

// ---------- tabs (menu strip) ----------
const TAB_TITLES = { settings: "Settings", terminal: "Terminal", rssi: "RSSI" };
for (const t of document.querySelectorAll(".menu-item")) {
  t.addEventListener("click", () => {
    document.querySelectorAll(".menu-item").forEach((x) => x.classList.toggle("active", x === t));
    document.querySelectorAll(".tab-panel").forEach((x) => {
      x.classList.toggle("active", x.id === "tab-" + t.dataset.tab);
    });
    const lg = $("contentLegend");
    if (lg) lg.textContent = TAB_TITLES[t.dataset.tab] || t.dataset.tab;
  });
}

// ---------- connect / disconnect (single toggle) ----------
$("btnConnect").addEventListener("click", async () => {
  if (state.connected) {
    setBusy(true);
    try {
      if (state.session) { try { await state.session.putIntoTransparentMode(); } catch {} }
      await state.port.close();
    } finally {
      state.connected = false;
      setStatus("Disconnected");
      log("Disconnected");
      setBusy(false);
    }
    return;
  }
  try {
    if (!SerialPort.supported) {
      alert("WebSerial isn't available in this browser. Use Chrome or Edge over HTTPS / localhost.");
      return;
    }
    setBusy(true);
    setStatus("Requesting port…");
    await state.port.requestPort();
    setStatus("Opening port…");
    const baud = parseInt($("baud").value, 10);
    await state.port.open(baud);
    state.session = new ATSession(state.port);
    state.connected = true;
    setStatus("Connected", "ok");
    log("Port open at " + baud + " baud", "ok");
    state.port.on("close", () => { state.connected = false; updateButtonsForConnection(); });
    state.port.on("data", (bytes) => {
      const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      appendTerminal(text);
    });
  } catch (e) {
    log("Connect failed: " + (e?.message || e), "err");
    setStatus("Disconnected");
  } finally {
    setBusy(false);
  }
});

// ---------- read settings ----------
$("btnGetCurrent").addEventListener("click", async () => {
  if (!state.connected) return;
  setBusy(true);
  $("localGrid").innerHTML = "<div class='grid-empty'>Loading…</div>";
  $("remoteGrid").innerHTML = "<div class='grid-empty'>Loading…</div>";
  state.localSettings = {};
  state.remoteSettings = {};
  state.hasRemote = false;
  setStatus("Loading settings…");
  try {
    const s = state.session;
    const mode = await s.putIntoATCommandMode();
    if (mode !== "AT_COMMAND") throw new Error("Failed to enter AT command mode");

    await s.doQuery("AT&T", true); // exit any RSSI streaming
    state.port.discardInBuffer();

    const ati = (await s.doQuery("ATI", true)).trim();
    $("ATI").value = ati;
    log("ATI: " + ati);

    const ati3 = (await s.doQuery("ATI3", true)).trim();
    $("ATI3").value = freqName(stripBracket(ati3));

    const ati2 = (await s.doQuery("ATI2", true)).trim();
    const board = boardName(stripBracket(ati2));
    $("ATI2").value = board;

    const ati7 = (await s.doQuery("ATI7", true)).trim();
    $("ATI7").value = ati7;

    // --- local settings ---
    let queryResp = await s.getATI5QueryViaATI10(false);
    if (!queryResp) queryResp = await s.doQueryMultiline("ATI5?", 2500);
    let shortResp = await s.doQueryMultiline("ATI5", 2500);
    state.localSettings = buildSettings(queryResp, shortResp);

    // Encryption key (separate command, not present in ATI5)
    const key = (await s.doQuery("AT&E?", true)).trim();
    if (!key.includes("ERROR") && !key.includes("OK")) {
      state.localSettings["AESKEY"] = {
        designator: "&E", name: "AESKEY", text: key, isText: true,
      };
    }

    log("Local settings loaded: " + Object.keys(state.localSettings).length + " items");
    renderSettingsForm("localGrid", state.localSettings, false);

    // --- remote ---
    state.port.discardInBuffer();
    const rti = (await s.doQuery("RTI", true)).trim();
    if (rti && rti.length >= 5 && !rti.startsWith("ERROR")) {
      $("RTI").value = rti;
      state.hasRemote = true;
      try {
        const rti2 = (await s.doQuery("RTI2", true)).trim();
        if (rti2) $("RTI2").value = boardName(stripBracket(rti2));
      } catch {}
      let rqueryResp = await s.getATI5QueryViaATI10(true);
      if (!rqueryResp) rqueryResp = await s.doQueryMultiline("RTI5?", 3000);
      const rshort = await s.doQueryMultiline("RTI5", 3000);
      state.remoteSettings = buildSettings(rqueryResp, rshort);
      const rkey = (await s.doQuery("RT&E?", true)).trim();
      if (!rkey.includes("ERROR") && !rkey.includes("OK")) {
        state.remoteSettings["AESKEY"] = {
          designator: "&E", name: "AESKEY", text: rkey, isText: true,
        };
      }
      log("Remote settings loaded: " + Object.keys(state.remoteSettings).length + " items");
      renderSettingsForm("remoteGrid", state.remoteSettings, true);
    } else {
      $("RTI").value = "";
      $("RTI2").value = "";
      $("remoteGrid").innerHTML = "<div class='grid-empty'>No remote modem detected.</div>";
      log("No remote modem detected");
    }

    setStatus("Loaded", "ok");
  } catch (e) {
    log("Load failed: " + (e?.message || e), "err");
    setStatus("Error", "err");
  } finally {
    setBusy(false);
  }
});

function stripBracket(s) {
  if (!s) return s;
  if (s.startsWith("[")) {
    const i = s.indexOf("]");
    if (i >= 0) return s.slice(i + 1).trim();
  }
  return s;
}

// ---------- form rendering ----------
function renderSettingsForm(gridId, settings, isRemote) {
  const grid = $(gridId);
  grid.innerHTML = "";
  // Sort by display label so the local & remote panels match the desktop tool ordering.
  const names = Object.keys(settings).sort((a, b) => labelFor(a).localeCompare(labelFor(b)));
  for (const name of names) {
    const setting = settings[name];
    const field = document.createElement("div");
    field.className = "field";
    field.dataset.name = name;
    const label = document.createElement("label");
    label.textContent = labelFor(name);
    label.title = name;
    field.appendChild(label);

    let ctl;
    if (setting.isText) {
      ctl = document.createElement("input");
      ctl.type = "text";
      ctl.value = setting.text || "";
      ctl.dataset.original = setting.text || "";
    } else if (isFlag(setting)) {
      ctl = document.createElement("input");
      ctl.type = "checkbox";
      ctl.checked = setting.value === 1;
      ctl.dataset.original = String(setting.value);
    } else {
      ctl = document.createElement("select");
      const choices = enumerateChoices(setting);
      for (const c of choices) {
        const opt = document.createElement("option");
        opt.value = String(c.value);
        opt.textContent = c.label;
        ctl.appendChild(opt);
      }
      ctl.value = String(setting.value);
      ctl.dataset.original = String(setting.value);
    }
    ctl.classList.add("ctl");
    ctl.dataset.designator = setting.designator;
    ctl.dataset.settingName = name;
    ctl.dataset.remote = String(isRemote);
    ctl.addEventListener("change", () => {
      const orig = ctl.dataset.original;
      const cur = ctl.type === "checkbox" ? (ctl.checked ? "1" : "0") : ctl.value;
      field.classList.toggle("changed", cur !== orig);
    });
    field.appendChild(ctl);
    grid.appendChild(field);
  }
}

function isFlag(setting) {
  if (!setting.range) return false;
  const opts = enumerateChoices(setting);
  return opts.length === 2 && opts[0].value === 0 && opts[1].value === 1 &&
         setting.options == null;
}

function enumerateChoices(setting) {
  if (setting.options) return setting.options.slice();
  if (!setting.range) return [{ value: setting.value, label: String(setting.value) }];
  const out = [];
  const seen = new Set();
  let inserted = false;
  for (let v = setting.range.min; v <= setting.range.max; v += setting.range.increment) {
    if (!seen.has(v)) { out.push({ value: v, label: String(v) }); seen.add(v); }
    if (v === setting.value) inserted = true;
  }
  const last = setting.range.max;
  if (!seen.has(last)) out.push({ value: last, label: String(last) });
  if (!inserted && !seen.has(setting.value)) {
    out.push({ value: setting.value, label: String(setting.value) });
    out.sort((a, b) => a.value - b.value);
  }
  return out;
}

// ---------- save settings ----------
$("btnSave").addEventListener("click", async () => {
  if (!state.connected) return;
  setBusy(true);
  setStatus("Saving…");
  try {
    const s = state.session;
    if ((await s.putIntoATCommandMode()) !== "AT_COMMAND") throw new Error("Failed to enter AT mode");
    await s.doQuery("AT&T", true);

    if (state.hasRemote) {
      await applyChanges("remoteGrid", state.remoteSettings, true);
    }
    await applyChanges("localGrid", state.localSettings, false);

    if (state.hasRemote) {
      const rw = await s.doQuery("RT&W", true);
      log("RT&W: " + rw);
      await s.doQuery("RTZ", true);
    }
    const aw = await s.doQuery("AT&W", true);
    log("AT&W: " + aw);
    if (!aw.includes("OK")) {
      log("Save command did not return OK", "err");
    }
    await s.doQuery("ATZ", true);
    // After ATZ the modem reboots into transparent mode.
    s.assumeMode("INIT");
    setStatus("Saved", "ok");
  } catch (e) {
    log("Save failed: " + (e?.message || e), "err");
    setStatus("Error", "err");
  } finally {
    setBusy(false);
  }
});

async function applyChanges(gridId, settings, isRemote) {
  const s = state.session;
  const prefix = isRemote ? "R" : "A";
  const grid = $(gridId);
  for (const field of grid.querySelectorAll(".field")) {
    const ctl = field.querySelector(".ctl");
    if (!ctl) continue;
    const orig = ctl.dataset.original;
    const cur = ctl.type === "checkbox" ? (ctl.checked ? "1" : "0") : ctl.value;
    if (cur === orig) continue;
    const name = ctl.dataset.settingName;
    const designator = ctl.dataset.designator;
    let cmd, multiline = false;
    if (designator === "&E") {
      cmd = `${prefix}T&E=${cur}`;
      multiline = true;
    } else {
      cmd = `${prefix}T${designator}=${cur}`;
    }
    const resp = await s.doQuery(cmd, true);
    if (!resp.includes("OK")) {
      log(`Set failed: ${cmd} => ${resp}`, "err");
    } else {
      log(`Set ${name}: ${orig} → ${cur}`, "ok");
      ctl.dataset.original = cur;
      field.classList.remove("changed");
    }
    // GPIO mirroring side-effects — port of Sikradio.SaveSettingsFromGroupBox special cases.
    if (name === "GPO1_1R_COUT" || name === "GPO1_3SBUSOUT") {
      const sub = (cur === "1") ? `${prefix}TPO=1` : `${prefix}TPI=1`;
      await s.doQuery(sub, true);
    } else if (name === "GPI1_1R_CIN" || name === "GPO1_3SBUSIN") {
      await s.doQuery(`${prefix}TPI=1`, true);
    }
  }
}

// ---------- reset to defaults ----------
$("btnResetDefaults").addEventListener("click", async () => {
  if (!state.connected) return;
  if (!confirm("Reset both modems to factory defaults? This will erase all settings.")) return;
  setBusy(true);
  setStatus("Resetting…");
  try {
    const s = state.session;
    if ((await s.putIntoATCommandMode()) !== "AT_COMMAND") throw new Error("Failed to enter AT mode");
    if (state.hasRemote) {
      await s.doQuery("RT&F", true);
      await s.doQuery("RT&W", true);
      await s.doQuery("RTZ", true);
    }
    await s.doQuery("AT&F", true);
    await s.doQuery("AT&W", true);
    await s.doQuery("ATZ", true);
    s.assumeMode("INIT");
    setStatus("Reset complete", "ok");
    log("Reset to defaults complete", "ok");
  } catch (e) {
    log("Reset failed: " + (e?.message || e), "err");
    setStatus("Error", "err");
  } finally {
    setBusy(false);
  }
});

// ---------- export / import ----------
let importTarget = "both"; // "local" | "remote" | "both"

function downloadJson(obj, name) {
  const blob = new Blob([JSON.stringify(obj, null, 2)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

$("btnSaveFile").addEventListener("click", () => {
  downloadJson({ local: snapshotForm("localGrid") }, "rfd900-local.json");
});
$("btnRemoteSaveFile").addEventListener("click", () => {
  downloadJson({ remote: snapshotForm("remoteGrid") }, "rfd900-remote.json");
});

$("btnLoadFile").addEventListener("click", () => { importTarget = "local"; $("fileInput").click(); });
$("btnRemoteLoadFile").addEventListener("click", () => { importTarget = "remote"; $("fileInput").click(); });

$("fileInput").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  const text = await f.text();
  try {
    const obj = JSON.parse(text);
    if ((importTarget === "local" || importTarget === "both") && obj.local) applySnapshot("localGrid", obj.local);
    if ((importTarget === "remote" || importTarget === "both") && obj.remote && state.hasRemote) applySnapshot("remoteGrid", obj.remote);
    log("Imported settings from " + f.name, "ok");
  } catch (err) {
    log("Import failed: " + err.message, "err");
  }
  e.target.value = "";
});

// PPM Fail Safe — port of Sikradio.SetPPMFailSafe / .BUT_SetPPMFailSafeRemote_Click.
async function setPPMFailSafe(prefix) {
  if (!state.connected) return;
  setBusy(true);
  setStatus("Setting PPM Fail Safe…");
  try {
    if ((await state.session.putIntoATCommandMode()) !== "AT_COMMAND") throw new Error("AT mode failed");
    await state.session.doCommand(prefix + "T&R");
    await state.session.doCommand(prefix + "T&W");
    setStatus("PPM Fail Safe set", "ok");
    log("PPM Fail Safe set (" + prefix + ")", "ok");
  } catch (e) {
    log("PPM Fail Safe failed: " + (e?.message || e), "err");
    setStatus("Error", "err");
  } finally {
    setBusy(false);
  }
}
$("btnSetPPMFailSafe").addEventListener("click", () => setPPMFailSafe("A"));
$("btnSetPPMFailSafeRemote").addEventListener("click", () => setPPMFailSafe("R"));

// "Copy required to remote": copy values for shared setting names from local form into remote form.
$("btnSyncOptions").addEventListener("click", () => {
  if (!state.hasRemote) return;
  const localSnap = snapshotForm("localGrid");
  const SYNC_KEYS = ["AIR_SPEED", "NETID", "ECC", "MAVLINK", "MAX_WINDOW",
                     "MIN_FREQ", "MAX_FREQ", "NUM_CHANNELS", "DUTY_CYCLE",
                     "LBT_RSSI", "ENCRYPTION_LEVEL", "AESKEY", "RATE/FREQBAND"];
  const partial = {};
  for (const k of SYNC_KEYS) if (k in localSnap) partial[k] = localSnap[k];
  applySnapshot("remoteGrid", partial);
  log("Copied shared settings to remote panel", "ok");
});

function snapshotForm(gridId) {
  const out = {};
  for (const field of $(gridId).querySelectorAll(".field")) {
    const ctl = field.querySelector(".ctl");
    if (!ctl) continue;
    out[ctl.dataset.settingName] = ctl.type === "checkbox" ? (ctl.checked ? 1 : 0) : ctl.value;
  }
  return out;
}

function applySnapshot(gridId, snapshot) {
  for (const [name, val] of Object.entries(snapshot)) {
    const field = $(gridId).querySelector(`.field[data-name="${cssEscape(name)}"]`);
    if (!field) continue;
    const ctl = field.querySelector(".ctl");
    if (!ctl) continue;
    if (ctl.type === "checkbox") ctl.checked = String(val) === "1";
    else ctl.value = String(val);
    const cur = ctl.type === "checkbox" ? (ctl.checked ? "1" : "0") : ctl.value;
    field.classList.toggle("changed", cur !== ctl.dataset.original);
  }
}
function cssEscape(s) { return CSS.escape ? CSS.escape(s) : s.replace(/[^\w-]/g, "\\$&"); }

// ---------- terminal ----------
const termEl = $("terminal");
function appendTerminal(text) {
  if (!text) return;
  text = text.replace(/\0/g, " ").replace(/\r(?!\n)/g, "");
  termEl.appendChild(document.createTextNode(text));
  termEl.scrollTop = termEl.scrollHeight;
}
$("btnClearTerm").addEventListener("click", () => { termEl.textContent = ""; });
$("btnEnterAT").addEventListener("click", async () => {
  setBusy(true);
  try {
    if (!state.session) return;
    const m = await state.session.putIntoATCommandMode();
    log("Mode: " + m);
  } finally { setBusy(false); }
});
$("btnExitAT").addEventListener("click", async () => {
  setBusy(true);
  try {
    if (!state.session) return;
    await state.session.putIntoTransparentMode();
    log("Switched to transparent mode");
  } finally { setBusy(false); }
});
$("btnTermSend").addEventListener("click", sendTermLine);
$("termInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendTermLine(); });
async function sendTermLine() {
  const inp = $("termInput");
  const v = inp.value;
  if (!state.connected) return;
  if (v === "+++") {
    await state.port.write("+++");
  } else {
    await state.port.write(v + "\r");
  }
  inp.value = "";
}

// ---------- RSSI ----------
const canvas = $("rssiCanvas");
const ctx = canvas.getContext("2d");
const rssiBuf = { rssiL: [], rssiR: [], noiseL: [], noiseR: [] };
const RSSI_MAX_POINTS = 1200;

$("btnRssiStart").addEventListener("click", async () => {
  if (!state.connected) return;
  setBusy(true);
  try {
    const s = state.session;
    if ((await s.putIntoATCommandMode()) !== "AT_COMMAND") throw new Error("AT mode failed");
    const r = await s.doQuery("AT&T=RSSI", true);
    if (!r.includes("RSSI")) throw new Error("Firmware does not support RSSI streaming");
    s.assumeMode("TRANSPARENT");
    rssiBuf.rssiL = []; rssiBuf.rssiR = []; rssiBuf.noiseL = []; rssiBuf.noiseR = [];
    state.rssiTimer = setInterval(rssiTick, 500);
    $("btnRssiStart").disabled = true;
    $("btnRssiStop").disabled = false;
    log("RSSI streaming started");
  } catch (e) {
    log("RSSI start failed: " + (e?.message || e), "err");
  } finally { setBusy(false); }
});

$("btnRssiStop").addEventListener("click", async () => {
  setBusy(true);
  try {
    if (state.rssiTimer) clearInterval(state.rssiTimer);
    state.rssiTimer = null;
    const s = state.session;
    if (s) {
      await s.putIntoATCommandMode();
      await s.doQuery("AT&T", true);
      await s.putIntoTransparentMode();
    }
    $("btnRssiStart").disabled = !state.connected;
    $("btnRssiStop").disabled = true;
    log("RSSI streaming stopped");
  } catch (e) {
    log("RSSI stop: " + (e?.message || e), "err");
  } finally { setBusy(false); }
});

let rssiAccum = "";
async function rssiTick() {
  if (!state.connected) return;
  // Send a kick so the modem will emit a line, mirrors Rssi.cs timer1_Tick.
  await state.port.write("ABCDEFGHIJKLMNOPQRSTUVWXYZ\r\n");
  // The ATSession's read loop already drains bytes; collect via terminal listener instead.
  // Here we read whatever's pending and parse line-by-line.
  await sleep(100);
  const text = await state.port.readExisting();
  if (!text) return;
  rssiAccum += text;
  const lines = rssiAccum.split(/\r?\n/);
  rssiAccum = lines.pop();
  const re = /RSSI:\s*(\d+)\/(\d+)\s+L\/R noise:\s*(\d+)\/(\d+)/;
  const t = Date.now() / 1000;
  for (const line of lines) {
    const m = re.exec(line);
    if (!m) continue;
    pushPoint(rssiBuf.rssiL, [t, +m[1]]);
    pushPoint(rssiBuf.rssiR, [t, +m[2]]);
    pushPoint(rssiBuf.noiseL, [t, +m[3]]);
    pushPoint(rssiBuf.noiseR, [t, +m[4]]);
  }
  drawRssi();
}

function pushPoint(buf, p) {
  buf.push(p);
  if (buf.length > RSSI_MAX_POINTS) buf.shift();
}

function drawRssi() {
  const w = canvas.width, h = canvas.height;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = "#c0c0c0";
  ctx.lineWidth = 1;
  for (let y = 0; y <= 4; y++) {
    const yy = (h / 4) * y + 0.5;
    ctx.beginPath(); ctx.moveTo(0, yy); ctx.lineTo(w, yy); ctx.stroke();
  }
  let yMax = 255;
  let tMin = Infinity, tMax = -Infinity;
  for (const series of [rssiBuf.rssiL, rssiBuf.rssiR, rssiBuf.noiseL, rssiBuf.noiseR]) {
    for (const [t, v] of series) {
      if (t < tMin) tMin = t;
      if (t > tMax) tMax = t;
      if (v > yMax) yMax = v;
    }
  }
  if (tMin === Infinity) return;
  const xspan = Math.max(1, tMax - tMin);
  const px = (t) => ((t - tMin) / xspan) * (w - 30) + 25;
  const py = (v) => h - 10 - (v / yMax) * (h - 20);
  const draw = (series, color) => {
    if (!series.length) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(px(series[0][0]), py(series[0][1]));
    for (let i = 1; i < series.length; i++) ctx.lineTo(px(series[i][0]), py(series[i][1]));
    ctx.stroke();
  };
  draw(rssiBuf.rssiL, "#cc0000");
  draw(rssiBuf.rssiR, "#006600");
  draw(rssiBuf.noiseL, "#0000cc");
  draw(rssiBuf.noiseR, "#cc8800");
  ctx.fillStyle = "#000";
  ctx.font = "11px Tahoma, Arial, monospace";
  ctx.fillText(`max ${yMax}`, 4, 12);
  ctx.fillText(`${Math.round(xspan)}s span`, w - 80, h - 4);
}

// ---------- init ----------
if (!SerialPort.supported) {
  setStatus("WebSerial not supported", "err");
  log("This browser does not support the Web Serial API. Use Chrome or Edge.", "err");
  $("btnConnect").disabled = true;
} else {
  updateButtonsForConnection();
}
