// Colour maths for the image tracer: sRGB ↔ CIE Lab (D65), a median filter,
// an area-average downscale and a local sharpness map.
//
// Pure functions over typed arrays. No DOM, no node:, no clock, no Math.random.
// Math.pow / Math.cbrt / Math.log1p are not bit-identical across engines, but
// everything they feed is a DISCRETE choice (which palette colour is nearest,
// which side of a mask a pixel is on), so an engine difference could only show
// as a pixel sitting exactly on a tie.

/** @typedef {{ width: number, height: number, data: Uint8Array | Uint8ClampedArray }} Pixels */
/** @typedef {{ width: number, height: number, lab: Float32Array }} LabImage */

const XN = 0.95047, YN = 1, ZN = 1.08883;
const E = 216 / 24389, K = 24389 / 27;

// sRGB byte → linear, by table: 256 values, computed once.
const LINEAR = new Float64Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

const f = (t) => (t > E ? Math.cbrt(t) : (K * t + 16) / 116);

function labOfRgb(r, g, b, out, o) {
  const R = LINEAR[r], G = LINEAR[g], B = LINEAR[b];
  const fx = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / XN);
  const fy = f((0.2126729 * R + 0.7151522 * G + 0.072175 * B) / YN);
  const fz = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / ZN);
  out[o] = 116 * fy - 16;
  out[o + 1] = 500 * (fx - fy);
  out[o + 2] = 200 * (fy - fz);
}

/** `#rrggbb` → `[r, g, b]` bytes. The caller has validated the text. */
export function rgbOfHex(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** `#rrggbb` → `[L, a, b]`. */
export function labOfHex(hex) {
  const [r, g, b] = rgbOfHex(hex);
  const out = [0, 0, 0];
  labOfRgb(r, g, b, out, 0);
  return out;
}

/** `[L, a, b]` → `#rrggbb`, clamped to the sRGB gamut. */
export function labToHex([L, a, b]) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t) => (t * t * t > E ? t * t * t : (116 * t - 16) / K);
  const X = inv(fx) * XN, Y = inv(fy) * YN, Z = inv(fz) * ZN;
  const lin = [
    3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z,
    -0.969266 * X + 1.8760108 * Y + 0.041556 * Z,
    0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z,
  ];
  let hex = "#";
  for (const c of lin) {
    const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    const v = Math.min(255, Math.max(0, Math.round(s * 255)));
    hex += v.toString(16).padStart(2, "0");
  }
  return hex;
}

/** @param {Pixels} pixels @returns {LabImage} */
export function rgbToLab(pixels) {
  const { width, height, data } = pixels;
  const n = width * height;
  const lab = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) labOfRgb(data[i * 4], data[i * 4 + 1], data[i * 4 + 2], lab, i * 3);
  return { width, height, lab };
}

/**
 * A size×size median on each Lab channel: removes sensor noise without moving
 * an edge. The window is clamped at the image border.
 * @param {LabImage} img @returns {LabImage}
 */
export function medianLab(img, size = 3) {
  const { width, height, lab } = img;
  const out = new Float32Array(lab.length);
  const r = (size - 1) >> 1;
  const win = new Float32Array(size * size);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let c = 0; c < 3; c++) {
        let n = 0;
        for (let dy = -r; dy <= r; dy++) {
          const yy = y + dy < 0 ? 0 : y + dy >= height ? height - 1 : y + dy;
          for (let dx = -r; dx <= r; dx++) {
            const xx = x + dx < 0 ? 0 : x + dx >= width ? width - 1 : x + dx;
            // Insertion sort as the window fills: 9 values.
            const v = lab[(yy * width + xx) * 3 + c];
            let j = n++;
            while (j > 0 && win[j - 1] > v) { win[j] = win[j - 1]; j--; }
            win[j] = v;
          }
        }
        out[(y * width + x) * 3 + c] = win[n >> 1];
      }
    }
  }
  return { width, height, lab: out };
}

/**
 * Reduce an image whose longer side is over `maxSide` to `maxSide`, by area
 * averaging (each output pixel is the mean of the source area it covers, colour
 * weighted by alpha). An image that already fits is returned as it is.
 * @param {Pixels} pixels @returns {Pixels}
 */
