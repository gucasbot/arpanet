// Live ARPANET-in-a-tab topology: 10 active 1973 IMPs + 3 clickable vintage hosts.
// Ports follow arpanet-zoo's deterministic scheme:
//   modem:    11000 + 100*k + impNum
//   imp-host: 20000 + 100*hostIdx + impNum
//   host-imp: 21000 + 100*hostIdx + impNum

export const ACTIVE_IMPS = [
  { number: 6,  site: "MIT",      place: "Cambridge, MA" },
  { number: 12, site: "ILLINOIS", place: "Urbana, IL" },
  { number: 4,  site: "UTAH",     place: "Salt Lake City, UT" },
  { number: 34, site: "LBL",      place: "Berkeley, CA" },
  { number: 2,  site: "SRI",      place: "Menlo Park, CA" },
  { number: 16, site: "AMES",     place: "Moffett Field, CA" },
  { number: 11, site: "STANFORD", place: "Stanford, CA" },
  { number: 31, site: "CCA",      place: "Cambridge, MA" },
  { number: 5,  site: "BBN",      place: "Cambridge, MA" },
  { number: 49, site: "BBN-RCC",  place: "Cambridge, MA" },
];

export const ACTIVE_IMP_SET = new Set(ACTIVE_IMPS.map(i => i.number));

export const ACTIVE_LINES = [
  [6, 12],
  [12, 4],
  [4, 34],
  [34, 2],
  [2, 16],
  [16, 11],
  [6, 31],
  [31, 5],
  [5, 49],
];

export const HOSTS = [
  {
    id: "mit-ai",
    name: "MIT-AI",
    label: "MIT AI Lab",
    os: "ITS 1652 (1970s)",
    hw: "DEC PDP-10 KA10",
    imp: 6,
    hostIdx: 2, // hi3 -> octal 206 (134 decimal)
    octal: "206",
    decimal: 134,
    impOptions: ["convert"], // ITS uses 96-bit leaders; H316 converts to 32-bit
    downloadMB: 87.2,
    hint: "Press Ctrl-Z, type :LOGIN GUEST then :NCPTN 13 to telnet across 6 IMPs to Stanford (SU-AI), or :NCPTN 361 for BBN-TENEX.",
    disks: [
      { name: "rp03.0", url: "disks/mit-ai/rp03.0.sdsk.gz", rawBytes: 82534400 },
      { name: "rp03.1", url: "disks/mit-ai/rp03.1.sdsk.gz", rawBytes: 82534400 },
      { name: "rp03.2", url: "disks/mit-ai/rp03.2.sdsk.gz", rawBytes: 82534400 },
      { name: "rp03.3", url: "disks/mit-ai/rp03.3.sdsk.gz", rawBytes: 82534400 },
    ],
    bootFiles: [
      { name: "dskdmp.rim", url: "disks/mit-ai/dskdmp.rim" },
    ],
  },
  {
    id: "su-ai",
    name: "SU-AI",
    label: "Stanford AI Lab",
    os: "WAITS 6.17/K (Aug 1974)",
    hw: "DEC PDP-10 KA10",
    imp: 11,
    hostIdx: 0, // hi1 -> octal 13 (11 decimal)
    octal: "13",
    decimal: 11,
    impOptions: [],
    downloadMB: 76.8,
    hint: "Type LOGIN NET,GUE (then any name), or telnet here from MIT-AI (:NCPTN 13) or BBN-TENEX (TELNET SU-AI).",
    disks: [
      { name: "SYS000.ckd", url: "disks/su-ai/SYS000.ckd.sdsk.gz", rawBytes: 206136832 },
      { name: "SYS001.ckd", url: "disks/su-ai/SYS001.ckd.sdsk.gz", rawBytes: 206136832 },
      { name: "SYS002.ckd", url: "disks/su-ai/SYS002.ckd.sdsk.gz", rawBytes: 206136832 },
    ],
    bootFiles: [
      { name: "SYSTEM.DMP.K17", url: "disks/su-ai/SYSTEM.DMP.K17" },
    ],
  },
  {
    id: "bbn-tenex",
    name: "BBN-TENEX",
    label: "BBN System C",
    os: "TENEX 1.34.0 (Dec 1975)",
    hw: "DEC PDP-10 KA10 + BBN pager",
    imp: 49,
    hostIdx: 3, // hi4 -> octal 361 (241 decimal)
    octal: "361",
    decimal: 241,
    impOptions: [],
    downloadMB: 2.2,
    hint: "Press Ctrl-C, type LOGIN GUEST SECRET 1 — then try TELNET SU-AI, TELNET MIT-AI, or EMACS.",
    disks: [
      { name: "pack0.3330", url: "disks/bbn-tenex/pack0.3330.sdsk.gz", rawBytes: 46192896 },
      { name: "pack1.3330", url: "disks/bbn-tenex/pack1.3330.sdsk.gz", rawBytes: 46116864 },
      { name: "pack2.3330", url: "disks/bbn-tenex/pack2.3330.sdsk.gz", rawBytes: 46854144 },
      { name: "pack3.3330", url: "disks/bbn-tenex/pack3.3330.sdsk.gz", rawBytes: 46114560 },
      { name: "pack4.3330", url: "disks/bbn-tenex/pack4.3330.sdsk.gz", rawBytes: 87277824 },
    ],
    bootFiles: [
      { name: "rlrmon.bbn-system-c", url: "disks/bbn-tenex/rlrmon.bbn-system-c" },
    ],
  },
];

