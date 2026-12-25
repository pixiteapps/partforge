// Reads a numeric data file: safetensors (https://github.com/huggingface/safetensors), the
// subset below. The file is 8 bytes of header length (little-endian u64), that many bytes of
// JSON `{ name: { dtype, shape, data_offsets: [begin, end] } }`, then the raw little-endian
// numbers, with the offsets counted from the end of the header. Anything outside the subset
// is refused with a DataFormatError, whose message quotes the file's own text as JSON, so no
// newline in a name reaches it. Pure and worker-safe: it imports the error type alone.
import { DataFormatError } from "./errors.js";

const LENGTH_BYTES = 8;
const MAX_HEADER_BYTES = 65536;
const MAX_ARRAYS = 256;
const MAX_NAME_LENGTH = 64;
const MAX_DIMENSIONS = 4;
// No typed array is longer than this, so no real array has a larger dimension. An array
// with no numbers is not held to its byte count, and this is what bounds its shape.
const MAX_DIMENSION = 2 ** 32 - 1;
const RESERVED_NAMES = ["__proto__", "constructor", "prototype"];

/** The number types a data file may hold, by the format's own spelling. */
export const DATA_DTYPES = Object.freeze({
  F32: { bytes: 4, array: Float32Array },
  F64: { bytes: 8, array: Float64Array },
  I8: { bytes: 1, array: Int8Array },
  U8: { bytes: 1, array: Uint8Array },
  I16: { bytes: 2, array: Int16Array },
  U16: { bytes: 2, array: Uint16Array },
  I32: { bytes: 4, array: Int32Array },
  U32: { bytes: 4, array: Uint32Array },
});

const refuse = (message) => {
  throw new DataFormatError(`data file: ${message}`);
};

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isDimension = (value) => isCount(value) && value <= MAX_DIMENSION;

function readHeader(file) {
  if (file.length < LENGTH_BYTES) refuse(`too short to be a safetensors file (${file.length} bytes)`);
  const length = new DataView(file.buffer, file.byteOffset, LENGTH_BYTES).getBigUint64(0, true);
  if (length > BigInt(MAX_HEADER_BYTES)) {
    refuse(`the header is ${length} bytes, over the limit of ${MAX_HEADER_BYTES} — is this a safetensors file?`);
  }
  const dataStart = LENGTH_BYTES + Number(length);
  if (dataStart > file.length) refuse(`the header (${length} bytes) runs past the end of the file`);
  let header;
  try {
    header = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(file.subarray(LENGTH_BYTES, dataStart)));
  } catch {
    refuse("the header is not valid JSON");
  }
  if (!isObject(header)) refuse("the header is not a JSON object");
  return { header, dataStart };
}

function checkName(name) {
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    refuse(`the array name ${JSON.stringify(name.slice(0, MAX_NAME_LENGTH))} is ${name.length} characters; a name has 1 to ${MAX_NAME_LENGTH}`);
  }
  if (RESERVED_NAMES.includes(name)) refuse(`${JSON.stringify(name)} cannot be used as an array name`);
}

/** Checks one header entry on its own and returns the fields partforge uses. */
function readEntry(name, entry, dataBytes) {
  if (!isObject(entry)) refuse(`array ${JSON.stringify(name)} is not described by an object`);
  const { dtype, shape, data_offsets: offsets } = entry;
  if (typeof dtype !== "string") refuse(`array ${JSON.stringify(name)} has a dtype that is not text`);
  if (!Object.hasOwn(DATA_DTYPES, dtype)) {
    refuse(`array ${JSON.stringify(name)} has the number type ${JSON.stringify(dtype.slice(0, 32))}; the types read are ${Object.keys(DATA_DTYPES).join(", ")}`);
  }
  if (!Array.isArray(shape) || shape.length > MAX_DIMENSIONS || !shape.every(isDimension)) {
    refuse(`array ${JSON.stringify(name)} has a bad shape; a shape is at most ${MAX_DIMENSIONS} whole numbers from 0 to ${MAX_DIMENSION}`);
  }
  if (!Array.isArray(offsets) || offsets.length !== 2 || !offsets.every(isCount) || offsets[0] > offsets[1]) {
    refuse(`array ${JSON.stringify(name)} has bad data_offsets; they are [begin, end] in bytes`);
  }
  const [begin, end] = offsets;
  if (end > dataBytes) {
    refuse(`array ${JSON.stringify(name)} has data_offsets [${begin}, ${end}], past the end of the file's ${dataBytes} data bytes`);
  }
  const expected = shape.reduce((product, size) => product * size, 1) * DATA_DTYPES[dtype].bytes;
  if (end - begin !== expected) {
    refuse(`array ${JSON.stringify(name)} holds ${end - begin} bytes, but ${dtype} [${shape.join(", ")}] needs ${expected}`);
  }
  return { name, dtype, shape: [...shape], begin, end };
}

/** The ranges must cover the data exactly: no byte shared, none unclaimed. */
function checkCoverage(entries, dataBytes) {
  let covered = 0;
  for (const { name, begin, end } of [...entries].sort((a, b) => a.begin - b.begin || a.end - b.end)) {
    if (begin < covered) refuse(`array ${JSON.stringify(name)} overlaps the array before it`);
    if (begin > covered) refuse(`array ${JSON.stringify(name)} has a gap before it (unclaimed bytes: ${begin - covered})`);
    covered = end;
  }
  if (covered < dataBytes) refuse(`there is a gap after the last array (unclaimed bytes: ${dataBytes - covered})`);
}

/**
 * Parses a data file into `{ name: { data, shape, dtype } }`, a null-prototype object in the
 * header's order. Each `data` is a typed array of its own, copied out of `bytes` (an
 * ArrayBuffer or a view), since a range in the file need not be aligned to its number size.
 * `__metadata__` is ignored.
 */
export function parseDataFile(bytes) {
  const file = ArrayBuffer.isView(bytes)
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : new Uint8Array(bytes);
  const { header, dataStart } = readHeader(file);
  const names = Object.keys(header).filter((name) => name !== "__metadata__");
  if (names.length > MAX_ARRAYS) refuse(`it holds ${names.length} arrays, over the limit of ${MAX_ARRAYS}`);

  const dataBytes = file.length - dataStart;
  const entries = names.map((name) => {
    checkName(name);
    return readEntry(name, header[name], dataBytes);
  });
  checkCoverage(entries, dataBytes);

  const result = Object.create(null);
  const base = file.byteOffset + dataStart;
  for (const { name, dtype, shape, begin, end } of entries) {
    const copy = file.buffer.slice(base + begin, base + end);
    result[name] = { data: new DATA_DTYPES[dtype].array(copy), shape, dtype };
  }
  return result;
}
