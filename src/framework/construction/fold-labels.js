// The recorder emits nodes in build order. Keep the producing operation's
// identity for previews (including its tools), even when the output is a label.
export function foldLabels(graph) {
  const owner = new Map();
  for (const f of graph.features ?? []) for (const id of f.nodeIds) owner.set(id,f.id);
  const uses = new Map();
  for (const n of graph.nodes) {
    for (const { id } of n.inputs) uses.set(id, (uses.get(id) ?? 0) + 1);
  }
  const nodes = [];
  const cards = new Map(); // recorded ID -> visible node, including label aliases
  for (const n of graph.nodes) {
    const input = n.inputs[0]?.id;
    const producer = cards.get(input);
    const name = n.op === "label" && n.args[0];
    if (typeof name === "string" && name.trim() && n.inputs.length === 1 &&
        producer && producer.op !== "label" && uses.get(input) === 1 && owner.get(input) === owner.get(n.id)) {
      (producer.foldedLabels ??= []).push(n);
      producer.label = name.trim();
      cards.set(n.id, producer);
      continue;
    }
    const inputs = n.inputs.map(i => ({ ...i, id: cards.get(i.id)?.id ?? i.id }));
    const card = { ...n, inputs };
    nodes.push(card);
    cards.set(n.id, card);
  }
  return { nodes, cards, output: cards.get(graph.output)?.id };
}

// An explicit name on the operation wins, then a saved manual edit to a
// previously separate Label card. Generated names never hide authored names.
export function namingTarget(node, lookup) {
  if (node.foldedLabels && !lookup(node)?.manual) {
    return node.foldedLabels.findLast(n => lookup(n)?.manual) ?? node;
  }
  return node;
}

export function savedName(node, lookup) {
  const saved = lookup(namingTarget(node, lookup));
  return saved?.manual || !node.foldedLabels ? saved?.name : undefined;
}
