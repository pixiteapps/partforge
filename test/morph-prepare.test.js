import { readFile } from "node:fs/promises";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { decodePreviewGlb } from "../src/framework/gltf/decode-preview.js";
import { BALL_COLOR, FAT, H, HALF, LIMITS, MAX_EDGE, N } from "../src/framework/morph/constants.js";
import { ballRadius, growField, sampleGrid, sealGrid, shrinkField } from "../src/framework/morph/field.js";
import { signedGrid } from "../src/framework/morph/grid.js";
import { createNets } from "../src/framework/morph/nets.js";
import { prepareShape } from "../src/framework/morph/prepare.js";
import { boxSoup, sliverCylinder } from "./helpers/preview-glb.js";

const HOLLOW = 0.6; // half-side of the empty inside of the slit box
const box = (min, max) => boxSoup("box", min, max);

// The skin of a solid made of blocks: `filled(x, y, z)` says whether the block
// around a point is solid, and `cuts` are the planes between blocks on each axis.
// One closed mesh, with no faces inside the solid.
function blocks(cuts, filled) {
  const positions = [];
  const middleOf = (axis, i) => (cuts[axis][i] + cuts[axis][i + 1]) / 2;
  const solidAt = (cell) => cell.every((i, axis) => i >= 0 && i < cuts[axis].length - 1)
    && filled(...cell.map((i, axis) => middleOf(axis, i)));
  for (let i = 0; i < cuts[0].length - 1; i++) for (let j = 0; j < cuts[1].length - 1; j++) for (let k = 0; k < cuts[2].length - 1; k++) {
    const cell = [i, j, k];
    if (!solidAt(cell)) continue;
    for (let axis = 0; axis < 3; axis++) for (const side of [0, 1]) {
      const beside = cell.with(axis, cell[axis] + (side ? 1 : -1));
      if (solidAt(beside)) continue;
      const next = (axis + 1) % 3, last = (axis + 2) % 3;
      const corner = (a, b) => {
        const at = [...cell];
        at[axis] += side; at[next] += a; at[last] += b;
        return at.map((c, ax) => cuts[ax][c]);
      };
      const quad = [corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1)];
      if (!side) quad.reverse();
      for (const c of [0, 1, 2, 0, 2, 3]) positions.push(...quad[c]);
    }
  }
  return { positions: Float32Array.from(positions) };
}

const SOLID = [box([-1, -1, -1], [1, 1, 1])];
// A box with walls 0.4 thick and a slit 0.1 wide through its top wall.
const wallCuts = [-1, -HOLLOW, HOLLOW, 1];
const SLIT = [blocks([[-1, -HOLLOW, -0.05, 0.05, HOLLOW, 1], wallCuts, wallCuts], (x, y, z) => {
  const inHollow = Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) < HOLLOW;
  const inSlit = Math.abs(x) < 0.05 && Math.abs(y) < HOLLOW && z > 0;
  return !inHollow && !inSlit;
})];
const PROPELLER_BOXES = [
  [[-1, -0.12, -0.02], [1, 0.12, 0.02]],
  [[-0.12, -1, -0.02], [0.12, 1, 0.02]],
  [[-0.2, -0.2, -0.15], [0.2, 0.2, 0.15]],
];
const PROPELLER = PROPELLER_BOXES.map(([min, max]) => box(min, max));
// A cube with one long thin blade, from x = `root` to 1.
const oneBlade = (root) => [blocks([[-1, root, 1], [-0.25, -0.02, 0.02, 0.25], [-0.25, -0.02, 0.02, 0.25]],
  (x, y, z) => x < root || Math.max(Math.abs(y), Math.abs(z)) < 0.02)];
