import {
  createNetSAB, createConsoleSAB, pushConsoleInput,
  CHAN_BASE_I32, CHAN_STRIDE_I32,
  CH_SRC_PORT, CH_DST_PORT, CH_TX_PACKETS, CH_TX_WORDS,
} from "./wasm/sab_layout.js";
import {
  ACTIVE_IMPS, ACTIVE_IMP_SET, ACTIVE_LINES, HOSTS,
  modemPort, impHostPort, hostImpPort,
} from "./topology.js";

const tPageStart = performance.now();

// DOM refs
const netDot = document.getElementById("net-dot");
const netStatus = document.getElementById("net-status");
const pktCounter = document.getElementById("pkt-counter");
const mapWrap = document.getElementById("map-wrap");
const mapCanvas = document.getElementById("map-canvas");
const hostsRow = document.getElementById("hosts-row");
const termTabs = document.getElementById("term-tabs");
const guideText = document.getElementById("guide-text");
const termEmpty = document.getElementById("term-empty");
const termProgress = document.getElementById("term-progress");
const progTitle = document.getElementById("prog-title");
const progFill = document.getElementById("prog-fill");
const progSub = document.getElementById("prog-sub");
const termMount = document.getElementById("term-mount");
const unsupportedBanner = document.getElementById("unsupported-banner");
const mobileNote = document.getElementById("mobile-note");

if (window.innerWidth < 720) mobileNote.hidden = false;

const hasSAB = typeof SharedArrayBuffer !== "undefined" && self.crossOriginIsolated;
if (!hasSAB) {
  unsupportedBanner.hidden = false;
  netDot.className = "dot err";
  netStatus.textContent = "SharedArrayBuffer unavailable";
}

// State
const mapData = await fetch("./data/arpanet-1973.json").then(r => r.json());
const impByNum = new Map(mapData.imps.map(i => [i.number, i]));
const netSAB = hasSAB ? createNetSAB() : null;
const sabI32 = netSAB ? new Int32Array(netSAB) : null;

const impState = new Map(); // impNum -> { worker, started, rut: {}, hiReady: {} }
const hostState = new Map(); // hostId -> { host, phase, worker, conSAB, term, fit, textBuf, bootStartMs, onlineMs, backend, progress }
let selectedHostId = null;

// Port-pair -> visual edge lookup for live packet animation
// edge: { fromImp, toImp, isHost?: hostId, lastPkts: 0 }
const portPairToEdge = new Map();
{
  const lineCount = {};
  for (const [a, b] of ACTIVE_LINES) {
    lineCount[a] = (lineCount[a] || 0) + 1;
    const ka = lineCount[a];
    lineCount[b] = (lineCount[b] || 0) + 1;
    const kb = lineCount[b];
    const pa = modemPort(a, ka);
    const pb = modemPort(b, kb);
    portPairToEdge.set(pa + "->" + pb, { from: a, to: b });
    portPairToEdge.set(pb + "->" + pa, { from: b, to: a });
  }
  for (const h of HOSTS) {
    const pi = impHostPort(h.imp, h.hostIdx);
    const ph = hostImpPort(h.imp, h.hostIdx);
    portPairToEdge.set(pi + "->" + ph, { from: h.imp, to: "host:" + h.id });
    portPairToEdge.set(ph + "->" + pi, { from: "host:" + h.id, to: h.imp });
  }
}

const animPackets = []; // { from, to, t0, dur, isHost }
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
    netStatus.textContent = up + "/10 IMPs online · MIT ↔ Stanford & BBN routed";
  } else if (mitToStanford) {
    netDot.className = "dot ok";
    netStatus.textContent = up + "/10 IMPs online · MIT ↔ Stanford routed";
  } else {
    netDot.className = "dot";
    netStatus.textContent = up + "/10 IMPs running · converging routes…";
  }
}

// Start all 10 live IMPs immediately!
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

// Initialize host states (lazy-loaded on click!)
let nextHostNodeId = 20;
for (const host of HOSTS) {
  hostState.set(host.id, {
    host,
    nodeId: nextHostNodeId++,
    phase: "idle", // idle | downloading | booting | online | error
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
  });
}

