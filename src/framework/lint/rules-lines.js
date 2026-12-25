// Group — `lines`: the ropes and cables a part declares in its top-level `lines` block
// (lines/read.js). Derive only: a line is read out of `derive`'s output, never built, so
// nothing here reaches the kernel, the BVH or an oracle module. Never throws on a malformed
// block: what cannot be read is reported, or skipped.
import { err, warn } from "./finding.js";
import { normalizeLines, readLine, hasLimit } from "../lines/read.js";
import { viewSubParts, resolveParams } from "../part-model.js";
import { rangesOf } from "../pose/param-solve.js";
import { continuousKeys, coveredParams, readSweeps } from "../collide/motion-coverage.js";

const isPlainObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);
const isNum = (v) => typeof v === "number" && Number.isFinite(v);

// How far a line's points must move for the line to count as moving with a param (mm).
const POINT_EPS = 1e-6;
// How far one of its limits must change, in the limit's own unit: a kink is given to 0.001°.
const LIMIT_EPS = 2e-3;
// Where along each continuous control's range a param is sampled (fractions of the range).
const SAMPLES = [0, 0.5, 1];

const BLOCK_SHAPE = "Declare each line as `lines: { rope: { on: \"drive\" } }`: `on` names a key of `derive`'s output whose value has `lineInfo()` (a `capstan` from `partforge/mechanisms`, a `line()` from `partforge/lines`, or a `harness()` from `partforge/wiring`), `line` picks one of its lines (default: the entry's own name), `views` (optional) lists the views it shows in, `display: { color: 0xRRGGBB }` (optional) sets its colour, `clearance` (optional, mm, default 0) is how close it may come to a piece, `allow` (optional) lists the sub-parts it runs on (a drum, a pulley), which its clearance ignores, and `hidden: true` (optional) checks the line without drawing it.";

const show = (v) => (typeof v === "string" ? JSON.stringify(v) : JSON.stringify(v) ?? String(v));

/** Whether two point lists differ by more than POINT_EPS in any coordinate (or in count). */
function pointsDiffer(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return true;
  for (let i = 0; i < a.length; i++) {
    const p = a[i], q = b[i];
    if (!Array.isArray(p) || !Array.isArray(q) || p.length !== q.length) return true;
    for (let j = 0; j < p.length; j++) if (!(Math.abs(p[j] - q[j]) <= POINT_EPS)) return true;
  }
  return false;
}

/** Whether two readings of one line are held to limits that differ: another set of them, or another value. */
function limitsDiffer(a, b) {
  return a.length !== b.length || a.some((l) => { const m = b.find((x) => x.what === l.what); return !m || Math.abs(l.value - m.value) > LIMIT_EPS; });
}

