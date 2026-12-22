// @vitest-environment happy-dom
// Encoder version 9: the format is version 8's, but a k.implicit surface's NORMAL now carries
// its field's normals (field-normals.js), so a goo forge's file changed and caches keyed on the
// version rebuild. The file must carry the field normals through the encoder's weld and
// quantization, not fall back to anything like the facet average.
import { describe, expect, test } from "vitest";
import { encodePreviewGlb, PREVIEW_ENCODER_VERSION } from "../src/framework/gltf/encode-preview.js";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import { bootManifoldKernel } from "../src/testing.js";
import { creasedNormals } from "../src/framework/geometry/creased-normals.js";

test("PREVIEW_ENCODER_VERSION is 9 (k.implicit surfaces shade from their field)", () => {
  expect(PREVIEW_ENCODER_VERSION).toBe(9);
});

// An ellipsoid: its true normal at p is (x/a², y/b², z/c²).
const R = [10, 6, 4];
const trueNormal = ([x, y, z]) => { const n = [x / R[0] ** 2, y / R[1] ** 2, z / R[2] ** 2], L = Math.hypot(...n); return n.map((c) => c / L); };
const errorsOf = ({ positions: P, normals: N }) => {
  const out = [];
  for (let v = 0; v < P.length / 3; v++) {
    const t = trueNormal([P[3 * v], P[3 * v + 1], P[3 * v + 2]]);
    const L = Math.hypot(N[3 * v], N[3 * v + 1], N[3 * v + 2]);
    const d = (N[3 * v] * t[0] + N[3 * v + 1] * t[1] + N[3 * v + 2] * t[2]) / L;
    out.push((Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI);
  }
  return out;
};
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;

describe("a goo forge's preview file", () => {
  test("carries the field normals", async () => {
    const k = await bootManifoldKernel();
    const solid = k.implicit({ root: { kind: "ellipsoid", r: R }, preview: 0.8 });
    const mesh = solid.toMesh();
    // the same mesh with the averaged normals creased-normals alone gives: what version 8 wrote
    const g = solid._m.getMesh();
    const policies = new Map([...new Set(g.runOriginalID)].map((id) => [id, k._shadingPolicy(id)]).filter(([, p]) => p));
    const averaged = { ...mesh, normals: creasedNormals(g, { policies }).normals };
    const decode = async (m) => (await decodePreviewGlb(await encodePreviewGlb({ meshes: [{ name: "body", ...m }] }))).meshes[0];
    const field = errorsOf(await decode(mesh)), avg = errorsOf(await decode(averaged));
    expect(field.length).toBeGreaterThan(1000);
    // Quantization costs a little; the field's normals still come through near-exact, several
    // times closer to the surface's than the average's.
    expect(Math.max(...field)).toBeLessThan(2);
    expect(mean(field)).toBeLessThan(mean(avg) / 3);
  }, 60_000);
});
