// Run by test/step-writer-gc-occt.test.js in its own `node --expose-gc` process: STEP
// exports with garbage collection forced between them, so replicad's FinalizationRegistry
// frees every writer object it was handed before the next export. An object freed twice
// (or freed while something still owns it) shows up as an error logged by replicad's
// finalizer — "null function or function signature mismatch", "table index is out of
// bounds", "Maximum call stack size exceeded" — and, later, as "memory access out of
// bounds" in the next export. Prints one JSON line: { errors, exports }.
import { bootOcctKernel } from "../../src/testing/occt.js";

const errors = [];
console.error = (...args) => errors.push(args.map((a) => String(a?.message ?? a)).join(" "));
console.log = () => {};   // OCCT's transfer statistics
const k = await bootOcctKernel();
const flush = async () => {
  for (let i = 0; i < 3; i++) { globalThis.gc(); await new Promise((r) => setTimeout(r, 10)); }
};
let exports = 0;
for (let i = 0; i < 4; i++) {
  try {
    await k.toSTEP([{ name: "box", solid: k.box({ size: [10, 10, 10] }) }]);
    exports++;
  } catch (e) { errors.push(String(e?.message ?? e)); }
  await flush();
}
process.stdout.write(`${JSON.stringify({ errors, exports })}\n`);
process.exit(0);
