import { beforeAll, expect, test } from "vitest";
import { bootManifoldKernel } from "../src/testing.js";
import { groupName, printGroups } from "../src/framework/export/print-groups.js";

let k;
beforeAll(async () => { k = await bootManifoldKernel(); });

const piece = (name, solid, color) => {
  const { positions, indices } = solid.toIndexedMesh();
  return { name, color, positions, indices, box: solid.boundingBox() };
};
const box = (min, max) => k.box({ min, max });
const DARK = 0x2b1a10, ORANGE = 0xe8590c, CREAM = 0xf1e6c0;

test("an inlay in its cut pocket groups with the base it sits in", () => {
  const inlay = box([5, 5, 0], [11, 11, 1]);
  const base = box([0, 0, 0], [20, 20, 2]).cut(box([5, 5, 0], [11, 11, 2]));
  expect(printGroups([piece("base", base, DARK), piece("inlay", inlay, ORANGE)])).toEqual([["base", "inlay"]]);
});

test("a round inlay groups too, and two inlays that never touch each other share the base's group", () => {
  const dot = k.cylinder({ r: 3, h: 1 }).translate([10, 10, 0]);
  const square = box([14, 2, 0], [18, 6, 1]);
  const base = box([0, 0, 0], [20, 20, 2]).cut(k.cylinder({ r: 3, h: 2 }).translate([10, 10, 0])).cut(box([14, 2, 0], [18, 6, 2]));
  const groups = printGroups([piece("dot", dot, CREAM), piece("base", base, DARK), piece("square", square, ORANGE)]);
  expect(groups).toEqual([["dot", "base", "square"]]);
});

test("lettering that rests on a plate groups with it", () => {
  const plate = box([0, 0, 0], [30, 10, 2]);
  const letter = box([4, 3, 2], [8, 7, 3]);
  expect(printGroups([piece("plate", plate, DARK), piece("letter", letter, CREAM)])).toEqual([["plate", "letter"]]);
});

test("pieces built over each other at the same origin stay separate", () => {
  const body = box([0, 0, 0], [80, 60, 40]).cut(box([2, 2, 2], [78, 58, 40]));
  const lid = box([0, 0, 0], [80, 60, 3]);
  expect(printGroups([piece("body", body, DARK), piece("lid", lid, ORANGE)])).toEqual([]);
});

test("an insert that fits its cavity wall to wall but sits in the floor stays separate", () => {
  const body = box([0, 0, 0], [80, 60, 40]).cut(box([2, 2, 3], [78, 58, 40]));
  const insert = box([2, 2, 0], [78, 58, 10]);
  expect(printGroups([piece("body", body, DARK), piece("insert", insert, ORANGE)])).toEqual([]);
});

test("touching pieces of one colour stay separate, and so do uncoloured ones", () => {
  const a = box([0, 0, 0], [10, 10, 5]);
  const b = box([10, 0, 0], [20, 10, 5]);
  expect(printGroups([piece("a", a, DARK), piece("b", b, DARK)])).toEqual([]);
  expect(printGroups([piece("a", a, null), piece("b", b, ORANGE)])).toEqual([]);
  expect(printGroups([piece("a", a, undefined), piece("b", b, undefined)])).toEqual([]);
});

test("pieces that only share an edge, or sit a clearance apart, stay separate", () => {
  const a = box([0, 0, 0], [10, 10, 5]);
  expect(printGroups([piece("a", a, DARK), piece("corner", box([10, 10, 0], [20, 20, 5]), ORANGE)])).toEqual([]);
  expect(printGroups([piece("a", a, DARK), piece("gap", box([10.2, 0, 0], [20, 10, 5]), ORANGE)])).toEqual([]);
});

test("a piece that overlaps one already in a group stays out of it, whatever its colour", () => {
  const plate = box([0, 0, 0], [40, 40, 2]);
  const first = box([5, 5, 2], [15, 15, 6]);
  const second = box([10, 10, 2], [20, 20, 6]); // rests on the plate too, but runs through `first`
  expect(printGroups([piece("plate", plate, DARK), piece("first", first, ORANGE), piece("second", second, CREAM)])).toEqual([["plate", "first"]]);
  // The same holds when the overlapping piece shares the colour of the one it runs through.
  expect(printGroups([piece("plate", plate, DARK), piece("first", first, ORANGE), piece("second", second, ORANGE)])).toEqual([["plate", "first"]]);
  // A later piece that overlaps nothing still joins.
  expect(printGroups([piece("plate", plate, DARK), piece("first", first, ORANGE), piece("second", second, CREAM), piece("far", box([30, 30, 2], [36, 36, 4]), CREAM)]))
    .toEqual([["plate", "first", "far"]]);
});

test("a piece with no layout box is never grouped", () => {
  const a = { ...piece("a", box([0, 0, 0], [10, 10, 5]), DARK), box: null };
  expect(printGroups([a, piece("b", box([10, 0, 0], [20, 10, 5]), ORANGE)])).toEqual([]);
});

// Feedback #309: the overlap test looks at a point 0.02 mm beneath a face. Where the
// piece is thinner than that, the point is out of its far side and inside whatever
// the piece rests on, which is contact, not overlap.
test("a piece thinner than the sample depth does not overlap the slot it fills", () => {
  const fin = box([10, 0, 0], [10.01, 20, 5]);
  const plate = box([0, 0, 0], [20, 20, 5]).cut(fin);
  expect(printGroups([piece("plate", plate, DARK), piece("fin", fin, ORANGE)])).toEqual([["plate", "fin"]]);
});

// A part can say which pieces are one print (`export.group`). Those pieces are one
// group whatever their colours and wherever they sit; the automatic rule is left
// to the pieces that name no group.
test("pieces that declare one group are one print, and are left out of the automatic rule", () => {
  const body = piece("body", box([0, 0, 0], [20, 20, 10]), DARK);
  const bodyTrim = piece("bodyTrim", box([0, 0, 10], [20, 20, 11]), ORANGE);
  // The lid is modelled over the body, so it overlaps it; its trim is the body's colour.
  const lid = { ...piece("lid", box([0, 0, 0], [20, 20, 3]), DARK), group: "lid" };
  const lidTrim = { ...piece("lidTrim", box([0, 0, 3], [20, 20, 4]), ORANGE), group: "lid" };
  const lidBadge = { ...piece("lidBadge", box([30, 30, 0], [34, 34, 1]), DARK), group: "lid" };
  expect(printGroups([body, bodyTrim, lid, lidTrim, lidBadge])).toEqual([["body", "bodyTrim"], ["lid", "lidTrim", "lidBadge"]]);
  // A declared piece joins no automatic group, even one it touches.
  const cap = { ...piece("cap", box([0, 0, 11], [20, 20, 12]), CREAM), group: "cap" };
  expect(printGroups([body, bodyTrim, cap])).toEqual([["body", "bodyTrim"]]);
  // A piece the bed layout leaves alone (no box) is in no group.
  expect(printGroups([{ ...lid, box: null }, lidTrim, lidBadge])).toEqual([["lidTrim", "lidBadge"]]);
});

test("a group is named by what its pieces' names share, cut back to a whole word", () => {
  expect(groupName(["wingR_base", "wingR_orange", "wingR_cream"])).toBe("wingR");
  expect(groupName(["lid_top", "lid_text"])).toBe("lid");
  expect(groupName(["wing", "wing_inlay"])).toBe("wing");
  expect(groupName(["plate", "letters"])).toBe("plate");
  expect(groupName(["base", "border"])).toBe("base");
  expect(groupName(["Tile 1 base", "Tile 1 inlay"])).toBe("Tile 1");
});
