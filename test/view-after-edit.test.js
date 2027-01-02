import { expect, test } from "vitest";
import { viewAfterEdit } from "../src/framework/view-after-edit.js";
import { viewAfterEdit as fromMain } from "../src/index.js";
import planter from "../src/parts/planter.js";
import hand from "../src/parts/organic-hand.js";

// A box and a lid: `assembly` shows both, `lid` and `base` one each, `print` both moved.
const box = ({ baseH = 20, lidH = 3, lidLift = 20, printX = 50, lidColor, views = {}, parts = {}, ...rest } = {}) => ({
  meta: { title: "Box" },
  defaults: { w: 40, lidW: 40, ...rest.defaults },
  parts: {
    base: { label: "Base", views: { assembly: true, base: true, print: true }, build: (k, p) => k.box({ size: [p.w, 30, baseH] }) },
    lid: {
      label: "Lid", display: lidColor ? { color: lidColor } : undefined,
      views: { assembly: (s) => s.translate([0, 0, lidLift]), lid: true, print: (s) => s.translate([printX, 0, 0]) },
      build: (k, p) => k.box({ size: [p.lidW, 30, lidH] }),
    },
    ...parts,
  },
  views: { assembly: { label: "Assembly", default: true }, base: { label: "Base" }, lid: { label: "Lid" }, print: { label: "Print" }, ...views },
});
const after = (edit, view, options) => viewAfterEdit(box(), box(edit), view, options);

test("the open tab stays when the edit shows there", () => {
  expect(after({ lidH: 5 }, "lid")).toBe("lid");
  expect(after({ lidH: 5 }, "print")).toBe("print");
  expect(after({ lidH: 5 }, "assembly")).toBe("assembly");
  expect(after({ lidColor: 0xff0000 }, "lid")).toBe("lid");
});

test("it goes to the main tab when the edit shows there and not here", () => {
  expect(after({ baseH: 25 }, "lid")).toBe("assembly");
  expect(after({ lidLift: 24 }, "lid")).toBe("assembly");
  expect(after({ lidColor: 0xff0000 }, "base")).toBe("assembly");
});

test("it goes to the only tab that shows the edit, main or not", () => {
  expect(after({ printX: 60 }, "assembly")).toBe("print");
  expect(after({ views: { print: { label: "Print", style: "workshop" } } }, "lid")).toBe("print");
});

test("an edit that changes nothing on screen keeps the tab", () => {
  expect(after({}, "lid")).toBe("lid");
  expect(after({ views: { lid: { label: "Top" } } }, "base")).toBe("base");
  expect(viewAfterEdit(box(), { ...box(), parameters: [{ title: "Size" }], verify: {} }, "lid")).toBe("lid");
});

test("a tab the edit adds is no reason to leave this one", () => {
  const knob = { label: "Knob", views: { knob: true }, build: (k) => k.box({ size: [5, 5, 5] }) };
  expect(after({ parts: { knob }, views: { knob: { label: "Knob" } } }, "lid")).toBe("lid");
});

test("a removed tab gives the default one, and a part with no views gives null", () => {
  const next = box(); delete next.views.lid;
  expect(viewAfterEdit(box(), next, "lid")).toBe("assembly");
  expect(viewAfterEdit(box(), { parts: {} }, "lid")).toBeNull();
});

test("saving the settings on screen as the defaults is no change", () => {
  const saved = { defaults: { w: 60 } };
  expect(after(saved, "lid", { params: { w: 60, lidW: 40 } })).toBe("lid");
  expect(after(saved, "lid")).toBe("assembly");
});

test("settings moved but not saved do not hide where the edit is", () => {
  expect(after({ baseH: 25 }, "lid", { params: { w: 40, lidW: 55 } })).toBe("assembly");
});

// The stub kernel answers a size query with NaN and cannot read a selector function.
test("a build that measures or selects edges is still compared", () => {
  const withRim = (r, body) => box({ parts: { rim: { label: "Rim", views: ["base"], build: body ?? ((k) => {
    const s = k.box({ size: [10, 10, 10] });
    return s.translate([0, 0, s.boundingBox().max[2]]).fillet({ r, edges: (e) => e.inDirection([0, 0, 1]) });
  }) } } });
  expect(viewAfterEdit(withRim(1), withRim(1), "lid")).toBe("lid");
  expect(viewAfterEdit(withRim(1), withRim(2), "lid")).toBe("base");
});

test("a build that throws in the dry run is compared by its text", () => {
  const odd = (build) => box({ parts: { odd: { label: "Odd", views: ["base"], build } } });
  expect(viewAfterEdit(odd(() => { throw new Error("a"); }), odd(() => { throw new Error("a"); }), "lid")).toBe("lid");
  expect(viewAfterEdit(odd(() => { throw new Error("a"); }), odd(() => { throw new Error("b"); }), "lid")).toBe("base");
});

test("out of time, or with a derive that throws, the tab stays", () => {
  let t = 0;
  expect(after({ baseH: 25 }, "lid", { now: () => (t += 1000) })).toBe("lid");
  expect(viewAfterEdit(box(), { ...box({ baseH: 25 }), derive: () => { throw new Error("no"); } }, "lid")).toBe("lid");
});

test("real parts read the same twice, in every tab", () => {
  for (const part of [planter, hand]) for (const view of Object.keys(part.views)) expect(viewAfterEdit(part, { ...part }, view)).toBe(view);
});

test("the main entry exports it", () => expect(fromMain).toBe(viewAfterEdit));
