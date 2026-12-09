// mesh-collapse.js: the two repair passes roundAll's prism fast path runs on its
// float32 readout — collapse sub-resolution edges, and cancel zero-volume flaps.
// Each must leave a closed, two-triangles-per-edge mesh or leave the mesh alone.
import { describe, expect, it } from "vitest";
import { cancelFlaps, collapseShortEdges } from "../src/framework/geometry/mesh-collapse.js";

// unit cube, outward winding
const cube = () => ({
  verts: [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1],
  ],
  tris: [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7],
    [0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5],
    [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ],
});

const toGL = ({ verts, tris }) => ({
  vertProperties: Float32Array.from(verts.flat()),
  numProp: 3,
  triVerts: Uint32Array.from(tris.flat()),
  faceID: Uint32Array.from(tris.map((_, i) => i)),
  runIndex: Uint32Array.from([0, tris.length * 3]),
});

// every directed edge once, and its reverse once
const closed = (triVerts) => {
  const d = new Set();
  for (let t = 0; t < triVerts.length; t += 3)
    for (let e = 0; e < 3; e++) {
      const k = `${triVerts[t + e]},${triVerts[t + ((e + 1) % 3)]}`;
      if (d.has(k)) return false;
      d.add(k);
    }
  for (const k of d) {
    const [a, b] = k.split(",");
    if (!d.has(`${b},${a}`)) return false;
  }
  return true;
};

describe("collapseShortEdges", () => {
  it("merges a vertex a fraction of a micron from a corner and keeps the mesh closed", () => {
    // split the cube's edge 0–1 at a point 2e-7 from corner 0: the two triangles on
    // that edge each become a needle plus a normal triangle
    const m = cube();
    m.verts.push([2e-7, 0, 0]); // vertex 8
    m.tris = m.tris.flatMap((t) => {
      for (let e = 0; e < 3; e++) {
        const u = t[e], w = t[(e + 1) % 3], o = t[(e + 2) % 3];
        if ((u === 0 && w === 1) || (u === 1 && w === 0)) return [[u, 8, o], [8, w, o]];
      }
      return [t];
    });
    expect(m.tris.length).toBe(14);
    const g = toGL(m);
    expect(closed(g.triVerts)).toBe(true);
    const out = collapseShortEdges(g, 1e-5);
    expect(out).not.toBeNull();
    expect(out.triVerts.length / 3).toBe(12);
    expect(out.vertProperties.length / 3).toBe(8);
    expect(closed(out.triVerts)).toBe(true);
    expect(out.faceID.length).toBe(12);
    expect(Array.from(out.runIndex)).toEqual([0, 36]);
  });

  it("returns null when no edge is short", () => {
    expect(collapseShortEdges(toGL(cube()), 1e-5)).toBeNull();
  });
});

describe("cancelFlaps", () => {
  it("cancels an opposite-wound twin pair sitting on duplicate float32 vertices", () => {
    const m = cube();
    // three duplicates of corners 0, 1, 5, and a zero-volume sheet across them
    m.verts.push([0, 0, 0], [1, 0, 0], [1, 0, 1]); // 8, 9, 10
    m.tris.push([8, 9, 10], [8, 10, 9]);
    const out = cancelFlaps(toGL(m));
    expect(out).not.toBeNull();
    expect(out.triVerts.length / 3).toBe(12);
    expect(out.vertProperties.length / 3).toBe(8);
    expect(closed(out.triVerts)).toBe(true);
  });

  it("leaves a mesh alone when the result would still be open", () => {
    const m = cube();
    m.tris.pop(); // a hole
    m.verts.push([0, 0, 0]); // one duplicate so the pass has something to weld
    m.tris.push([8, 0, 1]); // index-degenerate once 8 welds onto 0
    expect(cancelFlaps(toGL(m))).toBeNull();
  });

  it("returns null when no two vertices share a position", () => {
    expect(cancelFlaps(toGL(cube()))).toBeNull();
  });
});
