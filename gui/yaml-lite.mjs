// Minimal, dependency-free YAML support for config.yaml:
// - parse(): block mappings/sequences, plain/quoted scalars, single-line flow collections and
//   block scalars (| and >). Anchors, aliases, tags and multi-document streams are rejected.
// - setIn()/deleteIn(): edit one mapping path in the original text and leave every other line
//   (including comments and unknown sections) untouched.
// - stringify(): block-style YAML with 2-space indentation (same layout the proxy writes).

export class YamlError extends Error {
  constructor(message, line) {
    super(line ? `${message} (dòng ${line})` : message);
    this.line = line;
  }
}

// Removes a trailing comment outside quotes.
function stripComment(s) {
  let quote = "";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === "\\" && quote === '"') i++;
      else if (c === quote) {
        if (quote === "'" && s[i + 1] === "'") i++;
        else quote = "";
      }
    } else if (c === '"' || c === "'") {
      if (i === 0 || /[\s:\[{,-]/.test(s[i - 1])) quote = c;
    } else if (c === "#" && (i === 0 || /\s/.test(s[i - 1]))) {
      return s.slice(0, i);
    }
  }
  return s;
}

function splitLines(text) {
  return String(text).replace(/^\uFEFF/, "").split(/\r?\n/).map((raw, i) => {
    const body = stripComment(raw).replace(/\s+$/, "");
    const indent = body.length ? body.length - body.trimStart().length : -1;
    if (/^\t/.test(raw) && body.trim()) throw new YamlError("Không hỗ trợ tab để thụt lề", i + 1);
    return { raw, no: i + 1, indent, text: body.trim() };
  });
}

const KEY_RE = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#'"{\[\]},&*!|>%@`-][^#]*?|-[^\s#][^#]*?)\s*:(?:\s+|$)/;

function unquoteKey(k) {
  if (k.startsWith('"')) return JSON.parse(k);
  if (k.startsWith("'")) return k.slice(1, -1).replace(/''/g, "'");
  return k;
}

function parseDoubleQuoted(s, no) {
  try {
    return JSON.parse(s.replace(/\\x([0-9a-fA-F]{2})/g, "\\u00$1").replace(/\\\//g, "/").replace(/\t/g, "\\t"));
  } catch {
    throw new YamlError("Chuỗi trong ngoặc kép không hợp lệ", no);
  }
}

export function parseScalar(s, no) {
  s = s.trim();
  if (s === "" || s === "~" || s === "null" || s === "Null" || s === "NULL") return null;
  if (/^[&*!]/.test(s)) throw new YamlError("Không hỗ trợ anchor/alias/tag YAML", no);
  if (s.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(s)) throw new YamlError("Thiếu dấu \" đóng", no);
    return parseDoubleQuoted(s, no);
  }
  if (s.startsWith("'")) {
    if (!/^'(?:[^']|'')*'$/.test(s)) throw new YamlError("Thiếu dấu ' đóng", no);
    return s.slice(1, -1).replace(/''/g, "'");
  }
  if (s.startsWith("[") || s.startsWith("{")) return parseFlow(s, no);
  if (/^(true|True|TRUE)$/.test(s)) return true;
  if (/^(false|False|FALSE)$/.test(s)) return false;
  if (/^[-+]?(0|[1-9][0-9_]*)$/.test(s)) return Number(s.replace(/_/g, ""));
  if (/^0x[0-9a-fA-F]+$/.test(s)) return Number(s);
  if (/^[-+]?([0-9]*\.[0-9]+|[0-9]+\.[0-9]*)([eE][-+]?[0-9]+)?$/.test(s)) return Number(s);
  return s;
}

