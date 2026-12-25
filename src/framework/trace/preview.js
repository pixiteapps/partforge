// The preview of a trace: the outlines filled in flat colour. Drawn from the
// OUTLINES, not from the colour map, so it shows what the part will get.

/** @typedef {[number, number][]} Ring */

/**
 * Fill regions into RGBA pixels. A region is `[outer, ...holes]` in pixel
 * coordinates; it is filled even-odd over all its rings, a pixel being in when
 * its centre is. Later layers draw over earlier ones.
 * @param {{ rgb: [number, number, number], regions: Ring[][] }[]} layers
 * @returns {{ width: number, height: number, data: Uint8Array }}
 */
export function fillRings(width, height, layers, { background = [255, 255, 255] } = {}) {
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = background[0]; data[i * 4 + 1] = background[1]; data[i * 4 + 2] = background[2]; data[i * 4 + 3] = 255;
  }
  const xs = [];
  for (const { rgb, regions } of layers) {
    for (const region of regions) {
      let minY = Infinity, maxY = -Infinity;
      for (const ring of region) for (const p of ring) { if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1]; }
      const y0 = Math.max(0, Math.floor(minY)), y1 = Math.min(height - 1, Math.ceil(maxY));
      for (let y = y0; y <= y1; y++) {
        const cy = y + 0.5;
        xs.length = 0;
        for (const ring of region) {
          for (let i = 0, n = ring.length; i < n; i++) {
            const a = ring[i], b = ring[(i + 1) % n];
            if ((a[1] <= cy && b[1] > cy) || (b[1] <= cy && a[1] > cy)) xs.push(a[0] + ((cy - a[1]) / (b[1] - a[1])) * (b[0] - a[0]));
          }
        }
        xs.sort((p, q) => p - q);
        for (let k = 0; k + 1 < xs.length; k += 2) {
          const from = Math.max(0, Math.ceil(xs[k] - 0.5)), to = Math.min(width - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
          for (let x = from; x <= to; x++) {
            const o = (y * width + x) * 4;
            data[o] = rgb[0]; data[o + 1] = rgb[1]; data[o + 2] = rgb[2];
          }
        }
      }
    }
  }
  return { width, height, data };
}
