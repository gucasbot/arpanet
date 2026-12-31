import { createConsoleFilter } from "./console-filter.mjs";
import {
  createNetSAB, createConsoleSAB, pushConsoleInput,
  CHAN_BASE_I32, CHAN_STRIDE_I32,
  CH_SRC_PORT, CH_DST_PORT, CH_TX_PACKETS,
} from "./wasm/sab_layout.js";
import {
  ACTIVE_IMPS, ACTIVE_IMP_SET, ACTIVE_LINES, HOSTS,
  modemPort, impHostPort, hostImpPort,
} from "./topology.js";

// ---------------------------------------------------------------- DOM
const removedElements = new Map();
const $ = (id) => {
  const el = document.getElementById(id);
  if (el) return el;
  if (!removedElements.has(id)) {
    const detached = document.createElement("div");
    detached.hidden = true;
    removedElements.set(id, detached);
  }
  return removedElements.get(id);
};
const netDot = $("net-dot");
const netStatus = $("net-status");
const pktCounter = $("pkt-counter");
const mapWrap = $("map-wrap");
const mapCanvas = $("map-canvas");
const termTabs = $("term-tabs");
const termTitle = $("term-title");
const termEmpty = $("term-empty");
const termProgress = $("term-progress");
const progTitle = $("prog-title");
const progFill = $("prog-fill");
const progSub = $("prog-sub");
const progSteps = $("prog-steps");
const termMount = $("term-mount");
const termFoot = $("term-foot");
const termFootKeys = $("term-foot-keys");
const introCards = $("intro-cards");
const actionsEl = $("actions");
const actionsTitle = $("actions-title");
const sessionBar = $("session-bar");
const bootNote = $("boot-note");
const routeNote = $("route-note");
const unsupportedBanner = $("unsupported-banner");
const mobileNote = $("mobile-note");



const hasSAB = typeof SharedArrayBuffer !== "undefined" && self.crossOriginIsolated;
if (!hasSAB) {
  unsupportedBanner.hidden = false;
  netDot.className = "dot err";
  netStatus.textContent = "";
}

// ---------------------------------------------------------------- Network
const mapData = await fetch("./data/arpanet-1973.json").then(r => r.json());
const impByNum = new Map(mapData.imps.map(i => [i.number, i]));
const netSAB = hasSAB ? createNetSAB() : null;
const sabI32 = netSAB ? new Int32Array(netSAB) : null;

const impState = new Map();
const hostState = new Map();
let selectedHostId = null;

const portPairToEdge = new Map();
{
  const lineCount = {};
  for (const [a, b] of ACTIVE_LINES) {
    lineCount[a] = (lineCount[a] || 0) + 1;
    const ka = lineCount[a];
    lineCount[b] = (lineCount[b] || 0) + 1;
    const kb = lineCount[b];
    portPairToEdge.set(modemPort(a, ka) + "->" + modemPort(b, kb), { from: a, to: b });
    portPairToEdge.set(modemPort(b, kb) + "->" + modemPort(a, ka), { from: b, to: a });
  }
  for (const h of HOSTS) {
    const pi = impHostPort(h.imp, h.hostIdx);
    const ph = hostImpPort(h.imp, h.hostIdx);
    portPairToEdge.set(pi + "->" + ph, { from: h.imp, to: "host:" + h.id });
    portPairToEdge.set(ph + "->" + pi, { from: "host:" + h.id, to: h.imp });
  }
}

const animPackets = [];
const lastChanPkts = new Int32Array(128);
let totalPackets = 0;

function parseImpStatus(text) {
  const rut = {};
  const hiReady = {};
  const m = text.match(/^mem 165 (.+)$/m);
  if (m) {
    const words = m[1].trim().split(/\s+/).map(w => parseInt(w, 8));
    for (let i = 0; i < words.length; i++) {
      if ((words[i] & 0o100000) === 0) rut[i] = words[i] & 0o37;
    }
  }
  for (const line of text.split("\n")) {
    const hm = line.match(/^hi(\d+) attached (\d+) ready (\d+)/);
    if (hm) hiReady[Number(hm[1])] = hm[3] === "1";
  }
  return { rut, hiReady };
}

function updateNetBanner() {
  if (!hasSAB) return;
  let up = 0;
  for (const s of impState.values()) if (s.started) up++;
  const routing = impState.get(6)?.rut || {};
  const ready = up === ACTIVE_IMPS.length && routing[11] !== undefined && routing[49] !== undefined;
  const status = up === ACTIVE_IMPS.length ? up + " routers online" : up + " / " + ACTIVE_IMPS.length + " routers online";
  $("net-pill").hidden = false;
  netDot.className = "dot" + (ready ? " ok" : "");
  if (netStatus.textContent !== status) netStatus.textContent = status;
}

if (hasSAB) {
  let nodeId = 1;
  for (const imp of ACTIVE_IMPS) {
    const st = { impNum: imp.number, nodeId, started: false, rut: {}, hiReady: {}, worker: null };
    impState.set(imp.number, st);
    const w = new Worker("./imp-worker.js", { type: "module" });
    st.worker = w;
    w.onmessage = (ev) => {
      const msg = ev.data;
      if (msg.type === "started") {
        st.started = true;
        updateNetBanner();
      } else if (msg.type === "status") {
        const parsed = parseImpStatus(msg.statusText);
        st.rut = parsed.rut;
        st.hiReady = parsed.hiReady;
        updateNetBanner();
      } else if (msg.type === "error") {
        console.error("IMP", imp.number, msg.error);
      }
    };
    w.postMessage({ type: "start", impNum: imp.number, nodeId, netSAB, idleIps: 10000000 });
    nodeId++;
  }
}

// ---------------------------------------------------------------- Machine descriptions and actions
const SHORT_NAMES = { "mit-ai": "MIT", "su-ai": "Stanford", "bbn-tenex": "BBN" };
const ABOUT = {
  "mit-ai": "MIT AI Lab · ITS",
  "su-ai": "Stanford AI Lab · WAITS",
  "bbn-tenex": "Bolt Beranek and Newman · TENEX",
};

// Route paths (IMP numbers) for highlighting
const PATH_MIT_STANFORD = [6, 12, 4, 34, 2, 16, 11];
const PATH_MIT_BBN = [6, 31, 5, 49];
const PATH_BBN_STANFORD = [49, 5, 31, 6, 12, 4, 34, 2, 16, 11];

// Each action: label, desc, steps. A step is a string to type, or {wait: ms}, or {waitFor: regex, timeout}.
const ACTION_ROUTES = {
  "mit-ai>su-ai": PATH_MIT_STANFORD,
  "mit-ai>bbn-tenex": PATH_MIT_BBN,
  "bbn-tenex>su-ai": PATH_BBN_STANFORD,
  "bbn-tenex>mit-ai": PATH_MIT_BBN,
};
const local = st => st.loggedIn && !st.remote;
const remoteIs = (st, id, login = false) => st.remote === id && (!login || st.remoteLoggedIn);

function commonRemoteActions(hostId) {
  const list = [
    { id: "su-login", label: "Log in to Stanford", primary: true, when: st => remoteIs(st, "su-ai") && !st.remoteLoggedIn },
    { id: "su-who", label: "Show users", when: st => remoteIs(st, "su-ai", true), command: "WHO\r" },
    { id: "su-jobs", label: "Show jobs", when: st => remoteIs(st, "su-ai", true), command: "SYSTAT\r" },
  ];
  if (hostId === "mit-ai") list.push(
    { id: "bbn-login", label: "Log in to BBN", primary: true, when: st => remoteIs(st, "bbn-tenex") && !st.remoteLoggedIn },
    { id: "bbn-who", label: "Show users", when: st => remoteIs(st, "bbn-tenex", true), command: "SYSTAT\r" },
    { id: "bbn-time", label: "Show time", when: st => remoteIs(st, "bbn-tenex", true), command: "DAYTIME\r" },
    { id: "su-back", label: "Disconnect", when: st => !!st.remote, disconnect: true },
  );
  else list.push(
    { id: "mit-login", label: "Log in to MIT", primary: true, when: st => remoteIs(st, "mit-ai") && !st.remoteLoggedIn },
    { id: "mit-who", label: "Show users", when: st => remoteIs(st, "mit-ai", true), command: ":WHO\r" },
    { id: "mit-files", label: "Show files", when: st => remoteIs(st, "mit-ai", true), command: ":LISTF . SPCWAR\r" },
    { id: "su-back", label: "Disconnect", when: st => !!st.remote, disconnect: true },
  );
  return list;
}

const ACTIONS = {
  "mit-ai": [
    { id: "login", label: "Log in as guest", primary: true, when: st => !st.loggedIn && !st.remote },
    { id: "stanford", label: "Connect to Stanford", primary: true, dest: "su-ai", when: local, route: { path: PATH_MIT_STANFORD, label: "MIT to Stanford" } },
    ...commonRemoteActions("mit-ai"),
    { id: "bbn", label: "Connect to BBN", dest: "bbn-tenex", when: local, route: { path: PATH_MIT_BBN, label: "MIT to BBN" } },
    { id: "files", label: "Show files", command: ":LISTF . SPCWAR\r", when: local },
    { id: "who", label: "Show users", command: ":WHO\r", when: local },
    { id: "time", label: "Show time", command: ":TIME\r", when: local },
  ],
  "su-ai": [
    { id: "from-mit", label: "Connect from MIT", primary: true, from: "mit-ai" },
    { id: "from-bbn", label: "Connect from BBN", from: "bbn-tenex" },
  ],
  "bbn-tenex": [
    { id: "login", label: "Log in as guest", primary: true, when: st => !st.loggedIn && !st.remote },
    { id: "stanford", label: "Connect to Stanford", primary: true, dest: "su-ai", when: local, route: { path: PATH_BBN_STANFORD, label: "BBN to Stanford" } },
    ...commonRemoteActions("bbn-tenex"),
    { id: "mit", label: "Connect to MIT", dest: "mit-ai", when: local, route: { path: PATH_MIT_BBN, label: "BBN to MIT" } },
    { id: "who", label: "Show users", command: "SYSTAT\r", when: local },
    { id: "time", label: "Show time", command: "DAYTIME\r", when: local },
    { id: "files", label: "Show files", command: "DIRECTORY\r", when: local },
  ],
};

let nextHostNodeId = 20;
for (const host of HOSTS) {
  hostState.set(host.id, {
    host,
    nodeId: nextHostNodeId++,
    phase: "idle",
    worker: null,
    conSAB: null,
    term: null,
    fit: null,
    el: null,
    textBuf: "",
    bootStartMs: 0,
    onlineMs: 0,
    backend: "",
    progress: { loaded: 0, total: 0, filesDone: 0, filesTotal: host.disks.length, cached: false },
    loggedIn: false,
    remote: null,
    remoteLoggedIn: false,
    erase: null,
    lineCarry: "",
    route: null,
  });
}

// ---------------------------------------------------------------- Host state helpers
function hostBadge(st) {
  if (st.phase === "idle") return { text: "not started", cls: "" };
  if (st.phase === "downloading") {
    const pct = st.progress.total ? Math.round(100 * st.progress.loaded / st.progress.total) : 0;
    return { text: st.progress.cached ? "opening saved disk" : "downloading " + pct + "%", cls: "busy" };
  }
  if (st.phase === "booting") return { text: "starting", cls: "busy" };
  if (st.phase === "online") return { text: "running", cls: "online" };
  return { text: "error", cls: "" };
}

function renderTabs() {
  const signature = JSON.stringify([selectedHostId, ...[...hostState.values()].map(s => [s.phase, s.remote, s.loggedIn, s.remoteLoggedIn])]);
  if (renderTabs.signature === signature && termTabs.children.length) return;
  renderTabs.signature = signature;
  termTabs.innerHTML = "";
  termTabs.parentElement.hidden = !selectedHostId;
  if (!selectedHostId) return;
  for (const host of HOSTS) {
    const st = hostState.get(host.id);
    const b = hostBadge(st);
    const tab = document.createElement("button");
    tab.className = "machine-tab" + (selectedHostId === host.id ? " active" : "");
    tab.dataset.host = host.id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", String(selectedHostId === host.id));
    const name = st.remote ? SHORT_NAMES[host.id] + " → " + SHORT_NAMES[st.remote] : SHORT_NAMES[host.id];
    tab.innerHTML = '<span class="tab-dot ' + b.cls + '"></span><span>' + name + '</span>';
    tab.onclick = () => selectAndBootHost(host.id);
    termTabs.appendChild(tab);
  }
}

function renderIntro() {
  introCards.innerHTML = "";
  for (const host of HOSTS) {
    const card = document.createElement("div");
    card.className = "intro-card";
    const size = host.downloadMB < 10 ? host.downloadMB : Math.round(host.downloadMB);
    const btn = document.createElement("button");
    btn.className = host.id === "mit-ai" ? "btn-primary" : "btn-secondary";
    btn.dataset.quickBoot = host.id;
    btn.textContent = "Boot " + host.name + " · " + size + " MB";
    btn.onclick = () => selectAndBootHost(host.id);
    const desc = document.createElement("p");
    desc.textContent = ABOUT[host.id];
    card.append(btn, desc);
    if (host.id === "mit-ai" || host.id === "bbn-tenex") {
      const note = document.createElement("div");
      note.className = "intro-note";
      note.textContent = host.id === "mit-ai" ? "Recommended first" : "Smallest download";
      card.appendChild(note);
    }
    introCards.appendChild(card);
  }
}

let currentOperation = null;
let lastOperation = null;
const guideIsOpen = () => typeof guideOpen !== "undefined" && guideOpen;

function availableActions() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st || st.phase !== "online") return [];
  return (ACTIONS[st.host.id] || []).filter(act => !act.when || act.when(st));
}

function operationText(op) {
  if (!op) return "";
  if (op.state === "running") return actionStatus || op.initial;
  if (op.state === "error") return "Failed: " + op.error;
  return op.result;
}

function resultText(op, before) {
  let st = hostState.get(op.terminal);
  if (!op.terminal) st = hostState.get(selectedHostId);
  if (op.kind === "action" && op.act?.from) st = hostState.get(op.act.from);
  if (!st) return "Done.";
  if (op.act?.disconnect) return "Done. Disconnected; " + SHORT_NAMES[st.host.id] + " terminal is active.";
  const target = SHORT_NAMES[st.host.id] + (st.remote ? " → " + SHORT_NAMES[st.remote] : "");
  return "Done. Output in the " + target + " terminal" + (st.route ? "; route highlighted on the map." : ".");
}

