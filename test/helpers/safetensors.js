// A safetensors writer for tests only. It keeps its own dtype table on purpose, so a wrong
// entry in the parser's table cannot cancel itself out in a round trip.
const ARRAYS = {
  F32: Float32Array, F64: Float64Array,
  I8: Int8Array, U8: Uint8Array,
  I16: Int16Array, U16: Uint16Array,
  I32: Int32Array, U32: Uint32Array,
};

/** Joins a header (its JSON text) and the data bytes into one file. */
export function safetensorsFile(headerText, body = new Uint8Array(0)) {
  const header = new TextEncoder().encode(headerText);
  const file = new Uint8Array(8 + header.length + body.length);
  new DataView(file.buffer).setBigUint64(0, BigInt(header.length), true);
  file.set(header, 8);
  file.set(body, 8 + header.length);
  return file.buffer;
}

/**
 * Writes `{ name: { dtype, shape, data } }`. The header is padded with spaces to a multiple
 * of 8 bytes, as the reference writer does, then by `pad` more, so `pad: 1` puts the data at
 * an odd offset.
 */
export function writeSafetensors(arrays, { pad = 0, metadata } = {}) {
  const header = metadata ? { __metadata__: metadata } : {};
  const chunks = [];
  let offset = 0;
  for (const [name, { dtype, shape, data }] of Object.entries(arrays)) {
    const chunk = new Uint8Array(ARRAYS[dtype].from(data).buffer);
    header[name] = { dtype, shape, data_offsets: [offset, offset + chunk.length] };
    chunks.push(chunk);
    offset += chunk.length;
  }
  const body = new Uint8Array(offset);
  let at = 0;
  for (const chunk of chunks) {
    body.set(chunk, at);
    at += chunk.length;
  }
  const text = JSON.stringify(header);
  const length = new TextEncoder().encode(text).length;
  return safetensorsFile(text + " ".repeat(((8 - (length % 8)) % 8) + pad), body);
}
