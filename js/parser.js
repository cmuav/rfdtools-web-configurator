// Port of TSession.ParseATI5QueryResponseLine. Each line looks like:
//   "S5:NAME(N)[min..max]=value{Opt1,Opt2,...}"
// Multipoint mode prefixes lines with a node-number, e.g. "[02]S5:..."; we skip those characters.

const isLetter = (c) => /[A-Za-z]/.test(c);
const isNum = (c) => /[0-9]/.test(c);

function skipNodeNumber(line) {
  for (let i = 0; i < line.length; i++) if (isLetter(line[i])) return i;
  return 0;
}

function parseDesignator(line, i) {
  i = skipNodeNumber(line);
  if (!isLetter(line[i])) return null;
  let d = line[i++];
  while (line[i] !== ":") {
    if (!isNum(line[i])) return null;
    d += line[i++];
  }
  return { designator: d, idx: i };
}

function parseName(line, i) {
  let n = "";
  while (i < line.length && line[i] !== "(" && line[i] !== "=") n += line[i++];
  return { name: n, idx: i };
}

function parseRange(line, i, name) {
  if (line[i] !== "[") return null;
  i++;
  const dotIdx = line.indexOf("..", i);
  if (dotIdx < 0) return null;
  const min = parseInt(line.slice(i, dotIdx), 10);
  i = dotIdx + 2;
  const closeIdx = line.indexOf("]", i);
  if (closeIdx < 0) return null;
  const max = parseInt(line.slice(i, closeIdx), 10);
  i = closeIdx + 1;
  return { range: { min, max, increment: getIncrement(name) }, idx: i };
}

function parseOptions(line, i) {
  if (line[i] !== "{") return null;
  i++;
  const opts = [];
  let cur = "";
  while (i < line.length && line[i] !== "}") {
    if (line[i] === ",") { if (cur.length) opts.push(cur); cur = ""; i++; }
    else cur += line[i++];
  }
  if (cur.length) opts.push(cur);
  return { options: opts, idx: i };
}

function getIncrement(name) {
  if (name === "MIN_FREQ" || name === "MAX_FREQ") return 500;
  if (name === "MAX_WINDOW") return 20;
  return 1;
}

function rangeEnumerate(range) {
  const out = [];
  for (let v = range.min; v <= range.max; v += range.increment) out.push(v);
  if (out[out.length - 1] !== range.max) out.push(range.max);
  return out;
}

function rangeIncludingValue(range, value) {
  const opts = rangeEnumerate(range);
  if (opts.includes(value)) return opts;
  // Insert value in sorted order (matches GetOptionsIncludingValue).
  for (let i = 0; i < opts.length; i++) {
    if (opts[i] > value) { opts.splice(i, 0, value); return opts; }
  }
  opts.push(value);
  return opts;
}

function checkAllInts(opts) {
  const out = new Array(opts.length);
  for (let i = 0; i < opts.length; i++) {
    const n = parseInt(opts[i], 10);
    if (Number.isNaN(n) || String(n) !== opts[i].trim()) return null;
    out[i] = n;
  }
  return out;
}

function getScaleFactor(name, ints, value) {
  if (name === "SERIAL_SPEED") {
    return ints.some((n) => n < 1000) ? 1 : 0.001;
  }
  if (value !== 0) {
    if (ints.some((n) => n === value)) return 1;
    if (ints.some((n) => Math.floor(n / 1000) === value)) return 0.001;
  }
  return 1;
}

function isCapital(c) { return c >= "A" && c <= "Z"; }
function splitOptionName(name) {
  let start = 0;
  const out = [];
  for (let i = 1; i < name.length; i++) {
    if (isCapital(name[i]) && !isCapital(name[i - 1])) {
      out.push(name.slice(start, i)); start = i;
    } else if (isCapital(name[i - 1]) && !isCapital(name[i]) && start !== i - 1) {
      out.push(name.slice(start, i - 1)); start = i - 1;
    }
  }
  if (start < name.length) out.push(name.slice(start));
  return out;
}

function buildOptionObjects(range, optionStrings, name, value) {
  if (!range || !optionStrings) return null;
  const ints = checkAllInts(optionStrings);
  if (ints) {
    const scale = getScaleFactor(name, ints, value);
    return ints.map((n, i) => ({ value: Math.round(scale * n), label: optionStrings[i] }));
  }
  const inclusive = rangeIncludingValue(range, value);
  if (optionStrings.length === 2) {
    return [
      { value: inclusive[0], label: optionStrings[0] },
      { value: inclusive[inclusive.length - 1], label: optionStrings[1] },
    ];
  }
  if (inclusive.length === optionStrings.length) {
    return inclusive.map((v, i) => ({ value: v, label: optionStrings[i] }));
  }
  if (inclusive.length < optionStrings.length) {
    // Group similar option names by suffix. (Mirrors C# implementation.)
    const grouped = new Array(inclusive.length);
    let prev = null, cnt = 0, allowMerge = false;
    for (const o of optionStrings) {
      const parts = splitOptionName(o);
      if (parts.length === 0) continue;
      const tail = parts[parts.length - 1];
      if (tail === prev) { cnt++; if (cnt >= grouped.length - 1) allowMerge = true; }
      else { cnt = 0; prev = tail; }
      if (cnt >= grouped.length) continue;
      grouped[cnt] = (grouped[cnt] ? grouped[cnt] + "/" : "") + o;
    }
    if (allowMerge) return inclusive.map((v, i) => ({ value: v, label: grouped[i] || String(v) }));
    return null;
  }
  return null;
}

