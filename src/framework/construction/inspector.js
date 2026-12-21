import { referenceable } from "./references.js";
import { svg } from "./drawing.js";
import { patternDrawing, patternRows } from "./pattern-drawing.js";
import { describe } from "./describe.js";
import { formatLength } from "../units.js";

function append(parent, tag, text) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}

// Keep the widgets alive across deliveries. Only read-only
// rows belong to the geometry snapshot being replaced.
export function createInspector(aside, choose, editor, assistant, {toggleFeature, focusFeature, togglePattern, addToChat}) {
  let heading, description, extra, index;
  let identity, controls, values, current;
  function clear() {
    assistant?.show(null);
    identity = current = null;
    controls?.dispose();
    controls = null;
    aside.replaceChildren();
    aside.hidden = true;
  }
  function readouts() {
    if (!current) return;
    values.replaceChildren();
    const units = editor.units.get();
    if (current.op === "feature") {
      description.textContent = current.description;
      return;
    }
    description.textContent = describe(current, index, units);
    if (current.pattern) {
      description.textContent = current.pattern.kind === "circular"
        ? "Arranges copies around the " + current.pattern.axis + " axis."
        : current.pattern.step ? "Spaces copies along a fixed step." : "Places copies at the supplied offsets.";
      extra.replaceChildren();
      const diagram = svg(extra,"svg",{width:"100%", height:72, viewBox:"0 22 230 70"});
      patternDrawing(diagram,current.pattern,230);
    } else if (current.op === "reference") description.textContent = "Input from outside this feature.";
    else if (current.op === "output" && current.label) description.textContent = "Result of the focused feature.";
    else assistant?.show(current, extra);
    const length = v => formatLength(v, units) + " " + units;
    const a = current.args[0];
    const rows = current.pattern ? patternRows(current.pattern,length) : [];
    for (const label of current.foldedLabels ?? []) rows.push(["Label #" + label.id, label.args[0]]);
    if (current.hole) {
      const h = current.hole;
      rows.push(["Bore", length(h.bore)], [h.through ? "Material thickness" : "Blind depth", length(h.depth)]);
      if (h.recessDepth) {
        rows.push(["Seat diameter", length(h.seatDiameter)], ["Recess depth", length(h.recessDepth)]);
        if (h.seat === "countersink") rows.push(["Included angle", h.angle + "°"]);
        rows.push(["Head position", Math.abs(h.headTop) < 1e-8 ? "Flush" :
          length(Math.abs(h.headTop)) + (h.headTop > 0 ? " proud" : " recessed")]);
      }
    } else if (current.op === "profile") {
      const { min, max, radial } = current.profile;
      const span = i => length(min[i]) + " – " + length(max[i]);
      rows.push([radial ? "Radius" : "X",span(0)], [radial ? "Z" : "Y",span(1)]);
    } else if (current.op === "outline") {
      for (const [key, v] of Object.entries(a)) {
        const label = key.replace(/[A-Z]/g, c => " " + c.toLowerCase());
        rows.push([label[0].toUpperCase() + label.slice(1),
          key.endsWith("Radius") && Number.isFinite(v) ? length(v) : String(v)]);
      }
    } else if (current.op === "cylinder" && current.derivedKeys?.length) {
      // Actual operation dimensions, even when the author scaled a derived value.
      if (Number.isFinite(a.r)) rows.push(["Radius", length(a.r)]);
      if (Number.isFinite(a.d)) rows.push(["Diameter", length(a.d)]);
      if (Number.isFinite(a.h)) rows.push(["Height", length(a.h)]);
    } else {
      for (const [key, v] of Object.entries(current.derivedValues ?? {})) rows.push([key, String(v)]);
    }
    if (!rows.length) return;
    append(values, "h4", current.pattern || current.profile || current.foldedLabels ? "Operation values" : "Calculated values");
    for (const [label, value] of rows) {
      const row = append(values, "div");
      append(row, "span", label);
      append(row, "span", value);
    }
  }
  const stop = editor.units.onChange(readouts);
  function show(n, byId, title) {
    if (!n) return clear();
    index = byId;
    const keys = editor.keys(n, byId);
    const feature = n.op === "feature";
    const next = JSON.stringify([n.id, n.op, n.focused, keys, n.open, n.note, n.members?.length]);
    if (next !== identity) {
      clear();
      identity = next;
      aside.hidden = false;
      aside.scrollTop = 0;
      const close = append(aside, "button", "×");
      close.type = "button";
      close.setAttribute("aria-label", "Clear selection");
      close.onclick = () => choose(null);
      heading = append(aside, "strong");
      description = append(aside, "p");
      description.className = "node-description";
      const actions = append(aside,"div");
      actions.className = "feature-summary";
      const action = (label,fn) => {
        const button = append(actions,"button",label);
        button.type = "button";
        button.onclick = fn;
      };
      if (editor.onAddToChat && referenceable(n)) {
        action("Add to chat", e => { if (e.isTrusted) addToChat(current); });
        const icon = svg(actions.lastChild, "svg", {width:15,height:15,viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":2,"aria-hidden":"true"});
        svg(icon, "path", {d:"M21 15a3 3 0 0 1-3 3H9l-6 4V6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3zM8 10.5h8M12 6.5v8"});
        actions.lastChild.prepend(icon);
      }
      if (feature && !n.focused) action("Focus feature",() => focusFeature(n.id));
      if (n.pattern || n.copy) action(n.open || n.copy ? "Hide instances" : "Show instances",() => togglePattern(n.id));
      extra = append(aside, "div");
      extra.className = "node-assist";
      if (feature) {
        append(extra, "p", n.members.length + (n.members.length === 1 ? " operation" : " operations"));
        extra.className = "feature-summary";
        if (!n.note && !n.focused) {
          const toggle = append(extra, "button", n.open ? "Collapse feature" : "Expand feature");
          toggle.type = "button";
          toggle.onclick = () => toggleFeature(index.get(n.id));
        }
      }
      if (n.note) append(aside, "p", n.note);
      if (keys.length) {
        append(aside, "h4", n.sharedShell ? "Shared shell parameters" : /^(cut|cutAll)$/.test(n.op) ? "Cutting tool parameters" : "Related parameters");
        const root = append(aside, "div");
        root.className = "node-controls";
        controls = editor.mount(root, keys);
      }
      values = append(aside, "div");
      values.className = "node-values";
      if (n.pattern) extra.after(values);
      if (!keys.length) append(aside, "p", "No exposed parameters for this operation.");
    }
    heading.textContent = feature || n.pattern ? n.label : "#" + n.id + "  " + title(n) + (n.displayName || n.foldedLabels ? " · " + n.op : "");
    if (current === n) return;
    current = n;
    readouts();
  }
  return { show, clear, dispose() { stop(); clear(); } };
}