function renderHostCards() {
  hostsRow.innerHTML = "";
  termTabs.innerHTML = "";
  for (const host of HOSTS) {
    const st = hostState.get(host.id);
    // Card
    const card = document.createElement("div");
    card.className = "host-card" + (selectedHostId === host.id ? " selected" : "");
    card.dataset.host = host.id;
    let badgeText = "click to boot (" + host.downloadMB + " MB)";
    let badgeCls = "";
    if (st.phase === "downloading") {
      const pct = st.progress.total ? Math.round(100 * st.progress.loaded / st.progress.total) : 0;
      badgeText = st.progress.cached ? "cached · opening" : "loading " + pct + "%";
      badgeCls = "booting";
    } else if (st.phase === "booting") {
      badgeText = "booting…";
      badgeCls = "booting";
    } else if (st.phase === "online") {
      const impSt = impState.get(host.imp);
      const netReady = impSt?.hiReady?.[host.hostIdx + 1];
      badgeText = netReady ? "online · net on" : "online";
      badgeCls = "online";
    } else if (st.phase === "error") {
      badgeText = "error";
    }
    card.innerHTML =
      '<div class="host-top"><span class="host-name">' + host.name + '</span>' +
      '<span class="host-badge ' + badgeCls + '">' + badgeText + '</span></div>' +
      '<div class="host-meta">' + host.label + ' · ' + host.os + ' · IMP ' + host.imp + ' (octal ' + host.octal + ')</div>';
    card.onclick = () => selectAndBootHost(host.id);
    hostsRow.appendChild(card);

    // Tab
    const tab = document.createElement("button");
    tab.className = "term-tab" + (selectedHostId === host.id ? " active" : "");
    tab.textContent = host.name;
    tab.onclick = () => selectAndBootHost(host.id);
    termTabs.appendChild(tab);
  }
}

function updateTerminalView() {
  renderHostCards();
  if (!selectedHostId) {
    termEmpty.hidden = false;
    termProgress.hidden = true;
    termMount.hidden = true;
    return;
  }
  const st = hostState.get(selectedHostId);
  guideText.textContent = st.host.hint;
  if (st.phase === "idle") {
    termEmpty.hidden = false;
    termProgress.hidden = true;
    termMount.hidden = true;
  } else if (st.phase === "downloading") {
    termEmpty.hidden = true;
    termProgress.hidden = false;
    termMount.hidden = true;
    const pct = st.progress.total ? Math.min(100, Math.round(100 * st.progress.loaded / st.progress.total)) : 0;
    const mbL = (st.progress.loaded / 1e6).toFixed(1);
    const mbT = (st.progress.total / 1e6).toFixed(1);
    progTitle.textContent = st.progress.cached
      ? "Opening cached " + st.host.name + " disks…"
      : "Downloading " + st.host.name + " disk images (" + mbL + " / " + (st.progress.total ? mbT : st.host.downloadMB) + " MB)…";
    progFill.style.width = (st.progress.cached ? 100 : pct) + "%";
    progSub.textContent = "File " + Math.max(1, st.progress.filesDone) + " of " + st.progress.filesTotal + " · stored locally in browser OPFS after first load.";
  } else {
    termEmpty.hidden = true;
    termProgress.hidden = true;
    termMount.hidden = false;
    for (const [id, s] of hostState.entries()) {
      if (s.el) s.el.style.display = id === selectedHostId ? "block" : "none";
    }
    if (st.term && !st.opened) {
      st.opened = true;
      st.term.open(st.el);
      try { st.fit.fit(); } catch {}
      for (const ch of st.pendingBytes) st.term.write(ch);
      st.pendingBytes = [];
      st.term.scrollToBottom();
      st.term.focus();
    } else if (st.fit) {
      requestAnimationFrame(() => {
        try { st.fit.fit(); st.term.scrollToBottom(); st.term.focus(); } catch {}
      });
    }
  }
}

