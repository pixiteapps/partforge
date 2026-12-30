// Edge lines where they meet the frame. The stamp holds a sample past the left or top border to
// that border, so a line leaving there must be clipped first or it runs on along the border.
import { describe, expect, test } from "vitest";
import { drawEdges } from "../src/framework/softrender/edges.js";

const W = 60, H = 40;
// Segments given in pixels already, all at depth 1 and in front of everything.
const cam = { project(x, y, z, out) { out[0] = x; out[1] = y; out[2] = z; } };

/** The `[x, y]` pixels a 2 px line from `a` to `b` marks. */
function marked(a, b) {
  const color = new Float32Array(W * H * 3);
  drawEdges(color, { width: W, height: H, depth: new Float32Array(W * H).fill(Infinity) }, cam, [...a, 1, ...b, 1], [1, 1, 1], 1, 2, 1, 0);
  return Array.from({ length: W * H }, (_, k) => k).filter((k) => color[k * 3] > 0).map((k) => [k % W, Math.floor(k / W)]);
}

describe("a line leaving the frame marks the border only where it leaves", () => {
  test.each([
    ["left", [30, 5], [-60, 35], 0, 1, 15],
    ["top", [5, 30], [55, -70], 1, 0, 20],
    ["right", [30, 5], [120, 35], 0, 1, 15],
    ["bottom", [5, 10], [55, 110], 1, 0, 20],
  ])("%s", (side, a, b, across, along, leaves) => {
    const border = { left: 0, top: 0, right: W - 1, bottom: H - 1 }[side];
    const onBorder = marked(a, b).filter((p) => p[across] === border).map((p) => p[along]);
    expect(onBorder.length).toBeGreaterThan(0);
    for (const at of onBorder) expect(Math.abs(at + 0.5 - leaves)).toBeLessThan(5);
  });
});

test("a line that only cuts across a corner is drawn inside it", () => {
  // x + y = 10, both ends well outside
  const pixels = marked([-40, 50], [50, -40]);
  for (let x = 0; x < 10; x++) expect(pixels).toContainEqual([x, 9 - x]);
  for (const [x, y] of pixels) expect(Math.abs(x + y + 1 - 10)).toBeLessThan(4);
});

test("a line that passes a corner outside the frame marks nothing", () => {
  expect(marked([-40, 30], [30, -40])).toEqual([]);
});
