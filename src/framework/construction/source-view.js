import { highlightSource } from "./highlight.js";
import { sourceDocument, displayLinks, profileSources } from "./source-map.js";

export function sourceView(pre, entry, navigate, sourceFiles) {
  const { source, index } = sourceDocument(entry, sourceFiles);
  const tokens = highlightSource(pre, source);
  const choices = document.createElement("div");
  choices.className = "source-choices";
  pre.after(choices);
  const links = new Map();
  const lines = [...pre.querySelectorAll(".source-line")];
  const lineOf = pos => source.slice(0,pos).split(/\r\n|[\r\n]/).length-1;
  const title = n => (n.pattern || n.id < 0 ? "" : "#" + n.id + " ") + (n.displayName ?? n.label ?? n.hole?.title ?? n.op);

  function activate(event) {
    if (event.type === "keydown") {
      if (!["Enter", " "].includes(event.key)) return;
      if (event.target === pre) return;
      event.preventDefault();
    } else if (!window.getSelection().isCollapsed) return;
    const target = event.target.closest(".source-link, .source-line");
    const nodes = links.get(target);
    choices.replaceChildren();
    if (!nodes) return;
    if (nodes.length === 1) return navigate(nodes[0].id);
    for (const node of nodes) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = title(node);
      button.onclick = () => navigate(node.id);
      choices.append(button);
    }
    choices.firstChild.focus();
  }
  pre.onclick = pre.onkeydown = activate;

  function link(el, node) {
    if (!links.has(el)) links.set(el, []);
    const group = links.get(el);
    if (!group.includes(node)) group.push(node);
  }
  return function update(name, nodes, selected, cards, groups, patterns) {
    for (const line of pre.querySelectorAll(".feature-current")) line.classList.remove("feature-current");
    choices.replaceChildren();
    for (const el of links.keys()) {
      el.classList.remove("source-link", "linked-line", "source-current");
      for (const attr of ["role", "tabindex", "title"]) el.removeAttribute(attr);
    }
    links.clear();
    if (!nodes) return;
    // A nonstandard or deeply nested module should never prevent preview
    // updates or invalidate a graph delivery.
    let offsets, profiles;
    const declarations = [];
    try {
      const calls = index(name);
      offsets = displayLinks(calls, nodes, cards, groups, patterns);
      profiles = profileSources(calls, nodes, offsets);
      for (const group of groups?.values() ?? []) {
        const matches = calls.get("feature")?.filter(s => s.name === group.label);
        if (matches?.length !== 1) continue;
        const site = matches[0];
        offsets.set(group.id,site.start);
        declarations.push(group);
        // Some operations are generated inside helpers without an individual
        // call site. Show their enclosing feature instead of the previous jump.
        if (!offsets.has(selected) && !profiles.has(selected) &&
            group.members.some(n => n.id === selected)) selected = group.id;
        if (group.id === selected) {
          let first = lineOf(site.start);
          const prev = lines[first-1]?.textContent.trim();
          if (prev?.startsWith("//") && prev.includes(group.label)) first--;
          const last = lineOf(site.end);
          for (let i=first;i<=last;i++) lines[i]?.classList.add("feature-current");
        }
      }
    }
    catch { return; }
    const destinations = [];
    for (const raw of [...declarations,...nodes]) {
      const node = cards?.get(raw.id) ?? raw;
      const profile = profiles.get(raw.id);
      const targets = (profile?.tokens ?? [offsets.get(raw.id)]).map(pos => tokens.get(pos)).filter(Boolean);
      if (!profile && !targets.length) continue;
      const first = profile ? lineOf(profile.start) : targets[0].parentElement.dataset.line - 1;
      const last = profile ? lineOf(profile.end - 1) : first;
      for (let i = first; i <= last; i++) {
        link(lines[i], node);
        lines[i].classList.add("linked-line");
        if (node.id === selected) lines[i].classList.add("source-current");
      }
      // Point lists have no call token. Give their first line a keyboard target.
      if (!targets.length) targets.push(lines[first]);
      for (const token of targets) {
        link(token, node);
        if (token !== lines[first]) token.classList.add("source-link");
        token.tabIndex = 0;
        token.setAttribute("role", "button");
        if (node.id === selected) token.classList.add("source-current");
      }
      if (node.id === selected) destinations.push(targets[0]);
    }
    // A folded label may identify one use of a shared helper precisely.
    const target = destinations.find(el => links.get(el).length === 1) ?? destinations[0];
    target?.scrollIntoView({ block: "center", inline: "nearest" });
    for (const [el, group] of links) {
      el.title = "Show in graph · " + (group.length > 6 ? group.length + " operations"
        : group.map(title).join(", "));
    }
  };
}
