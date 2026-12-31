# arpanet

The September 1973 ARPANET running locally in your browser.

Ten simulated Honeywell 316 IMP packet switches run the original 1973 BBN IMP 3050 firmware in Web Workers, exchanging real packets over in-page `SharedArrayBuffer` ring buffers at authentic line timing. Click any of the three PDP-10 hosts on the map (**MIT-AI**, **SU-AI**, or **BBN-TENEX**) to lazy-load its sparse disk images into browser OPFS, boot the machine, and telnet across the country.

## Quick try
1. Open the page — the 1973 US logical map appears immediately, and all 10 IMPs converge routing in ~21 seconds.
2. **Quick start (2.2 MB):** click **BBN-TENEX** → wait ~3 s for `TENEX IN OPERATION` → press `Ctrl-C` → type `LOGIN GUEST SECRET 1` → `SYST`.
3. **Coast-to-coast telnet:** click **MIT-AI** (87 MB, cached locally in OPFS after first load) and **SU-AI** (77 MB). On **MIT-AI**, press `Ctrl-Z`, type `:LOGIN GUEST`, then `:NCPTN 13` to telnet across 6 live IMPs (`MIT → ILLINOIS → UTAH → LBL → SRI → AMES → STANFORD`) into Stanford's WAITS 6.17/K.

## Run locally
```bash
node server.mjs
# open http://127.0.0.1:8787
```
For static hosting without custom `COOP`/`COEP` headers (e.g. GitHub Pages under `/arpanet/`), `coi-serviceworker.min.js` at the root automatically enables cross-origin isolation on first reload.

## Verify end-to-end
```bash
node verify.mjs
```
Runs headless Chromium end-to-end: boots all 10 IMPs, verifies routing convergence and idle CPU, boots BBN-TENEX, MIT-AI, and SU-AI on OPFS, telnets from MIT-AI to SU-AI across 6 IMPs, and captures screenshots + GIF/MP4.

## Attribution

Built on [Arpanet Zoo](https://github.com/aap/arpanet-zoo) by [aap](https://github.com/aap) and [Oscar Vermeulen](https://obsolescence.dev/), which provides the machine setups, disk images, and IMP configuration; [SIMH](https://github.com/open-simh/simh) emulates the H316 IMPs and [ka10-simh](https://github.com/aap/ka10-simh) emulates the PDP-10 computers.

- **Arpanet Zoo:** 1973 network topology, IMP patches, and host configurations.
- **SIMH:** Honeywell 316 IMP simulator. **ka10-simh:** Richard Cornwell / Angelo Papenhoff PDP-10 KA10 simulator. Both compiled to WebAssembly with Emscripten.
- **Vintage systems:** BBN IMP 3050 (1973), MIT-AI ITS 1652, Stanford SU-AI WAITS 6.17/K (SAILDART archive), BBN-TENEX 1.34.0.
- **Terminal:** xterm.js 5.5.0 + xterm-addon-fit, **COOP/COEP fallback:** coi-serviceworker.
- **Fonts:** [Courier Prime](https://github.com/quoteunquoteapps/CourierPrime) and [IBM Plex Mono](https://github.com/IBM/plex), under the SIL Open Font License (see [license](vendor/fonts/LICENSE)).
