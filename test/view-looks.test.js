import { describe, it, expect } from "vitest";
import { createViewLooks, resolveMainLookView, VIEW_STYLE_IDS } from "../src/framework/view-looks.js";
import { resolveDefaultView } from "../src/framework/default-view.js";

const part = (views, meta = {}) => ({ meta, defaults: {}, views, parts: { a: { views: Object.keys(views ?? {}) } } });
const HOOK = { hook: { default: true }, lid: {}, print: {}, showcase: { style: "workshop" } };
const styles = (looks) => Object.fromEntries(["hook", "lid", "print", "showcase"].map((v) => [v, looks.lookOf(v).style]));

describe("which look a tab opens in", () => {
  it("lists the popover's ids", () => {
    expect(VIEW_STYLE_IDS).toEqual(["cad", "cel", "studio", "workshop", "print-bed", "outdoor"]);
  });
  it("nothing picked: CAD, follow the main tab, print bed, the tab's style", () => {
    expect(styles(createViewLooks(part(HOOK)))).toEqual({ hook: "cad", lid: "cad", print: "print-bed", showcase: "workshop" });
  });
  it("a main tab's style is honoured, and a plain tab follows it", () => {
    const looks = createViewLooks(part({ ...HOOK, hook: { default: true, style: "cel" } }));
    expect(styles(looks)).toEqual({ hook: "cel", lid: "cel", print: "print-bed", showcase: "workshop" });
  });
  it("a pick outranks the style, on its own tab only", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("showcase", "outdoor"); looks.commitPick("showcase");
    expect(styles(looks)).toEqual({ hook: "cad", lid: "cad", print: "print-bed", showcase: "outdoor" });
    looks.beginPick("hook", "cel"); looks.commitPick("hook");
    expect(looks.lookOf("lid").style).toBe("cel");
  });
  it("the print rule needs the exact key, and a style outranks it", () => {
    expect(createViewLooks(part({ a: { default: true }, Print: {} })).lookOf("Print").style).toBe("cad");
    expect(createViewLooks(part({ a: { default: true }, print: { style: "cad" } })).lookOf("print").style).toBe("cad");
  });
  it.each([null, {}, 7, "Print Bed", "realistic", "toString"])("ignores a malformed style: %j", (style) => {
    expect(createViewLooks(part({ a: { default: true, style } })).lookOf("a").style).toBe("cad");
  });
  it("a part with no views has one main look", () => {
    const looks = createViewLooks({ meta: {}, parts: {} });
    expect(looks.mainView).toBe("");
    looks.beginPick("body", "cel"); looks.commitPick("body");
    expect(looks.lookOf("anything").style).toBe("cel");
    expect(looks.picks()).toEqual({ "": "cel" });
  });
  it("meta.environment never opens a scene; it is the scene for an unnamed switch", () => {
    const looks = createViewLooks(part({ a: {} }, { environment: "outdoor" }));
    expect(looks.lookOf("a")).toEqual({ style: "cad", mode: "cad", environment: "outdoor", named: false });
    looks.setHost("a", { mode: "realistic" });
    expect(looks.lookOf("a")).toEqual({ style: "outdoor", mode: "realistic", environment: "outdoor", named: false });
  });
});