function contextualActionLabel(hostId, act) {
  const st = hostState.get(hostId);
  const src = SHORT_NAMES[hostId];
  const os = effectiveOS(st);
  const machine = SHORT_NAMES[os];
  if (act.dest) return "Connect from " + src + " to " + SHORT_NAMES[act.dest];
  if (act.from) return "Connect from " + SHORT_NAMES[act.from] + " to Stanford";
  if (act.disconnect) return "Disconnect " + src + " from " + SHORT_NAMES[st.remote];
  if (act.command) {
    const what = act.label.includes("users") ? "List users on " : act.label.includes("files") ? "List files on " :
      act.label.includes("jobs") ? "List jobs on " : "Show time on ";
    return what + machine + " (" + act.command.trim() + ")";
  }
  return act.id === "login" ? "Log in to " + src + " as GUEST" : act.label;
}

function makeActionButton(hostId, act, contextual = true) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "action" + (act.primary ? " primary" : "");
  btn.dataset.action = act.id;
  const label = document.createElement("span");
  label.className = "action-label";
  label.textContent = contextual ? contextualActionLabel(hostId, act) : act.label;
  btn.appendChild(label);
  btn.onclick = (event) => {
    const repeat = lastActionClick.host === hostId && lastActionClick.id === act.id;
    const samePosition = lastActionClick.id && Math.abs(event.clientX - lastActionClick.x) < 6 &&
      Math.abs(event.clientY - lastActionClick.y) < 6;
    if (actionRunning || event.detail > 1 || (performance.now() - actionEndedAt < 350 && (repeat || samePosition))) return;
    lastActionClick = { host: hostId, id: act.id, x: event.clientX, y: event.clientY };
    runAction(hostId, act.id);
  };
  return btn;
}

function operationLine(op) {
  const el = document.createElement("div");
  el.className = "operation-status" + (op.state === "error" ? " error" : "");
  el.setAttribute("role", "status");
  el.textContent = operationText(op);
  return el;
}

function renderActions() {
  const hadFocus = termMount.contains(document.activeElement);
  renderActionsContent();
  if (typeof renderGuide === "function" && document.getElementById("guide")) renderGuide();
  if (hadFocus && !termMount.contains(document.activeElement)) focusTerminal();
}

function renderActionsContent() {
  // The terminal presents the next action; additional actions are in the menu.
  $("actions-panel").hidden = true;
}

function updateSessionChrome() {}

function updateTerminalView() {
  $("landing-intro").hidden = !!selectedHostId;
  document.body.classList.toggle("has-session", !!selectedHostId);
  renderTabs();
  renderActions();
  updateSessionChrome();
  if (!selectedHostId) {
    termEmpty.hidden = false;
    termProgress.hidden = true;
    termMount.hidden = true;
    termFoot.hidden = true;
    return;
  }
  const st = hostState.get(selectedHostId);
  termFootKeys.textContent = ABOUT[st.host.id].keys;
  if (st.phase === "idle") {
    termEmpty.hidden = false;
    termProgress.hidden = true;
    termMount.hidden = true;
    termFoot.hidden = true;
  } else if (st.phase === "downloading" || st.phase === "booting") {
    termEmpty.hidden = true;
    termProgress.hidden = false;
    termMount.hidden = true;
    termFoot.hidden = true;
    const pct = st.progress.total ? Math.min(100, Math.round(100 * st.progress.loaded / st.progress.total)) : 0;
    if (st.phase === "downloading") {
      progTitle.textContent = st.progress.cached ? "Loading saved " + st.host.name + " disk…" : "Downloading " + st.host.name + " disk… " + pct + "%";
      progFill.style.width = (st.progress.cached ? 100 : pct) + "%";
    } else {
      progTitle.textContent = "Booting " + st.host.name + "…";
      progFill.style.width = "100%";
    }
  } else {
    termEmpty.hidden = true;
    termProgress.hidden = true;
    termMount.hidden = false;
    termFoot.hidden = false;
    for (const [id, s] of hostState.entries()) {
      if (s.el) s.el.style.display = id === selectedHostId ? "block" : "none";
    }
    if (st.term && !st.opened) {
      st.opened = true;
      st.term.open(st.el);
      try { st.fit.fit(); } catch {}
      const bootText = cleanBootText(st.host.id, st.pendingBytes.join(""));
      if (bootText) st.term.write(bootText);
      st.pendingBytes = [];
      st.term.scrollToBottom();
      st.term.focus();
    } else if (st.fit) {
      requestAnimationFrame(() => {
        try { st.fit.fit(); } catch {}
      });
    }
  }
}

// ---------------------------------------------------------------- Erase handling
// Which OS is reading our keystrokes right now.
function effectiveOS(st) {
  return st.remote || st.host.id;
}

// Track typed characters so an erase only rewrites the echo of the character removed.
function hostInput(st, data) {
  if (data) st.clearedInput = false;
  if (typeof data === "string" && /[\x03\x07\x1a\x1e]/.test(data)) st.inputLine = [];
  if (typeof data === "string") {
    for (const ch of data) {
      const os = effectiveOS(st);
      if (os === "su-ai" && st.waitsDeleting) {
        (st.eraseQueue ||= []).push({ type: "close", at: performance.now() });
        st.waitsDeleting = false;
      }
      if (ch === "\r" || ch === "\n" || ch === "\x03" || ch === "\x1a" || ch === "\x15") {
        st.inputLine = [];
      } else if (ch >= " " && ch.charCodeAt(0) !== 127) {
        (st.inputLine ||= []).push(ch);
      }
    }
  }
  return pushConsoleInput(st.conSAB, data);
}

function sendErase(st) {
  if (!st.conSAB) return;
  const os = effectiveOS(st);
  const expected = st.inputLine && st.inputLine.length ? st.inputLine.pop() : null;
  const consecutive = os === "su-ai" && !!st.waitsDeleting;
  if (os === "su-ai") st.waitsDeleting = true;
  const q = (st.eraseQueue ||= []);
  // Earlier erases may still be waiting; give queued entries a fresh window.
  const now = performance.now();
  for (const item of q) item.at = now;
  q.push({ type: "erase", os, expected, consecutive, stage: 0, at: now });
  if (expected !== null && !(st.inputLine || []).length) st.clearedInput = true;
  // TENEX deletes one character with Ctrl-A (rubout deletes the whole line).
  // ITS and WAITS delete one character with rubout (DEL, 0x7f).
  pushConsoleInput(st.conSAB, os === "bbn-tenex" ? "\x01" : "\x7f");
}

// ITS echoes the deleted character. WAITS echoes a backslash, the deleted
// character(s), and a closing backslash when normal typing resumes.
// TENEX echoes a backslash and the deleted character.
function rewriteErase(st, text) {
  const q = st.eraseQueue;
  if (!q || !q.length) return text.replace(/\x7f/g, "");
  let out = "";
  const printable = (c) => c >= " " && c.charCodeAt(0) !== 127;
  const matches = (e, c) => {
    if (!printable(c)) return false;
    if (e.expected == null) return true;
    return c.toUpperCase() === e.expected.toUpperCase();
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c.charCodeAt(0) === 127) continue;
    const now = performance.now();
    while (q.length && now - q[0].at > 15000) q.shift();
    const e = q[0];
    if (!e) { out += c; continue; }

    if (e.type === "close") {
      if (c === "\\") { q.shift(); continue; }
      out += c;
      continue;
    }

    if (e.os === "mit-ai" || (e.os === "su-ai" && e.consecutive)) {
      if (matches(e, c)) {
        out += "\b \b";
        q.shift();
      } else if (!printable(c) || e.expected != null) {
        // Unsolicited system output can arrive before the erase echo.
        out += c;
      } else {
        out += c;
        q.shift();
      }
      continue;
    }

    if (e.stage === 0) {
      if (c === "\\") { e.stage = 1; continue; }
      out += c;
      // Unknown erased character and unrelated printable output: if this is
      // TENEX or WAITS, their initial erase echo should still start with \\.
      continue;
    }
    if (!printable(c)) { out += c; continue; }
    if (matches(e, c)) {
      out += "\b \b";
      q.shift();
    } else {
      // Not the expected echo. Restore the backslash we held and keep looking.
      e.stage = 0;
      out += "\\" + c;
    }
  }
  return out;
}

// Drop operator-console noise from the Stanford CTY, including noise mixed into a line.
function filterNoise(st, text) {
  if (st.host.id !== "su-ai") return text;
  let s = (st.lineCarry || "") + text;
  st.lineCarry = "";
  const noise = "DKB LOST PIA";
  let out = "";
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (st.suSuppress) {
      i++;
      if (c === "\r") st.suSuppress = "lf";
      else if (c === "\n") st.suSuppress = false;
      else if (st.suSuppress === "lf") { st.suSuppress = false; i--; }
      continue;
    }
    if (c === "\x01") { st.suSuppress = true; i++; continue; }
    if (s.startsWith(noise, i)) { st.suSuppress = true; i += noise.length; continue; }
    const rest = s.slice(i);
    if (rest.length < noise.length && noise.startsWith(rest)) {
      st.lineCarry = rest;
      break;
    }
    out += c;
    i++;
  }
  return out;
}

function cleanBootText(hostId, text) {
  return text.split(/(?<=\n)/).filter((line) => {
    const plain = line.replace(/[\x00-\x1f]/g, "").trim();
    if (/^KA-10 simulator/.test(plain)) return false;
    if (/^\/run\.do/.test(plain)) return false;
    if (/^%SIM-/.test(plain)) return false;
    if (/^Start addr=/.test(plain)) return false;
    if (/^Set dev /.test(plain)) return false;
    if (plain === "EDDT" || plain === "SYSGO1$G" || plain === "DSKDMP") return false;
    if (plain === "DKB LOST PIA") return false;
    return true;
  }).join("");
}

function trackSession(st, text) {
  const all = st.textBuf;
  if (st.host.id === "mit-ai") {
    if (/LOGIN\s+GUEST/.test(all)) st.loggedIn = true;
  } else if (st.host.id === "bbn-tenex") {
    if (/JOB \d+ ON TTY/.test(all)) st.loggedIn = true;
  }
  // Only act on messages that end in this chunk, so reconnecting or
  // disconnecting does not replay older connection messages.
  const tail = st.sessionTail || "";
  const combined = tail + text;
  st.sessionTail = combined.slice(-160);
  const events = [];
  const scan = (re, kind) => {
    for (const m of combined.matchAll(re)) {
      const end = m.index + m[0].length;
      if (end > tail.length) events.push({ end, kind });
    }
  };
  scan(/Open connection to 13(?!\d)|SU-AI is complete/g, "su-ai");
  scan(/Open connection to 361(?!\d)/g, "bbn-tenex");
  if (st.host.id === "bbn-tenex" && /TELNET|User Telnet/.test(all)) {
    scan(/MIT-AI is complete|KA ITS[^\r\n]*IN OPERATION|Welcome to ITS!/g, "mit-ai");
  }
  scan(/JOB \d+\s+Stanford/g, "su-login");
  scan(/JOB \d+ ON TTY/g, "bbn-login");
  scan(/Connection closed|Closed\.|\bQuit\b/g, "close");
  events.sort((x, y) => x.end - y.end);
  for (const { kind } of events) {
    if (kind === "su-ai" && !st.remote) {
      st.remote = "su-ai"; st.remoteLoggedIn = false;
      setRoute(st, st.host.id === "mit-ai" ? PATH_MIT_STANFORD : PATH_BBN_STANFORD, "to Stanford");
    } else if (kind === "bbn-tenex" && !st.remote) {
      st.remote = "bbn-tenex"; st.remoteLoggedIn = false;
      setRoute(st, PATH_MIT_BBN, "to BBN");
    } else if (kind === "mit-ai" && st.remote !== "mit-ai") {
      st.remote = "mit-ai"; setRoute(st, PATH_MIT_BBN, "to MIT");
    } else if (kind === "su-login" && st.remote === "su-ai") {
      if (!actionRunning) st.waitsLoginPending = true;
    } else if (kind === "bbn-login" && st.remote === "bbn-tenex") {
      st.remoteLoggedIn = true;
    } else if (kind === "close" && st.remote) {
      st.remote = null; st.remoteLoggedIn = false; st.route = null; updateRouteNote();
    } else {
      continue;
    }
    if (kind === "su-ai" || kind === "bbn-tenex" || kind === "mit-ai" || kind === "close") {
      st.inputLine = [];
      st.waitsDeleting = false;
    }
  }
}

function setRoute(st, path, label) {
  st.route = { path, label, since: performance.now() };
  updateRouteNote();
}

function updateRouteNote() {}

// ---------------------------------------------------------------- Terminals
function ensureTerminal(st) {
  if (st.term) return;
  const el = document.createElement("div");
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.display = "none";
  termMount.appendChild(el);
  const term = new window.Terminal({
    fontFamily: '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: 16,
    lineHeight: 1.25,
    cursorBlink: true,
    convertEol: false,
    scrollback: 5000,
    theme: {
      background: "#14201a",
      foreground: "#d8e8c9",
      cursor: "#d8e8c9",
    },
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  st.opened = false; st.pendingBytes = [];
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === "keydown" && (e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.metaKey) {
      if (actionRunning) (st.actionInput ||= []).push("\x7f");
      else if (st.phase !== "online" || st.consoleStarting) (st.startQueue ||= []).push({ erase: true });
      else sendErase(st);
      return false;
    }
    return true;
  });
  term.onData((data) => terminalData(st, data));
  st.el = el;
  st.term = term;
  st.fit = fit;
}

// ITS and TENEX finish booting with no interactive command prompt attached
// to the console. Wake each shell before delivering the user's keystrokes.
function startConsole(st) {
  if (st.consoleReady) return;
  if (st.host.id === "su-ai") {
    const queued = st.startQueue || [];
    st.startQueue = [];
    for (const item of queued) {
      if (item.erase) sendErase(st);
      else hostInput(st, item.data);
    }
    return;
  }
  st.consoleStarting = true;
  st.startQueue ||= [];
  st.consoleReady = (async () => {
    const mit = st.host.id === "mit-ai";
    const delay = (ms) => new Promise(r => setTimeout(r, ms));
    try {
      await delay(800);
      const ready = mit ? /Happy hacking!/ : /@/;
      for (let attempt = 0; attempt < 2; attempt++) {
        const start = st.textBuf.length;
        hostInput(st, mit ? "\x1a" : "\x03");
        const t0 = performance.now();
        let ok = false;
        while (performance.now() - t0 < 6000) {
          if (ready.test(st.textBuf.slice(start))) { ok = true; break; }
          await delay(100);
        }
        if (ok) { st.consoleAwake = true; break; }
      }
      await delay(100);
    } finally {
      st.consoleStarting = false;
      const queued = st.startQueue || [];
      st.startQueue = [];
      for (const item of queued) {
        if (item.erase) sendErase(st);
        else hostInput(st, item.data);
      }
    }
  })();
}

