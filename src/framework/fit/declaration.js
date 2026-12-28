// Reads a part's `fit` block: which sliders a fit to photos may change, and the named
// points it compares. The one reader, shared by lint and the fit itself, so both refuse the
// same declarations in the same words. Pure; it imports the panel's schema walk alone, since
// lint loads it.

import { desugar } from "../panel/legacy.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const isObj = (v) => v != null && typeof v === "object" && !Array.isArray(v);
const RANGED_TYPES = new Set(["slider", "number"]);

/** The text of whatever was thrown, which need not be an Error, or even turn into a string. */
export function thrownText(e) {
  try { return String(e?.message || e); } catch { return "a value with no text"; }
}

/** `fit.rest`'s accessor path for a key, quoted when the key is no plain name. */
const restPath = (key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `fit.rest.${key}` : `fit.rest[${JSON.stringify(key)}]`);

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
function unusable(key, c) {
  // Assigning to it on a plain object sets nothing, here and everywhere else values are kept.
  if (key === "__proto__") return "cannot be a control's key: JavaScript keeps that name for itself";
  if (!c) return "is not a control of the part";
  if (!RANGED_TYPES.has(c.type)) return `is a ${c.type} control; a fit needs a slider or a number`;
  if (c.hidden) return "is hidden; a fit changes only what the person can see";
  if (!isNum(c.min) || !isNum(c.max) || !(c.min < c.max)) return "needs a min and a max, with min below max";
  if (!isNum(c.max - c.min)) return "has a range too wide to fit: max - min must be a finite number";
  return null;
}

/**
 * Read `part.fit`. Never throws: a block that throws while it is read is one problem, on `fit`.
 *
 * `bounds[key]` is the control's own range, with `rest`: where the fit starts and what it is
 * pulled toward, `fit.rest[key]` or else the part's default.
 *
 * `faults` has one entry per mistake: its path (`fit.shared[i]`, `fit.perPhoto[i]`,
 * `fit.rest.<key>`, `fit.points`, or the list or block itself) and what is wrong there.
 * `problems` is the same list as `<path>: <text>` strings. A part with no `fit` has no faults
 * and the single problem "the part declares no fit".
 *
 * @returns {{ ok: true, shared: string[], perPhoto: string[], points: Function,
 *     bounds: Record<string, { min: number, max: number, step: number | null, rest: number }> }
 *   | { ok: false, problems: string[], faults: { path: string, text: string }[] }}
 */
export function readFit(part) {
  try {
    return read(part);
  } catch (e) {
    return refuse([{ path: "fit", text: `could not be read: ${thrownText(e)}` }]);
  }
}

const refuse = (faults) => ({ ok: false, problems: faults.map((f) => `${f.path}: ${f.text}`), faults });

function read(part) {
  const fit = part?.fit;
  if (fit === undefined || fit === null) return { ok: false, problems: ["the part declares no fit"], faults: [] };
  if (!isObj(fit)) return refuse([{ path: "fit", text: "must be an object of points, shared and perPhoto" }]);

  const faults = [];
  const fault = (path, text) => faults.push({ path, text });
  if (typeof fit.points !== "function") fault("fit.points", "must be a function (p, data) returning named points");
  if (fit.rest !== undefined && !isObj(fit.rest)) fault("fit.rest", "must be an object of control keys and values");
  const rests = isObj(fit.rest) ? fit.rest : {};

  const controls = controlsByKey(part);
  const bounds = {};
  const listed = new Map(); // key -> the path that listed it first
  const readList = (name) => {
    const list = fit[name] ?? [];
    if (!Array.isArray(list)) {
      fault(`fit.${name}`, "must be a list of control keys");
      return null;
    }
    const keys = Array.from(list); // a hole becomes undefined, which forEach would pass over
    keys.forEach((key, i) => {
      const path = `fit.${name}[${i}]`;
      if (typeof key !== "string") {
        fault(path, "must be a control's key, a string (a stray comma leaves an empty entry)");
        return;
      }
      if (listed.has(key)) {
        fault(path, `"${key}" is already in ${listed.get(key)}; list each key once`);
        return;
      }
      listed.set(key, path);
      const c = controls.get(key);
      const why = unusable(key, c);
      if (why) {
        fault(path, `"${key}" ${why}`);
        return;
      }
      const own = Object.hasOwn(rests, key);
      const rest = own ? rests[key] : part.defaults?.[key];
      if (!isNum(rest) || rest < c.min || rest > c.max) {
        if (own) fault(restPath(key), `the value for "${key}" must be a number from ${c.min} to ${c.max}`);
        else fault(path, `the default of "${key}" is not a number from ${c.min} to ${c.max}, so the fit has nowhere to start; set ${restPath(key)}`);
        return;
      }
      bounds[key] = { min: c.min, max: c.max, step: isNum(c.step) && c.step > 0 ? c.step : null, rest };
    });
    return keys;
  };
  const shared = readList("shared");
  const perPhoto = readList("perPhoto");
  if (shared?.length === 0 && perPhoto?.length === 0) fault("fit.shared", "names no control, and neither does fit.perPhoto");
  if (shared && perPhoto) {
    for (const key of Object.keys(rests)) {
      if (!listed.has(key)) fault(restPath(key), `"${key}" is in neither fit.shared nor fit.perPhoto`);
    }
  }
  return faults.length ? refuse(faults) : { ok: true, shared, perPhoto, bounds, points: fit.points };
}
