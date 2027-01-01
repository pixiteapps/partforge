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

const LIMIT_KINDS = ["bend", "twist", "kink", "flip", "range"];
const REL_TOL = 1e-9; // a bend made at exactly its limit meets it
const show = (v) => (typeof v === "string" ? JSON.stringify(v) : String(v));

// A line's own limits, `[{ what, value, limit, unit, ok }]`, copied field by field (none
// declared is `[]`). A malformed one makes the whole line unreadable, as a missing length
// does: left out, a twist of Infinity would count as no limit passed and the gate would read
// 0. `bad(why)` throws.
function readLimits(list, bad) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) bad(`limits is ${show(list)}, not an array`);
  return Array.from(list, (l, i) => {
    const at = `limits[${i}]`;
    if (!isObj(l)) bad(`${at} is ${show(l)}, not an object`);
    const { what, value, limit, unit, ok } = l;
    if (!LIMIT_KINDS.includes(what)) bad(`${at}.what is ${show(what)}, not one of ${LIMIT_KINDS.map(show).join(", ")}`);
    if (num(value) == null) bad(`${at}.value is ${show(value)}, not a finite number`);
    if (num(limit) == null) bad(`${at}.limit is ${show(limit)}, not a finite number`);
    if (typeof unit !== "string") bad(`${at}.unit is ${show(unit)}, not a unit's name`);
    if (typeof ok !== "boolean") bad(`${at}.ok is ${show(ok)}, not true or false`);
    return { what, value, limit, unit, ok };
  });
}

// A slack line's limits, with its bend's worked out when the source gives the bend and the
// least its cable allows but does not judge the one against the other.
function withBend(limits, { mode, minBend, minBendLimit }) {
  const value = num(minBend), limit = num(minBendLimit);
  if (mode !== "slack" || value == null || limit == null || limits.some((l) => l.what === "bend")) return limits;
  return [...limits, { what: "bend", value, limit, unit: "mm", ok: value >= limit * (1 - REL_TOL) }];
}

/**
 * Whether a line's reading (readLine's, measure's or a sweep's) has anything to be judged on:
 * limits of its own, the least bend its cable allows though it may run straight just now, or
 * a rope's least bend ratio. The line in front of a connector (`access:<port>`) has none.
 */
export const hasLimit = (r) => !!r.limits?.length || r.minBendLimit != null || r.minBendRatio != null;

/** How a `range` limit past its end reads: "12.5° outside a joint's range". Its limit of 0° says nothing. */
export const rangeText = (l) => `${limitNumbers(l)[0]} outside a joint's range`;

/**
 * A limit's `value` and `limit` as text with their unit, `["9.8 mm", "12 mm"]`: 2 decimals at
 * most, or as many as it takes for two different numbers to print differently, so a near miss
 * never reads "12 mm, limit 12 mm".
 */
export function limitNumbers({ value, limit, unit }) {
  const u = !unit || unit.startsWith("°") ? unit : ` ${unit}`;
  const at = (dp) => [value, limit].map((v) => String(+v.toFixed(dp)));
  let dp = 2, words = at(dp);
  while (words[0] === words[1] && value !== limit && dp < 20) words = at(++dp);
  return words.map((w) => w + u);
}

// How far a reading is past its limit (negative while inside it). A bend radius is worse
// when smaller; the others are worse when larger.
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
    limits: withBend(readLimits(l.limits, (why) => fail(`derive().${decl.on} line "${decl.line}": ${why}`)), l), minBend: num(l.minBend), minBendLimit: num(l.minBendLimit), points: l.points ?? [],
  };
}