function terminalData(st, data) {
  if (!st.conSAB) return;
  if (actionRunning) {
    (st.actionInput ||= []).push(data);
    return;
  }
  if (typeof interceptGhostInput === "function") {
    if (data === "\t" && currentGhost && selectedHostId === st.host.id) {
      fillGhost(st);
      return;
    }
    if (interceptGhostInput(st, data)) return;
    recordGhostInput(st, data);
  }
  if (/[\r\n]/.test(data)) {
    const line = (st.inputLine || []).join("") + data.split(/[\r\n]/)[0];
    st.manualPending = mark(st);
    st.manualAt = performance.now();
    st.manualCommand = { line: line.trim(), os: effectiveOS(st), mark: mark(st) };
  }
  if (st.host.id === "mit-ai" && st.consoleFilter) {
    const typed = (st.inputLine || []).join("") + data;
    const first = typed.split(/[\r\n]/)[0];
    st.consoleFilter.setEcho(first, !/[\r\n]/.test(data));
  }
  // Paste may contain newlines and several characters.
  const normalized = data.replace(/\r\n|\n/g, "\r");
  let pending = "";
  const erase = () => {
    if (pending) {
      if (st.phase !== "online" || st.consoleStarting) (st.startQueue ||= []).push({ data: pending });
      else hostInput(st, pending);
      pending = "";
    }
    if (st.phase !== "online" || st.consoleStarting) (st.startQueue ||= []).push({ erase: true });
    else sendErase(st);
  };
  if (normalized.includes("\x7f") || normalized.includes("\b")) {
    for (const ch of normalized) {
      if (ch === "\x7f" || ch === "\b") erase();
      else pending += ch;
    }
  } else pending = normalized;
  if (pending) {
    if (st.phase !== "online" || st.consoleStarting) (st.startQueue ||= []).push({ data: pending });
    else hostInput(st, pending);
  }
}

function focusTerminal() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (st?.term && st.opened) st.term.focus();
}

// WAITS prints years as an offset from 1900. Display those dates using
// four-digit years, including dates split across output chunks.
function writeToTerminal(st, text) {
  if (!text) return;
  if (st.connectionDisplay) {
    st.connectionDisplay.push(text);
    return;
  }
  renderTerminalText(st, text);
}

function flushConnectionDisplay(st, show = true) {
  const pending = st.connectionDisplay || [];
  st.connectionDisplay = null;
  if (show) for (const text of pending) renderTerminalText(st, text);
}

function renderTerminalText(st, text) {
  if (!text) return;
  if (st.host.id === "su-ai" || st.remote === "su-ai") {
    let out = "";
    let history = st.waitsDateHistory || "";
    for (const c of text) {
      out += c;
      history = (history + c).slice(-12);
      const m = /\d[- ](?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)[- ](1\d\d)$/i.exec(history);
      if (m) {
        let remove = 3;
        while (remove && out.length) { out = out.slice(0, -1); remove--; }
        out += "\b \b".repeat(remove) + String(1900 + Number(m[1]));
        history = "";
      }
    }
    st.waitsDateHistory = history;
    text = out;
  }
  if (st.opened) st.term.write(text, () => st.term.scrollToBottom());
  else st.pendingBytes.push(text);
}

function receiveOutput(st, text) {
  if (!text) return;
  st.textBuf += text;
  st.outputCount = (st.outputCount || 0) + text.length;
  st.lastOutputAt = performance.now();
  if (st.textBuf.length > 64000) st.textBuf = st.textBuf.slice(-48000);
  const wasRemote = st.remote;
  trackSession(st, text);
  if (st.remote && st.remote !== wasRemote) {
    st.remoteHandshake = text;
    st.remoteHandshakeAt = performance.now();
    st.remoteHandshakeDone = false;
  } else if (st.remote && !st.remoteHandshakeDone) {
    st.remoteHandshake = ((st.remoteHandshake || "") + text).slice(-8000);
  }
  if (typeof trackGhostOutput === "function") trackGhostOutput(st, text);
  if (st.waitsLoginPending && st.remote === "su-ai" && /(?:^|[\r\n])\.$/.test(st.textBuf) && !actionRunning) {
    st.remoteLoggedIn = true;
    st.waitsLoginPending = false;
  }
  let display = filterNoise(st, text);
  display = rewriteErase(st, display);
  st.displayBuf = ((st.displayBuf || "") + display).slice(-64000);
  writeToTerminal(st, display);
  if (st.phase !== "online") {
    const hostId = st.host.id;
    if (
      (hostId === "bbn-tenex" && st.textBuf.includes("TENEX IN OPERATION")) ||
      (hostId === "mit-ai" && st.textBuf.includes("IN OPERATION")) ||
      (hostId === "su-ai" && st.textBuf.includes("DDT STARTS AT"))
    ) {
      st.phase = "online";
      st.onlineMs = performance.now() - st.bootStartMs;
      st.onlineAt = Date.now();
      startConsole(st);
    }
  }
  updateTerminalView();
}

function bootHost(hostId) {
  if (!hasSAB) return;
  const st = hostState.get(hostId);
  if (!st || st.phase !== "idle") return;
  st.phase = "downloading";
  st.bootStartMs = performance.now();
  st.conSAB = createConsoleSAB();
  ensureTerminal(st);

  const w = new Worker("./host-worker.js", { type: "module" });
  st.worker = w;
  w.onmessage = (ev) => {
    const msg = ev.data;
    if (msg.type === "progress") {
      st.progress = msg;
      updateTerminalView();
    } else if (msg.type === "phase") {
      st.phase = msg.phase;
      if (msg.backend) st.backend = msg.backend;
      updateTerminalView();
    } else if (msg.type === "output") {
      const original = new TextDecoder("latin1").decode(new Uint8Array(msg.bytes));
      st.rawBuf = ((st.rawBuf || "") + original).slice(-64000);
      st.consoleFilter ||= createConsoleFilter(hostId);
      clearTimeout(st.filterTimer);
      const filtered = st.consoleFilter.push(original);
      receiveOutput(st, filtered);
      if (st.consoleFilter.pending()) {
        st.filterTimer = setTimeout(() => {
          receiveOutput(st, st.consoleFilter.flush());
        }, 180);
      }
    } else if (msg.type === "error") {
      st.phase = "error";
      st.error = msg.error;
      console.error("[host " + hostId + "]", msg.error);
      writeToTerminal(st, "\r\n[ERROR] " + msg.error + "\r\n");
      updateTerminalView();
    }
  };
  w.postMessage({ type: "start", host: st.host, nodeId: st.nodeId, netSAB, conSAB: st.conSAB });
  updateTerminalView();
}

function selectAndBootHost(hostId) {
  selectedHostId = hostId;
  const st = hostState.get(hostId);
  if (st && st.phase === "idle") bootHost(hostId);
  else updateTerminalView();
  updateRouteNote();
  focusTerminal();
  requestAnimationFrame(() => { if (selectedHostId === hostId) focusTerminal(); });
}

// Include the padding and empty space around xterm itself.
termMount.addEventListener("pointerdown", () => focusTerminal(), true);
termMount.addEventListener("click", () => focusTerminal());
termMount.addEventListener("touchend", () => focusTerminal());
termMount.addEventListener("mouseup", () => {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) focusTerminal();
});

// Typing after clicking a machine tab or an action should still reach the terminal.
document.addEventListener("keydown", (e) => {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st?.term || st.phase === "error" || st.phase === "idle") return;
  if ((!st.opened || termMount.hidden) && st.phase === "online") return;
  const target = e.target;
  if (target instanceof Element && st.el.contains(target)) return;
  if (target instanceof Element && target.closest("input, textarea, select, [contenteditable='true']")) return;
  if (e.metaKey || e.isComposing || e.key === "Process" || e.key === "Dead") return;
  if (e.ctrlKey && !e.altKey && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "v" || e.key.toLowerCase() === "a" || e.key.toLowerCase() === "r" || e.key.toLowerCase() === "l" || e.key.toLowerCase() === "f")) return;
  if (e.altKey && !e.getModifierState?.("AltGraph")) return;
  const printable = e.key.length === 1 || [...e.key].length === 1;
  if (e.key === "Enter" || (e.key === " " && false)) {
    if (target instanceof HTMLElement && target.closest("button, a")) return;
  }
  if (!printable && e.key !== "Enter" && e.key !== "Backspace" && e.key !== "Delete") return;
  e.preventDefault();
  focusTerminal();
  if (e.key === "Backspace" || e.key === "Delete") terminalData(st, "\x7f");
  else if (e.key === "Enter") terminalData(st, "\r");
  else if (e.ctrlKey && !e.altKey) {
    const k = e.key.toUpperCase();
    if (k >= "A" && k <= "Z") terminalData(st, String.fromCharCode(k.charCodeAt(0) - 64));
    else if (k === "^") terminalData(st, "\x1e");
  } else terminalData(st, e.key);
});

document.addEventListener("paste", (e) => {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st?.term || termMount.hidden || st.el.contains(e.target)) return;
  if (e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable='true']")) return;
  const text = e.clipboardData?.getData("text");
  if (text) { e.preventDefault(); focusTerminal(); terminalData(st, text); }
});

// Keep keyboard focus in the terminal when using pointer controls.
for (const container of [actionsEl, termTabs]) {
  container.addEventListener("mousedown", (e) => {
    const st = selectedHostId ? hostState.get(selectedHostId) : null;
    if (st?.opened && e.target.closest("button")) e.preventDefault();
  });
}



// ---------------------------------------------------------------- Guided actions
let actionRunning = false;
let actionStatus = "";
let actionEndedAt = 0;
let lastActionClick = {};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function setStatus(s) {
  actionStatus = s;
  if (currentOperation && s === "") return;
  renderActions();
}

async function waitOnline(hostId, timeout = 180000) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    const st = hostState.get(hostId);
    if (st.phase === "error") throw new Error(st.host.name + " failed to start.");
    if (st.phase === "online") {
      await st.consoleReady;
      return true;
    }
    await sleep(150);
  }
  throw new Error(hostState.get(hostId).host.name + " did not start.");
}

async function typeSlowly(st, str) {
  st.consoleFilter ||= createConsoleFilter(st.host.id);
  st.consoleFilter.setEcho(str);
  for (const ch of str) {
    hostInput(st, ch);
    await sleep(ch === "\r" ? 120 : 45);
  }
}

const mark = st => st.outputCount || 0;
function since(st, m) {
  const n = mark(st) - m;
  return n > 0 ? st.textBuf.slice(-n) : "";
}
const quiet = (st, ms = 500) => performance.now() - (st.lastOutputAt || 0) >= ms && !st.consoleFilter?.pending();
const NAME_PROMPT = /What is your name, please\?[ \t]*$/i;

async function waitUntil(st, m, predicate, timeout = 15000, error = "The computer did not return to its prompt.") {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    const out = since(st, m);
    if (await predicate(out)) return out;
    if (st.phase === "error") throw new Error(st.host.name + " stopped.");
    await sleep(100);
  }
  throw new Error(error);
}

function atPrompt(st, os = effectiveOS(st), text = st.textBuf) {
  const tail = text.slice(-1200);
  if (NAME_PROMPT.test(tail)) return false;
  if (os === "su-ai") return /(?:^|[\r\n])\.[ ]?$/.test(tail);
  if (os === "bbn-tenex") return /(?:^|[\r\n])@[ ]?$/.test(tail) || /\^C\r?\n?@ *$/.test(tail);
  // ITS DDT normally prints no prompt before logging in or after logging in,
  // and prints * after running a program.
  const last = tail.split(/[\r\n]/).pop();
  return last === "" || last === "*" || last === ":" || /Happy hacking!$/.test(last);
}

async function ready(st, timeout = 12000) {
  if ((st.inputLine || []).length) {
    throw new Error("Finish or clear the command you are typing first.");
  }
  await waitUntil(st, mark(st), () => {
    const cleared = st.clearedInput && !NAME_PROMPT.test(st.textBuf);
    if (st.manualPending) {
      if ((atPrompt(st) || cleared) && quiet(st, 700) && mark(st) > st.manualPending) st.manualPending = 0;
      else return false;
    }
    return (atPrompt(st) || cleared) && quiet(st, 400);
  }, timeout, "Finish or clear the current command first.");
  if ((st.inputLine || []).length) {
    throw new Error("Finish or clear the command you are typing first.");
  }
}

async function waitCommand(st, m, os, timeout = 15000) {
  return waitUntil(st, m, out => out.length > 0 && atPrompt(st, os, out) && quiet(st, os === "mit-ai" ? 900 : 550), timeout);
}

async function command(st, str, timeout = 15000, os = effectiveOS(st)) {
  await ready(st);
  const m = mark(st);
  await typeSlowly(st, str);
  const out = await waitCommand(st, m, os, timeout);
  st.completedCommands ||= [];
  st.completedCommands.push({ os, command: str.trim(), automated: true });
  return out;
}

async function prepareDestination(source, destId) {
  const dst = hostState.get(destId);
  if (dst.phase === "idle") bootHost(destId);
  if (currentOperation) currentOperation.waitingHost = destId;
  setStatus(dst.phase === "online" ? "Waiting for " + SHORT_NAMES[destId] + " to accept connections…" :
    "Waiting for " + SHORT_NAMES[destId] + " to download and boot…");
  await waitOnline(destId);
  if (currentOperation) currentOperation.waitingHost = null;
  setStatus("Waiting for the network between " + SHORT_NAMES[source.host.id] + " and " + SHORT_NAMES[destId] + "…");
  const path = ACTION_ROUTES[source.host.id + ">" + destId] || [source.host.imp, dst.host.imp];
  const t0 = performance.now();
  while (performance.now() - t0 < 60000) {
    const imp = impState.get(dst.host.imp);
    const attached = imp?.hiReady?.[dst.host.hostIdx + 1];
    const routed = path.every(n => {
      const r = impState.get(n)?.rut;
      return r && r[dst.host.imp] !== undefined && r[source.host.imp] !== undefined;
    });
    // The first routing updates arrive before the reverse path settles,
    // and WAITS starts its network service after it starts DDT.
    const dstAge = Date.now() - (dst.onlineAt || Date.now());
    const srcAge = Date.now() - (source.onlineAt || Date.now());
    const settled = dstAge >= (destId === "su-ai" ? 18000 : 8000) && srcAge >= 5000;
    const sourceAttached = source.host.id !== "bbn-tenex" || (source.visited || []).length > 0 ||
      impState.get(source.host.imp)?.hiReady?.[source.host.hostIdx + 1] || srcAge >= 20000;
    if (routed && settled && sourceAttached && (attached || dst.reachable || dstAge >= (destId === "su-ai" ? 25000 : 12000))) break;
    await sleep(200);
  }
  setStatus("Opening Telnet connection from " + SHORT_NAMES[source.host.id] + " to " + SHORT_NAMES[destId] + "…");
}