export function modemPort(impNum, lineIdx) {
  return 11000 + 100 * lineIdx + impNum;
}

export function impHostPort(impNum, hostIdx) {
  return 20000 + 100 * hostIdx + impNum;
}

export function hostImpPort(impNum, hostIdx) {
  return 21000 + 100 * hostIdx + impNum;
}

// Compute each IMP's modem lines (1-indexed) and attached hosts
export function getImpWiring(impNum) {
  const lines = [];
  const peerLineCount = {};
  for (const [a, b] of ACTIVE_LINES) {
    peerLineCount[a] = (peerLineCount[a] || 0) + 1;
    const ka = peerLineCount[a];
    peerLineCount[b] = (peerLineCount[b] || 0) + 1;
    const kb = peerLineCount[b];
    if (a === impNum) {
      lines.push({ k: ka, peer: b, peerK: kb, myPort: modemPort(a, ka), peerPort: modemPort(b, kb) });
    } else if (b === impNum) {
      lines.push({ k: kb, peer: a, peerK: ka, myPort: modemPort(b, kb), peerPort: modemPort(a, ka) });
    }
  }
  const hosts = HOSTS.filter(h => h.imp === impNum);
  return { lines, hosts };
}

export function buildImpScript(impNum, idleIps = 10000000) {
  const { lines, hosts } = getImpWiring(impNum);
  const out = [
    "do /impconfig.simh",
    "set imp num=" + impNum,
    "do /impcode.simh",
    "dep 1005 177774",
    "dep 3623 000000",
    "dep 6512 101000",
    "set hi1 disabled",
  ];
  for (const ln of lines) {
    out.push("set mi" + ln.k + " enabled");
    out.push("attach -u mi" + ln.k + " " + ln.myPort + ":127.0.0.1:" + ln.peerPort);
  }
  for (const h of hosts) {
    const hi = h.hostIdx + 1;
    out.push("set hi" + hi + " enabled");
    for (const opt of h.impOptions) out.push("set hi" + hi + " " + opt);
    out.push("attach -u hi" + hi + " " + impHostPort(impNum, h.hostIdx) + ":127.0.0.1:" + hostImpPort(impNum, h.hostIdx));
  }
  out.push("set cpu idle=03360");
  out.push("dep cpu idleips " + idleIps);
  out.push("go");
  return out.join("\n") + "\n";
}

