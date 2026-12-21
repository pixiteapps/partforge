import { parse } from "acorn";

// Index the host's original ESM. Runtime stack locations can point into a
// minified worker bundle, and source supplied for display must never run.
const key = node => node?.name ?? node?.value;
const prop = (object, name) => object?.properties?.find(p => key(p.key) === name)?.value;

// Follow immutable bindings where they are declared. A guarded profile
// (e.g. slot or null) could only produce a profile card on its non-null arm.
function expression(node, scope) {
  if (node?.type === "Identifier") return scope.get(node.name) ?? node;
  if (node?.type === "ConditionalExpression") {
    if (node.consequent.value === null) return expression(node.alternate, scope);
    if (node.alternate.value === null) return expression(node.consequent, scope);
  }
  return node;
}

function profileExpressions(op, arg, scope) {
  const options = expression(arg, scope);
  if (!options) return;
  if (["extrude", "revolve", "sweep", "screwSweep"].includes(op))
    return [expression(prop(options, "profile") ?? options, scope)];
  if (op !== "loft" && op !== "loftSmooth") return;
  const sections = expression(prop(options, op === "loft" ? "rings" : "sections") ?? options, scope);
  if (sections?.type !== "ArrayExpression" || sections.elements.some(s => s?.type === "SpreadElement"))
    return [sections];
  return sections.elements.map(section => {
    const ring = expression(section, scope);
    return expression(prop(ring, "polygon") ?? ring, scope);
  });
}

function moduleInfo(source) {
  const { body } = parse(source, { ecmaVersion: "latest", sourceType: "module" });
  const definitions = new Map();
  const constants = new Map();
  const helpers = new Map(["namedOutline","circularPattern","linearPattern","placementPattern"].map(k => [k,k]));
  for (const statement of body) {
    if (statement.source?.value === "partforge/geometry") for (const spec of statement.specifiers ?? []) {
      if (helpers.has(spec.imported?.name)) helpers.set(spec.local.name,spec.imported.name);
    }
    const decl = statement.declaration ?? statement;
    if (decl.type === "FunctionDeclaration") definitions.set(decl.id?.name, decl);
    for (const item of decl.declarations ?? []) {
      definitions.set(item.id.name, item.init);
      if (decl.kind === "const" && item.id.name) constants.set(item.id.name, expression(item.init, constants));
    }
  }
  const resolve = node => node?.type === "Identifier" ? definitions.get(node.name) : node;
  const exports = new Map();
  for (const stmt of body) {
    if (stmt.type === "ExportDefaultDeclaration") exports.set("default",resolve(stmt.declaration));
    if (stmt.type !== "ExportNamedDeclaration") continue;
    const decl = stmt.declaration;
    if (decl?.id) exports.set(decl.id.name,decl);
    for (const item of decl?.declarations ?? []) exports.set(item.id.name,item.init);
    for (const spec of stmt.specifiers) exports.set(key(spec.exported),resolve(spec.local));
  }
  return { body, definitions, constants, helpers, resolve, exports };
}

export function sourceIndex(source) {
  return indexFor(moduleInfo(source));
}

// Display reachable local modules together, but parse each in its own scope.
// Keep the entry-only sourceIndex used for saved names independent of the UI.
export function sourceDocument(entry, tree) {
  if (!tree?.files || !tree.entrypoint) return { source: entry, index: sourceIndex(entry) };
  const modules = new Map(), owners = new WeakMap(), files = [];
  let source = "";
  function load(path, text) {
    if (modules.has(path)) return modules.get(path);
    const mod = moduleInfo(text);
    modules.set(path, mod);
    if (source) source += "\n\n// " + path.replace(/[\r\n]/g, "") + "\n";
    const offset = source.length;
    files.push({ path, offset });
    source += text;
    // Acorn positions are relative to the file, the highlighted tokens to the document.
    function shift(node) {
      if (!node?.type) return;
      node.start += offset;
      node.end += offset;
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) child.forEach(shift);
        else shift(child);
      }
    }
    if (offset) mod.body.forEach(shift);
    for (const value of [...mod.definitions.values(), ...mod.exports.values()])
      if (value) owners.set(value, mod);
    for (const stmt of mod.body) {
      if (stmt.type !== "ImportDeclaration" || !stmt.source.value.startsWith(".")) continue;
      const parts = path.split("/").slice(0,-1);
      for (const segment of stmt.source.value.split("/")) {
        if (segment === "..") parts.pop();
        else if (segment && segment !== ".") parts.push(segment);
      }
      const file = parts.join("/");
      if (!Object.hasOwn(tree.files,file) || typeof tree.files[file] !== "string") continue;
      const imported = load(file, tree.files[file]);
      for (const spec of stmt.specifiers) {
        const name = key(spec.imported) ?? "default";
        if (spec.type === "ImportNamespaceSpecifier") continue;
        const value = imported.exports.get(name);
        if (value) mod.definitions.set(spec.local.name, value);
      }
    }
    return mod;
  }
  const main = load(tree.entrypoint, entry);
  return { source, files, index: indexFor(main, owners) };
}

