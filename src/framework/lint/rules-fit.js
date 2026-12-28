// Group — `fit`: the sliders a fit to photos may change, and the named points it compares
// (fit/declaration.js, the reader the fit itself uses, so lint refuses what the fit refuses
// and in the same words). No geometry: `fit.points` returns plain numbers.
import { err } from "./finding.js";
import { readFit, thrownText } from "../fit/declaration.js";

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
// The same test the fit makes of a point (oracle/fit.js), which lint may not import.
const isPoint = (v) => v != null && v.length === 3 && isNum(v[0]) && isNum(v[1]) && isNum(v[2]);

const DECLARATION = "Declare `fit: { shared: [\"width\"], perPhoto: [\"bend\"], points: (p, data) => ({ tip: [x, y, z], … }) }`: `shared` lists the controls with one value for every photo, `perPhoto` those with a value of their own in each. Each is a visible slider or number control with a `min` below its `max`, listed once. `rest` (optional) gives a listed key the value the fit starts from, inside the control's range; without it the fit starts from the default.";
const POINTS = "`fit.points(p, data)` must return an object of named points, each `[x, y, z]` in finite millimetres, e.g. `({ tip: [0, 0, p.height] })`, for any values of the sliders. It is plain arithmetic with no kernel; `data(name)` reads a file the part's `data` block declares.";

const bad = (message, hint, path) => err("fit-bad-declaration", message, hint, path);

/** What is wrong with the points at the values `p`, or null. */
function pointsProblem(points, p) {
  let names, wrong;
  try {
    const out = points(p, (name) => {
      throw new Error(`data(${JSON.stringify(name)}) names no file: the part declares no \`data\``);
    });
    if (out === null || typeof out !== "object") return "returned no object of named points";
    names = Object.keys(out);
    wrong = names.filter((name) => !isPoint(out[name]));
  } catch (e) {
    return `threw: ${thrownText(e)}`;
  }
  if (!names.length) return "returned no points";
  if (!wrong.length) return null;
  return `gave no finite [x, y, z] for ${JSON.stringify(wrong[0])}${wrong.length > 1 ? ` and ${wrong.length - 1} more` : ""}`;
}

function badDeclaration({ part }) {
  const read = readFit(part);
  // a part with no `fit` is not ok, and has no faults
  if (!read.ok) return read.faults.map(({ path, text }) => bad(`${path}: ${text}`, DECLARATION, path));
  // points that read a data file cannot run here: lint has no files
  if (Object.keys(part.data ?? {}).length) return [];
  // where the fit starts: `rest` over the defaults
  const start = { ...part.defaults };
  for (const [key, b] of Object.entries(read.bounds)) start[key] = b.rest;
  const problem = pointsProblem(read.points, start);
  return problem ? [bad(`fit.points, run at the values the fit starts from, ${problem}`, POINTS, "fit.points")] : [];
}

export const FIT_RULES = [{ id: "fit-bad-declaration", run: badDeclaration }];