function badSource({ part, d, deriveError }) {
  const block = part?.lines;
  if (block === undefined) return [];
  if (!isPlainObject(block)) {
    return [err("line-bad-source", "`lines` is not an object of named line declarations", BLOCK_SHAPE, "lines")];
  }
  const views = isPlainObject(part?.views) ? part.views : {};
  const out = [];
  const read = new Map(normalizeLines(part).map((e) => [e.name, e]));
  for (const [name, e] of Object.entries(block)) {
    const path = `lines.${name}`;
    if (!isPlainObject(e) || typeof e.on !== "string" || !e.on) {
      const on = isPlainObject(e) ? e.on : undefined;
      out.push(err("line-bad-source", `lines.${name} ${on === undefined ? "names no source (`on`)" : `has \`on: ${show(on)}\`, not the name of a key of derive's output`}`,
        BLOCK_SHAPE, path));
      continue;
    }
    if (e.views !== undefined) {
      if (!Array.isArray(e.views)) {
        out.push(err("line-bad-source", `lines.${name}.views is not an array of view names`,
          `List the views the line shows in by their keys of \`views\`: \`views: [${Object.keys(views).map((v) => JSON.stringify(v)).join(", ")}]\`, or leave \`views\` out to show it in every view.`, path));
      } else if (!e.views.length) {
        out.push(err("line-bad-source", `lines.${name}.views is empty, so the line is shown in no view`,
          `List the views the line shows in (${Object.keys(views).map((x) => JSON.stringify(x)).join(", ") || "none declared"}), or leave \`views\` out to show it in every view; remove the entry if the line is not needed.`, path));
      } else {
        for (const v of e.views) {
          if (typeof v === "string" && Object.hasOwn(views, v)) continue;
          out.push(err("line-bad-source", `lines.${name}.views names ${show(v)}, which is not a key of \`views\``,
            `Every name in a line's \`views\` must be a key of \`views\` (${Object.keys(views).map((x) => JSON.stringify(x)).join(", ") || "none declared"}); fix the spelling or remove it.`, path));
        }
      }
    }
    if (e.display !== undefined && (!isPlainObject(e.display) || (e.display.color !== undefined && !(Number.isInteger(e.display.color) && e.display.color >= 0 && e.display.color <= 0xffffff)))) {
      out.push(err("line-bad-source", `lines.${name}.display is not \`{ color: 0xRRGGBB }\``,
        "`display` (optional) is an object whose `color` is an integer from 0 to 0xffffff, e.g. `display: { color: 0xff0000 }`; leave it out for the default rope colour.", path));
    }
    // a line's mesh is named `line:<name>` beside the sub-parts': a sub-part of that name
    // gives a preview file two meshes of one name, which the encoder refuses
    if (isPlainObject(part?.parts) && Object.hasOwn(part.parts, `line:${name}`)) {
      out.push(err("line-bad-source", `lines.${name} is drawn as a mesh named "line:${name}", the name of a sub-part`,
        `Rename the line or the sub-part "line:${name}": a line's tube takes the name \`line:<its name>\` in the viewer and in a preview file, where a second mesh of that name makes \`exportPreview()\` throw.`, path));
    }
    if (e.clearance !== undefined && !(isNum(e.clearance) && e.clearance >= 0)) {
      out.push(err("line-bad-source", `lines.${name}.clearance is ${show(e.clearance)}, not a number of at least 0`,
        "`clearance` (optional, mm) is how close the rope may come to a piece before it counts as touching: a finite number from 0 up, e.g. `clearance: 0.5`; leave it out for 0.", path));
    }
    if (e.hidden !== undefined && typeof e.hidden !== "boolean") {
      out.push(err("line-bad-source", `lines.${name}.hidden is ${show(e.hidden)}, not true or false`,
        "`hidden: true` (optional) reads and checks the line without drawing it; anything but `true` draws it. Leave it out to draw the line.", path));
    }
    if (e.allow !== undefined) {
      if (!Array.isArray(e.allow) || e.allow.some((a) => typeof a !== "string")) {
        out.push(err("line-bad-source", `lines.${name}.allow is not an array of sub-part names`,
          "`allow` (optional) lists the sub-parts the line may touch, by their keys of `parts`: `allow: [\"drum\", \"pulley\"]`.", path));
      } else if (isPlainObject(part?.parts)) {
        for (const a of e.allow) {
          if (Object.hasOwn(part.parts, a)) continue;
          out.push(err("line-bad-source", `lines.${name}.allow names ${show(a)}, which is not a sub-part of the part`,
            `Every name in a line's \`allow\` must be a key of \`parts\` (${Object.keys(part.parts).map((x) => JSON.stringify(x)).join(", ") || "none declared"}); fix the spelling or remove it.`, path));
        }
      }
    }
    // a derive that throws is derive-throws' to report: d is then {} and every source reads as missing
    if (deriveError) continue;
    const decl = read.get(name);
    if (!decl) continue;
    try {
      readLine(d, decl);
    } catch (ex) {
      out.push(err("line-bad-source", `${ex?.message || String(ex)} at the defaults`,
        `\`on\` must name a key of \`derive\`'s output whose value has \`lineInfo()\` returning \`{ kind: "partforge.lines", lines: { <name>: { length, points, … } } }\`, and \`line\` (default: the entry's name, "${name}") one of those lines. Fix the name, or the source so it reads at the defaults.`, path));
    }
  }
  return out;
}

/**
 * The continuous params each readable line changes with: name → [{ param, moves }], each param's
 * line sampled at SAMPLES of its range with the others at `p`, against its reading at `p`. It
 * `moves` when its points do; else only a limit's value changes, as the twist of a cable does
 * that lies on its joint's axis.
 * A sample whose derive or line read throws is skipped (verify reports it along a sweep).
 */
function movingParams(part, p, d, lines) {
  const base = new Map();
  for (const decl of lines) {
    try { base.set(decl.name, readLine(d, decl)); } catch { /* line-bad-source */ }
  }
  const out = new Map([...base.keys()].map((n) => [n, []]));
  if (!base.size) return out;
  const continuous = continuousKeys(part);
  if (!continuous) return out;
  for (const [param, r] of rangesOf(part)) {
    if (!continuous.has(param) || !isNum(r.min) || !isNum(r.max) || !(r.max > r.min)) continue;
    const ds = [];
    for (const f of SAMPLES) {
      try { ds.push(resolveParams(part, { ...p, [param]: r.min + (r.max - r.min) * f }).d); } catch { /* skipped */ }
    }
    for (const decl of lines) {
      if (!base.has(decl.name)) continue;
      const at = base.get(decl.name), reads = ds.flatMap((d1) => { try { return [readLine(d1, decl)]; } catch { return []; } });
      const moves = reads.some((r) => pointsDiffer(r.points, at.points));
      if (moves || reads.some((r) => limitsDiffer(r.limits, at.limits))) out.get(decl.name).push({ param, moves });
    }
  }
  return out;
}

