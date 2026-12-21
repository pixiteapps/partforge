import { referenceIndex } from "./references.js";
import { foldPatterns } from "./patterns.js";
import { patternCaption, patternDrawing } from "./pattern-drawing.js";
import { svg, miniature, dimensions } from "./drawing.js";
import { assistance } from "./assistance.js";
import { createInspector } from "./inspector.js";
import { featureGroups, visibleGraph, navigationMap } from "./features.js";
import { foldLabels } from "./fold-labels.js";
import { graphSignature } from "./signature.js";
import { Graph, layout } from "@dagrejs/dagre";

const families = [
  [/Pattern$/, "⠿", "var(--pattern)"],
  [/^output$/, "◆", "var(--pf-muted)"],
  [/union|cut|intersect|subtract/i, "◒", "#e98942"],
  [/shape|profile|text|vector|outline/i, "◇", "#a180eb"],
  [/translate|rotate|mirror|scale|along|^at$/i, "↗", "#d5a32e"],
  [/fillet|chamfer|round/i, "◜", "#e36c9f"],
  [/extrude|loft|sweep|revolve|hull/i, "⬡", "#29b58c"],
  [/.*/, "◉", "#5793ef"],
];
const title = op => ({ profile: "2D profile", shape2d: "2D profile", cutAll: "Batch cut", at: "Translate" }[op] ?? op[0].toUpperCase() + op.slice(1));
const format = a => JSON.stringify(a, (_, v) => typeof v === "number" ? +v.toFixed(4) : v);
const nodeTitle = node => node.displayName ?? node.label ?? node.hole?.title ?? (node.copyResult ? "Copy " + node.copy + " · " + title(node.op) : title(node.op));
function caption({ pattern, hole, op, args, inputs, profile, degrees, sectionCount, height }) {
  if (hole) return "Ø" + format(hole.bore) + " × " + format(hole.depth) + " mm · " + (hole.through ? "Through" : "Blind");
  if (pattern) return patternCaption(pattern);
  if (op === "reference") return "External input";
  if (profile) return dimensions(profile);
  if (degrees != null) return format(degrees) + "° around Z";
  if (sectionCount) return sectionCount + " sections";
  const a = args[0];
  if (op === "sweep") return "Along path";
  if (op === "screwSweep") return format(a.turns) + " turns";
  if (op === "outline") return a.points + " points";
  if (op === "cylinder" && a && typeof a === "object") return "Ø" + format(a.d ?? 2*a.r) + " × " + format(a.h) + " mm";
  if (op === "extrude" && height != null) return (a?.plane ? a.plane + " · " : "") + format(height) + " mm";
  if (op === "shape2d") return a?.segments ? (Array.isArray(a.segments) ? a.segments.length : parseInt(a.segments,10)) + " segments" : "Planar contour";
  if (op === "cutAll" && Array.isArray(a)) return a.length + " profiles";
  if (op === "output") return "Final solid";
  if (inputs.length > 1) return inputs.length + " inputs";
  const s = format(a ?? []).replaceAll('"', "");
  return s.length > 19 ? s.slice(0, 18) + "…" : s;
}
// Traverse iteratively so long chains of cuts don't exhaust the call stack.
function related(id, links, limit = Infinity) {
  const ids = new Set([id]);
  for (const key of ids) for (const next of links.get(key) ?? []) {
    if (ids.size >= limit) return ids;
    ids.add(next);
  }
  return ids;
}

