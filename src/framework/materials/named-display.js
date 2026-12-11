// src/framework/materials/named-display.js
// The part's top-level `display` map: a look by sub-part NAME, laid over that
// sub-part's own `display` block. Pure: no three, no DOM (lint purity scans
// this folder).
//
// It exists for the sub-part whose own block cannot be edited as text — one a
// loop or a helper builds, or whose `display` is a shared constant. A host that
// saves a look the user picked (partforge-cloud) writes it here by name, and it
// then reads everywhere the sub-part's own block reads: the CAD view, realistic
// mode, the parts list, export colours, the kit's material column, the cached
// preview and headless renders.
//
// The merge is the one a screen override already uses (overrides.js
// effectiveDisplay), so a saved look and the pick it came from draw the same
// thing: appearance keys only (never `opacity` — a ghost is the sub-part's own
// decision), and an untintable material with no colour of its own drops the
// sub-part's tint.
//
// withNamedDisplay is applied once at each entry that takes a part (mount, the
// worker's handle, encodePreviewGlb, the headless renderer); everything inside
// keeps reading `part.parts[name].display`.
import { effectiveDisplay, sanitizeDisplayPatch, APPEARANCE_OVERRIDE_KEYS } from "./overrides.js";

const isObject = (x) => x !== null && typeof x === "object" && !Array.isArray(x);

// The usable entries of a part's top-level `display` map: own names of declared
// sub-parts only (so "toString" never reads as one), appearance keys only, bad
// values dropped exactly as a screen override's are. Lint reports what is
// dropped here (rules-materials.js); this never throws.
export function namedDisplayEntries(part) {
  const out = {};
  const map = part?.display, parts = part?.parts;
  if (!isObject(map) || !isObject(parts)) return out;
  for (const name of Object.keys(map)) {
    if (!Object.hasOwn(parts, name) || !isObject(parts[name])) continue;
    const clean = sanitizeDisplayPatch(map[name]);
    const entry = {};
    for (const key of APPEARANCE_OVERRIDE_KEYS) if (clean[key] != null) entry[key] = clean[key];
    if (Object.keys(entry).length) out[name] = entry;
  }
  return out;
}

const resolved = new WeakMap();

// The part with its top-level `display` map merged into each named sub-part's
// own block. A part with no usable entry is returned as it is; otherwise a
// shallow copy whose named sub-parts are shallow copies (every function keeps
// its identity, so `sub.build === sub.sheet.generatedBuild` still holds). One
// result per part object, so callers that key on the part see one identity.
export function withNamedDisplay(part) {
  if (!isObject(part) || !isObject(part.display) || !isObject(part.parts)) return part;
  const known = resolved.get(part);
  if (known) return known;
  const entries = namedDisplayEntries(part);
  let out = part;
  if (Object.keys(entries).length) {
    const parts = { ...part.parts };
    for (const [name, entry] of Object.entries(entries)) {
      parts[name] = { ...parts[name], display: effectiveDisplay(parts[name].display, entry) };
    }
    out = { ...part, parts };
    resolved.set(out, out); // already merged: a second pass is the identity
  }
  resolved.set(part, out);
  return out;
}
