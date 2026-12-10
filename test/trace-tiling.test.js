// The promise of the tracer: colours that touch share their boundary points, so
// their extruded bodies neither overlap nor leave a gap. Checked three ways on
// each drawn fixture at three amounts of simplification:
//   (a) every ring segment has its reverse in exactly one other ring, or is on
//       the silhouette, and the silhouette segments close into loops;
//   (b) the colours' areas add up to the area the silhouette encloses;
//   (c) extruded on Manifold, no two colours intersect and together they have
//       the volume of the silhouette.
import { beforeAll, describe, expect, test } from "vitest";
import { medianLab, rgbToLab } from "../src/framework/trace/lab.js";
import { cleanLabels, labelPixels } from "../src/framework/trace/label-map.js";
import { traceOutlines } from "../src/framework/trace/outline.js";
import { paletteLab } from "../src/framework/trace/palette.js";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { loadFixture, segmentPairing, shapeArea } from "./helpers/trace-fixtures.js";

const PALETTES = {
  flat: ["#e02020", "#ffffff", "#2030d0"],
  blurred: ["#d9692a", "#f3e2a8", "#17120f"],
  shared: ["#d9692a", "#17120f", "#808080"],
};
const SMOOTH = [0.5, 2, 6];

const cases = [];
for (const name of Object.keys(PALETTES)) for (const smoothPx of SMOOTH) cases.push([name, smoothPx]);

function traced(name, smoothPx) {
  const { pixels, truth } = loadFixture(name);
  const palette = paletteLab(PALETTES[name].map((hex, i) => ({ name: `c${i}`, hex })));
  const map = cleanLabels(labelPixels(medianLab(rgbToLab(pixels)), truth, palette), 6);
  let subject = 0;
  for (const l of map.labels) if (l !== 255) subject++;
  return { ...traceOutlines(map, smoothPx), subject };
}

/** The unpaired (silhouette) segments must close into loops; returns the area they enclose. */
function silhouetteArea(shapes) {
  const key = (p) => `${p[0]},${p[1]}`;
  const segs = new Map();
  for (const regions of shapes.values()) {
    for (const region of regions) {
      for (const ring of region) {
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i], q = ring[(i + 1) % ring.length];
          segs.set(`${key(p)}>${key(q)}`, [p, q]);
        }
      }
    }
  }
  let area = 0;
  const balance = new Map();
  for (const [k, [p, q]] of segs) {
    const [a, b] = k.split(">");
    if (segs.has(`${b}>${a}`)) continue;
    area += (p[0] * q[1] - q[0] * p[1]) / 2;
    balance.set(a, (balance.get(a) ?? 0) + 1);
    balance.set(b, (balance.get(b) ?? 0) - 1);
  }
  for (const v of balance.values()) expect(v).toBe(0);
  return area;
}

const polygons = (regions) => regions.map(([outer, ...holes]) => ({
  outer: { kind: "polygon", points: outer.map(([x, y]) => [x, -y]) },
  holes: holes.map((h) => ({ kind: "polygon", points: h.map(([x, y]) => [x, -y]) })),
}));
const docOf = ({ shapes, silhouette }) => ({
  format: "partforge-vector", version: 1, units: "mm",
  shapes: {
    silhouette: { role: "add", regions: polygons(silhouette) },
    ...Object.fromEntries([...shapes].map(([label, regions]) => [`c${label}`, { role: "add", regions: polygons(regions) }])),
  },
});

