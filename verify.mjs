#!/usr/bin/env node
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(ROOT, "verify-out");
const LAUNCH_DIR = "/workspace/arpanet-launch";
fs.mkdirSync(OUT_DIR, { recursive: true });
fs.mkdirSync(LAUNCH_DIR, { recursive: true });

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".simh": "text/plain; charset=utf-8",
  ".gz": "application/octet-stream",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function startServer() {
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, "http://127.0.0.1").pathname);
    if (p.endsWith("/")) p += "index.html";
    const file = path.normalize(path.join(ROOT, p));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("Not found"); return;
    }
    const ext = path.extname(file);
    const stat = fs.statSync(file);
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, url: "http://127.0.0.1:" + server.address().port + "/" }));
  });
}

async function launchChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "arpanet-chrome-"));
  const proc = spawn("/usr/bin/google-chrome", [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu-sandbox",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    "--user-data-dir=" + userDataDir,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  let wsUrl = null;
  const stderrLines = [];
  proc.stderr.on("data", (d) => {
    const s = d.toString();
    stderrLines.push(s);
    const m = s.match(/DevTools listening on (ws:\/\/[^\s]+)/);
    if (m) wsUrl = m[1];
  });
  for (let i = 0; i < 100 && !wsUrl; i++) await sleep(100);
  if (!wsUrl) throw new Error("Chrome failed to start: " + stderrLines.join(""));
  return { proc, wsUrl, userDataDir };
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.handlers = new Map();
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(msg.error.message));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        for (const fn of this.handlers.get(msg.method) || []) fn(msg.params);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(fn);
  }
  async eval(expression) {
    const r = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result?.value;
  }
  async screenshot(outPath, fullPage = false) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: fullPage });
    fs.writeFileSync(outPath, Buffer.from(data, "base64"));
  }
}

async function connectTarget(browserWsUrl) {
  const bws = new WebSocket(browserWsUrl);
  await new Promise((r, j) => { bws.onopen = r; bws.onerror = j; });
  const browser = new CDP(bws);
  const { targetId } = await browser.send("Target.createTarget", { url: "about:blank" });
  const listUrl = browserWsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*/, "/json/list");
  const targets = await (await fetch(listUrl)).json();
  const t = targets.find((x) => x.id === targetId);
  const pws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { pws.onopen = r; pws.onerror = j; });
  return { bws, pws, page: new CDP(pws) };
}

function getTreeCpuAndRss(rootPid) {
  try {
    const pids = execSync("ps -e -o pid=,ppid=", { encoding: "utf8" }).trim().split("\n").reduce((acc, ln) => { const [p, pp] = ln.trim().split(/\s+/).map(Number); acc.push([p, pp]); return acc; }, []);
    const tree = new Set([rootPid]);
    for (let k = 0; k < 5; k++) for (const [p, pp] of pids) if (tree.has(pp)) tree.add(p);
    const procPids = [...tree];
    let cpuTicks = 0, rssKb = 0;
    for (const pid of procPids) {
      try {
        const st = fs.readFileSync("/proc/" + pid + "/stat", "utf8").split(" ");
        cpuTicks += Number(st[13]) + Number(st[14]);
        const status = fs.readFileSync("/proc/" + pid + "/status", "utf8");
        const m = status.match(/^VmRSS:\s+(\d+)/m);
        if (m) rssKb += Number(m[1]);
      } catch {}
    }
    return { cpuTicks, rssMB: Math.round(rssKb / 1024), procs: procPids.length };
  } catch {
    return { cpuTicks: 0, rssMB: 0, procs: 0 };
  }
}

const report = { pass: false, timings: {}, errors: [] };
let srv, chrome, conns;