async function quitMITTelnet(st) {
  if (!/TELNET>[ ]*$/.test(st.textBuf)) {
    const m = mark(st);
    await typeSlowly(st, "\x1e");
    await waitUntil(st, m, out => /TELNET>[ ]*$/.test(out), 6000, "MIT Telnet did not respond.");
  }
  const m = mark(st);
  await typeSlowly(st, "Q");
  let confirmed = false;
  await waitUntil(st, m, async out => {
    if (/Confirm/i.test(out) && !confirmed) {
      confirmed = true;
      await typeSlowly(st, "Y");
      return false;
    }
    return /:KILL/.test(out) && atPrompt(st, "mit-ai", out) && quiet(st, 700);
  }, 8000, "MIT Telnet did not quit.");
}

async function quitBBNTelnet(st) {
  if (!st.remote && atPrompt(st, "bbn-tenex") && quiet(st, 300)) return;
  if (!/#[ ]*$/.test(st.textBuf)) {
    const m = mark(st);
    hostInput(st, "\x1a");
    await waitUntil(st, m, out => /#[ ]*$/.test(out) && quiet(st, 200), 6000, "BBN Telnet did not respond.");
  }
  if (st.remote) {
    const m = mark(st);
    await typeSlowly(st, "DISCONNECT\r");
    await waitUntil(st, m, out => /#[ ]*$/.test(out.slice(out.indexOf("DISCONNECT") + 10)) && quiet(st, 500), 10000, "BBN Telnet did not disconnect.");
  }
  const m = mark(st);
  await typeSlowly(st, "QUIT\r");
  await waitUntil(st, m, out => atPrompt(st, "bbn-tenex", out) && quiet(st, 500), 10000, "BBN Telnet did not quit.");
}

async function connectHost(st, destId) {
  if (st.remote) throw new Error("Disconnect from the current computer first.");
  await prepareDestination(st, destId);
  const localBBN = st.host.id === "bbn-tenex";
  await ready(st);
  let insideTelnet = false;

  for (let attempt = 0; attempt < 3; attempt++) {
    st.connectionDisplay = [];
    const m = mark(st);
    const dst = hostState.get(destId);
    const cmd = localBBN ? (insideTelnet ? "" : "TELNET ") + dst.host.name + "\r" : ":NCPTN " + dst.host.octal + "\r";
    await typeSlowly(st, cmd);
    let result = "";
    try {
      await waitUntil(st, m, out => {
        if (destId === "su-ai" && st.remote === destId) {
          const idx = out.lastIndexOf('Please type "HELP ARPA');
          if (idx >= 0 && /(?:^|[\r\n])\.$/.test(out.slice(idx))) { result = "ok"; return true; }
        }
        if (destId === "bbn-tenex" && st.remote === destId) {
          // TENEX accepts a new connection but may not print its prompt until Ctrl-C.
          if (/TENEX|@|Welcome/i.test(out.replace(/Open connection to \d+/, "").replace(/BBN-TENEX is complete/i, "")) && quiet(st, 1000)) {
            result = "ok"; return true;
          }
          if (st.remote === destId && /(?:^|[\r\n])[ ]*Open[ ]*\r?\n/.test(out) && quiet(st, 2500)) {
            result = "ok"; return true;
          }
        }
        if (destId === "mit-ai" && st.remote === destId && /Happy hacking!/.test(out) && quiet(st, 600)) {
          result = "ok"; return true;
        }
        if (/Connection (?:refused|failed|rejected)|Host (?:is )?down|host is disconnected|is incomplete|Connection closed|Closed\.|can.t be opened|Host .*not responding/i.test(out) && quiet(st, 700)) {
          result = "failed"; return true;
        }
        return false;
      }, 20000, "No response from " + SHORT_NAMES[destId] + ".");
    } catch (e) {
      if (st.phase === "error") throw e;
      result = "timeout";
    }
    if (result === "ok") {
      st.remote = destId;
      st.remoteLoggedIn = false;
      dst.reachable = true;
      flushConnectionDisplay(st);
      const path = ACTION_ROUTES[st.host.id + ">" + destId];
      if (path) setRoute(st, path, "to " + SHORT_NAMES[destId]);
      st.visited ||= [];
      st.visited.push(destId);
      return;
    }
    // Reset the local Telnet client before trying again, so a failed
    // attempt never leaves the next command at a Telnet prompt.
    insideTelnet = false;
    try {
      if (localBBN) {
        if (/#[ ]*$/.test(st.textBuf)) {
          const q = mark(st);
          await typeSlowly(st, "QUIT\r");
          await waitUntil(st, q, out => atPrompt(st, "bbn-tenex", out) && quiet(st, 500), 8000);
        } else if (!( !st.remote && atPrompt(st, "bbn-tenex"))) {
          const q = mark(st);
          hostInput(st, "\x03");
          await waitUntil(st, q, out => /@[ ]*$/.test(out) && quiet(st, 500), 8000);
        }
      } else if (st.remote || result === "timeout" || !atPrompt(st, "mit-ai")) {
        await quitMITTelnet(st);
      }
    } catch (e) {
      flushConnectionDisplay(st);
      throw new Error("Connection to " + SHORT_NAMES[destId] + " failed.");
    }
    st.remote = null;
    st.remoteLoggedIn = false;
    st.route = null;
    st.inputLine = [];
    flushConnectionDisplay(st, attempt === 2);
    if (attempt < 2) {
      setStatus("Connection did not open. Waiting to retry " + SHORT_NAMES[st.host.id] + " to " + SHORT_NAMES[destId] + "…");
      updateTerminalView();
      await sleep(5000 + attempt * 3000);
      await ready(st);
      setStatus("Retrying Telnet connection from " + SHORT_NAMES[st.host.id] + " to " + SHORT_NAMES[destId] + "…");
    }
  }
  throw new Error("Could not connect to " + SHORT_NAMES[destId] + ".");
}

async function loginLocal(st) {
  if (st.loggedIn) return;
  if (st.host.id === "mit-ai") {
    await ready(st);
    const m = mark(st);
    await typeSlowly(st, ":LOGIN GUEST\r");
    await waitUntil(st, m, out => /(?:^|[\r\n]) LOGIN[ ]+GUEST[^\r\n]*\r?\n/.test(out) && quiet(st, 700), 15000, "MIT login did not complete.");
  } else if (st.host.id === "bbn-tenex") {
    await ready(st);
    const m = mark(st);
    await typeSlowly(st, "LOGIN GUEST SECRET 1\r");
    await waitUntil(st, m, out => /JOB \d+ ON TTY/.test(out) && atPrompt(st, "bbn-tenex", out) && quiet(st, 500), 15000, "BBN login did not complete.");
  }
  st.loggedIn = true;
}

async function loginStanford(st) {
  await ready(st, 15000);
  const m = mark(st);
  await typeSlowly(st, "LOGIN NET,GUE\r");
  let answered = false;
  let answerMark = 0;
  await waitUntil(st, m, async out => {
    if (!answered && NAME_PROMPT.test(out)) {
      answered = true;
      answerMark = mark(st);
      st.naming = true;
      await typeSlowly(st, "GUEST\r");
      return false;
    }
    const relevant = answered ? since(st, answerMark) : out;
    return /JOB \d+\s+Stanford/.test(out) && !NAME_PROMPT.test(relevant) &&
      /(?:^|[\r\n])\.$/.test(relevant) && quiet(st, 1000);
  }, 20000, "Stanford login did not complete.");
  st.naming = false;
  st.remoteLoggedIn = true;
}

async function disconnectHost(st) {
  if (!st.remote) throw new Error("Not connected.");
  if ((st.inputLine || []).length) throw new Error("Finish or clear the command you are typing first.");
  if (st.host.id === "mit-ai") {
    try { await ready(st, 4000); } catch (e) { if ((st.inputLine || []).length) throw e; }
    await quitMITTelnet(st);
  } else {
    try { await ready(st, 4000); } catch (e) { if ((st.inputLine || []).length) throw e; }
    await quitBBNTelnet(st);
  }
  st.remote = null;
  st.remoteLoggedIn = false;
  st.route = null;
  st.inputLine = [];
  st.manualPending = 0;
  st.waitsLoginPending = false;
}

async function executeAction(st, act) {
  if (act.when && !act.when(st)) throw new Error("That action is no longer available.");
  if (act.command) return command(st, act.command, act.id.includes("files") ? 30000 : 15000);
  if (act.dest) return connectHost(st, act.dest);
  if (act.disconnect) return disconnectHost(st);
  if (act.id === "login") return loginLocal(st);
  if (act.id === "su-login") return loginStanford(st);

  if (act.id === "bbn-login") {
    if (st.remote !== "bbn-tenex") throw new Error("Not connected to BBN.");
    if (!atPrompt(st, "bbn-tenex")) {
      const wake = mark(st);
      await typeSlowly(st, "\x03");
      await waitUntil(st, wake, out => /@[ ]*$/.test(out) && quiet(st, 500), 8000, "BBN did not show its prompt.");
    }
    // A remote TENEX prompt may follow the echoed ^C on the same line.
    let m = mark(st);
    await typeSlowly(st, "LOGIN GUEST SECRET 1\r");
    await waitUntil(st, m, out => /JOB \d+ ON TTY/.test(out) && /@[ ]*$/.test(out) && quiet(st, 600), 15000, "BBN login did not complete.");
    st.remoteLoggedIn = true;
    return;
  }
  if (act.id === "mit-login") {
    await ready(st);
    const m = mark(st);
    await typeSlowly(st, ":LOGIN GUEST\r");
    await waitUntil(st, m, out => /LOGIN[ ]+GUEST/.test(out) && out.length > 12 && quiet(st, 1500), 15000, "MIT login did not complete.");
    const out = since(st, m);
    if (/\?\?|LOGIN FAILED|NO SUCH/i.test(out)) throw new Error("MIT login failed.");
    st.remoteLoggedIn = true;
    return;
  }
  if (act.from) {
    const src = hostState.get(act.from);
    selectAndBootHost(act.from);
    await waitOnline(act.from);
    if (src.remote === "su-ai") return;
    if (src.remote) await disconnectHost(src);
    if (!src.loggedIn) await loginLocal(src);
    await executeAction(src, ACTIONS[act.from].find(a => a.id === "stanford"));
    return;
  }
  throw new Error("Unknown action.");
}

async function withActions(fn, meta = null) {
  if (actionRunning) return false;
  actionRunning = true;
  actionStatus = "";
  const op = { kind: "action", label: "Running command", initial: "Running…", state: "running", ...meta };
  currentOperation = op;
  lastOperation = null;
  renderActions();
  let ok = true;
  try {
    await fn();
  } catch (e) {
    ok = false;
    op.state = "error";
    op.error = e.message || String(e);
    actionStatus = op.error;
    console.warn("[action]", e);
  } finally {
    if (ok) {
      actionStatus = "";
      op.state = "done";
      op.result = resultText(op);
    }
    op.waitingHost = null;
    actionRunning = false;
    currentOperation = null;
    lastOperation = op;
    actionEndedAt = performance.now();
    for (const st of hostState.values()) {
      st.naming = false;
      const queued = st.actionInput || [];
      st.actionInput = [];
      if (ok) for (const data of queued) terminalData(st, data);
    }
    if (ok && op.guide) guideDone.add(op.guide);
    renderActions();
    focusTerminal();
  }
  return ok;
}

async function performAction(hostId, actionId) {
  const st = hostState.get(hostId);
  const act = (ACTIONS[hostId] || []).find(a => a.id === actionId);
  if (!st || !act) throw new Error("Unknown action.");
  await waitOnline(hostId);
  await executeAction(st, act);
}

async function runAction(hostId, actionId) {
  const st = hostState.get(hostId);
  const act = (ACTIONS[hostId] || []).find(a => a.id === actionId);
  const terminal = act?.from || hostId;
  return withActions(() => performAction(hostId, actionId), {
    kind: "action", actionId, hostId, act, terminal,
    label: act ? contextualActionLabel(hostId, act) : actionId,
    initial: act?.command ? "Running in the " + SHORT_NAMES[effectiveOS(st)] + " session; output will appear in the " + SHORT_NAMES[terminal] + " terminal…" :
      "Running; output will appear in the " + SHORT_NAMES[terminal] + " terminal…"
  });
}

// ---------------------------------------------------------------- Map
let hostHitBoxes = [];

function getNodeXY(key, W, H) {
  const padX = W < 360 ? 25 : 28, padY = 24;
  const minX = 2.4, maxX = 54.3, minY = 7.7, maxY = 35.3;
  // Use some of the spare height for readable labels without stretching the drawing on tall screens.
  const drawH = Math.min(H, Math.max(W * 0.94, Math.min(H, 240)));
  const offsetY = Math.max(0, (H - drawH) / 2);
  const proj = (pos) => [
    padX + ((pos[0] - minX) / (maxX - minX)) * (W - padX * 2),
    offsetY + padY + ((pos[1] - minY) / (maxY - minY)) * (drawH - padY * 2),
  ];
  if (typeof key === "number") {
    const imp = impByNum.get(key);
    return imp ? proj(imp.pos) : [W / 2, H / 2];
  }
  if (typeof key === "string" && key.startsWith("host:")) {
    const hid = key.slice(5);
    const h = HOSTS.find(x => x.id === hid);
    const [ix, iy] = getNodeXY(h.imp, W, H);
    const scale = Math.max(1, Math.min(1.45, W / 460));
    if (hid === "mit-ai") return [ix - 16 * scale, iy + 48 * scale];
    if (hid === "su-ai") return [ix + 35 * scale, iy + 30 * scale];
    if (hid === "bbn-tenex") return [ix - 22 * scale, iy + 34 * scale];
    return [ix, iy + 24];
  }
  return [W / 2, H / 2];
}

function pollPacketsFromSAB(now) {
  if (!sabI32) return;
  const nCh = Atomics.load(sabI32, 1);
  let sum = 0;
  for (let i = 0; i < nCh; i++) {
    const b = CHAN_BASE_I32 + i * CHAN_STRIDE_I32;
    const pkts = Atomics.load(sabI32, b + CH_TX_PACKETS);
    sum += pkts;
    const prev = lastChanPkts[i];
    if (pkts > prev) {
      const delta = pkts - prev;
      lastChanPkts[i] = pkts;
      const key = sabI32[b + CH_SRC_PORT] + "->" + sabI32[b + CH_DST_PORT];
      const edge = portPairToEdge.get(key);
      if (edge && animPackets.length < 180) {
        const spawn = Math.min(delta, 3);
        for (let k = 0; k < spawn; k++) {
          animPackets.push({
            from: edge.from,
            to: edge.to,
            t0: now + k * 45,
            dur: typeof edge.from === "string" || typeof edge.to === "string" ? 260 : 380,
            isHost: typeof edge.from === "string" || typeof edge.to === "string",
          });
        }
      }
    }
  }
  totalPackets = sum;
  pktCounter.textContent = sum.toLocaleString() + " packets";
}

function activeRouteEdges() {
  const set = new Set();
  for (const st of hostState.values()) {
    if (!st.route) continue;
    const p = st.route.path;
    for (let i = 0; i + 1 < p.length; i++) {
      set.add(Math.min(p[i], p[i + 1]) + "-" + Math.max(p[i], p[i + 1]));
    }
  }
  return set;
}

const MAP_COLOR = { bg: "#f2eee2", ink: "#292923", muted: "#777365", hist: "#bdb6a3", histText: "#777164", host: "#245b78", route: "#b65b25", packet: "#245b78" };

let mapLabelCache = null;

// Fixed positions keep each live router and computer label next to its own node.
const PRIMARY_LABELS = {
  34: ["above", 0], 4: ["above", -5], 12: ["below", -8],
  6: ["above", 0], 31: ["above", 2], 5: ["above", 3],
  16: ["above", 0], 2: ["right", 0], 11: ["right", 0],
  49: ["left", 0],
  "host:mit-ai": ["left", -12],
  "host:su-ai": ["below", 0],
  "host:bbn-tenex": ["left", 0],
};

function getMapLabels(ctx, W, H) {
  const family = '"Courier Prime"';
  const fontReady = document.fonts ? document.fonts.status : "";
  const key = W + "x" + H + family + fontReady;
  if (mapLabelCache?.key === key) return mapLabelCache.labels;

  const nodes = mapData.imps.map(imp => {
    const [x, y] = getNodeXY(imp.number, W, H);
    return { x, y, r: ACTIVE_IMP_SET.has(imp.number) ? 5.5 : 3, id: imp.number };
  });
  for (const h of HOSTS) {
    const [x, y] = getNodeXY("host:" + h.id, W, H);
    nodes.push({ x, y, r: 6, id: "host:" + h.id });
  }
  const edges = [...mapData.lines.map(([a, b]) => [a, b]), ...HOSTS.map(h => [h.imp, "host:" + h.id])];
  const segments = edges.map(([a, b]) => {
    const [x1, y1] = getNodeXY(a, W, H), [x2, y2] = getNodeXY(b, W, H);
    const active = typeof a === "string" || typeof b === "string" ||
      ACTIVE_LINES.some(([u, v]) => (u === a && v === b) || (u === b && v === a));
    return { x1, y1, x2, y2, weight: active ? 1 : 0.3 };
  });

  const items = [];
  for (const h of HOSTS) {
    items.push({ id: "host:" + h.id, host: h.id, text: h.name + " · " + h.octal, kind: "host" });
  }
  // Crowded sites get their labels first.
  const order = [6, 49, 5, 31, 11, 16, 2, 34, 4, 12];
  for (const n of order) {
    const imp = ACTIVE_IMPS.find(i => i.number === n);
    items.push({ id: n, text: imp.site, kind: "live" });
  }
  for (const imp of mapData.imps) {
    if (!ACTIVE_IMP_SET.has(imp.number)) items.push({ id: imp.number, text: imp.site, kind: "hist" });
  }

  const overlap = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) *
    Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const labels = [];
  for (const item of items) {
    const [x, y] = getNodeXY(item.id, W, H);
    const large = W >= 600;
    const size = item.kind === "hist" ? (large ? 10.5 : 9) : (large ? 13 : 11);
    const font = (item.kind === "hist" ? "400 " : "700 ") + size + "px " + family + ", monospace";
    ctx.font = font;
    const w = ctx.measureText(item.text).width + 4;
    const h = size + 3;
    const gap = item.kind === "hist" ? 5 : 9;
    const candidates = [];
    const rings = item.kind === "hist" ? [0, 8, 17] : [0, 9, 19, 32, 46];
    for (const extra of rings) {
      const d = gap + extra;
      const positions = [
        [x - w / 2, y - d - h], [x - w / 2, y + d],
        [x + d, y - h / 2], [x - d - w, y - h / 2],
        [x + d * .65, y - d * .65 - h], [x - d * .65 - w, y - d * .65 - h],
        [x + d * .65, y + d * .65], [x - d * .65 - w, y + d * .65],
      ];
      positions.forEach(([cx, cy], i) => candidates.push({ x: cx, y: cy, w, h, extra, i }));
    }
    let best = null;
    let fixed = PRIMARY_LABELS[item.id];
    if (item.id === "host:mit-ai" && W < 440) fixed = ["above", -28];
    if (fixed && W >= 340) {
      const [dir, dx] = fixed;
      let cx, cy;
      if (dir === "above") { cx = x - w / 2; cy = y - 9 - h; }
      else if (dir === "below") { cx = x - w / 2; cy = y + 9; }
      else if (dir === "left") { cx = x - 10 - w; cy = y - h / 2; }
      else { cx = x + 10; cy = y - h / 2; }
      cx = Math.max(3, Math.min(W - w - 3, cx + dx));
      cy = Math.max(3, Math.min(H - h - 3, cy));
      labels.push({ ...item, x: cx, y: cy, w, h, font, nx: x, ny: y });
      continue;
    }
    for (const c of candidates) {
      let score = c.extra * 1.8 + c.i * .25;
      let collision = false;
      if (c.x < 3 || c.y < 3 || c.x + c.w > W - 3 || c.y + c.h > H - 3) {
        collision = true;
        score += 1000 + Math.max(0, 3 - c.x) * 30 + Math.max(0, 3 - c.y) * 30 +
          Math.max(0, c.x + c.w - W + 3) * 30 + Math.max(0, c.y + c.h - H + 3) * 30;
      }
      for (const l of labels) {
        const area = overlap(c, { x: l.x - 1, y: l.y - 1, w: l.w + 2, h: l.h + 2 });
        if (area > 0) { collision = true; score += 300 + area * 12; }
      }
      for (const n of nodes) {
        const area = overlap(c, { x: n.x - n.r - 1, y: n.y - n.r - 1, w: n.r * 2 + 2, h: n.r * 2 + 2 });
        if (area > 0) { collision = true; score += (n.id === item.id ? 100 : 180) + area * 10; }
      }
      for (const e of segments) {
        const len = Math.hypot(e.x2 - e.x1, e.y2 - e.y1);
        const steps = Math.max(1, Math.ceil(len / 3));
        let hits = 0;
        for (let j = 0; j <= steps; j++) {
          const px = e.x1 + (e.x2 - e.x1) * j / steps;
          const py = e.y1 + (e.y2 - e.y1) * j / steps;
          if (px >= c.x && px <= c.x + c.w && py >= c.y && py <= c.y + c.h) hits++;
        }
        score += hits * 3 * e.weight;
      }
      if (!best || score < best.score) best = { ...c, score, collision };
    }
    if (item.kind === "hist" && (W < 340 || best.collision || best.score > 65)) continue;
    labels.push({ ...item, ...best, font, nx: x, ny: y });
  }
  mapLabelCache = { key, labels };
  return labels;
}

function drawMap(now) {
  const rect = mapWrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(200, Math.floor(rect.width));
  const H = Math.max(120, Math.floor(rect.height));
  if (mapCanvas.width !== Math.floor(W * dpr) || mapCanvas.height !== Math.floor(H * dpr)) {
    mapCanvas.width = Math.floor(W * dpr);
    mapCanvas.height = Math.floor(H * dpr);
  }
  const ctx = mapCanvas.getContext("2d");
  const C = MAP_COLOR;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  pollPacketsFromSAB(now);
  const routeEdges = activeRouteEdges();

  const line = (a, b) => {
    const [x1, y1] = getNodeXY(a, W, H), [x2, y2] = getNodeXY(b, W, H);
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  };
  ctx.lineWidth = 1;
  ctx.strokeStyle = C.hist;
  for (const [a, b] of mapData.lines) {
    if (ACTIVE_LINES.some(([u, v]) => (u === a && v === b) || (u === b && v === a))) continue;
    line(a, b);
  }

  for (const [a, b] of ACTIVE_LINES) {
    const routed = (impState.get(a)?.rut?.[b] !== undefined) && (impState.get(b)?.rut?.[a] !== undefined);
    const onRoute = routeEdges.has(Math.min(a, b) + "-" + Math.max(a, b));
    ctx.lineWidth = onRoute ? 6 : 1.5;
    ctx.strokeStyle = onRoute ? C.route : routed ? C.ink : C.muted;
    ctx.setLineDash(routed || onRoute ? [] : [4, 3]);
    line(a, b);
    ctx.setLineDash([]);
  }

  for (const h of HOSTS) {
    const st = hostState.get(h.id);
    ctx.lineWidth = 1.3;
    ctx.strokeStyle = st.phase === "online" ? C.host : C.muted;
    ctx.setLineDash(st.phase === "online" ? [] : [3, 3]);
    line(h.imp, "host:" + h.id);
    ctx.setLineDash([]);
  }

  for (const imp of mapData.imps) {
    if (ACTIVE_IMP_SET.has(imp.number)) continue;
    const [x, y] = getNodeXY(imp.number, W, H);
    ctx.fillStyle = C.bg;
    ctx.strokeStyle = C.hist;
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(x, y, 2.7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }

  for (let i = animPackets.length - 1; i >= 0; i--) {
    const p = animPackets[i];
    const u = (now - p.t0) / p.dur;
    if (u < 0) continue;
    if (u >= 1) { animPackets.splice(i, 1); continue; }
    const [x1, y1] = getNodeXY(p.from, W, H);
    const [x2, y2] = getNodeXY(p.to, W, H);
    ctx.fillStyle = C.packet;
    ctx.beginPath();
    ctx.arc(x1 + (x2 - x1) * u, y1 + (y2 - y1) * u, 2, 0, Math.PI * 2);
    ctx.fill();
  }

  for (const imp of ACTIVE_IMPS) {
    const [x, y] = getNodeXY(imp.number, W, H);
    const st = impState.get(imp.number);
    const nRoutes = st ? Object.keys(st.rut).length : 0;
    ctx.fillStyle = nRoutes > 1 ? C.ink : C.bg;
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x, y, 4.8, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    if (nRoutes > 1) {
      ctx.fillStyle = C.bg;
      ctx.beginPath(); ctx.arc(x, y, 1.6, 0, Math.PI * 2); ctx.fill();
    }
  }

  hostHitBoxes = [];
  for (const h of HOSTS) {
    const [hx, hy] = getNodeXY("host:" + h.id, W, H);
    const st = hostState.get(h.id);
    const isSel = selectedHostId === h.id;
    const isOnline = st.phase === "online";
    hostHitBoxes.push({ id: h.id, x: hx - 10, y: hy - 10, w: 20, h: 20 });
    ctx.fillStyle = isSel || isOnline ? C.host : C.bg;
    ctx.strokeStyle = C.host;
    ctx.lineWidth = 1.5;
    ctx.fillRect(hx - 5, hy - 5, 10, 10);
    ctx.strokeRect(hx - 5, hy - 5, 10, 10);
    if (isSel) ctx.strokeRect(hx - 8, hy - 8, 16, 16);
  }

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const l of getMapLabels(ctx, W, H)) {
    const color = l.kind === "host" ? C.host : l.kind === "hist" ? C.histText : C.ink;
    const cx = l.x + l.w / 2, cy = l.y + l.h / 2;
    ctx.font = l.font;
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = C.bg;
    ctx.strokeText(l.text, cx, cy);
    ctx.fillStyle = color;
    ctx.fillText(l.text, cx, cy);
    if (l.host) hostHitBoxes.push({ id: l.host, x: l.x, y: l.y, w: l.w, h: l.h });
  }
  ctx.textBaseline = "alphabetic";
  requestAnimationFrame(drawMap);
}

if (document.fonts) {
  Promise.all([
    document.fonts.load('700 11px "Courier Prime"'),
    document.fonts.load('400 11px "Courier Prime"'),
    document.fonts.load('400 16px "IBM Plex Mono"'),
  ]).then(() => {
    mapLabelCache = null;
    for (const st of hostState.values()) {
      if (st.term && st.opened) {
        const size = st.term.options.fontSize;
        st.term.options.fontSize = size + 1;
        st.term.options.fontSize = size;
        st.term.options.fontFamily = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
        try { st.fit.fit(); } catch {}
      }
    }
  }).catch(() => {});
}

mapCanvas.addEventListener("click", (ev) => {
  const rect = mapCanvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  for (const b of hostHitBoxes) {
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      selectAndBootHost(b.id);
      return;
    }
  }
});
mapCanvas.addEventListener("mousemove", (ev) => {
  const rect = mapCanvas.getBoundingClientRect();
  const x = ev.clientX - rect.left;
  const y = ev.clientY - rect.top;
  const hit = hostHitBoxes.some(b => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h);
  mapCanvas.style.cursor = hit ? "pointer" : "default";
});

