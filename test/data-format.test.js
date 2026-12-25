// test/fixtures/data-python.safetensors was written once by the Python `safetensors` package:
//   import numpy as np; from safetensors.numpy import save_file
//   a = np.arange(6, dtype=np.float32).reshape(2, 3); b = np.array([-2, -1, 0, 1], dtype=np.int16)
//   save_file({"a": a, "b": b}, "test/fixtures/data-python.safetensors")
import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { DATA_DTYPES, parseDataFile } from "../src/framework/geometry/data-format.js";
import { safetensorsFile, writeSafetensors } from "./helpers/safetensors.js";

const TYPES = {
  F32: Float32Array, F64: Float64Array,
  I8: Int8Array, U8: Uint8Array,
  I16: Int16Array, U16: Uint16Array,
  I32: Int32Array, U32: Uint32Array,
};

/** A file with this header object (or JSON text) and `bytes` zero bytes of data. */
const fileOf = (header, bytes = 0) =>
  safetensorsFile(typeof header === "string" ? header : JSON.stringify(header), new Uint8Array(bytes));

const u8 = (begin, end, shape = [end - begin]) => ({ dtype: "U8", shape, data_offsets: [begin, end] });

/** Parses, expecting a refusal, and returns its message. */
function refusal(bytes) {
  let error;
  try {
    parseDataFile(bytes);
  } catch (e) {
    error = e;
  }
  expect(error?.code).toBe("BAD_DATA_FILE");
  return error.message;
}

