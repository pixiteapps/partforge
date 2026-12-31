// The part's declared `data` for the viewer's own build probes (pose-fast-path.js,
// skin/skin-drag.js), resolved on the main thread. The worker resolves the same sources for
// the real build; a probe with no data is refused at the build's first k.data
// (pose-probe-core.js), so without this a part whose geometry comes from a data file could
// never be re-posed or follow a drag in place.
//
// Lazy, and once per mount: the first probe that comes back `dataRefused` starts one resolve.
// Until it lands, and for good if it fails, probes answer as they did with no data, so every
// change is a rebuild. The worker reports a source that cannot be read; nothing is said here.
//
// The Map is found first and handed over by take(), which mount calls when it can also
// re-probe what was recorded without it: a probe never sees the data before that.
//
// It also keeps the last probe of the LIVE build. After each change the fast path and the skin
// both ask for it at the same params, and on a large cage it is a good part of a drag move. The
// memo answers only a call for the live params object itself at build scope, at the same params
// version and view with every value unchanged; a probe at any other params (a delivery's, a
// handle guard's candidate) neither reads nor writes it. take() and dispose() drop it.
//
// Within the live build it also keeps each sub-part's own last entry, with the values of the
// params that sub-part read: a change to none of them leaves the entry standing, so dragging
// one piece's slider never dry-runs another piece's build.
//
// A sub-part whose build is slow in JavaScript itself (a surface computed point by point) would
// freeze the page at every slider move, so it is given up on: one dry run over GIVE_UP_MS, or
// two in a row over SLOW_MS, and from then on it is answered untrusted, unprobed. Untrusted is
// always safe: the worker builds that piece at each change, off the page, and it does not
// follow a drag in place. The place-only probe, which runs no build, is unaffected. The verdict
// lasts for the mount; new data (take()) starts it over.
import { probePoses } from "./pose-probe.js";
import { dataFor, resolveData, setDataSources, releaseData } from "./data.js";

/** One dry run of a sub-part's build this long, and the page never runs it again. */
export const GIVE_UP_MS = 1000;
/** As do two in a row this long: a first run is a cold one. */
export const SLOW_MS = 400;
const TOO_SLOW = Object.freeze({ trusted: false, tooSlow: true });

/**
 * @param {object} part
 * @param {object} o
 * @param {() => void} o.onReady  called once, when the data has arrived and take() has it
 * @param {object} [o.params]  the live params object, mutated in place; without it, no memo
 * @param {() => number} [o.getParamsVersion]  bumped with every change to them
 * @param {() => number} [o.now]  the clock slow builds are judged by
 * @returns {{ probe: typeof probePoses, take: () => boolean, dispose: () => void }} `probe` is
 *   probePoses with the data; take() puts the data into use (false: none waiting)
 */
export function createProbeData(part, { onReady, params: live = null, getParamsVersion = () => 0, now = () => performance.now() }) {
  let data = null, found = null, started = false, disposed = false;
  let last = null; // { version, view, params: a copy, entries }: the live build, as last probed
  const pieces = new Map(); // name -> { entry, view, assets, keys, read: { key: value } }: its own last live entry
  const ms = new Map();     // name -> its last dry run's time (Infinity: given up on)

  async function start() {
    started = true;
    try {
      const sources = setDataSources(dataFor(part));
      if (Object.keys(sources).length === 0) return;
      const resolved = await resolveData(sources);
      if (disposed) return;
      found = resolved;
    } catch {
      return;
    } finally {
      // This mount holds its own Map. The resolver's cache would keep the arrays for as long
      // as the page lives, and a failed fetch for every later mount.
      releaseData({});
    }
    onReady();
  }

  const unchanged = (was) => {
    const keys = Object.keys(live);
    return keys.length === Object.keys(was).length && keys.every((k) => k in was && Object.is(was[k], live[k]));
  };

  // Is a sub-part's last live entry still its answer? Only if every param it read is unchanged,
  // and there are the same params (a build may list them). An object counts as changed: it can
  // be written to in place.
  const standing = (name, view, assets) => {
    const was = pieces.get(name);
    if (!was || was.view !== view || was.assets !== assets || was.keys !== Object.keys(live).join()) return undefined;
    return Object.entries(was.read).every(([k, v]) => Object.is(v, live[k]) && (v === null || typeof v !== "object")) ? was.entry : undefined;
  };

  function run(of, view, params, opts, isLive = false) {
    const builds = of === part && opts?.scope !== "place";
    let began = now();
    const entries = probePoses(of, view, params, {
      ...opts,
      ...(data ? { data } : {}),
      ...(builds ? {
        known(name, assets) {
          const answer = ms.get(name) === Infinity ? TOO_SLOW : isLive ? standing(name, view, assets) : undefined;
          began = now();
          return answer;
        },
        onProbed(name, entry, assets) {
          const took = now() - began, before = ms.get(name) ?? 0;
          ms.set(name, took >= GIVE_UP_MS || (took >= SLOW_MS && before >= SLOW_MS) ? Infinity : took);
          if (!isLive) return;
          if (entry.trusted && entry.reads) {
            pieces.set(name, { entry, view, assets, keys: Object.keys(live).join(), read: Object.fromEntries(entry.reads.map((k) => [k, live[k]])) });
          } else pieces.delete(name);
        },
      } : {}),
    });
    if (!started && [...entries.values()].some((e) => e.dataRefused)) start();
    return entries;
  }

  return {
    probe(of, view, params, opts) {
      const isLive = live !== null && params === live && of === part && !disposed
        && opts?.scope === "build" && (opts.purpose ?? "display") === "display";
      if (!isLive) return run(of, view, params, opts);
      const version = getParamsVersion();
      if (last?.version !== version || last.view !== view || !unchanged(last.params)) {
        last = { version, view, params: { ...live }, entries: run(of, view, params, opts, true) };
      }
      return last.entries;
    },
    take() {
      if (!found) return false;
      data = found;
      found = null;
      last = null;
      pieces.clear();
      ms.clear();
      return true;
    },
    dispose() { disposed = true; found = null; last = null; pieces.clear(); },
  };
}
