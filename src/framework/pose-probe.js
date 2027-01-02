// Geometry-free pose probe over a view — see pose-probe-core.js for the probe
// session itself and the trust model. This wrapper resolves params/derive and
// walks the view's sub-parts; it stays separate so lint can import the core
// without dragging in the part-model/jobs layer (purity).
import { probeSubPartPose } from "./pose-probe-core.js";
import { viewSubParts, resolveParamsAttributed, recordedParams } from "./part-model.js";
import { newReadSink, expandReads } from "./read-recorder.js";
// From the import-free leaf, never fonts/images/vectors/data.js: vectors.js reaches paper
// (test/mount-no-paper.test.js).
import { fontsFor, imagesFor, vectorsFor, dataFor } from "./asset-decls.js";
import { h, byteAwareReplacer } from "./geometry/solid-hash.js";

// The sources behind every NAMED asset a build can reach. A build says
// `k.text2d(s, { font: "face" })`, `k.heightfield("img")` or `k.vector2d("art")`,
// and the probe sees only the name — which stays the same whichever font,
// image or artwork a control has picked. `k.data("name")` hides its file the same way,
// though no control picks one. Without this, a font pick hashed
// identically before and after, so the fast path re-posed the OLD letters
// instead of rebuilding them (the Lattice Box's raised text kept its previous
// typeface while the pocket cut from the same text updated, 2026-10-02). Folded
// into every trusted sub-part's baseHash: coarser than tracking which sub-part
// names which asset, and the cost of that is only a rebuild on an asset change.
// Serialized with byteAwareReplacer, not h(): h() reads an ArrayBuffer as {},
// so two byte-valued fonts would hash alike — the same bug one level down.
export function assetSources(part, p) {
  return [fontsFor(part, p) ?? null, imagesFor(part, p) ?? null, vectorsFor(part, p) ?? null, dataFor(part) ?? null];
}

// Probe every subpart the view shows. Never throws; a failing/queried/weird
// subpart yields { trusted: false } and the others still probe. `data` (the Map
// resolveData returns) is what k.data reads; without it such a build is refused.
// `known(name, assets)` may answer for a sub-part, which is then not probed, and
// `onProbed(name, entry, assets)` hears of each one that was (probe-data.js).
export function probePoses(part, view, params, { scope = "full", purpose = "display", data, known, onProbed } = {}) {
  const out = new Map();
  let resolved, assets;
  try {
    resolved = resolveParamsAttributed(part, params);
    assets = h("assets", JSON.stringify(assetSources(part, resolved.p), byteAwareReplacer));
  } catch {
    for (const name of viewSubParts(part, view, params)) out.set(name, { trusted: false });
    return out;
  }
  for (const name of viewSubParts(part, view, params)) {
    const answer = known?.(name, assets);
    if (answer) { out.set(name, answer); continue; }
    const sink = newReadSink();
    sink.attribution = resolved.attribution;
    const rec = recordedParams(resolved, sink);
    const entry = probeSubPartPose(part.parts[name], { view, purpose, p: rec.p, d: rec.d }, { scope, data });
    // Assets fold in only outside place scope: a place probe hashes nothing
    // geometry-dependent, and the mesh cache's asset reads cover the font case.
    // The pose drag's shapeHash (the build less what a drag moves: implicit frames or cage points) takes
    // them too: a font, image or vector swap is a shape change, never a frames-only one.
    const withShape = scope !== "place" && entry.shapeHash !== undefined
      ? { ...entry, shapeHash: h("with-assets", entry.shapeHash, assets) }
      : entry;
    out.set(name, entry.trusted
      ? { ...withShape, baseHash: scope === "place" ? entry.baseHash : h("with-assets", entry.baseHash, assets), reads: expandReads(sink) }
      : withShape);
    onProbed?.(name, out.get(name), assets);
  }
  return out;
}
