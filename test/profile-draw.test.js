// The profile drawer (oracle/profile-draw/): a profile sheet from measure(..., { profileSheets })
// drawn as a PNG an agent can look at, and the `inspect` job's `profileDrawings` option.
import { beforeAll, describe, expect, it } from "vitest";
import { PNG } from "pngjs";
import { bootManifoldKernel } from "../src/testing/manifold.js";
import { handle } from "../src/framework/jobs.js";
import { measure } from "../src/framework/oracle/measure.js";
import { pathProfile } from "../src/framework/geometry/polygon.js";
import { encodePng } from "../src/framework/oracle/profile-draw/png.js";
import { MAX_GRID_LINES, drawProfileSheets, gapLabel, gridStep } from "../src/framework/oracle/profile-draw/index.js";
import { glyphCells } from "../src/framework/oracle/profile-draw/font.js";
import { drawProfileSheets as fromEntry } from "../src/oracle.js";

const decode = (dataUrl) => PNG.sync.read(Buffer.from(dataUrl.split(",")[1], "base64"));
const px = (img, x, y) => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)];

const square = (x, y, w) => ({
  outer: { start: [x, y], segments: [{ to: [x + w, y] }, { to: [x + w, y + w] }, { to: [x, y + w] }, { to: [x, y] }] },
  holes: [],
});
const cornersOf = (x, y, w) => [[x, y], [x + w, y], [x + w, y + w], [x, y + w]];
const oneSquareSheet = {
  probe: "plate",
  shapes: [{ key: "plate", regions: [square(0, 0, 10)], corners: cornersOf(0, 0, 10) }],
  gaps: [], overlaps: [],
  bbox: { min: [0, 0], max: [10, 10] },
};
// Two 10 mm squares sharing a 4 x 10 mm strip, [6, 10] x [0, 10].
const overlapSheet = {
  probe: "arms",
  shapes: [
    { key: "a", regions: [square(0, 0, 10)], corners: cornersOf(0, 0, 10) },
    { key: "b", regions: [square(6, 0, 10)], corners: cornersOf(6, 0, 10) },
  ],
  gaps: [{ a: "a", b: "b", distance: 0, pa: [8, 5], pb: [8, 5], overlap: true }],
  overlaps: [{ a: "a", b: "b", regions: [{ outer: { start: [6, 0], segments: [{ to: [10, 0] }, { to: [10, 10] }, { to: [6, 10] }, { to: [6, 0] }] }, holes: [] }] }],
  bbox: { min: [0, 0], max: [16, 10] },
};

let kernel;
beforeAll(async () => { kernel = await bootManifoldKernel(); });

const partWith = (probes) => ({
  meta: { title: "t", units: "mm" }, parameters: [], defaults: {},
  parts: { a: { label: "A", views: { v: true }, build: (k) => k.box({ size: [1, 1, 1] }) } },
  views: { v: { label: "V" } },
  probes,
});
const sheetsOf = (probes) => measure(kernel, partWith(probes), undefined, {}, { profileSheets: true }).profileSheets;
// 900 degrees of Archimedean spiral, stroked 0.4 mm wide.
const spiral = (k) => k.shape2d(pathProfile([2, 0]).spiralTo([0, 0], { sweep: 900, pitch: 1.2 }).stroke(0.4));

describe("encodePng", () => {
  it("round-trips through pngjs", async () => {
    const rgba = new Uint8Array(4 * 4 * 4).fill(255); rgba.set([255, 0, 0, 255], 0);
    const img = PNG.sync.read(Buffer.from(await encodePng(rgba, 4, 4)));
    expect([img.width, img.height]).toEqual([4, 4]);
    expect(px(img, 0, 0)).toEqual([255, 0, 0]);
    expect(px(img, 3, 3)).toEqual([255, 255, 255]);
  });
  it("keeps alpha when a pixel is not opaque", async () => {
    const rgba = new Uint8Array(2 * 1 * 4).fill(255); rgba.set([0, 128, 255, 64], 4);
    const img = PNG.sync.read(Buffer.from(await encodePng(rgba, 2, 1)));
    expect([...img.data]).toEqual([255, 255, 255, 255, 0, 128, 255, 64]);
  });
});

