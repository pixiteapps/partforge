import { describe, expect, test } from "vitest";
import { traceOutlines } from "../src/framework/trace/outline.js";
import { NONE } from "../src/framework/trace/label-map.js";
import { mapOf, ringArea, segmentPairing, shapeArea } from "./helpers/trace-fixtures.js";

const has = (ring, [x, y]) => ring.some((p) => p[0] === x && p[1] === y);

describe("trace outlines", () => {
  test("one square gives one 4-point ring, clockwise on screen (counter-clockwise y-up)", () => {
    const { shapes, stats } = traceOutlines(mapOf(["....", ".00.", ".00.", "...."]), 0);
    expect([...shapes.keys()]).toEqual([0]);
    const [[outer, ...holes]] = shapes.get(0);
    expect(holes).toEqual([]);
    expect(outer).toHaveLength(4);
    for (const c of [[1, 1], [3, 1], [3, 3], [1, 3]]) expect(has(outer, c)).toBe(true);
    expect(ringArea(outer)).toBe(4);
    expect(stats).toMatchObject({ chains: 1, points: 4, unsimplified: 0 });
  });

  test("NONE has no entry, and a map with no colour gives no shapes", () => {
    expect(traceOutlines(mapOf(["..", ".."]), 0).shapes.size).toBe(0);
    expect(traceOutlines(mapOf(["0."]), 0).shapes.has(NONE)).toBe(false);
  });

  test("a square with a hole gives one region with one hole, wound the other way", () => {
    const { shapes } = traceOutlines(mapOf(["00000", "00000", "00.00", "00000", "00000"]), 0);
    const regions = shapes.get(0);
    expect(regions).toHaveLength(1);
    const [outer, hole] = regions[0];
    expect(regions[0]).toHaveLength(2);
    expect(ringArea(outer)).toBe(25);
    expect(ringArea(hole)).toBe(-1);
  });

  test("two labels side by side share their middle chain, point for point, reversed", () => {
    const { shapes } = traceOutlines(mapOf(["0011", "0011", "0011"]), 0);
    const a = shapes.get(0)[0][0], b = shapes.get(1)[0][0];
    const shared = (ring) => ring.filter((p) => p[0] === 2);
    expect(shared(a)).toHaveLength(2);
    expect(shared(a).map(String).sort()).toEqual(shared(b).map(String).sort());
    expect(segmentPairing(shapes)).toMatchObject({ doubled: 0, paired: 2 });
  });

  test("a wavy boundary between two labels is the same points in both, at a large smooth", () => {
    const rows = [];
    for (let y = 0; y < 30; y++) {
      const edge = 15 + Math.round(4 * Math.sin(y / 3));
      rows.push("0".repeat(edge) + "1".repeat(30 - edge));
    }
    const { shapes } = traceOutlines(mapOf(rows), 2);
    const pairing = segmentPairing(shapes);
    expect(pairing.doubled).toBe(0);
    expect(pairing.paired).toBeGreaterThan(2);
    // Everything not shared is the image border: 4 straight sides, cut at the two junctions.
    expect(pairing.silhouette).toBe(6);
    expect(shapeArea(shapes.get(0)) + shapeArea(shapes.get(1))).toBeCloseTo(900, 9);
  });

  test("three labels meeting at a corner give a junction that survives simplification unmoved", () => {
    const rows = [];
    for (let y = 0; y < 20; y++) rows.push(y < 10 ? "0".repeat(10) + "1".repeat(10) : "2".repeat(20));
    const { shapes } = traceOutlines(mapOf(rows), 3);
    for (const label of [0, 1, 2]) expect(has(shapes.get(label)[0][0], [10, 10])).toBe(true);
  });

  test("diagonal pixels of one label are two regions, not one pinched region", () => {
    const { shapes } = traceOutlines(mapOf(["01", "10"]), 0);
    expect(shapes.get(0)).toHaveLength(2);
    expect(shapes.get(1)).toHaveLength(2);
    for (const region of [...shapes.get(0), ...shapes.get(1)]) expect(ringArea(region[0])).toBe(1);
  });

  test("a region whose two ends touch at a corner is one ring that leaves the pocket out", () => {
    const { shapes } = traceOutlines(mapOf([
      ".....",
      ".000.",
      ".0.0.",
      ".00..",
      "...0.",
      "....."].map((r, y) => (y === 4 ? "..00." : r))), 0);
    // A C of 0s round a pocket; the pocket is NONE, joined to the outside only at a corner.
    const regions = shapes.get(0);
    expect(shapeArea(regions)).toBe(9);
  });

  test("smoothPx 0 returns the pixel cracks exactly (only collinear points dropped)", () => {
    const { shapes } = traceOutlines(mapOf(["000.", "000.", "0...", "...."]), 0);
    const outer = shapes.get(0)[0][0];
    expect(outer).toHaveLength(6);
    for (const p of outer) { expect(Number.isInteger(p[0])).toBe(true); expect(Number.isInteger(p[1])).toBe(true); }
    expect(ringArea(outer)).toBe(7);
  });

  test("a large smoothPx never leaves a ring with under 3 points or zero area", () => {
    const rows = [];
    for (let y = 0; y < 24; y++) {
      let row = "";
      for (let x = 0; x < 24; x++) row += (x - 12) ** 2 + (y - 12) ** 2 < 60 ? ((x + y) % 7 < 3 ? "1" : "2") : (y > 20 ? "." : "0");
      rows.push(row);
    }
    for (const smooth of [1, 4, 20, 100]) {
      const { shapes } = traceOutlines(mapOf(rows), smooth);
      for (const regions of shapes.values()) {
        for (const region of regions) {
          expect(ringArea(region[0])).toBeGreaterThan(0);
          for (const ring of region) {
            expect(ring.length).toBeGreaterThanOrEqual(3);
            expect(Math.abs(ringArea(ring))).toBeGreaterThan(0);
          }
        }
      }
      expect(segmentPairing(shapes).doubled).toBe(0);
    }
  });

  test("a simplification that cannot hold is undone and counted", () => {
    // Two thin stripes: at a huge smooth their wavy edges would cross.
    const rows = [];
    for (let y = 0; y < 40; y++) {
      const e = 8 + Math.round(5 * Math.sin(y / 2));
      rows.push("0".repeat(e) + "1".repeat(2) + "2".repeat(30 - e - 2));
    }
    const { shapes, stats } = traceOutlines(mapOf(rows), 50);
    expect(stats.unsimplified).toBeGreaterThan(0);
    expect(shapeArea(shapes.get(1))).toBeGreaterThan(0);
    expect(shapeArea(shapes.get(0)) + shapeArea(shapes.get(1)) + shapeArea(shapes.get(2))).toBeCloseTo(1200, 9);
  });

  test("the same map gives the same outlines twice", () => {
    const rows = ["0011.", "0211.", "0011.", "....."];
    expect(JSON.stringify([...traceOutlines(mapOf(rows), 1).shapes])).toBe(JSON.stringify([...traceOutlines(mapOf(rows), 1).shapes]));
  });

  test("an island in an empty hole stays in the hole when the hole is simplified hard", () => {
    // Colour 0 with a hole of nothing, and a small island of colour 1 near the hole's rim.
    // Simplified to a triangle, the hole would jump over the island and leave it inside colour 0.
    const map = mapOf([
      "000000000000000000000000", "000000000000000000000000", "000000000000000000000000",
      "000000000....00000000000", "000000.........000000000", "00000...........00000000",
      "0000.............0000000", "000.........1.....000000", "000........111.....00000",
      "00.........111.....00000", "00.........111.....00000", "00.................00000",
      "00.................00000", "00.................00000", "000...............000000",
      "000...............000000", "0000.............0000000", "00000...........00000000",
      "0000000.......0000000000", "000000000000000000000000", "000000000000000000000000",
    ]);
    const inRing = ([px, py], ring) => {
      let inside = false;
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    for (const smoothPx of [2, 8, 12, 20]) {
      const { shapes, silhouette } = traceOutlines(map, smoothPx);
      const [outer, ...holes] = shapes.get(0)[0];
      for (const p of shapes.get(1)[0][0]) {
        const inMaterial = inRing(p, outer) && !holes.some((h) => inRing(p, h));
        expect(inMaterial, `smooth ${smoothPx}: island point ${p} is inside colour 0`).toBe(false);
      }
      expect(silhouette).toHaveLength(2);
    }
  });

  test("two separate pieces stay apart when one is simplified hard", () => {
    // A C-shaped piece of colour 0 round a small piece of colour 1, nothing between them.
    const rows = Array.from({ length: 20 }, (_, y) => Array.from({ length: 20 }, (_, x) => {
      const d = Math.sqrt((x - 9.5) ** 2 + (y - 9.5) ** 2);
      if (d < 9 && d > 5.5 && !(x > 12 && Math.abs(y - 9.5) < 3)) return "0";
      return x >= 9 && x < 12 && y >= 3 && y < 5 ? "0" : x >= 6 && x < 8 && y >= 9 && y < 11 ? "1" : ".";
    }).join(""));
    for (const smoothPx of [4, 10, 20]) {
      const { shapes } = traceOutlines(mapOf(rows), smoothPx);
      const island = shapes.get(1)[0][0];
      for (const [outer] of shapes.get(0)) {
        let inside = false;
        const [px, py] = [7, 10];
        for (let i = 0, j = outer.length - 1; i < outer.length; j = i++) {
          const [xi, yi] = outer[i], [xj, yj] = outer[j];
          if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
        }
        expect(inside && island.length > 0, `smooth ${smoothPx}`).toBe(false);
      }
    }
  });
});
