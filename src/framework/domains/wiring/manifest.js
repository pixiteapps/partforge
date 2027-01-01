import { WIRING_LINT_RULES } from "./lint.js";

export default {
  id: "wiring",
  title: "Wiring",
  when: "electrical cables and wires routed through a part: clips, connectors, service loops across hinges, cables through a rotating joint; bend radius and twist over a motion",
  subpath: "partforge/wiring",
  guide: "docs/domains/wiring.md",
  referenceParts: ["src/parts/cable-arm.js"],
  kernelOps: [],
  lintRules: WIRING_LINT_RULES,
  oracle: { facts: null, metrics: {}, checks: [] },
  processes: [],
  workerSafe: true,
};