// Two pieces of different colors that meet at x = 0.
const BUTTED = [
  { ...box([-1, -0.25, -0.25], [0, 0.25, 0.25]), color: 0xff0000 },
  { ...box([0, -0.25, -0.25], [1, 0.25, 0.25]), color: 0x0000ff },
];
// Thin walls around an empty middle: a box open at the top, with a heavy rim there, and a
// crate, which has a window through each side.
const RIMMED = [blocks([[-1, -0.93, -0.6, 0.6, 0.93, 1], [-1, -0.93, -0.6, 0.6, 0.93, 1], [-1, -0.93, 0.6, 1]], (x, y, z) => (
  z < -0.93 || Math.max(Math.abs(x), Math.abs(y)) > (z > 0.6 ? 0.6 : 0.93)))];
const crateCuts = [-1, -0.92, -0.4, 0.4, 0.92, 1];
const CRATE = [blocks([crateCuts, crateCuts, [-1, -0.92, -0.3, 0.3, 1]], (x, y, z) => (
  z < -0.92 || (Math.max(Math.abs(x), Math.abs(y)) > 0.92 && (Math.min(Math.abs(x), Math.abs(y)) > 0.4 || Math.abs(z) > 0.3))))];
// A large piece and a small one as far off as a frame allows.
const FAR_APART = [box([-1, -1, -1], [0, 0, 0]), box([0.85, 0.85, 0.85], [1, 1, 1])];
// Equal pieces, all out of the ball's reach.
const CORNERS = [-1, 0.7].flatMap((x) => [-1, 0.7].map((y) => box([x, y, -0.15], [x + 0.3, y + 0.3, 0.15])));
const INPUTS = { "solid box": SOLID, "slit box": SLIT, propeller: PROPELLER, "butted boxes": BUTTED, "boxes far apart": FAR_APART };
const NAMES = Object.keys(INPUTS);

const field = new Float32Array(N ** 3);
const nets = createNets();
const surfaceAt = (shape, k, time = 0) => {
  growField(shape, k, time, field);
  return nets.run(field);
};
// Calls visit(x, y, z, i) for the first `count` points of an array of them.
function eachPoint(array, visit, count = array.length / 3) {
  for (let i = 0; i < count; i++) visit(array[3 * i], array[3 * i + 1], array[3 * i + 2], i);
}
// How many separate surfaces a triangle list makes.
function pieces({ vertices, indexCount }) {
  const parent = Uint32Array.from({ length: vertices }, (_, i) => i);
  const root = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let t = 0; t < indexCount; t += 3) {
    parent[root(nets.indices[t])] = root(nets.indices[t + 1]);
    parent[root(nets.indices[t])] = root(nets.indices[t + 2]);
  }
  return new Set(Array.from(parent, (_, i) => root(i))).size;
}

// How many separate bodies a field holds. Two grid points inside it are joined when they
// are corners of one cell, since the goo's surface has one vertex there for both.
function islands(field) {
  const left = new Uint8Array(field.length);
  for (let o = 0; o < field.length; o++) if (field[o] < 0) left[o] = 1;
  const queue = new Int32Array(field.length);
  const near = [-1, 0, 1], around = near.flatMap((k) => near.flatMap((j) => near.map((i) => i + N * j + N * N * k)));
  let count = 0;
  for (let start = left.indexOf(1); start >= 0; start = left.indexOf(1, start)) {
    count++;
    left[start] = 0;
    queue[0] = start;
    // The goo never reaches the grid's edge, so every point here has all its neighbours.
    for (let head = 0, queued = 1; head < queued; head++) for (let n = 0; n < around.length; n++) {
      const next = queue[head] + around[n];
      if (!left[next]) continue;
      left[next] = 0;
      queue[queued++] = next;
    }
  }
  return count;
}

// How many edges of a triangle list are not shared by exactly two triangles.
// `corner(i)` names the point at corner i. Edges of no length do not count.
function oddEdges(corners, corner) {
  const uses = new Map();
  for (let i = 0; i < corners; i++) {
    const a = corner(i), b = corner(i % 3 === 2 ? i - 2 : i + 1);
    if (a === b) continue;
    const edge = a < b ? `${a}|${b}` : `${b}|${a}`;
    uses.set(edge, (uses.get(edge) ?? 0) + 1);
  }
  return [...uses.values()].filter((count) => count !== 2).length;
}

