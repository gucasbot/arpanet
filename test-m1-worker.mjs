import { workerData, parentPort } from "node:worker_threads";
import fs from "node:fs";
import createH316 from "./wasm/h316.js";
import { createArpaNet } from "./wasm/sab_runtime.js";

const { impNum, nodeId, netSAB, simhScript, impCode, impConfig } = workerData;

const Module = await createH316({
  print: () => {},
  printErr: () => {},
});

Module._arpaNet = createArpaNet(netSAB, nodeId, (statusText) => {
  parentPort.postMessage({ type: "status", impNum, statusText });
});

Module.FS.writeFile("/impconfig.simh", impConfig);
Module.FS.writeFile("/impcode.simh", impCode);
Module.FS.writeFile("/run.simh", simhScript);

parentPort.postMessage({ type: "started", impNum });
Module.callMain(["/run.simh"]);
