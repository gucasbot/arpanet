// Remove operator-console messages, including messages interrupted by user output.
const esc = s => s.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
const lit = s => [...s].map(c => new RegExp(esc(c)));
const TIME = [..."dd:dd:dd\r\n"].map(c => c === "d" ? /\d/ : new RegExp(esc(c)));

const HEADERS = [
  /TV 11 WENT DOWN -- +/y,
  /TV 11 (?:CAME UP|WENT UP|IS UP) -- +/y,
  /IMP: Interface-reset msg +/y,
  /IMP: [A-Za-z][A-Za-z ,'!-]*? +(?=\d)/y,
  /(?:NET|NCP|DSK|IP): [A-Z][A-Z a-z ,'!-]*? +(?=\d)/y,
  /[0-7]{6}\/[ \t]+[0-7]+[ \t]+[0-7]+[ \t]+TARAKA[ \t]+/y,
  / ?LOGIN +(?:TARAKA|\.BATCH|GUNNER|OPERATOR|\.DRGN|\.MSTR) *\d+ +/y,
  / ?LOGOUT +[A-Z0-9._$%]+ *\d* */y,
  / ?LOGIN +(?!GUEST +0 +\d\d:)[A-Z0-9._$%]+ +\d+ +(?:HST[0-7]+ +)?(?=\d\d:\d\d:\d\d)/y,
  / ?CHUNAME +[A-Z0-9._$% ]+? +(?=\d\d:\d\d)/y,
];
const SIMPLE = [
  /\x07{1,2}(?=IMP:)/y,
  /KA: GUEST; *GUEST MAIL - NON-EXISTENT DIRECTORY\r?\n/y,
  /CRASH; NO FILES, USER DIRECTORY DELETED\r?\n/y,
  /KA ITS \d+ SYSTEM JOB USING THIS CONSOLE\.\r?\n/y,
];
const FIXED = [
  "KA: GUEST; GUEST MAIL - NON-EXISTENT DIRECTORY\r\n",
  "CRASH; NO FILES, USER DIRECTORY DELETED\r\n",
  "KA ITS 1652 SYSTEM JOB USING THIS CONSOLE.\r\n",
];
const USERS = ["TARAKA", ".BATCH", "GUNNER", "OPERATOR", ".DRGN", ".MSTR"];

function splitMessage(s, template) {
  const n = template.length, width = (n + 1) * 2;
  let cost = new Int32Array(width).fill(100000);
  let next = new Int32Array(width);
  cost[0] = 0;
  const trace = [];
  let best = null;
  const limit = Math.min(s.length, n + 800);

  for (let i = 0; i < limit; i++) {
    next.fill(100000);
    const back = new Int16Array(width).fill(-1);
    const c = s[i];
    for (let k = 0; k < n * 2; k++) {
      const v = cost[k];
      if (v >= 100000) continue;
      const j = k >> 1, mode = k & 1;
      if (template[j].test(c)) {
        const nk = (j + 1) * 2 + 1;
        const nv = v + (mode === 1 || i === 0 ? 0 : 5);
        if (nv < next[nk]) { next[nk] = nv; back[nk] = k; }
      }
      if (i > 0) {
        const nk = j * 2;
        const nv = v + (mode === 1 ? 5 : 0);
        if (nv < next[nk]) { next[nk] = nv; back[nk] = k; }
      }
    }
    trace.push(back);
    const t = cost; cost = next; next = t;
    const end = cost[n * 2 + 1];
    if (end < 100000 && (!best || end < best.cost)) best = { end: i + 1, cost: end };
    if (best && (best.cost === 0 || i + 1 - best.end >= 40)) break;
  }

  if (best) {
    let state = n * 2 + 1, normal = "", removed = "";
    for (let i = best.end - 1; i >= 0; i--) {
      if (state & 1) removed = s[i] + removed;
      else normal = s[i] + normal;
      state = trace[i][state];
    }
    return { complete: true, end: best.end, normal, removed };
  }
  let alive = false;
  for (let k = 0; k < n * 2; k++) if (cost[k] < 100000) { alive = true; break; }
  return { complete: false, alive: alive && s.length < n + 800 };
}

function possible(s, interactive) {
  if (!s || s.length > 160) return false;
  if (FIXED.some(f => f.startsWith(s))) return true;
  if (interactive && ("IT IS NOW ".startsWith(s) || /^IT IS NOW [^\r\n]*\r?$/.test(s))) return true;
  if (/^\x07{1,2}(?:I|IM|IMP|IMP:)?$/.test(s) || s === "\x07\x07IMP:" ) return true;

  const starts = ["TV 11 WENT DOWN -- ", "TV 11 CAME UP -- ", "IMP: ", "NET: ", "NCP: ", "DSK: ", "IP: "];
  for (const p of starts) if (p.startsWith(s)) return true;

  const suffix = "[ \\t\\d:]*\\r?";
  if (/^(?:IMP: |NET: |NCP: |DSK: |IP: )[^\r\n]{0,100}$/.test(s)) return true;
  if (/^TV 11 (?:WENT DOWN|CAME UP) -- [\d:]*\r?$/.test(s)) return true;

  if (/^[0-7]{1,6}$/.test(s) || /^[0-7]{6}\/[ \t0-7]*$/.test(s)) return true;
  let m = /^[0-7]{6}\/[ \t]+[0-7]+[ \t]+[0-7]+[ \t]+([A-Z]*)([ \t\d:]*)\r?$/.exec(s);
  if (m && "TARAKA".startsWith(m[1])) return true;

  m = /^ ?(LOGIN|LOGOUT|CHUNAME)(.*)$/s.exec(s);
  if (!m) {
    if ([" LOGIN", "LOGOUT", " LOGOUT", "CHUNAME", " CHUNAME", "LOGIN"].some(p => p.startsWith(s))) return true;
  } else {
    const rest = m[2];
    if (m[1] === "LOGIN") {
      if (/^ *$/.test(rest)) return true;
      if (interactive && /^ +[A-Z0-9._$%]+(?: +[A-Z0-9:]+)* *\r?$/.test(rest) &&
          !/^ +GUEST +0 +\d/.test(rest)) return true;
      const u = /^ +([A-Z0-9._$%]+)(.*)$/s.exec(rest);
      return !!u && USERS.some(name => name.startsWith(u[1]) && (!u[2] || name === u[1])) && /^[ \t\d:\r]*$/.test(u[2]);
    }
    return /^[ \tA-Z0-9._$%:\r]*$/.test(rest);
  }
  void suffix;
  return false;
}

function getTemplate(s) {
  for (const re of HEADERS) {
    re.lastIndex = 0;
    const m = re.exec(s);
    if (m?.[0]) return [...lit(m[0]), ...TIME];
  }
  // Recognize interruption inside the distinctive header itself.
  for (const h of ["IMP: Interface-reset msg  ", "TV 11 WENT DOWN -- "]) {
    if (!s.startsWith(h.slice(0, 5))) continue;
    let j = 0;
    for (let i = 0; i < s.length && j < h.length; i++) if (s[i] === h[j]) j++;
    if (j === h.length) return [...lit(h), ...TIME];
  }
  return null;
}

const MARK = String.fromCharCode(0);

function createBaseFilter(hostId) {
  let buf = "", removed = "", interactive = false;
  let last = "\n";

  function process(input = "", final = false) {
    buf += input;
    if (hostId === "su-ai") { const out = buf; buf = ""; return out; }
    let out = "", i = 0;
    const emit = text => { out += text; if (text) last = text[text.length - 1]; };

    while (i < buf.length) {
      const c = buf[i];
      const s = buf.slice(i);
      let matched = false;

      if (hostId === "bbn-tenex") {
        const atLine = last === "\n" || last === "\r";
        if (atLine) {
          const m = /^ *NO (?:CHECKDISK|AUTOJOBS FILE)\r?\n/.exec(s);
          if (m) { removed += m[0]; out += MARK; i += m[0].length; continue; }
          const t = s.replace(/^ +/, "");
          if (!final && ["NO CHECKDISK\r\n", "NO AUTOJOBS FILE\r\n"].some(p => p.startsWith(t)) &&
              (t.length > 0 || last === "\n")) break;
        }
        emit(c); i++; continue;
      }

      for (const re of SIMPLE) {
        re.lastIndex = 0;
        const m = re.exec(s);
        if (m) {
          removed += m[0]; out += MARK; i += m[0].length; matched = true; break;
        }
      }
      if (matched) continue;

      if (interactive && s.startsWith("IT IS NOW ")) {
        const m = /^IT IS NOW [^\r\n]*\r?\n/.exec(s);
        if (m) { removed += m[0]; out += MARK; i += m[0].length; continue; }
      }

      const template = getTemplate(s);
      if (template) {
        const r = splitMessage(s, template);
        if (r.complete) {
          removed += r.removed;
          out += MARK;
          emit(r.normal);
          i += r.end;
          continue;
        }
        if (r.alive && !final) break;
      } else if (!final && possible(s, interactive)) {
        break;
      }

      if (s.startsWith("Welcome to ITS!") || s.startsWith("Happy hacking!")) interactive = true;
      emit(c); i++;
    }
    buf = buf.slice(i);
    return out;
  }

  return {
    push(text) { return process(text); },
    flush() { return process("", true); },
    pending() { return buf.length > 0; },
    removed() { return removed; },
  };
}

export function createConsoleFilter(hostId) {
  const base = createBaseFilter(hostId);
  let echo = "", line = "", held = "", extra = "", manual = false;



  function shouldHold() {
    if (hostId !== "mit-ai" || !line) return false;
    if (line === "." || line === "@") return true;
    if (manual) {
      const current = line.replace(/^[.*@]+/, "");
      return !!current && echo.toUpperCase().startsWith(current.toUpperCase());
    }
    if (!echo) return false;
    const expected = echo.replace(/[\r\n]/g, "").toUpperCase();
    const current = line.replace(/^[.*@]+/, "").toUpperCase();
    return expected.length > 1 && current.length > 0 &&
      current.length < expected.length && expected.startsWith(current);
  }

  const replacements = [
    ["EXIT\r\n^C\r\n", ""],
    ["EXIT\n^C\n", ""],
  ];
  if (hostId === "bbn-tenex") replacements.push(
    ["$UKA: GUEST; GUEST MAIL - NON-EXISTENT DIRECTORY\r\n", "\r\n"],
    ["KA: GUEST; GUEST MAIL - NON-EXISTENT DIRECTORY\r\n", ""],
  );

  function clean(text, final) {
    if (hostId === "su-ai") return text;
    const t = extra + text;
    extra = "";
    let out = "";
    for (let i = 0; i < t.length;) {
      const c = t[i];
      if (c === "E" || c === "$" || c === "K") {
        const rest = t.slice(i);
        const starts = replacements.filter(([a]) => a[0] === c);
        if (!final && starts.some(([a]) => a.length > rest.length && a.startsWith(rest))) {
          extra = rest;
          break;
        }
        const match = starts.find(([a]) => rest.startsWith(a));
        if (match) {
          out += match[1];
          i += match[0].length;
          continue;
        }
      }
      if (c !== "\x07") out += c;
      i++;
    }
    return out;
  }

  function emitLine(c) {
    if (c === "\n") line = "";
    else if (c !== "\r") line = (line + c).slice(-300);
    return c;
  }

  function run(input, final) {
    const t = final ? base.flush() : base.push(input);
    let out = "";
    for (let i = 0; i < t.length; i++) {
      const c = t[i];
      if (c === MARK) {
        if (held && (held === "\r\n" || held === "\n")) {
          // ITS advanced to a fresh line before printing the operator message.
          held = "";
        }
        continue;
      }
      if (held) {
        if (held === "\r" && c === "\n") { held += c; continue; }
        for (const h of held) out += emitLine(h);
        held = "";
      }
      if ((c === "\r" || c === "\n") && shouldHold()) held = c;
      else out += emitLine(c);
    }
    if (final && held) {
      for (const h of held) out += emitLine(h);
      held = "";
    }
    return clean(out, final);
  }

  return {
    push(text) { return run(text, false); },
    flush() { return run("", true); },
    pending() { return base.pending() || !!held || !!extra; },
    removed() { return base.removed(); },
    setEcho(text, isManual = false) { echo = text || ""; manual = isManual; },
  };
}
