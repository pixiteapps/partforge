// The numeric data files a kernel can read by name: the store behind `k.data(name)`, one
// per kernel instance on either backend. The framework registers a part's declared `data`
// before the build (`_registerData`, called by ensureData in ../data.js); the store lives as
// long as the kernel and holds plain data, so there is nothing to track or dispose.
//
// Reads copy. The registered arrays are shared with the resolver's cache and with every
// other kernel, so a build that writes into what it was handed must not reach them.

import { DataInDryRunError } from "./errors.js";

export function createDataStore() {
  const entries = new Map(); // name -> { digest, arrays: { [arrayName]: { data, shape, dtype } } }

  return {
    register({ name, digest, arrays }) {
      entries.set(name, { digest, arrays });
    },
    digest: (name) => entries.get(name)?.digest,
    // Drop every name NOT in `keep`: a name another part declared must not keep resolving.
    prune(keep) {
      for (const name of [...entries.keys()]) if (!keep.has(name)) entries.delete(name);
    },
    read(name) {
      const entry = entries.get(name);
      if (!entry) throw new Error(`data: unknown data "${name}" — declare it in the part's \`data\` field`);
      const copy = Object.create(null); // array names come from the file, so no prototype to collide with
      for (const [arrayName, { data, shape, dtype }] of Object.entries(entry.arrays)) {
        copy[arrayName] = { data: data.slice(), shape: [...shape], dtype };
      }
      return copy;
    },
  };
}

// `k.data` for a geometry-free kernel (probe.js, ../pose-probe-core.js), which has no files of
// its own. `data` is the Map resolveData returns, or nothing. A name it holds reads as it does
// in a real build; any other is refused, and `onRefuse` hears it first, so a build that
// swallows the error is still on record as refused.
export function createDryRunData(data, onRefuse) {
  const store = createDataStore();
  for (const [name, { digest, arrays }] of data ?? []) store.register({ name, digest, arrays });
  return (name) => {
    if (!data?.has(name)) {
      onRefuse();
      throw new DataInDryRunError();
    }
    return store.read(name);
  };
}