window.addEventListener("resize", () => {
  const st = hostState.get(selectedHostId);
  if (st?.fit && st.opened) { st.fit.fit(); st.term?.scrollToBottom(); }
});
if (window.ResizeObserver) {
  new ResizeObserver(() => {
    const st = hostState.get(selectedHostId);
    if (st?.fit && st.opened) { try { st.fit.fit(); } catch {} }
  }).observe(termMount);
}

function terminalTranscript(st) {
  if (!st.term || !st.opened) return cleanBootText(st.host.id, st.displayBuf || st.pendingBytes?.join("") || "");
  const b = st.term.buffer.active;
  const lines = [];
  for (let i = 0; i < b.length; i++) {
    const l = b.getLine(i);
    if (!l) continue;
    const text = l.translateToString(true);
    if (l.isWrapped && lines.length) lines[lines.length - 1] += text;
    else lines.push(text);
  }
  return lines.join("\n").replace(/\s+$/, "");
}

window.__arpanet = {
  getState: () => ({
    totalPackets,
    actionRunning,
    actionStatus,
    selectedHostId,
    imps: Object.fromEntries([...impState.entries()].map(([n, s]) => [n, {
      started: s.started,
      routes: Object.keys(s.rut).map(Number),
      hiReady: s.hiReady,
    }])),
    hosts: Object.fromEntries([...hostState.entries()].map(([id, s]) => [id, {
      phase: s.phase,
      onlineMs: s.onlineMs,
      backend: s.backend,
      error: s.error || null,
      loggedIn: s.loggedIn,
      remote: s.remote,
      textTail: s.textBuf.slice(-800),
      textBuf: s.textBuf,
        remoteLoggedIn: s.remoteLoggedIn,
        raw: s.rawBuf || "",
        display: terminalTranscript(s),
        completedCommands: s.completedCommands || [],
    }])),
  }),
  getGhost: () => {
    const el = document.getElementById("terminal-ghost");
    return { guide: [...guideDone], prompt: currentGhost,
      visible: !!el && !el.hidden, text: el && !el.hidden ? el.innerText : "",
      rect: el && !el.hidden ? el.getBoundingClientRect().toJSON() : null };
  },
  bootHost: (id) => selectAndBootHost(id),
  runAction: (id, action) => runAction(id, action),
  sendInput: (id, str) => {
    const st = hostState.get(id);
    if (!st || !st.conSAB) return false;
    hostInput(st, str);
    return true;
  },
};