function indexFor(main, owners) {
  const { body, resolve } = main;
  const part = resolve(body.find(n => n.type === "ExportDefaultDeclaration")?.declaration);
  const parts = resolve(prop(part, "parts"));

  return name => {
    const build = resolve(prop(resolve(prop(parts, name)), "build"));
    const calls = new Map();
    const visited = new Set();
    const raw = build?.params?.[1]?.name, derived = build?.params?.[2]?.name;
    // Postorder visits arguments before their consuming operation, including
    // chained calls. Follow local helpers once, guarding recursive definitions.
    function walk(node, reads, scope, mod = main) {
      mod = owners?.get(node) ?? mod;
      scope ??= mod.constants;
      const { definitions, helpers } = mod;
      if (!node?.type || visited.has(node)) return;
      visited.add(node);
      if (node.type === "BlockStatement" || node.params) {
        scope = new Map(scope);
        for (const param of node.params ?? []) scope.delete(param.name);
      }
      if (node.type === "VariableDeclaration") {
        for (const item of node.declarations) {
          walk(item, reads, scope, mod);
          if (!item.id.name) continue;
          if (node.kind === "const") scope.set(item.id.name, expression(item.init, scope));
          else scope.delete(item.id.name);
        }
        return;
      }
      if (node.type === "MemberExpression" && node.object.type === "Identifier") {
        const base = node.object.name;
        if (base === raw || base === derived) reads.add((base === raw ? "p:" : "d:") + key(node.property));
      }
      if (node.type === "CallExpression") {
        const callee = node.callee;
        walk(callee, reads, scope, mod);
        const inputs = new Set();
        for (const arg of node.arguments) walk(arg, inputs, scope, mod);
        if (callee.type === "Identifier") walk(definitions.get(callee.name), inputs, undefined, mod);
        const token = callee.type === "MemberExpression" ? callee.property
          : helpers.has(callee.name) ? callee : null;
        if (token) {
          const op = token === callee ? (helpers.get(token.name) === "namedOutline" ? "outline" : helpers.get(token.name)) : key(token);
          if (!calls.has(op)) calls.set(op, []);
          const site = { start: token.start, end: node.end, inputs };
          const profiles = profileExpressions(op, node.arguments[0], scope);
          if (profiles) site.profiles = profiles;
          if (op === "feature") {
            const options = mod.resolve(node.arguments[0]);
            site.name = (prop(options,"name") ?? options)?.value;
          }
          if (op === "label") site.name = node.arguments[0]?.value;
          const receiver = callee.object;
          if (receiver?.type === "CallExpression" && receiver.callee.type === "MemberExpression") {
            const method = receiver.callee.property;
            site.receiver = { op: key(method), start: method.start };
          }
          calls.get(op).push(site);
        }
        for (const input of inputs) reads.add(input);
        return;
      }
      for (const child of Object.values(node)) {
        if (Array.isArray(child)) for (const item of child) walk(item, reads, scope, mod);
        else walk(child, reads, scope, mod);
      }
    }
    walk(build, new Set());
    return calls;
  };
}

// Profile IDs belong to recorded inputs. Resolve them through the matched
// consuming call without changing operation offsets or saved name keys.
export function profileSources(calls, nodes, offsets) {
  const sites = new Map();
  for (const list of calls.values()) for (const site of list)
    if (site.profiles) sites.set(site.start, site.profiles);
  const ids = new Set(nodes.filter(n => n.op === "profile").map(n => n.id));
  const ranges = new Map();
  for (const node of nodes) {
    const profiles = sites.get(offsets.get(node.id));
    if (!profiles) continue;
    for (const {id,role} of node.inputs) {
      if (!ids.has(id) || ranges.has(id)) continue;
      const section = /^section (\d+)$/.exec(role);
      const expr = profiles[section && profiles.length > 1 ? Number(section[1])-1 : 0];
      if (!expr) continue;
      // Only methods on the builder chain are navigation targets. Calls
      // inside coordinate expressions (Math.min etc.) stay ordinary code.
      const tokens = [];
      for (let call = expr; call?.type === "CallExpression"; call = call.callee.object)
        tokens.push((call.callee.property ?? call.callee).start);
      ranges.set(id, {start:expr.start, end:expr.end, tokens:tokens.reverse()});
    }
  }
  return ranges;
}

