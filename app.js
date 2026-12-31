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
const $ = (id) => document.getElementById(id);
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

if (window.innerWidth < 720) mobileNote.hidden = false;

const hasSAB = typeof SharedArrayBuffer !== "undefined" && self.crossOriginIsolated;
if (!hasSAB) {
  unsupportedBanner.hidden = false;
  netDot.className = "dot err";
  netStatus.textContent = "This browser can't run the simulated network";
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
  const rut6 = impState.get(6)?.rut || {};
  const mitToStanford = rut6[11] !== undefined;
  const mitToBbn = rut6[49] !== undefined;
  if (mitToStanford && mitToBbn) {
    netDot.className = "dot ok";
    netStatus.textContent = "Network ready: all " + up + " routers know routes to MIT, Stanford and BBN";
  } else {
    netDot.className = "dot";
    netStatus.textContent = up + " of 10 routers started, building routing tables (about 20 seconds)";
  }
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
const PLACES = {
  "mit-ai": "MIT AI Lab, Cambridge",
  "su-ai": "Stanford AI Lab, California",
  "bbn-tenex": "BBN, Cambridge",
};
const ABOUT = {
  "mit-ai": {
    title: "MIT-AI",
    blurb: "The MIT Artificial Intelligence Lab PDP-10, running ITS. Commands usually start with a colon. When a command finishes, ITS often prints :KILL. That means the command ended.",
    boot: "The lines above are ITS starting up. CRASH; NO FILES means ITS did not find a saved crash dump. That is normal here, and the system is running.",
    keys: "",
  },
  "su-ai": {
    title: "SU-AI",
    blurb: "The Stanford Artificial Intelligence Lab PDP-10, running WAITS. This screen is the operator console. It prints system messages, and logging in here is restricted. To use Stanford as a visitor, connect from MIT or BBN.",
    boot: "This is the Stanford operator console, not a normal user terminal. Status messages such as DKB LOST PIA are hidden. To use Stanford as a visitor, connect from MIT or BBN.",
    keys: "",
  },
  "bbn-tenex": {
    title: "BBN-TENEX",
    blurb: "A PDP-10 at Bolt, Beranek and Newman, the company that built the ARPANET routers, running TENEX. TENEX uses an @ prompt. Its disk is small, so it starts fastest.",
    boot: "The lines above are TENEX starting up. NO CHECKDISK and NO AUTOJOBS FILE are normal startup messages on this disk.",
    keys: "",
  },
};

// Route paths (IMP numbers) for highlighting
const PATH_MIT_STANFORD = [6, 12, 4, 34, 2, 16, 11];
const PATH_MIT_BBN = [6, 31, 5, 49];
const PATH_BBN_STANFORD = [49, 5, 31, 6, 12, 4, 34, 2, 16, 11];

// Each action: label, desc, steps. A step is a string to type, or {wait: ms}, or {waitFor: regex, timeout}.
const ACTIONS = {
  "mit-ai": [
    { id: "login", label: "Log in as a guest", desc: "Wakes MIT and logs in as GUEST.", cmd: ":LOGIN GUEST", primary: true,
      when: (st) => !st.loggedIn,
      steps: ["\x1a", { waitFor: /Happy hacking/, timeout: 8000 }, { wait: 300 }, ":LOGIN GUEST\r", { waitFor: /LOGIN\s+GUEST/, timeout: 6000 }] },
    { id: "stanford", label: "Connect to Stanford over the ARPANET", desc: "Starts Stanford if needed, then connects from MIT across the country.", cmd: ":NCPTN 13", primary: true,
      when: (st) => st.loggedIn && !st.remote,
      steps: [{ boot: "su-ai" }, { waitOnline: "su-ai" }, ":NCPTN 13\r", { waitFor: /Please type "HELP ARPA"|Open\r?\n/, timeout: 25000 }],
      route: { path: PATH_MIT_STANFORD, label: "MIT to Stanford" } },
    { id: "su-login", label: "Log in to Stanford as a guest", desc: "Logs in at Stanford with the guest account. If Stanford asks for your name, type one and press Enter.", cmd: "LOGIN NET,GUE",
      when: (st) => st.remote === "su-ai" && !st.remoteLoggedIn,
      steps: [{ waitFor: /Please type "HELP ARPA"|\n\./, timeout: 15000 }, "LOGIN NET,GUE\r", { waitFor: /JOB \d+\s+Stanford/, timeout: 8000 }] },
    { id: "su-who", label: "See who is on at Stanford", desc: "Asks Stanford who is logged in.", cmd: "WHO",
      when: (st) => st.remote === "su-ai" && st.remoteLoggedIn,
      steps: ["WHO\r", { wait: 2500 }] },
    { id: "su-jobs", label: "List the jobs running at Stanford", desc: "Asks Stanford for its job list.", cmd: "SYSTAT",
      when: (st) => st.remote === "su-ai" && st.remoteLoggedIn,
      steps: ["SYSTAT\r", { wait: 2500 }] },
    { id: "su-back", label: "Disconnect from Stanford", desc: "Closes the connection and returns to MIT.", cmd: "",
      when: (st) => st.remote === "su-ai",
      steps: ["\x1e", { waitFor: /TELNET>/, timeout: 5000 }, "C\r", { waitFor: /Confirm/, timeout: 4000 }, "Y\r", { waitFor: /TELNET>/, timeout: 4000 }, "Q\r", { wait: 1200 }] },
    { id: "bbn", label: "Connect to BBN over the ARPANET", desc: "Starts BBN if needed, then connects from MIT.", cmd: ":NCPTN 361",
      when: (st) => st.loggedIn && !st.remote,
      steps: [{ boot: "bbn-tenex" }, { waitOnline: "bbn-tenex" }, ":NCPTN 361\r", { waitFor: /BBN-TENEX|Open connection to 361/, timeout: 25000 }],
      route: { path: PATH_MIT_BBN, label: "MIT to BBN" } },
    { id: "bbn-login", label: "Log in to BBN as a guest", desc: "Logs in at BBN as GUEST.", cmd: "LOGIN GUEST SECRET 1",
      when: (st) => st.remote === "bbn-tenex" && !st.remoteLoggedIn,
      steps: ["\x03", { wait: 800 }, "LOGIN GUEST SECRET 1\r", { waitFor: /JOB \d+ ON TTY/, timeout: 6000 }] },
    { id: "bbn-who", label: "See who is on at BBN", desc: "Asks BBN who is logged in.", cmd: "SYSTAT",
      when: (st) => st.remote === "bbn-tenex" && st.remoteLoggedIn,
      steps: ["SYSTAT\r"] },
    { id: "files", label: "List files", desc: "Lists files on the MIT disk. ITS may then print *ITS and IMPUS. That is its monitor prompt, not an error.", cmd: ":LISTF .",
      when: (st) => st.loggedIn && !st.remote,
      steps: [":LISTF .\r", { wait: 2000 }] },
    { id: "who", label: "See who is logged in", desc: "Shows who is on MIT.", cmd: ":WHO",
      when: (st) => st.loggedIn && !st.remote,
      steps: [":WHO\r"] },
    { id: "time", label: "Show the time", desc: "Asks MIT for the time and how long it has been running.", cmd: ":TIME",
      when: (st) => st.loggedIn && !st.remote,
      steps: [":TIME\r"] },
  ],
  "su-ai": [
    { id: "from-mit", label: "Connect to Stanford from MIT", desc: "Starts MIT and Stanford, logs in at MIT, and connects across the network.", cmd: ":NCPTN 13", primary: true,
      steps: [{ boot: "su-ai" }, { goto: "mit-ai" }, { waitOnline: "mit-ai" }, { run: "login", host: "mit-ai" }, { wait: 800 }, { run: "stanford", host: "mit-ai" }] },
    { id: "from-bbn", label: "Connect to Stanford from BBN", desc: "Starts BBN and Stanford, logs in at BBN, and connects across the network.", cmd: "TELNET SU-AI",
      steps: [{ boot: "su-ai" }, { goto: "bbn-tenex" }, { waitOnline: "bbn-tenex" }, { run: "login", host: "bbn-tenex" }, { wait: 800 }, { run: "stanford", host: "bbn-tenex" }] },
  ],
  "bbn-tenex": [
    { id: "login", label: "Log in as a guest", desc: "Wakes TENEX and logs in as GUEST.", cmd: "LOGIN GUEST SECRET 1", primary: true,
      when: (st) => !st.loggedIn,
      steps: ["\x03", { waitFor: /@/, timeout: 5000 }, { wait: 300 }, "LOGIN GUEST SECRET 1\r", { waitFor: /JOB \d+ ON TTY/, timeout: 6000 }] },
    { id: "stanford", label: "Connect to Stanford over the ARPANET", desc: "Starts Stanford if needed, then connects from BBN.", cmd: "TELNET SU-AI", primary: true,
      when: (st) => st.loggedIn && !st.remote,
      steps: [{ boot: "su-ai" }, { waitOnline: "su-ai" }, { bbnTelnet: "SU-AI", dest: "su-ai" }],
      route: { path: PATH_BBN_STANFORD, label: "BBN to Stanford" } },
    { id: "su-login", label: "Log in to Stanford as a guest", desc: "Logs in at Stanford with the guest account. If Stanford asks for your name, type one and press Enter.", cmd: "LOGIN NET,GUE",
      when: (st) => st.remote === "su-ai" && !st.remoteLoggedIn,
      steps: [{ waitFor: /Please type "HELP ARPA"|\n\./, timeout: 15000 }, "LOGIN NET,GUE\r", { waitFor: /JOB \d+\s+Stanford/, timeout: 8000 }] },
    { id: "su-who", label: "See who is on at Stanford", desc: "Asks Stanford who is logged in.", cmd: "WHO",
      when: (st) => st.remote === "su-ai",
      steps: ["WHO\r", { wait: 2500 }] },
    { id: "mit", label: "Connect to MIT over the ARPANET", desc: "Starts MIT if needed, then connects from BBN.", cmd: "TELNET MIT-AI",
      when: (st) => st.loggedIn && !st.remote,
      steps: [{ boot: "mit-ai" }, { waitOnline: "mit-ai" }, { bbnTelnet: "MIT-AI", dest: "mit-ai" }],
      route: { path: PATH_MIT_BBN, label: "BBN to MIT" } },
    { id: "who", label: "See who is logged in", desc: "Shows who is on BBN.", cmd: "SYSTAT",
      when: (st) => st.loggedIn && !st.remote,
      steps: ["SYSTAT\r"] },
    { id: "time", label: "Show the time", desc: "Asks BBN for the date and time.", cmd: "DAYTIME",
      when: (st) => st.loggedIn && !st.remote,
      steps: ["DAYTIME\r"] },
    { id: "files", label: "List files", desc: "Lists files in the guest directory.", cmd: "DIRECTORY",
      when: (st) => st.loggedIn && !st.remote,
      steps: ["DIRECTORY\r"] },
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
  const signature = JSON.stringify([selectedHostId, ...[...hostState.values()].map(s => [s.phase, s.progress?.loaded, s.progress?.total, s.remote, hostBadge(s).text])]);
  if (renderTabs.signature === signature && termTabs.children.length) return;
  renderTabs.signature = signature;
  termTabs.innerHTML = "";
  for (const host of HOSTS) {
    const st = hostState.get(host.id);
    const b = hostBadge(st);
    const tab = document.createElement("button");
    tab.className = "machine-tab" + (selectedHostId === host.id ? " active" : "");
    tab.dataset.host = host.id;
    tab.setAttribute("role", "tab");
    tab.innerHTML = '<span class="tab-dot ' + b.cls + '"></span><span>' + host.name + '</span><span class="tab-place">' + PLACES[host.id] + '</span>';
    tab.title = b.text;
    tab.onclick = () => selectAndBootHost(host.id);
    termTabs.appendChild(tab);
  }
  const sel = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!sel) { termTitle.textContent = ""; return; }
  const badge = hostBadge(sel);
  if (sel.remote) {
    const remoteName = sel.remote === "su-ai" ? "Stanford" : sel.remote === "bbn-tenex" ? "BBN" : "MIT";
    termTitle.textContent = "Connected to " + remoteName + " through " + sel.host.name;
  } else {
    termTitle.textContent = "You are on " + sel.host.name + " · " + badge.text;
  }
}

function renderIntro() {
  introCards.innerHTML = "";
  for (const host of HOSTS) {
    const a = ABOUT[host.id];
    const card = document.createElement("div");
    card.className = "intro-card";
    card.innerHTML =
      "<h3>" + a.title + "</h3>" +
      '<div class="place">' + PLACES[host.id] + "</div>" +
      "<p>" + a.blurb + "</p>";
    const btn = document.createElement("button");
    btn.className = host.id === "mit-ai" ? "btn-primary" : "btn-secondary";
    btn.dataset.quickBoot = host.id;
    btn.textContent = "Start " + host.name + " (" + host.downloadMB + " MB)";
    btn.onclick = () => selectAndBootHost(host.id);
    card.appendChild(btn);
    introCards.appendChild(card);
  }
}

function renderActions() {
  const hadFocus = termMount.contains(document.activeElement);
  renderActionsContent();
  if (hadFocus && !termMount.contains(document.activeElement)) focusTerminal();
}

function renderActionsContent() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  actionsEl.innerHTML = "";
  if (!st) {
    actionsTitle.textContent = "What you can do";
    const p = document.createElement("div");
    p.className = "actions-note";
    p.textContent = "Start a computer on the left. Buttons for that computer will appear here, and each one types a real command into the terminal so you can see what was typed.";
    actionsEl.appendChild(p);
    return;
  }
  const about = ABOUT[st.host.id];
  const where = st.remote === "su-ai" ? "Stanford" : st.remote === "bbn-tenex" ? "BBN" : st.remote === "mit-ai" ? "MIT" : st.host.name;
  actionsTitle.textContent = "Things to do on " + where;

  const ready = st.phase === "online";
  const list = ACTIONS[st.host.id] || [];
  let shown = 0;
  for (const act of list) {
    if (act.when && ready && !act.when(st)) continue;
    if (act.when && !ready && act.id !== "login") continue;
    shown++;
    const btn = document.createElement("button");
    btn.className = "action" + (act.primary ? " primary" : "");
    btn.dataset.action = act.id;
    btn.disabled = !ready || actionRunning;
    btn.innerHTML = '<span class="action-label">' + act.label + '</span><span class="action-desc">' + act.desc + (act.cmd ? ' <span class="action-cmd">' + act.cmd + "</span>" : "") + "</span>";
    btn.onclick = () => runAction(st.host.id, act.id);
    actionsEl.appendChild(btn);
  }
  if (!ready) {
    const n = document.createElement("div");
    n.className = "actions-note";
    n.textContent = st.phase === "error" ? "This computer failed to start." : "The buttons become available once " + st.host.name + " has finished starting.";
    actionsEl.appendChild(n);
  } else if (shown === 0) {
    const n = document.createElement("div");
    n.className = "actions-note";
    n.textContent = "Type directly in the terminal.";
    actionsEl.appendChild(n);
  }
  const status = document.createElement("div");
  status.className = "actions-status";
  status.id = "actions-status";
  status.textContent = actionStatus;
  actionsEl.appendChild(status);
  const note = document.createElement("p");
  note.className = "about-inline";
  if (st.remote === "su-ai") note.textContent = "You are connected to the Stanford PDP-10, which runs WAITS. Stanford's guest login is LOGIN NET,GUE. WHO lists who is logged in. If Stanford asks for your name, type one and press Enter.";
  else if (st.remote === "bbn-tenex") note.textContent = "You are connected to the BBN PDP-10, which runs TENEX. Log in as GUEST if asked.";
  else if (st.remote === "mit-ai") note.textContent = "You are connected to the MIT PDP-10, which runs ITS. Commands usually start with a colon.";
  else note.textContent = about.blurb;
  actionsEl.appendChild(note);
}

