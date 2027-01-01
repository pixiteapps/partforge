// k.subdiv's options, read: `{ detail, on }` checked, defaults filled in, and turned into
// the plain data every later step uses (docs/superpowers/specs/2026-12-30-surface-strokes-design.md,
// "What the author writes"). The kernel, the geometry-free probe and lint all read them
// here. Pure: no kernel, no DOM. Nothing in the result is shared with the author's objects.
//
// Lowered: { on, strokes }. `on` is the snapshot of the cage the strokes are placed on, or
// null for the cage being built. A stroke is
//   { kind, name, path, from, width, amount, rim, edge, fade, wobble }
// with `from` a unit vector or null (the nearest surface point), and `amount` a fold's depth
// or the signed height of the other two. What a kind does not take is null for a size
// (`width`, `edge`) and 0 for a share (`rim`, `fade`, `wobble`).
import { hypot3 } from "../js-math.js";
import { h } from "../solid-hash.js";
import { isCage } from "./cage.js";
import { sameTopology, topologyKey } from "./surface.js";

const MAX_STROKES = 500;
// Path points closer than this (mm) are one point: a ring worked out with sin and cos ends
// a rounding error away from its start.
const SAME_POINT = 1e-6;
const SHOWN_CHARS = 60;

const KINDS = {
  fold: { label: "a fold", needs: ["path", "width", "depth"], takes: ["rim", "from", "fade", "wobble", "name"], amount: "depth", minPoints: 2 },
  soft: { label: "a soft stroke", needs: ["path", "width", "height"], takes: ["from", "fade", "wobble", "name"], amount: "height", minPoints: 2 },
  panel: { label: "a panel", needs: ["path", "height"], takes: ["edge", "from", "name"], amount: "height", minPoints: 3, closed: true },
};
const KIND_NAMES = '"fold", "soft" or "panel"';
const SIDES = { "+x": [1, 0, 0], "-x": [-1, 0, 0], "+y": [0, 1, 0], "-y": [0, -1, 0], "+z": [0, 0, 1], "-z": [0, 0, -1] };
const SIDE_NAMES = Object.keys(SIDES).map((side) => `"${side}"`).join(", ");

const SIZE = { ok: (v) => v > 0, rule: "a number of mm above 0" };
const SHARE = { ok: (v) => v >= 0 && v <= 1, rule: "a number from 0 to 1" };
const NUMBERS = {
  width: SIZE,
  edge: { ...SIZE, fallback: 0.35 },
  depth: { ok: (v) => v >= 0, rule: "a number of mm, 0 or more" },
  height: { ok: () => true, rule: "a number of mm (negative goes into the body)" },
  rim: { ...SHARE, fallback: 0.35 },
  fade: { ok: (v) => v >= 0 && v <= 0.5, rule: "a number from 0 to 0.5", fallback: 0.4 },
  wobble: { ...SHARE, fallback: 0 },
};

