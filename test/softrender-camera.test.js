// Drawing from a photo's camera (view: { camera }) and on a clear background. A host lays
// the picture over the photo, so where it lands and what its edge pixels hold are the contract.
import { createHash } from "node:crypto";
import { describe, expect, test } from "vitest";
import { renderStyled } from "../src/framework/softrender/index.js";
import { projectPoint } from "../src/framework/geometry/photo-camera.js";
import { RENDER_STYLES, srgbHexToLinear } from "../src/framework/renderStyles.js";

// A box in the part's frame, flat per-face normals, with its 12 edges.
function box([cx, cy, cz], [sx, sy, sz]) {
  const positions = [], normals = [], indices = [], edges = [];
  const at = (s) => [cx + (s[0] * sx) / 2, cy + (s[1] * sy) / 2, cz + (s[2] * sz) / 2];
  for (let axis = 0; axis < 3; axis++) for (const side of [-1, 1]) {
    const corner = (a, b) => { const s = []; s[axis] = side; s[(axis + 1) % 3] = a; s[(axis + 2) % 3] = b; return at(s); };
    const n = [0, 0, 0]; n[axis] = side;
    const first = positions.length / 3;
    for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { positions.push(...corner(a, b)); normals.push(...n); }
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  }
  for (let axis = 0; axis < 3; axis++) for (const a of [-1, 1]) for (const b of [-1, 1]) {
    for (const end of [-1, 1]) { const s = []; s[axis] = end; s[(axis + 1) % 3] = a; s[(axis + 2) % 3] = b; edges.push(...at(s)); }
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices), edges: new Float32Array(edges) };
}
const pixel = (img, x, y) => [...img.rgba.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)];
const alphas = (img) => img.rgba.filter((_, i) => i % 4 === 3);
const sha = (img) => createHash("sha256").update(img.rgba).digest("hex");

const SIZE = [400, 500];
const camera = { from: [60, -140, 90], at: [4, -3, 12], up: [0.1, 0, 1], fov: 38, aspect: 400 / 500 };
const clear = (subparts, opts = {}) => renderStyled(subparts, { view: { camera }, size: SIZE, background: "transparent", ...opts });

const SCENE = [
  { name: "body", mesh: box([0, 0, 10], [40, 30, 20]) },
  { name: "knob", mesh: box([12.3, -4.1, 24.7], [9, 11, 9.4]), display: { color: 0xcc5522 }, opacity: 0.6 },
];

describe("without the new options", () => {
  // Recorded before `camera` and `background` existed.
  test.each([
    ["cad", "iso", "67720455d7dd1c4333043043f5eed9ec8ffcb3d355b9ddc771cbdd46fed13639"],
    ["cad", "front", "17a810394de70126417f3e9e12b4d2fa985a2f7eba295890eb744b52f2961abc"],
    ["thumbnail", "iso", "140bcc098bc1fdcd18e688204ff6c509f52e6ccb5d6c810164277fa36220c840"],
  ])("the bytes are unchanged: %s %s", (style, view, hash) => {
    expect(sha(renderStyled(SCENE, { view, style, size: [160, 120] }))).toBe(hash);
  });
});