describe("drawProfileSheets", () => {
  it("is the oracle entry's export", () => { expect(fromEntry).toBe(drawProfileSheets); });

  it("draws one 1024 px PNG per sheet, named by probe", async () => {
    const out = await drawProfileSheets([oneSquareSheet]);
    expect(out).toHaveLength(1);
    expect(out[0].probe).toBe("plate");
    expect(out[0].image.startsWith("data:image/png;base64,")).toBe(true);
    const img = decode(out[0].image);
    expect([img.width, img.height]).toEqual([1024, 1024]);
  });

  it("takes a size", async () => {
    const img = decode((await drawProfileSheets([oneSquareSheet], { size: 256 }))[0].image);
    expect([img.width, img.height]).toEqual([256, 256]);
  });

  it("tints the inside of a shape and leaves the outside white", async () => {
    const img = decode((await drawProfileSheets([oneSquareSheet]))[0].image);
    const inside = px(img, 530, 480); // clear of the grid lines, the dots and the labels
    expect(inside[2]).toBeGreaterThan(inside[0]);
    expect(px(img, 6, 6)).toEqual([255, 255, 255]);
  });

  it("paints an overlap red", async () => {
    const img = decode((await drawProfileSheets([overlapSheet]))[0].image);
    // The view fits [0,16] x [0,10] with a 6 % margin: scale 0.88 * 1024 / 16, centred.
    const s = (0.88 * 1024) / 16;
    const x = Math.round(512 + (8 - 8) * s) + 3, y = Math.round(512 - (5 - 5) * s) + 3;
    expect(px(img, x, y)).toEqual([220, 38, 38]);
  });

  it("draws a gap as a red line with its distance beside it", async () => {
    const gapSheet = {
      probe: "pair",
      shapes: [
        { key: "a", regions: [square(0, 0, 10)], corners: cornersOf(0, 0, 10) },
        { key: "b", regions: [square(14, 0, 10)], corners: cornersOf(14, 0, 10) },
      ],
      gaps: [{ a: "a", b: "b", distance: 4, pa: [10, 5], pb: [14, 5], overlap: false }],
      overlaps: [], bbox: { min: [0, 0], max: [24, 10] },
    };
    const img = decode((await drawProfileSheets([gapSheet]))[0].image);
    // The gap line runs along y = 5 mm, the image's middle row, from x = 10 to 14 mm.
    const s = (0.88 * 1024) / 24, x = Math.round(512 + (12 - 12) * s);
    expect(px(img, x, 512)).toEqual([220, 38, 38]);
    const plain = { ...gapSheet, gaps: [] };
    expect((await drawProfileSheets([plain]))[0].image).not.toBe((await drawProfileSheets([gapSheet]))[0].image);
  });

  it("captions pairs it could not measure", async () => {
    const plain = { ...overlapSheet, gaps: [], overlaps: [] };
    const withUnmeasured = { ...plain, unmeasured: [{ a: "a", b: "b" }] };
    const [a, b] = await Promise.all([drawProfileSheets([plain]), drawProfileSheets([withUnmeasured])]);
    expect(a[0].image).not.toBe(b[0].image);
  });

  it("captions shapes it did not draw, beside unmeasured pairs", async () => {
    const plain = { ...overlapSheet, gaps: [], overlaps: [] };
    const withDropped = { ...plain, dropped: ["c"] };
    const both = { ...withDropped, unmeasured: [{ a: "a", b: "b" }] };
    const onlyUnmeasured = { ...plain, unmeasured: [{ a: "a", b: "b" }] };
    const [a, b, c, d] = await Promise.all([plain, withDropped, both, onlyUnmeasured].map((sh) => drawProfileSheets([sh])));
    expect(b[0].image).not.toBe(a[0].image);
    expect(c[0].image).not.toBe(b[0].image);
    expect(c[0].image).not.toBe(d[0].image);
    // Both captions sit in the top margin, one under the other: the top rows of the
    // drawing with both differ from those with either alone.
    const rowsOf = (img, y0, y1) => Array.from({ length: y1 - y0 }, (_, i) => Array.from({ length: img.width }, (_, x) => px(img, x, y0 + i).join()).join("|"));
    const [ib, ic, id] = [b, c, d].map((o) => decode(o[0].image));
    expect(rowsOf(ic, 0, 30)).not.toEqual(rowsOf(ib, 0, 30));
    expect(rowsOf(ic, 0, 80)).not.toEqual(rowsOf(id, 0, 80));
  });

  it("is deterministic", async () => {
    const [a, b] = await Promise.all([drawProfileSheets([overlapSheet]), drawProfileSheets([overlapSheet])]);
    expect(a[0].image).toBe(b[0].image);
  });

  it("stays under 200,000 characters for a dense sheet", async () => {
    const sheets = sheetsOf({ coil: spiral });
    const out = await drawProfileSheets(sheets);
    expect(out[0].probe).toBe("coil");
    expect(out[0].image.length).toBeLessThan(200_000);
  });

  it("draws a sheet too dense for 200,000 characters smaller, rather than not at all", async () => {
    // Six tight 12-turn coils, 0.12 mm wide: at 1024 px the PNG runs past the cap.
    const coil = (k, i) => {
      const c = [(i % 3) * 9, Math.floor(i / 3) * 9];
      return k.shape2d(pathProfile([c[0] + 0.5, c[1]]).spiralTo(c, { sweep: 4320 + 60 * i, pitch: 0.3 }).stroke(0.12));
    };
    const sheets = sheetsOf({ coils: (k) => Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`c${i}`, coil(k, i)])) });
    const out = await drawProfileSheets(sheets);
    expect(out[0].image.length).toBeLessThan(200_000);
    const img = decode(out[0].image);
    expect(img.width).toBe(img.height);
    expect(img.width).toBeLessThan(1024);
    expect(img.width).toBeGreaterThanOrEqual(256);
  });

  it("returns [] for no sheets", async () => { expect(await drawProfileSheets([])).toEqual([]); });

  // A sheet's size never decides how much work its drawing does: the grid and every other
  // loop are bounded by the image, whatever the coordinates.
  const rectSheet = (x0, y0, x1, y1, probe = "big") => ({
    probe,
    shapes: [{ key: probe, regions: [{ outer: { start: [x0, y0], segments: [{ to: [x1, y0] }, { to: [x1, y1] }, { to: [x0, y1] }, { to: [x0, y0] }] }, holes: [] }], corners: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] }],
    gaps: [], overlaps: [],
    bbox: { min: [x0, y0], max: [x1, y1] },
  });
  it("keeps the grid within MAX_GRID_LINES lines for any finite span", () => {
    for (const span of [1e-6, 1, 1e3, 1e12, 1e15, 1e20, 1e300, Number.MAX_VALUE]) {
      const step = gridStep(span);
      expect(step, `span ${span}`).toBeGreaterThan(0);
      expect(span / step, `span ${span}`).toBeLessThanOrEqual(MAX_GRID_LINES);
    }
  });
  it("keeps the 1, 5, 10, 50 mm ladder", () => {
    expect([0.5, 40, 41, 200, 201, 400, 401, 2000, 2001, 4e4].map(gridStep)).toEqual([1, 1, 5, 5, 10, 10, 50, 50, 100, 1000]);
  });
  it("draws a 1e20 x 1 mm sheet at 1024 px quickly", async () => {
    const t0 = performance.now();
    const out = await drawProfileSheets([rectSheet(0, 0, 1e20, 1)]);
    expect(performance.now() - t0).toBeLessThan(500);
    expect(decode(out[0].image).width).toBe(1024);
  });
  it("draws a tiny sheet far from the origin", async () => {
    // At x = 1e20 one millimetre is below a double's resolution there: a grid loop that
    // counted by adding a step would never finish.
    const out = await drawProfileSheets([rectSheet(1e20, 0, 1e20, 1)]);
    expect(decode(out[0].image).width).toBe(1024);
  });
  it("leaves out a sheet whose bounds are not finite", async () => {
    const bad = rectSheet(0, 0, 1, 1, "bad");
    bad.bbox = { min: [0, 0], max: [Infinity, 1] };
    const spanOverflow = rectSheet(-1.5e308, 0, 1.5e308, 1, "huge");
    const out = await drawProfileSheets([bad, oneSquareSheet, spanOverflow]);
    expect(out.map((d) => d.probe)).toEqual(["plate"]);
  });

  it("names each gap's pair when the sheet has more than two shapes", () => {
    const g = { a: "spring_left", b: "b", distance: 0.3, overlap: false };
    expect(gapLabel(g, 2)).toBe("0.30 mm");
    expect(gapLabel(g, 3)).toBe("spring_l-b 0.30 mm");
  });

  it("prints a gap too small for two decimals as <0.01 mm, and a touch as 0.00 mm", () => {
    expect(gapLabel({ a: "a", b: "b", distance: 0.004, overlap: false }, 2)).toBe("<0.01 mm");
    expect(gapLabel({ a: "a", b: "b", distance: 0.0001, overlap: false }, 3)).toBe("a-b <0.01 mm");
    expect(gapLabel({ a: "a", b: "b", distance: 0.005, overlap: false }, 2)).toBe("0.01 mm");
    expect(gapLabel({ a: "a", b: "b", distance: 0, overlap: false }, 2)).toBe("0.00 mm");
  });

  it("has a glyph for every letter, digit and mark a gap label can carry", () => {
    for (const ch of "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-<.") {
      expect(glyphCells(ch).length, `no glyph for ${ch}`).toBeGreaterThan(0);
    }
  });

  it("keeps a neighbour's outline visible where it passes close to a corner", async () => {
    // b's left edge runs 0.07 mm (about 3 px) right of a's corner at (10, 10): inside the
    // white ring around a's corner dot (8 px across), outside the dot itself (4 px).
    const sheet = {
      probe: "near",
      shapes: [
        { key: "a", regions: [square(0, 0, 10)], corners: cornersOf(0, 0, 10) },
        { key: "b", regions: [square(10.07, 5, 10)], corners: cornersOf(10.07, 5, 10) },
      ],
      gaps: [], overlaps: [], bbox: { min: [0, 0], max: [20.07, 15] },
    };
    const img = decode((await drawProfileSheets([sheet]))[0].image);
    const s = (0.88 * 1024) / 20.07, cx = 20.07 / 2, cy = 7.5;
    const X = Math.round(512 + (10.07 - cx) * s), Y = Math.round(512 - (10 - cy) * s);
    // b's outline colour, #d97706, somewhere across its line on a's corner row — not the
    // white of a's corner ring
    const off = (x) => { const [R, G, B] = px(img, x, Y); return Math.abs(R - 217) + Math.abs(G - 119) + Math.abs(B - 6); };
    expect(Math.min(off(X - 1), off(X), off(X + 1))).toBeLessThan(40);
  });
});

describe("inspect job profileDrawings", () => {
  const part = partWith({ plate: (k) => k.shape2d([[0, 0], [10, 0], [10, 10], [0, 10]]) });
  const run = async (extra) => {
    const posts = [];
    await handle(kernel, part, { type: "inspect", view: "v", params: {}, ...extra }, (m) => posts.push(m));
    const report = posts.find((m) => m.type === "report");
    expect(report, JSON.stringify(posts.find((m) => m.type === "error"))).toBeTruthy();
    return report;
  };

  it("draws the profile probes and never ships the raw sheets", async () => {
    const r = await run({ profileDrawings: true });
    expect(r.measure.profileDrawings.map((d) => d.probe)).toEqual(["plate"]);
    expect(r.measure.profileDrawings[0].image.startsWith("data:image/png;base64,")).toBe(true);
    expect(r.measure.profileDrawingsSkipped).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("profileSheets");
  });

  it("adds neither key without the option", async () => {
    const r = await run({});
    expect(r.measure).not.toHaveProperty("profileDrawings");
    expect(r.measure).not.toHaveProperty("profileDrawingsSkipped");
    expect(JSON.stringify(r)).not.toContain("profileSheets");
  });
});