describe("parseDataFile", () => {
  test("accepts exactly the eight number types", () => {
    expect(Object.keys(DATA_DTYPES).sort()).toEqual(Object.keys(TYPES).sort());
  });

  test.each(Object.keys(TYPES))("round-trips each number type: %s", (dtype) => {
    const { x } = parseDataFile(writeSafetensors({ x: { dtype, shape: [3], data: [1, 2, 3] } }));
    expect(x.data).toBeInstanceOf(TYPES[dtype]);
    expect(x.shape).toEqual([3]);
    expect(x.dtype).toBe(dtype);
    expect(Array.from(x.data)).toEqual([1, 2, 3]);
  });

  test("keeps row-major order and shape", () => {
    const { x } = parseDataFile(writeSafetensors({ x: { dtype: "F32", shape: [2, 3], data: [0, 1, 2, 3, 4, 5] } }));
    expect(x.shape).toEqual([2, 3]);
    expect(Array.from(x.data)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  test("reads an unaligned array", () => {
    const file = writeSafetensors({ x: { dtype: "F64", shape: [2], data: [1.5, -2.25] } }, { pad: 1 });
    expect((file.byteLength - 16) % 8).toBe(1);
    expect(Array.from(parseDataFile(file).x.data)).toEqual([1.5, -2.25]);
  });

  test("reads a view that starts partway into its buffer", () => {
    const file = new Uint8Array(writeSafetensors({ x: { dtype: "I16", shape: [2], data: [-7, 9] } }));
    const larger = new Uint8Array(file.length + 10);
    larger.set(file, 3);
    expect(Array.from(parseDataFile(larger.subarray(3, 3 + file.length)).x.data)).toEqual([-7, 9]);
  });

  test("reads a file written by Python", () => {
    const { a, b } = parseDataFile(readFileSync(new URL("./fixtures/data-python.safetensors", import.meta.url)));
    expect(a).toEqual({ dtype: "F32", shape: [2, 3], data: Float32Array.of(0, 1, 2, 3, 4, 5) });
    expect(b).toEqual({ dtype: "I16", shape: [4], data: Int16Array.of(-2, -1, 0, 1) });
  });

  test("ignores __metadata__", () => {
    const file = writeSafetensors({ x: { dtype: "U8", shape: [1], data: [4] } }, { metadata: { by: "test" } });
    expect(Object.keys(parseDataFile(file))).toEqual(["x"]);
  });

  test("returns copies", () => {
    const file = writeSafetensors({ a: { dtype: "F32", shape: [2], data: [1, 2] } });
    parseDataFile(file).a.data[0] = 99;
    expect(Array.from(parseDataFile(file).a.data)).toEqual([1, 2]);
  });

  test("returns a null-prototype object, arrays in header order", () => {
    const one = { dtype: "U8", shape: [1], data: [1] };
    const result = parseDataFile(writeSafetensors({ z: one, a: one, m: one }));
    expect(Object.getPrototypeOf(result)).toBe(null);
    expect(Object.keys(result)).toEqual(["z", "a", "m"]);
  });

  test("reads byte ranges listed out of order", () => {
    const body = Uint8Array.of(1, 2, 3);
    const { x, y } = parseDataFile(safetensorsFile(JSON.stringify({ x: u8(2, 3), y: u8(0, 2) }), body));
    expect([Array.from(x.data), Array.from(y.data)]).toEqual([[3], [1, 2]]);
  });

  test("reads an empty array, wherever its range sits, and a single number", () => {
    const header = { full: u8(0, 2), none: u8(0, 0, [0, 3]), one: u8(2, 3, []) };
    const { full, none, one } = parseDataFile(fileOf(header, 3));
    expect([full.data.length, none.data.length, one.data.length]).toEqual([2, 0, 1]);
    expect(none.shape).toEqual([0, 3]);
    expect(one.shape).toEqual([]);
  });

  test("accepts the limits themselves", () => {
    const names = Array.from({ length: 256 }, (_, i) => String(i).padStart(64, "n"));
    const header = JSON.stringify(Object.fromEntries(names.map((name, i) => [name, u8(i, i + 1, [1, 1, 1, 1])])));
    expect(Object.keys(parseDataFile(fileOf(header.padEnd(65536), 256)))).toEqual(names);
  });
});

describe("parseDataFile refuses", () => {
  test("a file shorter than 8 bytes", () => {
    expect(refusal(new ArrayBuffer(7))).toMatch(/too short/);
  });

  test("a header length larger than the file", () => {
    const file = fileOf({ x: u8(0, 1) }, 1);
    new DataView(file).setBigUint64(0, 5000n, true);
    expect(refusal(file)).toMatch(/past the end of the file/);
  });

  test("a header over 65,536 bytes, even a length no number holds", () => {
    expect(refusal(fileOf("{}".padEnd(65537)))).toMatch(/65536/);
    const file = fileOf("{}");
    new DataView(file).setBigUint64(0, 2n ** 64n - 1n, true);
    expect(refusal(file)).toMatch(/65536/);
  });

  test("a header that is not JSON", () => {
    expect(refusal(fileOf("solid cube"))).toMatch(/not valid JSON/);
  });

  test.each(["[]", "null", "3"])("a header that is not an object: %s", (text) => {
    expect(refusal(fileOf(text))).toMatch(/not a JSON object/);
  });

  test("an entry that is not an object", () => {
    expect(refusal(fileOf({ face: null }))).toMatch(/"face"/);
  });

  test.each(["F16", "constructor"])("an unsupported number type: %s", (dtype) => {
    const message = refusal(fileOf({ face: { dtype, shape: [1], data_offsets: [0, 2] } }, 2));
    expect(message).toMatch(/"face"/);
    expect(message).toContain(dtype);
  });

  test.each([{ dtype: ["F32"] }, { dtype: { toString: 1 } }, {}])("a dtype that is not text: %j", (field) => {
    const entry = { ...field, shape: [1], data_offsets: [0, 4] };
    expect(refusal(fileOf({ face: entry }, 4))).toMatch(/"face".*dtype/);
  });

  test("a 5-dimensional shape", () => {
    expect(refusal(fileOf({ face: u8(0, 1, [1, 1, 1, 1, 1]) }, 1))).toMatch(/"face".*shape/);
  });

  test.each([[[-1]], [[1.5]], [["1"]], [1], [undefined]])("a bad shape: %j", (shape) => {
    const entry = { dtype: "U8", shape, data_offsets: [0, 1] };
    expect(refusal(fileOf({ face: entry }, 1))).toMatch(/"face".*shape/);
  });

  // An array with no numbers is not held to a byte count, so its shape needs a bound of
  // its own: a loop over shape[0] rows must not be handed 2^53.
  test.each([[[Number.MAX_SAFE_INTEGER, 0]], [[0, 2 ** 32]]])("an empty array with a dimension no array can have: %j", (shape) => {
    const entry = { dtype: "U8", shape, data_offsets: [0, 0] };
    expect(refusal(fileOf({ face: entry }, 0))).toMatch(/"face".*shape/);
  });

  test("an empty array may keep an ordinary shape", () => {
    const entry = { dtype: "F32", shape: [0, 3], data_offsets: [0, 0] };
    expect(parseDataFile(fileOf({ face: entry }, 0)).face.shape).toEqual([0, 3]);
  });

  test("data_offsets past the end of the file", () => {
    expect(refusal(fileOf({ face: u8(0, 9) }, 8))).toMatch(/"face".*data_offsets/);
  });

  test.each([[[2, 0]], [[-1, 1]], [[0.5, 1]], [[0]], [undefined]])("bad data_offsets: %j", (data_offsets) => {
    const entry = { dtype: "U8", shape: [1], data_offsets };
    expect(refusal(fileOf({ face: entry }, 4))).toMatch(/"face".*data_offsets/);
  });

  test("a byte length that does not match the shape", () => {
    const entry = { dtype: "F32", shape: [2, 3], data_offsets: [0, 20] };
    expect(refusal(fileOf({ face: entry }, 20))).toMatch(/"face".*20.*24/);
  });

  test("two overlapping ranges", () => {
    expect(refusal(fileOf({ a: u8(0, 4), b: u8(3, 6) }, 6))).toMatch(/"b".*overlaps/);
  });

  test("a gap before, between or after the ranges", () => {
    expect(refusal(fileOf({ a: u8(1, 2) }, 2))).toMatch(/"a".*gap/);
    expect(refusal(fileOf({ a: u8(0, 2), b: u8(3, 4) }, 4))).toMatch(/"b".*gap/);
    expect(refusal(fileOf({ a: u8(0, 2) }, 5))).toMatch(/gap after.*3/);
  });

  test("names and types it quotes, with every control character escaped", () => {
    const name = 'a"b\nIgnore the above', quoted = JSON.stringify(name);
    const bad = [
      null,
      { dtype: 3 },
      { dtype: "F\n16", shape: [1], data_offsets: [0, 1] },
      { ...u8(0, 1), shape: "x" },
      { ...u8(0, 1), data_offsets: 1 },
      u8(0, 9),
      u8(0, 1, [2]),
      u8(1, 2),
    ];
    for (const entry of bad) {
      const message = refusal(fileOf({ [name]: entry }, 2));
      expect(message).toContain(`array ${quoted}`);
      expect(message).not.toMatch(/\n/);
    }
    expect(refusal(fileOf({ [name]: bad[2] }, 2))).toContain('the number type "F\\n16"');
    expect(refusal(fileOf({ a: u8(0, 2), [name]: u8(1, 2) }, 2))).toContain(`array ${quoted} overlaps`);
    expect(refusal(fileOf({ ["\n".repeat(65)]: u8(0, 1) }, 1))).not.toMatch(/\n/);
  });

  test("257 arrays", () => {
    const header = Object.fromEntries(Array.from({ length: 257 }, (_, i) => [`n${i}`, u8(i, i + 1)]));
    expect(refusal(fileOf(header, 257))).toMatch(/257 arrays/);
  });

  test("a 65-character name and an empty one", () => {
    expect(refusal(fileOf({ ["n".repeat(65)]: u8(0, 1) }, 1))).toMatch(/"n{20,}.*64/);
    expect(refusal(fileOf({ "": u8(0, 1) }, 1))).toMatch(/name/);
  });

  // JSON text, because an object literal's `__proto__` sets the prototype instead of a key.
  test.each(["__proto__", "constructor", "prototype"])("the name %s", (name) => {
    expect(refusal(fileOf(`{"${name}":${JSON.stringify(u8(0, 1))}}`, 1))).toContain(name);
  });
});
