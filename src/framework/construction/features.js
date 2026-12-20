// Display IDs are negative. Geometry and preview IDs remain the recorder's.
export function featureGroups(graph, folded) {
  const groups = new Map(), owners = new Map();
  for (const f of graph.features ?? []) {
    const members = [...new Set(f.nodeIds.map(id => folded.cards.get(id)))];
    const group = {
      id: -f.id, op: "feature", label: f.name, description: f.description,
      members, previewId: f.output, args: [], inputs: [],
      parameterKeys: [...new Set([...(f.parameterKeys ?? []), ...members.flatMap(n => n.parameterKeys ?? [])])],
    };
    if (!f.nodeIds.includes(f.output)) {
      group.note = "This feature has no new result to preview.";
      group.previewId = undefined;
    }
    groups.set(group.id,group);
    for (const n of members) owners.set(n.id,group);
  }
  for (const n of folded.nodes) {
    for (const {id} of n.inputs) {
      const owner = owners.get(id);
      if (owner && owner !== owners.get(n.id) && folded.cards.get(owner.previewId)?.id !== id)
        owner.note = "Another operation uses an intermediate result. This feature stays expanded.";
    }
  }
  return { groups, owners };
}

export function visibleGraph(folded, groups, owners, open, focus) {
  const nodes = [], aliases = new Map(), children = new Map(), byId = new Map();
  for (const group of groups.values()) {
    group.open = !!group.note || open.has(group.id);
    group.inputs = [];
    byId.set(group.id,group);
    children.set(group.id,[]);
    if (group.open) continue;
    for (const n of group.members) {
      aliases.set(n.id,group.id);
      const pattern = folded.membership?.get(n.id);
      if (pattern) aliases.set(pattern.id,group.id);
    }
  }
  const visible = id => {
    const card = folded.cards.get(id)?.id ?? id;
    return aliases.get(card) ?? card;
  };
  const seen = new Set();
  for (const raw of folded.nodes) {
    const owner = owners.get(raw.id);
    const inputs = raw.inputs.map(i => ({ ...i, id: visible(i.id) }));
    if (owner) for (const input of inputs) {
      if (input.id === owner.id || owners.get(input.id) === owner) continue;
      const key = [owner.id,input.id,input.role].join("/");
      if (!seen.has(key)) owner.inputs.push(input);
      seen.add(key);
    }
    if (owner && !owner.open) {
      if (owner.members[0] === raw) nodes.push(owner);
    } else {
      // Only a collapsed boundary can coalesce distinct inputs.
      const linked = new Set();
      nodes.push({ ...raw, inputs: inputs.filter(i => {
        if (i.id >= 0) return true;
        const key = i.id + "/" + i.role;
        if (linked.has(key)) return false;
        linked.add(key);
        return true;
      }) });
    }
  }
  const focused = groups.get(focus);
  if (focused) {
    const inside = nodes.filter(n => owners.get(n.id) === focused);
    const external = new Set(focused.inputs.map(i => i.id));
    const refs = nodes.filter(n => external.has(n.id)).map(n => ({
      id:n.id, op:"reference", origin:groups.get(n.id)?.id ?? owners.get(n.id)?.id,
      previewId:n.previewId ?? n.id, label:n.label ?? n.op, args:[], inputs:[],
    }));
    nodes.length = 0;
    for (const n of refs) nodes.push(n);
    for (const n of inside) nodes.push(n);
    if (focused.previewId) nodes.push({id:0, op:"output", label:"Feature result", args:[],
      inputs:[{id:visible(focused.previewId),role:"solid"}]});
  } else nodes.push({ id:0, op:"output", inputs:[{id:visible(folded.output),role:"solid"}], args:[] });
  const parents = new Map();
  for (const n of nodes) {
    byId.set(n.id,n);
    if (!children.has(n.id)) children.set(n.id,[]);
    parents.set(n.id,n.inputs.map(i=>i.id));
  }
  for (const group of groups.values()) parents.set(group.id,group.inputs.map(i=>i.id));
  for (const n of nodes) for (const {id} of n.inputs) {
    children.get(id).push(n.id);
    const owner = owners.get(id);
    if (owner && owner !== owners.get(n.id)) children.get(owner.id).push(n.id);
  }
  for (const card of folded.patterns?.values() ?? []) {
    if (!card.open) continue;
    const inputs = card.inputs.map(i => ({...i,id:visible(i.id)}));
    byId.set(card.id,{...card,inputs});
    parents.set(card.id,inputs.map(i => i.id));
    children.set(card.id,[...new Set(card.pattern.instances.flatMap(id => children.get(id) ?? []))]);
  }
  return { nodes, byId, children, parents, visible };
}

// Recorder IDs shift after a conditional branch. Only carry an operation
// across a structural change if its feature and local identity still agree.
export function navigationMap(before, after) {
  function index(graph) {
    const keys = new Map(), owners = new Map(), counts = new Map();
    for (const f of graph.features ?? []) {
      keys.set(-f.id,JSON.stringify(["feature",f.name]));
      for (const id of f.nodeIds) owners.set(id,-f.id);
    }
    for (const n of [...graph.nodes,...(graph.patterns ?? [])]) {
      if (n.feature) owners.set(n.id,-n.feature);
      const owner = owners.get(n.id);
      if (!owner) continue;
      const name = JSON.stringify([keys.get(owner),n.op ?? n.kind,n.label,n.parameterKeys,n.derivedKeys]);
      const order = counts.get(name) ?? 0;
      counts.set(name,order+1);
      keys.set(n.id,name+":"+order);
    }
    return {keys,owners};
  }
  const old = index(before);
  const next = new Map([...index(after).keys].map(([id,key]) => [key,id]));
  const match = id => next.get(old.keys.get(id));
  const mapSet = set => new Set([...set].map(match).filter(id=>id!=null));
  return state => {
    state.focused = match(state.focused);
    state.selected = match(state.selected) ?? match(old.owners.get(state.selected));
    state.pinned = match(state.pinned);
    state.open = mapSet(state.open);
    state.instances = mapSet(state.instances);
    state.expanded.clear();
  };
}
