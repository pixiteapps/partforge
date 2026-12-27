// The distance fields the goo's surface is cut from, on the grid of grid.js:
// two made once for each forge, and the ones made every frame. The per-frame
// functions allocate nothing. No DOM, no three.js, no Node.
import { BALL_R, CLAMP, FAT, H, HALF, N, SEAL, WOBBLE } from "./constants.js";

const SLICE = N * N;
const CELLS = N * N * N;
const UNREACHED = 9; // deeper than any point of the grid
const BLUR_REACH = 3; // cells each way, in each of the two passes

// The wobble fades to nothing this far from the ball's surface. Cut off sharply,
// it would leave pits in the goo.
const WOBBLE_REACH = 0.4;
// How far along the ways from the middle the forge shows, from the start of Grow to its end.
const REACH_START = 0.4;
const REACH_GAIN = 1.5;
const SOFTNESS = 0.2; // width of the smooth joins at the start of Grow

// No way is longer than this, so the reach is past them all by the end. The straight ones
// to the corners of the frame are 1.73.
const LONGEST_WAY = 1.8;
// Where the forge's nearest wall is within the ball, the goo goes straight to all of the
// wall around it up to this many times as far, so a pot grows evenly all round. The
// corners of a hexagonal one are 1.15 times as far as its sides. Farther walls, which the
// ball does not touch, would come out as islands that way.
const ENTRANCE = 1.2;
// Such a wall also counts as this share nearer, so it shows before the ball draws back.
const HEAD_START = 0.06;
// When in Grow the ball sets off from the middle to the forge's nearest point, and when it
// gets there. It has to touch a far wall by the time that shows, but stay between near ones
// until they have joined up.
const LEAVES_FOR_FAR = 0.12;
const LEAVES_FOR_NEAR = 0.25;
const ARRIVES = 0.6;

// The most ballRadius can add to BALL_R.
const SIDE_WOBBLE = 0.6;
const LARGEST_BALL = BALL_R + WOBBLE * (1 + SIDE_WOBBLE);
// How far out, on each axis, a ball without its wobble can come and stay whole: at its
// largest, one cell short of the grid's edge. Every forge ends within it.
const ROOM = HALF - H - (LARGEST_BALL - BALL_R);
// The farthest from the grid's centre, on each axis, that a full-size ball can sit.
export const MIDDLE_LIMIT = ROOM - BALL_R;

const coordinate = (i) => -HALF + i * H;

const SIDES = [1, -1, N, -N, SLICE, -SLICE];
// A grid point's 26 neighbours, and how far they are.
const AROUND = [], LENGTHS = [];
for (let dk = -1; dk <= 1; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
  if (!(di || dj || dk)) continue;
  AROUND.push(di + N * dj + SLICE * dk);
  LENGTHS.push(H * Math.sqrt(di * di + dj * dj + dk * dk));
}

// The forge as the goo grows it: FAT too thick, with openings narrower than
// 2 * SEAL shut and hollows filled in to their true depth below the outside, so
// a half-grown box never shows its empty inside.
export function sealGrid(grid) {
  const outside = floodOutside(grid);
  const depth = depthBelow(outside);
  const sealed = new Float32Array(CELLS);
  for (let o = 0; o < CELLS; o++) {
    const fat = grid[o] - FAT;
    const shut = SEAL - FAT - depth[o];
    let value;
    // `depth` is only right to a cell. Taken as it is, it would make ripples just under
    // the outside, where `fat` is exact.
    if (fat <= 0) value = Math.min(fat, shut + H / 2);
    else value = depth[o] <= SEAL - FAT + H ? fat : shut;
    sealed[o] = Math.max(-CLAMP, value);
  }
  return sealed;
}

// 1 where a point can be reached from the edge of the grid without coming within
// SEAL of the surface. The edge itself always counts: a normalized forge ends
// exactly SEAL short of it, so testing it there would be left to rounding.
function floodOutside(grid) {
  const outside = new Uint8Array(CELLS);
  const queue = new Int32Array(CELLS);
  let queued = 0;
  const add = (o) => {
    if (outside[o]) return;
    outside[o] = 1;
    queue[queued++] = o;
  };
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) for (const side of [0, N - 1]) {
    add(side + N * a + SLICE * b);
    add(a + N * side + SLICE * b);
    add(a + N * b + SLICE * side);
  }
  const reach = (o) => { if (grid[o] > SEAL) add(o); };
  for (let head = 0; head < queued; head++) {
    const o = queue[head];
    const i = o % N, j = ((o / N) | 0) % N, k = (o / SLICE) | 0;
    if (i > 0) reach(o - 1);
    if (i < N - 1) reach(o + 1);
    if (j > 0) reach(o - N);
    if (j < N - 1) reach(o + N);
    if (k > 0) reach(o - SLICE);
    if (k < N - 1) reach(o + SLICE);
  }
  return outside;
}

