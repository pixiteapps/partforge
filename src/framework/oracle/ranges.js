// sweepRanges: which poses of a part do not build (spec 2026-11-24 cage authoring tools,
// section 4). `partforge measure <part> [view] --ranges` prints it.
//
// The poses, in order: the defaults; every ranged control at its min and at its max with
// the others at their defaults; then up to `ends` poses each with two, three and four
// controls at an end at once; every ranged control at min at once, and at max at once;
// then `random` poses. Both the `ends` and the `random` poses come from seeded generators,
// so the same seed gives the same poses, and `ends` does not change the random ones. A
// ranged control is a slider or number control with a finite min and max. Every other
// control keeps its default. No `ends` pose repeats "all min" or "all max".
// Each pose carries its `stratum`: "defaults", "one", "two", "three", "four", "all" or
// "random".
//
// Each pose builds the view through the same buildView call measure makes, then frees the
// kernel's objects. A pose that throws is listed with its error, `kind: "error"`. A pose
// whose build warns that a body passes through itself (a preview subdiv build only warns
// where a print-quality one throws) is listed too, `kind: "warning"`. The warnings come
// from buildView's per-sub-part `warnings` (the kernel's takeBuildWarnings channel). Any
// other build warning is not a failure. Nothing here runs lint, verify or measure.
//
// The result counts the poses built and the clean ones by stratum. With `reduce`, a few
// failed poses are then built again with one changed control at a time back at its default,
// to name the controls each failure needs. Poses that hold no end that failed alone go
// first, since a single end already explains the others. A `deadline` stops the sweep or
// the reduction between two builds, and the result says so.
//
// The backends also print each warning (`partforge: <message>`, console.warn). A warning
// the sweep reports is in its result, so the sweep holds back its printed copy. Every other
// printed line from a pose in the list goes through unchanged. Every warning from a
// reduction build is dropped.
//
// DOM-free, three-free and node:-free like the rest of the oracle.

import { buildView } from "./build.js";
import { desugar } from "../panel/legacy.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const firstLine = (e) => String(e?.message ?? e).split("\n")[0];

// mulberry32: a small seeded generator in [0, 1).
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// A control a range belongs to. A checkbox or a select can carry stray `min`/`max` fields
// (lint warns of them); they are not its values.
const RANGED_TYPES = new Set(["slider", "number"]);

/** The part's ranged controls, in panel order, one per key: `{ key, min, max, step }`. Hidden controls are left out. */
function rangedControls(part) {
  const out = [];
  const seen = new Set();
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      if (!n || n.hidden) continue;
      if (Array.isArray(n.children)) walk(n.children);
      if (n.kind !== "control" || typeof n.key !== "string" || seen.has(n.key)) continue;
      if (!RANGED_TYPES.has(n.type) || !isNum(n.min) || !isNum(n.max) || n.max < n.min) continue;
      seen.add(n.key);
      out.push({ key: n.key, min: n.min, max: n.max, step: isNum(n.step) && n.step > 0 ? n.step : null });
    }
  };
  walk(desugar(part?.parameters));
  return out;
}

// A random value on the control's step grid (as a slider would give it), inside its range.
function randomValue(c, r) {
  const v = c.min + r * (c.max - c.min);
  if (!c.step) return Math.round(v * 1000) / 1000;
  const snapped = c.min + Math.round((v - c.min) / c.step) * c.step;
  const decimals = Math.max(0, Math.ceil(-Math.log10(c.step)) + 2);
  return Math.min(c.max, Math.max(c.min, Number(snapped.toFixed(decimals))));
}

// Up to `count` distinct choices of k of the `eligible` controls, each at one of its
// `endValues`, as `{ key: value }` with the keys in panel order. It gives up after
// `count * 20` draws, so fewer come back when there are fewer distinct choices. A choice
// whose JSON is in `taken` is left out.
function endChoices(eligible, k, count, next, taken) {
  const out = new Map();
  for (let draw = 0; draw < count * 20 && out.size < count; draw++) {
    const left = eligible.map((_, i) => i);
    const picked = [];
    for (let i = 0; i < k; i++) picked.push(left.splice(Math.floor(next() * left.length), 1)[0]);
    const values = Object.fromEntries(picked.sort((a, b) => a - b).map((i) => {
      const { key, endValues } = eligible[i];
      return [key, endValues[Math.floor(next() * endValues.length)]];
    }));
    const id = JSON.stringify(values);
    if (!taken.has(id)) out.set(id, values);
  }
  return [...out.values()];
}

