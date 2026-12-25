// partforge/lines: a flexible line (rope, cord, belt) laid taut over anchors and drums, as a
// line source a part's `lines` block reads. Worker-safe: plain maths, no geometry built.
export { line } from "./framework/lines/line.js";
import { ROPE_MATERIALS } from "./framework/lines/materials.js";

/** The rope presets `rope.material` names. */
export const LINE_ROPE_MATERIALS = Object.freeze(Object.keys(ROPE_MATERIALS));
