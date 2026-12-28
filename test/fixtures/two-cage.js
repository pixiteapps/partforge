// A body made of two mesh cages (docs/superpowers/specs/2026-12-27-multi-cage-drag-
// design.md): a ball and a smaller one buried in its side, smoothed, unioned and cut flat.
// `tall` moves only the ball's points, `out` only the small one's, and `extra` gives the
// small one more faces, a change no drag can follow. Both cages move by their POINTS: a
// translate on a smoothed body would take the part off the drag path.
import { quadSphere } from "../helpers/quad-sphere.js";

/** The big cage's mesh, stretched in z by `tall`. */
export const bigMesh = ({ tall }) => {
  const { points, faces } = quadSphere(6, 30);
  return { points: points.map(([x, y, z]) => [x, y, z * tall]), faces };
};
/** The small cage's mesh, its centre at x = 28 + `out`. */
export const smallMesh = ({ out, extra }) => {
  const { points, faces } = quadSphere(extra ? 5 : 4, 10);
  return { points: points.map(([x, y, z]) => [x + 28 + out, y, z]), faces };
};

export default {
  meta: { title: "Two cages", units: "mm", backend: "manifold" },
  defaults: { tall: 1, out: 0, extra: false },
  parameters: [{ id: "shape", title: "Shape", controls: [
    { key: "tall", type: "slider", label: "Tall", min: 0.8, max: 1.4, step: 0.05 },
    { key: "out", type: "slider", label: "Out", min: 0, max: 8, step: 0.5, unit: "mm" },
    { key: "extra", type: "checkbox", label: "More faces" },
  ] }],
  views: { v: { label: "V" } },
  parts: {
    body: {
      label: "Body",
      views: ["v"],
      build: (k, p) => k.union([
        k.subdiv(k.cage({ mesh: bigMesh(p) })),
        k.subdiv(k.cage({ mesh: smallMesh(p) })),
      ]).cut(k.box({ min: [-200, -200, -200], max: [200, 200, -20] })),
    },
  },
};