// Single-line flow collections: [a, "b", {c: 1}] and {a: 1, b: [x]}.
function parseFlow(s, no) {
  let i = 0;
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const value = () => {
    ws();
    if (s[i] === "[") {
      i++;
      const out = [];
      ws();
      if (s[i] === "]") {
        i++;
        return out;
      }
      for (;;) {
        out.push(value());
        ws();
        if (s[i] === ",") {
          i++;
          ws();
          if (s[i] === "]") {
            i++;
            return out;
          }
          continue;
        }
        if (s[i] === "]") {
          i++;
          return out;
        }
        throw new YamlError("Danh sách [..] không hợp lệ", no);
      }
    }
    if (s[i] === "{") {
      i++;
      const out = {};
      ws();
      if (s[i] === "}") {
        i++;
        return out;
      }
      for (;;) {
        ws();
        const k = token(true);
        ws();
        if (s[i] !== ":") throw new YamlError("Thiếu ':' trong {..}", no);
        i++;
        out[k] = value();
        ws();
        if (s[i] === ",") {
          i++;
          continue;
        }
        if (s[i] === "}") {
          i++;
          return out;
        }
        throw new YamlError("Đối tượng {..} không hợp lệ", no);
      }
    }
    return parseScalar(token(false), no);
  };
  const token = (isKey) => {
    ws();
    const start = i;
    if (s[i] === '"' || s[i] === "'") {
      const q = s[i++];
      while (i < s.length) {
        if (q === '"' && s[i] === "\\") i += 2;
        else if (s[i] === q) {
          if (q === "'" && s[i + 1] === "'") i += 2;
          else break;
        } else i++;
      }
      i++;
      const raw = s.slice(start, i);
      return isKey ? unquoteKey(raw) : raw;
    }
    while (i < s.length && !/[,\]}]/.test(s[i]) && !(isKey && s[i] === ":")) i++;
    return s.slice(start, i).trim();
  };
  const out = value();
  ws();
  if (i !== s.length) throw new YamlError("Ký tự thừa sau danh sách/đối tượng", no);
  return out;
}