describe("trace tiling", () => {
  test.each(cases)("%s at smooth %s: segments pair and areas add up", (name, smoothPx) => {
    const { shapes, silhouette, subject } = traced(name, smoothPx);
    expect(shapes.size).toBeGreaterThanOrEqual(2);
    const pairing = segmentPairing(shapes);
    expect(pairing.doubled).toBe(0);
    expect(pairing.paired).toBeGreaterThan(0);
    expect(pairing.silhouette).toBeGreaterThan(0);
    let sum = 0;
    for (const regions of shapes.values()) sum += shapeArea(regions);
    const outline = silhouetteArea(shapes);
    expect(Math.abs(sum - outline)).toBeLessThan(1e-6 * outline);
    expect(Math.abs(sum - shapeArea(silhouette))).toBeLessThan(1e-6 * outline);
    // Simplifying moves the silhouette a little: a chord may cut up to smoothPx off a curve.
    expect(Math.abs(sum - subject) / subject).toBeLessThan(smoothPx > 2 ? 0.12 : 0.03);
  });

  test.each(cases)("%s at smooth %s: the silhouette is made of the colours' own outer segments", (name, smoothPx) => {
    const { shapes, silhouette } = traced(name, smoothPx);
    const key = (p, q) => `${p[0]},${p[1]}>${q[0]},${q[1]}`;
    const own = new Set();
    for (const regions of shapes.values()) for (const region of regions) for (const ring of region) {
      for (let i = 0; i < ring.length; i++) own.add(key(ring[i], ring[(i + 1) % ring.length]));
    }
    for (const region of silhouette) for (const ring of region) {
      for (let i = 0; i < ring.length; i++) expect(own.has(key(ring[i], ring[(i + 1) % ring.length]))).toBe(true);
    }
  });

  // The claim as a printer meets it: extruded, the colours neither overlap nor
  // leave a gap. (Solids, not Shape2D booleans: the 2-D booleans are paper.js,
  // which is not exact on shapes that share whole edges.)
  describe("extruded on Manifold", () => {
    const kernels = new Map();
    beforeAll(async () => {
      for (const [name, smoothPx] of cases) {
        const out = traced(name, smoothPx);
        const k = await bootManifoldKernel({ vectors: { art: docOf(out) } });
        kernels.set(`${name}@${smoothPx}`, { k, names: [...out.shapes.keys()].map((l) => `c${l}`) });
      }
    });

    test.each(cases)("%s at smooth %s: no two colours overlap, and they fill the silhouette", (name, smoothPx) => {
      const { k, names } = kernels.get(`${name}@${smoothPx}`);
      const solids = names.map((shape) => k.vector2d("art", { shape }).extrude({ h: 1 }));
      let sum = 0;
      for (const s of solids) sum += s.volume();
      for (let i = 0; i < solids.length; i++) {
        for (let j = i + 1; j < solids.length; j++) {
          expect(solids[i].clone().intersect(solids[j].clone()).volume()).toBeLessThan(1e-6);
        }
      }
      const whole = k.vector2d("art", { shape: "silhouette" }).extrude({ h: 1 }).volume();
      expect(Math.abs(whole - sum)).toBeLessThan(1e-6 * sum);
    });
  });
});

// Regions that touch only at a corner make a ring that passes through one point
// twice (it touches itself there; it does not cross). The solids must still be exact.
describe("regions that touch at corners", () => {
  let k;
  const MAPS = {
    "two pixels on a diagonal": ["100", "010", "000"],
    "a checker": ["0101", "1010", "0101", "1010"],
    "a diagonal of nothing": ["0.11", ".011", "110.", "11.0"],
    "an island touching its hole's rim": ["00000", "0.110", "01.10", "011.0", "00000"],
  };
  const rowsToMap = (rows) => ({ width: rows[0].length, height: rows.length,
    labels: Uint8Array.from(rows.join(""), (c) => (c === "." ? 255 : Number(c))) });

  test.each(Object.keys(MAPS))("%s: no overlap, no gap", async (name) => {
    const map = rowsToMap(MAPS[name]);
    for (const smoothPx of [0, 1.5]) {
      const { shapes, silhouette } = traceOutlines(map, smoothPx);
      const poly = (regions) => ({ role: "add", regions: regions.map(([outer, ...holes]) => ({
        outer: { kind: "polygon", points: outer.map(([x, y]) => [x, -y]) },
        holes: holes.map((h) => ({ kind: "polygon", points: h.map(([x, y]) => [x, -y]) })) })) });
      const doc = { format: "partforge-vector", version: 1, units: "mm", shapes: { silhouette: poly(silhouette) } };
      for (const [label, regions] of shapes) doc.shapes[`c${label}`] = poly(regions);
      k = await bootManifoldKernel({ vectors: { art: doc } });
      const solids = [...shapes.keys()].map((l) => k.vector2d("art", { shape: `c${l}` }).extrude({ h: 1 }));
      let sum = 0, pixels = 0;
      for (const l of map.labels) if (l !== 255) pixels++;
      for (const a of solids) sum += a.clone().volume();
      for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
        expect(solids[i].clone().intersect(solids[j].clone()).volume(), `${name} smooth ${smoothPx}`).toBeLessThan(1e-6);
      }
      expect(sum, `${name} smooth ${smoothPx}`).toBeCloseTo(k.vector2d("art", { shape: "silhouette" }).extrude({ h: 1 }).volume(), 6);
      if (smoothPx === 0) expect(sum).toBeCloseTo(pixels, 6);
    }
  });
});