const fail = (msg) => { throw new Error(`subdiv: ${msg}`); };
const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const isVec3 = (v) => Array.isArray(v) && v.length === 3 && isNum(v[0]) && isNum(v[1]) && isNum(v[2]);
const listed = (words) => `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;

// A value as the author wrote it, for a message. JSON alone would show NaN as null.
function shown(value) {
  if (typeof value === "number") return String(value);
  if (Array.isArray(value) && value.length <= 3) return `[${Array.from(value, shown).join(",")}]`;
  let text;
  try { text = JSON.stringify(value); } catch { /* a cycle or a BigInt */ }
  text ??= String(value);
  return text.length > SHOWN_CHARS ? `${text.slice(0, SHOWN_CHARS)}…` : text;
}

/**
 * Check k.subdiv's options and return them lowered (see the top of this file).
 * @param {object} [options]  `{ detail, on }` as the author wrote them; not changed
 * @param {object} snapshot  the snapshot of the cage being built
 * @returns {null | { on: object | null, strokes: object[] }} null when there are no strokes
 */
export function readStrokes(options, snapshot) {
  if (options == null) return null;
  if (Array.isArray(options)) fail("options must be { detail, on }, not a list — write { detail: […] }");
  if (!isObj(options)) fail(`options must be { detail, on }, not ${shown(options)}`);
  for (const key of Object.keys(options))
    if (key !== "detail" && key !== "on") fail(`unknown option "${key}" — subdiv takes detail and on`);
  const { detail, on } = options;
  if (detail != null && !Array.isArray(detail)) fail(`detail must be a list of strokes, not ${shown(detail)}`);
  if (detail == null && on != null) fail("`on` is given with no detail — `on` is the cage the strokes in detail are placed on");
  const placedOn = on == null ? null : readOn(on, snapshot);
  if (detail == null || detail.length === 0) return null;
  if (detail.length > MAX_STROKES) fail(`detail has ${detail.length} strokes, and a body takes at most ${MAX_STROKES}`);
  return { on: placedOn, strokes: Array.from(detail, readStroke) };   // Array.from: map would skip a hole in the list
}

function readOn(on, built) {
  if (!isCage(on)) fail(`\`on\` must be a cage from k.cage(...), not ${shown(on)}`);
  const snapshot = on.snapshot();
  if (sameTopology(snapshot, built)) return snapshot;
  if (sameTopology({ ...snapshot, creases: [] }, { ...built, creases: [] }))
    fail("the cage in `on` must have the same creases as the cage being built");
  const [has, needs] = [snapshot.faces.length, built.faces.length];
  fail(`the cage in \`on\` must have the same faces as the cage being built${has === needs ? "" : ` (it has ${has}, the cage being built has ${needs})`}`);
}

function readStroke(stroke, i) {
  const index = `detail[${i}]`;
  const named = typeof stroke?.name === "string" && stroke.name !== "";
  const bad = (msg) => fail(`${index} ${named ? `("${stroke.name}") ` : ""}${msg}`);
  if (!isObj(stroke)) bad(`must be a stroke, { kind, path, … }, not ${shown(stroke)}`);
  if (stroke.kind === undefined) bad(`kind is missing: give ${KIND_NAMES}`);
  if (typeof stroke.kind !== "string" || !Object.hasOwn(KINDS, stroke.kind)) bad(`kind must be ${KIND_NAMES}, not ${shown(stroke.kind)}`);
  const kind = KINDS[stroke.kind], fields = [...kind.needs, ...kind.takes];
  for (const key of Object.keys(stroke))
    if (key !== "kind" && !fields.includes(key)) bad(`has unknown key "${key}" — ${kind.label} takes ${listed(fields)}`);
  for (const key of kind.needs)
    if (stroke[key] === undefined) bad(`${key} is missing: ${kind.label} needs ${listed(kind.needs)}`);
  if (stroke.name !== undefined && !named) bad(`name must be a non-empty string, not ${shown(stroke.name)}`);

  const number = (key, absent) => {
    if (!fields.includes(key)) return absent;
    const { ok, rule, fallback } = NUMBERS[key], value = stroke[key] === undefined ? fallback : stroke[key];
    if (isNum(value) && ok(value)) return value;
    const hint = key === "depth" && value < 0 ? " — a fold only cuts in: use a soft stroke or a negative height" : "";
    return bad(`${key} must be ${rule}, not ${shown(value)}${hint}`);
  };
  return {
    kind: stroke.kind,
    name: named ? stroke.name : index,
    path: readPath(stroke.path, kind, bad),
    from: stroke.from === undefined ? null : readFrom(stroke.from, bad),
    width: number("width", null),
    amount: number(kind.amount),
    rim: number("rim", 0),
    edge: number("edge", null),
    fade: number("fade", 0),
    wobble: number("wobble", 0),
  };
}

