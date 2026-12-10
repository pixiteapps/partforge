// The subject mask of a trace: which pixels belong to the thing being traced.
// From an outline the agent gives (fractions of the image), from a mask image,
// or from the whole picture; and `refineSubject`, which removes the background
// a rough outline lets in.

import { kmeans } from "./kmeans.js";
import { boxBlur, minFilter, rgbToLab, sharpness } from "./lab.js";
import { countBits, dilate, erode, fillSmallHoles, largePieces } from "./morph.js";

/** @typedef {import("./lab.js").Pixels} Pixels */
/** @typedef {import("./morph.js").Mask} Mask */
/** @typedef {[number, number]} Frac */

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Fill an outline given as fractions of the image (origin top left, x right,
 * y down). Points are clamped to 0..1; a crossing outline is filled even-odd.
 * A pixel is in when its centre is inside.
 * @param {Frac[]} outline @returns {Mask}
 */
export function maskFromOutline(width, height, outline) {
  const bits = new Uint8Array(width * height);
  const pts = outline.map(([x, y]) => [clamp01(x) * width, clamp01(y) * height]);
  const n = pts.length;
  const xs = [];
  for (let y = 0; y < height; y++) {
    const cy = y + 0.5;
    xs.length = 0;
    for (let i = 0; i < n; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % n];
      if ((y0 <= cy && y1 > cy) || (y1 <= cy && y0 > cy)) xs.push(x0 + ((cy - y0) / (y1 - y0)) * (x1 - x0));
    }
    xs.sort((a, b) => a - b);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const from = Math.max(0, Math.ceil(xs[k] - 0.5)), to = Math.min(width - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
      for (let x = from; x <= to; x++) bits[y * width + x] = 1;
    }
  }
  return { width, height, bits };
}

/** A mask image: a pixel lighter than mid-grey is subject. @param {Pixels} pixels @returns {Mask} */
export function maskFromPixels(pixels) {
  const { width, height, data } = pixels;
  const bits = new Uint8Array(width * height);
  for (let i = 0; i < bits.length; i++) {
    const luma = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    bits[i] = luma > 127 && data[i * 4 + 3] >= 128 ? 1 : 0;
  }
  return { width, height, bits };
}

/** Which pixels are opaque (alpha 128 or over). @param {Pixels} pixels @returns {Mask} */
export function alphaMask(pixels) {
  const { width, height, data } = pixels;
  const bits = new Uint8Array(width * height);
  for (let i = 0; i < bits.length; i++) bits[i] = data[i * 4 + 3] >= 128 ? 1 : 0;
  return { width, height, bits };
}

/** Clear every pixel of a mask whose alpha is under 128: a transparent pixel is never subject. */
export function applyAlpha(mask, pixels) {
  const bits = new Uint8Array(mask.bits.length);
  for (let i = 0; i < bits.length; i++) bits[i] = mask.bits[i] && pixels.data[i * 4 + 3] >= 128 ? 1 : 0;
  return { width: mask.width, height: mask.height, bits };
}

// ---- refinement -----------------------------------------------------------

const DIM = 4, COMPONENTS = 6, ROUNDS = 5, EM_ROUNDS = 15, VAR_FLOOR = 1;
const SCORE_CLAMP = 1, BAND_SHARE = 0.02;
const PIECE_SHARE = 0.1;
const HOLE_SHARE = 0.02;
const SEED_KINDS = 8, SEED_EDGE_SHARE = 0.75;
const SHARP_WEIGHT = 12, LOG_2PI = Math.log(2 * Math.PI);

/**
 * A diagonal-covariance Gaussian mixture over DIM-dimensional points, started
 * from k-means and run a fixed number of EM rounds.
 * @param {Float32Array} pts
 * @returns {{ k: number, logw: Float64Array, mean: Float64Array, ivar: Float64Array, norm: Float64Array }}
 */
