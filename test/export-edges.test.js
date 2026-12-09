import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel, verify } from "../src/testing.js";
import { measure } from "../src/framework/oracle/measure.js";
import { exportEdgeFacts } from "../src/framework/oracle/export-edges.js";
import { weldForExport } from "../src/framework/geometry/export-weld.js";

// A closed tetrahedron, outward-wound.
const TET = {
  positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1],
  indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
};

test("a closed mesh has no open or non-manifold edges", () => {
  expect(exportEdgeFacts(TET.positions, TET.indices)).toEqual({ open: 0, nonManifold: 0, at: null });
});

test("a missing triangle leaves three open edges, located on one of them", () => {
  const f = exportEdgeFacts(TET.positions, TET.indices.slice(0, 9));
  expect(f.open).toBe(3);
  expect(f.nonManifold).toBe(0);
  expect(f.at).toHaveLength(3);
});

test("split vertices at the same position are welded before edges are counted", () => {
  // Every triangle gets its own three vertices — the shape a creased-normal mesh has.
  const positions = [], indices = [];
  for (let t = 0; t < TET.indices.length; t++) {
    const v = TET.indices[t];
    positions.push(TET.positions[v * 3], TET.positions[v * 3 + 1], TET.positions[v * 3 + 2]);
    indices.push(t);
  }
  expect(exportEdgeFacts(positions, indices)).toEqual({ open: 0, nonManifold: 0, at: null });
});

test("two tetrahedra sharing an edge at exactly the same coordinates are non-manifold", () => {
  // Separate components to the kernel, one edge used four times once welded.
  const second = [0, 0, 0, 1, 0, 0, 0.5, -1, 0, 0.5, -0.5, -1];
  const positions = [...TET.positions, ...second];
  const indices = [...TET.indices, 4, 5, 6, 4, 7, 5, 5, 7, 6, 4, 6, 7];
  const f = exportEdgeFacts(positions, indices);
  expect(f.nonManifold).toBe(1);
  expect(f.open).toBe(0);
  expect(f.at[0]).toBeCloseTo(0.5, 6);
  expect(f.at[1]).toBeCloseTo(0, 6);
});

test("vertices a fraction of a micron apart are not welded (feedback #296's sliver)", () => {
  // The second tetrahedron sits 0.2 µm off the first's edge: two closed solids
  // to the kernel, and to the file too, because the weld only joins equal points.
  const d = 2e-7;
  const second = [0, d, 0, 1, d, 0, 0.5, -1, 0, 0.5, -0.5, -1];
  const positions = [...TET.positions, ...second];
  const indices = [...TET.indices, 4, 5, 6, 4, 7, 5, 5, 7, 6, 4, 6, 7];
  expect(weldForExport(positions, indices).verts.length / 3).toBe(8);
  expect(exportEdgeFacts(positions, indices)).toEqual({ open: 0, nonManifold: 0, at: null });
});

test("-0 and 0 weld to one vertex", () => {
  expect(weldForExport([0, 0, 0, -0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 2, 3, 1, 3, 2]).verts.length / 3).toBe(3);
});

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

// Two boxes that touch along one edge: Manifold keeps them as two components, so the
// solid is valid, but the written file shares that edge four ways. Slicers report
// it as a non-manifold edge; before this check, watertight read true.
const edgeKissPart = {
  meta: { title: "Edge kiss", units: "mm" },
  defaults: {},
  parts: { pair: { views: ["v"], build: (kk) => kk.union([
    kk.box({ min: [0, 0, 0], max: [10, 10, 10] }),
    kk.box({ min: [10, 10, 0], max: [20, 20, 10] }),
  ]) } },
  views: { v: { label: "V" } },
  verify: { expect: { pair: { watertight: true } } },
};

test("measure reads an edge-kissing union as not watertight and says where", () => {
  const r = measure(k, edgeKissPart, "v");
  const s = r.subparts[0];
  expect(s.exportEdges.nonManifold).toBe(1);
  expect(s.exportEdges.open).toBe(0);
  expect(s.watertight).toBe(false);
  // The shared edge runs up the line x = y = 10.
  expect(s.exportEdges.at[0]).toBeCloseTo(10, 4);
  expect(s.exportEdges.at[1]).toBeCloseTo(10, 4);
  expect(r.ok).toBe(false);
});

test("a declared watertight expectation fails on it with the location and the count", () => {
  const v = verify(k, edgeKissPart);
  const c = v.cases[0].checks.find((x) => x.metric === "watertight");
  expect(c.status).toBe("fail");
  expect(c.pattern).toBe("boolean-not-watertight");
  expect(c.location[0]).toBeCloseTo(10, 4);
  expect(c.note).toMatch(/1 non-manifold edge\b/);
  expect(v.ok).toBe(false);
});

test("the same two boxes overlapped stay watertight", () => {
  const part = { ...edgeKissPart, parts: { pair: { views: ["v"], build: (kk) => kk.union([
    kk.box({ min: [0, 0, 0], max: [10, 10, 10] }),
    kk.box({ min: [9.5, 9.5, 0], max: [20, 20, 10] }),
  ]) } } };
  const s = measure(k, part, "v").subparts[0];
  expect(s.exportEdges).toEqual({ open: 0, nonManifold: 0, at: null });
  expect(s.watertight).toBe(true);
  expect(verify(k, part).ok).toBe(true);
});

test("an edge kiss on a piece that is never printed does not fail measure", () => {
  const ghost = { ...edgeKissPart, parts: { pair: { ...edgeKissPart.parts.pair, exportable: false } }, verify: undefined };
  const r = measure(k, ghost, "v");
  expect(r.subparts[0].exportEdges).toBeNull();
  expect(r.subparts[0].watertight).toBe(true);
  expect(r.ok).toBe(true);
});
