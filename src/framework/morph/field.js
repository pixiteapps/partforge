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
// How far from the middle the forge shows, from the start of Grow to its end.
const REACH_START = 0.4;
const REACH_GAIN = 1.5;
const SOFTNESS = 0.2; // width of the smooth joins at the start of Grow

// The most ballRadius can add to BALL_R.
const SIDE_WOBBLE = 0.6;
const LARGEST_BALL = BALL_R + WOBBLE * (1 + SIDE_WOBBLE);
// The farthest from the grid's centre, on each axis, that a ball can sit and stay
// whole: at its largest, one cell short of the grid's edge.
export const MIDDLE_LIMIT = HALF - H - LARGEST_BALL;

const coordinate = (i) => -HALF + i * H;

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
  const { grid, sealed, blurred, middle } = shape;
  const [middleX, middleY, middleZ] = middle;
  const reach = REACH_START + REACH_GAIN * k;
  const soft = SOFTNESS * (1 - k) + 1e-4;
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

        let ball = radius - BALL_R;
        const near = 1 - (ball * ball) / (WOBBLE_REACH * WOBBLE_REACH);
        if (near > 0) ball -= (ballRadius(x / radius, y / radius, z / radius, time) - BALL_R) * near * near;
        // The ball melting into the forge's blurred shape, which sharpens as it goes.
        const melting = Math.max(-CLAMP, Math.min(CLAMP, ball)) * (1 - k)
          + (blurred[o] + (forge - blurred[o]) * sharp) * k;

        // The forge itself, cut off at the reach. This is what makes thin parts
        // flow outwards instead of appearing late.
        const cut = radius - reach;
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