// Distance to the nearest outside point, swept forwards then backwards. The grid's
// edge is all outside, so every point swept has all its neighbours.
function depthBelow(outside) {
  const depth = Float32Array.from(outside, (isOutside) => (isOutside ? 0 : UNREACHED));
  const behind = [];
  for (let dk = -1; dk <= 0; dk++) for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    if (dk * 9 + dj * 3 + di >= 0) continue;
    behind.push({ offset: di + N * dj + SLICE * dk, length: H * Math.sqrt(di * di + dj * dj + dk * dk) });
  }
  for (const direction of [1, -1]) {
    for (let step = 0; step < CELLS; step++) {
      const o = direction > 0 ? step : CELLS - 1 - step;
      if (outside[o]) continue;
      for (const { offset, length } of behind) {
        const through = depth[o + direction * offset] + length;
        if (through < depth[o]) depth[o] = through;
      }
    }
  }
  return depth;
}

// How far each point of the forge is from its middle for the goo, in `way`, and where and
// when the ball goes: { way, entry, leaves }.
//
// A thin box has its middle in the empty inside, and going straight from there the goo
// would meet each wall at a spot of its own. So it goes straight only to the part of the
// forge around its nearest point, `entry`, and from there on through the forge. Where
// nothing is in the way that is just the distance. Each separate piece has its own.
export function findWays(sealed, middle) {
  const position = (o) => [coordinate(o % N), coordinate(((o / N) | 0) % N), coordinate((o / SLICE) | 0)];
  // Ways are measured in steps between grid points, which come out a little longer than
  // straight lines. So only how much longer they are than free steps from the middle is used.
  const centre = middle.map((v) => Math.round((v + HALF) / H));
  // Not rounded: that would pick another of the planter's equal walls as the nearest, one
  // in front, where the ball shows as a bulge.
  const radius = new Float64Array(CELLS);
  const freeSteps = new Float32Array(CELLS);
  for (let k = 0, o = 0; k < N; k++) for (let j = 0; j < N; j++) for (let i = 0; i < N; i++, o++) {
    const dx = coordinate(i) - middle[0], dy = coordinate(j) - middle[1], dz = coordinate(k) - middle[2];
    radius[o] = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const x = Math.abs(i - centre[0]), y = Math.abs(j - centre[1]), z = Math.abs(k - centre[2]);
    const most = Math.max(x, y, z), least = Math.min(x, y, z);
    const between = x + y + z - most - least;
    freeSteps[o] = H * (most - between + (between - least) * Math.SQRT2 + least * Math.sqrt(3));
  }

  const way = new Float32Array(radius);
  const steps = new Float32Array(CELLS).fill(Infinity);
  const known = new Uint8Array(CELLS);
  const queue = new Int32Array(CELLS); // the forge's points, piece after piece
  let queued = 0, largest = 0, entry = middle, leaves = 0;
  for (let first = 0; first < CELLS; first++) {
    if (known[first] || !(sealed[first] < 0)) continue;
    const from = queued;
    known[first] = 1;
    queue[queued++] = first;
    let nearest = first;
    for (let head = from; head < queued; head++) {
      const o = queue[head];
      if (radius[o] < radius[nearest]) nearest = o;
      for (let side = 0; side < 6; side++) {
        const next = o + SIDES[side];
        if (known[next] || !(sealed[next] < 0)) continue;
        known[next] = 1;
        queue[queued++] = next;
      }
    }
    const start = radius[nearest];
    const isNear = start <= BALL_R;
    const straightTo = isNear ? start * ENTRANCE : start;
    const headStart = isNear ? start * HEAD_START : 0;
    const entrance = [nearest];
    steps[nearest] = freeSteps[nearest];
    for (const o of entrance) for (const side of SIDES) {
      const next = o + side;
      if (!(sealed[next] < 0) || steps[next] < Infinity || radius[next] > straightTo) continue;
      steps[next] = freeSteps[next];
      entrance.push(next);
    }
    walkThrough(sealed, steps, entrance);

    let longest = 0;
    for (let at = from; at < queued; at++) {
      const o = queue[at];
      way[o] = radius[o] + steps[o] - freeSteps[o] - headStart;
      longest = Math.max(longest, way[o]);
    }
    if (longest > LONGEST_WAY) {
      const squeeze = (LONGEST_WAY - straightTo) / (longest - straightTo);
      for (let at = from; at < queued; at++) {
        const beyond = way[queue[at]] - straightTo;
        if (beyond > 0) way[queue[at]] = straightTo + beyond * squeeze;
      }
    }
    if (queued - from > largest) {
      largest = queued - from;
      entry = freeSteps[nearest] === 0 ? middle : position(nearest);
      leaves = isNear ? LEAVES_FOR_NEAR : LEAVES_FOR_FAR;
    }
  }

  // Around the forge each point takes after the one it is reached from, so that the goo's
  // surface, which lies between points inside and outside, is even. Farther out than the
  // smooth joins, and at the grid's edge, the ways make no difference.
  for (let a = 0; a < N; a++) for (let b = 0; b < N; b++) for (const side of [0, N - 1]) {
    known[side + N * a + SLICE * b] = known[a + N * side + SLICE * b] = known[a + N * b + SLICE * side] = 1;
  }
  for (let head = 0; head < queued; head++) {
    const o = queue[head], extra = way[o] - radius[o];
    for (let side = 0; side < 6; side++) {
      const next = o + SIDES[side];
      if (known[next] || !(sealed[next] < SOFTNESS)) continue;
      known[next] = 1;
      way[next] = radius[next] + extra;
      queue[queued++] = next;
    }
  }
  return { way, entry, leaves };
}

