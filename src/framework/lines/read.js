// Reading a part's declared lines: the top-level `lines` block names a key of derive's
// output (`on`) that is a line source (plain-data `lineInfo()`), and which of its lines.
// Pure and worker-safe: imports nothing but the error type.
import { SpecError } from "../geometry/errors.js";

const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);

/** The `lines` block in declaration order. A malformed entry is left out (lint reports it). */
export function normalizeLines(part) {
  const block = part?.lines;
  if (!isObj(block)) return [];
  const out = [];
  for (const [name, e] of Object.entries(block)) {
    if (!isObj(e) || typeof e.on !== "string" || !e.on) continue;
    const line = typeof e.line === "string" && e.line ? e.line : name;
    const views = Array.isArray(e.views) ? e.views.filter((v) => typeof v === "string") : null;
    const display = isObj(e.display) && Number.isInteger(e.display.color) ? { color: e.display.color } : null;
    const clearance = typeof e.clearance === "number" && Number.isFinite(e.clearance) && e.clearance >= 0 ? e.clearance : 0;
    const allow = Array.isArray(e.allow) ? e.allow.filter((v) => typeof v === "string") : [];
    out.push({ name, on: e.on, line, views, display, clearance, allow, hidden: e.hidden === true });
  }
  return out;
}

/** The declared lines that show in `view`; a `hidden` one is among them (read and checked, never drawn). */
export function linesInView(part, view) {
  return normalizeLines(part).filter((e) => e.views == null || e.views.includes(view));
}

/** A reading's error without readLine's own `line "<name>": ` prefix, for text that names the line already. */
export function lineErrorWhy(reading) {
  const err = String(reading.error);
  const prefix = `line "${reading.name}": `;
  return err.startsWith(prefix) ? err.slice(prefix.length) : err;
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

const LIMIT_KINDS = new Set(["bend", "twist", "kink", "flip"]);

// A line's own limits, `[{ what, value, limit, unit, ok }]`, copied field by field. An entry
// without all five is left out: a gate cannot judge half a limit, and one bad entry must not
// take the line's other readings with it.
function readLimits(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((l) => isObj(l) && LIMIT_KINDS.has(l.what) && num(l.value) != null && num(l.limit) != null && typeof l.unit === "string" && typeof l.ok === "boolean")
    .map(({ what, value, limit, unit, ok }) => ({ what, value, limit, unit, ok }));
}

// How far a reading is past its limit (negative while inside it). A bend radius is worse
// when smaller; a twist, a kink and a flip are worse when larger.
const pastLimit = (l) => (l.what === "bend" ? l.limit - l.value : l.value - l.limit);

/** Whether `a` is a worse reading of one limit than `b`: failing beats passing, then the one further past its limit. */
export function worseLimit(a, b) {
  if (a.ok !== b.ok) return !a.ok;
  return pastLimit(a) > pastLimit(b);
}

/** Read one declared line out of derive's output; throws a SpecError naming the line. */
export function readLine(d, decl) {
  const fail = (msg) => { throw new SpecError(`line "${decl.name}": ${msg}`, { field: `lines.${decl.name}` }); };
  const src = d?.[decl.on];
  if (typeof src?.lineInfo !== "function") fail(`derive().${decl.on} is not a line source (no lineInfo())`);
  let info;
  // the source's own throw keeps its message, prefixed with the line it was read for
  try { info = src.lineInfo(); } catch (e) { fail(String(e?.message || e)); }
  if (info?.kind !== "partforge.lines") fail(`derive().${decl.on}.lineInfo() is not a partforge.lines description`);
  const lines = info.lines;
  const l = isObj(lines) && Object.hasOwn(lines, decl.line) ? lines[decl.line] : null;
  if (!isObj(l)) {
    // name what the source does hold: line() defaults its name to "line", an entry its `line` to the entry's name
    const names = isObj(lines) ? Object.keys(lines) : [];
    fail(`derive().${decl.on} has no line "${decl.line}" (${names.length ? `it has: ${names.map((n) => JSON.stringify(n)).join(", ")}` : "it has none"})`);
  }
  const length = num(l.length);
  if (length == null) fail(`derive().${decl.on} line "${decl.line}" has no length`);
  return {
    name: decl.name, on: decl.on, mode: l.mode, d: l.d, closed: !!l.closed, length,
    bendRatio: num(l.bendRatio), minBendRatio: num(l.minBendRatio),
    // a slack line's own: the smallest bend radius along it (null when it is straight), and
    // the smallest its cable allows, mm
    limits: readLimits(l.limits), minBend: num(l.minBend), minBendLimit: num(l.minBendLimit), points: l.points ?? [],
  };
}
