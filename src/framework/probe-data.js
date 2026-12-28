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
import { probePoses } from "./pose-probe.js";
import { dataFor, resolveData, setDataSources, releaseData } from "./data.js";

/**
 * @param {object} part
 * @param {{ onReady: () => void }} o  called once, when the data has arrived and take() has it
 * @returns {{ probe: typeof probePoses, take: () => boolean, dispose: () => void }} `probe` is
 *   probePoses with the data; take() puts the data into use (false: none waiting)
 */
export function createProbeData(part, { onReady }) {
  let data = null, found = null, started = false, disposed = false;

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

  return {
    probe(of, view, params, opts) {
      const entries = probePoses(of, view, params, data ? { ...opts, data } : opts);
      if (!started && [...entries.values()].some((e) => e.dataRefused)) start();
      return entries;
    },
    take() {
      if (!found) return false;
      data = found;
      found = null;
      return true;
    },
    dispose() { disposed = true; found = null; },
  };
}