// Lowers `steps` to the shortest way on through the forge from the points `starts`. The points
// are taken in layers one cell deep, nearest first, so that each is final when its turn
// comes. A sealed forge never touches the grid's edge, so its points have all neighbours.
function walkThrough(sealed, steps, starts) {
  const layers = [];
  const add = (o) => (layers[(steps[o] / H) | 0] ??= []).push(o);
  starts.forEach(add);
  for (let layer = 0; layer < layers.length; layer++) {
    const points = layers[layer] ?? [];
    for (let at = 0; at < points.length; at++) { // it can grow on the way
      const o = points[at], here = steps[o];
      if (((here / H) | 0) !== layer) continue; // moved to a nearer layer since
      for (let n = 0; n < AROUND.length; n++) {
        const next = o + AROUND[n], through = here + LENGTHS[n];
        // Equal ways can differ by their rounding. Taking those in turn might never end.
        if (through > steps[next] - 1e-6 || !(sealed[next] < 0)) continue;
        steps[next] = through;
        add(next);
      }
    }
  }
}

// Two box blurs along each axis. The ball melts into this copy of the forge.
export function blurGrid(field) {
  let from = field;
  for (let pass = 0; pass < 2; pass++) for (const stride of [1, N, SLICE]) {
    const to = new Float32Array(CELLS);
    for (let o = 0; o < CELLS; o++) {
      const along = ((o / stride) | 0) % N;
      let sum = 0;
      for (let step = -BLUR_REACH; step <= BLUR_REACH; step++) {
        const clamped = Math.max(0, Math.min(N - 1, along + step));
        sum += from[o + (clamped - along) * stride];
      }
      to[o] = sum / (2 * BLUR_REACH + 1);
    }
    from = to;
  }
  return from;
}

const cellPosition = (v) => Math.max(0, Math.min(N - 1.001, (v + HALF) / H));
const mix = (from, to, t) => from + (to - from) * t;

