// The k.subdiv parts test/step-subdiv-occt.test.js exports to STEP, defined once so the
// Manifold script that writes their fallback meshes (scripts/make-subdiv-step-fixtures.mjs)
// builds exactly what the OCCT test builds. `fail: true` throws after k.subdiv: the test
// uses it to force a fallback, the script never does (it needs the mesh the throw hides).
import whale from "../../src/parts/organic-whale.js";

const box20 = (kk) => kk.cage({ box: { size: [20, 20, 20] } });

const onePart = (title, build, { label = "Skin" } = {}) => ({
  meta: { title }, defaults: {},
  parts: { skin: { label, views: ["all"], build } },
  views: { all: { label: "All" } },
});

// A 20 mm box cage, smoothed.
export const skin = ({ fail = false } = {}) => onePart("Skin", (kk) => {
  const body = kk.subdiv(box20(kk));
  if (fail) throw new Error("boom");
  return body;
});

// A 10 mm box cage: its print mesh (768 triangles) lies inside the surface and is 1.7%
// short of the exact solid's volume, so the volume gate must allow for that.
export const small = () => onePart("Small", (kk) => kk.subdiv(kk.cage({ box: { size: [10, 10, 10] } })));

// An ordinary boolean after the smoothing: a 6 mm hole through the middle.
export const opsAfter = () => onePart("Holed", (kk) =>
  kk.subdiv(box20(kk)).cut(kk.cylinder({ r: 3, h: 40 }).translate([0, 0, -20])));

// The box cage's corner points are valence 3 (star points); their limit points sit at
// (±5, ±5, ±5), so a vertical cylinder on x = y = 5 cuts through two of them.
export const starCut = () => onePart("Star cut", (kk) =>
  kk.subdiv(box20(kk)).cut(kk.cylinder({ r: 2, h: 40 }).translate([5, 5, -20])));

// The crease through two valence-5 points from test/subdiv-patches.test.js: its tangent
// break stays at 7.1° at the deepest depth, so the exact surface misses 1°.
export const creased = () => onePart("Creased", (kk) => {
  const c = kk.cage({ box: { size: [20, 20, 20], segs: [3, 3, 3] } });
  c.extrude("+z:1,1", { by: 5 });
  c.crease(["+z:0,0", "+z:0,1", "+z:0,2"], ["+z:1,0", "+z:1,1>.s0", "+z:1,1>.s1", "+z:1,1>.s2", "+z:1,1>.s3", "+z:1,2"]);
  return kk.subdiv(c);
});

// Two subdivision pieces laid out on the bed (views-map pieces export as built).
export const mixed = ({ fail = false } = {}) => ({
  meta: { title: "Mixed" }, defaults: {},
  parts: {
    left: { label: "Left", views: { bed: (s) => s }, build: (kk) => kk.subdiv(box20(kk)) },
    right: {
      label: "Right", views: { bed: (s) => s },
      build: (kk) => {
        const body = kk.subdiv(kk.cage({ box: { size: [16, 16, 16] } }));
        if (fail) throw new Error("boom");
        return body;
      },
    },
  },
  views: { bed: { label: "Bed" } },
});

export { whale };

// What the script meshes: case → { part, view, parts }.
export const CASES = {
  skin: { part: skin(), view: "all", parts: ["skin"] },
  small: { part: small(), view: "all", parts: ["skin"] },
  opsAfter: { part: opsAfter(), view: "all", parts: ["skin"] },
  starCut: { part: starCut(), view: "all", parts: ["skin"] },
  creased: { part: creased(), view: "all", parts: ["skin"] },
  mixed: { part: mixed(), view: "bed", parts: ["left", "right"] },
  whale: { part: whale, view: "whale", parts: ["whale"] },
};
