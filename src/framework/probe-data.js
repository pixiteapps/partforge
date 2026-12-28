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
import { probePoses } from "./pose-probe.js";
import { dataFor, resolveData, setDataSources, releaseData } from "./data.js";

/**
 * @param {object} part
 * @param {object} o
 * @param {() => void} o.onReady  called once, when the data has arrived and take() has it
 * @param {object} [o.params]  the live params object, mutated in place; without it, no memo
 * @param {() => number} [o.getParamsVersion]  bumped with every change to them
 * @returns {{ probe: typeof probePoses, take: () => boolean, dispose: () => void }} `probe` is
 *   probePoses with the data; take() puts the data into use (false: none waiting)
 */
export function createProbeData(part, { onReady, params: live = null, getParamsVersion = () => 0 }) {
  let data = null, found = null, started = false, disposed = false;
  let last = null; // { version, view, params: a copy, entries }: the live build, as last probed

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

  function run(of, view, params, opts) {
    const entries = probePoses(of, view, params, data ? { ...opts, data } : opts);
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
        last = { version, view, params: { ...live }, entries: run(of, view, params, opts) };
      }
      return last.entries;
    },
    take() {
      if (!found) return false;
      data = found;
      found = null;
      last = null;
      return true;
    },
    dispose() { disposed = true; found = null; last = null; },
  };
}
