// Steered loftSmooth cases built on both backends, with the volume each must land on
// (measured at 200 stations x 192 samples).
const n = (radius, z, sides = 32) => ({ sides, radius, z });
export const STEERED = {
  wall: { opts: { sections: [n(14, 0), n(8, 18), n(7, 50)], startTangent: "wall" }, volume: 11105 },
  "both walls": { opts: { sections: [n(14, 0), n(8, 18), n(14, 36)], startTangent: "wall", endTangent: "wall" }, volume: 10769 },
  direction: { opts: { sections: [n(10, 0), n(8, 30)], startTangent: [1, 0, 1], endTangent: [0, 0, 1] }, volume: 7576 },
  guides: { opts: { sections: [n(10, 0), n(10, 60)], guides: [[[10, 0, 0], [18, 0, 30], [10, 0, 60]], [[-10, 0, 0], [-18, 0, 30], [-10, 0, 60]]] }, volume: 28265 },
  // points 1 mm apart beside 29 mm runs: the ridge must be there, and nothing else move
  "bunched guide points": { opts: { sections: [n(10, 0), n(10, 60)], guides: [1, -1].map((s) => [[s * 10, 0, 0], [s * 10, 0, 29], [s * 14, 0, 30], [s * 10, 0, 31], [s * 10, 0, 60]]) }, volume: 18967 },
};
