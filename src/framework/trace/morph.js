// Binary-image helpers for the image tracer: a 3-4 chamfer distance transform
// and the morphology built on it. Integer arithmetic throughout, so the result
// is the same on every machine.

/** @typedef {{ width: number, height: number, bits: Uint8Array }} Mask */

const BIG = 0x3fffffff;

/**
 * The 3-4 chamfer distance from every nonzero cell to the nearest zero cell
 * (3 a straight step, 4 a diagonal one; 0 on a zero cell). With `borderIsZero`
 * the outside of the image counts as zero.
 * @param {ArrayLike<number>} cells @returns {Int32Array}
 */
export function chamfer(cells, width, height, borderIsZero = false) {
  const d = new Int32Array(width * height);
  const edge = borderIsZero ? 0 : BIG;
  const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? edge : d[y * width + x]);
  for (let i = 0; i < d.length; i++) d[i] = cells[i] ? BIG : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (d[i] === 0) continue;
      d[i] = Math.min(d[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (d[i] === 0) continue;
      d[i] = Math.min(d[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
    }
  }
  return d;
}

/** Grow a mask by `r` pixels. @param {Mask} mask @returns {Mask} */
export function dilate(mask, r) {
  const { width, height, bits } = mask;
  const inv = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) inv[i] = bits[i] ? 0 : 1;
  const d = chamfer(inv, width, height, false);
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = d[i] <= 3 * r ? 1 : 0;
  return { width, height, bits: out };
}

/** Shrink a mask by `r` pixels. The image border does not erode it. @returns {Mask} */
export function erode(mask, r) {
  const { width, height, bits } = mask;
  const d = chamfer(bits, width, height, false);
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = d[i] > 3 * r ? 1 : 0;
  return { width, height, bits: out };
}

/** The largest 4-connected piece of a mask (the first found, on a tie). @returns {Mask} */
export function largestPiece(mask) {
  const { width, height, bits } = mask;
  const seen = new Int32Array(bits.length);
  const stack = new Int32Array(bits.length);
  let best = 0, bestSize = 0, id = 0;
  for (let start = 0; start < bits.length; start++) {
    if (!bits[start] || seen[start]) continue;
    id++;
    let top = 0, size = 0;
    stack[top++] = start;
    seen[start] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % width;
      if (x > 0 && bits[i - 1] && !seen[i - 1]) { seen[i - 1] = id; stack[top++] = i - 1; }
      if (x < width - 1 && bits[i + 1] && !seen[i + 1]) { seen[i + 1] = id; stack[top++] = i + 1; }
      if (i >= width && bits[i - width] && !seen[i - width]) { seen[i - width] = id; stack[top++] = i - width; }
      if (i + width < bits.length && bits[i + width] && !seen[i + width]) { seen[i + width] = id; stack[top++] = i + width; }
    }
    if (size > bestSize) { bestSize = size; best = id; }
  }
  const out = new Uint8Array(bits.length);
  if (best) for (let i = 0; i < bits.length; i++) out[i] = seen[i] === best ? 1 : 0;
  return { width, height, bits: out };
}

/** Set every unset cell the image border cannot reach by 4-connected steps. @returns {Mask} */
export function fillHoles(mask) {
  const { width, height, bits } = mask;
  const outside = new Uint8Array(bits.length);
  const stack = new Int32Array(bits.length);
  let top = 0;
  const push = (i) => { if (!bits[i] && !outside[i]) { outside[i] = 1; stack[top++] = i; } };
  for (let x = 0; x < width; x++) { push(x); push((height - 1) * width + x); }
  for (let y = 0; y < height; y++) { push(y * width); push(y * width + width - 1); }
  while (top) {
    const i = stack[--top];
    const x = i % width;
    if (x > 0) push(i - 1);
    if (x < width - 1) push(i + 1);
    if (i >= width) push(i - width);
    if (i + width < bits.length) push(i + width);
  }
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = outside[i] ? 0 : 1;
  return { width, height, bits: out };
}

/** How many cells of a mask are set. */
export function countBits(mask) {
  let n = 0;
  for (let i = 0; i < mask.bits.length; i++) n += mask.bits[i];
  return n;
}

// 4-connected pieces of the pixels where bits[i] === want: an id per pixel (0: not one) and each piece's size.
function pieces(mask, want) {
  const { width, bits } = mask;
  const ids = new Int32Array(bits.length);
  const stack = new Int32Array(bits.length);
  const sizes = [0];
  for (let start = 0; start < bits.length; start++) {
    if (bits[start] !== want || ids[start]) continue;
    const id = sizes.length;
    let top = 0, size = 0;
    stack[top++] = start;
    ids[start] = id;
    while (top) {
      const i = stack[--top];
      size++;
      const x = i % width;
      if (x > 0 && bits[i - 1] === want && !ids[i - 1]) { ids[i - 1] = id; stack[top++] = i - 1; }
      if (x < width - 1 && bits[i + 1] === want && !ids[i + 1]) { ids[i + 1] = id; stack[top++] = i + 1; }
      if (i >= width && bits[i - width] === want && !ids[i - width]) { ids[i - width] = id; stack[top++] = i - width; }
      if (i + width < bits.length && bits[i + width] === want && !ids[i + width]) { ids[i + width] = id; stack[top++] = i + width; }
    }
    sizes.push(size);
  }
  return { ids, sizes };
}

/** Every piece at least `share` of the largest one's size; smaller pieces are dropped. */
export function largePieces(mask, share) {
  const { width, height, bits } = mask;
  const { ids, sizes } = pieces(mask, 1);
  let largest = 0;
  for (const size of sizes) if (size > largest) largest = size;
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = ids[i] && sizes[ids[i]] >= share * largest ? 1 : 0;
  return { width, height, bits: out };
}

/** Fill the enclosed holes of fewer than `maxPixels` pixels; a larger hole is a real opening and stays. */
export function fillSmallHoles(mask, maxPixels) {
  const { width, height, bits } = mask;
  const { ids, sizes } = pieces(mask, 0);
  const open = new Uint8Array(sizes.length);               // pieces of nothing that reach the image's edge
  for (let x = 0; x < width; x++) { open[ids[x]] = 1; open[ids[(height - 1) * width + x]] = 1; }
  for (let y = 0; y < height; y++) { open[ids[y * width]] = 1; open[ids[y * width + width - 1]] = 1; }
  const out = new Uint8Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = bits[i] || (!open[ids[i]] && sizes[ids[i]] < maxPixels) ? 1 : 0;
  return { width, height, bits: out };
}