export function buildHostScript(host) {
  const impLink = hostImpPort(host.imp, host.hostIdx) + ":127.0.0.1:" + impHostPort(host.imp, host.hostIdx);
  if (host.id === "bbn-tenex") {
    return [
      "send delay=1M",
      "set console wru=034",
      "set cpu 256k bbn idle",
      "set ptp enabled",
      "set ptr enabled",
      "set dt enabled",
      "set mta enabled type=a",
      "set mta0 7T",
      "set dc enabled",
      "set imp enabled bbn",
      "set imp ncp",
      "set imp nodhcp",
      "attach -u imp " + impLink,
      "set lpt enabled",
      "set rti enabled",
      "deposit rti back 18628",
      "set ddc disabled",
      "set dpb disabled",
      "set rpa disabled",
      "set rpb disabled",
      "set tua disabled",
      "set fha disabled",
      "attach lpt /printer.txt",
      "set sa enabled",
      "set sad enabled",
      "set sad5 disabled",
      "set sad6 disabled",
      "set sad7 disabled",
      "attach sad0 /sdsk/pack0.3330",
      "attach sad1 /sdsk/pack1.3330",
      "attach sad2 /sdsk/pack2.3330",
      "attach sad3 /sdsk/pack3.3330",
      "attach sad4 /sdsk/pack4.3330",
      String.raw`expect "\n" sleep 1; send "SYSGO1\033G"; continue`,
      "load -c /rlrmon.bbn-system-c",
      "go 3174",
    ].join("\n") + "\n";
  }
  if (host.id === "mit-ai") {
    return [
      String.raw`expect -p "DSKDMP" send "ITS\rIMPUS=\eG\r" ; continue`,
      "set console wru=034",
      "set cpu its",
      "set cpu 1024k",
      "set cpu idle",
      "set cpu mpx",
      "set rpa dis",
      "set rpb dis",
      "set tua dis",
      "set fha dis",
      "set dpb dis",
      "set lpt dis",
      "set cr dis",
      "set dc disable",
      "set dtc dis",
      "set dk dis",
      "set pd enabled",
      "set pd on",
      "set tk enabled",
      "set dpk enabled",
      "set mty enabled",
      "set imp enabled",
      "set imp ncp",
      "at -u imp " + impLink,
      "set ch dis",
      "at ptr /dskdmp.rim",
      "at dpa0 /sdsk/rp03.2",
      "at dpa1 /sdsk/rp03.3",
      "at dpa2 /sdsk/rp03.0",
      "at dpa3 /sdsk/rp03.1",
      "set mta mpx=7",
      "set mta type=b",
      "set dt mpx=6",
      "set imp mpx=4",
      "set dpa noheaders",
      "set imx enabled mpx=3",
      "set imx channel=2;unit0;axis0;negate",
      "set imx channel=3;unit0;axis1",
      "set imx channel=10;unit0;axis3;negate",
      "set imx channel=5;unit1;axis0;negate",
      "set imx channel=6;unit1;axis1",
      "set imx channel=30;unit1;axis3;negate",
      "set imx channel=70;unit2;axis0",
      "set imx channel=71;unit2;axis1;negate",
      "set imx channel=73;unit2;axis3",
      "set imx channel=77;unit3;axis0",
      "set imx channel=76;unit3;axis1;negate",
      "set imx channel=74;unit3;axis3",
      "b ptr",
    ].join("\n") + "\n";
  }
  if (host.id === "su-ai") {
    return [
      "set console wru=034",
      "set cr disable",
      "set cp disable",
      "set dpa disable",
      "set dpb disable",
      "set rpa disable",
      "set rpb disable",
      "set tua disable",
      "set fha disable",
      "set dt disable",
      "set dc disable",
      "set mta disable",
      "set pmp enable",
      "set mtc enable",
      "set dtc enable",
      "set dcs enable",
      "set dct enable",
      "set dkb enable",
      "set iii disable",
      "set pclk enable",
      "set cpu waits maoff",
      "set mtc dct=02",
      "set dtc dct=01",
      "set pmp0 dev=60",
      "set pmp0 type=3330-2",
      "set pmp1 type=3330-2",
      "set pmp2 type=3330-2",
      "set throttle 1000/1",
      "set lpt waits",
      "attach lpt -n /printer.txt",
      "attach pmp0 /sdsk/SYS000.ckd",
      "attach pmp1 /sdsk/SYS001.ckd",
      "attach pmp2 /sdsk/SYS002.ckd",
      "set imp enable",
      "set imp waits",
      "set imp ncp",
      "attach imp " + impLink,
      "load -d /SYSTEM.DMP.K17",
      "go 200",
    ].join("\n") + "\n";
  }
  throw new Error("Unknown host: " + host.id);
}