// Reads a field at any point: out[0] is its value and out[1..3] its gradient.
// A point off the grid reads the nearest edge.
export function sampleGrid(field, x, y, z, out) {
  const gx = cellPosition(x), gy = cellPosition(y), gz = cellPosition(z);
  const i = gx | 0, j = gy | 0, k = gz | 0;
  const tx = gx - i, ty = gy - j, tz = gz - k;
  const o = i + N * j + SLICE * k;
  // The cell's corners, named by their x, y and z steps.
  const c000 = field[o], c100 = field[o + 1];
  const c010 = field[o + N], c110 = field[o + N + 1];
  const c001 = field[o + SLICE], c101 = field[o + SLICE + 1];
  const c011 = field[o + SLICE + N], c111 = field[o + SLICE + N + 1];
  out[0] = mix(mix(mix(c000, c100, tx), mix(c010, c110, tx), ty), mix(mix(c001, c101, tx), mix(c011, c111, tx), ty), tz);
  out[1] = mix(mix(c100 - c000, c110 - c010, ty), mix(c101 - c001, c111 - c011, ty), tz) / H;
  out[2] = mix(mix(c010 - c000, c110 - c100, tx), mix(c011 - c001, c111 - c101, tx), tz) / H;
  out[3] = mix(mix(c001 - c000, c101 - c100, tx), mix(c011 - c010, c111 - c110, tx), ty) / H;
}

// The wobbling ball's radius in the unit direction (dx, dy, dz). `time` is in seconds.
export function ballRadius(dx, dy, dz, time) {
  return BALL_R + WOBBLE * (Math.sin(dx * 3.1 + time * 1.7) * Math.sin(dy * 2.7 - time * 1.3)
    + SIDE_WOBBLE * Math.sin(dz * 4.3 + time * 1.1 + dx * 2));
}

// The goo's field at `k` of the way through Grow, written to `out`: at 0 the ball
// on the forge's middle, at 1 the forge grown by FAT. It fills the grid's layers
// from `first` up to `end`.
export function growField(shape, k, time, out, first = 0, end = N) {
  const { grid, sealed, blurred, way, middle, entry, leaves } = shape;
  // Left in the middle of a thin box, the ball would lose touch with the walls as it melts.
  // Out by a wall it has to be smaller, to stay in the grid.
  const along = Math.max(0, Math.min(1, (k - leaves) / (ARRIVES - leaves)));
  const pull = along * along * (3 - 2 * along);
  const middleX = mix(middle[0], entry[0], pull), middleY = mix(middle[1], entry[1], pull), middleZ = mix(middle[2], entry[2], pull);
  const size = Math.min(BALL_R, ROOM - Math.max(Math.abs(middleX), Math.abs(middleY), Math.abs(middleZ)));
  const reach = REACH_START + REACH_GAIN * k;
  const soft = SOFTNESS * (1 - k) + 1e-4;
  const ahead = SOFTNESS * (1 - k) * (1 - k);
  const sharp = k * k * k;
  const open = k ** 5; // real openings are back just before the mesh takes over
  for (let c = first, o = SLICE * first; c < end; c++) {
    const z = coordinate(c) - middleZ;
    for (let b = 0; b < N; b++) {
      const y = coordinate(b) - middleY;
      for (let a = 0; a < N; a++, o++) {
        const x = coordinate(a) - middleX;
        const radius = Math.sqrt(x * x + y * y + z * z) || 1e-6;
        const forge = sealed[o] + (grid[o] - FAT - sealed[o]) * open;

        let ball = radius - size;
        const near = 1 - (ball * ball) / (WOBBLE_REACH * WOBBLE_REACH);
        if (near > 0) ball -= (ballRadius(x / radius, y / radius, z / radius, time) - BALL_R) * near * near;
        const cut = way[o] - reach;
        // The ball melting into the forge's blurred shape, which sharpens as it goes. That
        // must not bring out a thick part much ahead of the reach, as an island.
        const melting = Math.max(Math.min(cut, ball) - ahead, Math.max(-CLAMP, Math.min(CLAMP, ball)) * (1 - k)
          + (blurred[o] + (forge - blurred[o]) * sharp) * k);

        // The forge itself, as far as the reach. This is what makes thin parts
        // flow outwards instead of appearing late.
        let overlap = Math.max(0, soft - Math.abs(forge - cut));
        const flowing = Math.max(forge, cut) + (overlap * overlap) / (4 * soft);

        overlap = Math.max(0, soft - Math.abs(melting - flowing));
        out[o] = Math.min(melting, flowing) - (overlap * overlap) / (4 * soft);
      }
    }
  }
}

// The goo's field during Color, written to `out`: the forge grown by `thick` of
// FAT, which goes from 1 to 0 as the mesh inside it slims to its true size.
export function shrinkField(shape, thick, out) {
  const { grid } = shape;
  const grown = FAT * thick;
  for (let o = 0; o < CELLS; o++) out[o] = grid[o] - grown;
}
