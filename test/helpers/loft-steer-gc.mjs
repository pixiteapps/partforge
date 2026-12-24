// Run by test/loft-steer-occt.test.js in its own `node --expose-gc` process: steered lofts
// built, dropped and collected. Replicad logs a handle it finds already deleted.
import { bootOcctKernel } from "../../src/testing.js";
import { STEERED } from "../fixtures/steered-lofts.js";

let collected = 0;
const seen = new FinalizationRegistry(() => { collected++; });
const k = await bootOcctKernel();
for (const { opts } of [STEERED.wall, STEERED.direction]) k.loftSmooth(opts);
seen.register({}, 0);
for (let i = 0; i < 20 && !collected; i++) { global.gc(); await new Promise((r) => setTimeout(r, 20)); }
global.gc();
await new Promise((r) => setTimeout(r, 100));
if (!collected) throw new Error("garbage collection never ran");
console.log("collected");