const fixture = async (name) => (await decodePreviewGlb(await readFile(new URL(`fixtures/morph/${name}.glb`, import.meta.url)))).meshes;
const FIXTURES = ["planter", "gearbox", "propeller", "lattice-box"];

const shapes = {};
beforeAll(() => { for (const name of NAMES) shapes[name] = prepareShape(INPUTS[name]); });

describe("the goo surface", () => {
  test.each(NAMES)("%s: starts as a wobbling ball on the forge's middle", (name) => {
    const { middle } = shapes[name];
    for (const time of [0, 2.3]) {
      const { vertices } = surfaceAt(shapes[name], 0, time);
      expect(vertices).toBeGreaterThan(1000);
      let worst = 0;
      eachPoint(nets.positions, (x, y, z) => {
        worst = Math.max(worst, Math.abs(Math.hypot(x - middle[0], y - middle[1], z - middle[2]) - 0.66));
      }, vertices);
      expect(worst).toBeLessThan(0.12);
    }
  });

  test("a lopsided forge still starts as a whole ball, not one cut off by the grid", () => {
    const shape = prepareShape(oneBlade(-0.5)); // its area centre is at x = -0.61
    for (const time of [0, 0.9, 2.3, 4.1, 7.7]) {
      const { indexCount } = surfaceAt(shape, 0, time);
      expect(indexCount).toBeGreaterThan(1000);
      expect(oddEdges(indexCount, (i) => nets.indices[i])).toBe(0);
    }
  });

  test("a few layers at a time make the same field", () => {
    const shape = shapes["slit box"];
    growField(shape, 0.6, 1.7, field);
    const inParts = new Float32Array(N ** 3);
    for (const [first, end] of [[0, 5], [5, 40], [40, N]]) growField(shape, 0.6, 1.7, inParts, first, end);
    expect(inParts).toEqual(field);
  });

  test.each(["solid box", "propeller"])("%s: outside faces are where they will end from the start, not off by part of a cell", (name) => {
    // The outside is what a point well clear of the surface can be reached from.
    const { grid, sealed } = shapes[name];
    let worst = 0, count = 0;
    sealed.forEach((value, o) => {
      const at = [o % N, Math.floor(o / N) % N, Math.floor(o / (N * N))].map((i) => -HALF + i * H);
      const beyond = Math.max(...at.map(Math.abs)) > 1; // over a face of the box, or a blade's end
      const fat = grid[o] - FAT;
      if (!beyond || Math.abs(fat) >= H) return;
      count++;
      worst = Math.max(worst, Math.abs(value - fat));
    });
    expect(count).toBeGreaterThan(50);
    expect(worst).toBeLessThan(1e-6);
  });

  test.each(NAMES)("%s: ends as the forge grown by FAT", (name) => {
    const { grid } = shapes[name];
    growField(shapes[name], 1, 1.7, field);
    let worst = 0, count = 0;
    field.forEach((value, o) => {
      const fat = grid[o] - FAT;
      if (Math.abs(fat) >= 0.1) return;
      count++;
      worst = Math.max(worst, Math.abs(value - fat));
    });
    expect(count).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(1e-3);
  });

  // Two surfaces that melt together can form a drop in the gap between them just before they
  // meet: a few cells, one point off, for a frame. A hexagonal tube of the wrong size shows
  // one, and so does a cube of thin bars; it is how the smooth join looks, not a wall coming
  // too early. No shape here does.
  const early = [0.3, 0.4, 0.45, 0.5];
  test.each([
    ["rimmed box", 1, () => RIMMED, [...early, 0.7, 0.75, 0.8, 0.9]],
    ["crate", 1, () => CRATE, [...early, 0.6, 0.8]],
    ["boxes far apart", 2, () => FAR_APART, [0.3, 0.5, 0.8]],
    ["four corners", 4, () => CORNERS, [0.3, 0.4, 0.45, 0.5, 0.6]],
    ...FIXTURES.map((name) => [name, 1, () => fixture(name), [0.35, 0.5, 0.8]]),
  ])("%s: never has more pieces than at the end, %i", async (_, pieces, meshes, moments) => {
    const shape = prepareShape(await meshes());
    growField(shape, 1, 0, field);
    expect(islands(field)).toBe(pieces);
    const broken = [];
    for (const k of moments) for (const time of [0, 2.3]) {
      growField(shape, k, time, field);
      const count = islands(field);
      if (count > pieces) broken.push(`${count} at k = ${k}`);
    }
    expect(broken).toEqual([]);
  });

  test("two boxes whose goo meets only at a corner: neither shows before the goo can have got there", () => {
    const { sealed, way, middle } = prepareShape([box([-1, -1, -1], [0.3, 0.3, -0.8]), box([0.4, 0.4, -0.7], [1, 1, 0.4])]);
    let early = 0, count = 0;
    sealed.forEach((value, o) => {
      if (!(value < 0)) return;
      count++;
      const at = [o % N, Math.floor(o / N) % N, Math.floor(o / (N * N))].map((i) => -HALF + i * H);
      early = Math.max(early, Math.hypot(...at.map((v, axis) => v - middle[axis])) - way[o]);
    });
    expect(count).toBeGreaterThan(1000);
    expect(early).toBeLessThan(1e-6);
  });

  test("a half-grown box with a slit is one closed skin that never shows its empty inside", () => {
    const { vertices, indexCount } = surfaceAt(shapes["slit box"], 0.6);
    expect(pieces({ vertices, indexCount })).toBe(1);
    let inHollow = 0;
    eachPoint(nets.positions, (x, y, z) => {
      if (Math.max(Math.abs(x), Math.abs(y), Math.abs(z)) < HOLLOW) inHollow++;
    }, vertices);
    expect(inHollow).toBe(0);
  });

  test("the goo never fills out to the grid's edge", () => {
    // Rounding can leave a normalized face a hair past 1, and so a hair under SEAL
    // from the grid's edge.
    const cube = SOLID[0].positions.map((v) => v * (1 + 1.2e-7));
    expect(Math.max(...cube)).toBeGreaterThan(1);
    const sealed = sealGrid(signedGrid([{ positions: cube, indices: Uint32Array.from({ length: cube.length / 3 }, (_, i) => i) }]));
    let least = Infinity;
    sealed.forEach((value, o) => {
      const onEdge = [o % N, Math.floor(o / N) % N, Math.floor(o / (N * N))].some((i) => i === 0 || i === N - 1);
      if (onEdge) least = Math.min(least, value);
    });
    expect(least).toBeGreaterThan(0);
  });

  test("shrinks from the goo's thickness to the forge itself", () => {
    const shape = shapes["solid box"];
    shrinkField(shape, 1, field);
    expect(field[0]).toBeCloseTo(shape.grid[0] - FAT, 6);
    shrinkField(shape, 0, field);
    expect(field).toEqual(shape.grid);
  });

  test("the wobble stays small and moves", () => {
    expect(ballRadius(0, 0, 1, 0)).not.toBeCloseTo(ballRadius(0, 0, 1, 1), 3);
    for (let time = 0; time < 20; time += 0.37) {
      expect(Math.abs(ballRadius(0.6, 0, 0.8, time) - 0.66)).toBeLessThan(0.1);
    }
  });
});