export function downscale(pixels, maxSide = 1024) {
  const { width, height, data } = pixels;
  const longer = Math.max(width, height);
  if (longer <= maxSide) return pixels;
  const w = Math.max(1, Math.round((width * maxSide) / longer));
  const h = Math.max(1, Math.round((height * maxSide) / longer));
  const out = new Uint8Array(w * h * 4);
  const sx = width / w, sy = height / h;
  for (let y = 0; y < h; y++) {
    const y0 = y * sy, y1 = (y + 1) * sy;
    for (let x = 0; x < w; x++) {
      const x0 = x * sx, x1 = (x + 1) * sx;
      let r = 0, g = 0, b = 0, a = 0, area = 0;
      for (let yy = Math.floor(y0); yy < y1 && yy < height; yy++) {
        const wy = Math.min(y1, yy + 1) - Math.max(y0, yy);
        for (let xx = Math.floor(x0); xx < x1 && xx < width; xx++) {
          const wgt = wy * (Math.min(x1, xx + 1) - Math.max(x0, xx));
          const i = (yy * width + xx) * 4;
          const al = data[i + 3] * wgt;
          r += data[i] * al; g += data[i + 1] * al; b += data[i + 2] * al;
          a += al; area += wgt;
        }
      }
      const o = (y * w + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a);
      }
      out[o + 3] = area > 0 ? Math.round(a / area) : 0;
    }
  }
  return { width: w, height: h, data: out };
}

/**
 * A box blur of radius `r` (a (2r+1)² mean, the window clipped at the border).
 * @param {Float32Array} src one value a pixel @returns {Float32Array}
 */
export function boxBlur(src, width, height, r) {
  const tmp = new Float64Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let sum = 0;
    for (let x = 0; x <= r && x < width; x++) sum += src[row + x];
    for (let x = 0; x < width; x++) {
      const lo = Math.max(0, x - r), hi = Math.min(width - 1, x + r);
      tmp[row + x] = sum / (hi - lo + 1);
      if (x + r + 1 < width) sum += src[row + x + r + 1];
      if (x - r >= 0) sum -= src[row + x - r];
    }
  }
  for (let x = 0; x < width; x++) {
    let sum = 0;
    for (let y = 0; y <= r && y < height; y++) sum += tmp[y * width + x];
    for (let y = 0; y < height; y++) {
      const lo = Math.max(0, y - r), hi = Math.min(height - 1, y + r);
      out[y * width + x] = sum / (hi - lo + 1);
      if (y + r + 1 < height) sum += tmp[(y + r + 1) * width + x];
      if (y - r >= 0) sum -= tmp[(y - r) * width + x];
    }
  }
  return out;
}

/**
 * Local sharpness, one value a pixel: the absolute 4-neighbour Laplacian of
 * luma (0..1), box-blurred with radius 5, then log1p(200·v). An out-of-focus
 * background reads low; a subject in focus reads high.
 * @param {Pixels} pixels @returns {Float32Array}
 */
export function sharpness(pixels) {
  const { width, height, data } = pixels;
  const n = width * height;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    luma[i] = (0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2]) / 255;
  }
  const lap = new Float32Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const l = luma[x > 0 ? i - 1 : i], r = luma[x < width - 1 ? i + 1 : i];
      const u = luma[y > 0 ? i - width : i], d = luma[y < height - 1 ? i + width : i];
      lap[i] = Math.abs(l + r + u + d - 4 * luma[i]);
    }
  }
  const blurred = boxBlur(lap, width, height, 5);
  for (let i = 0; i < n; i++) blurred[i] = Math.log1p(200 * blurred[i]);
  return blurred;
}

/**
 * A minimum filter over a (2r+1)² window, clipped at the border.
 * @param {Float32Array} src one value a pixel @returns {Float32Array}
 */
export function minFilter(src, width, height, r) {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let m = Infinity;
      const hi = Math.min(width - 1, x + r);
      for (let xx = Math.max(0, x - r); xx <= hi; xx++) if (src[y * width + xx] < m) m = src[y * width + xx];
      tmp[y * width + x] = m;
    }
  }
  for (let y = 0; y < height; y++) {
    const lo = Math.max(0, y - r), hi = Math.min(height - 1, y + r);
    for (let x = 0; x < width; x++) {
      let m = Infinity;
      for (let yy = lo; yy <= hi; yy++) if (tmp[yy * width + x] < m) m = tmp[yy * width + x];
      out[y * width + x] = m;
    }
  }
  return out;
}