describe("from a camera", () => {
  // Alpha-weighted, so partly covered pixels count for what they cover.
  const centreOfPixels = (img) => {
    let sum = 0, x = 0, y = 0;
    for (let j = 0; j < img.height; j++) for (let i = 0; i < img.width; i++) {
      const a = img.rgba[(j * img.width + i) * 4 + 3];
      sum += a; x += a * (i + 0.5); y += a * (j + 0.5);
    }
    return sum ? [x / sum, y / sum] : null;
  };

  test.each([
    [[4, -3, 12]], [[-25, 10, 0]], [[30, -20, 5]], [[-5, 5, 50]], [[20, 40, -20]],
  ])("the picture agrees with projectPoint: a 1 mm cube at %j", (place) => {
    const centre = centreOfPixels(clear([{ name: "a", mesh: box(place, [1, 1, 1]) }], { edges: false }));
    const [u, v] = projectPoint(camera, place);
    expect(Math.abs(centre[0] - u * SIZE[0])).toBeLessThan(1);
    expect(Math.abs(centre[1] - v * SIZE[1])).toBeLessThan(1);
  });

  test("a second sub-part does not reframe the picture", () => {
    const near = { name: "a", mesh: box([4, -3, 12], [10, 10, 10]) };
    const outOfFrame = { name: "b", mesh: box([0, 900, 0], [10, 10, 10]), opacity: 0 };
    expect(sha(clear([near, outOfFrame], { edges: false }))).toBe(sha(clear([near], { edges: false })));
  });

  test("the length of `up` does not matter", () => {
    const at = (k) => sha(clear(SCENE, { view: { camera: { ...camera, up: camera.up.map((c) => c * k) } }, edges: false }));
    expect(at(1e-10)).toBe(at(1));
  });

  test("without a background asked for, the picture is opaque", () => {
    const img = renderStyled(SCENE, { view: { camera }, size: SIZE });
    expect(new Set(alphas(img))).toEqual(new Set([255]));
  });

  test("a camera that cannot be real throws, saying what is wrong", () => {
    const draw = (cam) => () => renderStyled(SCENE, { view: { camera: cam }, size: [8, 8] });
    expect(draw({ ...camera, fov: 0 })).toThrow(/renderStyled: the camera's fov/);
    expect(draw({ ...camera, at: camera.from })).toThrow(/renderStyled: the camera's from and at/);
    expect(draw(undefined)).toThrow(/renderStyled: the camera must be an object/);
  });

  test("a model outside the frame leaves the picture empty, borders included", () => {
    for (const place of [[-300, 0, 10], [300, 0, 10], [0, 0, 400], [0, 0, -400], [100, -400, 90]]) {
      const img = clear([{ name: "a", mesh: box(place, [20, 20, 20]) }]);
      expect(new Set(alphas(img)), `at ${place}`).toEqual(new Set([0]));
    }
  });

  test("a camera inside the model, on its face or a hair from an edge still answers", () => {
    const block = box([0, 0, 0], [20, 20, 20]);
    for (const from of [[1, 2, 3], [10, 0, 0], [10, -10, 10], [10.0011, -10.0011, 3]]) {
      const img = clear([{ name: "a", mesh: block }], { view: { camera: { ...camera, from, at: [0, 0, 0.5] } }, size: [80, 100] });
      expect(img.rgba.length).toBe(80 * 100 * 4);
    }
    // Long edges that start just in front of the lens: hundreds of millions of pixels each.
    const mesh = { ...box([0, 0, 0], [1, 1, 1]), edges: new Float32Array(Array.from({ length: 40 }, (_, i) => [500, 0.0011, i, 50, 100, 0]).flat()) };
    const start = performance.now();
    clear([{ name: "a", mesh }], { view: { camera: { ...camera, from: [0, 0, 0], at: [0, 1, 0] } }, size: [80, 100] });
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe("on a clear background", () => {
  test("alpha is 0 off the model and 255 inside it", () => {
    const img = clear([{ name: "a", mesh: box([4, -3, 12], [30, 30, 30]) }]);
    expect(pixel(img, 0, 0)).toEqual([0, 0, 0, 0]);
    expect(pixel(img, 399, 499)).toEqual([0, 0, 0, 0]);
    expect(pixel(img, 200, 250)[3]).toBe(255);
    expect(alphas(img).some((a) => a > 0 && a < 255)).toBe(true);
  });

  test("a partly covered pixel holds the model's own colour, no background in it", () => {
    // Seen square on, the front face has one normal, so its colour barely changes across it.
    const flat = { view: { camera: { from: [0, -100, 0], at: [0, 0, 0], up: [0, 0.3, 1], fov: 20, aspect: 1 } }, size: [101, 101], edges: false };
    const img = clear([{ name: "a", mesh: box([0.13, 0, 0.07], [20, 1, 20]), display: { color: 0x202020 } }], flat);
    const inside = pixel(img, 50, 50);
    let partial = 0;
    for (let i = 0; i < img.rgba.length; i += 4) {
      const a = img.rgba[i + 3];
      if (a === 0 || a === 255) continue;
      partial++;
      for (let c = 0; c < 3; c++) expect(Math.abs(img.rgba[i + c] - inside[c])).toBeLessThan(12);
    }
    expect(partial).toBeGreaterThan(50);
  });

  test.each(["cad", "thumbnail"])("laid over the style's background it is the opaque picture: %s", (style) => {
    // Edge lines and faded sub-parts included. The thumbnail's own shadow is off in both.
    const look = { ...structuredClone(RENDER_STYLES[style]), shadow: null };
    const over = clear(SCENE, { style: look });
    const opaque = renderStyled(SCENE, { view: { camera }, size: SIZE, style: look });
    const bg = srgbHexToLinear(look.background);
    const linear = (byte) => srgbHexToLinear(byte)[2];
    const encode = (l) => 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
    let worst = 0;
    for (let i = 0; i < over.rgba.length; i += 4) {
      const a = over.rgba[i + 3] / 255;
      for (let c = 0; c < 3; c++) {
        worst = Math.max(worst, Math.abs(encode(linear(over.rgba[i + c]) * a + bg[c] * (1 - a)) - opaque.rgba[i + c]));
      }
    }
    expect(worst).toBeLessThan(4);
  });

  test("the thumbnail's contact shadow is left out", () => {
    const part = [{ name: "a", mesh: box([4, -3, 12], [30, 30, 30]) }];
    const noShadow = { ...structuredClone(RENDER_STYLES.thumbnail), shadow: null };
    expect(sha(clear(part, { style: "thumbnail", edges: false }))).toBe(sha(clear(part, { style: noShadow, edges: false })));
  });

  test("a canonical angle can be drawn on it too, and any other background is refused", () => {
    const img = renderStyled(SCENE, { view: "iso", size: [64, 64], background: "transparent" });
    expect(pixel(img, 0, 0)[3]).toBe(0);
    expect(pixel(img, 32, 32)[3]).toBe(255);
    expect(() => renderStyled(SCENE, { background: "clear" })).toThrow(/renderStyled: background/);
  });
});