// A kit of loose pieces with no view flagged: `print` places every piece, so the part
// opens on it. It still opens on the bed, and another tab leads the looks.
describe("a part that opens on its print tab", () => {
  const kit = (views = {}) => ({
    meta: {}, defaults: {},
    parts: { lid: { views: { lid: true, print: true } }, nest: { views: { nest: true, print: true } }, pin: { views: { nest: true, print: true } } },
    views: { lid: {}, nest: {}, print: {}, ...views },
  });
  const all = (looks) => ["lid", "nest", "print"].map((v) => looks.lookOf(v).style);
  it("opens on the bed, and the other tabs stay in CAD", () => {
    expect(resolveDefaultView(kit())).toBe("print");
    expect(all(createViewLooks(kit()))).toEqual(["cad", "cad", "print-bed"]);
    expect(all(createViewLooks(kit({ print: { default: true } })))).toEqual(["cad", "cad", "print-bed"]);
  });
  it("the next-biggest tab leads: its style and its pick reach the plain tabs", () => {
    expect(resolveMainLookView(kit())).toBe("nest");
    expect(all(createViewLooks(kit({ nest: { style: "cel" } })))).toEqual(["cel", "cel", "print-bed"]);
    const looks = createViewLooks(kit());
    expect(looks.mainView).toBe("nest");
    looks.beginPick("nest", "outdoor"); looks.commitPick("nest");
    expect(all(looks)).toEqual(["outdoor", "outdoor", "print-bed"]);
  });
  it.each([
    ["stored", { stored: { mode: "cad", environment: null } }],
    ["carried", { viewerState: { renderMode: "cad" } }],
  ])("a %s style lands on the other tabs, never on print", (_, opts) => {
    const looks = createViewLooks(kit(), opts);
    expect(looks.lookOf("print").style).toBe("print-bed");
    expect(looks.picks()).toEqual({ nest: "cad" });
    looks.setMainPick("cel");
    expect(all(looks)).toEqual(["cel", "cel", "print-bed"]);
  });
  it("the print tab's own style and pick still win there, and nowhere else", () => {
    expect(all(createViewLooks(kit({ print: { style: "cel" } })))).toEqual(["cad", "cad", "cel"]);
    const looks = createViewLooks(kit());
    looks.beginPick("print", "cad"); looks.commitPick("print");
    expect(looks.picks()).toEqual({ print: "cad" });
    expect(all(createViewLooks(kit(), { viewerState: { viewStyles: looks.picks() } }))).toEqual(["cad", "cad", "cad"]);
  });
  it("with print as its only tab, nothing leads and a remembered style has nowhere to land", () => {
    const only = part({ print: {} });
    expect(resolveMainLookView(only)).toBe(null);
    const looks = createViewLooks(only, { stored: { mode: "cel", environment: "outdoor" } });
    expect(looks.lookOf("print").style).toBe("print-bed");
    expect(looks.picks()).toEqual({});
    looks.setMainPick("workshop");
    expect(looks.picks()).toEqual({});
    expect(looks.lookOf("print").style).toBe("print-bed");
  });
  it("names the main tab as before everywhere else", () => {
    expect(resolveMainLookView(part(HOOK))).toBe("hook");
    expect(resolveMainLookView({ meta: {}, parts: {} })).toBe("");
    expect(resolveMainLookView(part({}))).toBe("");
  });
});

describe("carried state", () => {
  const from = (viewerState, views = HOOK, meta) => createViewLooks(part(views, meta), { viewerState });
  it("viewStyles wins over renderMode and environment, even when empty", () => {
    expect(from({ viewStyles: {}, renderMode: "realistic", environment: "outdoor" }).lookOf("hook").style).toBe("cad");
    expect(from({ viewStyles: { print: "cad" }, renderMode: "cel" }).picks()).toEqual({ print: "cad" });
  });
  it("a state without viewStyles is a pick on the main tab", () => {
    expect(from({ renderMode: "realistic", environment: "outdoor" }).picks()).toEqual({ hook: "outdoor" });
    expect(from({ renderMode: "cad" }).picks()).toEqual({ hook: "cad" });
    expect(from({ units: "in" }).picks()).toEqual({});
  });
  it("realistic with no scene stays unnamed, so an edit to meta.environment shows", () => {
    const first = from({ renderMode: "realistic" }, HOOK, { environment: "outdoor" });
    expect(first.lookOf("hook").style).toBe("outdoor");
    expect(first.picks()).toEqual({ hook: "realistic" });
    expect(from({ viewStyles: first.picks() }, HOOK, { environment: "workshop" }).lookOf("hook").style).toBe("workshop");
  });
  it("drops picks for removed views and unknown ids; a changed style shows at once", () => {
    const looks = from({ viewStyles: { gone: "cel", lid: "nope" } }, { ...HOOK, showcase: { style: "outdoor" } });
    expect(looks.picks()).toEqual({});
    expect(looks.lookOf("showcase").style).toBe("outdoor");
  });
  it("partforge's own stored style is read only when the state names no look", () => {
    const stored = { mode: "cel", environment: null };
    expect(createViewLooks(part(HOOK), { stored }).lookOf("hook").style).toBe("cel");
    expect(createViewLooks(part(HOOK), { stored, viewerState: { viewStyles: {} } }).lookOf("hook").style).toBe("cad");
  });
});

