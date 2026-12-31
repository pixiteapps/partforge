// two-cage.js with a fault: `poke` pushes one point of the small cage through its far side
// (1, the default: that cage passes through itself; 0: it is a ball). `tall` moves only the
// big cage, and `fold` pushes a point of it through the same way, so either cage can be the
// one at fault.
import twoCage, { bigMesh, smallMesh } from "./two-cage.js";

const push = ({ points, faces }, [mx, my, mz], by) => ({
  points: points.map((p, i) => (i === 0 ? [mx, my, mz].map((m, a) => m + (p[a] - m) * (1 - 11 * by)) : p)),
  faces,
});

export default {
  ...twoCage,
  meta: { ...twoCage.meta, title: "Two cages, one crossed" },
  defaults: { tall: 1, poke: 1, fold: 0 },
  parameters: [{ id: "shape", title: "Shape", controls: [
    { key: "tall", type: "slider", label: "Tall", min: 0.8, max: 1.4, step: 0.05 },
    { key: "poke", type: "slider", label: "Poke", min: 0, max: 1, step: 0.05 },
    { key: "fold", type: "slider", label: "Fold", min: 0, max: 1, step: 0.05 },
  ] }],
  parts: { body: { ...twoCage.parts.body, build: (k, p) => k.union([
    k.subdiv(k.cage({ mesh: push(bigMesh(p), [0, 0, 0], p.fold) })),
    k.subdiv(k.cage({ mesh: push(smallMesh({ out: 0 }), [28, 0, 0], p.poke) })),
  ]).cut(k.box({ min: [-200, -200, -200], max: [200, 200, -20] })) } },
};
