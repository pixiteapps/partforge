import { expect, test } from "vitest";
import { buildTree } from "../../../src/framework/panel/model.js";
import { computeState, AUTO_OPEN_MAX_SECTIONS } from "../../../src/framework/panel/panel-state.js";

const group = (over = {}) => ({ kind: "group", children: [], ...over });
const control = (key, over = {}) => ({ kind: "control", key, type: "slider", ...over });

const tree = () => buildTree([
  group({ id: "s", children: [
    control("gate", { type: "checkbox", on: 1 }),
    group({ id: "s/g", bare: true, when: { gate: { gt: 0 } }, children: [control("inner")] }),
    control("plain"),
  ] }),
]);

test("a control with no condition is visible and enabled", () => {
  const st = computeState(tree(), { params: { gate: 0, inner: 1, plain: 2 }, relevant: null });
  expect(st.get("s/2")).toMatchObject({ visible: true, disabled: false, dimmed: false });
});

test("a group whose condition is false is not visible", () => {
  const st = computeState(tree(), { params: { gate: 0, inner: 1, plain: 2 }, relevant: null });
  expect(st.get("s/g").visible).toBe(false);
});

test("a false group takes its subtree with it", () => {
  const st = computeState(tree(), { params: { gate: 0, inner: 1, plain: 2 }, relevant: null });
  expect(st.get("s/g/0").visible).toBe(false);
});

test("flipping the gate reveals the group and its children", () => {
  const st = computeState(tree(), { params: { gate: 1, inner: 1, plain: 2 }, relevant: null });
  expect(st.get("s/g").visible).toBe(true);
  expect(st.get("s/g/0").visible).toBe(true);
});

test("whenFalse:disable disables in place instead of hiding", () => {
  const t = buildTree([group({ id: "s", children: [
    control("a", { when: { m: "x" }, whenFalse: "disable" }),
  ] })]);
  const st = computeState(t, { params: { m: "y" }, relevant: null });
  expect(st.get("s/0")).toMatchObject({ visible: true, disabled: true });
});

test("relevance dims but never hides or disables", () => {
  const st = computeState(tree(), { params: { gate: 1 }, relevant: new Set(["gate"]) });
  expect(st.get("s/0").dimmed).toBe(false);       // gate is relevant
  expect(st.get("s/2")).toMatchObject({ dimmed: true, visible: true, disabled: false });
});

test("a non-Set relevant value means everything is relevant", () => {
  const st = computeState(tree(), { params: { gate: 1 }, relevant: Symbol("all") });
  expect(st.get("s/2").dimmed).toBe(false);
});

test("a section is dimmed-hidden when every control in it is irrelevant", () => {
  // The .section-hidden behavior applyRelevance had at controls.js:24-27.
  const st = computeState(tree(), { params: { gate: 1 }, relevant: new Set(["elsewhere"]) });
  expect(st.get("s").dimmed).toBe(true);
});

test("a section with at least one relevant control is not dimmed", () => {
  const st = computeState(tree(), { params: { gate: 1 }, relevant: new Set(["plain"]) });
  expect(st.get("s").dimmed).toBe(false);
});

test("a section holding only a picker counts the keys its bundles write", () => {
  // The hand parts put their Shape picker in a section of its own. With no control
  // keys it used to dim under any relevance set, so the picker was never shown.
  const t = buildTree([group({ id: "p", children: [{ kind: "preset", presets: { A: { od: 1 }, B: { h: 2 } } }] })]);
  expect(computeState(t, { params: {}, relevant: new Set(["h"]) }).get("p").dimmed).toBe(false);
  expect(computeState(t, { params: {}, relevant: new Set(["anything"]) }).get("p").dimmed).toBe(true);
  expect(computeState(t, { params: {}, relevant: null }).get("p").dimmed).toBe(false);
});

test("a preset node never dims — relevance only applies to controls", () => {
  const t = buildTree([group({ id: "p", children: [
    { kind: "preset", presets: { A: {} } },
    control("od"),
  ] })]);
  const st = computeState(t, { params: {}, relevant: new Set(["elsewhere"]) });
  expect(st.get("p/0").dimmed).toBe(false);   // the picker
  expect(st.get("p/1").dimmed).toBe(true);    // the control
});