describe("createNets", () => {
  test("meshes a ball with outward triangles and normals", () => {
    const { positions, normals, indices } = nets;
    for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, o++) {
      field[o] = Math.hypot(-HALF + i * H, -HALF + j * H, -HALF + k * H) - 0.7;
    }
    const { vertices, indexCount } = nets.run(field);
    let worst = 0;
    eachPoint(positions, (x, y, z, i) => {
      const r = Math.hypot(x, y, z);
      worst = Math.max(worst, Math.abs(r - 0.7));
      expect((x * normals[3 * i] + y * normals[3 * i + 1] + z * normals[3 * i + 2]) / r).toBeGreaterThan(0.99);
    }, vertices);
    expect(worst).toBeLessThan(H / 4);
    // Six times the enclosed volume: positive only when the triangles face outwards.
    let volume = 0;
    for (let t = 0; t < indexCount; t += 3) {
      const [a, b, c] = [0, 1, 2].map((e) => positions.subarray(3 * indices[t + e], 3 * indices[t + e] + 3));
      volume += a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);
    }
    expect(volume / 6).toBeCloseTo((4 / 3) * Math.PI * 0.7 ** 3, 1);
  });

  test("writes every run into the same buffers", () => {
    const { positions, run } = createNets();
    const farthest = (radius) => {
      for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, o++) {
        field[o] = Math.hypot(-HALF + i * H, -HALF + j * H, -HALF + k * H) - radius;
      }
      const { vertices } = run(field);
      let far = 0;
      eachPoint(positions, (x, y, z) => { far = Math.max(far, Math.hypot(x, y, z)); }, vertices);
      return far;
    };
    // Read through the array taken before any run.
    expect(farthest(0.4)).toBeCloseTo(0.4, 1);
    expect(farthest(0.9)).toBeCloseTo(0.9, 1);
  });
});