describe("picks in flight, force and captures", () => {
  it("a pending pick shows and is carried; a cancelled one restores the last settled pick", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "cel"); looks.commitPick("hook");
    looks.beginPick("hook", "outdoor");
    expect(looks.picks()).toEqual({ hook: "outdoor" });
    looks.beginPick("hook", "workshop"); // replaces the unsettled one
    looks.cancelPick("hook");
    expect(looks.picks()).toEqual({ hook: "cel" });
  });
  it("force covers every tab, is never a pick, and lifts", () => {
    const looks = createViewLooks(part(HOOK), { force: "cel" });
    expect(styles(looks)).toEqual({ hook: "cel", lid: "cel", print: "cel", showcase: "cel" });
    expect(looks.picks()).toEqual({});
    looks.setForce(null);
    expect(looks.lookOf("print").style).toBe("print-bed");
  });
  it("names a tab's unconfirmed pick until it is settled, once", () => {
    const looks = createViewLooks(part(HOOK));
    expect(looks.unconfirmedPick("hook")).toBeNull();
    expect(looks.beginPick("hook", "nope")).toBe(false);
    expect(looks.beginPick("hook", "outdoor")).toBe(true);
    expect(looks.unconfirmedPick("hook")).toBe("outdoor");
    expect(looks.unconfirmedPick("lid")).toBeNull();
    expect(looks.commitPick("hook")).toBe(true);
    expect(looks.unconfirmedPick("hook")).toBeNull();
    expect(looks.commitPick("hook")).toBe(false);
  });
  it("tabs can each hold an unconfirmed pick: shown and carried, but no capture scene", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "outdoor");
    looks.beginPick("print", "workshop");
    expect(styles(looks)).toEqual({ hook: "outdoor", lid: "outdoor", print: "workshop", showcase: "workshop" });
    expect(looks.picks()).toEqual({ hook: "outdoor", print: "workshop" });
    expect(looks.captureEnvironment()).toBe("studio");
    looks.cancelPick("print");
    expect(looks.lookOf("print").style).toBe("print-bed");
    looks.commitPick("hook");
    expect(looks.picks()).toEqual({ hook: "outdoor" });
    expect(looks.captureEnvironment()).toBe("outdoor");
  });
  it("setMainPick and setHost drop the unconfirmed pick on their own tab only", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "outdoor");
    looks.beginPick("print", "workshop");
    looks.setMainPick(null);
    expect(looks.picks()).toEqual({ print: "workshop" });
    looks.setHost("print", { mode: "cel" });
    expect(looks.picks()).toEqual({});
  });
  it("a forced look drops every unconfirmed pick and refuses new ones", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "outdoor");
    looks.beginPick("print", "outdoor");
    looks.setForce("cel");
    expect(looks.beginPick("hook", "workshop")).toBe(false);
    looks.setForce(null);
    expect(looks.picks()).toEqual({});
    expect(looks.lookOf("hook").style).toBe("cad");
  });
  it("an unknown view name with nothing pending reads as a plain tab", () => {
    expect(createViewLooks(part(HOOK)).lookOf(undefined).style).toBe("cad");
  });
  it("tabOf names the tab a view's picks are kept under", () => {
    expect(createViewLooks(part(HOOK)).tabOf("lid")).toBe("lid");
    expect(createViewLooks({ meta: {}, parts: {} }).tabOf("body")).toBe("");
  });
  it("captures use the main tab's picked scene, else meta.environment, else studio", () => {
    const looks = createViewLooks(part({ ...HOOK, hook: { default: true, style: "outdoor" } }));
    expect(looks.captureEnvironment()).toBe("studio");
    looks.beginPick("showcase", "outdoor"); looks.commitPick("showcase");
    expect(looks.captureEnvironment()).toBe("studio");
    looks.setMainPick("workshop");
    expect(looks.captureEnvironment()).toBe("workshop");
    expect(createViewLooks(part(HOOK, { environment: "print-bed" })).captureEnvironment()).toBe("print-bed");
  });
});

