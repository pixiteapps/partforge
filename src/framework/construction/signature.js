// A build-local ID can mean something different after a conditional branch.
export function graphSignature({ output, nodes, features, patterns }) {
  const shape = [output, nodes.map(n => [n.id, n.op, n.label, n.inputs])];
  if (features) shape.push(features.map(f => [f.name, f.nodeIds, f.output]));
  if (patterns) shape.push(patterns.map(p => [p.kind, p.seed, p.instances, p.nodeIds]));
  return JSON.stringify(shape);
}

// Worker transfers and the inspector's cache must account for the same buffers.
export function previewBuffers(data) {
  const buffers = new Set();
  for (const part of [data, ...(data.instances ?? []), ...(data.ghosts ?? []), ...(data.overlays ?? [])]) {
    for (const view of part.regions?.flat() ?? Object.values(part)) {
      if (ArrayBuffer.isView(view)) buffers.add(view.buffer);
    }
  }
  return [...buffers];
}