function fitMixture(pts) {
  const n = pts.length / DIM;
  const k = Math.max(1, Math.min(COMPONENTS, n));
  const { centers, assign } = kmeans(pts, DIM, k, { seed: 1 });
  const weight = new Float64Array(k), mean = new Float64Array(k * DIM), variance = new Float64Array(k * DIM);

  // Moments from responsibilities `resp` (n·k), or from the hard k-means split.
  const resp = new Float64Array(n * k);
  for (let i = 0; i < n; i++) resp[i * k + assign[i]] = 1;
  const moments = () => {
    weight.fill(0); mean.fill(0); variance.fill(0);
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < k; c++) {
        const r = resp[i * k + c];
        if (r === 0) continue;
        weight[c] += r;
        for (let d = 0; d < DIM; d++) mean[c * DIM + d] += r * pts[i * DIM + d];
      }
    }
    for (let c = 0; c < k; c++) {
      if (weight[c] < 1e-9) {                              // an empty component keeps its k-means centre
        for (let d = 0; d < DIM; d++) mean[c * DIM + d] = centers[c * DIM + d];
        continue;
      }
      for (let d = 0; d < DIM; d++) mean[c * DIM + d] /= weight[c];
    }
    for (let i = 0; i < n; i++) {
      for (let c = 0; c < k; c++) {
        const r = resp[i * k + c];
        if (r === 0) continue;
        for (let d = 0; d < DIM; d++) {
          const v = pts[i * DIM + d] - mean[c * DIM + d];
          variance[c * DIM + d] += r * v * v;
        }
      }
    }
    for (let c = 0; c < k; c++) {
      for (let d = 0; d < DIM; d++) {
        const v = weight[c] < 1e-9 ? VAR_FLOOR : variance[c * DIM + d] / weight[c];
        variance[c * DIM + d] = v < VAR_FLOOR ? VAR_FLOOR : v;
      }
    }
  };

  const model = { k, logw: new Float64Array(k), mean, ivar: new Float64Array(k * DIM), norm: new Float64Array(k) };
  const freeze = () => {
    for (let c = 0; c < k; c++) {
      model.logw[c] = Math.log(Math.max(weight[c] / n, 1e-12));
      let norm = 0;
      for (let d = 0; d < DIM; d++) {
        model.ivar[c * DIM + d] = 1 / variance[c * DIM + d];
        norm += LOG_2PI + Math.log(variance[c * DIM + d]);
      }
      model.norm[c] = -0.5 * norm;
    }
  };

  moments();
  freeze();
  const lp = new Float64Array(k);
  for (let round = 0; round < EM_ROUNDS; round++) {
    for (let i = 0; i < n; i++) {
      let max = -Infinity;
      for (let c = 0; c < k; c++) {
        lp[c] = componentLog(model, c, pts, i * DIM);
        if (lp[c] > max) max = lp[c];
      }
      let sum = 0;
      for (let c = 0; c < k; c++) { lp[c] = Math.exp(lp[c] - max); sum += lp[c]; }
      for (let c = 0; c < k; c++) resp[i * k + c] = lp[c] / sum;
    }
    moments();
    freeze();
  }
  return model;
}

function componentLog(model, c, pts, o) {
  let q = 0;
  for (let d = 0; d < DIM; d++) {
    const v = pts[o + d] - model.mean[c * DIM + d];
    q += v * v * model.ivar[c * DIM + d];
  }
  return model.logw[c] + model.norm[c] - 0.5 * q;
}

/** log p(x) under a mixture, for the point at offset `o`. */
function logProb(model, pts, o) {
  let max = -Infinity;
  for (let c = 0; c < model.k; c++) {
    const v = componentLog(model, c, pts, o);
    if (v > max) max = v;
  }
  let sum = 0;
  for (let c = 0; c < model.k; c++) sum += Math.exp(componentLog(model, c, pts, o) - max);
  return max + Math.log(sum);
}

/** Every `stride`-th point whose mask bit equals `want`. */
function sample(features, bits, want, stride) {
  let count = 0;
  for (let i = 0; i < bits.length; i++) if (bits[i] === want) count++;
  const out = new Float32Array(Math.ceil(count / stride) * DIM);
  let seen = 0, o = 0;
  for (let i = 0; i < bits.length; i++) {
    if (bits[i] !== want) continue;
    if (seen++ % stride === 0) {
      for (let d = 0; d < DIM; d++) out[o++] = features[i * DIM + d];
    }
  }
  return out;
}

/**
 * The first guess at the subject. The pixels near the outline are sorted into
 * kinds (k-means over the features), and each kind is asked where it lives: a
 * kind as common round the outline's edge (the band inside it and the ground
 * just outside) as deep inside is ground that the outline happens to cross; a
 * kind that lives deep inside and is rare at the edge is subject. A generous
 * outline is what makes this work, and a tight one still does: its edge zone
 * is mostly the ground outside it.
 * @param {Float32Array} features @param {Mask} deep the limit less its edge band
 * @param {Mask} near the limit and the ground just outside it
 * @returns {Mask} the deep pixels of the kinds that are subject
 */
function seedSubject(features, deep, near) {
  const n = near.bits.length;
  const pts = sample(features, near.bits, 1, 3);
  const { centers } = kmeans(pts, DIM, SEED_KINDS, { seed: 1 });
  const inDeep = new Float64Array(SEED_KINDS), atEdge = new Float64Array(SEED_KINDS);
  const kind = new Uint8Array(n);
  let deepTotal = 0, edgeTotal = 0;
  for (let i = 0; i < n; i++) {
    if (!near.bits[i]) continue;
    let best = 0, bestD = Infinity;
    for (let c = 0; c < SEED_KINDS; c++) {
      let d = 0;
      for (let k = 0; k < DIM; k++) { const v = features[i * DIM + k] - centers[c * DIM + k]; d += v * v; }
      if (d < bestD) { bestD = d; best = c; }
    }
    kind[i] = best;
    if (deep.bits[i]) { inDeep[best]++; deepTotal++; } else { atEdge[best]++; edgeTotal++; }
  }
  const bits = new Uint8Array(n);
  if (!deepTotal || !edgeTotal) return { width: deep.width, height: deep.height, bits };
  const subject = new Uint8Array(SEED_KINDS);
  for (let c = 0; c < SEED_KINDS; c++) {
    subject[c] = atEdge[c] / edgeTotal < SEED_EDGE_SHARE * (inDeep[c] / deepTotal) ? 1 : 0;
  }
  for (let i = 0; i < n; i++) bits[i] = deep.bits[i] && subject[kind[i]] ? 1 : 0;
  return { width: deep.width, height: deep.height, bits };
}

