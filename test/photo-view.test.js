// pointInView and photoView: a part drawn from a photo's camera, and the point of the part
// under a spot on one of its renders.
import { PNG } from "pngjs";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { projectPoint } from "../src/framework/geometry/photo-camera.js";
import { LOADERS } from "../src/framework/job-errors.js";
import { photoView, pointInView, viewSubpartList } from "../src/framework/oracle/photo-view.js";
import { encodePng } from "../src/framework/oracle/profile-draw/png.js";
import { renderStyled } from "../src/framework/softrender/index.js";
import { CANONICAL_VIEWS } from "../src/framework/view-angles.js";
import { bootManifoldKernel } from "../src/testing.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const box = (kernel, [x, y, z], [w, d, h]) => kernel.box({ min: [x, y, z], max: [x + w, y + d, z + h] });

// An L: 40 wide (x), 30 deep (y), 30 high, with the front half cut down to 12.
const block = (kernel, size) => box(kernel, [0, 0, 0], [size, 30, 12]).union(box(kernel, [0, 15, 0], [size, 15, 30]));
const CUBE = [46, -5, 35]; // the low corner of a 1 mm marker
const part = {
  meta: { title: "L block" },
  parameters: [{ title: "Size", params: [{ key: "size", type: "slider", min: 30, max: 60, step: 1, label: "Size" }] }],
  defaults: { size: 40 },
  views: { assembly: { label: "Assembly" }, bare: { label: "Bare" } },
  parts: {
    block: { views: ["assembly", "bare"], build: (kernel, p) => block(kernel, p.size) },
    marker: { views: ["assembly"], display: { color: 0xff0000 }, build: (kernel) => box(kernel, CUBE, [1, 1, 1]) },
  },
};

const FRONT_CAMERA = { from: [130, -190, 120], at: [20, 15, 12], up: [0, 0, 1], fov: 28, aspect: 1.25 };
const PHOTO = { width: 1000, height: 800 };
// Corners on the two front faces and the treads, so all of them face the camera above.
const FACING = [[2, 0, 2], [38, 0, 2], [2, 0, 11], [38, 0, 10], [20, 0, 6], [4, 15, 28], [36, 15, 29], [20, 15, 20], [10, 7, 12], [30, 22, 30]];
const pairsFrom = (camera, points) => points.map((point) => ({ photo: projectPoint(camera, point), point }));
const align = (pairs, more) => ({ ...PHOTO, maxEdge: 200, pairs, ...more });

const decode = (url) => {
  expect(url.startsWith("data:image/png;base64,")).toBe(true);
  return PNG.sync.read(Buffer.from(url.slice(22), "base64"));
};
const apart = (a, b) => Math.hypot(...a.map((c, i) => c - b[i]));
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([key]) => !keys.includes(key)));

