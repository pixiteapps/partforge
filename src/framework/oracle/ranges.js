// sweepRanges: which poses of a part do not build (spec 2026-11-24 cage authoring tools,
// section 4). `partforge measure <part> [view] --ranges` prints it.
//
// The poses, in order: the defaults; every ranged control at its min and at its max with
// the others at their defaults; then up to `ends` poses each with two, three and four
// controls at an end at once; every ranged control at min at once, and at max at once;
// then `random` poses. Both the `ends` and the `random` poses come from seeded generators,
// so the same seed gives the same poses, and `ends` does not change the random ones. A
// ranged control is one with a finite min and max. Every other control keeps its default.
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
// The backends also print each warning (`partforge: <message>`, console.warn). A warning
// the sweep reports is in its result, so the sweep holds back its printed copy. Every other
// printed line goes through unchanged.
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

/** The part's ranged controls, in panel order, one per key: `{ key, min, max, step }`. Hidden controls are left out. */
function rangedControls(part) {
  const out = [];
  const seen = new Set();
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      if (!n || n.hidden) continue;
      if (Array.isArray(n.children)) walk(n.children);
      if (n.kind !== "control" || typeof n.key !== "string" || seen.has(n.key)) continue;
      if (!isNum(n.min) || !isNum(n.max) || n.max < n.min) continue;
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
// usable ends, as `{ key: value }` with the keys in panel order. It gives up after
// `count * 20` draws, so fewer come back when there are fewer distinct choices.
function endChoices(eligible, k, count, next) {
  const out = new Map();
  for (let draw = 0; draw < count * 20 && out.size < count; draw++) {
    const left = eligible.map((_, i) => i);
    const picked = [];
    for (let i = 0; i < k; i++) picked.push(left.splice(Math.floor(next() * left.length), 1)[0]);
    const values = Object.fromEntries(picked.sort((a, b) => a - b).map((i) => {
      const { key, ends } = eligible[i];
      return [key, ends[Math.floor(next() * ends.length)]];
    }));
    out.set(JSON.stringify(values), values);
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
    .map((c) => ({ key: c.key, ends: [c.min, c.max].filter((v) => v !== defaults[c.key]) }))
    .filter((c) => c.ends.length);
  for (const [k, stratum] of [[2, "two"], [3, "three"], [4, "four"]]) {
    if (eligible.length < k) break;
    endChoices(eligible, k, ends, nextEnd).forEach((values, i) => {
      poses.push(pose(stratum, `ends ${k} #${i + 1}`, values));
    });
  }
  poses.push(pose("all", "all min", Object.fromEntries(controls.map((c) => [c.key, c.min]))));
  poses.push(pose("all", "all max", Object.fromEntries(controls.map((c) => [c.key, c.max]))));
  const next = mulberry32(seed);
  for (let i = 1; i <= random; i++) {
    poses.push(pose("random", `random ${i}`, Object.fromEntries(controls.map((c) => [c.key, randomValue(c, next())]))));
  }
  return poses;
}

// The cage faces a subdiv self-intersection message names (subdiv/index.js's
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

/**
 * Build `view` at every pose of rangePoses and report the ones that throw, or that warn
 * that a body passes through itself.
 * @returns {{ view: string, poses: number, failed: Array<{ name, params, kind: "error" | "warning", error }>, faces: Array<{ id, count }> }}
 *   `error`: the thrown error's first line, or the first such warning
 *   `faces`: the cage faces either kind names, most often first (each counted once per pose)
 */
export function sweepRanges(kernel, part, view = Object.keys(part.views)[0], { random, seed } = {}) {
  const poses = rangePoses(part, { random, seed });
  const failed = [];
  const counts = new Map();
  for (const { name, params } of poses) {
    const printed = [];
    const warn = console.warn;
    console.warn = (...args) => { printed.push(args); };
    let entry = null;
    let held = new Set();
    try {
      const built = buildView(kernel, part, view, params);
      const through = built.flatMap((b) => b.warnings ?? []).map(String).filter((w) => THROUGH_RE.test(w));
      if (through.length) {
        entry = { name, params, kind: "warning", error: through[0], faces: [...new Set(through.flatMap(facesNamed))] };
        held = new Set(through.map((w) => `partforge: ${w}`));
      }
    } catch (e) {
      const error = firstLine(e);
      entry = { name, params, kind: "error", error, faces: facesNamed(error) };
    } finally {
      console.warn = warn;
      kernel.cleanup?.();
    }
    for (const args of printed) if (!(args.length === 1 && held.has(String(args[0])))) console.warn(...args);
    if (entry) {
      const { faces: named, ...rest } = entry;
      failed.push(rest);
      for (const id of named) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  // Most often first; ties keep the order the faces were first named in.
  const faces = [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
  return { view, poses: poses.length, failed, faces };
}
