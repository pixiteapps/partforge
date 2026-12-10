// Draws the image-trace test images and their true subject masks.
//
//   node scripts/make-trace-fixtures.mjs
//
// A one-shot dev tool whose OUTPUTS ARE COMMITTED (test/fixtures/trace/ and
// src/parts/assets/traced-badge.png); nothing runs it at build or test time.
// Every image is drawn from a fixed PRNG, so a second run gives the same bytes.
// The images are ours: drawn here, so there is no question of rights.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PNG } from "pngjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "test/fixtures/trace");
const W = 320, H = 240;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp8 = (v) => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));

/** Draw w×h from `at(x, y) → { rgb, alpha?, subject }`; returns the image and its mask. */
function draw(w, h, at) {
  const image = new PNG({ width: w, height: h });
  const mask = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = at(x, y);
      const i = (y * w + x) * 4;
      image.data[i] = clamp8(p.rgb[0]);
      image.data[i + 1] = clamp8(p.rgb[1]);
      image.data[i + 2] = clamp8(p.rgb[2]);
      image.data[i + 3] = p.alpha ?? 255;
      const m = p.subject ? 255 : 0;
      mask.data[i] = mask.data[i + 1] = mask.data[i + 2] = m;
      mask.data[i + 3] = 255;
    }
  }
  return { image, mask };
}

function boxBlurRgb(png, r) {
  const { width: w, height: h, data } = png;
  const out = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let dy = -r; dy <= r; dy++) {
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
          const i = (yy * w + xx) * 4;
          sum[0] += data[i]; sum[1] += data[i + 1]; sum[2] += data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out.data[o] = Math.round(sum[0] / n);
      out.data[o + 1] = Math.round(sum[1] / n);
      out.data[o + 2] = Math.round(sum[2] / n);
      out.data[o + 3] = 255;
    }
  }
  return out;
}

const save = (dir, name, png) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), PNG.sync.write(png, { deflateLevel: 9 }));
};

const RED = [224, 32, 32], WHITE = [255, 255, 255], BLUE = [32, 48, 208], GREY = [128, 128, 128];
const ORANGE = [217, 105, 42], CREAM = [243, 226, 168], BLACK = [23, 18, 15];

// flat: a red disc with a white square in it and a blue ring round it, on grey.
function flatAt(x, y) {
  const dx = x + 0.5 - 160, dy = y + 0.5 - 120;
  const r = Math.sqrt(dx * dx + dy * dy);
  if (r > 75) return { rgb: GREY, subject: false };
  if (r > 60) return { rgb: BLUE, subject: true };
  if (Math.abs(dx) <= 20 && Math.abs(dy) <= 20) return { rgb: WHITE, subject: true };
  return { rgb: RED, subject: true };
}

// blurred: a checker "wing" on a smooth gradient with two soft pale blobs, all noisy.
function blurred() {
  const rand = mulberry32(7);
  const blob = (x, y, cx, cy, s) => Math.exp(-((x - cx) ** 2 + (y - cy) ** 2) / (2 * s * s));
  return draw(W, H, (x, y) => {
    const dx = (x + 0.5 - 160) / 100, dy = (y + 0.5 - 120) / 55;
    const noise = () => (rand() * 2 - 1) * 6;
    if (dx * dx + dy * dy <= 1) {
      const cell = (Math.floor(x / 14) + Math.floor(y / 14)) % 3;
      const c = [ORANGE, CREAM, BLACK][cell];
      return { rgb: [c[0] + noise(), c[1] + noise(), c[2] + noise()], subject: true };
    }
    const t = x / (W - 1);
    const g = [70 + 60 * t, 130 - 60 * t, 80 + 70 * t];           // green → purple
    const b = Math.min(1, blob(x, y, 40, 40, 34) + blob(x, y, 285, 190, 30));
    const pale = [228, 224, 196];
    return {
      rgb: [0, 1, 2].map((i) => g[i] + (pale[i] - g[i]) * b * 0.85 + noise()),
      subject: false,
    };
  });
}

// shared: a striped ellipse whose orange is also an out-of-focus patch on the ground.
function shared() {
  const inEllipse = (x, y) => {
    const dx = (x + 0.5 - 150) / 85, dy = (y + 0.5 - 120) / 60;
    return dx * dx + dy * dy <= 1;
  };
  const ground = draw(W, H, (x, y) => {
    const inPatch = x >= 215 && x <= 300 && y >= 70 && y <= 170;
    return { rgb: inPatch ? ORANGE : [86, 118, 128], subject: false };
  }).image;
  const soft = boxBlurRgb(ground, 9);
  return draw(W, H, (x, y) => {
    if (inEllipse(x, y)) {
      return { rgb: Math.floor((x + y) / 16) % 2 ? ORANGE : BLACK, subject: true };
    }
    const i = (y * W + x) * 4;
    return { rgb: [soft.data[i], soft.data[i + 1], soft.data[i + 2]], subject: false };
  });
}

// traced-badge: the reference part's image. A leaf in a ring on a soft two-tone
// ground. Its shading is smooth (no per-pixel noise) so the PNG stays small: it
// ships in the npm package.
function badge() {
  const S = 320, C = S / 2;
  const GREEN = [58, 140, 74], DARK = [34, 44, 52], BCREAM = [240, 228, 190];
  return draw(S, S, (x, y) => {
    const dx = x + 0.5 - C, dy = y + 0.5 - C;
    const r = Math.sqrt(dx * dx + dy * dy);
    const shade = Math.round(5 * Math.sin(x / 23) + 5 * Math.cos(y / 31));
    const out = (c, subject) => ({ rgb: [c[0] + shade, c[1] + shade, c[2] + shade], subject });
    if (r > 127) {
      const t = (x + y) / (2 * S);
      return out([150 + 50 * t, 170 - 20 * t, 200 - 40 * t], false);
    }
    if (r > 107) return out(DARK, true);
    // The leaf: two circular arcs meeting at two tips, on the diagonal.
    const u = (dx + dy) / Math.SQRT2, v = (dx - dy) / Math.SQRT2;
    const leaf = Math.sqrt(u * u + (v - 60) ** 2) < 100 && Math.sqrt(u * u + (v + 60) ** 2) < 100;
    if (leaf) return out(Math.abs(u) < 4 ? DARK : GREEN, true);
    return out(BCREAM, true);
  });
}

const flat = draw(W, H, flatAt);
save(OUT, "flat.png", flat.image);
save(OUT, "flat.mask.png", flat.mask);

const cutout = draw(W, H, (x, y) => {
  const p = flatAt(x, y);
  return { ...p, alpha: p.subject ? 255 : 0 };
});
save(OUT, "cutout.png", cutout.image);

const b = blurred();
save(OUT, "blurred.png", b.image);
save(OUT, "blurred.mask.png", b.mask);

const s = shared();
save(OUT, "shared.png", s.image);
save(OUT, "shared.mask.png", s.mask);

save(join(ROOT, "src/parts/assets"), "traced-badge.png", badge().image);

console.log("wrote test/fixtures/trace/{flat,cutout,blurred,shared}.png, their masks, and src/parts/assets/traced-badge.png");