describe("pointInView", () => {
  let subparts;
  // Far enough out that the block hides it from no side.
  const OUT = [75, -5, 60];
  const spread = { ...part, parts: { ...part.parts, marker: { ...part.parts.marker, build: (kernel) => box(kernel, OUT, [1, 1, 1]) } } };
  beforeAll(async () => { subparts = await viewSubpartList(k, spread, "assembly"); });

  test.each(CANONICAL_VIEWS)("a spot picked on the %s render lies under that spot", (view) => {
    for (const [W, H] of [[600, 600], [800, 500]]) {
      const { rgba } = renderStyled(subparts, { view, size: [W, H], supersample: 1, edges: false });
      let n = 0, sx = 0, sy = 0;
      for (let i = 0; i < W * H; i++) {
        if (rgba[4 * i] > 2 * rgba[4 * i + 2] && rgba[4 * i] > 60) { n++; sx += i % W; sy += Math.floor(i / W); }
      }
      expect(n).toBeGreaterThan(20);
      const hit = pointInView({ subparts, view, at: [(sx / n + 0.5) / W, (sy / n + 0.5) / H], aspect: W / H });
      hit.forEach((c, i) => {
        expect(c).toBeGreaterThan(OUT[i] - 0.01);
        expect(c).toBeLessThan(OUT[i] + 1.01);
      });
    }
  });

  test("a spot on the background is null", () => {
    expect(pointInView({ subparts, view: "front", at: [0.01, 0.01] })).toBeNull();
    expect(pointInView({ subparts: [], view: "front", at: [0.5, 0.5] })).toBeNull();
  });

  test("a sub-part that is not drawn is not hit, and still counts in the framing", () => {
    const { mesh } = subparts[0];
    const inFront = { name: "ghost", mesh: { ...mesh, positions: mesh.positions.map((c, i) => (i % 3 === 1 ? c - 10 : c)) } };
    const y = (ghost) => pointInView({ subparts: [subparts[0], { ...inFront, ...ghost }], view: "front", at: [0.4, 0.65] })[1];
    expect(y({})).toBeCloseTo(-10, 3);
    expect(y({ opacity: 0 })).toBeCloseTo(0, 3);
    expect(y({ display: { opacity: 0 } })).toBeCloseTo(0, 3);
    const highUp = { ...inFront, opacity: 0, mesh: { ...mesh, positions: mesh.positions.map((c, i) => (i % 3 === 2 ? c + 100 : c)) } };
    expect(pointInView({ subparts: [subparts[0], highUp], view: "front", at: [0.5, 0.5] })).toBeNull();
  });

  test("a view that is not one of the seven throws", () => {
    for (const view of ["sideways", "constructor", undefined]) {
      expect(() => pointInView({ subparts, view, at: [0.5, 0.5] })).toThrow(/pointInView: view must be one of iso, front/);
    }
  });
});

