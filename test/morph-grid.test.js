import { describe, expect, test } from "vitest";
import { BALL_COLOR, BAND, CLAMP, H, HALF, N } from "../src/framework/morph/constants.js";
import { normalizeMeshes, signedGrid } from "../src/framework/morph/grid.js";
import { boxSoup } from "./helpers/preview-glb.js";

const coordinate = (i) => -HALF + i * H;
const nearest = (v) => Math.round((v + HALF) / H);

// A box soup with the index array signedGrid expects.
function box(min, max) {
  const { positions, normals } = boxSoup("box", min, max);
  return { positions, normals, indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i) };
}
const cube = (half) => box([-half, -half, -half], [half, half, half]);
const reversed = (mesh) => {
  const indices = mesh.indices.slice();
  for (let t = 0; t < indices.length; t += 3) [indices[t + 1], indices[t + 2]] = [indices[t + 2], indices[t + 1]];
  return { ...mesh, indices };
};

// Two soups as the triangles of one mesh.
const join = (first, second) => ({
  positions: Float32Array.of(...first.positions, ...second.positions),
  indices: Uint32Array.of(...first.indices, ...second.indices.map((i) => i + first.positions.length / 3)),
});

// Exact signed distance from a point to the box [min, max].
function boxDistance(point, min, max) {
  const past = point.map((v, a) => Math.max(min[a] - v, v - max[a]));
  return Math.hypot(...past.map((d) => Math.max(d, 0))) + Math.min(Math.max(...past), 0);
}

// The grid's value at the grid point nearest (x, y, z), and that point.
function at(grid, x, y, z) {
  const [i, j, k] = [x, y, z].map(nearest);
  return { value: grid[i + N * j + N * N * k], point: [i, j, k].map(coordinate) };
}

function eachPoint(grid, visit) {
  for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, o++) {
    visit(grid[o], [coordinate(i), coordinate(j), coordinate(k)]);
  }
}

// Worst error against the box over the grid points within BAND of its surface.
function bandError(grid, min, max) {
  let worst = 0, count = 0;
  eachPoint(grid, (value, point) => {
    const exact = boxDistance(point, min, max);
    if (Math.abs(exact) >= BAND) return;
    count++;
    worst = Math.max(worst, Math.abs(value - exact));
  });
  expect(count).toBeGreaterThan(0);
  return worst;
}

describe("signedGrid", () => {
  test("a solid box is exact within the band and clamped far from it", () => {
    const grid = signedGrid([cube(1)]);
    expect(grid).toBeInstanceOf(Float32Array);
    expect(grid.length).toBe(N ** 3);
    expect(bandError(grid, [-1, -1, -1], [1, 1, 1])).toBeLessThan(1e-4);
    expect(at(grid, 0, 0, 0).value).toBeCloseTo(-CLAMP, 6);
    // The corner of the grid is only 0.26 from this box, so it is not clamped.
    const corner = at(grid, HALF, HALF, HALF);
    expect(Math.abs(corner.value - boxDistance(corner.point, [-1, -1, -1], [1, 1, 1]))).toBeLessThan(0.03);
    expect(at(signedGrid([cube(0.5)]), HALF, HALF, HALF).value).toBeCloseTo(CLAMP, 6);
  });

  test("a point inside two overlapping boxes is inside, as two meshes or as one", () => {
    const left = box([-1, -0.5, -0.5], [0.2, 0.5, 0.5]);
    const right = box([-0.2, -0.5, -0.5], [1, 0.5, 0.5]);
    expect(at(signedGrid([left, right]), 0, 0, 0).value).toBeLessThan(0);
    expect(at(signedGrid([join(left, right)]), 0, 0, 0).value).toBeLessThan(0);
  });

  test("a hollow box is empty in the middle and solid in its wall", () => {
    // One piece with an inner skin, not two pieces.
    const grid = signedGrid([join(cube(1), reversed(cube(0.6)))]);
    expect(at(grid, 0, 0, 0).value).toBeGreaterThan(0);
    expect(at(grid, 0.8, 0, 0).value).toBeLessThan(0);
  });

  test("a thin slab leaks nothing along the grid's columns", () => {
    const grid = signedGrid([box([-1, -1, 0.05], [1, 1, 0.06])]);
    let strays = 0;
    eachPoint(grid, (value, point) => {
      if (value < 0 && boxDistance(point, [-1, -1, 0.05], [1, 1, 0.06]) > BAND) strays++;
    });
    expect(strays).toBe(0);
  });

  test("distances beyond the band do not wrap from one side of the grid to the other", () => {
    // A small box against the +x side: the -x side of the grid is far from it.
    const grid = signedGrid([box([0.8, -0.2, -0.2], [1, 0.2, 0.2])]);
    let least = Infinity;
    eachPoint(grid, (value, [x]) => { if (x === -HALF) least = Math.min(least, value); });
    expect(least).toBeCloseTo(CLAMP, 6);
  });

  test("the same meshes give the same bytes", () => {
    const meshes = [cube(1), box([-0.3, -0.3, -1], [0.3, 0.3, 1])];
    expect(Buffer.from(signedGrid(meshes).buffer)).toEqual(Buffer.from(signedGrid(meshes).buffer));
  });
});

describe("normalizeMeshes", () => {
  test("centres on the bounding box, scales the longest half-side to 1 and fills in indices", () => {
    const soup = { ...boxSoup("a", [10, 20, 30], [14, 22, 31]), color: 0x123456 };
    const before = soup.positions.slice();
    const { meshes: [mesh], center, scale } = normalizeMeshes([soup]);
    expect(center).toEqual([12, 21, 30.5]);
    expect(scale).toBe(0.5);
    expect(mesh.positions).toBeInstanceOf(Float32Array);
    expect([Math.min(...mesh.positions), Math.max(...mesh.positions)]).toEqual([-1, 1]);
    expect(mesh.indices).toBeInstanceOf(Uint32Array);
    expect([...mesh.indices]).toEqual([...Array(36).keys()]);
    expect(mesh.normals).toEqual(soup.normals);
    expect(mesh.color).toBe(0x123456);
    expect(soup.positions).toEqual(before);
  });

  test("keeps given indices, and a mesh without normals or a color gets null and the ball color", () => {
    const { positions, indices } = cube(1);
    const { meshes: [mesh] } = normalizeMeshes([{ positions, indices }]);
    expect(mesh.indices).toEqual(indices);
    expect(mesh.normals).toBeNull();
    expect(mesh.color).toBe(BALL_COLOR);
  });

  test("refuses a mesh with nothing to measure", () => {
    const broken = cube(1);
    broken.positions = broken.positions.slice();
    broken.positions[4] = NaN;
    const point = { positions: new Float32Array(9).fill(2), indices: Uint32Array.of(0, 1, 2) };
    for (const meshes of [[], [broken], [point], [{ positions: new Float32Array(0) }]]) {
      expect(() => normalizeMeshes(meshes)).toThrow(/morph: empty mesh/);
    }
  });
});
