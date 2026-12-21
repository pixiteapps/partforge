import { afterEach, expect, test, vi } from "vitest";
import { assistance } from "../src/framework/construction/assistance.js";
import { foldLabels } from "../src/framework/construction/fold-labels.js";

function setup(request) {
  const assistant = assistance({ request, part: "base", parameters: () => ({}) }, vi.fn());
  function draw(nodes) {
    assistant.draw(nodes, foldLabels({ nodes }).cards);
  }
  return { assistant, draw };
}
afterEach(() => vi.restoreAllMocks());
const box = id => ({ id, op: "box", inputs: [], args: [] });
const tick = () => new Promise(resolve => setTimeout(resolve, 0));

test("opening a graph loads saved names and names only untitled operations", async () => {
  const nodes = [
    box(1), box(2), box(3),
    { id: 4, op: "label", inputs: [{ id: 3, role: "body" }], args: ["Base"] },
    { ...box(5), op: "profile", label: "Outer profile" },
    { ...box(6), op: "screwHole", hole: { title: "M3 Countersunk Hole" } },
  ];
  const saved = new Map();
  const request = vi.fn(async ({ action, keys, nodes }) => {
    if (action === "load") {
      saved.set(keys[0], { key: keys[0], name: "Custom", manual: true });
      return { labels: [...saved.values()] };
    }
    const labels = nodes.map(({ key }) => ({ key, name: "Mount" }));
    for (const label of labels) saved.set(label.key, label);
    return { labels };
  });
  const { draw, assistant } = setup(request);
  draw(nodes);
  await tick();
  expect(request.mock.calls[1][0]).toMatchObject({ action: "name", force: false, nodes: [{ id: 2 }] });
  expect(assistant.label(nodes[0])).toBe("Custom");
  expect(assistant.label(nodes[1])).toBe("Mount");
  assistant.dispose();
  setup(request).draw(nodes);
  await tick();
  expect(request.mock.calls.map(([m]) => m.action)).toEqual(["load", "name", "load"]);
});

test("naming runs in batches and redraws don't automatically retry failed requests", async () => {
  const nodes = Array.from({ length: 25 }, (_, i) => box(i + 1));
  const batches = [];
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { draw } = setup(async ({ action, nodes }) => {
    if (action === "load") return { labels: [] };
    batches.push(nodes.length);
    if (nodes.length === 1) throw new Error("Offline");
    return { labels: nodes.map(({ key }) => ({ key, name: "Mount" })) };
  });
  draw(nodes);
  await tick();
  expect(warn).toHaveBeenCalledWith(expect.any(String), "Offline");
  draw(nodes.map(n => ({ ...n, args: [{ width: 42 }] })));
  await tick();
  expect(batches).toEqual([24, 1]);
});

test("a failed load never triggers paid naming", async () => {
  const request = vi.fn().mockRejectedValue(new Error("Offline"));
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { draw } = setup(request);
  draw([box(1)]);
  await tick();
  expect(request).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith(expect.any(String), "Offline");
});

test("closing the graph aborts naming and prevents further batches", async () => {
  const pending = Promise.withResolvers();
  const request = vi.fn(async ({ action }) => action === "load" ? { labels: [] } : pending.promise);
  const { draw, assistant } = setup(request);
  draw(Array.from({ length: 25 }, (_, i) => box(i + 1)));
  await tick();
  const [batch, signal] = request.mock.calls[1];
  assistant.dispose();
  expect(signal.aborted).toBe(true);
  pending.resolve({ labels: [{ key: batch.nodes[0].key, name: "Late" }] });
  await tick();
  expect(assistant.label(box(1))).toBeUndefined();
  expect(request).toHaveBeenCalledTimes(2);
});