describe("photoView, aligning a photo", () => {
  test("it answers the camera, the misses, both ends of each pair and the picture", async () => {
    const pairs = pairsFrom(FRONT_CAMERA, FACING);
    const got = await photoView(k, part, align(pairs));
    expect(got).toEqual({ ok: true, view: "assembly", camera: expect.any(Object), misses: expect.any(Array), ends: expect.any(Array), image: expect.any(String), marked: [] });
    expect(Math.max(...got.misses)).toBeLessThan(0.001);
    expect(apart(got.camera.from, FRONT_CAMERA.from)).toBeLessThan(2);
    expect(got.ends).toHaveLength(pairs.length);
    got.ends.forEach(({ photo, model }, i) => {
      expect(photo).toEqual(pairs[i].photo);
      expect(model).toEqual(projectPoint(got.camera, pairs[i].point));
    });
    const picture = decode(got.image);
    expect([picture.width, picture.height]).toEqual([200, 160]);
    expect(picture.data[3]).toBe(0);
    const alphaAt = ([u, v]) => picture.data[4 * (Math.floor(v * 160) * 200 + Math.floor(u * 200)) + 3];
    expect(alphaAt(projectPoint(got.camera, [20, 0, 6]))).toBe(255);
  });

  test("the picture is never larger than the photo, and 1024 at most by default", async () => {
    const pairs = pairsFrom(FRONT_CAMERA, FACING);
    const small = decode((await photoView(k, part, { pairs, width: 100, height: 80 })).image);
    expect([small.width, small.height]).toEqual([100, 80]);
    const large = decode((await photoView(k, part, { pairs, width: 5000, height: 4000 })).image);
    expect([large.width, large.height]).toEqual([1024, 819]);
  });

  const SPOTS = [
    ["front", [0.12, 0.8]], ["front", [0.68, 0.78]], ["front", [0.3, 0.7]], ["front", [0.6, 0.5]], ["front", [0.2, 0.45]],
    ["top", [0.2, 0.55]], ["top", [0.65, 0.33]], ["front", [0.7, 0.42]],
  ];
  const spotPairs = async () => {
    const subparts = await viewSubpartList(k, part, "assembly");
    return SPOTS.map(([view, at]) => {
      const point = pointInView({ subparts, view, at });
      return { photo: projectPoint(FRONT_CAMERA, point), view, at, point };
    });
  };

  test("align from render spots and from points gives the same camera", async () => {
    const all = await spotPairs();
    const spots = await photoView(k, part, align(all.map((p) => without(p, "point"))));
    const points = await photoView(k, part, align(all.map((p) => without(p, "view", "at"))));
    expect(spots.ok && points.ok).toBe(true);
    expect(apart(spots.camera.from, points.camera.from)).toBeLessThan(0.5);
    expect(apart(spots.camera.at, points.camera.at)).toBeLessThan(0.5);
    expect(spots.image).toBe(points.image);
  });

  test("each angle used comes back once, with its marks numbered from 1", async () => {
    const all = await spotPairs();
    const pairs = all.map((p, i) => (i === 0 ? without(p, "view", "at") : without(p, "point")));
    const { marked } = await photoView(k, part, align(pairs));
    expect(marked.map((m) => m.angle)).toEqual(["front", "top"]);
    expect(marked[0].marks).toEqual([1, 2, 3, 4, 7].map((i) => ({ pair: i + 1, at: SPOTS[i][1] })));
    expect(marked[1].marks).toEqual([5, 6].map((i) => ({ pair: i + 1, at: SPOTS[i][1] })));
    const picture = decode(marked[0].image);
    expect([picture.width, picture.height, picture.data[3]]).toEqual([1024, 1024, 255]);
  });

  test("a render spot that misses names its pair", async () => {
    const pairs = (await spotPairs()).map((p) => without(p, "point"));
    pairs[3] = { ...pairs[3], at: [0.01, 0.01] };
    expect(await photoView(k, part, align(pairs))).toEqual({ ok: false, error: expect.stringMatching(/background.*pair 4 \(front\)\. Move/) });
    pairs[5] = { ...pairs[5], at: [0.99, 0.01] };
    expect((await photoView(k, part, align(pairs))).error).toMatch(/pair 4 \(front\), pair 6 \(top\)\./);
  });

  test("live params are never read", async () => {
    const seen = [];
    const spied = { ...part, parts: { block: { ...part.parts.block, build: (kernel, p) => { seen.push(p.size); return block(kernel, p.size); } } } };
    const got = await photoView(k, spied, align(pairsFrom(FRONT_CAMERA, FACING), { params: { size: 60 } }));
    expect(got.ok).toBe(true);
    expect(seen).toEqual([40]);
  });

  test("a named view is drawn, and an unknown one lists the views", async () => {
    const pairs = pairsFrom(FRONT_CAMERA, FACING);
    expect((await photoView(k, part, align(pairs, { view: "bare" }))).view).toBe("bare");
    for (const view of ["sheet", "constructor"]) {
      expect(await photoView(k, part, align(pairs, { view }))).toEqual({ ok: false, error: expect.stringMatching(new RegExp(`"${view}".*"assembly", "bare"`)) });
    }
  });

  test("a camera on the far side is refused", async () => {
    // eight spots on the front of the block, projected through a camera placed behind it
    const behind = { ...FRONT_CAMERA, from: [-60, 220, 110] };
    const fromBehind = align(pairsFrom(behind, FACING.slice(0, 8)));
    expect(await photoView(k, part, fromBehind)).toEqual({ ok: false, error: expect.stringMatching(/far side/) });
  });

  // The middle of each hole's axis: inside the block's thickness, so the block is in front of
  // it from any angle but straight down the hole.
  const drilled = {
    ...part,
    parts: { block: { views: ["assembly", "bare"], build: (kernel, p) => HOLES.reduce(
      (solid, [x, y, z]) => solid.cut(kernel.cylinder({ d: 3, h: 60 }).translate([x, y, z - 30])), block(kernel, p.size)) } },
  };
  const HOLES = [[6, 7, 6], [15, 7, 6], [25, 7, 6], [34, 7, 6], [6, 23, 15], [15, 23, 15], [25, 23, 15], [34, 23, 15]];

  test("hole centres inside the part are a sound alignment", async () => {
    const got = await photoView(k, drilled, align(pairsFrom(FRONT_CAMERA, HOLES)));
    expect(got).toMatchObject({ ok: true });
    expect(Math.max(...got.misses)).toBeLessThan(0.001);
  });

  test("hole centres do not hide a camera on the far side", async () => {
    const behind = { ...FRONT_CAMERA, from: [-60, 220, 110] };
    const pairs = pairsFrom(behind, [...HOLES.slice(0, 5), ...FACING.slice(0, 5)]);
    expect((await photoView(k, drilled, align(pairs))).error).toMatch(/far side/);
  });

  test("a field given as null counts as left out", async () => {
    const pairs = pairsFrom(FRONT_CAMERA, FACING);
    const spots = (await spotPairs()).map((p) => without(p, "point"));
    const nulls = { name: null, view: null, fov: null, maxEdge: null };
    const size = { ...PHOTO, width: 200, height: 160 };
    expect(await photoView(k, part, { ...size, ...nulls, pairs: pairs.map((p) => ({ ...p, view: null, at: null })) }))
      .toEqual(await photoView(k, part, { ...size, pairs }));
    expect(await photoView(k, part, { ...size, pairs: spots.map((p) => ({ ...p, point: null })) }))
      .toEqual(await photoView(k, part, { ...size, pairs: spots }));
  });

  test("what the solver refuses is refused in its words", async () => {
    const line = pairsFrom(FRONT_CAMERA, [0, 5, 10, 15, 20, 25].map((x) => [x, 0, 12]));
    expect(await photoView(k, part, align(line))).toEqual({ ok: false, error: expect.stringMatching(/all on one line/) });
  });

  test("a bad request is refused before anything is built", async () => {
    const build = vi.fn();
    const unbuilt = { ...part, parts: { block: { ...part.parts.block, build } } };
    const good = pairsFrom(FRONT_CAMERA, FACING);
    const second = (pair) => good.map((p, i) => (i === 1 ? pair : p));
    const { photo, point } = good[1];
    const cases = [
      [null, /pairs/], [{}, /pairs/], [align("no"), /pairs/], [{ ...align(null), name: null }, /pairs/],
      [align(good, { name: "side" }), /either name.*or pairs.*not both/],
      [align(good.slice(0, 5)), /6 to 24 pairs.*got 5/], [align(Array.from({ length: 25 }, (_, i) => good[i % 10])), /6 to 24 pairs.*got 25/],
      [align(second(null)), /pair 2\b/], [align(second({ photo })), /pair 2\b/], [align(second({ photo, point, view: "front", at: [0.5, 0.5] })), /pair 2\b.*not both/],
      [align(second({ photo, point: [0, NaN, 1] })), /pair 2\b.*point/], [align(second({ photo: [0.5, 1.2], point })), /pair 2\b.*photo/],
      [align(second({ photo, view: "sideways", at: [0.5, 0.5] })), /pair 2\b.*iso, front/], [align(second({ photo, view: "front", at: [0.5, -1] })), /pair 2\b.*at/],
      [align(good, { width: 0 }), /width.*8192/], [align(good, { height: 8193 }), /height.*8192/], [align(good, { width: NaN }), /width/], [align(good, { width: null }), /width/],
      [align(good, { maxEdge: 0 }), /maxEdge.*2048/], [align(good, { maxEdge: 1e6 }), /maxEdge.*2048/], [align(good, { fov: 500 }), /fov/],
    ];
    for (const [request, error] of cases) expect(await photoView(k, unbuilt, request)).toEqual({ ok: false, error: expect.stringMatching(error) });
    expect(build).not.toHaveBeenCalled();
  });
});