export function parseATI5QueryLine(line) {
  try {
    line = line.replace(/\r/g, "");
    if (!line) return null;
    let i = 0;
    const d = parseDesignator(line, i);
    if (!d) return null;
    i = d.idx + 1;
    const n = parseName(line, i);
    if (!n.name || n.name.length === 0 || n.name === "RESERVED") return null;
    i = n.idx;
    let range = null;
    if (line[i] === "(") {
      while (line[i] !== ")") i++;
      i++;
      const r = parseRange(line, i, n.name);
      if (!r) return null;
      range = r.range;
      i = r.idx;
    }
    if (line[i] !== "=") return null;
    i++;
    let valStr = "";
    while (i < line.length && isNum(line[i])) valStr += line[i++];
    if (!valStr) return null;
    const value = parseInt(valStr, 10);
    let optionStrings = null;
    if (i < line.length) {
      if (line[i] === "{") {
        const o = parseOptions(line, i);
        if (!o) return null;
        optionStrings = o.options;
      } else if (line[i] !== "\r" && line[i] !== "\n") {
        return null;
      }
    }
    return {
      designator: d.designator,
      name: n.name,
      range,
      value,
      options: buildOptionObjects(range, optionStrings, n.name, value),
      increment: getIncrement(n.name),
    };
  } catch {
    return null;
  }
}

// Parse a short ATI5 line (without ranges/options): "S5:NAME=value"
export function parseATI5ShortLine(line) {
  try {
    line = line.replace(/\r/g, "");
    if (!line) return null;
    let i = 0;
    const d = parseDesignator(line, i);
    if (!d) return null;
    i = d.idx + 1;
    const n = parseName(line, i);
    if (!n.name) return null;
    i = n.idx;
    if (line[i] !== "=") return null;
    i++;
    const value = parseInt(line.slice(i), 10);
    if (Number.isNaN(value)) return null;
    return { designator: d.designator, name: n.name, value };
  } catch { return null; }
}

export function parseATI5Query(text) {
  const out = {};
  for (const line of text.split(/[\r\n]+/)) {
    const s = parseATI5QueryLine(line);
    if (s) out[s.name] = s;
  }
  return out;
}

export function parseATI5Short(text) {
  const out = {};
  for (const line of text.split(/[\r\n]+/)) {
    const s = parseATI5ShortLine(line);
    if (s) out[s.name] = s;
  }
  return out;
}

// Default settings injected by TSession constructor; only added if their name appears in
// the short ATI5 listing but not in the query response.
const DEFAULT_QUERY_LINES = [
  "S21:GPO1_3STATLED(N)[0..1]=0{Off,On,}",
  "S22:GPO1_0TXEN485(N)[0..1]=0{Off,On,}",
  "S23:RATE/FREQBAND(N)[0..3]=0{LoAus,HiAus,StdNZ,LoUSA,HiUSA,StdEU,LbtEU,StdPRC,StdINS,HiLbtJAP,HiStdJAP,LoLbtJAP,LoStdJAP,}",
  "S20:ANT_MODE(N)[0..3]=0{Ant1&2,Ant1,Ant2,Ant1=TX;2=RX,}",
];
const DEFAULT_SETTINGS = (() => {
  const out = {};
  for (const l of DEFAULT_QUERY_LINES) {
    const s = parseATI5QueryLine(l);
    if (s) out[s.name] = s;
  }
  return out;
})();

// Combine query + short responses into a setting dictionary.
export function buildSettings(queryResponse, shortResponse) {
  const settings = parseATI5Query(queryResponse || "");
  const shortMap = parseATI5Short(shortResponse || "");
  // Inject defaults if the short response references them.
  for (const [name, def] of Object.entries(DEFAULT_SETTINGS)) {
    if (shortMap[name] && !settings[name]) {
      settings[name] = { ...def, value: shortMap[name].value };
    }
  }
  // Update any setting's value from the short response (the short response has the live value).
  for (const [name, sh] of Object.entries(shortMap)) {
    if (settings[name]) settings[name].value = sh.value;
  }
  return settings;
}

export const __test__ = { rangeEnumerate, splitOptionName };