function readPath(path, { minPoints, closed }, bad) {
  if (!Array.isArray(path)) bad(`path must be a list of [x, y, z] points, not ${shown(path)}`);
  if (path.length < minPoints) bad(`path needs ${minPoints} or more points, not ${path.length}`);
  const points = Array.from(path, (p, i) => {
    if (!isVec3(p)) bad(`path[${i}] must be [x, y, z] in finite numbers, not ${shown(p)}`);
    return p.map((c) => c + 0);   // + 0 turns -0 into 0: equal paths are equal bit for bit
  });
  const same = (a, b) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < SAME_POINT;
  for (let i = 1; i < points.length; i++)
    if (same(points[i - 1], points[i])) bad(`path[${i - 1}] and path[${i}] are the same point, ${shown(points[i])}: leave one out`);
  const last = points.length - 1;
  if (closed && same(points[0], points[last])) bad(`path[${last}] is the same point as path[0]: leave it out, a panel's path closes itself`);
  return points;
}

function readFrom(from, bad) {
  if (typeof from === "string" && Object.hasOwn(SIDES, from)) return [...SIDES[from]];
  const largest = isVec3(from) ? Math.max(...from.map(Math.abs)) : 0;
  if (!(largest > 0)) bad(`from must be ${SIDE_NAMES} or a non-zero [x, y, z], not ${shown(from)}`);
  // Scaled by its largest part first, so no length over- or underflows.
  const scaled = from.map((c) => c / largest), length = hypot3(...scaled);
  return scaled.map((c) => c / length + 0);
}

// h writes strings unquoted, so an author's name goes into a key quoted: bare, one that spells
// out the text between two strokes would make one stroke hash like the two.
const quoted = (stroke) => ({ ...stroke, name: JSON.stringify(stroke.name) });

/** The kernel's cache key for a stroked body: the cage, the tier and all of its strokes. */
export function strokedSolidKey(snapshot, tier, { on, strokes }) {
  return h("subdiv-stroked", snapshot, tier, on, strokes.map(quoted));
}

/**
 * A key for where the strokes lie and what they look like: everything but their amounts,
 * the `on` cage included. Strokes with one key are placed once and only moved again. When
 * `on` is null they lie on the cage being built, which is not in this key: a caller that
 * keeps placements must add that cage to it.
 */
export function strokeShapeKey({ on, strokes }) {
  return h("subdiv-strokes", on, strokes.map((stroke) => ({ ...quoted(stroke), amount: null })));
}

/**
 * A key for a stroked body's mesh, less where its points are: the built cage's topologyKey and
 * strokeShapeKey. Bodies with one key differ only in their cage's points and their strokes'
 * amounts, which a drag can follow. With `on` null that holds too, though the strokes are
 * placed on the built cage: a drag carries them with the skin, and the next build places them.
 */
export function strokedKey(topologyKey, lowered) {
  return h("subdiv-stroked-shape", topologyKey, strokeShapeKey(lowered));
}

/**
 * The key a body's ties carry, from a build probe's cage snapshot (pose-probe-core.js), whose
 * `strokes` are the lowered strokes of a stroked cage: strokedKey, or topologyKey with none.
 */
export function cageKey(snapshot) {
  const key = topologyKey(snapshot);
  return snapshot.strokes ? strokedKey(key, snapshot.strokes) : key;
}

const same = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i])));
const SHAPE_FIELDS = ["kind", "name", "path", "from", "width", "rim", "edge", "fade", "wobble"];

/**
 * Whether two cages' lowered strokes (undefined for none) are one shape: what strokeShapeKey
 * says by hash, compared exactly.
 */
export function sameStrokeShape(a, b) {
  if (!a || !b) return !a && !b;
  if (!a.on !== !b.on || (a.on && !["points", "faces", "creases"].every((key) => same(a.on[key], b.on[key])))) return false;
  return a.strokes.length === b.strokes.length
    && a.strokes.every((stroke, i) => SHAPE_FIELDS.every((key) => same(stroke[key], b.strokes[i][key])));
}

/** Each stroke's amount (mm), in order: what a depth or height slider changes. */
export function strokeAmounts({ strokes }) {
  return Float64Array.from(strokes, (stroke) => stroke.amount);
}
