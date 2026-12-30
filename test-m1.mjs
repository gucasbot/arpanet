import { Worker } from "node:worker_threads";
import fs from "node:fs";
import { createNetSAB, CHAN_BASE_I32, CHAN_STRIDE_I32, CH_SRC_PORT, CH_DST_PORT, CH_TX_PACKETS, CH_TX_WORDS } from "./wasm/sab_layout.js";

const impCode = fs.readFileSync("/workspace/arpanet-research/tenex-zoo/net/impcode.simh", "utf8");
const impConfig = fs.readFileSync("/workspace/arpanet-research/tenex-zoo/net/impconfig.simh", "utf8");

function makeImpScript(impNum, peerPort, myPort) {
  return [
    "do /impconfig.simh",
    "set imp num=" + impNum,
    "do /impcode.simh",
    "dep 1005 177774",
    "dep 3623 000000",
    "dep 6512 101000",
    "set hi1 disabled",
    "set mi1 enabled",
    "attach -u mi1 " + myPort + ":127.0.0.1:" + peerPort,
    "set cpu idle=03360",
    "dep cpu idleips 15000000",
    "go",
  ].join("\n") + "\n";
}

function parseRut(statusText) {
  const m = statusText.match(/^mem 165 (.+)$/m);
  if (!m) return {};
  const words = m[1].trim().split(/\s+/).map(w => parseInt(w, 8));
  const out = {};
  for (let i = 0; i < words.length; i++) {
    if ((words[i] & 0o100000) === 0) out[i] = words[i] & 0o37;
  }
  return out;
}

const netSAB = createNetSAB();
const t0 = performance.now();
const latest = {};

const w6 = new Worker(new URL("./test-m1-worker.mjs", import.meta.url), {
  workerData: { impNum: 6, nodeId: 1, netSAB, simhScript: makeImpScript(6, 11012, 11006), impCode, impConfig }
});
const w12 = new Worker(new URL("./test-m1-worker.mjs", import.meta.url), {
  workerData: { impNum: 12, nodeId: 2, netSAB, simhScript: makeImpScript(12, 11006, 11012), impCode, impConfig }
});

for (const w of [w6, w12]) {
  w.on("message", (msg) => {
    if (msg.type === "status") {
      latest[msg.impNum] = parseRut(msg.statusText);
    }
  });
}

// Wait 3s to converge, then measure CPU over 10s
for (let t = 0; t < 18; t++) {
  await new Promise(r => setTimeout(r, 2000));
  console.log("t=" + ((t + 1) * 2) + "s", JSON.stringify({ i6: latest[6], i12: latest[12] }));
  if (latest[6]?.[12] && latest[12]?.[6]) { console.log("CONVERGED!"); break; }
}
const converged = {
  imp6: latest[6],
  imp12: latest[12],
  elapsedSec: ((performance.now() - t0) / 1000).toFixed(1),
};
console.log("After 4s RUT:", JSON.stringify(converged));

const cpu0 = process.cpuUsage();
const wall0 = performance.now();
await new Promise(r => setTimeout(r, 10000));
const cpu1 = process.cpuUsage(cpu0);
const wallMs = performance.now() - wall0;
const totalCpuPct = ((cpu1.user + cpu1.system) / 1000) / wallMs * 100;

const i32 = new Int32Array(netSAB);
const nCh = Atomics.load(i32, 1);
const chans = [];
for (let i = 0; i < nCh; i++) {
  const b = CHAN_BASE_I32 + i * CHAN_STRIDE_I32;
  chans.push({
    src: i32[b + CH_SRC_PORT],
    dst: i32[b + CH_DST_PORT],
    pkts: Atomics.load(i32, b + CH_TX_PACKETS),
    words: Atomics.load(i32, b + CH_TX_WORDS),
  });
}

console.log("After 14s RUT:", JSON.stringify({ imp6: latest[6], imp12: latest[12] }));
console.log("Channels:", JSON.stringify(chans));
console.log("2 IMPs combined CPU:", totalCpuPct.toFixed(1) + "% (" + (totalCpuPct / 2).toFixed(2) + "% per IMP)");

await w6.terminate();
await w12.terminate();
process.exit(0);
