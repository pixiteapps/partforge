// A part whose sliders can be fitted to named points on photos: 40 points that move in a
// straight line with each of three sliders. `base` comes from the part's data file, so the
// fit's data path is used; A, B and C are written here.
import { writeSafetensors } from "../helpers/safetensors.js";

// mulberry32, so the numbers are the same on every run.
function seeded(a) {
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COUNT = 40;
const next = seeded(7);
const cloud = (size) => Float64Array.from({ length: COUNT * 3 }, () => (next() * 2 - 1) * size);

const base = cloud(50); // mm
const A = cloud(8); // mm per unit of `a`
const B = cloud(8);
const C = cloud(12);

/** What `k.data("table")` returns. */
export const table = { base: { data: base, shape: [COUNT, 3], dtype: "F64" } };

export default {
  meta: { title: "Fit part", units: "mm" },
  data: { table: () => writeSafetensors({ base: { dtype: "F64", shape: [COUNT, 3], data: [...base] } }) },
  parameters: [
    { id: "shape", title: "Shape", controls: [
      { key: "a", type: "slider", label: "A", min: -2, max: 2, step: 0.1 },
      { key: "b", type: "slider", label: "B", min: -2, max: 2, step: 0.1 },
      { key: "c", type: "slider", label: "C", min: 0, max: 1, step: 0.05 },
    ] },
  ],
  defaults: { a: 0.5, b: 0.5, c: 0 },
  fit: {
    shared: ["a", "b"],
    perPhoto: ["c"],
    points(p, data) {
      const at = data("table").base.data;
      const out = {};
      for (let i = 0; i < COUNT; i++) {
        out[`p${i}`] = [0, 1, 2].map((j) => {
          const k = 3 * i + j;
          return at[k] + p.a * A[k] + p.b * B[k] + p.c * C[k];
        });
      }
      return out;
    },
  },
  parts: { block: { label: "Block", views: { block: true }, build: (k, p) => k.box({ size: [20 + 2 * p.a, 20 + 2 * p.b, 10 + 5 * p.c] }) } },
  views: { block: { label: "Block" } },
};
