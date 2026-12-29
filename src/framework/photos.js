// Reads a part's `photos` block: the camera each photo was taken with, and the lines traced
// on it, by a name the author picks. partforge never sees the photos: `ref` is the host's own
// handle for one, any non-empty string. The one reader, shared by lint and by whatever draws
// the part from a photo's camera, so both refuse the same entries in the same words. The one
// exception is an entry with no `view` in a part with no views: it cannot be drawn, and lint
// leaves it to its rules on `views`. Nothing here throws, whatever the block holds.

import { resolveDefaultView } from "./default-view.js";
import { isNumbers, validCamera } from "./geometry/photo-camera.js";

export const PHOTO_NAME_RE = /^[a-z0-9_-]{1,32}$/;

const ENTRY_KEYS = ["ref", "view", "camera", "lines"];

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const own = (o, key) => isObj(o) && Object.hasOwn(o, key);
const quoted = (names) => names.map((n) => JSON.stringify(n)).join(", ");
/** The accessor path of a key, quoted when the key is no plain name. */
const under = (base, key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `${base}.${key}` : `${base}[${JSON.stringify(key)}]`);

const NOT_A_BLOCK = "`photos` must be an object of named photos";
const UNREADABLE = "threw while it was being read; it must be plain data";

/** What is wrong with a traced line, or null. */
function lineProblem(line) {
  if (!Array.isArray(line) || line.length < 2) return "must be a list of at least 2 points, each [u, v]";
  for (let i = 0; i < line.length; i++) {
    if (!isNumbers(line[i], 2)) return `has a point ${i + 1} that is not two finite numbers [u, v]`;
    if (line[i].some((c) => c < 0 || c > 1)) return `has a point ${i + 1} that is outside the photo: give fractions 0 to 1 from its top left, not pixels`;
  }
  return null;
}

function checkEntry(part, name) {
  const path = under("photos", name);
  const out = [];
  const add = (where, message) => out.push({ path: where, message });
  if (!PHOTO_NAME_RE.test(name)) add(path, "has a name that is not 1 to 32 of the characters a-z, 0-9, _ and -");
  const entry = part.photos[name];
  if (!isObj(entry)) {
    add(path, "must be an object { ref, view, camera, lines }");
    return out;
  }
  for (const key of Object.keys(entry)) {
    if (!ENTRY_KEYS.includes(key)) add(under(path, key), "is not a key of a photo, which holds ref, view, camera and lines");
  }
  const { ref, view, camera, lines } = entry;
  if (typeof ref !== "string" || !ref) add(`${path}.ref`, "must be the photo's ref, a non-empty string");
  if (view !== undefined) {
    if (typeof view !== "string") add(`${path}.view`, "must be a string, the name of one of the part's views");
    else if (!own(part.views, view)) {
      add(`${path}.view`, `names ${JSON.stringify(view)}, which is not a view of the part (it has: ${quoted(Object.keys(part.views ?? {})) || "none"})`);
    }
  }
  const wrong = validCamera(camera);
  if (wrong) add(`${path}.camera`, `cannot be used: ${wrong}`);
  if (lines !== undefined) {
    if (!isObj(lines)) add(`${path}.lines`, "must be an object of named lines, each a list of [u, v] points");
    else {
      for (const key of Object.keys(lines)) {
        const problem = lineProblem(lines[key]);
        if (problem) add(under(`${path}.lines`, key), problem);
      }
    }
  }
  return out;
}

function entryProblems(part, name) {
  try { return checkEntry(part, name); } catch { return [{ path: under("photos", name), message: UNREADABLE }]; }
}

/**
 * Everything wrong with a part's `photos` block, one entry per fault: its accessor path
 * (`photos`, `photos.<name>`, `photos.<name>.camera`, `photos.<name>.lines.<line>`, …) and
 * what is wrong there. Empty for a part that declares no `photos`.
 */
export function photoProblems(part) {
  try {
    if (part?.photos === undefined) return [];
    if (!isObj(part.photos)) return [{ path: "photos", message: NOT_A_BLOCK }];
    return Object.keys(part.photos).flatMap((name) => entryProblems(part, name));
  } catch {
    return [{ path: "photos", message: UNREADABLE }];
  }
}

/**
 * One photo of the part's `photos` block, with `view` filled in by the part's default view
 * and `lines` by `{}`, or `{ error }` saying what is wrong with it. A fault in another entry
 * does not matter here.
 */
export function readPhoto(part, name) {
  try {
    const block = part?.photos;
    if (block !== undefined && !isObj(block)) return { error: NOT_A_BLOCK };
    const names = Object.keys(block ?? {});
    // own keys only, so a photo called "constructor" is not found on every part
    if (typeof name !== "string" || !names.includes(name)) {
      const asked = typeof name === "string" ? `the photo ${JSON.stringify(name)}` : "that photo";
      return { error: `${asked} is not declared in the part's \`photos\` (it has: ${quoted(names) || "none"})` };
    }
    const problems = entryProblems(part, name);
    if (problems.length) return { error: problems.map((p) => `${p.path} ${p.message}`).join("; ") };
    const { ref, view = resolveDefaultView(part), camera, lines = {} } = block[name];
    if (view === null) return { error: `${under("photos", name)} has no view to be drawn in: the part declares no views` };
    return { ref, view, camera, lines };
  } catch {
    return { error: `the part's \`photos\` ${UNREADABLE}` };
  }
}