/**
 * The poses `--ranges` builds.
 * @param {{ random?: number, seed?: number, ends?: number }} [options] `ends` is the most
 *   poses with two controls at an end, and again with three and with four
 * @returns {Array<{ name: string, params: object, stratum: string }>} `params` holds only the
 *   keys that differ from the defaults
 */
export function rangePoses(part, { random = 24, seed = 1, ends = 0 } = {}) {
  const defaults = part?.defaults ?? {};
  const controls = rangedControls(part);
  const pose = (stratum, name, values) => ({
    name,
    params: Object.fromEntries(Object.entries(values).filter(([k, v]) => v !== defaults[k])),
    stratum,
  });
  const poses = [pose("defaults", "defaults", {})];
  if (!controls.length) return poses;
  for (const c of controls) {
    poses.push(pose("one", `${c.key}=min`, { [c.key]: c.min }));
    poses.push(pose("one", `${c.key}=max`, { [c.key]: c.max }));
  }
  // Their own generator, so asking for them leaves the random poses as they were.
  const nextEnd = mulberry32((seed ^ 0x9e3779b9) >>> 0);
  const eligible = controls
    .map((c) => ({ key: c.key, endValues: [c.min, c.max].filter((v) => v !== defaults[c.key]) }))
    .filter((c) => c.endValues.length);
  const all = [
    pose("all", "all min", Object.fromEntries(controls.map((c) => [c.key, c.min]))),
    pose("all", "all max", Object.fromEntries(controls.map((c) => [c.key, c.max]))),
  ];
  // On a part with few controls a choice of ends can be one of the "all" poses.
  const taken = new Set(all.map((a) => JSON.stringify(a.params)));
  for (const [k, stratum] of [[2, "two"], [3, "three"], [4, "four"]]) {
    if (eligible.length < k) break;
    endChoices(eligible, k, ends, nextEnd, taken).forEach((values, i) => {
      poses.push(pose(stratum, `ends ${k} #${i + 1}`, values));
    });
  }
  poses.push(...all);
  const next = mulberry32(seed);
  for (let i = 1; i <= random; i++) {
    poses.push(pose("random", `random ${i}`, Object.fromEntries(controls.map((c) => [c.key, randomValue(c, next())]))));
  }
  return poses;
}

// The cage faces a subdiv self-intersection message names (subdiv/smooth.js's
// throughMessage): "… passes through itself between A and B; C and D; E folds through itself",
// or "…: E folds through itself". Each face once per message.
const THROUGH_RE = /^subdiv: the body passes through itself(?: between |: )(.*)$/;

function facesNamed(message) {
  const m = THROUGH_RE.exec(message);
  if (!m) return [];
  const ids = [];
  for (const piece of m[1].split("; ")) {
    const fold = /^(.+) folds through itself$/.exec(piece);
    if (fold) { ids.push(fold[1]); continue; }
    const pair = piece.split(" and ");
    if (pair.length === 2) ids.push(pair[0], pair[1]);
  }
  return [...new Set(ids)];
}

// Build `view` once at `params`: null when the build is clean, else what went wrong and the
// cage faces the message names. An error `rethrow` claims is thrown on. `quiet` drops
// every warning.
function buildPose(kernel, part, view, params, rethrow, { quiet = false } = {}) {
  const printed = [];
  const warn = console.warn;
  console.warn = (...args) => { printed.push(args); };
  let fault = null;
  let held = new Set();
  try {
    const built = buildView(kernel, part, view, params);
    const through = built.flatMap((b) => b.warnings ?? []).map(String).filter((w) => THROUGH_RE.test(w));
    if (through.length) {
      fault = { kind: "warning", error: through[0], faces: [...new Set(through.flatMap(facesNamed))] };
      held = new Set(through.map((w) => `partforge: ${w}`));
    }
  } catch (e) {
    if (rethrow(e)) throw e;
    const error = firstLine(e);
    fault = { kind: "error", error, faces: facesNamed(error) };
  } finally {
    console.warn = warn;
    kernel.cleanup?.();
  }
  if (!quiet) for (const args of printed) if (!(args.length === 1 && held.has(String(args[0])))) console.warn(...args);
  return fault;
}