// The brief's rules that the cases above leave open.
describe("host-set looks", () => {
  const outdoorPick = () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "outdoor"); looks.commitPick("hook");
    return looks;
  };
  it("a host mode outranks a pick until the next pick there, and is never a pick", () => {
    const looks = outdoorPick();
    looks.setHost("hook", { mode: "cel" });
    expect(looks.lookOf("hook").style).toBe("cel");
    expect(looks.lookOf("lid").style).toBe("cel");
    expect(looks.picks()).toEqual({ hook: "outdoor" });
    looks.beginPick("hook", "workshop"); looks.commitPick("hook");
    expect(looks.lookOf("hook").style).toBe("workshop");
  });
  it("a host scene replaces the tab's scene, and waits behind CAD", () => {
    const looks = createViewLooks(part(HOOK));
    looks.setHost("print", { environment: "outdoor" });
    looks.setHost("hook", { environment: "workshop" });
    expect(looks.lookOf("print")).toEqual({ style: "outdoor", mode: "realistic", environment: "outdoor", named: true });
    expect(looks.lookOf("hook")).toEqual({ style: "cad", mode: "cad", environment: "workshop", named: true });
    looks.setHost("hook", { mode: "realistic" });
    expect(looks.lookOf("lid").style).toBe("workshop");
  });
  it("a tab that follows the main one can be set alone", () => {
    const looks = outdoorPick();
    looks.setHost("lid", { environment: "workshop" });
    expect(looks.lookOf("lid").style).toBe("workshop");
    expect(looks.lookOf("hook").style).toBe("outdoor");
  });
  it("setHost drops a pending pick on its own tab only", () => {
    const looks = createViewLooks(part(HOOK));
    looks.beginPick("hook", "outdoor");
    looks.setHost("lid", { mode: "cel" });
    expect(looks.picks()).toEqual({ hook: "outdoor" });
    looks.setHost("hook", { mode: "cel" });
    looks.commitPick("hook");
    expect(looks.picks()).toEqual({});
    expect(looks.lookOf("hook").style).toBe("cel");
  });
  it("a cancelled pick gives the tab back its host-set look", () => {
    const looks = createViewLooks(part(HOOK));
    looks.setHost("hook", { mode: "realistic", environment: "outdoor" });
    looks.beginPick("hook", "workshop");
    expect(looks.lookOf("hook").style).toBe("workshop");
    looks.cancelPick("hook");
    expect(looks.lookOf("hook").style).toBe("outdoor");
  });
  it("setMainPick clears the main tab's host values and pending pick, and null unpicks", () => {
    const looks = createViewLooks(part(HOOK));
    looks.setHost("hook", { mode: "cel" });
    looks.beginPick("hook", "outdoor");
    looks.setMainPick("workshop");
    looks.commitPick("hook");
    expect(looks.picks()).toEqual({ hook: "workshop" });
    looks.setMainPick(null);
    expect(looks.picks()).toEqual({});
    expect(looks.lookOf("hook").style).toBe("cad");
  });
  it("a carried or stored scene beside CAD or Cel is a host scene, not a pick", () => {
    const carried = createViewLooks(part(HOOK), { viewerState: { renderMode: "cel", environment: "outdoor" } });
    const stored = createViewLooks(part(HOOK), { stored: { mode: "cel", environment: "outdoor" } });
    for (const looks of [carried, stored]) {
      expect(looks.lookOf("hook")).toEqual({ style: "cel", mode: "cel", environment: "outdoor", named: true });
      expect(looks.picks()).toEqual({ hook: "cel" });
      expect(looks.captureEnvironment()).toBe("studio");
    }
  });
  it("a scene with no mode beside it is kept as a host scene: still CAD, no pick", () => {
    const stateOnly = createViewLooks(part(HOOK), { viewerState: { environment: "outdoor" } });
    const storeOnly = createViewLooks(part(HOOK), { stored: { mode: null, environment: "outdoor" } });
    for (const looks of [stateOnly, storeOnly]) {
      expect(looks.lookOf("hook")).toEqual({ style: "cad", mode: "cad", environment: "outdoor", named: true });
      expect(looks.picks()).toEqual({});
      looks.setHost("hook", { mode: "realistic" });
      expect(looks.lookOf("hook").style).toBe("outdoor");
    }
  });
  it("a state's scene outranks the stored one, and takes the stored mode", () => {
    const from = (mode) => createViewLooks(part(HOOK), { viewerState: { environment: "outdoor" }, stored: { mode, environment: "workshop" } });
    expect(from("realistic").picks()).toEqual({ hook: "outdoor" });
    expect(from("cel").lookOf("hook")).toEqual({ style: "cel", mode: "cel", environment: "outdoor", named: true });
    expect(from(null).lookOf("hook").environment).toBe("outdoor");
  });
  it("a scene with no mode never replaces the scene the main tab's style names", () => {
    const views = { ...HOOK, hook: { default: true, style: "workshop" } };
    const looks = createViewLooks(part(views), { stored: { mode: null, environment: "outdoor" } });
    expect(looks.lookOf("hook").style).toBe("workshop");
  });
  it("realistic keeps the scene of a tab already realistic, and uses the unnamed one elsewhere", () => {
    const looks = createViewLooks(part(HOOK, { environment: "outdoor" }));
    looks.setHost("showcase", { mode: "realistic" });
    expect(looks.lookOf("showcase").style).toBe("workshop");
    looks.setHost("hook", { mode: "realistic" });
    expect(looks.lookOf("hook")).toEqual({ style: "outdoor", mode: "realistic", environment: "outdoor", named: false });
    looks.setHost("hook", { mode: "realistic" }); // still nobody's choice of scene
    expect(looks.lookOf("hook").named).toBe(false);
  });
  it("a kept scene lasts only while the tab stays realistic", () => {
    for (const redundant of [true, false]) {
      const looks = createViewLooks(part(HOOK));
      if (redundant) looks.setHost("showcase", { mode: "realistic" });
      looks.setHost("showcase", { mode: "cel" });
      looks.setHost("showcase", { mode: "realistic" });
      expect(looks.lookOf("showcase").style).toBe("studio");
    }
  });
  it("realistic pins a tab that follows the main one, scene included", () => {
    const looks = outdoorPick();
    looks.setHost("lid", { mode: "realistic" });
    looks.setMainPick("cel");
    expect(looks.lookOf("lid").style).toBe("outdoor");
  });
  it("realistic under a forced look never takes the forced scene as the tab's own", () => {
    const looks = createViewLooks(part(HOOK), { force: "outdoor" });
    looks.setHost("hook", { mode: "realistic" });
    looks.setForce(null);
    expect(looks.lookOf("hook").style).toBe("studio");
  });
  it("setHost returns an undo: the values before it, or none", () => {
    const looks = createViewLooks(part(HOOK));
    looks.setHost("hook", { environment: "workshop" })();
    expect(looks.lookOf("hook").named).toBe(false);
    looks.setHost("hook", { mode: "realistic", environment: "outdoor" });
    looks.setHost("hook", { environment: "workshop" })();
    expect(looks.lookOf("hook").style).toBe("outdoor");
  });
  it("an undo that a later value has overtaken does nothing", () => {
    const looks = createViewLooks(part(HOOK));
    const undo = looks.setHost("hook", { mode: "cel" });
    looks.setHost("hook", { mode: "realistic", environment: "outdoor" });
    undo();
    expect(looks.lookOf("hook").style).toBe("outdoor");
  });
  it("ignores unknown ids everywhere", () => {
    const looks = createViewLooks(part(HOOK), { force: "nope", viewerState: { renderMode: "nope", environment: "nope" } });
    looks.beginPick("hook", "nope"); looks.commitPick("hook");
    looks.setMainPick("nope");
    looks.setHost("hook", { mode: "nope", environment: "toString" });
    expect(looks.lookOf("hook")).toEqual({ style: "cad", mode: "cad", environment: "studio", named: false });
    expect(looks.picks()).toEqual({});
  });
});