function ensureTerminal(st) {
  if (st.term) return;
  const el = document.createElement("div");
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.display = "none";
  termMount.appendChild(el);
  const term = new window.Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
    fontSize: 13.5,
    rows: 15,
    cols: 84,
    cursorBlink: true,
    convertEol: false,
    theme: {
      background: "#111318",
      foreground: "#e5e7eb",
      cursor: "#60a5fa",
    },
  });
  const fit = new window.FitAddon.FitAddon();
  term.loadAddon(fit);
  st.opened = false; st.pendingBytes = [];
  term.onData((data) => {
    if (st.conSAB) pushConsoleInput(st.conSAB, data);
  });
  st.el = el;
  st.term = term;
  st.fit = fit;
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
      const bytes = new Uint8Array(msg.bytes);
      if (st.opened) { st.term.write(bytes, () => st.term.scrollToBottom()); } else { st.pendingBytes.push(bytes); }
      const txt = new TextDecoder("latin1").decode(bytes);
      st.textBuf += txt;
      if (st.textBuf.length > 32000) st.textBuf = st.textBuf.slice(-24000);
      if (st.phase !== "online") {
        if (
          (hostId === "bbn-tenex" && st.textBuf.includes("TENEX IN OPERATION")) ||
          (hostId === "mit-ai" && st.textBuf.includes("IN OPERATION")) ||
          (hostId === "su-ai" && st.textBuf.includes("DDT STARTS AT"))
        ) {
          st.phase = "online";
          st.onlineMs = performance.now() - st.bootStartMs;
          updateTerminalView();
        }
      }
    } else if (msg.type === "error") {
      st.phase = "error";
      st.error = msg.error;
      console.error("[host " + hostId + "]", msg.error);
      st.term.write("\r\n[ERROR] " + msg.error + "\r\n");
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
}

// Quick-boot buttons & control key helpers
document.querySelectorAll("[data-quick-boot]").forEach(btn => {
  btn.addEventListener("click", () => selectAndBootHost(btn.dataset.quickBoot));
});
document.getElementById("btn-ctrlz").onclick = () => {
  const st = hostState.get(selectedHostId);
  if (st?.conSAB) { pushConsoleInput(st.conSAB, "\x1a"); st.term?.focus(); }
};
document.getElementById("btn-ctrlc").onclick = () => {
  const st = hostState.get(selectedHostId);
  if (st?.conSAB) { pushConsoleInput(st.conSAB, "\x03"); st.term?.focus(); }
};
document.getElementById("btn-ctrlcaret").onclick = () => {
  const st = hostState.get(selectedHostId);
  if (st?.conSAB) { pushConsoleInput(st.conSAB, "\x1e"); st.term?.focus(); }
};

// Map projection & rendering (1973 Logical Map)
let hostHitBoxes = [];