export function createDiagram(panel, onSelect, editor) {
  const canvas = panel.querySelector(".diagram svg"), aside = panel.querySelector("aside");
  const count = panel.querySelector(".count");
  let graphData, labels, recorded, projection, groups, owners, visibleId;
  const open = new Set();
  const toolbar = document.createElement("span");
  toolbar.className = "feature-actions";
  toolbar.hidden = true;
  count.after(toolbar);
  for (const expand of [false,true]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = expand ? "Expand all" : "Collapse all";
    button.onclick = () => {
      if (canvas.parentElement.inert) return;
      open.clear();
      if (expand) for (const id of groups.keys()) open.add(id);
      rebuild();
      followSelection();
      render(true);
    };
    toolbar.append(button);
  }
  let nodes, byId, parents, children, selected, pinned, signature, root, bounds;
  let x = 0, y = 0, scale = 1, auto = true;
  const large = () => nodes.length > 120;
  const cards = new Map(), edges = [];
  function transform() { root?.setAttribute("transform", `translate(${x} ${y}) scale(${scale})`); }
  function fit() {
    cancelAnimationFrame(animation);
    if (!bounds) return;
    const active = patternFor(selected);
    const target = active?.open && layoutGraph.node(String(active.id));
    const area = target || bounds;
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) { auto = true; return; }
    scale = Math.min(1.25, (w-28)/area.width, (h-28)/area.height);
    if (scale <= 0) return;
    x = w/2-(target ? target.x : bounds.width/2)*scale;
    y = h/2-(target ? target.y : bounds.height/2)*scale;
    auto = true;
    transform();
  }
  function zoom(factor, cx, cy) {
    cancelAnimationFrame(animation);
    const next = Math.max(.025, Math.min(4, scale*factor));
    x = cx + (x-cx)*next/scale;
    y = cy + (y-cy)*next/scale;
    scale = next;
    auto = false;
    transform();
  }
  // A phone with its inspector open has a wide, shallow drawing area.
  // Route the seed and pattern side by side there so both remain legible.
  const isVertical = () => canvas.clientWidth < (groups?.size ? 720 : 520) &&
    (!canvas.clientHeight || canvas.clientHeight > 210 || canvas.clientWidth < canvas.clientHeight*1.6);
  let vertical = isVertical();
  const observer = new ResizeObserver(() => {
    if (!canvas.clientWidth) return;
    if (vertical !== isVertical()) {
      vertical = !vertical;
      if (nodes) render(true);
    } else if (auto) fit();
  });
  observer.observe(canvas);
  const pointers = new Map();
  function gesture() {
    const [a,b=a] = pointers.values();
    return [(a.x+b.x)/2, (a.y+b.y)/2, Math.hypot(a.x-b.x,a.y-b.y)];
  }
  canvas.onwheel = e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    zoom(Math.exp(-e.deltaY*.002), e.clientX-rect.left, e.clientY-rect.top);
  };
  canvas.onpointerdown = e => {
    canvas.focus({preventScroll:true});
    pointers.set(e.pointerId, {x:e.clientX,y:e.clientY});
    if (!e.target.closest(".node")) canvas.setPointerCapture(e.pointerId);
  };
  canvas.onpointermove = e => {
    if (!pointers.has(e.pointerId)) return;
    const [px,py,d] = gesture();
    pointers.set(e.pointerId, {x:e.clientX,y:e.clientY});
    const [cx,cy,dist] = gesture();
    x += cx-px; y += cy-py;
    const rect = canvas.getBoundingClientRect();
    zoom(d ? dist/d : 1, cx-rect.left, cy-rect.top);
  };
  canvas.onpointerup = canvas.onpointercancel = canvas.onpointerleave = e => pointers.delete(e.pointerId);
  canvas.onclick = e => { if (e.target === canvas) choose(null); };

  const cardWidth = n => n.op === "reference" ? 158 : n.pattern ? 218 : n.op === "feature" ? 258 : n.foldedLabels || n.hole ? 260 : editor.request ? 202 : 148;
  const assistant = editor.request && assistance(editor, () => {
    for (const node of projection.nodes) {
      node.displayName = assistant.label(node);
      if (byId.has(node.id)) byId.get(node.id).displayName = node.displayName;
      const card = cards.get(node.id);
      if (card && byId.get(node.id)?.op !== "reference") relabel(card,node);
    }
    highlight();
    editor.onLabels();
  });
  function fitText(el, text, width) {
    el.textContent = text;
    if (el.getComputedTextLength() <= width) return;
    let low = 0, high = text.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      el.textContent = text.slice(0,mid) + "…";
      if (el.getComputedTextLength() > width) high = mid - 1;
      else low = mid;
    }
    el.textContent = text.slice(0,low) + "…";
  }
  function relabel(card,n) {
    const width = cardWidth(n);
    const label = nodeTitle(n);
    let summary = caption(n);
    if (n.op === "cutAll" && (n.foldedLabels || n.inputs.some(i => i.count))) {
      const tools = n.inputs.reduce((sum,i) => sum + (i.role === "tool" ? i.count ?? 1 : 0),0);
      summary = tools + (tools === 1 ? " tool" : " tools");
    }
    if (n.op === "output" && n.label) summary = "Feature output";
    const detail = n.foldedLabels ? title(n.op) + " · " + summary
      : n.displayName && !n.profile && !n.degrees && !n.sectionCount ? title(n.op)+" · #"+n.id : summary;
    const full = label + (n.foldedLabels ? " · " + detail :
      (n.displayName ? " · " + title(n.op) + " #" + n.id : "") + " " + summary);
    card.setAttribute("aria-label",full);
    card.querySelector("title").textContent = full;
    fitText(card.querySelector(".name"), label, width-52);
    fitText(card.querySelector(".args"), detail, width-26);
  }
  let references;
  const index = () => references ??= referenceIndex(graphData, labels, groups, editor);
  function addToChat(node) {
    if (!node || canvas.parentElement.inert) return;
    const ref = index().reference(node, nodeTitle(node));
    if (ref) editor.onAddToChat(ref);
  }
  const inspector = createInspector(aside, choose, editor, assistant, {toggleFeature, focusFeature, togglePattern, addToChat});
  const zoomButton = panel.querySelector(".zoom-selection");
  const crumbs = panel.querySelector(".crumbs");
  zoomButton.onclick = zoomSelection;
  let focused, animation, layoutGraph;
  const history = [];
  const instances = new Set();
  const patternFor = id => projection.patterns.get(id) ?? projection.membership.get(id);
  const ownerFor = id => groups.get(id) ?? owners.get(id) ?? groups.get(-patternFor(id)?.pattern.feature);
  const frame = () => ({focused, selected, pinned, open:new Set(open), instances:new Set(instances),
    expanded:new Set(expanded), x,y,scale,auto,w:canvas.clientWidth,h:canvas.clientHeight});
  function replace(set, entries) {
    set.clear();
    for (const id of entries) set.add(id);
  }
  function focusFeature(id, operation) {
    if (canvas.parentElement.inert || !groups.has(id)) return;
    if (focused !== id) history.push(frame());
    focused = id;
    selected = operation ?? (ownerFor(selected)?.id === id ? selected : null);
    rebuild();
    render(true);
    if (pinned == null) preview();
    canvas.focus({preventScroll:true});
  }
  function back(full = false) {
    if (!history.length || canvas.parentElement.inert) return false;
    const state = full ? history[0] : history.at(-1);
    history.length = full ? 0 : history.length-1;
    ({focused,selected,pinned,x,y,scale,auto} = state);
    replace(open,state.open);
    replace(instances,state.instances);
    replace(expanded,state.expanded);
    rebuild();
    render(auto);
    preview();
    editor.setPinned?.(pinned != null);
    const w=canvas.clientWidth, h=canvas.clientHeight;
    if (!auto && (state.w !== w || state.h !== h)) {
      x += (w-state.w)/2;
      y += (h-state.h)/2;
      const box = layoutGraph.node(String(selected));
      if (box) {
        const keep = (pos,c,size,room) => {
          const half = Math.min(room,size*scale)/2;
          return Math.max(half-c*scale, Math.min(room-half-c*scale,pos));
        };
        x = keep(x,box.x,box.width,w);
        y = keep(y,box.y,box.height,h);
      }
      transform();
    }
    canvas.focus({preventScroll:true});
    return true;
  }
  function togglePattern(id) {
    const card = patternFor(id);
    if (!card || canvas.parentElement.inert) return;
    if (card.open) instances.delete(card.id);
    else instances.add(card.id);
    selected = card.id;
    rebuild();
    render(true);
    if (pinned == null) preview();
    canvas.focus({preventScroll:true});
  }
  function breadcrumbs() {
    crumbs.replaceChildren();
    crumbs.hidden = !focused;
    if (!focused) return;
    const add = (name,action,label=name) => {
      const button = document.createElement("button");
      button.type = "button";
      button.title = label;
      button.setAttribute("aria-label",label);
      button.textContent = name;
      button.onclick = action;
      if (crumbs.children.length > 1) crumbs.append("/");
      crumbs.append(button);
    };
    add("←",() => back(),"Back");
    add(editor.design ?? editor.part,() => back(true));
    add(groups.get(focused).label,() => {
      selected = null;
      if (pinned == null) preview();
      render(true);
      canvas.focus();
    });
    const pattern = patternFor(selected);
    if (pattern) add(pattern.label,() => pattern.open ? togglePattern(pattern.id) : zoomSelection());
    const node = byId.get(selected);
    if (node && selected !== focused && pattern?.id !== selected) {
      add(node.copy ? "Copy "+node.copy : nodeTitle(node),zoomSelection);
    }
  }
  function zoomSelection() {
    const id = visibleId(selected);
    const box = layoutGraph?.node(String(id));
    if (!box || !canvas.clientWidth || !canvas.clientHeight) return;
    const boxes = [box];
    const pattern = projection.patterns.get(id);
    if (pattern && !pattern.open) {
      const seed = layoutGraph.node(String(visibleId(pattern.inputs[0].id)));
      if (seed) boxes.push(seed);
    }
    const min = (c,s) => Math.min(...boxes.map(b=>b[c]-b[s]/2));
    const max = (c,s) => Math.max(...boxes.map(b=>b[c]+b[s]/2));
    const left=min("x","width"), right=max("x","width"), top=min("y","height"), bottom=max("y","height");
    const w=canvas.clientWidth, h=canvas.clientHeight;
    const room = v => v - Math.min(96,v*.23);
    const end = Math.min(1.5,room(w)/(right-left),room(h)/(bottom-top));
    const dx=(w-(left+right)*end)/2-x, dy=(h-(top+bottom)*end)/2-y;
    const from = {x,y,scale};
    cancelAnimationFrame(animation);
    auto = false;
    const start = performance.now();
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    function tick(time) {
      const t = reduce ? 1 : 1 - (1-Math.max(0,Math.min(1,(time-start)/200)))**3;
      x=from.x+dx*t;
      y=from.y+dy*t;
      scale=from.scale+(end-from.scale)*t;
      transform();
      if (t<1) animation=requestAnimationFrame(tick);
    }
    tick(start);
  }
  function shortcut(e) {
    const key=e.key.toLowerCase();
    if (e.altKey) return key==="arrowleft" && back();
    if (key==="f" && !e.shiftKey && ownerFor(selected)) focusFeature(ownerFor(selected).id);
    else if (key==="z" && e.shiftKey) fit();
    else if (key==="z" && selected != null) zoomSelection();
    else return false;
    return true;
  }

  function followSelection() {
    // When hiding a selected child, inspect the group. A pin keeps the
    // original child as the preview target until explicitly released.
    if (visibleId(selected) === selected) return;
    selected = visibleId(selected);
    if (pinned == null) preview();
  }
  function toggleFeature(group) {
    if (group.pattern) return togglePattern(group.id);
    if (group.focused || group.note || canvas.parentElement.inert) return;
    const before = cards.get(group.id)?.getBoundingClientRect();
    const focus = document.activeElement?.classList.contains("feature-toggle");
    if (group.open) open.delete(group.id); else open.add(group.id);
    rebuild();
    followSelection();
    render(auto);
    const card = cards.get(group.id);
    if (!auto && before && card) {
      const after = card.getBoundingClientRect();
      x += before.left - after.left;
      y += before.top - after.top;
      transform();
    }
    (focus ? card?.querySelector(".feature-toggle") : card)?.focus({preventScroll:true});
  }
  function featureCard(group, x, y, width) {
    const text = group.members.length + (group.members.length === 1 ? " operation" : " operations");
    const full = [group.label,text,group.description,group.note].filter(Boolean).join(" · ");
    const g = svg(root,"g",{class:group.pattern?"node feature pattern":"node feature",transform:"translate("+x+" "+y+")",tabindex:0,role:"button","aria-label":full});
    cards.set(group.id,g);
    svg(g,"rect",{width,height:group.open?32:58,rx:9});
    svg(g,"title",{},full);
    svg(g,"path",{d:"M32 13h7l3 3h7v11H32Z",fill:"none",stroke:"var(--pf-accent)","stroke-width":1.6});
    const label = svg(g,"text",{x:56,y:23,class:"name"});
    fitText(label,group.label,width-(group.pattern || group.focused ? 71 : 99));
    if (!group.open) svg(g,"text",{x:34,y:44,class:"args"},text);
    svg(g,"text",{x:width-18,y:19,class:"feature-pin"},"◆");
    g.onclick = () => choose(group.id);
    g.ondblclick = () => toggleFeature(group);
    g.onkeydown = e => {
      if (e.key==="Enter" || e.key===" ") { e.preventDefault(); choose(group.id,true); }
      if (e.key==="ArrowRight" || e.key==="ArrowLeft") {
        const ids = [...cards.keys()];
        cards.get(ids[ids.indexOf(group.id)+(e.key==="ArrowRight"?1:-1)])?.focus();
      }
    };
    if (group.focused) return;
    if (!group.pattern) {
      const button = svg(g,"g",{class:"feature-focus",tabindex:0,role:"button",transform:"translate("+(width-39)+" 17)",
        "aria-label":"Focus "+group.label});
      svg(button,"title",{},"Focus feature (F)");
      svg(button,"circle",{r:14,fill:"transparent"});
      svg(button,"path",{d:"M-7 -2v-5h5M2 -7h5v5M7 2v5H2M-2 7h-5V2",stroke:"currentColor","stroke-width":1.8,fill:"none"});
      button.onclick = e => { e.stopPropagation(); focusFeature(group.id); };
      button.onkeydown = e => {
        if (e.key==="Enter" || e.key===" ") { e.preventDefault(); button.onclick(e); }
      };
    }
    if (group.note) return;
    const button = svg(g,"g",{class:"feature-toggle",tabindex:0,role:"button",
      "aria-expanded":group.open,"aria-label":(group.open?"Collapse ":"Expand ")+group.label});
    svg(button,"rect",{width:30,height:group.open?32:58,fill:"transparent",stroke:"none"});
    svg(button,"path",{d:group.open?"M10 15l5 5 5-5":"M12 14l5 5-5 5",stroke:"var(--pf-text)","stroke-width":2,fill:"none"});
    button.onclick = e => { e.stopPropagation(); toggleFeature(group); };
    button.onkeydown = e => {
      if (e.key==="Enter" || e.key===" ") { e.preventDefault(); button.onclick(e); }
    };
  }
  function highlight() {
    breadcrumbs();
    zoomButton.disabled = selected == null;
    const active = visibleId(selected);
    const pin = visibleId(pinned);
    const up = related(active, parents), down = related(active, children);
    for (const member of byId.get(active)?.members ?? []) up.add(member.id);
    if (ownerFor(active)) up.add(ownerFor(active).id);
    if (patternFor(active)) up.add(patternFor(active).id);
    for (const [key, el] of cards) {
      el.classList.toggle("pinned", key === pin);
      if (key === pin) el.setAttribute("aria-description", "Pinned preview");
      else el.removeAttribute("aria-description");
      el.classList.toggle("dim", key !== pin && selected != null && !up.has(key) && !down.has(key));
      el.setAttribute("aria-pressed", String(key === active));
    }
    for (const [from,to,path] of edges) {
      path.classList.toggle("lit", selected != null && (up.has(to) || down.has(from)));
    }
    inspector.show(byId.get(visibleId(selected)), byId, nodeTitle);
  }
  // The inspector follows selection. Only a change of preview target or a
  // new graph delivery should touch the scene, even for a cached mesh.
  function preview() {
    const id = pinned ?? selected;
    const target = groups.get(id) ?? projection.patterns.get(id) ?? byId.get(id) ?? labels.cards.get(id);
    onSelect(target?.op === "feature" && !target.previewId ? null : target, signature);
  }
  function togglePin() {
    const previous = pinned;
    pinned = pinned == null ? selected : null;
    highlight();
    if (previous != null && previous !== selected) preview();
    return pinned != null;
  }
  function choose(id, focus = false) {
    if (id != null && canvas.parentElement.inert) return;
    const boundary = byId.get(id);
    if (boundary?.op === "reference" && boundary.origin) return focusFeature(boundary.origin);
    if (focused && id === 0) id = focused;
    const owner = owners.get(id);
    if (owner && !owner.open && boundary?.op !== "reference") {
      open.add(owner.id);
      rebuild();
      selected = id;
      render(true);
    }
    selected = id;
    if (!id) pinned = null; // Output and explicit exits restore the assembly
    if (pinned == null) preview();
    if (id != null && !cards.has(id)) {
      for (const to of children.get(id) ?? []) if (byId.get(to).sectionCount > 6) expanded.add(to);
    }
    if (id != null && (large() || !cards.has(id))) render(true);
    else highlight();
    if (focus || !panel.contains(document.activeElement)) (cards.get(id) ?? canvas).focus({preventScroll:true});
  }
  const expanded = new Set();
  const collapsible = new Map();
  const height = n => n.op === "feature" ? 58 : n.pattern || n.profile ? 112 : collapsible.has(n.id) ? 80 : 54;
  function render(reset) {
    const active = visibleId(selected);
    cancelAnimationFrame(animation);
    const group = byId.get(active);
    const center = group?.open ? group.members.at(-1).id : active ?? (byId.has(0) ? 0 : nodes.at(-1)?.id);
    const subset = large() ? new Set([...related(center, parents, 14), ...related(center, children, 14)]) : null;
    if (pinned != null) {
      const pin = visibleId(pinned);
      subset?.add(groups.get(pin)?.open ? groups.get(pin).members.at(-1).id : pin);
    }
    const hidden = new Set();
    for (const [loft, ids] of collapsible) {
      if (!expanded.has(loft)) {
        for (const id of ids) if (id !== selected && id !== pinned) hidden.add(id);
      } else if (subset?.has(loft)) {
        for (const id of ids) subset.add(id);
      }
    }
    const visible = nodes.filter(n => !hidden.has(n.id) && (!subset || subset.has(n.id)));
    count.title = recorded.length + " recorded operations";
    count.textContent = focused ? groups.get(focused).members.length + " operations" + (subset ? " · neighborhood" : "") : (groups.size ? groups.size + (groups.size===1?" feature · ":" features · ") : "") +
      projection.nodes.length + (subset ? " operations · neighborhood" : " operations");
    const clustered = visible.some(n => owners.get(n.id)?.open || projection.membership.has(n.id));
    const graph = new Graph({ multigraph: true, compound:clustered }).setGraph({ rankdir:vertical ? "TB" : "LR", nodesep:clustered?40:16, edgesep:clustered?44:20, ranksep:clustered?80:42 });
    for (const n of visible) graph.setNode(String(n.id), {width:cardWidth(n), height:height(n)});
    const containers = new Set();
    for (const n of visible) {
      if (n.op === "reference") continue;
      let child = n.id;
      for (const group of [projection.membership.get(n.id),owners.get(n.id)]) {
        if (!group?.open) continue;
        graph.setNode(String(group.id), {});
        graph.setParent(String(child),String(group.id));
        containers.add(group);
        child = group.id;
      }
    }
    for (const n of visible) n.inputs.forEach(({id,role},i) => {
      if (graph.hasNode(String(id))) graph.setEdge(String(id), String(n.id), {role}, String(i));
    });
    layout(graph);
    layoutGraph = graph;
    bounds = graph.graph();
    cards.clear(); edges.length = 0;
    canvas.replaceChildren();
    root = svg(canvas,"g",{});
    for (const group of [...containers].sort((a,b)=>Number(!!a.pattern)-Number(!!b.pattern))) {
      const {x,y,width,height} = graph.node(String(group.id));
      svg(root,"rect",{class:group.pattern?"pattern-frame":"feature-frame",x:x-width/2,y:y-height/2,width,height,rx:12});
      featureCard(group,x-width/2+6,y-height/2+2,Math.min(width-12,280));
    }
    for (const e of graph.edges()) {
      const {points, role} = graph.edge(e);
      const {x,y} = points.at(-1);
      const tip = vertical ? ` M${x-4},${y-6}l4,5 4,-5` : ` M${x-6},${y-4}l5,4 -5,4`;
      const path = svg(root,"path",{class:"wire",d:"M"+points.map(p => p.x+","+p.y).join(" L")+tip});
      if (role === "tool") path.classList.add("tool");
      edges.push([+e.v,+e.w,path]);
    }
    for (const [i,n] of visible.entries()) {
      const {x,y,width} = graph.node(String(n.id));
      if (n.op === "feature") {
        featureCard(n,x-width/2,y-height(n)/2,width);
        continue;
      }
      const [,icon,color] = families.find(([re]) => re.test(n.op));
      const g = svg(root,"g",{class:n.pattern?"node pattern":n.op==="reference"?"node reference":"node",transform:`translate(${x-width/2} ${y-height(n)/2})`,tabindex:0,role:"button","aria-label":nodeTitle(n)+" "+caption(n)});
      cards.set(n.id,g);
      svg(g,"rect",{width,height:height(n),rx:9});
      svg(g,"text",{x:12,y:23,fill:color,"font-size":17},icon);
      svg(g,"text",{x:35,y:22,class:"name"},nodeTitle(n).slice(0,15));
      svg(g,"text",{x:13,y:n.profile||n.pattern?100:41,class:"args"},caption(n));
      if (n.pattern) patternDrawing(g,n.pattern,width);
      if (n.profile) miniature(g,n.profile,width);
      if (collapsible.has(n.id)) {
        const open = expanded.has(n.id);
        const toggle = svg(g,"text",{x:13,y:66,fill:"var(--pf-accent)",role:"button",tabindex:0,"aria-expanded":open},
          open ? "− Collapse sections" : "+ Expand sections");
        toggle.onclick = e => {
          e.stopPropagation();
          if (open) expanded.delete(n.id); else expanded.add(n.id);
          render(true);
        };
        toggle.onkeydown = e => {
          if (e.key==="Enter" || e.key===" ") { e.preventDefault(); toggle.onclick(e); }
        };
      }
      svg(g,"title",{});
      relabel(g,n);
      const badge = svg(g,"g",{class:"pin-badge",transform:"translate("+(width-6)+" 5)","aria-hidden":true});
      svg(badge,"circle",{r:12});
      svg(badge,"path",{d:"M-4 -6H4L3 0L6 3H-6L-3 0ZM0 3V8",transform:"rotate(35)"});
      g.onclick = () => choose(n.id);
      g.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(n.id,true); }
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") cards.get(visible[i+(e.key==="ArrowRight"?1:-1)]?.id)?.focus();
      };
    }
    highlight();
    if (reset || auto) fit(); else transform();
  }
  function rebuild() {
    projection = foldPatterns(graphData,labels,instances);
    ({groups,owners} = featureGroups(graphData,projection));
    if (assistant) for (const n of projection.nodes) n.displayName = assistant.label(n);
    if (focused) groups.get(focused).focused = true;
    toolbar.hidden = !groups.size || !!focused;
    ({nodes, byId, children, parents, visible:visibleId} =
      visibleGraph(projection,groups,owners,focused ? new Set([focused]) : open,focused));
    collapsible.clear();
    for (const n of nodes) {
      if (!(n.sectionCount > 6)) continue;
      const ids = new Set(n.inputs.map(i=>i.id).filter(id =>
        byId.get(id)?.op === "profile" && children.get(id).every(to=>to===n.id)));
      if (ids.size > 6) collapsible.set(n.id,ids);
    }
  }
  function draw(graph) {
    const next = graphSignature(graph);
    const changed = signature !== next;
    const hadFocus = canvas.contains(document.activeElement);
    const previous = graphData;
    references = null;
    graphData = graph;
    recorded = graph.nodes;
    labels = foldLabels(graph);
    if (changed && previous) {
      const remap = navigationMap(previous,graph);
      const state = frame();
      remap(state);
      for (const entry of history) remap(entry);
      if (focused && !state.focused) history.length = 0;
      ({focused,selected,pinned} = state);
      replace(open,state.open);
      replace(instances,state.instances);
      expanded.clear();
    }
    const output = {id:0, op:"output", inputs:[{id:graph.output,role:"solid"}], args:[]};
    assistant?.draw([...recorded,output], labels.cards);
    rebuild();
    vertical = isVertical();
    signature = next;
    if (changed) {
      // A selectively consumed pattern may no longer be foldable.
      if (selected != null && !byId.has(visibleId(selected))) selected = focused;
      if (pinned != null && !groups.has(pinned) && !projection.cards.has(pinned)) pinned = null;
    }
    render(changed && !focused);
    preview();
    editor.setPinned?.(pinned != null);
    if (hadFocus) (cards.get(selected) ?? canvas).focus({preventScroll:true});
  }
  return { draw, fit, togglePin, shortcut, back, invalidate: () => assistant?.invalidate(),
    selection: () => {
      const helper = patternFor(selected);
      const authored = recorded.filter(n => !projection.membership.has(n.id));
      return { nodes:[...authored,...projection.patterns.values()], cards:projection.cards, groups,
        patterns: graphData.patterns, selected: selected === 0 ? byId.get(0)?.inputs[0]?.id : helper?.id ?? selected };
    },
    revealReference(ref) {
      const id = index().resolve(ref);
      if (id == null) return false;
      pinned = null;
      if (focused) {
        history.push(frame());
        focused = null;
        rebuild();
        render(true);
      }
      this.reveal(id);
      zoomSelection();
      return selected === id;
    },
    reveal(id) {
      id = projection.cards.get(id)?.id ?? id;
      const owner = ownerFor(id);
      if (focused && owner?.id !== focused) {
        if (owner) focusFeature(owner.id,id);
        else {
          history.push(frame());
          focused = null;
          rebuild();
          render(true);
        }
      }
      if (instances.delete(id)) {
        rebuild();
        render(true);
      }
      if (!byId.has(id) && !owners.has(id)) return;
      choose(id, true);
      const card = cards.get(id)?.getBoundingClientRect();
      const box = canvas.getBoundingClientRect();
      if (card && (card.left < box.left || card.right > box.right || card.top < box.top || card.bottom > box.bottom)) zoomSelection();
    },
    releasePin() {
      pinned = null;
      highlight();
    },
    refresh: () => inspector.show(byId.get(visibleId(selected)), byId, nodeTitle),
    clear: () => choose(null),
    dispose() {
      cancelAnimationFrame(animation);
      crumbs.hidden = true;
      zoomButton.disabled = true;
      zoomButton.onclick = null;
      toolbar.remove();
      assistant?.dispose();
      observer.disconnect();
      canvas.onwheel = canvas.onpointerdown = canvas.onpointermove = canvas.onpointerup =
        canvas.onpointercancel = canvas.onpointerleave = canvas.onclick = null;
      canvas.replaceChildren(); inspector.dispose(); count.textContent = count.title = "";
    }
  };
}