function updateSessionChrome() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st || st.phase !== "online") {
    sessionBar.hidden = true;
    bootNote.hidden = true;
    return;
  }
  sessionBar.hidden = false;
  if (st.remote === "su-ai") {
    sessionBar.textContent = "You are typing to Stanford (WAITS), reached over the ARPANET from " + st.host.name + ".";
  } else if (st.remote === "bbn-tenex") {
    sessionBar.textContent = "You are typing to BBN (TENEX), reached over the ARPANET from " + st.host.name + ".";
  } else if (st.remote === "mit-ai") {
    sessionBar.textContent = "You are typing to MIT (ITS), reached over the ARPANET from " + st.host.name + ".";
  } else if (st.host.id === "su-ai") {
    sessionBar.textContent = "You are on the Stanford operator console. Use the buttons to reach Stanford as a visitor from MIT or BBN.";
  } else {
    sessionBar.textContent = "You are on " + st.host.name + ", " + PLACES[st.host.id] + ". Type here, or use a button on the right.";
  }
  const note = ABOUT[st.host.id].boot;
  bootNote.hidden = !note || !!st.remote;
  bootNote.textContent = note || "";
}

function updateTerminalView() {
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
    const mbL = (st.progress.loaded / 1e6).toFixed(1);
    const mbT = (st.progress.total / 1e6).toFixed(1);
    if (st.phase === "downloading") {
      progTitle.textContent = st.progress.cached
        ? "Opening the saved " + st.host.name + " disk"
        : "Downloading the " + st.host.name + " disk: " + mbL + " of " + (st.progress.total ? mbT : st.host.downloadMB) + " MB";
      progFill.style.width = (st.progress.cached ? 100 : pct) + "%";
      progSub.textContent = st.progress.cached
        ? "This disk was downloaded before and is stored in your browser."
        : "Only needed once. The disk is stored in your browser, so the next visit starts right away.";
    } else {
      progTitle.textContent = "Starting " + st.host.name;
      progFill.style.width = "100%";
      progSub.textContent = "The simulated PDP-10 is booting its operating system. This takes a few seconds.";
    }
    for (const li of progSteps.children) {
      const s = li.dataset.step;
      li.className = "";
      if (st.phase === "downloading") { if (s === "download") li.className = "active"; }
      else { if (s === "download") li.className = "done"; if (s === "boot") li.className = "active"; }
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
  // Consume leftover line endings when a removed message ended at a chunk boundary.
  if (st.noiseNewline) {
    if (s.startsWith("\r\n")) { s = s.slice(2); st.noiseNewline = false; }
    else if (s.startsWith("\n")) { s = s.slice(1); st.noiseNewline = false; }
    else if (s === "\r") { st.lineCarry = ""; st.noiseCR = true; return ""; }
    else if (!s.length) return "";
    else st.noiseNewline = false;
  } else if (st.noiseCR) {
    st.noiseCR = false;
    if (s.startsWith("\n")) s = s.slice(1);
  }

  const noise = "DKB LOST PIA";
  let holdAt = -1;
  const ctrl = s.lastIndexOf("\x01");
  if (ctrl >= 0 && !/[\r\n]/.test(s.slice(ctrl))) holdAt = ctrl;
  for (let n = Math.min(noise.length - 1, s.length); n >= 1; n--) {
    if (s.endsWith(noise.slice(0, n))) { holdAt = holdAt < 0 ? s.length - n : Math.min(holdAt, s.length - n); break; }
  }
  if (holdAt >= 0) {
    st.lineCarry = s.slice(holdAt);
    s = s.slice(0, holdAt);
  }

  s = s.replace(/\x01[^\r\n]*(?:\r?\n)?|DKB LOST PIA(?:\r?\n)?/g, (m, offset, whole) => {
    if (offset + m.length === whole.length && !st.lineCarry) {
      if (!m.endsWith("\n") && !m.endsWith("\r")) st.noiseNewline = true;
      else if (m.endsWith("\r")) st.noiseCR = true;
    }
    return "";
  });
  return s;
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
  scan(/Quit|Connection closed|Closed\./g, "close");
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
      st.remoteLoggedIn = true;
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

function updateRouteNote() {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (st?.route) {
    const names = st.route.path.map(n => impByNum.get(n)?.site || n);
    routeNote.hidden = false;
    routeNote.textContent = "Your connection " + st.route.label + " goes through: " + names.join(", ");
  } else {
    routeNote.hidden = true;
  }
}

// ---------------------------------------------------------------- Terminals
function ensureTerminal(st) {
  if (st.term) return;
  const el = document.createElement("div");
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.display = "none";
  termMount.appendChild(el);
  const term = new window.Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace',
    fontSize: 16,
    lineHeight: 1.25,
    cursorBlink: true,
    convertEol: false,
    scrollback: 5000,
    theme: {
      background: "#0f1115",
      foreground: "#e6e8eb",
      cursor: "#93c5fd",
    },
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  st.opened = false; st.pendingBytes = [];
  term.attachCustomKeyEventHandler((e) => {
    if (e.type === "keydown" && (e.key === "Backspace" || e.key === "Delete") && !e.ctrlKey && !e.metaKey) {
      if (st.phase !== "online" || st.consoleStarting) (st.startQueue ||= []).push({ erase: true });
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
  if (st.consoleReady || st.host.id === "su-ai") return;
  st.consoleStarting = true;
  st.startQueue = [];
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

function writeToTerminal(st, text) {
  if (!text) return;
  if (st.opened) st.term.write(text, () => st.term.scrollToBottom());
  else st.pendingBytes.push(text);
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
      const raw = new TextDecoder("latin1").decode(new Uint8Array(msg.bytes));
      st.textBuf += raw;
      if (st.textBuf.length > 64000) st.textBuf = st.textBuf.slice(-48000);
      trackSession(st, raw);
      let text = filterNoise(st, raw);
      text = rewriteErase(st, text);
      writeToTerminal(st, text);
      if (st.phase !== "online") {
        if (
          (hostId === "bbn-tenex" && st.textBuf.includes("TENEX IN OPERATION")) ||
          (hostId === "mit-ai" && st.textBuf.includes("IN OPERATION")) ||
          (hostId === "su-ai" && st.textBuf.includes("DDT STARTS AT"))
        ) {
          st.phase = "online";
          st.onlineMs = performance.now() - st.bootStartMs;
          startConsole(st);
        }
      }
      updateTerminalView();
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

// Typing after clicking a machine tab or an action should still reach the terminal.
document.addEventListener("keydown", (e) => {
  const st = selectedHostId ? hostState.get(selectedHostId) : null;
  if (!st?.term || !st.opened || termMount.hidden) return;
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

// Keep keyboard focus in the terminal when using pointer controls.
for (const container of [actionsEl, termTabs]) {
  container.addEventListener("mousedown", (e) => {
    const st = selectedHostId ? hostState.get(selectedHostId) : null;
    if (st?.opened && e.target.closest("button")) e.preventDefault();
  });
}

$("btn-start-tour").onclick = () => selectAndBootHost("mit-ai");

// ---------------------------------------------------------------- Guided actions
let actionRunning = false;
let actionStatus = "";
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

function setStatus(s) {
  actionStatus = s;
  const el = $("actions-status");
  if (el) el.textContent = s;
}

async function waitOnline(hostId, timeout = 180000) {
  const t0 = performance.now();
  while (performance.now() - t0 < timeout) {
    if (hostState.get(hostId).phase === "online") {
      await hostState.get(hostId).consoleReady;
      return true;
    }
    await sleep(250);
  }
  return false;
}

async function typeSlowly(st, str) {
  // Type visibly, one character at a time, like a person would.
  for (const ch of str) {
    hostInput(st, ch);
    await sleep(ch === "\r" ? 120 : 55);
  }
}

async function runAction(hostId, actionId) {
  const act = (ACTIONS[hostId] || []).find(a => a.id === actionId);
  if (!act || actionRunning) return;
  if (actionId === "login" && hostState.get(hostId).loggedIn) return;
  actionRunning = true;
  setStatus("Running: " + act.label);
  renderActions();
  try {
    let st = hostState.get(hostId);
    if (st.consoleReady) await st.consoleReady;
    let stepsToRun = act.steps;
    if (actionId === "login" && st.consoleAwake) stepsToRun = act.steps.slice(3);
    for (const step of stepsToRun) {
      if (typeof step === "string") {
        await typeSlowly(st, step);
      } else if (step.wait) {
        await sleep(step.wait);
      } else if (step.waitFor) {
        const start = st.textBuf.length;
        const t0 = performance.now();
        while (performance.now() - t0 < step.timeout) {
          if (step.waitFor.test(st.textBuf.slice(Math.max(0, start - 400)))) break;
          await sleep(150);
        }
      } else if (step.bbnTelnet) {
        const dst = hostState.get(step.dest);
        const tReady = performance.now();
        while (performance.now() - tReady < 15000) {
          const imp = impState.get(dst.host.imp);
          if (dst.phase === "online" && imp?.hiReady?.[dst.host.hostIdx + 1]) break;
          setStatus("Waiting for " + dst.host.name + " to join the network");
          await sleep(250);
        }
        let insideTelnet = false;
        for (let attempt = 0; attempt < 4; attempt++) {
          setStatus(attempt === 0 ? "Running: " + act.label : dst.host.name + " is not ready yet. Trying again");
          const start = st.textBuf.length;
          await typeSlowly(st, (insideTelnet ? "" : "TELNET ") + step.bbnTelnet + "\r");
          const t0 = performance.now();
          let failed = false;
          while (performance.now() - t0 < 25000) {
            const out = st.textBuf.slice(start);
            if (st.remote === step.dest) break;
            if (/is incomplete,[\s\S]*\n[^\n]*\n#/.test(out) || /because host is disconnected\.\s*\r?\n#/.test(out)) {
              failed = true;
              break;
            }
            await sleep(150);
          }
          if (!failed) break;
          insideTelnet = true;
          await sleep(4000);
        }
      } else if (step.goto) {
        selectAndBootHost(step.goto);
        st = hostState.get(step.goto);
      } else if (step.boot) {
        const dst = hostState.get(step.boot);
        if (dst.phase === "idle") bootHost(step.boot);
        if (dst.phase !== "online") setStatus("Starting " + dst.host.name + " first, so it can answer");
        await waitOnline(step.boot);
        st = hostState.get(hostId);
      } else if (step.waitOnline) {
        setStatus("Waiting for " + hostState.get(step.waitOnline).host.name + " to start");
        await waitOnline(step.waitOnline);
      } else if (step.run) {
        actionRunning = false;
        await runAction(step.host, step.run);
        actionRunning = true;
        st = hostState.get(step.host);
      }
    }
    setStatus("");
  } finally {
    actionRunning = false;
    renderActions();
    hostState.get(selectedHostId)?.term?.focus();
  }
}

// ---------------------------------------------------------------- Map
let hostHitBoxes = [];

function getNodeXY(key, W, H) {
  const padX = 34, padY = 26;
  const minX = 2.4, maxX = 54.3, minY = 7.7, maxY = 35.3;
  const proj = (pos) => [
    padX + ((pos[0] - minX) / (maxX - minX)) * (W - padX * 2),
    padY + ((pos[1] - minY) / (maxY - minY)) * (H - padY * 2),
  ];
  if (typeof key === "number") {
    const imp = impByNum.get(key);
    return imp ? proj(imp.pos) : [W / 2, H / 2];
  }
  if (typeof key === "string" && key.startsWith("host:")) {
    const hid = key.slice(5);
    const h = HOSTS.find(x => x.id === hid);
    const [ix, iy] = getNodeXY(h.imp, W, H);
    if (hid === "mit-ai") return [ix, iy + 24];
    if (hid === "su-ai") return [ix + 50, iy + 8];
    if (hid === "bbn-tenex") return [ix - 56, iy + 22];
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
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  pollPacketsFromSAB(now);
  const routeEdges = activeRouteEdges();

  ctx.lineWidth = 1;
  ctx.strokeStyle = "#e5e7eb";
  for (const [a, b] of mapData.lines) {
    if (ACTIVE_IMP_SET.has(a) && ACTIVE_IMP_SET.has(b)) continue;
    const [x1, y1] = getNodeXY(a, W, H);
    const [x2, y2] = getNodeXY(b, W, H);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  for (const [a, b] of ACTIVE_LINES) {
    const [x1, y1] = getNodeXY(a, W, H);
    const [x2, y2] = getNodeXY(b, W, H);
    const routed = (impState.get(a)?.rut?.[b] !== undefined) && (impState.get(b)?.rut?.[a] !== undefined);
    const onRoute = routeEdges.has(Math.min(a, b) + "-" + Math.max(a, b));
    ctx.lineWidth = onRoute ? 4 : routed ? 2 : 1.4;
    ctx.strokeStyle = onRoute ? "#f59e0b" : routed ? "#111827" : "#9ca3af";
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  for (const h of HOSTS) {
    const [x1, y1] = getNodeXY(h.imp, W, H);
    const [x2, y2] = getNodeXY("host:" + h.id, W, H);
    const st = hostState.get(h.id);
    ctx.lineWidth = st.phase === "online" ? 1.8 : 1;
    ctx.strokeStyle = st.phase === "online" ? "#0958d9" : "#d1d5db";
    ctx.setLineDash(st.phase === "online" ? [] : [3, 3]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.font = "9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  for (const imp of mapData.imps) {
    if (ACTIVE_IMP_SET.has(imp.number)) continue;
    const [x, y] = getNodeXY(imp.number, W, H);
    ctx.fillStyle = "#d1d5db";
    ctx.beginPath();
    ctx.arc(x, y, 2.5, 0, Math.PI * 2);
    ctx.fill();
    if (W >= 640) {
      ctx.fillStyle = "#9ca3af";
      ctx.fillText(imp.site, x, y - 5);
    }
  }

  for (let i = animPackets.length - 1; i >= 0; i--) {
    const p = animPackets[i];
    const u = (now - p.t0) / p.dur;
    if (u < 0) continue;
    if (u >= 1) { animPackets.splice(i, 1); continue; }
    const [x1, y1] = getNodeXY(p.from, W, H);
    const [x2, y2] = getNodeXY(p.to, W, H);
    ctx.fillStyle = p.isHost ? "#10b981" : "#0958d9";
    ctx.beginPath();
    ctx.arc(x1 + (x2 - x1) * u, y1 + (y2 - y1) * u, 3, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.font = "600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  for (const imp of ACTIVE_IMPS) {
    const [x, y] = getNodeXY(imp.number, W, H);
    const st = impState.get(imp.number);
    const nRoutes = st ? Object.keys(st.rut).length : 0;
    ctx.fillStyle = nRoutes > 1 ? "#111827" : "#6b7280";
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111827";
    let lx = x, ly = y - 9;
    if (imp.number === 49) ly = y + 16;
    else if (imp.number === 2) { lx = x - 18; ly = y + 4; }
    else if (imp.number === 11) { lx = x - 30; ly = y + 4; }
    else if (imp.number === 16) { lx = x - 22; ly = y - 8; }
    else if (imp.number === 4) { lx = x - 6; ly = y - 10; }
    else if (imp.number === 12) { lx = x + 8; ly = y - 10; }
    else if (imp.number === 34) { ly = y - 10; }
    ctx.fillText(imp.site || impByNum.get(imp.number)?.site || ("IMP " + imp.number), lx, ly);
  }

  hostHitBoxes = [];
  ctx.font = "600 10px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const h of HOSTS) {
    const [hx, hy] = getNodeXY("host:" + h.id, W, H);
    const st = hostState.get(h.id);
    const isSel = selectedHostId === h.id;
    const isOnline = st.phase === "online";
    const tw = ctx.measureText(h.name).width;
    const pw = tw + 14, ph = 18;
    const rx = hx - pw / 2, ry = hy - ph / 2;
    hostHitBoxes.push({ id: h.id, x: rx, y: ry, w: pw, h: ph });
    ctx.fillStyle = isSel ? "#111827" : (isOnline ? "#ecfdf5" : "#ffffff");
    ctx.strokeStyle = isSel ? "#111827" : (isOnline ? "#10b981" : "#9ca3af");
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(rx, ry, pw, ph, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isSel ? "#ffffff" : (isOnline ? "#065f46" : "#111827");
    ctx.fillText(h.name, hx, hy + 0.5);
  }
  ctx.textBaseline = "alphabetic";

  requestAnimationFrame(drawMap);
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

window.__arpanet = {
  getState: () => ({
    totalPackets,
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
    }])),
  }),
  bootHost: (id) => selectAndBootHost(id),
  runAction: (id, action) => runAction(id, action),
  sendInput: (id, str) => {
    const st = hostState.get(id);
    if (!st || !st.conSAB) return false;
    hostInput(st, str);
    return true;
  },
};

renderIntro();
updateTerminalView();
requestAnimationFrame(drawMap);
