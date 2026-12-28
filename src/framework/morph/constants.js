// The morph animation's sizes, times and limits (spec
// docs/superpowers/specs/2026-12-26-forging-animation-design.md). A number that only
// one step of the work uses is at the top of that step's file. Distances are in model
// units, where a model's longest half-side is 1. Imports nothing.

// The distance grid: N points a side from -HALF to HALF, H apart. Distances are
// clamped to ±CLAMP, and exact within BAND of the surface.
export const N = 64;
export const HALF = 1.15;
export const H = (2 * HALF) / (N - 1);
export const CLAMP = 0.4;
export const BAND = 0.09;

export const FAT = 0.05; // the goo grows a forge this much too thick
export const SEAL = 0.15; // openings narrower than twice this stay shut while the goo grows

export const BALL_R = 0.66;
export const WOBBLE = 0.06;
export const BALL_COLOR = 0x7fa0bd;
export const MAX_EDGE = 0.14; // longest triangle edge of a prepared mesh
export const TURN = 0.25; // rad/s
export const FILL = 1; // of the area's short side, for the sphere around a full ±1 cube and its goo

// The goo of a lopsided forge is off centre while it grows, so it may be drawn this
// much wider than the area.
export const OVERHANG = 1.25;

export const SECONDS = {
  rest: 0.7, grow: 1.3, color: 0.9, hold: 1.2, ret: 2.2,
  settle: 0.4,
  endGrow: 0.9, endColor: 0.7, crossFade: 0.2,
  fade: 0.3,
  glide: 0.2, // to a new area
  retry: 0.7, // from a shape that failed to asking for the next
};

export const WORKER_FAILURES = 3; // in a row, and no more shapes are asked for

// `triangles` is as a model comes, `prepared` once its large triangles are split: that many
// take about 40 ms to hand to the graphics card, which holds up the page.
export const LIMITS = { bytes: 1_000_000, triangles: 200_000, prepared: 350_000, prepareMs: 700, frameMs: 12 };
