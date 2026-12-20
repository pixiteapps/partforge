// Collapse only a complete set consumed once in one Boolean operand role.
// Keep the raw cards for pinning, source navigation and explicit expansion.
export function foldPatterns(graph, folded, open = new Set()) {
  const uses = new Map();
  for (const node of graph.nodes) for (const {id, role} of node.inputs) {
    if (!uses.has(id)) uses.set(id, []);
    uses.get(id).push({node, role});
  }
  const patterns = new Map(), membership = new Map(), cards = new Map(folded.cards);
  const hidden = new Map();
  for (const pattern of graph.patterns ?? []) {
    const {id, seed, instances, nodeIds, kind, ...options} = pattern;
    const first = uses.get(instances[0])?.[0];
    if (!first || !["union","cutAll","intersect"].includes(first.node.op) ||
        !instances.every(key => {
          const links = uses.get(key);
          return links?.length === 1 && links[0].node === first.node && links[0].role === first.role;
        })) continue;
    const members = nodeIds.map(key => folded.cards.get(key));
    const input = folded.cards.get(seed);
    const keys = new Set(members.flatMap(n => n.parameterKeys ?? []));
    // Include the placed seed's construction, stopping at a combined body.
    for (let n = input; n; n = n.inputs.length === 1 ? folded.cards.get(n.inputs[0].id) : null)
      for (const key of n.parameterKeys ?? []) keys.add(key);
    const card = {id, op:kind+"Pattern", label:kind[0].toUpperCase()+kind.slice(1)+" pattern",
      inputs:[{id:input.id,role:"seed"}], pattern, members, parameterKeys:[...keys],
      args:[{count:instances.length,...options}], open:open.has(id)};
    patterns.set(id,card);
    cards.set(id,card);
    let copy = 1;
    for (const member of members) {
      membership.set(member.id,card);
      member.copy = copy;
      if (instances[copy-1] === member.id) {
        member.copyResult = true;
        copy++;
      }
      if (!card.open) {
        hidden.set(member.id,card);
        cards.set(member.id,card);
      }
    }
  }
  const nodes = [];
  for (const n of folded.nodes) {
    const pattern = hidden.get(n.id);
    if (pattern) {
      if (pattern.members[0] === n) nodes.push(pattern);
      continue;
    }
    const seen = new Set(), inputs = [];
    for (const input of n.inputs) {
      const card = hidden.get(input.id);
      if (!card) inputs.push(input);
      else if (!seen.has(card.id)) {
        inputs.push({...input, id:card.id, count:card.pattern.instances.length});
        seen.add(card.id);
      }
    }
    nodes.push({...n,inputs});
  }
  const index = new Map(nodes.map(n => [n.id,n]));
  for (const [id,card] of cards) if (!card.pattern) cards.set(id, index.get(card.id));
  return {nodes, cards, output:folded.output, patterns, membership};
}