describe("photoView, a saved photo", () => {
  const saved = { ...part, photos: {
    side: { ref: "photo-1", view: "bare", camera: FRONT_CAMERA, lines: { rim: [[0.1, 0.2], [0.3, 0.4]] } },
    plain: { ref: "photo-2", camera: { ...FRONT_CAMERA, aspect: 0.5 } },
  } };
  const box200 = { maxWidth: 200, maxHeight: 200 };

  test("a saved photo draws its own view, not the default one", async () => {
    const got = await photoView(k, saved, { name: "side", ...box200 });
    const { rgba } = renderStyled(await viewSubpartList(k, part, "bare"), { view: { camera: FRONT_CAMERA }, size: [200, 160], background: "transparent" });
    const image = `data:image/png;base64,${Buffer.from(await encodePng(rgba, 200, 160)).toString("base64")}`;
    expect(got).toEqual({ ok: true, name: "side", ref: "photo-1", view: "bare", camera: FRONT_CAMERA, lines: saved.photos.side.lines, image });
  });

  test("the picture fits the box in the camera's shape", async () => {
    const got = await photoView(k, saved, { name: "plain", maxWidth: 300, maxHeight: 200 });
    expect(got).toMatchObject({ ok: true, view: "assembly", lines: {} });
    const picture = decode(got.image);
    expect([picture.width, picture.height]).toEqual([100, 200]);
  });

  test("the fields of the other kind of request may be null", async () => {
    const request = { name: "side", ...box200 };
    expect(await photoView(k, saved, { ...request, pairs: null, view: null, fov: null })).toEqual(await photoView(k, saved, request));
  });

  test("an unknown name lists the names that exist", async () => {
    expect(await photoView(k, saved, { name: "back", ...box200 })).toEqual({ ok: false, error: expect.stringMatching(/"back".*"side", "plain"/) });
  });

  test("a size out of range is refused", async () => {
    for (const size of [{}, { maxWidth: 0, maxHeight: 200 }, { maxWidth: 200, maxHeight: 4000 }]) {
      expect(await photoView(k, saved, { name: "side", ...size })).toEqual({ ok: false, error: expect.stringMatching(/max(Width|Height).*2048/) });
    }
  });
});