// A failed pose is reduced only when it changes this many controls: with one there is
// nothing to narrow, and past eight it costs too many builds.
const REDUCE_MIN_KEYS = 2;
const REDUCE_MAX_KEYS = 8;

/**
 * Build `view` at every pose of rangePoses and report the ones that throw, or that warn
 * that a body passes through itself.
 * @param {object} [options] `random`, `seed` and `ends` are rangePoses's
 * @param {number} [options.reduce] how many failed poses to reduce, of those that change 2 to
 *   8 controls: first the ones with no end that failed alone, then the rest. Each is built
 *   once per changed control with that control at its default
 * @param {number} [options.deadline] a time on `now`'s clock; no build starts at or past it
 * @param {() => number} [options.now] the clock, in ms
 * @param {(error: unknown) => boolean} [options.rethrow] true for a build error that
 *   sweepRanges must throw instead of listing the pose
 * @returns {{ view: string, poses: number, built: number, failed: Array<{ name: string, params: object, kind: "error" | "warning", error: string, stratum: string, needs?: string[] }>, faces: Array<{ id: string, count: number }>, strata: Array<{ stratum: string, poses: number, clean: number }>, stopped?: "timeout" }}
 *   `poses`: the poses in the list; `built`: how many of them were built
 *   `error`: the thrown error's first line, or the first such warning
 *   `needs`: only on a pose that was reduced, the changed controls whose return to the
 *   default, alone, makes it build cleanly (empty when none does)
 *   `faces`: the cage faces either kind names, most often first (each counted once per pose;
 *   reduction builds are not counted)
 *   `strata`: built and clean poses per stratum, in pose order; one with no built pose is left out
 *   `stopped`: only when the deadline cut the sweep or the reduction short
 */
export function sweepRanges(kernel, part, view = Object.keys(part.views)[0], {
  random, seed, ends, reduce = 0, deadline = Infinity, now = Date.now, rethrow = () => false,
} = {}) {
  const poses = rangePoses(part, { random, seed, ends });
  const failed = [];
  const counts = new Map();
  const tally = new Map();
  let built = 0;
  let timedOut = false;
  const outOfTime = () => (timedOut ||= now() >= deadline);

  for (const { name, params, stratum } of poses) {
    if (outOfTime()) break;
    const fault = buildPose(kernel, part, view, params, rethrow);
    built++;
    if (!tally.has(stratum)) tally.set(stratum, { stratum, poses: 0, clean: 0 });
    const row = tally.get(stratum);
    row.poses++;
    if (!fault) { row.clean++; continue; }
    failed.push({ name, params, kind: fault.kind, error: fault.error, stratum });
    for (const id of fault.faces) counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  // The changed controls that each make the pose clean when put back alone, or null when
  // the deadline came first.
  const neededKeys = (params) => {
    const needs = [];
    for (const key of Object.keys(params)) {
      if (outOfTime()) return null;
      const { [key]: _, ...rest } = params;
      // A reduction build is not a pose in the list, so what it prints is dropped.
      if (!buildPose(kernel, part, view, rest, rethrow, { quiet: true })) needs.push(key);
    }
    return needs;
  };
  const reducible = failed.filter(({ params }) => {
    const changed = Object.keys(params).length;
    return changed >= REDUCE_MIN_KEYS && changed <= REDUCE_MAX_KEYS;
  });
  // A pose holding an end that fails alone has its explanation, so the others go first.
  // (flatMap drops a "one" pose whose end is the default: it changes nothing.)
  const failsAlone = failed.filter((f) => f.stratum === "one").flatMap((f) => Object.entries(f.params));
  const explained = ({ params }) => failsAlone.some(([key, value]) => params[key] === value);
  const order = [...reducible.filter((f) => !explained(f)), ...reducible.filter(explained)];
  for (const entry of order.slice(0, reduce)) {
    const needs = neededKeys(entry.params);
    if (!needs) break;
    entry.needs = needs;
  }

  // Most often first; ties keep the order the faces were first named in.
  const faces = [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
  return {
    view, poses: poses.length, built, failed, faces, strata: [...tally.values()],
    ...(timedOut ? { stopped: "timeout" } : {}),
  };
}