function unswept({ part, p, d, deriveError }) {
  if (deriveError || !isPlainObject(part?.views)) return [];
  const lines = normalizeLines(part);
  if (!lines.length) return [];
  const moving = movingParams(part, p, d, lines);
  const viewNames = Object.keys(part.views);
  const reads = readSweeps(part, p);
  const covered = new Map();
  const coveredIn = (view) => {
    if (!covered.has(view)) covered.set(view, coveredParams(part, view, p, reads));
    return covered.get(view);
  };
  const out = [];
  for (const decl of lines) {
    const shown = viewNames.filter((v) => decl.views == null || decl.views.includes(v));
    const params = moving.get(decl.name) ?? [];
    // a cable (a slack line) carries limits of its own, bend, twist, kink and flip; a param is
    // only listed for a line that reads at the defaults, so this read does not throw. The slack
    // line `access:<port>` is no cable but the room a plug needs (a harness gives no run a name
    // with a ":"): its length and limits say nothing, only what stands in it
    const slack = params.length > 0 && readLine(d, decl).mode === "slack";
    const gate = slack && decl.line.startsWith("access:")
      ? "verify.expect._view: { lineContacts: 0 }, so a piece that moves into the plug's way fails."
      : slack
      ? "verify.expect._view: { lineDrift: \"<=0.2\", lineLimits: 0 }, so the cable is read along the motion and one that bends or twists past its limits fails."
      : "verify.expect._view: { lineDrift: \"<=0.2\" }, so the line's length is read along the motion and a rope that goes slack fails.";
    for (const { param, moves } of params) {
      const view = shown.find((v) => !coveredIn(v).has(param));
      if (view === undefined) continue;
      const key = /^[A-Za-z_$][\w$]*$/.test(param) ? param : JSON.stringify(param);
      out.push(warn("line-unswept",
        `line "${decl.name}" ${moves ? "moves" : "is held to a limit that changes"} with "${param}" in view "${view}" and no sweep reads it along that motion`,
        `Add verify.sweeps: { ${key}: { param: ${JSON.stringify(param)} } } and ${gate}`,
        "verify.sweeps"));
    }
  }
  return out;
}

function unchecked({ part, p, resolveExpectOnce }) {
  if (!isPlainObject(part?.views) || !isPlainObject(part?.parts)) return [];
  const lines = normalizeLines(part);
  if (!lines.length) return [];
  const sweeps = part.verify?.sweeps;
  if (!isPlainObject(sweeps) || !Object.keys(sweeps).length) return [];
  // a function-form expect is resolved as verify resolves it (a throw is verify-expect-throws');
  // a null or undefined lineContacts gates nothing
  const { expect } = resolveExpectOnce?.() ?? { expect: part.verify?.expect };
  if (isPlainObject(expect) && isPlainObject(expect._view) && expect._view.lineContacts != null) return [];
  const out = [];
  for (const decl of lines) {
    const others = [];
    for (const view of Object.keys(part.views)) {
      if (decl.views != null && !decl.views.includes(view)) continue;
      let names = [];
      // every in-view sub-part, reference and non-exportable ones too, as the oracle reads
      try { names = viewSubParts(part, view, p); } catch { /* skipped */ }
      for (const n of names) if (!decl.allow.includes(n) && !others.includes(n)) others.push(n);
    }
    if (!others.length) continue;
    out.push(warn("line-unchecked-contacts",
      `line "${decl.name}" runs among ${others.map((n) => JSON.stringify(n)).join(", ")} and no \`lineContacts\` expectation checks that it clears them`,
      "Add verify.expect._view: { lineContacts: 0 } so a rope that touches a piece it does not run on fails verify. List the pieces the line runs on (a drum, a pulley) in the line's `allow` so they do not count.",
      "verify.expect._view"));
  }
  return out;
}

function uncheckedLimits({ part, d, deriveError, resolveExpectOnce }) {
  if (deriveError || !isPlainObject(part?.views)) return [];
  const lines = normalizeLines(part);
  if (!lines.length) return [];
  const { expect } = resolveExpectOnce?.() ?? { expect: part.verify?.expect };
  const gates = isPlainObject(expect) && isPlainObject(expect._view) ? expect._view : {};
  if (gates.lineLimits != null) return [];
  const out = [];
  for (const decl of lines) {
    let r;
    try { r = readLine(d, decl); } catch { continue; } // line-bad-source
    if (!hasLimit(r)) continue;
    // a rope's one limit is the ratio that lineBend reads
    if (gates.lineBend != null && !r.limits.length && r.minBendLimit == null) continue;
    out.push(warn("line-unchecked-limits",
      `line "${decl.name}" has limits and no \`lineLimits\` expectation holds it to them`,
      "Add verify.expect._view: { lineLimits: 0 } so a cable that bends or twists too far, or a rope round too small a drum, fails verify. Without it the reading is only reported.",
      "verify.expect._view", "line-unchecked-limits"));
  }
  return out;
}

export const LINE_RULES = [
  { id: "line-bad-source", run: badSource },
  // A warning, never an error: a moving line with no sweep is unchecked, not broken.
  { id: "line-unswept", run: unswept },
  // Also a warning: a line among other pieces with sweeps declared, but nothing gating its contacts.
  { id: "line-unchecked-contacts", run: unchecked },
  // And its twin: a line that says what it is held to, and nothing that holds it. No sweep is
  // asked for, since the limits are read at the measured pose too.
  { id: "line-unchecked-limits", run: uncheckedLimits },
];