// ---------------------------------------------------------------- Guided tour
async function localSession(id) {
  const st = hostState.get(id);
  selectAndBootHost(id);
  if (st.phase !== "online") {
    if (currentOperation) currentOperation.waitingHost = id;
    setStatus("Waiting for " + SHORT_NAMES[id] + " to download and boot…");
  }
  await waitOnline(id);
  if (currentOperation) currentOperation.waitingHost = null;
  if (!st.remote && st.telnetMode && st.phase === "online") {
    await leaveTelnet(st);
  }
  if (st.remote) {
    setStatus("Disconnecting " + SHORT_NAMES[id] + " from " + SHORT_NAMES[st.remote] + "…");
    await disconnectHost(st);
  }
  if (!st.loggedIn) {
    setStatus("Logging in to " + SHORT_NAMES[id] + " as GUEST…");
    await loginLocal(st);
  }
  if (currentOperation) setStatus("Running commands in the " + SHORT_NAMES[id] + " terminal…");
  return st;
}
async function connectIfNeeded(id, dest) {
  const st = hostState.get(id);
  if (st.remote === dest) {
    selectAndBootHost(id);
  } else {
    await localSession(id);
    await connectHost(st, dest);
  }
  if (!st.remoteLoggedIn) {
    setStatus("Logging in to " + SHORT_NAMES[dest] + " from " + SHORT_NAMES[id] + "…");
    const login = dest === "su-ai" ? "su-login" : dest === "mit-ai" ? "mit-login" : "bbn-login";
    await executeAction(st, ACTIONS[id].find(a => a.id === login));
  }
  setStatus("Running command; output will appear in the " + SHORT_NAMES[id] + " terminal…");
  return st;
}

const guideDone = new Set();
let guideOpen = false;
const GUIDE = [
  { id: "login", label: "Log in to MIT as GUEST", terminal: "mit-ai",
    run: async () => { await localSession("mit-ai"); } },
  { id: "who", label: "List users logged in to MIT (:WHO)", terminal: "mit-ai",
    run: async () => { const st = await localSession("mit-ai"); await command(st, ":WHO\r"); } },
  { id: "stanford", label: "Connect from MIT to Stanford and list its jobs", terminal: "mit-ai",
    run: async () => { const st = await connectIfNeeded("mit-ai", "su-ai"); await command(st, "SYSTAT\r"); } },
  { id: "bbn", label: "Connect from BBN to MIT and list its users", terminal: "bbn-tenex",
    run: async () => { const st = await connectIfNeeded("bbn-tenex", "mit-ai"); await command(st, ":WHO\r"); } },
  { id: "files", label: "List MIT Spacewar files (:LISTF . SPCWAR)", terminal: "mit-ai",
    run: async () => { const st = await localSession("mit-ai"); await command(st, ":LISTF . SPCWAR\r", 30000); } },
];

function observeGuide() {
  observeGhostGuides();
  const mit = hostState.get("mit-ai");
  if (mit.loggedIn && quiet(mit, 450) &&
      (/(?:^|[\r\n]) LOGIN[ ]+GUEST[^\r\n]*\r?\n/.test(mit.textBuf))) {
    guideDone.add("login");
  } else if (mit.loggedIn && !mit.ghostRecords?.length && quiet(mit, 900) &&
             /LOGIN[ \t]+GUEST[ \t]+\d+/.test(mit.textBuf)) {
    guideDone.add("login");
  }
  for (const st of hostState.values()) {
    const m = st.manualCommand;
    if (m && mark(st) > m.mark && quiet(st, 900) && atPrompt(st)) {
      st.completedCommands ||= [];
      st.completedCommands.push({ os: m.os, command: m.line });
      st.manualCommand = null;
    }
    for (const c of st.completedCommands || []) {
      if (c.observed) continue;
      c.observed = true;
      // Automated entries selected from the menu also complete their corresponding step.
      if (!c.automated) continue;
      if (st.host.id === "mit-ai" && c.os === "mit-ai") {
        if (/^:WHO\b/i.test(c.command)) guideDone.add("who");
        if (/^:LISTF\b/i.test(c.command)) guideDone.add("files");
      }
    }
  }
}
function duplicateGuideAction(hostId, act) {
  const key = hostId + ":" + act.id;
  return ({
    "mit-ai:login": "login",
    "mit-ai:who": "who",
    "mit-ai:stanford": "stanford",
    "mit-ai:files": "files",
    "su-ai:from-mit": "stanford",
    "mit-ai:su-jobs": "stanford",
    "bbn-tenex:mit": "bbn"
  })[key];
}

function liveOperationText(op) {
  if (!op) return "";
  if (op.state === "running" && op.waitingHost) {
    const st = hostState.get(op.waitingHost);
    if (st.phase === "downloading") {
      if (st.progress.cached) return "Waiting for saved " + SHORT_NAMES[st.host.id] + " disk to load…";
      const pct = st.progress.total ? Math.min(100, Math.round(100 * st.progress.loaded / st.progress.total)) : 0;
      return "Waiting for " + SHORT_NAMES[st.host.id] + " disk download (" + pct + "%)…";
    }
    if (st.phase !== "online") return "Waiting for " + SHORT_NAMES[st.host.id] + " to boot…";
  }
  return operationText(op);
}

function renderGuide() {
  observeGuide();
  const panel = document.getElementById("guide");
  const toggle = document.getElementById("guide-toggle");
  panel.hidden = !guideOpen;
  toggle.setAttribute("aria-expanded", String(guideOpen));
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  const extras = availableActions().filter(act => act.disconnect || !duplicateGuideAction(selectedHostId, act));
  const op = currentOperation || lastOperation;
  const bootText = "";
  updateGoalButton();
  const sig = JSON.stringify([jumpedStep, guideOpen, actionRunning, [...guideDone], selectedHostId, st?.phase, st?.remote,
    extras.map(a => contextualActionLabel(selectedHostId, a)), op, liveOperationText(op), bootText]);
  if (renderGuide.sig === sig) return;
  renderGuide.sig = sig;
  const list = document.getElementById("guide-steps");
  list.innerHTML = "";
  const next = selectedGuideStep();
  GUIDE.forEach((step, i) => {
    const li = document.createElement("li");
    const active = currentOperation?.guide === step.id;
    const latest = lastOperation?.guide === step.id;
    // Keep the sequence readable while running, but only expose the active step as a control.
    const b = document.createElement(actionRunning ? "div" : "button");
    if (!actionRunning) b.type = "button";
    b.dataset.guide = step.id;
    b.className = "guide-step" + (guideDone.has(step.id) ? " done" : "") +
      (active ? " running" : "") + (!actionRunning && next?.id === step.id ? " next" : "");
    const num = document.createElement("span");
    num.className = "guide-num";
    num.textContent = guideDone.has(step.id) && !active ? "✓" : String(i + 1);
    const body = document.createElement("span");
    body.className = "guide-body";
    const label = document.createElement("span");
    label.className = "guide-label";
    label.textContent = step.label;
    body.appendChild(label);
    if (active || (latest && lastOperation?.state === "error")) {
      const detail = document.createElement("span");
      detail.className = "guide-detail";
      detail.setAttribute("role", "status");
      detail.textContent = liveOperationText(op);
      body.appendChild(detail);
    }
    b.append(num, body);
    if (!actionRunning) b.onclick = async event => {
      if (event.detail > 1 || actionRunning) return;
      guideOpen = false;
      jumpedStep = step.id;
      renderActions();
      const ok = await withActions(step.run, {
        kind: "guide", guide: step.id, terminal: step.terminal, label: step.label,
        initial: "Starting…"
      });
      if (ok) jumpedStep = null;
      renderGuide();
      renderGhost();
      focusTerminal();
    };
    li.appendChild(b);
    list.appendChild(li);
  });

  const extra = document.getElementById("guide-extra");
  extra.innerHTML = "";
  const separate = op && !op.guide;
  if (separate) {
    const block = document.createElement("div");
    block.className = "running-operation";
    const label = document.createElement("div");
    label.className = "running-label";
    label.textContent = op.label;
    const line = operationLine(op);
    line.textContent = liveOperationText(op);
    block.append(label, line);
    extra.appendChild(block);
  }
  if (!actionRunning && extras.length) {
    const row = document.createElement("div");
    row.className = "actions";
    for (const act of extras) row.appendChild(makeActionButton(selectedHostId, act));
    extra.appendChild(row);
  }
  if (bootText || st?.phase === "error") {
    const n = document.createElement("div");
    n.className = "operation-status";
    n.textContent = bootText || st.host.name + " failed to boot. Reload the page to retry.";
    extra.appendChild(n);
  }
  extra.hidden = !extra.children.length;
}
function updateGoalButton() {
  const toggle = document.getElementById("guide-toggle");
  let step = selectedGuideStep();
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!jumpedStep && st?.host.id === "bbn-tenex" && !guideDone.has("bbn") && step) {
    step = GUIDE.find(s => s.id === "bbn");
  }
  let text;
  if (!step) {
    text = GUIDE.length + " of " + GUIDE.length + " ✓";
  } else {
    const names = {
      login: "Log in to MIT",
      who: "List MIT users",
      stanford: "Connect to Stanford",
      bbn: "Connect from BBN to MIT",
      files: "List MIT Spacewar files"
    };
    let name = names[step.id];
    if (step.id === "login" && hostState.get("mit-ai").phase !== "online") name = "Boot MIT and log in";
    text = "Goal " + (GUIDE.indexOf(step) + 1) + " of " + GUIDE.length + ": " + name;
  }
  const sig = text + guideOpen;
  if (toggle.dataset.sig === sig) return;
  toggle.dataset.sig = sig;
  toggle.innerHTML = '<span></span><span class="goal-chevron" aria-hidden="true"></span>';
  toggle.firstChild.textContent = text;
}

document.addEventListener("pointerdown", e => {
  if (!guideOpen) return;
  if (e.target.closest("#guide, #guide-toggle")) return;
  guideOpen = false;
  renderActions();
});
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && guideOpen) {
    guideOpen = false;
    renderActions();
    document.getElementById("guide-toggle").focus();
  }
});

document.getElementById("guide-toggle").addEventListener("click", () => {
  guideOpen = !guideOpen;
  renderActions();
  if (!guideOpen) focusTerminal();
});
document.getElementById("guide").addEventListener("mousedown", e => {
  if (e.target.closest("button") && selectedHostId) e.preventDefault();
});

// ---------------------------------------------------------------- Inline terminal prompts
let jumpedStep = null;
let currentGhost = null;
let ghostFilling = false;

function selectedGuideStep() {
  if (jumpedStep && guideDone.has(jumpedStep)) jumpedStep = null;
  if (jumpedStep) return GUIDE.find(s => s.id === jumpedStep);
  return GUIDE.find(s => !guideDone.has(s.id)) || null;
}

function ghostTail(st) {
  return (st.displayBuf || st.textBuf || "").slice(-4000).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
}

function mitTelnetHostPrompt(st) {
  if (st.host.id !== "mit-ai" || st.remote || st.telnetMode !== "host") return false;
  return true;
}

function trackGhostOutput(st, text) {
  const combined = (st.ghostScan || "") + text;
  const previousLength = (st.ghostScan || "").length;
  const events = [];
  const scan = (re, fn) => {
    for (const m of combined.matchAll(re)) {
      const end = m.index + m[0].length;
      if (end > previousLength) events.push({ end, fn });
    }
  };
  if (st.host.id === "mit-ai") {
    scan(/User TELNET(?:\.\d+)?/g, () => { st.telnetMode = "starting"; });
    scan(/Open connection to/g, () => {
      // A connection command already containing a host prints that host itself.
      st.telnetMode = "host";
    });
    scan(/Trying\.\.\./g, () => { st.telnetMode = "connecting"; });
    scan(/TELNET>[ ]*/g, () => { st.telnetMode = "command"; });
    scan(/Confirm\?/g, () => { st.telnetConfirm = true; });
    scan(/(?:^|[\r\n]):KILL[ ]*/g, () => {
      if (st.telnetMode) { st.telnetMode = null; st.telnetConfirm = false; }
    });
    scan(/LOGIN\?[ ]/g, () => { st.ddtLoginPrompt = true; });
    scan(/QUIT\?[ ]/g, () => { st.ddtQuitPrompt = true; });
  } else if (st.host.id === "bbn-tenex") {
    scan(/User Telnet[^\r\n]*/g, () => { st.telnetMode = "bbn"; });
  }
  events.sort((a, b) => a.end - b.end);
  for (const e of events) e.fn();
  st.ghostScan = combined.slice(-160);

  for (const rec of st.ghostRecords || []) {
    rec.out = (rec.out + text).slice(-16000);
  }
}

function destinationForInput(st, line) {
  const value = line.trim().toUpperCase();
  if (st.host.id === "mit-ai" && !st.remote) {
    let arg = null;
    const m = value.match(/^:(?:NCPTN|TELNET|TN)\s+(\S+)$/);
    if (m) arg = m[1];
    else if (mitTelnetHostPrompt(st)) arg = value;
    if (arg === "13") return "su-ai";
    if (arg === "361") return "bbn-tenex";
  }
  if (st.host.id === "bbn-tenex" && !st.remote) {
    let arg = null;
    const m = value.match(/^TELNET\s+(\S+)$/);
    if (m) arg = m[1];
    else if (st.telnetMode === "bbn") arg = value;
    if (arg === "MIT-AI" || arg === "206") return "mit-ai";
    if (arg === "SU-AI" || arg === "13") return "su-ai";
  }
  return null;
}

