// line(): the taut-rope solver as a line source of its own. A rope (or belt, or cord) laid
// over named anchors and drums, solved by `solveTaut`; the result is the three plain-data
// faces a part's derive hands on: lineInfo() (the path, read by a part's `lines` block),
// report() (what a designer asks of it) and handleInfo() (its elements as handle points).
// No drive and no placement: a `line` does not move anything, it only lies over what does.
// Pure and worker-safe; imports the solver, the rope presets and the error type only.
// Spec 2026-11-20-lines-rope-and-cable-design.md.
import { SpecError } from "../geometry/errors.js";
import { solveTaut } from "./taut.js";
import { resolveRope } from "./materials.js";

const r3 = (v) => { const x = Math.round(v * 1000) / 1000; return x === 0 ? 0 : x; };
const fail = (field, msg) => { throw new SpecError(`line: ${field ? `${field}: ` : ""}${msg}`, { field }); };

/**
 * `rope`: `{ d, material?, mu?, EA?, minBendRatio? }` (mm; EA in N), as `capstan`'s.
 * `through`: the elements in order, as `solveTaut`'s: `{ kind: "anchor", at, name? }` and
 *   `{ kind: "drum", name?, center, axis?, radius, side, ... }`. Radii are groove radii. An
 *   element's `name` holds no "." and is used by one element only (a SpecError otherwise).
 * `closed`: a loop. `name`: the line's key in `lineInfo()` (default "line").
 */
export function line(def) {
  if (!def || typeof def !== "object") fail("", "takes { rope, through }");
  const rope = resolveRope(fail, def.rope);
  const { through, closed = false } = def;
  const name = def.name ?? "line";
  if (typeof name !== "string" || !name) fail("name", `must be a non-empty string, got ${JSON.stringify(def.name)}`);
  if (typeof closed !== "boolean") fail("closed", `must be true or false, got ${JSON.stringify(closed)}`);
  if (!Array.isArray(through)) fail("through", "must be an array of anchors and drums");
  // An element's name keys its handle points (`<drum>.center`, `<anchor>`) and its axis (a
  // handle source reads the prefix before the first dot), so it is a string, holds no dot and
  // is used once. Every entry is an object (a hole in a sparse array is not).
  const seen = new Set();
  for (let i = 0; i < through.length; i++) {
    const e = through[i];
    if (!e || typeof e !== "object" || Array.isArray(e)) {
      fail(`through[${i}]`, `must be an anchor or drum object, got ${i in through ? JSON.stringify(e) ?? String(e) : "nothing (a hole in the array)"}`);
    }
    if (e.name === undefined) continue;
    const n = e.name;
    if (typeof n !== "string") fail(`through[${i}].name`, `must be a string, got ${JSON.stringify(n) ?? String(n)}`);
    if (!n) continue;
    if (n.includes(".")) fail(`through[${i}].name`, `${JSON.stringify(n)} may not contain "."`);
    if (seen.has(n)) fail(`through[${i}].name`, `${JSON.stringify(n)} names two elements; each name is used once`);
    seen.add(n);
  }
  const solved = solveTaut({ d: rope.d, through, closed });

  const bends = solved.wraps.map((w) => w.bendRatio);
  const bendRatio = bends.length ? Math.min(...bends) : null;
  const pts = solved.points.map((q) => q.map(r3));

  const json3 = (v) => [r3(v[0]), r3(v[1]), r3(v[2])];

  // The handle points and axes of the elements as solved, read once here: a caller that edits
  // its `through` afterwards cannot move a handle away from the line it lies on.
  const handlePoints = [], handleAxes = [];
  let k = 0;
  for (const e of through) {
    if (e.kind === "drum") {
      const w = solved.wraps[k++];
      if (typeof e.name === "string" && e.name) {
        handlePoints.push([`${e.name}.center`, json3(e.center)]);
        handleAxes.push([e.name, json3(e.center), json3(w.axis)]);
      }
    } else if (e.kind === "anchor" && typeof e.name === "string" && e.name) {
      handlePoints.push([e.name, json3(e.at)]);
    }
  }

  return {
    /** The line's centreline at its elements, plain JSON, under `name`; fresh arrays each call. */
    lineInfo() {
      return { kind: "partforge.lines", lines: { [name]: { mode: "taut", d: rope.d, closed, length: solved.length, bendRatio, minBendRatio: rope.minBendRatio ?? null, points: pts.map((q) => q.slice()) } } };
    },
    /** What the line is doing, plain JSON (a probe can return it unchanged). */
    report() {
      const bend = { min: bendRatio == null ? null : r3(bendRatio) };
      if (rope.minBendRatio != null) {
        bend.required = rope.minBendRatio;
        bend.ok = bendRatio == null ? true : bendRatio >= rope.minBendRatio;
      }
      return {
        length: r3(solved.length),
        spans: solved.spans.map((s) => ({ from: s.from, to: s.to, length: r3(s.length), fleet: r3(s.fleet), fleetFrom: r3(s.fleetFrom), fleetTo: r3(s.fleetTo) })),
        wraps: solved.wraps.map((w) => ({ on: w.on, angle: r3(w.angle), turns: r3(w.turns), bendRatio: r3(w.bendRatio), runOff: !!w.runOff })),
        bend,
      };
    },
    /**
     * `<drum>.center` and `<anchor>` for the named elements, an axis per named drum: the
     * elements as solved (read at construction), fresh arrays each call.
     */
    handleInfo() {
      const points = {}, axes = {};
      for (const [key, at] of handlePoints) points[key] = at.slice();
      for (const [key, origin, direction] of handleAxes) axes[key] = { origin: origin.slice(), direction: direction.slice() };
      return { kind: "partforge.points", points, axes, lines: [] };
    },
  };
}
