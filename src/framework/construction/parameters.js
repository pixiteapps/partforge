import { controlNodes } from "../panel/model.js";
import { computeState } from "../panel/panel-state.js";

const supported = new Set(["slider", "number", "checkbox", "radio", "select"]);

// Only subtraction imports dependencies from another branch. Walk the
// entire tool (including compound tools), never the receiving body.
export function relatedControls(node, byId, tree, params, relevant) {
  const wanted = new Set(node.parameterKeys);
  if (node.op === "cut" || node.op === "cutAll") {
    const tools = new Set(node.inputs.filter(i => i.role === "tool").map(i => i.id));
    for (const id of tools) {
      const tool = byId.get(id);
      if (!tool || tool.op === "feature") continue;
      for (const key of tool.parameterKeys ?? []) wanted.add(key);
      for (const input of tool.inputs) tools.add(input.id);
    }
  }
  const state = computeState(tree, { params, relevant });
  const keys = new Set();
  const excluded = new Set();
  for (const control of controlNodes(tree)) {
    const { key, type, id } = control;
    const { visible, dimmed } = state.get(id);
    if (!supported.has(type)) excluded.add(key); // only filters by key, including duplicates
    else if (wanted.has(key) && visible && !dimmed) keys.add(key);
  }
  for (const key of excluded) keys.delete(key);
  return [...keys];
}
