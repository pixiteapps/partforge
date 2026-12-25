// A dry run has no data files, so a build stops at k.data and the reads after it are never
// seen. A view holding such a build cannot say what it draws (DATA_REFUSED), and the
// source test stands aside: its handles show, and lint gives no handle-source-unread verdict.
import { expect, test } from "vitest";
import { lintPart } from "../src/lint.js";
import { DATA_REFUSED, handlesShownInView, viewSourceReads } from "../src/framework/pose/handle-views.js";

const box = (k, w = 1) => k.box({ size: [w, 1, 1] });
const readsTip = (k, p, d) => box(k, 1 + d.tip[0]);

// Views "v" and "w" draw the hand (`build`) beside a plain stand; "print" draws the stand,
// and with `gauge` a piece that reads the handle's source too.
const partWith = (build, { gauge = false } = {}) => ({
  meta: { title: "T" },
  defaults: { reach: 1 },
  parameters: [{ id: "s", title: "S", controls: [{ key: "reach", type: "slider", label: "Reach", min: 0, max: 5 }] }],
  derive: { tip: (p) => [p.reach, 0, 0] },
  parts: {
    hand: { views: ["v", "w"], build },
    stand: { views: ["v", "w", "print"], build: (k) => box(k) },
    ...(gauge ? { gauge: { views: ["print"], build: readsTip } } : {}),
  },
  views: { v: { label: "V" }, w: { label: "W" }, print: { label: "Print" } },
  handles: { tip: { point: (p, d) => d.tip, drag: "axis", axis: [1, 0, 0], params: ["reach"] } },
});
const unread = (part) => {
  const { errors, warnings, notes } = lintPart(part);
  return [...errors, ...warnings, ...notes].filter((f) => f.rule === "handle-source-unread");
};

const refused = (k, p, d) => { k.data("hand"); return readsTip(k, p, d); };
const swallowed = (k, p, d) => {
  try { k.data("hand"); } catch { return box(k); }
  return readsTip(k, p, d);
};
const throwing = (k, p, d) => { if (k) throw new Error("bad maths"); return readsTip(k, p, d); };

test.each([["escapes", refused], ["is swallowed", swallowed]])("a handle shows where its data build is drawn (the refusal %s)", (_, build) => {
  const part = partWith(build, { gauge: true });
  expect(viewSourceReads(part, "v")).toBe(DATA_REFUSED);
  expect(viewSourceReads(part, "print")).toEqual(new Set(["tip"])); // no refused build: as before
  for (const view of ["v", "w", "print"]) expect(handlesShownInView(part, view, {})).toEqual(["tip"]);
});

test.each([["escapes", refused], ["is swallowed", swallowed]])("lint gives no handle-source-unread verdict (the refusal %s)", (_, build) => {
  expect(unread(partWith(build))).toEqual([]);
});

test("a build that throws for any other reason keeps the reads the view did make", () => {
  expect(viewSourceReads(partWith(throwing), "v")).toEqual(new Set());
  expect(handlesShownInView(partWith(throwing, { gauge: true }), "v", {})).toEqual([]);
  expect(handlesShownInView(partWith(throwing, { gauge: true }), "print", {})).toEqual(["tip"]);
  expect(unread(partWith(throwing))).toHaveLength(1);
});

// The refused view may well draw the source, so its unknown reads never let the handle into
// a view whose reads are known and lack it.
test.each([["escapes", refused], ["is swallowed", swallowed], ["does not happen", readsTip]])("a view that draws other pieces keeps the handle out (the refusal %s)", (_, build) => {
  const part = partWith(build);
  expect(handlesShownInView(part, "v", {})).toEqual(["tip"]);
  // every param relevant, as in mount before a build: the source test alone decides
  expect(handlesShownInView(part, "print", {}, { relevant: "all" })).toEqual([]);
  expect(handlesShownInView({ ...part, derive: (p) => ({ tip: [p.reach, 0, 0], h: 1 }),
    parts: { ...part.parts, stand: { views: ["v", "w", "print"], build: (k, p, d) => box(k, d.h) } } }, "print", {})).toEqual([]);
});

test("handle-crowded counts the handles of the data view alone", () => {
  const part = partWith(refused);
  const crowded = { ...part, derive: (p) => ({ tip: [p.reach, 0, 0], h: 1 }),
    parts: { ...part.parts, stand: { views: ["v", "w", "print"], build: (k, p, d) => box(k, d.h) } },
    handles: Object.fromEntries([..."abcdef"].map((id) => [id, part.handles.tip])) };
  const { errors, warnings, notes } = lintPart(crowded);
  const messages = [...errors, ...warnings, ...notes].filter((f) => f.rule === "handle-crowded").map((f) => f.message);
  expect(messages.map((m) => /view "(\w+)"/.exec(m)?.[1])).toEqual(["v", "w"]);
  expect(unread(crowded)).toEqual([]);
});

// Only a refused k.data makes a view "possibly" draw the source. A view no probe can read for
// any other reason says nothing about it, so relevance alone decides in the other views.
test.each([
  ["throws", (k) => { throw new Error("bad maths"); }],
  ["throws after a query", (k) => { if (box(k).boundingBox()) throw new Error("bad query maths"); }],
  ["throws after reading regions", (k) => { if (k.rect({ size: [1, 1] }).toRegions()) throw new Error("bad region maths"); }],
])("a view whose only build %s does not hide the handle elsewhere", (_, build) => {
  const part = { ...partWith(refused), parts: {
    plain: { views: ["v"], build: (k, p) => box(k, p.reach) },
    broken: { views: ["w"], build },
  }, views: { v: { label: "V" }, w: { label: "W" } } };
  expect(viewSourceReads(part, "w")).toBeNull();
  expect(handlesShownInView(part, "v", {})).toEqual(["tip"]);
  expect(handlesShownInView(part, "w", {}, { relevant: "all" })).toEqual(["tip"]);
});

// The guide's warning: with a data view present, a handle whose source is drawn under another
// name goes missing from the view that draws it, until it declares `views`.
test("an aliased source hides the handle beside a data view, and `views` brings it back", () => {
  const part = { ...partWith(refused), derive: (p) => ({ tip: [p.reach, 0, 0], poses: { tip: [p.reach, 0, 0] } }) };
  part.parts = { ...part.parts, stand: { views: ["print"], build: (k, p, d) => box(k, 1 + d.poses.tip[0]) } };
  expect(handlesShownInView(part, "print", {})).toEqual([]);
  const declared = { ...part, handles: { tip: { ...part.handles.tip, views: ["print"] } } };
  expect(handlesShownInView(declared, "print", {})).toEqual(["tip"]);
});
