// A minimal PNG writer for the profile drawer: 8-bit, no interlace, one IDAT. RGBA in;
// written as RGB (colour type 2) when every pixel is opaque — the drawer's always are, and
// dropping the constant alpha byte is about a tenth off the file — else as RGBA (type 6).
// Worker-safe and Node-safe alike: the only platform API is CompressionStream ("deflate"
// is the zlib stream a PNG's IDAT holds), a global in Node 18+ and in every browser's Web
// Worker, reached through Blob and Response (also globals in both). No package, no DOM,
// no `node:` import (test/worker-layering.test.js). Deterministic for the same pixels.

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// One chunk: length, type, data, CRC over type + data.
function chunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

/** `rgba` (width * height * 4 bytes, rows top to bottom) as the bytes of a PNG file. */
export async function encodePng(rgba, width, height) {
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) {
    throw new Error(`encodePng: width and height must be positive integers, got ${width} x ${height}`);
  }
  if (!(rgba?.length === width * height * 4)) {
    throw new Error(`encodePng: expected ${width * height * 4} bytes of RGBA, got ${rgba?.length}`);
  }
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] !== 255) { opaque = false; break; }
  const bpp = opaque ? 3 : 4;
  // bit depth 8, colour type 2 (RGB) or 6 (RGBA), deflate, filter set 0, no interlace
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  // Every row is written with filter type 0 (none): a filter byte, then the row as is.
  const stride = width * bpp;
  const raw = new Uint8Array(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1;
    if (!opaque) { raw.set(rgba.subarray(y * stride, (y + 1) * stride), row); continue; }
    for (let x = 0, src = y * width * 4, dst = row; x < width; x++, src += 4, dst += 3) {
      raw[dst] = rgba[src]; raw[dst + 1] = rgba[src + 1]; raw[dst + 2] = rgba[src + 2];
    }
  }
  const parts = [Uint8Array.from(SIGNATURE), chunk("IHDR", header), chunk("IDAT", await deflate(raw)), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function base64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The same picture as a `data:image/png;base64,` URL. */
export const pngDataUrl = async (rgba, width, height) => `data:image/png;base64,${base64(await encodePng(rgba, width, height))}`;