function destinationReady(st, id) {
  const dst = hostState.get(id);
  if (dst.phase !== "online") return false;
  const srcAge = Date.now() - (st.onlineAt || Date.now());
  if (srcAge < 5000) return false;
  if (st.host.id === "bbn-tenex" && !(st.visited || []).length) {
    const srcImp = impState.get(st.host.imp);
    const attached = srcImp?.hiReady?.[st.host.hostIdx + 1];
    if (!attached && srcAge < 20000) return false;
  }
  if (dst.reachable) return true;
  const path = ACTION_ROUTES[st.host.id + ">" + id];
  const imp = impState.get(dst.host.imp);
  const age = Date.now() - (dst.onlineAt || Date.now());
  const routed = !path || path.every(n => {
    const r = impState.get(n)?.rut;
    return r && r[dst.host.imp] !== undefined && r[st.host.imp] !== undefined;
  });
  return age >= (id === "su-ai" ? 18000 : 8000) && routed &&
    (!!imp?.hiReady?.[dst.host.hostIdx + 1] || age >= (id === "su-ai" ? 25000 : 12000));
}

function recordGhostInput(st, data) {
  if (st.host.id === "mit-ai" && !st.remote && st.telnetMode && data.includes("\x1a")) {
    st.telnetMode = null;
    st.telnetConfirm = false;
    st.ghostWait = null;
  }
  let line = (st.inputLine || []).join("");
  const normalized = data.replace(/\r\n/g, "\r");
  for (const ch of normalized) {
    if (ch === "\r" || ch === "\n") {
      const rec = {
        line: line.trim(), os: effectiveOS(st), local: !st.remote,
        loggedIn: st.remote ? st.remoteLoggedIn : st.loggedIn,
        at: performance.now(), out: "", dest: destinationForInput(st, line)
      };
      (st.ghostRecords ||= []).push(rec);
      st.ghostWait = rec;
      st.ghostError = "";
      line = "";
      if (st.host.id === "mit-ai" && mitTelnetHostPrompt(st) && rec.line) {
        st.telnetSubmitted = true;
      }
    } else if (ch === "\x7f" || ch === "\b") line = line.slice(0, -1);
    else if (ch < " ") {
      if (ch === "\x07" || ch === "\x03" || ch === "\x15" || ch === "\x1a" || ch === "\x1e") line = "";
    } else line += ch;
  }
}

let bypassGhostIntercept = false;
function interceptGhostInput(st, data) {
  if (bypassGhostIntercept || actionRunning) return false;
  const idx = data.search(/[\r\n]/);
  if (idx < 0) return false;
  const line = (st.inputLine || []).join("") + data.slice(0, idx);
  const dest = destinationForInput(st, line);
  if (!dest) return false;
  const rest = data.slice(idx);
  const ready = destinationReady(st, dest);
  const retryable = st.host.id === "bbn-tenex" && /^(?:\r\n|\r|\n)$/.test(rest);
  if (ready && !retryable) return false;

  if (idx > 0) {
    bypassGhostIntercept = true;
    try { terminalData(st, data.slice(0, idx)); }
    finally { bypassGhostIntercept = false; }
  }
  withActions(async () => {
    if (!ready) {
      await prepareDestination(st, dest);
      if (!retryable) {
        bypassGhostIntercept = true;
        try { sendDeferredGhostInput(st, rest); }
        finally { bypassGhostIntercept = false; }
        return;
      }
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const m = mark(st);
      if (attempt === 0) {
        sendDeferredGhostInput(st, rest);
      } else {
        for (const ch of line.trim().replace(/^TELNET\s+/i, "")) {
          terminalBypass(st, ch);
          await sleep(30);
        }
        sendDeferredGhostInput(st, "\r");
      }
      let failed = false;
      try {
        await waitUntil(st, m, out => {
          if (st.remote === dest) return true;
          if (/is incomplete|host is disconnected|Connection (?:refused|failed|rejected)|Host (?:is )?down|Connection closed/i.test(out) &&
              /#[ ]*$/.test(out) && quiet(st, 300)) {
            failed = true;
            return true;
          }
          return false;
        }, 25000, "No response from " + SHORT_NAMES[dest] + ".");
      } catch (e) {
        return;
      }
      if (!failed) {
        st.visited ||= [];
        st.visited.push(dest);
        return;
      }
      if (attempt === 2) return;
      setStatus("Connection did not open. Retrying " + SHORT_NAMES[dest] + "…");
      await sleep(4000);
      if (st.remote || !/#[ ]*$/.test(st.textBuf)) return;
    }
  }, { kind: "action", label: "Connect to " + SHORT_NAMES[dest], terminal: st.host.id,
       initial: ready ? "Connecting to " + SHORT_NAMES[dest] + "…" : "Starting " + hostState.get(dest).host.name + "…",
       connectionWait: true });
  return true;
}

function terminalBypass(st, data) {
  recordGhostInput(st, data);
  hostInput(st, data);
}

function sendDeferredGhostInput(st, data) {
  recordGhostInput(st, data);
  st.manualPending = mark(st);
  st.manualAt = performance.now();
  st.manualCommand = { line: (st.inputLine || []).join("").trim(), os: effectiveOS(st), mark: mark(st) };
  hostInput(st, data.replace(/\r\n|\n/g, "\r"));
}

function observeGhostGuides() {
  for (const st of hostState.values()) {
    const records = st.ghostRecords || [];
    const keep = [];
    for (const rec of records) {
      const age = performance.now() - rec.at;
      const out = rec.out;
      const settled = out.length > 0 && quiet(st, 450);
      if (st.remote === "mit-ai" && rec.os === "mit-ai" && /^:LOGIN\s+GUEST$/i.test(rec.line) &&
          /GUEST\d+|\bLOGIN\s+GUEST\s+\d+/i.test(out.split(/\r?\n/).slice(1).join("\n"))) {
        st.remoteLoggedIn = true;
      }
      if (st.remote === "mit-ai" && rec.os === "mit-ai" && /^:LOGIN\s+GUEST$/i.test(rec.line) &&
          settled && !/\?|FAILED|NO SUCH/i.test(out)) {
        st.remoteLoggedIn = true;
      }

      let done = null;
      const c = rec.line.toUpperCase().replace(/\s+/g, " ");
      if (st.host.id === "mit-ai" && rec.local && rec.loggedIn) {
        if (/^:WHO\b/.test(c) && /(?:^|[\r\n])(?:[A-Z]\d+\s|.*:KILL)/.test(out) && settled) done = "who";
        if (/^:LISTF\s+\.\s+SPCWAR/i.test(c) && /FREE BLOCKS|SPCWAR/.test(out.split(/\n/).slice(1).join("\n")) && settled) done = "files";
      }
      if (st.host.id === "mit-ai" && !rec.local && rec.os === "su-ai" && c === "SYSTAT" &&
          /JOB QUEUE|UPTIME/.test(out) && settled) done = "stanford";
      if (st.host.id === "bbn-tenex" && !rec.local && rec.os === "mit-ai" && /^:WHO\b/.test(c) &&
          /:KILL|[TD]\d+\s/.test(out) && settled) done = "who-bbn";
      if (done === "who-bbn") done = "bbn";
      if (done) guideDone.add(done);

      if (!done && age < 35000 && !(settled && age > 2500)) keep.push(rec);
    }
    st.ghostRecords = keep;

    const tail = ghostTail(st);
    if (st.host.id === "bbn-tenex" && st.telnetMode === "bbn" && !st.remote &&
        /(?:^|[\r\n])@[ ]?$/.test(tail)) st.telnetMode = null;
    if (st.loggedIn) {
      st.ddtLoginPrompt = false;
    }
  }
}

function sizeLabel(id) {
  const dst = hostState.get(id);
  if (dst.phase === "idle") return " · " + (dst.host.downloadMB < 10 ? dst.host.downloadMB : Math.round(dst.host.downloadMB)) + " MB";
  return "";
}

function connectGhost(st, dest, hostPrompt = false) {
  const h = hostState.get(dest).host;
  let cmd;
  if (st.host.id === "mit-ai") cmd = hostPrompt ? h.octal : ":NCPTN " + h.octal;
  else cmd = hostPrompt ? h.name : "TELNET " + h.name;
  return { cmd, label: (hostPrompt ? "" : "connect to ") + SHORT_NAMES[dest] + sizeLabel(dest), dest };
}

function switchGhost(dest) {
  return { go: dest, label: "Go to " + SHORT_NAMES[dest] + sizeLabel(dest) };
}

function controlGhost(cmd, key, label, extra = {}) {
  return { cmd, key, label, control: true, ...extra };
}

function loginGhost(os) {
  if (os === "mit-ai") return { cmd: ":LOGIN GUEST", label: "log in" };
  if (os === "bbn-tenex") return { cmd: "LOGIN GUEST SECRET 1", label: "log in" };
  return { cmd: "LOGIN NET,GUE", label: "log in to Stanford" };
}

function disconnectGhost(st) {
  const back = "return to " + SHORT_NAMES[st.host.id];
  if (st.host.id === "mit-ai") return controlGhost("Ctrl-^", "\x1e", back, { disconnect: true });
  return controlGhost("Ctrl-Z", "\x1a", back, { disconnect: true });
}

function ghostFor(st) {
  if (!st || st.phase !== "online" || !st.opened || st.consoleStarting) return null;
  const step = selectedGuideStep();
  const tail = ghostTail(st);
  const id = st.host.id;
  const os = effectiveOS(st);
  const waiting = st.ghostWait;
  const elapsed = waiting ? performance.now() - waiting.at : Infinity;

  // Subprogram prompts take precedence over the main sequence.
  if (NAME_PROMPT.test(st.textBuf)) {
    if (!step) return null;
    return { cmd: "GUEST", label: "name" };
  }
  if (id === "mit-ai" && st.telnetConfirm && /Confirm\?[ ]*$/.test(tail)) {
    return controlGhost("Y", "Y", "quit Telnet");
  }
  if (id === "mit-ai" && /TELNET>[ ]*$/.test(tail) && st.telnetMode) {
    st.telnetConfirm = false;
    return controlGhost("Q", "Q", "quit Telnet");
  }
  if (mitTelnetHostPrompt(st)) {
    const lastOpen = tail.lastIndexOf("Open connection to");
    const after = lastOpen >= 0 ? tail.slice(lastOpen + "Open connection to".length) : "";
    const typed = (st.inputLine || []).join("");
    const leftover = after.replace(/\r/g, "");
    const polluted = !typed && leftover.trim().length > 0;
    if (polluted || (typed && !"13".startsWith(typed) && !"361".startsWith(typed))) {
      // A bare :NCPTN leaves part of its own name in ITS Telnet's host prompt.
      // Offer a reset, then the Stanford address.
      return { cmd: "Backspace", label: "then 13 Stanford", control: true,
               key: "\x7f", resetHost: true, escapeTelnet: true };
    }
    let dest = "su-ai";
    if (typed && "361".startsWith(typed)) dest = "bbn-tenex";
    return { ...connectGhost(st, dest, true), escapeTelnet: true, telnetHost: true };
  }
  const bbnLine = tail.split(/[\r\n]/).pop();
  if (id === "bbn-tenex" && st.telnetMode === "bbn" && /^#/.test(bbnLine)) {
    const content = bbnLine.slice(1).trim().toUpperCase();
    const reset = { cmd: "Ctrl-Z", key: "\x1a", control: true, label: "clear line",
                    resetHost: false, abort: false, clearBBN: true, escapeBBN: true };
    if (st.remote) {
      if (!content) return { cmd: "DISCONNECT", label: "disconnect", escapeBBN: true };
    } else {
      if (st.bbnLeftRemote || !step) {
        if (!content || "QUIT".startsWith(content)) return { cmd: "QUIT", label: "quit Telnet" };
        return reset;
      }
      const suggested = step.id === "stanford" ? "su-ai" : "mit-ai";
      let dest = suggested;
      if (content && "SU-AI".startsWith(content)) dest = "su-ai";
      else if (content && "MIT-AI".startsWith(content)) dest = "mit-ai";
      const g = connectGhost(st, dest, true);
      if (content && !g.cmd.startsWith(content) && !"QUIT".startsWith(content)) return reset;
      if (content && "QUIT".startsWith(content) && !g.cmd.startsWith(content))
        return { cmd: "QUIT", label: "quit Telnet" };
      return { ...g, escapeBBN: true };
    }
    return reset;
  }

  if (waiting && elapsed < 1800) {
    const got = waiting.out.length > 0;
    if (!got || !quiet(st, 400)) return null;
    if (waiting.dest && !st.remote && elapsed < 1800 && !/\?|failed|refused|disconnected/i.test(waiting.out)) return null;
  }
  if (waiting?.dest && !st.remote && elapsed < 12000 &&
      !/failed|refused|disconnected|incomplete|can't be opened|can't open|Host .*down|\?/i.test(waiting.out)) {
    if (st.telnetMode === "connecting" || id === "bbn-tenex") return null;
  }

  // Recover from an unknown subprogram if a command never returned to its prompt.
  if (waiting && elapsed >= 1800 && !atPrompt(st) && !st.remote &&
      !/LOGIN\?[ ]*(?:\r?\n)?[ ]*$/.test(tail)) {
    const response = waiting.out;
    const error = /(?:^|[\r\n])[^\r\n]*\?[ ]*(?:\r?\n|[ ]*$)/.test(response);
    if (!error) {
      if (id === "mit-ai" && st.telnetMode) return { cmd: "", label: "", escapeTelnet: true, escapeOnly: true };
      if (id === "mit-ai" && /^:(?:INFO|EMACS|TECO|PEEK|FTP|UT|HACTRN)/i.test(waiting.line))
        return controlGhost("Ctrl-G", "\x07", "exit program", { abort: true });
      if (id === "bbn-tenex" && /^(?:EMACS|TECO|FTP|BASIC)/i.test(waiting.line))
        return controlGhost("Ctrl-C", "\x03", "exit program", { abort: true });
    }
  }

  if (!step) return null;

  if (st.remote && !st.remoteLoggedIn && !st.remoteHandshakeDone && st.remoteHandshake !== undefined) {
    const h = st.remoteHandshake;
    let started = false;
    if (st.remote === "su-ai") {
      const idx = h.indexOf("HELP ARPA");
      started = idx >= 0 && /(?:^|[\r\n])\./.test(h.slice(idx));
    } else if (st.remote === "mit-ai") {
      started = /Happy hacking!/.test(h);
    } else if (st.remote === "bbn-tenex") {
      started = /(?:^|[\r\n])@/.test(h) ||
        (/TENEX|Welcome/i.test(h) && quiet(st, 700)) ||
        (/(?:^|[\r\n])[ ]*Open[ ]*\r?\n/.test(h) && quiet(st, 2500));
    }
    if (started) st.remoteHandshakeDone = true;
    else {
      const age = performance.now() - (st.remoteHandshakeAt || 0);
      if (age < 20000) return null;
      return disconnectGhost(st);
    }
  }

  if (st.remote) {
    if (!st.remoteLoggedIn) {
      if (os === "bbn-tenex" && !atPrompt(st)) return controlGhost("Ctrl-C", "\x03", "BBN prompt");
      return loginGhost(os);
    }
    if (id === "mit-ai" && os === "su-ai" && !guideDone.has("stanford") &&
        (!jumpedStep || jumpedStep === "stanford")) return { cmd: "SYSTAT", label: "list Stanford jobs" };
    if (id === "bbn-tenex" && os === "mit-ai" && !guideDone.has("bbn") &&
        (!jumpedStep || jumpedStep === "bbn")) return { cmd: ":WHO", label: "list MIT users" };
    if (step.terminal !== id) return switchGhost(step.terminal);
    return disconnectGhost(st);
  }

  if (id === "su-ai") {
    // Stanford's own console requires a password; visitors connect over the network.
    return switchGhost(step.terminal === "bbn-tenex" ? "bbn-tenex" : "mit-ai");
  }
  if (!st.loggedIn) return loginGhost(id);

  let here = step;
  // A visitor who starts on BBN can continue on that machine.
  if (id === "bbn-tenex" && !jumpedStep && !guideDone.has("bbn")) {
    here = GUIDE.find(s => s.id === "bbn");
  }
  if (here.terminal !== id) return switchGhost(here.terminal);
  switch (here.id) {
    case "login": return null;
    case "who": return { cmd: ":WHO", label: "list users" };
    case "stanford": return connectGhost(st, "su-ai");
    case "bbn": return connectGhost(st, "mit-ai");
    case "files": return { cmd: ":LISTF . SPCWAR", label: "list Spacewar files" };
  }
  return null;
}

const ghostEl = document.createElement("div");
ghostEl.id = "terminal-ghost";
ghostEl.hidden = true;
termMount.appendChild(ghostEl);

function clearGhostInput(st) {
  const n = (st.inputLine || []).length;
  for (let i = 0; i < n; i++) sendErase(st);
}

async function fillGhost(st, g = ghostFor(st)) {
  if (!g || actionRunning || ghostFilling) return;
  if (g.go) {
    selectAndBootHost(g.go);
    focusTerminal();
    return;
  }
  ghostFilling = true;
  try {
    st.term.scrollToBottom();
    if (g.disconnect) {
      // Start the action after this function sets its lock; use the existing disconnect sequence.
      ghostFilling = false;
      await withActions(async () => {
        if (st.inputLine?.length) {
          clearGhostInput(st);
          await sleep(200);
        }
        await disconnectHost(st);
        st.telnetMode = null;
      }, { kind: "action", label: "Disconnect", terminal: st.host.id, initial: "Disconnecting…" });
      return;
    }
    if (g.resetHost) {
      hostInput(st, "\x7f");
      st.inputLine = [];
      await sleep(350);
      return;
    }
    if (g.control) {
      st.inputLine = [];
      hostInput(st, g.key);
      if (g.abort) {
        st.ghostWait = null;
        st.telnetMode = null;
      }
      await sleep(150);
      return;
    }
    const typed = (st.inputLine || []).join("");
    if (!g.cmd.toUpperCase().startsWith(typed.toUpperCase())) return;
    const suffix = g.cmd.slice(typed.length);
    for (const ch of suffix) {
      terminalData(st, ch);
      await sleep(25);
    }
    terminalData(st, "\r");
  } finally {
    ghostFilling = false;
    renderGhost();
  }
}

async function leaveTelnet(st) {
  if (st.host.id === "bbn-tenex") {
    st.inputLine = [];
    await quitBBNTelnet(st);
    st.telnetMode = null;
    st.remote = null;
    st.remoteLoggedIn = false;
    st.route = null;
    return;
  }
  st.inputLine = [];
  let clean = false;
  try {
    if (st.telnetMode === "host") {
      // Telnet returns to its command prompt for a Chaosnet-only host.
      // From there its normal Q command exits without entering the debugger.
      let m = mark(st);
      hostInput(st, "\x7f");
      await waitUntil(st, m, out => /Open connection to[ \x07]*$/.test(out) && quiet(st, 150), 3000);
      m = mark(st);
      await typeSlowly(st, "LOCAL-TIME-SERVER\r");
      await waitUntil(st, m, out => /TELNET>[ ]*$/.test(out), 4000);
    }
    if (/TELNET>[ ]*$/.test(st.textBuf)) {
      const m = mark(st);
      hostInput(st, "Q");
      await waitUntil(st, m, out => /Quit/.test(out) && quiet(st, 700), 4000);
      clean = true;
    }
  } catch (e) {
    console.warn("[telnet]", e);
  }
  if (!clean) {
    hostInput(st, "\x1a");
    await sleep(600);
  }
  st.telnetMode = null;
  st.telnetConfirm = false;
  st.ghostWait = null;
  st.inputLine = [];
  st.manualPending = 0;
}

async function exitTelnet(st) {
  if (actionRunning || ghostFilling) return;
  await withActions(() => leaveTelnet(st),
    { kind: "action", label: "Exit Telnet", terminal: st.host.id, initial: "Exiting Telnet…" });
}

function addGhostButton(parent, text, fn, cls = "") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "ghost-button " + cls;
  b.textContent = text;
  b.addEventListener("pointerdown", e => { e.preventDefault(); e.stopPropagation(); });
  b.addEventListener("mousedown", e => { e.preventDefault(); e.stopPropagation(); });
  b.addEventListener("click", e => {
    e.preventDefault();
    e.stopPropagation();
    const st = hostState.get(selectedHostId);
    if (st?.term) st.term.focus();
    fn(st);
  });
  parent.appendChild(b);
  return b;
}

