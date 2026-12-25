import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import { dataFor, ensureData, isNoDataSource, releaseData, resolveData } from "../src/framework/data.js";
import { writeSafetensors } from "./helpers/safetensors.js";

// A fresh buffer each call: the resolver's cache is keyed by source identity.
const file = (x = 1) => writeSafetensors({
  points: { dtype: "F32", shape: [2, 3], data: [x, 2, 3, 4, 5, 6] },
  faces: { dtype: "U16", shape: [3], data: [0, 1, 2] },
});
const sha256 = (bytes) => createHash("sha256").update(new Uint8Array(bytes)).digest("hex");

// A view into the middle of a larger buffer, so its own range is what must be read.
function viewOf(bytes) {
  const padded = new Uint8Array(bytes.byteLength + 11);
  padded.set(new Uint8Array(bytes), 5);
  return padded.subarray(5, 5 + bytes.byteLength);
}

test.each([
  ["bytes", (bytes) => bytes],
  ["a typed-array view", (bytes) => viewOf(bytes)],
  ["a thunk", (bytes) => () => bytes],
  ["an async thunk returning a { default } module", (bytes) => async () => ({ default: bytes })],
  ["a { default } module wrapper", (bytes) => ({ default: bytes })],
  ["a URL", (bytes) => new URL(`data:application/octet-stream;base64,${Buffer.from(bytes).toString("base64")}`)],
])("resolveData reads %s to the file's arrays and digest", async (_label, sourceOf) => {
  const bytes = file();
  const resolved = await resolveData({ face: sourceOf(bytes) });
  expect([...resolved.keys()]).toEqual(["face"]);
  const { digest, arrays } = resolved.get("face");
  expect(digest).toBe(sha256(bytes));
  expect(Object.keys(arrays)).toEqual(["points", "faces"]);
  expect(arrays.points).toEqual({ data: new Float32Array([1, 2, 3, 4, 5, 6]), shape: [2, 3], dtype: "F32" });
  expect(arrays.faces).toEqual({ data: new Uint16Array([0, 1, 2]), shape: [3], dtype: "U16" });
});

test("resolveData resolves a missing declaration to an empty map", async () => {
  expect((await resolveData(undefined)).size).toBe(0);
});

test("resolveData rejects a file it cannot read with BAD_DATA_FILE", async () => {
  await expect(resolveData({ face: new Uint8Array([1, 2, 3]) })).rejects.toMatchObject({ code: "BAD_DATA_FILE" });
});

test("resolveData rejects a source outside the grammar", async () => {
  await expect(resolveData({ face: 42 }))
    .rejects.toThrow("resolveData: a data source must be bytes, a URL, or a thunk returning one");
});

test("a function-valued `data` is passed through uncalled, and refused by resolveData", async () => {
  let called = false;
  const part = { data: () => { called = true; return {}; } };
  await expect(resolveData(dataFor(part))).rejects.toThrow("resolveData: `data` must be a plain { name: source } map");
  expect(called).toBe(false);
});

test("dataFor returns the declaration, or undefined when there is none", () => {
  const data = { face: "https://cdn.test/face.safetensors" };
  expect(dataFor({ data })).toBe(data);
  expect(dataFor({})).toBeUndefined();
  expect(dataFor(undefined)).toBeUndefined();
});

test("isNoDataSource is true for an unset source only", () => {
  expect(["", null, undefined].map(isNoDataSource)).toEqual([true, true, true]);
  expect(["x", 0, new ArrayBuffer(0)].map(isNoDataSource)).toEqual([false, false, false]);
});

function stubKernel() {
  const registered = [];
  return {
    registered,
    _registerData: (entry) => { registered.push(entry); },
    _dataDigest: (name) => registered.findLast((entry) => entry.name === name)?.digest,
  };
}

test("ensureData registers a file once per digest", async () => {
  const kernel = stubKernel();
  const bytes = file();
  await ensureData(kernel, { face: bytes });
  await ensureData(kernel, { face: bytes.slice(0) }); // same content, another buffer
  expect(kernel.registered).toHaveLength(1);
  const [{ name, digest, arrays }] = kernel.registered;
  expect(name).toBe("face");
  expect(digest).toBe(sha256(bytes));
  expect(arrays.points.shape).toEqual([2, 3]);
});

test("ensureData registers again when the file changes", async () => {
  const kernel = stubKernel();
  await ensureData(kernel, { face: file(1) });
  await ensureData(kernel, { face: file(9) });
  expect(kernel.registered.map((entry) => entry.arrays.points.data[0])).toEqual([1, 9]);
});

test("ensureData leaves a kernel without _registerData, or a missing declaration, alone", async () => {
  await expect(ensureData({}, { face: file() })).resolves.toBeUndefined();
  const kernel = stubKernel();
  await ensureData(kernel, undefined);
  expect(kernel.registered).toEqual([]);
});

test("releaseData forgets the sources a declaration no longer names, and keeps the rest", async () => {
  let fetchedA = 0, fetchedB = 0;
  const a = () => { fetchedA++; return file(1); };
  const b = () => { fetchedB++; return file(2); };
  await resolveData({ a, b });
  releaseData({ b });
  await resolveData({ a, b });
  expect([fetchedA, fetchedB]).toEqual([2, 1]);
  releaseData(undefined);
  await resolveData({ b });
  expect(fetchedB).toBe(2);
});
