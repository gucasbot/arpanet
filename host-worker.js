import createPDP10 from "./wasm/pdp10-ka.js";
import { createArpaNet, createArpaConsole } from "./wasm/sab_runtime.js";
import { createDiskRuntime } from "./wasm/disk_runtime.js";
import { buildHostScript } from "./topology.js";

// WAITS 6.17 rejects calendar-clock years after 1979. Its internal dates
// extend further, so decode the emulator's eight-bit year field instead.
function patchWaitsClock(bytes) {
  const lines = new TextDecoder().decode(bytes).split(String.fromCharCode(10));
  const start = 24759;
  const expected = [
    "135100152744", "303100000007", "263140000000", "221100000012",
    "135200152623", "303200000011", "263140000000", "270200000002",
    "307200000103", "263140000000", "275200000100", "221200000564",
  ];
  if (!expected.every((v, i) => lines[start + i] === v)) return bytes;
  const nop = "255000000000"; // JFCL with no conditions
  for (const i of [24760, 24761, 24764, 24765]) lines[i] = nop;
  lines[24762] = "221100000020"; // IMULI TAC1,16
  return new TextEncoder().encode(lines.join(String.fromCharCode(10)));
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type !== "start") return;
  const { host, nodeId, netSAB, conSAB } = msg;
  try {
    self.postMessage({ type: "phase", hostId: host.id, phase: "downloading" });

    // Track cumulative progress across all disk files for this host
    const fileProgress = new Map();
    const diskRuntime = await createDiskRuntime(host.id, host.disks, (name, loaded, total, cached) => {
      fileProgress.set(name, { loaded, total, cached });
      let sumL = 0, sumT = 0, allCached = true;
      for (const v of fileProgress.values()) {
        sumL += v.loaded;
        sumT += v.total;
        if (!v.cached) allCached = false;
      }
      self.postMessage({
        type: "progress",
        hostId: host.id,
        file: name,
        loaded: sumL,
        total: sumT,
        filesDone: fileProgress.size,
        filesTotal: host.disks.length,
        cached: allCached,
      });
    });

    // Fetch small boot files
    const bootData = [];
    for (const bf of host.bootFiles) {
      const r = await fetch("./" + bf.url);
      if (!r.ok) throw new Error("Failed to fetch " + bf.url + ": " + r.status);
      bootData.push({ name: bf.name, bytes: new Uint8Array(await r.arrayBuffer()) });
    }

    self.postMessage({
      type: "phase",
      hostId: host.id,
      phase: "booting",
      backend: diskRuntime.backendType(),
    });

    const Module = await createPDP10({
      print: (line) => {
        // SIMH banner / messages
        const bytes = new TextEncoder().encode(line + "\r\n");
        self.postMessage({ type: "output", hostId: host.id, bytes }, [bytes.buffer]);
      },
      printErr: (line) => {
        if (line && !line.includes("Non-existent device")) {
          const bytes = new TextEncoder().encode(line + "\r\n");
          self.postMessage({ type: "output", hostId: host.id, bytes }, [bytes.buffer]);
        }
      },
      locateFile: (p) => "./wasm/" + p,
    });

    Module._arpaNet = createArpaNet(netSAB, nodeId);
    Module._arpaDisk = diskRuntime;
    Module._arpaCon = createArpaConsole(conSAB, (chunk) => {
      self.postMessage({ type: "output", hostId: host.id, bytes: chunk }, [chunk.buffer]);
    });

    for (const bf of bootData) {
      if (host.id === "su-ai" && bf.name === "SYSTEM.DMP.K17") {
        bf.bytes = patchWaitsClock(bf.bytes);
      }
      Module.FS.writeFile("/" + bf.name, bf.bytes);
    }
    Module.FS.writeFile("/run.do", buildHostScript(host));

    self.postMessage({ type: "started", hostId: host.id });
    Module.callMain(["/run.do"]);
  } catch (err) {
    self.postMessage({ type: "error", hostId: host.id, error: String(err && err.stack ? err.stack : err) });
  }
};