try {
  srv = await startServer();
  console.log("Server:", srv.url);
  chrome = await launchChrome();
  conns = await connectTarget(chrome.wsUrl);
  const { page } = conns;

  await page.send("Page.enable");
  await page.send("Runtime.enable");
  await page.send("Network.enable");
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });

  const consoleErrors = [];
  const pageErrors = [];
  page.on("Runtime.consoleAPICalled", (p) => {
    const txt = p.args.map(a => a.value ?? a.description).join(" "); console.log("[console." + p.type + "]", txt); if (p.type === "error") consoleErrors.push(txt);
  });
  page.on("Runtime.exceptionThrown", (p) => {
    const err = p.exceptionDetails.exception?.description || p.exceptionDetails.text; console.log("[pageError]", err); pageErrors.push(err);
  });

  const tNav = performance.now();
  await page.send("Page.navigate", { url: srv.url });

  // 1. Wait for app & crossOriginIsolated
  let state = null;
  for (let i = 0; i < 100; i++) {
    state = await page.eval("window.__arpanet ? window.__arpanet.getState() : null");
    if (state) break;
    await sleep(100);
  }
  if (!state) throw new Error("window.__arpanet never initialized");
  const coi = await page.eval("self.crossOriginIsolated");
  if (!coi) throw new Error("Not crossOriginIsolated!");
  report.timings.mapReadyMs = Math.round(performance.now() - tNav);
  console.log("Map ready in", report.timings.mapReadyMs, "ms, crossOriginIsolated =", coi);

  // UI regression checks for the compact machine list, stable layout and goal tracker.
  async function checkInterface(stage) {
    for (const [width, height] of [[1280, 800], [1024, 820], [390, 844]]) {
      await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
      await sleep(250);
      const result = await page.eval(`(() => {
        const toggle = document.querySelector("#guide-toggle");
        const menu = document.querySelector("#guide");
        const rows = [...document.querySelectorAll("#intro-cards > .intro-card")];
        const visible = el => !!el && !el.hidden && getComputedStyle(el).display !== "none";
        const errors = [];
        if (!visible(toggle) || !toggle.textContent.includes("of 5") || !toggle.querySelector(".goal-chevron"))
          errors.push("Goal tracker is missing");
        if (/What can I do[?]/i.test(document.documentElement.outerHTML)) errors.push("Old guide text remains");
        if (document.querySelector("#tab-hint")) errors.push("Duplicate tab hint remains");
        if (!document.body.classList.contains("has-session")) {
          rows.forEach((row, i) => {
            const c = getComputedStyle(row);
            if (c.borderBottomStyle !== "none" || (i === 0 ? c.borderTopStyle !== "none" : c.borderTopStyle === "none"))
              errors.push("Unexpected machine list divider on row " + (i + 1));
          });
        }
        toggle.click();
        if (!visible(menu) || menu.querySelectorAll("[data-guide]").length !== 5)
          errors.push("Goal tracker did not expand to five goals");
        const r = menu.getBoundingClientRect();
        if (r.left < 0 || r.right > innerWidth + 1) errors.push("Goal menu exceeds viewport");
        toggle.click();
        if (visible(menu)) errors.push("Goal menu did not close");
        if (document.documentElement.scrollWidth > innerWidth + 1) errors.push("Horizontal overflow");
        const map = document.querySelector(".map-card").getBoundingClientRect();
        if (map.width <= 0 || map.height <= 0) errors.push("Map is not visible");
        return { errors, map: [map.x, map.y, map.width, map.height].map(Math.round) };
      })`);
      if (result.errors.length) throw new Error(stage + " at " + width + "px: " + result.errors.join("; "));
      if (width >= 981) {
        const key = "layout-" + width;
        if (!report[key]) report[key] = result.map;
        else if (result.map.some((v, i) => Math.abs(v - report[key][i]) > 2))
          throw new Error(stage + " at " + width + "px: map moved from " + report[key] + " to " + result.map);
      }
    }
    await page.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
    await sleep(250);
    console.log("Interface checks passed:", stage);
  }
  await checkInterface("landing");

  // 2. Wait for all 10 IMPs to start AND routing to converge (IMP 6 -> IMP 11 and IMP 6 -> IMP 49)
  const tImp0 = performance.now();
  let converged = false;
  for (let i = 0; i < 90; i++) {
    await sleep(1000);
    state = await page.eval("window.__arpanet.getState()");
    const r6 = state.imps[6]?.routes || [];
    const r11 = state.imps[11]?.routes || [];
    const r49 = state.imps[49]?.routes || [];
    if (i % 5 === 0 || (r6.includes(11) && r6.includes(49))) {
      console.log("  t=" + (i + 1) + "s pkts=" + state.totalPackets + " imp6_routes=" + JSON.stringify(r6));
    }
    if (r6.includes(11) && r11.includes(6) && r6.includes(49) && r49.includes(6)) {
      converged = true;
      break;
    }
  }
  report.timings.impConvergeSec = +((performance.now() - tImp0) / 1000).toFixed(1);
  if (!converged) throw new Error("IMPs did not converge routing! Last IMP 6 routes: " + JSON.stringify(state.imps[6]?.routes));
  console.log("10 IMPs converged in", report.timings.impConvergeSec, "s, total packets:", state.totalPackets);

  // 3. Measure 10-IMP idle CPU over 8 seconds
  const c0 = getTreeCpuAndRss(chrome.proc.pid);
  const w0 = performance.now();
  await sleep(8000);
  const c1 = getTreeCpuAndRss(chrome.proc.pid);
  const wMs = performance.now() - w0;
  // Linux CLK_TCK = 100
  const impCpuPct = ((c1.cpuTicks - c0.cpuTicks) * 10) / wMs * 100;
  report.timings.tenImpsIdleCpuPct = +impCpuPct.toFixed(1);
  report.timings.tenImpsRssMB = c1.rssMB;
  console.log("10 IMPs + Chrome idle CPU:", report.timings.tenImpsIdleCpuPct + "% total (" + (impCpuPct / 10).toFixed(1) + "%/IMP), RSS:", c1.rssMB, "MB");

  await page.screenshot(path.join(OUT_DIR, "01-map-routed-1280x800.png"), true);
  fs.copyFileSync(path.join(OUT_DIR, "01-map-routed-1280x800.png"), path.join(LAUNCH_DIR, "01-map-routed-1280x800.png"));

  // 4. Boot BBN-TENEX (2.2 MB quick start)
  console.log("Booting BBN-TENEX...");
  await page.eval('window.__arpanet.bootHost("bbn-tenex")');
  let tenexUp = false;
  for (let i = 0; i < 60; i++) {
    await sleep(500);
    state = await page.eval("window.__arpanet.getState()");
    if (state.hosts["bbn-tenex"].phase === "online") { tenexUp = true; break; }
  }
  if (!tenexUp) throw new Error("BBN-TENEX failed to boot: " + JSON.stringify(state.hosts["bbn-tenex"]));
  report.timings.tenexOnlineMs = state.hosts["bbn-tenex"].onlineMs;
  report.timings.tenexBackend = state.hosts["bbn-tenex"].backend;
  console.log("BBN-TENEX online in", report.timings.tenexOnlineMs, "ms (" + report.timings.tenexBackend + ")");
  await sleep(1000);
  await page.eval(`window.__arpanet.sendInput("bbn-tenex", ${JSON.stringify("\x03")})`);
  await sleep(1500);
  await page.eval(`window.__arpanet.sendInput("bbn-tenex", ${JSON.stringify("LOGIN GUEST SECRET 1\r")})`);
  await sleep(2000);
  await page.eval(`window.__arpanet.sendInput("bbn-tenex", ${JSON.stringify("SYST\r")})`);
  await sleep(1500);
  state = await page.eval("window.__arpanet.getState()");
  console.log("BBN-TENEX tail:", JSON.stringify(state.hosts["bbn-tenex"].textTail.slice(-260)));
  await page.screenshot(path.join(OUT_DIR, "02-bbn-tenex-1280x800.png"), true);
  fs.copyFileSync(path.join(OUT_DIR, "02-bbn-tenex-1280x800.png"), path.join(LAUNCH_DIR, "02-bbn-tenex-1280x800.png"));

  await checkInterface("BBN session");
  const bbnGhost = await page.eval("window.__arpanet.getGhost()");
  state = await page.eval("window.__arpanet.getState()");
  if (state.hosts["bbn-tenex"].loggedIn && bbnGhost.prompt?.cmd !== "TELNET MIT-AI")
    throw new Error("Unexpected BBN terminal suggestion: " + JSON.stringify(bbnGhost));

  // 5. Boot MIT-AI (ITS) and SU-AI (WAITS) in parallel!
  console.log("Booting MIT-AI (ITS) and SU-AI (WAITS)...");
  await page.eval('window.__arpanet.bootHost("su-ai")');
  await page.eval('window.__arpanet.bootHost("mit-ai")');
  let bothUp = false;
  for (let i = 0; i < 180; i++) {
    await sleep(1000);
    state = await page.eval("window.__arpanet.getState()");
    const m = state.hosts["mit-ai"];
    const s = state.hosts["su-ai"];
    const hiMit = state.imps[6]?.hiReady?.[3];
    const hiSu = state.imps[11]?.hiReady?.[1];
    if (i % 5 === 0 || (m.phase === "online" && s.phase === "online" && hiMit && hiSu)) {
      console.log("  t=" + (i + 1) + "s MIT=" + m.phase + "(hi=" + hiMit + ") SU=" + s.phase + "(hi=" + hiSu + ")");
    }
    if (m.phase === "online" && s.phase === "online" && hiMit && hiSu) {
      bothUp = true;
      break;
    }
  }
  if (!bothUp) throw new Error("MIT-AI or SU-AI did not reach online+net: " + JSON.stringify({ mit: state.hosts["mit-ai"], su: state.hosts["su-ai"], hi6: state.imps[6]?.hiReady, hi11: state.imps[11]?.hiReady }));
  report.timings.mitOnlineMs = state.hosts["mit-ai"].onlineMs;
  report.timings.suOnlineMs = state.hosts["su-ai"].onlineMs;
  report.timings.mitBackend = state.hosts["mit-ai"].backend;
  report.timings.suBackend = state.hosts["su-ai"].backend;
  console.log("MIT-AI online in", report.timings.mitOnlineMs, "ms, SU-AI online in", report.timings.suOnlineMs, "ms");

  // 6. MIT-AI -> SU-AI TELNET ACROSS 6 IMPs! + Capture GIF frames!
  await page.eval('window.__arpanet.bootHost("mit-ai")'); // select MIT-AI tab
  await sleep(1500);
  const frameDir = path.join(OUT_DIR, "gif-frames");
  fs.mkdirSync(frameDir, { recursive: true });
  let frameIdx = 0;
  const grab = async (count, delayMs = 200) => {
    for (let k = 0; k < count; k++) {
      await page.screenshot(path.join(frameDir, "f" + String(frameIdx++).padStart(4, "0") + ".png"), false);
      await sleep(delayMs);
    }
  };

  console.log("Logging into MIT-AI and telnetting to SU-AI (:NCPTN 13)...");
  await grab(3, 200);
  await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify("\x1a")})`);
  await grab(5, 250);
  await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify(":LOGIN GUEST\r")})`);
  await grab(8, 250);
  await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify(":NCPTN 13\r")})`);

  let reachedStanford = false;
  for (let i = 0; i < 40; i++) {
    await grab(2, 250);
    state = await page.eval("window.__arpanet.getState()");
    const tail = state.hosts["mit-ai"].textTail;
    if (tail.includes("SU-AI") || tail.includes("Stanford")) {
      reachedStanford = true;
      break;
    }
    if (i === 8 || i === 16) {
      // Hit CR to grab SU-AI's attention (as documented in obsolescence.dev)
      await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify("\r")})`);
    }
  }
  console.log("MIT-AI telnet tail:", JSON.stringify(state.hosts["mit-ai"].textTail.slice(-450)));
  if (!reachedStanford) throw new Error("MIT-AI :NCPTN 13 did not reach Stanford SU-AI banner!");

  // Log into SU-AI over the ARPANET!
  await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify("LOGIN NET,GUE\r")})`);
  await grab(10, 250);
  await page.eval(`window.__arpanet.sendInput("mit-ai", ${JSON.stringify("lucasbot\r")})`);
  await grab(10, 250);

  const finalMem = getTreeCpuAndRss(chrome.proc.pid);
  report.timings.allThreeHostsRssMB = finalMem.rssMB;
  console.log("All 3 hosts + 10 IMPs Chrome RSS:", finalMem.rssMB, "MB");

  await page.screenshot(path.join(OUT_DIR, "03-mit-to-stanford-1280x800.png"), true);
  fs.copyFileSync(path.join(OUT_DIR, "03-mit-to-stanford-1280x800.png"), path.join(LAUNCH_DIR, "03-mit-to-stanford-1280x800.png"));

  // 7. 1920x1080 and 390x844 mobile screenshots
  await page.send("Emulation.setDeviceMetricsOverride", { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  await page.screenshot(path.join(OUT_DIR, "04-desktop-1920x1080.png"), false);
  fs.copyFileSync(path.join(OUT_DIR, "04-desktop-1920x1080.png"), path.join(LAUNCH_DIR, "04-desktop-1920x1080.png"));

  await page.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(400);
  await page.screenshot(path.join(OUT_DIR, "05-mobile-390x844.png"), true);

  report.errors = [...consoleErrors, ...pageErrors];
  if (report.errors.length > 0) throw new Error("Console/page errors: " + JSON.stringify(report.errors));

  // Build GIF & MP4 from captured frames
  execSync(
    'ffmpeg -y -framerate 5 -i ' + path.join(frameDir, "f%04d.png") +
    ' -vf "scale=960:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=128[p];[s1][p]paletteuse" ' +
    path.join(LAUNCH_DIR, "mit-to-stanford.gif"),
    { stdio: "ignore" }
  );
  execSync(
    'ffmpeg -y -framerate 5 -i ' + path.join(frameDir, "f%04d.png") +
    ' -c:v libx264 -pix_fmt yuv420p -vf "scale=960:-2" -movflags +faststart ' +
    path.join(LAUNCH_DIR, "mit-to-stanford.mp4"),
    { stdio: "ignore" }
  );

  report.pass = true;
  console.log("=== VERIFY PASS ===");
  console.log(JSON.stringify(report, null, 2));
} finally {
  try { conns?.pws?.close(); conns?.bws?.close(); } catch {}
  try { chrome?.proc?.kill("SIGKILL"); } catch {}
  try { srv?.server?.close(); } catch {}
  try { if (chrome?.userDataDir) fs.rmSync(chrome.userDataDir, { recursive: true, force: true }); } catch {}
}
