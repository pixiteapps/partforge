// A solid must survive being rebuilt from its own mesh.
//
// label(), the fillet passes and dropDebris all read a solid with getMesh() and hand
// the mesh back to `new Manifold(...)`. On manifold-3d 3.5.x that rebuild ran an edge
// collapse which, beside a zero-length edge an earlier boolean had left, moved a real
// corner: this mesh (a lid wall with raised panels, from a user's part) lost 29.87 mm3
// and one panel's sloped edge caved into the wall. manifold-3d 4 keeps it whole.
import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import Module from "manifold-3d";

const fixture = JSON.parse(readFileSync(new URL("./fixtures/mesh-roundtrip-wedge.json", import.meta.url), "utf8"));
let wasm;
beforeAll(async () => { wasm = await Module(); wasm.setup(); });

const build = () => {
  const mesh = new wasm.Mesh({
    numProp: 3,
    vertProperties: Float32Array.from(fixture.positions),
    triVerts: Uint32Array.from(fixture.triangles),
  });
  try { return new wasm.Manifold(mesh); } finally { mesh.delete?.(); }
};

test("rebuilding a solid from its mesh keeps its volume", () => {
  const m = build();
  try {
    expect(m.status()).toBe("NoError");
    expect(Math.abs(m.volume() - fixture.volume)).toBeLessThan(0.01);
  } finally { m.delete?.(); }
});

test("a second rebuild, and the backend's simplify, keep it too", () => {
  const m = build();
  const g = m.getMesh();
  const again = new wasm.Manifold(g);
  const simple = m.simplify(1e-4); // SIMPLIFY_EPS in manifold-backend.js
  try {
    expect(Math.abs(again.volume() - fixture.volume)).toBeLessThan(0.01);
    expect(Math.abs(simple.volume() - fixture.volume)).toBeLessThan(0.01);
  } finally { g.delete?.(); m.delete?.(); again.delete?.(); simple.delete?.(); }
});