describe("photoView, when the build fails", () => {
  const failing = (error) => ({ ...part, parts: { block: { ...part.parts.block, build: () => { throw error; } } } });
  const request = () => align(pairsFrom(FRONT_CAMERA, FACING));

  test("a build that throws answers ok:false with its message", async () => {
    expect(await photoView(k, failing(new Error("the wall is too thin")), request())).toEqual({ ok: false, error: expect.stringMatching(/the wall is too thin/) });
    expect(await photoView(k, failing(154591824), request())).toEqual({ ok: false, error: expect.stringMatching(/geometry kernel/) });
  });

  test("a view with nothing in it is refused", async () => {
    const empty = { ...part, parts: { block: { ...part.parts.block, enabled: () => false } } };
    expect(await photoView(k, empty, request())).toEqual({ ok: false, error: expect.stringMatching(/"assembly".*nothing to draw/) });
  });

  test("what the job loop answers itself is thrown on", async () => {
    expect(Object.keys(LOADERS)).toEqual(["NEEDS_FULL_CORE", "NEEDS_MESH_FIELD"]);
    const coded = ["NEEDS_OCCT", "NEEDS_IMPORT_MESH", ...Object.keys(LOADERS)].map((code) => Object.assign(new Error(code), { code }));
    for (const error of [...coded, new WebAssembly.RuntimeError("unreachable")]) {
      await expect(photoView(k, failing(error), request())).rejects.toBe(error);
    }
  });

  test("the build is freed on every path", async () => {
    const cleanup = vi.fn(k.cleanup);
    const counted = { ...k, cleanup };
    await photoView(counted, part, request());
    expect(cleanup).toHaveBeenCalledTimes(1);
    await photoView(counted, failing(new Error("no")), request());
    expect(cleanup).toHaveBeenCalledTimes(2);
    // a trap can leave a kernel that cannot even clean up: the trap is what the caller must see
    const trap = new WebAssembly.RuntimeError("unreachable");
    await expect(photoView({ ...k, cleanup: () => { throw new Error("corrupt"); } }, failing(trap), request())).rejects.toBe(trap);
  });
});
