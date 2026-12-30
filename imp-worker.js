import createH316 from "./wasm/h316.js";
import { createArpaNet } from "./wasm/sab_runtime.js";
import { buildImpScript } from "./topology.js";

let impCodeCache = null;
let impConfigCache = null;

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (msg.type !== "start") return;
  const { impNum, nodeId, netSAB, idleIps } = msg;
  try {
    if (!impCodeCache) {
      const [codeResp, cfgResp] = await Promise.all([
        fetch("./wasm/impcode.simh"),
        fetch("./wasm/impconfig.simh"),
      ]);
      impCodeCache = await codeResp.text();
      impConfigCache = await cfgResp.text();
    }

    const Module = await createH316({
      print: () => {},
      printErr: () => {},
      locateFile: (p) => "./wasm/" + p,
    });

    Module._arpaNet = createArpaNet(netSAB, nodeId, (statusText) => {
      self.postMessage({ type: "status", impNum, statusText });
    });

    Module.FS.writeFile("/impconfig.simh", impConfigCache);
    Module.FS.writeFile("/impcode.simh", impCodeCache);
    Module.FS.writeFile("/run.simh", buildImpScript(impNum, idleIps || 10000000));

    self.postMessage({ type: "started", impNum });
    Module.callMain(["/run.simh"]);
  } catch (err) {
    self.postMessage({ type: "error", impNum, error: String(err) });
  }
};