/**
 * Remove the background a rough outline lets in. `limit` is a hard outer bound:
 * the result never holds a pixel outside it.
 *
 * Two colour models are fitted, one to the pixels taken as subject and one to
 * the ground near the outline, each a mixture of Gaussians over Lab plus local sharpness (an
 * out-of-focus background is the common case). Each pixel inside the limit goes
 * to the model that explains it better; the result is smoothed, its stray
 * pieces dropped (under a tenth of the largest) and its small holes filled
 * (under 2% of it): a second piece of the subject and a real opening both
 * stay. Then the models are fitted again.
 *
 * A limit that is the whole image has no "rest" to learn the background from
 * and is returned as it is.
 * @param {Pixels} pixels @param {Mask} limit @returns {Mask}
 */
export function refineSubject(pixels, limit) {
  const { width, height } = pixels;
  const n = width * height;
  const inside = countBits(limit);
  if (inside === 0 || inside === n) return limit;

  const { lab } = rgbToLab(pixels);
  // The sharpness map is blurred over 5 px, so a sharp subject's value spills
  // that far past its edge, and a lone edge reads as a ridge 11 px wide. A
  // minimum over 6 px takes both away: what is left is sharp AREA.
  const sharp = minFilter(sharpness(pixels), width, height, 6);
  const features = new Float32Array(n * DIM);
  for (let i = 0; i < n; i++) {
    features[i * DIM] = lab[i * 3];
    features[i * DIM + 1] = lab[i * 3 + 1];
    features[i * DIM + 2] = lab[i * 3 + 2];
    features[i * DIM + 3] = SHARP_WEIGHT * sharp[i];
  }

  // Start by taking a band just inside the limit as background too. A rough
  // outline is generous, so that band is mostly ground, and it is the only
  // sample of ground that lies wholly inside the outline (a pale patch beside
  // the subject, say). Later rounds score the band like every other pixel, so
  // a subject that does touch the outline gets it back.
  const band = Math.max(3, Math.round(BAND_SHARE * Math.max(width, height)));
  // The ground is learned only from near the outline. Ground far away says
  // little about what is beside the subject, and in a mixture it outweighs the
  // few samples that do.
  const near = dilate(limit, 3 * band);
  const deep = erode(limit, band);
  let fg = seedSubject(features, deep, near);
  if (countBits(fg) === 0) fg = countBits(deep) ? deep : limit;
  const score = new Float32Array(n);
  for (let round = 0; round < ROUNDS; round++) {
    const fgPts = sample(features, fg.bits, 1, 3);
    const notFg = new Uint8Array(n);
    for (let i = 0; i < n; i++) notFg[i] = near.bits[i] && !fg.bits[i] ? 1 : 0;
    const bgPts = sample(features, notFg, 1, 3);
    if (fgPts.length < DIM * COMPONENTS || bgPts.length < DIM * COMPONENTS) break;
    const fgModel = fitMixture(fgPts), bgModel = fitMixture(bgPts);
    for (let i = 0; i < n; i++) {
      // Clamped, so the blur below is a vote among neighbours: unclamped, a
      // colour the background has none of outweighs its neighbours a
      // thousandfold and the edge moves out by the blur's radius.
      const s = limit.bits[i] ? logProb(fgModel, features, i * DIM) - logProb(bgModel, features, i * DIM) : -SCORE_CLAMP;
      score[i] = s > SCORE_CLAMP ? SCORE_CLAMP : s < -SCORE_CLAMP ? -SCORE_CLAMP : s;
    }
    const smooth = boxBlur(score, width, height, 3);
    const bits = new Uint8Array(n);
    for (let i = 0; i < n; i++) bits[i] = smooth[i] > 0 && limit.bits[i] ? 1 : 0;
    let next = { width, height, bits };
    next = dilate(erode(next, 2), 2);                      // open: drop specks
    // A subject may be several pieces and may have openings: only what is
    // small beside it is noise. A stray piece under PIECE_SHARE of the largest
    // is dropped, a hole under HOLE_SHARE of the subject is filled.
    next = largePieces(next, PIECE_SHARE);
    next = erode(dilate(next, 5), 5);                      // close: bridge small gaps
    next = fillSmallHoles(next, HOLE_SHARE * countBits(next));
    for (let i = 0; i < n; i++) if (!limit.bits[i]) next.bits[i] = 0;
    if (countBits(next) === 0) return next;
    fg = next;
  }
  return fg;
}
