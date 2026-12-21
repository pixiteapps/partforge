// @vitest-environment happy-dom
import { expect, test, vi } from "vitest";
import { createDiagram } from "../src/framework/construction/diagram.js";
import { sectionDrawing } from "../src/framework/construction/drawing.js";

const profile = {
  min: [0, 0],
  max: [60, 40],
  radial: true,
  rings: [
    [
      [0, 0],
      [60, 0],
      [60, 40],
      [0, 40],
    ],
  ],
};

test("a long loft expands in order and keeps selection through dimension changes", () => {
  const panel = document.createElement("section");
  panel.innerHTML = '<span class="count"></span><button class="zoom-selection"></button><nav class="crumbs"></nav><div class="diagram"><svg></svg></div><aside></aside>';
  const proto = Object.getPrototypeOf(document.createElementNS("http://www.w3.org/2000/svg", "text"));
  const original = proto.getComputedTextLength;
  proto.getComputedTextLength = () => 50;
  const select = vi.fn();
  const diagram = createDiagram(panel, select, {
    keys: () => [],
    units: { get: () => "mm", onChange: () => () => {} },
  });
  const nodes = Array.from({ length: 7 }, (_, i) => ({
    id: i + 1,
    op: "profile",
    inputs: [],
    args: [],
    profile,
    label: "Section " + (i + 1),
  }));
  nodes.push({
    id: 8,
    op: "loft",
    sectionCount: 7,
    args: [],
    inputs: nodes.map((n) => ({ id: n.id, role: "section " + n.id })),
  });
  try {
    diagram.draw({ nodes, output: 8 });
    const cards = () => [...panel.querySelectorAll(".node")];
    expect(cards()).toHaveLength(2);
    panel.querySelector("[aria-expanded]").dispatchEvent(new MouseEvent("click"));
    expect(cards()).toHaveLength(9);
    expect(cards()[2].getAttribute("aria-label")).toContain("Section 3");
    cards()[2].dispatchEvent(new MouseEvent("click"));
    expect(select.mock.lastCall[0].id).toBe(3);
    const changed = structuredClone(nodes);
    changed[2].profile = { ...profile, max: [70, 40] };
    diagram.draw({ nodes: changed, output: 8 });
    expect(cards()[2].getAttribute("aria-pressed")).toBe("true");
    expect(cards()[2].getAttribute("aria-label")).toContain("R70");
    expect(cards()[2].querySelector(".profile-axis")).toBeTruthy();
    expect(cards()[2].querySelector(".profile-fill")).toBeTruthy();
  } finally {
    diagram.dispose();
    if (original) proto.getComputedTextLength = original;
    else delete proto.getComputedTextLength;
  }
});

test("dimensioned sections support zoom, refitting and cleanup", () => {
  const host = document.createElement("div");
  host.innerHTML = '<div class="node-orbit"></div>';
  const drawing = sectionDrawing(host, { regions: [[Float64Array.from(profile.rings[0].flat())]] }, profile);
  const sheet = host.querySelector("svg");
  Object.defineProperties(sheet, { clientWidth: { value: 650 }, clientHeight: { value: 410 } });
  drawing.fit();
  expect(sheet.textContent).toContain("Radius 60 mm");
  expect(sheet.textContent).toContain("Height 40 mm");
  const transform = () => sheet.querySelector("g").getAttribute("transform");
  const initial = transform();
  sheet.dispatchEvent(new WheelEvent("wheel", { deltaY: -100 }));
  expect(transform()).not.toBe(initial);
  drawing.fit();
  expect(transform()).toBe(initial);
  drawing.dispose();
  expect(host.querySelector("svg")).toBeNull();
});