describe("prepareShape", () => {
  // How far each puffed vertex is outside the goo, negative inside it, given to
  // visit(off, x, y, z, mesh) with the vertex's place on the real mesh.
  function eachPuffed({ meshes, grid }, visit) {
    const at = new Float64Array(4);
    meshes.forEach(({ positions, gooPositions }, mesh) => {
      eachPoint(gooPositions, (x, y, z, i) => {
        sampleGrid(grid, x, y, z, at);
        visit(at[0] - FAT, positions[3 * i], positions[3 * i + 1], positions[3 * i + 2], mesh);
      });
    });
  }

  test("solid box: the puffed mesh lies on the goo it takes over from", () => {
    let worst = 0;
    eachPuffed(shapes["solid box"], (off) => { worst = Math.max(worst, Math.abs(off)); });
    expect(worst).toBeLessThan(H / 2);
  });

  // Faces buried in another piece, and corners of openings the goo closes, stay
  // under the goo, where nobody sees them. Nothing may stick out of it.
  test.each(["slit box", "propeller"])("%s: no puffed vertex sticks out of the goo", (name) => {
    let furthest = -Infinity;
    eachPuffed(shapes[name], (off) => { furthest = Math.max(furthest, off); });
    expect(furthest).toBeLessThan(H / 2);
  });

  test.each(FIXTURES)("%s, a real preview: no puffed vertex sticks out of the goo", async (name) => {
    let furthest = -Infinity;
    eachPuffed(prepareShape(await fixture(name)), (off) => { furthest = Math.max(furthest, off); });
    expect(furthest).toBeLessThan(H / 2);
  });

  test("propeller: every vertex outside the other pieces is puffed onto the goo", () => {
    let worst = 0, exposed = 0;
    eachPuffed(shapes.propeller, (off, x, y, z, mesh) => {
      const buried = PROPELLER_BOXES.some(([min, max], other) => other !== mesh
        && [x, y, z].every((v, axis) => v >= min[axis] && v <= max[axis]));
      if (buried) return;
      exposed++;
      worst = Math.max(worst, Math.abs(off));
    });
    expect(exposed).toBeGreaterThan(1000);
    expect(worst).toBeLessThan(H / 2);
  });

  test("beside a small piece on a large face, no triangle shows through the goo", () => {
    const plate = [box([-1, -1, -0.4], [1, 1, 0]), box([-0.45, -0.25, 0], [0.45, 0.25, 0.1])];
    const { meshes, grid } = prepareShape(plate);
    const at = new Float64Array(4);
    let furthest = -Infinity;
    for (const { gooPositions: goo } of meshes) for (let t = 0; t < goo.length; t += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) {
      sampleGrid(grid, ...[0, 1, 2].map((axis) => (goo[t + a + axis] + goo[t + b + axis]) / 2), at);
      furthest = Math.max(furthest, at[0] - FAT);
    }
    expect(furthest).toBeLessThan(0.005);
  });

  test("a curved face made of flat triangles has smooth normals on the goo, and the same ones on the puffed mesh", () => {
    // A 12-sided post whose normals make it look round.
    const positions = [], normals = [];
    const corner = (i, z) => { const turn = (i * Math.PI) / 6; return [Math.cos(turn), Math.sin(turn), z]; };
    for (let i = 0; i < 12; i++) {
      for (const [side, z] of [[i, -1], [i + 1, -1], [i + 1, 1], [i, -1], [i + 1, 1], [i, 1]]) {
        const [x, y] = corner(side, z);
        positions.push(x, y, z);
        normals.push(x, y, 0);
      }
      for (const z of [-1, 1]) {
        positions.push(0, 0, z, ...corner(z > 0 ? i : i + 1, z), ...corner(z > 0 ? i + 1 : i, z));
        normals.push(0, 0, z, 0, 0, z, 0, 0, z);
      }
    }
    const shape = prepareShape([{ positions: Float32Array.from(positions), normals: Float32Array.from(normals) }]);
    const lean = (points, directions, count) => { // the most a normal is off the round post's, in degrees
      let most = 0, seen = 0;
      eachPoint(points, (x, y, z, i) => {
        if (Math.abs(z) > 0.7) return;
        seen++;
        const dot = (x * directions[3 * i] + y * directions[3 * i + 1]) / Math.hypot(x, y);
        most = Math.max(most, (Math.acos(Math.min(1, dot)) * 180) / Math.PI);
      }, count);
      expect(seen).toBeGreaterThan(200);
      return most;
    };
    growField(shape, 1, 0, field);
    const { vertices } = nets.run(field, shape.bend);
    expect(lean(nets.positions, nets.normals, vertices)).toBeLessThan(5); // a flat side's own is off by up to 15
    const [{ gooPositions, gooNormals }] = shape.meshes;
    expect(lean(gooPositions, gooNormals)).toBeLessThan(5);
  });

  test("a point whose faces cancel out still goes outwards", () => {
    // A flap of no thickness lying on a cube's top, as some previews have.
    const flap = [[-0.03, -0.02, 1], [0.03, -0.02, 1], [0, 0.04, 1]];
    const cube = SOLID[0].positions;
    const { meshes: [{ positions, gooPositions }] } = prepareShape([
      { positions: Float32Array.of(...cube, ...[0, 1, 2, 0, 2, 1].flatMap((c) => flap[c])) },
    ]);
    let found = 0;
    eachPoint(positions, (x, y, z, i) => {
      if (!flap.some((corner) => Math.hypot(x - corner[0], y - corner[1], z - corner[2]) < 1e-6)) return;
      found++;
      expect(gooPositions[3 * i + 2]).toBeCloseTo(1 + FAT, 3);
    });
    expect(found).toBe(6);
  });

  test.each(NAMES)("%s: vertices that share a position move together, whichever mesh they are in", (name) => {
    const goo = new Map();
    let vertices = 0, torn = 0;
    for (const { positions, gooPositions } of shapes[name].meshes) {
      vertices += positions.length / 3;
      eachPoint(positions, (x, y, z, i) => {
        const key = `${x},${y},${z}`, value = gooPositions.slice(3 * i, 3 * i + 3).join();
        if (goo.has(key) && goo.get(key) !== value) torn++;
        goo.set(key, value);
      });
    }
    expect(goo.size).toBeLessThan(vertices);
    expect(torn).toBe(0);
  });

  test("the seam between two pieces goes straight out onto the goo", () => {
    let seam = 0, worst = 0, sideways = 0;
    const at = new Float64Array(4);
    const { meshes, grid } = shapes["butted boxes"];
    for (const { positions, gooPositions } of meshes) eachPoint(positions, (x, y, z, i) => {
      if (x !== 0 || Math.max(Math.abs(y), Math.abs(z)) < 0.25) return;
      seam++;
      const [gx, gy, gz] = gooPositions.subarray(3 * i, 3 * i + 3);
      sampleGrid(grid, gx, gy, gz, at);
      worst = Math.max(worst, Math.abs(at[0] - FAT));
      sideways = Math.max(sideways, Math.abs(gx));
    });
    expect(seam).toBeGreaterThan(20);
    expect(worst).toBeLessThan(H / 2);
    expect(sideways).toBeLessThan(1e-3);
  });

  test("the goo's normals point outwards", () => {
    let flat = 0;
    for (const { positions, gooPositions, gooNormals } of shapes["solid box"].meshes) eachPoint(positions, (x, y, z, i) => {
      const normal = gooNormals.subarray(3 * i, 3 * i + 3);
      const out = [x, y, z].map((v, axis) => gooPositions[3 * i + axis] - v);
      const dot = normal.reduce((sum, v, axis) => sum + v * out[axis], 0);
      expect(Math.hypot(...normal)).toBeCloseTo(1, 5);
      expect(dot / Math.hypot(...out)).toBeGreaterThan(0.9);
      // Away from the box's edges it is the face's own normal.
      const face = [x, y, z].findIndex((v) => Math.abs(v) === 1);
      if ([x, y, z].some((v, axis) => axis !== face && Math.abs(v) > 0.9)) return;
      flat++;
      expect(normal[face] * [x, y, z][face]).toBeGreaterThan(0.999);
    });
    expect(flat).toBeGreaterThan(100);
  });

  test("the middle is the centre of the surface's area, not of its box", () => {
    const { middle, center, scale } = prepareShape(oneBlade(0.5));
    expect(center[0]).toBeCloseTo(0, 6);
    expect(scale).toBeCloseTo(1, 6);
    // Each face's area times its centre: the block's two ends and four sides, the
    // blade's four sides and its tip.
    const end = 0.5 * 0.5, side = 0.5 * 1.5, tip = 0.04 * 0.04, blade = 0.04 * 0.5;
    const moment = end * -1 + (end - tip) * 0.5 + 4 * side * -0.25 + 4 * blade * 0.75 + tip * 1;
    expect(middle[0]).toBeCloseTo(moment / (end + (end - tip) + 4 * side + 4 * blade + tip), 4);
    expect(middle[1]).toBeCloseTo(0, 5);
    expect(middle[2]).toBeCloseTo(0, 5);
  });

  test.each([0, NaN])("a vertex normal of %s leaves every number finite", (bad) => {
    const mesh = box([-1, -1, -1], [1, 1, 1]);
    for (const vertex of [0, 7, 20]) mesh.normals.fill(bad, 3 * vertex, 3 * vertex + 3);
    const { meshes: [puffed], ...shape } = prepareShape([mesh]);
    const arrays = {
      grid: shape.grid, sealed: shape.sealed, blurred: shape.blurred, middle: shape.middle,
      bendX: shape.bend[0], bendY: shape.bend[1], bendZ: shape.bend[2],
      positions: puffed.positions, normals: puffed.normals, gooPositions: puffed.gooPositions, gooNormals: puffed.gooNormals,
    };
    for (const [name, array] of Object.entries(arrays)) {
      expect([name, Array.from(array).filter((v) => !Number.isFinite(v)).length]).toEqual([name, 0]);
    }
  });

  test("splits large triangles", () => {
    let longest = 0;
    const [{ positions }] = shapes["solid box"].meshes;
    for (let t = 0; t < positions.length; t += 9) for (const [a, b] of [[0, 3], [3, 6], [6, 0]]) {
      longest = Math.max(longest, Math.hypot(...[0, 1, 2].map((c) => positions[t + a + c] - positions[t + b + c])));
    }
    expect(longest).toBeLessThanOrEqual(MAX_EDGE);
  });

  test("thin facets that would split into millions of triangles are refused, and quickly", () => {
    const cylinder = sliverCylinder(25_000); // 100,000 triangles, 5.4 million when split
    const began = performance.now();
    expect(() => prepareShape([cylinder])).toThrow("too many triangles");
    expect(performance.now() - began).toBeLessThan(2000); // it took 13 s to prepare
  });

  test("the triangles of all the meshes count together", () => {
    const cylinder = sliverCylinder(900);
    const alone = prepareShape([cylinder]).meshes[0].positions.length / 9;
    expect(alone).toBeGreaterThan(LIMITS.prepared / 2);
    expect(alone).toBeLessThan(LIMITS.prepared);
    expect(() => prepareShape([cylinder, cylinder])).toThrow("too many triangles");
  });

  test("splits both sides of every edge alike, so puffing opens no cracks", () => {
    // The slit's long walls meet much narrower faces. Vertices that share a
    // position share a puffed one, so whole edges here are whole edges there.
    const [{ positions }] = shapes["slit box"].meshes;
    const corner = (i) => [0, 1, 2].map((c) => Math.round(positions[3 * i + c] * 8000)).join();
    expect(oddEdges(positions.length / 3, corner)).toBe(0);
  });

  test("gives plain un-indexed arrays, in the input's frame scaled, with their finish, and the ball color by default", () => {
    const shape = prepareShape([{ ...box([10, 10, 10], [14, 12, 12]), color: 0x123456, metalness: 0.5, roughness: 0.4 }, box([10, 10, 12], [12, 12, 13])]);
    expect(shape.center).toEqual([12, 11, 11.5]);
    expect(shape.scale).toBe(0.5);
    expect(shape.meshes.map((mesh) => mesh.color)).toEqual([0x123456, BALL_COLOR]);
    expect(shape.meshes.map((mesh) => [mesh.metalness, mesh.roughness])).toEqual([[0.5, 0.4], [undefined, undefined]]);
    for (const mesh of shape.meshes) {
      for (const key of ["positions", "normals", "gooPositions", "gooNormals"]) {
        expect(mesh[key]).toBeInstanceOf(Float32Array);
        expect(mesh[key].length).toBe(mesh.positions.length);
        expect(mesh[key].every(Number.isFinite)).toBe(true);
      }
    }
    for (const key of ["grid", "sealed", "blurred"]) expect(shape[key].length).toBe(N ** 3);
  });
});

describe("the worker", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

  test("answers a bad mesh with an error, and still answers the next one", async () => {
    const answers = [];
    // Cloning with the transfer list is what postMessage does; a buffer listed twice throws.
    const self = { postMessage: (message, transfer) => answers.push(structuredClone(message, { transfer })) };
    vi.stubGlobal("self", self);
    await import("../src/framework/morph/worker.js");
    self.onmessage({ data: { id: 1, meshes: [{ positions: new Float32Array(9) }] } });
    self.onmessage({ data: { id: 2, meshes: null } });
    self.onmessage({ data: { id: 3, meshes: SOLID } });
    expect(answers[0]).toEqual({ id: 1, error: "morph: empty mesh" });
    expect(answers[1]).toEqual({ id: 2, error: expect.any(String) });
    expect(answers[2]).toEqual({ id: 3, shape: shapes["solid box"] });
  });
});
