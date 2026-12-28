// Reads a part's `fit` block: which sliders a fit to photos may change, and the named
// points it compares. The one reader, shared by lint and the fit itself, so both refuse the
// same declarations in the same words. Pure; it imports the panel's schema walk alone, since
// lint loads it.

import { desugar } from "../panel/legacy.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const RANGED_TYPES = new Set(["slider", "number"]);

/** Every control by key (the first of a key wins), `hidden` when it or a group around it is. */
function controlsByKey(part) {
  const out = new Map();
  const walk = (nodes, hidden) => {
    for (const n of nodes ?? []) {
      if (!n) continue;
      const h = hidden || !!n.hidden;
      if (n.kind === "group") walk(n.children, h);
      else if (n.kind === "control" && !out.has(n.key)) out.set(n.key, { ...n, hidden: h });
    }
  };
  walk(desugar(part.parameters), false);
  return out;
}

/** Why the fit cannot change this control, or null. */
function unusable(c) {
  if (!c) return "is not a control of the part";
  if (!RANGED_TYPES.has(c.type)) return `is a ${c.type} control; a fit needs a slider or a number`;
  if (c.hidden) return "is hidden; a fit changes only what the person can see";
  if (!isNum(c.min) || !isNum(c.max) || !(c.min < c.max)) return "needs a min and a max, with min below max";
  return null;
}

/**
 * Read `part.fit`. Never throws.
 *
 * `bounds[key]` is the control's own range, with `rest`: where the fit starts and what it is
 * pulled toward, `fit.rest[key]` or else the part's default.
 *
 * Each problem is `<path>: <what is wrong>`, one per mistake, where the path is
 * `fit.shared[i]`, `fit.perPhoto[i]`, `fit.rest.<key>`, `fit.points`, or the list or block
 * itself. A part with no `fit` gives the single problem "the part declares no fit", with no
 * path.
 *
 * @returns {{ ok: true, shared: string[], perPhoto: string[], points: Function,
 *     bounds: Record<string, { min: number, max: number, step: number | null, rest: number }> }
 *   | { ok: false, problems: string[] }}
 */
export function readFit(part) {
  const fit = part?.fit;
  if (fit === undefined || fit === null) return { ok: false, problems: ["the part declares no fit"] };
  if (!isObj(fit)) return { ok: false, problems: ["fit: must be an object of points, shared and perPhoto"] };

  const problems = [];
  if (typeof fit.points !== "function") problems.push("fit.points: must be a function (p, data) returning named points");
  if (fit.rest !== undefined && !isObj(fit.rest)) problems.push("fit.rest: must be an object of control keys and values");
  const rests = isObj(fit.rest) ? fit.rest : {};

  const controls = controlsByKey(part);
  const bounds = {};
  const listed = new Map(); // key -> the path that listed it first
  const readList = (name) => {
    const list = fit[name] ?? [];
    if (!Array.isArray(list)) {
      problems.push(`fit.${name}: must be a list of control keys`);
      return null;
    }
    list.forEach((key, i) => {
      const path = `fit.${name}[${i}]`;
      if (listed.has(key)) {
        problems.push(`${path}: "${key}" is already in ${listed.get(key)}; list each key once`);
        return;
      }
      listed.set(key, path);
      const c = controls.get(key);
      const why = unusable(c);
      if (why) {
        problems.push(`${path}: "${key}" ${why}`);
        return;
      }
      const own = Object.hasOwn(rests, key);
      const rest = own ? rests[key] : part.defaults?.[key];
      if (!isNum(rest) || rest < c.min || rest > c.max) {
        problems.push(own
          ? `fit.rest.${key}: the value for "${key}" must be a number from ${c.min} to ${c.max}`
          : `${path}: the default of "${key}" is not a number from ${c.min} to ${c.max}, so the fit has nowhere to start; set fit.rest.${key}`);
        return;
      }
      bounds[key] = { min: c.min, max: c.max, step: isNum(c.step) && c.step > 0 ? c.step : null, rest };
    });
    return [...list];
  };
  const shared = readList("shared");
  const perPhoto = readList("perPhoto");
  if (shared && perPhoto && !listed.size) problems.push("fit.shared: names no control, and neither does fit.perPhoto");
  if (shared && perPhoto) {
    for (const key of Object.keys(rests)) {
      if (!listed.has(key)) problems.push(`fit.rest.${key}: "${key}" is in neither fit.shared nor fit.perPhoto`);
    }
  }
  return problems.length ? { ok: false, problems } : { ok: true, shared, perPhoto, bounds, points: fit.points };
}
