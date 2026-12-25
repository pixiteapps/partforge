// Resolve a part's declared `data` ({ name: source }) to parsed numeric arrays + a
// SHA-256 content digest, before the synchronous build — the asset sibling of
// images.js, on the shared resolution core in asset-resolve.js. DOM-free and
// node:-free; crypto.subtle exists in workers and Node.
import { makeAssetResolver, resolveDecl } from "./asset-resolve.js";
import { parseDataFile } from "./geometry/data-format.js";

async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const cache = new Map(); // source → Promise<{digest, arrays}>
const resolveOne = makeAssetResolver(
  cache,
  async (bytes) => {
    const arrays = parseDataFile(bytes);
    return { digest: await sha256Hex(bytes), arrays };
  },
  "resolveData: a data source must be bytes, a URL, or a thunk returning one",
);

// `data` is a plain { name: source } map only: no control drives a data source, so
// there is no function-of-params form (contrast imagesFor).
export { dataFor } from "./asset-decls.js";

// An unset source declares no data for that name — mirrors isNoImageSource.
export const isNoDataSource = (v) => v === undefined || v === null || v === "";

function refuseFunction(dataDecl) {
  if (typeof dataDecl === "function") {
    throw new Error("resolveData: `data` must be a plain { name: source } map");
  }
}

// The declaration less its unset sources, which must not reach ensureData ("" would be
// fetched). `onUnset(name)` hears each one dropped. A function is refused here too, since
// it would otherwise read as an empty map.
export function setDataSources(dataDecl, onUnset = () => {}) {
  refuseFunction(dataDecl);
  return Object.fromEntries(Object.entries(dataDecl ?? {}).filter(([name, src]) => {
    if (!isNoDataSource(src)) return true;
    onUnset(name);
    return false;
  }));
}

export async function resolveData(dataDecl) {
  refuseFunction(dataDecl);
  return resolveDecl(dataDecl, resolveOne);
}

// Forget every resolved source the declaration does not name, so a long-lived worker
// rebound from one part to another does not keep the first part's arrays for good. A
// source still declared keeps its entry (and is not fetched again).
export function releaseData(dataDecl) {
  const kept = new Set(Object.values(dataDecl ?? {}));
  for (const source of [...cache.keys()]) if (!kept.has(source)) cache.delete(source);
}

// Register a part's data on a booted kernel (idempotent per digest). Called in the
// async phase before the synchronous build, as ensureImages is.
export async function ensureData(kernel, dataDecl) {
  if (!dataDecl || typeof kernel?._registerData !== "function") return;
  const resolved = await resolveData(dataDecl);
  for (const [name, { digest, arrays }] of resolved) {
    if (kernel._dataDigest?.(name) === digest) continue;
    await kernel._registerData({ name, digest, arrays });
  }
}
