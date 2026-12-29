// The `photos` block: the camera each photo was taken with, and the lines traced on it.
import { beforeAll, describe, expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { bootManifoldKernel } from "../src/testing.js";
import { buildView } from "../src/oracle.js";
import { photoProblems, readPhoto } from "../src/framework/photos.js";

const camera = { from: [0, -200, 40], at: [0, 0, 20], up: [0, 0, 1], fov: 28, aspect: 0.91 };
const bust = { ref: "a3f2c1d9", view: "assembled", camera, lines: { fringe: [[0.41, 0.22], [0.5, 0.25]] } };

const plain = {
  meta: { title: "Photo part", units: "mm" },
  parameters: [],
  defaults: {},
  parts: {
    head: { label: "Head", views: { print: true, assembled: true }, build: (k) => k.box({ size: [20, 20, 40] }) },
    stand: { label: "Stand", views: { assembled: true }, build: (k) => k.cylinder({ r: 15, h: 5 }) },
  },
  // the default view is the one with the most pieces, not the first
  views: { print: { label: "Print" }, assembled: { label: "Assembled" } },
};
const withPhotos = (photos) => ({ ...plain, photos });
const withBust = (change) => withPhotos({ bust: { ...bust, ...change } });
const withCamera = (change) => withBust({ camera: { ...camera, ...change } });
const without = (key) => { const { [key]: _, ...rest } = bust; return withPhotos({ bust: rest }); };

const photoFindings = (part) => {
  const r = lintPart(part);
  return [...r.errors, ...r.warnings, ...r.notes].filter((f) => f.rule === "photo-bad-declaration" || f.rule === "internal-rule-error");
};

test("a good block lints clean, with or without the optional fields", () => {
  for (const part of [plain, withPhotos({}), withPhotos({ bust }), without("view"), without("lines")]) {
    const { errors, warnings, notes } = lintPart(part);
    expect([...errors, ...warnings, ...notes]).toEqual([]);
  }
});

const throwing = Object.defineProperty({}, "ref", { enumerable: true, get() { throw new Error("boom"); } });

const BAD = [
  ["a name outside the allowed characters", withPhotos({ "Bust!": bust }), "Bust!", 'photos["Bust!"]', "a-z"],
  ["a name over 32 characters", withPhotos({ ["a".repeat(33)]: bust }), "a".repeat(33), `photos.${"a".repeat(33)}`, "32"],
  ["an entry that is a string", withPhotos({ bust: "a3f2c1d9" }), "bust", "photos.bust", "object"],
  ["an entry that is null", withPhotos({ bust: null }), "bust", "photos.bust", "object"],
  ["an entry that throws when read", withPhotos({ bust: throwing }), "bust", "photos.bust", "threw"],
  ["no ref", without("ref"), "bust", "photos.bust.ref", "ref"],
  ["an empty ref", withBust({ ref: "" }), "bust", "photos.bust.ref", "ref"],
  ["an unknown view", withBust({ view: "nope" }), "bust", "photos.bust.view", '"nope"'],
  ["a view named after an object's own method", withBust({ view: "constructor" }), "bust", "photos.bust.view", '"constructor"'],
  ["a view that is no string", withBust({ view: 7n }), "bust", "photos.bust.view", "string"],
  ["no camera", without("camera"), "bust", "photos.bust.camera", "camera"],
  ["a zero fov", withCamera({ fov: 0 }), "bust", "photos.bust.camera", "fov"],
  ["from equal to at", withCamera({ from: [0, 0, 20] }), "bust", "photos.bust.camera", "different points"],
  ["up along the viewing direction", withCamera({ from: [0, 0, 200], at: [0, 0, 0] }), "bust", "photos.bust.camera", "up"],
  ["lines that is a list", withBust({ lines: [[[0, 0], [1, 1]]] }), "bust", "photos.bust.lines", "object"],
  ["lines that is null", withBust({ lines: null }), "bust", "photos.bust.lines", "object"],
  ["a line with one point", withBust({ lines: { fringe: [[0.4, 0.2]] } }), "bust", "photos.bust.lines.fringe", "2 points"],
  ["a line that is no list", withBust({ lines: { "left ear": 3 } }), "bust", 'photos.bust.lines["left ear"]', "2 points"],
  ["a line holding NaN", withBust({ lines: { fringe: [[0.4, 0.2], [NaN, 0.3]] } }), "bust", "photos.bust.lines.fringe", "point 2"],
  ["a line traced in pixels", withBust({ lines: { fringe: [[0.4, 0.2], [412, 220]] } }), "bust", "photos.bust.lines.fringe", "point 2 that is outside the photo: give fractions 0 to 1 from its top left, not pixels"],
  ["a line point just past the left edge", withBust({ lines: { fringe: [[-0.001, 0.2], [0.5, 0.5]] } }), "bust", "photos.bust.lines.fringe", "point 1 that is outside the photo"],
  ["a misspelled key", withBust({ lnes: bust.lines }), "bust", "photos.bust.lnes", "not a key of a photo, which holds ref, view, camera and lines"],
  ["a line with a gap in it", withBust({ lines: { fringe: [[0.4, 0.2], , [0.3, 0.3]] } }), "bust", "photos.bust.lines.fringe", "point 2"], // eslint-disable-line no-sparse-arrays
];

describe("one fault is one error on its own path, and readPhoto refuses the same entry", () => {
  test.each(BAD)("%s", (_what, part, name, path, text) => {
    const found = photoFindings(part);
    expect(found.map((f) => [f.rule, f.severity, f.path])).toEqual([["photo-bad-declaration", "error", path]]);
    expect(found[0].message).toContain(text);
    expect(found[0].hint).toBeTruthy();
    const read = readPhoto(part, name);
    expect(Object.keys(read)).toEqual(["error"]);
    expect(read.error).toContain(path);
  });
});

test("each distinct fault has its own finding", () => {
  const part = withPhotos({ bust: { ...bust, ref: 3, lines: { a: [], b: [[0, 0], [1, 1]], c: [] } }, side: "x" });
  expect(photoFindings(part).map((f) => f.path)).toEqual(["photos.bust.ref", "photos.bust.lines.a", "photos.bust.lines.c", "photos.side"]);
});

test("a line may run along the photo's own edges", () => {
  const part = withBust({ lines: { frame: [[0, 0], [1, 0], [1, 1], [0, 1]] } });
  expect(photoFindings(part)).toEqual([]);
  expect(readPhoto(part, "bust").lines).toEqual(part.photos.bust.lines);
});

// The one entry that only readPhoto refuses. A part with no views has lint rules of its own.
test("an omitted view on a part with no views passes the rule and cannot be drawn", () => {
  const viewless = { photos: { bust: { ref: "x", camera } } };
  expect(photoProblems(viewless)).toEqual([]);
  expect(readPhoto(viewless, "bust").error).toContain("declares no views");
});

test("a block that is no object of entries is one error on `photos`", () => {
  for (const photos of [null, [], [bust], "bust", 3, () => ({ bust })]) {
    expect(photoFindings(withPhotos(photos)).map((f) => [f.severity, f.path])).toEqual([["error", "photos"]]);
    expect(readPhoto(withPhotos(photos), "bust").error).toMatch(/photos/);
  }
  const hostile = new Proxy({}, { ownKeys() { throw new Error("boom"); } });
  expect(photoFindings(withPhotos(hostile)).map((f) => f.path)).toEqual(["photos"]);
  expect(readPhoto(withPhotos(hostile), "bust").error).toMatch(/photos/);
});

test("readPhoto fills in the default view and no lines", () => {
  expect(readPhoto(withPhotos({ bust: { ...bust, view: "print" } }), "bust")).toEqual({ ...bust, view: "print" });
  expect(readPhoto(withPhotos({ bust: { ref: "x", camera } }), "bust")).toEqual({ ref: "x", view: "assembled", camera, lines: {} });
});

test("one bad entry leaves the others readable", () => {
  expect(readPhoto(withPhotos({ bust, side: "x" }), "bust")).toEqual(bust);
});

test("a name the block does not declare is refused, listing the ones it does", () => {
  const part = withPhotos({ bust, side: bust });
  for (const name of ["nope", "constructor", "__proto__", undefined]) {
    const { error } = readPhoto(part, name);
    expect(error).toContain("not declared");
    expect(error).toContain('"bust", "side"');
  }
  expect(readPhoto(plain, "bust").error).toContain("not declared");
});

test("no part at all is an error, never a throw", () => {
  for (const part of [null, undefined, 3]) {
    expect(readPhoto(part, "bust").error).toBeTruthy();
    expect(photoProblems(part)).toEqual([]);
  }
  expect(readPhoto({ photos: { bust: { ref: "x", camera } } }, "bust").error).toContain("view");
});

describe("the block changes nothing that is built", () => {
  let k;
  beforeAll(async () => { k = await bootManifoldKernel({ quality: "preview" }); }, 120_000);

  test("a part with photos has the same mesh hashes as one without", () => {
    const hashes = (part) => buildView(k, part, "assembled").map(({ name, solid }) => [name, solid._hash]);
    const bare = hashes(plain);
    expect(bare).toEqual([["head", expect.any(String)], ["stand", expect.any(String)]]);
    expect(hashes(withPhotos({ bust }))).toEqual(bare);
  });
});