function terminalLineBeforeCursor(term) {
  const b = term.buffer.active;
  const y = b.baseY + b.cursorY;
  let start = y;
  while (start > 0 && b.getLine(start)?.isWrapped) start--;
  let text = "";
  for (let i = start; i <= y; i++) {
    const l = b.getLine(i);
    if (!l) continue;
    text += i === y ? l.translateToString(false, 0, b.cursorX) : l.translateToString(false);
  }
  return text;
}

function renderGhostOverlay() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  let g = null;
  let status = "";
  if (st && selectedHostId && !termMount.hidden && st.phase === "online") {
    if (actionRunning) {
      status = currentOperation ? liveOperationText(currentOperation) : "";
    } else if (!ghostFilling) {
      g = ghostFor(st);
    }
  } else if (st?.phase === "error" && !termMount.hidden) {
    status = st.host.name + " failed to boot. Reload the page to retry.";
  }

  let typed = st ? (st.inputLine || []).join("") : "";
  let remaining = "";
  if (g?.cmd && !g.control) {
    if (!g.cmd.toUpperCase().startsWith(typed.toUpperCase())) {
      g = null;
    } else {
      const line = terminalLineBeforeCursor(st.term).toUpperCase();
      let echoed = typed.length;
      for (let k = typed.length; k >= 0; k--) {
        if (line.endsWith(typed.slice(0, k).toUpperCase())) { echoed = k; break; }
      }
      remaining = g.cmd.slice(echoed);
    }
  } else if (g?.control) {
    if (typed && !g.resetHost) {
      // Keep escape controls available even after a mistyped command? Only when empty.
      if (!g.disconnect && !g.abort && !g.clearBBN) g = null;
    }
    if (g) remaining = g.cmd;
  }

  if (st && !status && lastOperation?.state === "error" && lastOperation.terminal === st.host.id &&
      performance.now() - actionEndedAt < 5000) {
    status = "";
  }

  currentGhost = g;
  if (!g && !status && !(st && lastOperation?.state === "error" && lastOperation.terminal === st.host.id)) {
    ghostEl.hidden = true;
    return;
  }
  const error = st && lastOperation?.state === "error" && lastOperation.terminal === st.host.id ?
    lastOperation.error : "";
  if (!g && !status && !error) { ghostEl.hidden = true; return; }

  const term = st.term;
  const screen = st.el?.querySelector(".xterm-screen");
  if (!term || !screen) { ghostEl.hidden = true; return; }
  const b = term.buffer.active;
  const row = b.baseY + b.cursorY - b.viewportY;
  if (row < 0 || row >= term.rows) { ghostEl.hidden = true; return; }
  const rect = screen.getBoundingClientRect();
  const sr = { left: rect.left, top: rect.top + (st.ghostShift || 0), width: rect.width, height: rect.height };
  const mr = termMount.getBoundingClientRect();
  const cw = sr.width / term.cols;
  const ch = sr.height / term.rows;
  let col = Math.min(b.cursorX, term.cols - 1);
  const x = sr.left - mr.left + col * cw;
  const y = sr.top - mr.top + row * ch;

  const touch = window.matchMedia("(pointer: coarse)").matches || innerWidth <= 600;
  const sig = JSON.stringify([g, remaining, typed, status, error, touch, cw.toFixed(2)]);
  if (ghostEl.dataset.sig !== sig) {
    ghostEl.dataset.sig = sig;
    ghostEl.replaceChildren();
    if (error) {
      const e = document.createElement("span");
      e.className = "ghost-error";
      e.textContent = error;
      ghostEl.appendChild(e);
    }
    if (status) {
      const s = document.createElement("span");
      s.className = "ghost-status";
      s.textContent = status;
      ghostEl.appendChild(s);
    } else if (g) {
      if (g.cmd) {
        const t = document.createElement("span");
        t.className = "ghost-command";
        t.textContent = remaining || "↵";
        if (g.control || !remaining) t.classList.add("control");
        ghostEl.appendChild(t);
      }
      const meta = document.createElement("span");
      meta.className = "ghost-meta";
      if (g.label && !g.go) {
        const l = document.createElement("span");
        l.className = "ghost-label";
        l.textContent = g.label;
        meta.appendChild(l);
      }
      const snapshot = g;
      if (g.go) {
        addGhostButton(meta, g.label, target => fillGhost(target, ghostFor(target)));
      } else if (!g.escapeOnly) {
        addGhostButton(meta, touch ? "do it for me" : "Tab · do it for me", target => fillGhost(target, snapshot.cmd ? ghostFor(target) : snapshot));
      }
      if (g.escapeTelnet) {
        addGhostButton(meta, "exit Telnet", target => exitTelnet(target), "ghost-escape");
      } else if (g.escapeBBN && g.cmd !== "DISCONNECT") {
        addGhostButton(meta, "QUIT exit Telnet", target => exitTelnet(target), "ghost-escape");
      }
      ghostEl.appendChild(meta);
    }
  }
  ghostEl.hidden = false;
  ghostEl.style.fontSize = term.options.fontSize + "px";
  ghostEl.style.lineHeight = ch + "px";
  const commandEl = ghostEl.querySelector(".ghost-command");
  if (commandEl) commandEl.style.letterSpacing = "0px";

  // Keep the suggestion on the cursor line; move supporting controls below it
  // when the phone has too little room.
  const leftBase = sr.left - mr.left;
  let left = x, top = y;
  const commandWidth = (remaining || (g?.cmd ? "↵" : "")).length * cw;
  if (commandWidth && x + commandWidth > leftBase + sr.width + 1) {
    left = leftBase;
    top = y + ch;
  }
  if (g?.control && touch && x + ghostEl.scrollWidth > mr.width - 6 && left === x) {
    left = leftBase;
    top = y + ch;
  }
  if ((status || error) && (col > 0 || b.getLine(b.baseY + b.cursorY)?.translateToString(true))) {
    left = leftBase;
    top = y + ch;
  }
  ghostEl.style.left = left + "px";
  ghostEl.style.top = top + "px";
  ghostEl.style.maxWidth = Math.max(80, mr.width - left - 6) + "px";
  const meta = ghostEl.querySelector(".ghost-meta");
  if (meta) {
    meta.classList.remove("below");
    const needed = ghostEl.scrollWidth;
    if (left + needed > mr.width - 6) {
      meta.classList.add("below");
      ghostEl.style.maxWidth = Math.max(commandWidth + 1, mr.width - left - 6) + "px";
      // If the supporting text itself doesn't fit, place the whole supporting
      // row at the left edge on the following line.
      if (meta.scrollWidth > mr.width - left - 6) {
        ghostEl.style.left = left + "px";
        meta.style.marginLeft = (leftBase - left) + "px";
        meta.style.width = (mr.width - leftBase - 8) + "px";
        ghostEl.style.maxWidth = "none";
      } else {
        meta.style.marginLeft = "";
        meta.style.width = "";
      }
    } else {
      meta.style.marginLeft = "";
      meta.style.width = "";
    }
  }
  const gh = ghostEl.offsetHeight;
  const overflow = top + gh - (mr.height - 2);
  let shift = 0;
  if (overflow > 0) {
    // Move the displayed terminal up rather than covering its last lines.
    shift = Math.ceil(overflow / ch) * ch;
  }
  applyGhostShift(st, shift);
  ghostEl.style.top = (top - shift) + "px";
}

function applyGhostShift(st, shift) {
  for (const other of hostState.values()) {
    if (!other.el) continue;
    const amount = other === st ? shift : 0;
    if ((other.ghostShift || 0) === amount) continue;
    other.ghostShift = amount;
    other.el.style.transform = amount ? "translateY(-" + amount + "px)" : "";
    other.el.style.clipPath = amount ? "inset(" + amount + "px 0 0 0)" : "";
  }
}

let ghostHiddenAt = 0;
function renderGhost() {
  renderGhostOverlay();
  if (!ghostEl.hidden) { ghostHiddenAt = 0; return; }
  if (![...hostState.values()].some(st => st.ghostShift)) return;
  if (!ghostHiddenAt) ghostHiddenAt = performance.now();
  const otherShifted = [...hostState.values()].some(st => st.ghostShift && st.host.id !== selectedHostId);
  if (otherShifted || performance.now() - ghostHiddenAt > 1200) applyGhostShift(null, 0);
}

window.addEventListener("keydown", e => {
  if (e.key !== "Tab" || e.shiftKey || e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st || !currentGhost || ghostEl.hidden || actionRunning) return;
  const target = e.target;
  const inTerminal = target instanceof Element && termMount.contains(target);
  if (!inTerminal && target !== document.body) return;
  e.preventDefault();
  e.stopImmediatePropagation();
  fillGhost(st);
}, true);

setInterval(() => {
  if (typeof guideDone !== "undefined") {
    renderGuide();
    renderGhost();
  }
}, 120);
termMount.addEventListener("scroll", renderGhost, true);
termMount.addEventListener("wheel", () => requestAnimationFrame(renderGhost), { passive: true });

setInterval(renderGuide, 500);
renderGuide();

renderIntro();
updateTerminalView();
requestAnimationFrame(drawMap);