test("only a TOP-LEVEL group reports dimmedSection — inner groups just dim", () => {
  const st = computeState(tree(), { params: { gate: 1 }, relevant: new Set(["elsewhere"]) });
  expect(st.get("s").dimmedSection).toBe(true);
  expect(st.get("s/g").dimmedSection).toBe(false);
});

test("a disabled group disables every control inside it, not just itself", () => {
  // Pins the fix for the order-dependent input-disabling bug: render.js used to
  // apply `disabled` to descendant inputs itself, walking `nodeEls` in
  // insertion order — a later sibling pass (or a child's own pass) could
  // silently re-enable an input a group had just disabled. Propagating
  // `disabled` through computeState instead makes the state itself the source
  // of truth, so render.js only ever needs to read a leaf's own `disabled`.
  const t = buildTree([group({ id: "g", when: { m: "x" }, whenFalse: "disable", children: [
    control("a"),
    group({ id: "g/inner", bare: true, children: [control("b")] }),
  ] })]);
  const st = computeState(t, { params: { m: "y" }, relevant: null });
  expect(st.get("g").disabled).toBe(true);
  expect(st.get("g/0").disabled).toBe(true);       // control "a"
  expect(st.get("g/inner").disabled).toBe(true);   // inner group
  expect(st.get("g/inner/0").disabled).toBe(true); // control "b", two levels down
});

const sections = (n, over = {}) =>
  buildTree(Array.from({ length: n }, (_, i) =>
    group({ id: `s${i}`, collapsed: "auto", children: [control(`k${i}`)], ...over })));

const openOf = (tree) => {
  const st = computeState(tree, { params: {}, relevant: null });
  return tree.map((s) => st.get(s.id).open);
};

test("the threshold is three sections", () => {
  expect(AUTO_OPEN_MAX_SECTIONS).toBe(3);
});

test("a panel at or under the threshold opens every auto container", () => {
  expect(openOf(sections(1))).toEqual([true]);
  expect(openOf(sections(3))).toEqual([true, true, true]);
});

test("a panel over the threshold closes every auto container", () => {
  expect(openOf(sections(4))).toEqual([false, false, false, false]);
});

test("an explicit `collapsed` always beats the heuristic, both ways", () => {
  expect(openOf(sections(1, { collapsed: true }))).toEqual([false]);
  expect(openOf(sections(5, { collapsed: false })).slice(0, 1)).toEqual([true]);
});

test("nested auto groups follow the same panel-wide decision", () => {
  const tree = buildTree([group({ id: "s", collapsed: "auto", children: [
    group({ id: "s/a", title: "Advanced", collapsed: "auto", children: [control("x")] }),
  ] })]);
  const st = computeState(tree, { params: {}, relevant: null });
  expect(st.get("s").open).toBe(true);
  expect(st.get("s/a").open).toBe(true);
});

test("a bare group is always open — it has no disclosure of its own", () => {
  const tree = buildTree([group({ id: "s", children: [
    group({ id: "s/b", bare: true, children: [control("x")] }),
  ] })]);
  expect(computeState(tree, { params: {}, relevant: null }).get("s/b").open).toBe(true);
});

// partforge-cloud feedback #341: a section of measuring diagrams, drawn by a custom
// control whose key no build reads, was display:none on every real mount.
test("a custom control is never irrelevant, so its section stays", () => {
  const t = buildTree([
    group({ id: "guide", children: [control("guideNote", { type: "custom" })] }),
    group({ id: "mixed", children: [control("plain"), control("art", { type: "custom" })] }),
  ]);
  const st = computeState(t, { params: {}, relevant: new Set(["elsewhere"]) });
  expect(st.get("guide")).toMatchObject({ visible: true, dimmed: false, dimmedSection: false });
  expect(st.get("guide/0").dimmed).toBe(false);
  expect(st.get("mixed").dimmedSection).toBe(false);
  expect(st.get("mixed/0").dimmed).toBe(true);    // an ordinary control beside it still dims
  expect(st.get("mixed/1").dimmed).toBe(false);
});

test("a custom control's own `when` still hides it", () => {
  const t = buildTree([group({ id: "s", children: [control("art", { type: "custom", when: { m: "x" } })] })]);
  const st = computeState(t, { params: { m: "y" }, relevant: new Set(["elsewhere"]) });
  expect(st.get("s/0").visible).toBe(false);
});