// Repeated calls can share a site. Conditional branches can also leave
// sites unused. Only pair sites in order when the counts agree, otherwise
// require an unambiguous read match.
export function sourceLinks(calls, nodes) {
  const links = new Map();
  const groups = new Map();
  for (const node of nodes) {
    if (node.op === "profile") continue; // Synthetic input, never a kernel call.
    const sites = calls.get(node.op);
    if (!sites) continue;
    if (sites.length === 1) {
      links.set(node.id, sites[0].start);
      continue;
    }
    const reads = new Set([...(node.parameterKeys ?? []).map(k => "p:" + k),
      ...(node.derivedKeys ?? []).map(k => "d:" + k.split(".")[0])]);
    const signature = JSON.stringify([node.op, [...reads].sort()]);
    if (!groups.has(signature)) groups.set(signature, { reads, sites, ids: [] });
    groups.get(signature).ids.push(node.id);
  }
  for (const { reads, sites, ids } of groups.values()) {
    const matches = sites.filter(site => [...site.inputs].every(k => reads.has(k)));
    // A clipped disc and a rounded bar both read span. Prefer the call
    // that also accounts for the bar width and corner radius.
    const specificity = matches.reduce((max, site) => Math.max(max, site.inputs.size), 0);
    const best = matches.filter(site => site.inputs.size === specificity);
    if (best.length === 1) for (const id of ids) links.set(id, best[0].start);
    else if (best.length === ids.length) ids.forEach((id, i) => links.set(id, best[i].start));
  }
  return links;
}

// A named chain such as body.cutAll(tools).label("USB") identifies its
// operation even when several calls read the same parameters. Keep this
// display-only refinement out of graphContext's saved naming fingerprints.
export function displayLinks(calls, nodes, cards, groups, patterns = []) {
  // Internal clone/transform calls have no source tokens of their own.
  const generated = new Set(patterns.flatMap(p => p.nodeIds));
  const authored = nodes.filter(n => !n.copy && !generated.has(n.id));
  const links = sourceLinks(calls, authored);
  // Calls in different features often read exactly the same parameters.
  // Within a named feature we can distinguish them even when another feature
  // repeats its operations in a loop.
  for (const group of groups?.values() ?? []) {
    const sites = calls.get("feature")?.filter(s => s.name === group.label);
    if (sites?.length !== 1) continue;
    const { start, end } = sites[0];
    const ids = new Set(group.members.map(n => n.id));
    const local = authored.filter(n => ids.has(cards?.get(n.id)?.id ?? n.id));
    const scoped = new Map();
    for (const op of new Set(local.map(n => n.op))) {
      const inside = calls.get(op)?.filter(s => s.start > start && s.start < end);
      if (inside?.length) scoped.set(op, inside);
    }
    for (const [id, pos] of sourceLinks(scoped, local)) links.set(id, pos);
    // A chain such as cylinder(...).at(...) distinguishes the cylinders
    // actually used from a bare cylinder on an inactive branch.
    const byId = new Map(local.map(n => [n.id,n]));
    for (const [op, sites] of scoped) {
      for (const receiver of new Set(sites.map(s => s.receiver?.op).filter(Boolean))) {
        const chains = sites.filter(s => s.receiver?.op === receiver);
        const matches = local.filter(n => n.op === op && n.inputs[0]?.role === "body" &&
          byId.get(n.inputs[0].id)?.op === receiver);
        if (chains.length !== 1 && chains.length !== matches.length) continue;
        matches.forEach((n,i) => {
          const site = chains[chains.length === 1 ? 0 : i];
          links.set(n.id,site.start);
          links.set(n.inputs[0].id,site.receiver.start);
        });
      }
    }
  }
  for (const op of ["linearPattern","circularPattern","placementPattern"]) {
    const recorded = patterns.filter(p => p.kind + "Pattern" === op);
    const group = recorded.length ? recorded : authored.filter(n => n.op === op);
    const sites = calls.get(op);
    if (sites?.length !== 1 && sites?.length !== group.length) continue;
    group.forEach((n,i) => {
      const pos = sites[sites.length === 1 ? 0 : i].start;
      links.set(n.id,pos);
      // Individually transformed copies stay expanded in the diagram.
      for (const id of n.nodeIds ?? []) links.set(id,pos);
    });
  }
  if (!cards || !calls.has("label")) return links;
  const sites = new Map();
  for (const site of calls.get("label")) {
    if (typeof site.name === "string") sites.set(site.name, sites.has(site.name) ? null : site);
  }
  for (const n of nodes) {
    if (n.op !== "label") continue;
    const card = cards.get(n.id);
    if (!card?.foldedLabels) continue;
    const site = sites.get(n.args[0]);
    if (!site) continue;
    links.set(n.id, site.start);
    if (n.inputs[0].id === card.id && site.receiver?.op === card.op)
      links.set(card.id, site.receiver.start);
  }
  return links;
}
