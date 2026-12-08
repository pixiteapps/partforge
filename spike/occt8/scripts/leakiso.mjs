const root = process.argv[2], mode = process.argv[3], N = Number(process.argv[4] ?? 60);
const { bootOcctKernel } = await import(root + "/src/testing/occt.js");
const k = await bootOcctKernel();
const replicad = await import(root + "/node_modules/replicad/dist/replicad.js");
const { edgeMergedBoolean } = await import(root + "/src/framework/geometry/occt-boolean.js");
const oc = replicad.getOC();
const heap = () => (oc.wasmMemory?.buffer ?? oc.HEAP8.buffer).byteLength;
const PITCH = 1.5, MAJOR_R = 5, Hh = (Math.sqrt(3) / 2) * PITCH, ROOT_R = MAJOR_R - (5 / 8) * Hh + 0.05;
const thread = (t) => k.screwSweep({ profile: [[ROOT_R, 0], [ROOT_R, PITCH / 4], [MAJOR_R, PITCH / 4 + 0.47], [MAJOR_R, PITCH / 4 + 0.47 + PITCH / 8], [ROOT_R, PITCH]], pitch: PITCH, turns: 2 + t });
const h0 = heap();
for (let i = 0; i < N; i++) {
  const t = i * 1e-4;
  if (mode === "sweepOnly") { thread(t).volume(); }
  else if (mode === "kernelCut") { k.cylinder({ r: 9, h: 6 + t }).cut(thread(t)).volume(); }
  else if (mode === "rawEdgeMerged") {
    const a = k.cylinder({ r: 9, h: 6 + t })._mat()._s, b = thread(t)._mat()._s;
    const out = edgeMergedBoolean(replicad, "cut", a, b); replicad.measureVolume(out); out.delete();
  } else if (mode === "rawReplicadCut") {
    const a = k.cylinder({ r: 9, h: 6 + t })._mat()._s.clone(), b = thread(t)._mat()._s.clone();
    const out = a.cut(b); replicad.measureVolume(out); out.delete();
  }
  k.dropCache?.(); globalThis.gc?.();
}
console.log(JSON.stringify({ mode, N, MBbefore: h0 / 1048576, MBafter: heap() / 1048576, KBperOp: Math.round((heap() - h0) / N / 1024) }));
