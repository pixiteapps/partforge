// Which tab a remount opens after the part's code changed: the one the person had
// open, unless the edit shows only in other tabs. Geometry-free: each sub-part is run
// against the pose probe's stub kernel, so nothing is built and a large part costs
// milliseconds.
//
// An answer, never a gate: where the probe cannot tell (a build steered by a measured
// size reads the same at two values of it), the tab stays where it is.
import { resolveDefaultView } from "./default-view.js";
import { viewSubParts, resolveParams } from "./part-model.js";
import { createSubPartSigner } from "./pose-probe-core.js";
import { assetSources } from "./pose-probe.js";
import { withNamedDisplay } from "./materials/named-display.js";
import { h, byteAwareReplacer } from "./geometry/solid-hash.js";

// The dry runs' share of a remount. Past it the tab stays.
const BUDGET_MS = 250;

class OutOfTime extends Error {}

// Plain data plus functions, a function standing for its source text.
const text = (value) => JSON.stringify(value, (key, v) => (typeof v === "function" ? String(v) : byteAwareReplacer(key, v))) ?? "";

// view -> a string that changes when what the view shows does.
function viewSigner(rawPart, params, checkTime) {
  const part = withNamedDisplay(rawPart);
  const { p, d } = resolveParams(part, params);
  const assets = h("assets", text([assetSources(part, p), part.imports ?? null]));
  const signers = new Map();
  return (view) => {
    // A tab's look and animations are part of what it shows; its label and its being the
    // default are not.
    const { label: _label, default: _default, ...shown } = part.views[view] ?? {};
    const rows = viewSubParts(part, view, p).map((name) => {
      checkTime();
      const sp = part.parts[name];
      if (!signers.has(name)) signers.set(name, createSubPartSigner(sp, { p, d }));
      return [name, signers.get(name)(view), text(sp.display)];
    });
    return h("view", text(shown), assets, rows);
  };
}

const same = (a, b) => text(a) === text(b);

/**
 * `before` and `after` are the part as it was and as edited; `view` the open tab.
 * `params` are the settings `before` was showing, when they were not its defaults: an
 * edit that only saves them as the new defaults changes nothing on screen.
 * Returns the tab to open, or null for a part with no views.
 */
export function viewAfterEdit(before, after, view, { params, now = () => performance.now() } = {}) {
  const has = (part, name) => Object.hasOwn(part?.views ?? {}, name);
  if (!has(after, view)) return resolveDefaultView(after);
  try {
    const start = now();
    const checkTime = () => { if (now() - start > BUDGET_MS) throw new OutOfTime(); };
    const was = viewSigner(before, {}, checkTime);
    const is = viewSigner(after, {}, checkTime);
    const live = { ...before.defaults, ...params };
    const onScreen = params && !same(live, before.defaults) ? viewSigner(before, params, checkTime) : null;
    const changed = (name) => {
      const next = is(name);
      return was(name) !== next && (!onScreen || onScreen(name) !== next);
    };
    if (!has(before, view) || changed(view)) return view;
    // A tab the edit added is left to whoever added it: it is no reason to leave this one.
    const others = Object.keys(after.views).filter((name) => name !== view && has(before, name) && changed(name));
    const main = resolveDefaultView(after);
    return others.includes(main) ? main : others[0] ?? view;
  } catch {
    return view;
  }
}