export function parse(text) {
  const lines = splitLines(text);
  let i = 0;
  const skip = () => {
    while (i < lines.length && (lines[i].indent < 0 || lines[i].text === "---" || lines[i].text.startsWith("%"))) {
      if (lines[i].text === "---" && i > 0 && lines.slice(0, i).some((l) => l.indent >= 0 && l.text !== "---")) {
        throw new YamlError("Không hỗ trợ nhiều document YAML", lines[i].no);
      }
      i++;
    }
  };
  const isSeq = (l) => l.text === "-" || l.text.startsWith("- ");

  function blockScalar(header, parentIndent) {
    const folded = header[0] === ">";
    const keep = header.includes("+");
    const strip = header.includes("-");
    const out = [];
    let ind = -1;
    while (i < lines.length) {
      const raw = lines[i].raw;
      if (raw.trim() === "") {
        out.push("");
        i++;
        continue;
      }
      const n = raw.length - raw.trimStart().length;
      if (n <= parentIndent) break;
      if (ind < 0) ind = n;
      if (n < ind) break;
      out.push(raw.slice(ind));
      i++;
    }
    while (!keep && out.length && out[out.length - 1] === "") out.pop();
    let s = folded ? out.join("\n").replace(/([^\n])\n(?!\n)/g, "$1 ") : out.join("\n");
    if (!strip) s += "\n";
    return s;
  }

  function valueAfter(rest, ownIndent, no) {
    if (/^[|>][-+0-9]*$/.test(rest)) return blockScalar(rest, ownIndent);
    if (rest !== "") return parseScalar(rest, no);
    skip();
    if (i >= lines.length) return null;
    const next = lines[i];
    if (next.indent > ownIndent) return block(next.indent);
    if (next.indent === ownIndent && isSeq(next)) return seq(ownIndent);
    return null;
  }

  function map(ind) {
    const out = {};
    for (;;) {
      skip();
      if (i >= lines.length) return out;
      const l = lines[i];
      if (l.indent < ind) return out;
      if (l.indent > ind) throw new YamlError("Thụt lề không hợp lệ", l.no);
      if (isSeq(l)) return out;
      const m = KEY_RE.exec(l.text);
      if (!m) throw new YamlError(`Dòng không phải "khoá: giá trị": ${l.text.slice(0, 40)}`, l.no);
      const key = unquoteKey(m[1].trim());
      if (Object.prototype.hasOwnProperty.call(out, key)) throw new YamlError(`Khoá "${key}" bị lặp`, l.no);
      i++;
      out[key] = valueAfter(l.text.slice(m[0].length).trim(), ind, l.no);
    }
  }

  function seq(ind) {
    const out = [];
    for (;;) {
      skip();
      if (i >= lines.length) return out;
      const l = lines[i];
      if (l.indent !== ind || !isSeq(l)) {
        if (l.indent > ind) throw new YamlError("Thụt lề không hợp lệ", l.no);
        return out;
      }
      const rest = l.text === "-" ? "" : l.text.slice(2).trim();
      const restIndent = l.indent + (l.text.length - l.text.slice(1).trimStart().length);
      if (rest && KEY_RE.test(rest) && !/^[\[{"']/.test(rest)) {
        // "- key: value" starts a mapping whose keys align with "key".
        lines[i] = { ...l, indent: restIndent, text: rest };
        out.push(map(restIndent));
      } else if (rest && isSeq({ text: rest })) {
        lines[i] = { ...l, indent: restIndent, text: rest };
        out.push(seq(restIndent));
      } else {
        i++;
        out.push(valueAfter(rest, ind, l.no));
      }
    }
  }

  function block(ind) {
    skip();
    if (i >= lines.length) return null;
    return isSeq(lines[i]) ? seq(ind) : map(ind);
  }

  skip();
  if (i >= lines.length) return {};
  const first = lines[i];
  let root;
  if (!isSeq(first) && !KEY_RE.test(first.text)) {
    root = parseScalar(first.text, first.no);
    i++;
  } else {
    root = block(first.indent);
  }
  skip();
  if (i < lines.length) throw new YamlError("Thụt lề không hợp lệ", lines[i].no);
  return root;
}

// ---------- Serialisation ----------

const PLAIN_KEY = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/;
const fmtKey = (k) => (PLAIN_KEY.test(k) ? k : JSON.stringify(k));

function fmtScalar(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "null";
  return JSON.stringify(String(v));
}

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// Lines for `value` placed under a key/item at `indent` spaces.
function blockLines(value, indent) {
  const pad = " ".repeat(indent);
  const out = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (isObj(item) && Object.keys(item).length) {
        const sub = blockLines(item, indent + 2);
        out.push(pad + "- " + sub[0].slice(indent + 2), ...sub.slice(1));
      } else if (Array.isArray(item) && item.length) {
        const sub = blockLines(item, indent + 2);
        out.push(pad + "- " + sub[0].slice(indent + 2), ...sub.slice(1));
      } else {
        out.push(pad + "- " + inline(item));
      }
    }
  } else {
    for (const [k, v] of Object.entries(value)) {
      if ((isObj(v) && Object.keys(v).length) || (Array.isArray(v) && v.length)) {
        out.push(`${pad}${fmtKey(k)}:`, ...blockLines(v, indent + 2));
      } else {
        out.push(`${pad}${fmtKey(k)}: ${inline(v)}`);
      }
    }
  }
  return out;
}

function inline(v) {
  if (Array.isArray(v)) return v.length ? `[${v.map(inline).join(", ")}]` : "[]";
  if (isObj(v)) {
    const e = Object.entries(v);
    return e.length ? `{${e.map(([k, x]) => `${fmtKey(k)}: ${inline(x)}`).join(", ")}}` : "{}";
  }
  return fmtScalar(v);
}

export function stringify(value) {
  if (isObj(value) || Array.isArray(value)) {
    const lines = blockLines(value, 0);
    return lines.length ? lines.join("\n") + "\n" : inline(value) + "\n";
  }
  return fmtScalar(value) + "\n";
}

// ---------- In-place editing ----------

// Returns { keyLine, end, indent } for a mapping path, or the deepest found ancestor.
function locate(lines, pathArr) {
  let start = 0;
  let end = lines.length;
  let parentIndent = -1;
  let found = null;
  for (let depth = 0; depth < pathArr.length; depth++) {
    const key = pathArr[depth];
    let childIndent = -1;
    let hit = -1;
    for (let j = start; j < end; j++) {
      const l = lines[j];
      if (l.indent < 0) continue;
      if (childIndent < 0) {
        if (l.indent <= parentIndent) break;
        childIndent = l.indent;
      }
      if (l.indent !== childIndent || l.text.startsWith("- ") || l.text === "-") continue;
      const m = KEY_RE.exec(l.text);
      if (m && unquoteKey(m[1].trim()) === key) {
        hit = j;
        break;
      }
    }
    if (hit < 0) return { found, depth, childIndent, start, end, parentIndent };
    // Node extent: deeper lines, plus sequence items at the key's own indent.
    let last = hit;
    for (let j = hit + 1; j < end; j++) {
      const l = lines[j];
      if (l.indent < 0) continue;
      if (l.indent > childIndent || (l.indent === childIndent && (l.text.startsWith("- ") || l.text === "-"))) last = j;
      else break;
    }
    found = { keyLine: hit, end: last + 1, indent: childIndent };
    start = hit + 1;
    end = last + 1;
    parentIndent = childIndent;
  }
  return { found, depth: pathArr.length };
}

function nestValue(pathArr, value) {
  let v = value;
  for (let k = pathArr.length - 1; k >= 0; k--) v = { [pathArr[k]]: v };
  return v;
}

function keyedLines(key, value, indent) {
  return blockLines({ [key]: value }, indent);
}

const eol = (text) => (/\r\n/.test(text) ? "\r\n" : "\n");

// Sets a mapping path to `value`, creating parents as needed. Other lines are preserved.
export function setIn(text, pathArr, value) {
  if (!pathArr.length) return stringify(value);
  const nl = eol(text);
  const lines = splitLines(text);
  const raw = lines.map((l) => l.raw);
  const loc = locate(lines, pathArr);
  if (loc.depth === pathArr.length && loc.found) {
    const { keyLine, end, indent } = loc.found;
    const out = keyedLines(pathArr[pathArr.length - 1], value, indent);
    // Keep the trailing comment of a scalar line ("port: 8317 # note").
    const oldRaw = raw[keyLine];
    const body = stripComment(oldRaw);
    if (out.length === 1 && body.length < oldRaw.length) out[0] += " " + oldRaw.slice(body.length).trim();
    raw.splice(keyLine, end - keyLine, ...out);
    return raw.join(nl);
  }
  const rest = pathArr.slice(loc.depth);
  if (loc.found) {
    // Ancestor exists. If its value is inline (e.g. "api-keys: []"), rewrite the ancestor.
    const { keyLine, end, indent } = loc.found;
    const anc = lines[keyLine];
    const m = KEY_RE.exec(anc.text);
    const inlineRest = anc.text.slice(m[0].length).trim();
    if (inlineRest !== "" || end === keyLine + 1) {
      const current = inlineRest !== "" ? parseScalar(inlineRest, anc.no) : null;
      const merged = isObj(current) ? { ...current } : {};
      let cur = merged;
      for (let k = 0; k < rest.length - 1; k++) {
        cur[rest[k]] = isObj(cur[rest[k]]) ? { ...cur[rest[k]] } : {};
        cur = cur[rest[k]];
      }
      cur[rest[rest.length - 1]] = value;
      raw.splice(keyLine, end - keyLine, ...keyedLines(pathArr[loc.depth - 1], merged, indent));
      return raw.join(nl);
    }
    const childIndent = loc.childIndent > indent ? loc.childIndent : indent + 2;
    const add = keyedLines(rest[0], nestValue(rest.slice(1), value), childIndent);
    raw.splice(end, 0, ...add);
    return raw.join(nl);
  }
  // Nothing found: append a new top-level section.
  const rootIndent = lines.find((l) => l.indent >= 0)?.indent ?? 0;
  while (raw.length && raw[raw.length - 1].trim() === "") raw.pop();
  const add = keyedLines(rest[0], nestValue(rest.slice(1), value), rootIndent);
  return [...raw, ...(raw.length ? [""] : []), ...add, ""].join(nl);
}

// Removes a mapping path. Returns the new text, or the original text when the path is absent.
export function deleteIn(text, pathArr) {
  const nl = eol(text);
  const lines = splitLines(text);
  const loc = locate(lines, pathArr);
  if (loc.depth !== pathArr.length || !loc.found) return text;
  const raw = lines.map((l) => l.raw);
  raw.splice(loc.found.keyLine, loc.found.end - loc.found.keyLine);
  let out = raw.join(nl);
  // Prune a parent mapping that became empty ("requests:" with nothing left under it).
  if (pathArr.length > 1) {
    const parentPath = pathArr.slice(0, -1);
    let parsed;
    try {
      parsed = parse(out);
    } catch {
      return out;
    }
    if (getIn(parsed, parentPath) === null) out = deleteIn(out, parentPath);
  }
  return out;
}

export function getIn(obj, pathArr) {
  let cur = obj;
  for (const k of pathArr) {
    if (!isObj(cur) || !Object.prototype.hasOwnProperty.call(cur, k)) return undefined;
    cur = cur[k];
  }
  return cur;
}