function getNodeXY(key, W, H) {
  const padX = 48, padY = 34;
  const minX = 2.4, maxX = 54.3, minY = 7.7, maxY = 35.3;
  const proj = (pos) => [
    padX + ((pos[0] - minX) / (maxX - minX)) * (W - padX * 2),
    padY + ((pos[1] - minY) / (maxY - minY)) * (H - padY * 2),
  ];
  if (typeof key === "number") {
    const imp = impByNum.get(key);
    return imp ? proj(imp.pos) : [W / 2, H / 2];
  }
  // Host badge position offset from its IMP
  if (typeof key === "string" && key.startsWith("host:")) {
    const hid = key.slice(5);
    const h = HOSTS.find(x => x.id === hid);
    const [ix, iy] = getNodeXY(h.imp, W, H);
    if (hid === "mit-ai") return [ix, iy + 26];
    if (hid === "su-ai") return [ix + 58, iy + 4];
    if (hid === "bbn-tenex") return [ix - 64, iy + 24];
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

function drawMap(now) {
  const rect = mapWrap.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const W = Math.max(300, Math.floor(rect.width));
  const H = Math.max(200, Math.floor(rect.height));
  if (mapCanvas.width !== Math.floor(W * dpr) || mapCanvas.height !== Math.floor(H * dpr)) {
    mapCanvas.width = Math.floor(W * dpr);
    mapCanvas.height = Math.floor(H * dpr);
  }
  const ctx = mapCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);

  pollPacketsFromSAB(now);

  // 1. Historical dimmed lines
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

  // 2. Active IMP modem lines
  for (const [a, b] of ACTIVE_LINES) {
    const [x1, y1] = getNodeXY(a, W, H);
    const [x2, y2] = getNodeXY(b, W, H);
    const routed = (impState.get(a)?.rut?.[b] !== undefined) && (impState.get(b)?.rut?.[a] !== undefined);
    ctx.lineWidth = routed ? 2.2 : 1.5;
    ctx.strokeStyle = routed ? "#111827" : "#9ca3af";
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
  }

  // 3. Host-to-IMP lines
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

  // 4. Dimmed historical IMP nodes
  ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  for (const imp of mapData.imps) {
    if (ACTIVE_IMP_SET.has(imp.number)) continue;
    const [x, y] = getNodeXY(imp.number, W, H);
    ctx.fillStyle = "#d1d5db";
    ctx.beginPath();
    ctx.arc(x, y, 2.8, 0, Math.PI * 2);
    ctx.fill();
    if (W >= 520) {
      ctx.fillStyle = "#9ca3af";
      ctx.fillText(imp.site, x, y - 6);
    }
  }

  // 5. Animated live packets
  for (let i = animPackets.length - 1; i >= 0; i--) {
    const p = animPackets[i];
    const u = (now - p.t0) / p.dur;
    if (u < 0) continue;
    if (u >= 1) { animPackets.splice(i, 1); continue; }
    const [x1, y1] = getNodeXY(p.from, W, H);
    const [x2, y2] = getNodeXY(p.to, W, H);
    const px = x1 + (x2 - x1) * u;
    const py = y1 + (y2 - y1) * u;
    ctx.fillStyle = p.isHost ? "#10b981" : "#0958d9";
    ctx.beginPath();
    ctx.arc(px, py, p.isHost ? 3.5 : 3.2, 0, Math.PI * 2);
    ctx.fill();
  }

  // 6. Active IMP nodes
  ctx.font = (W < 520 ? "600 9px" : "600 10.5px") + " ui-monospace, SFMono-Regular, Menlo, monospace";
  ctx.textAlign = "center";
  for (const imp of ACTIVE_IMPS) {
    const [x, y] = getNodeXY(imp.number, W, H);
    const st = impState.get(imp.number);
    const nRoutes = st ? Object.keys(st.rut).length : 0;
    ctx.fillStyle = nRoutes > 1 ? "#111827" : "#6b7280";
    ctx.beginPath();
    ctx.arc(x, y, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#111827";
    let lx = x, ly = y - 10;
    if (imp.number === 49) { ly = y + 15; }
    else if (imp.number === 2) { lx = x - 16; ly = y + 4; }
    else if (imp.number === 11) { lx = x - 28; ly = y + 4; }
    else if (imp.number === 16) { lx = x - 16; ly = y - 10; }
    else if (imp.number === 5) { ly = y - 10; }
    else if (imp.number === 31 && W < 520) { ly = y + 14; }
    ctx.fillText(imp.site || impByNum.get(imp.number)?.site || ("IMP " + imp.number), lx, ly);
  }

  // 7. Clickable host pills on the map
  hostHitBoxes = [];
  ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const h of HOSTS) {
    const [hx, hy] = getNodeXY("host:" + h.id, W, H);
    const st = hostState.get(h.id);
    const isSel = selectedHostId === h.id;
    const isOnline = st.phase === "online";
    const label = h.name;
    const tw = ctx.measureText(label).width;
    const pw = tw + 18;
    const ph = 20;
    const rx = hx - pw / 2;
    const ry = hy - ph / 2;
    hostHitBoxes.push({ id: h.id, x: rx, y: ry, w: pw, h: ph });

    ctx.fillStyle = isSel ? "#111827" : (isOnline ? "#ecfdf5" : "#ffffff");
    ctx.strokeStyle = isSel ? "#111827" : (isOnline ? "#10b981" : "#9ca3af");
    ctx.lineWidth = isSel ? 1.5 : 1.2;
    ctx.beginPath();
    ctx.roundRect(rx, ry, pw, ph, 10);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isSel ? "#ffffff" : (isOnline ? "#065f46" : "#111827");
    ctx.fillText(label, hx, hy + 0.5);
  }
  ctx.textBaseline = "alphabetic";

  requestAnimationFrame(drawMap);
}

// Click & hover on map host pills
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
  if (st?.fit) { st.fit.fit(); st.term?.scrollToBottom(); }
});

// ---------- Boot ----------
window.__arpanet = {
  getState: () => ({
    totalPackets,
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
      textTail: s.textBuf.slice(-800),
    }])),
  }),
  bootHost: (id) => selectAndBootHost(id),
  sendInput: (id, str) => {
    const st = hostState.get(id);
    if (!st || !st.conSAB) return false;
    pushConsoleInput(st.conSAB, str);
    return true;
  },
};

renderHostCards();
updateTerminalView();
requestAnimationFrame(drawMap);
