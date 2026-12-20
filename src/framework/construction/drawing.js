export function svg(parent, tag, attrs, text) {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  if (text != null) el.textContent = text;
  parent.append(el);
  return el;
}

const mm = (n) => +n.toFixed(3);
export function dimensions({ min, max, radial }) {
  return (radial ? "R" + mm(max[0]) : mm(max[0] - min[0])) + " × " + mm(max[1] - min[1]) + " mm";
}

function frame({ min, max, radial }, w, h) {
  const left = radial ? Math.min(0, min[0]) : min[0];
  const scale = Math.min(w / Math.max(0.0001, max[0] - left), h / Math.max(0.0001, max[1] - min[1]));
  return { scale, cx: (left + max[0]) / 2, cy: (min[1] + max[1]) / 2 };
}

export function miniature(parent, profile, width) {
  const { scale, cx, cy } = frame(profile, width - 28, 54);
  const x = (v) => width / 2 + (v - cx) * scale;
  const y = (v) => 58 - (v - cy) * scale;
  if (profile.rings.length)
    svg(parent, "path", {
      class: "profile-fill",
      d: profile.rings.map((r) => "M" + r.map(([a, b]) => [mm(x(a)), mm(y(b))]).join("L") + "Z").join(""),
    });
  if (profile.radial) svg(parent, "path", { class: "profile-axis", d: "M" + x(0) + " 28v60" });
}

// A face-on drawing has its own pan/zoom, independent of the inspection
// camera. Keep labels in CSS pixels and the path in millimetres.
function regionBounds(regions) {
  const min = [Infinity, Infinity],
    max = [-Infinity, -Infinity];
  for (const [outer] of regions) {
    for (let i = 0; i < outer.length; i++) {
      const axis = i % 2;
      min[axis] = Math.min(min[axis], outer[i]);
      max[axis] = Math.max(max[axis], outer[i]);
    }
  }
  return { min, max };
}

export function sectionDrawing(host, data, profile = regionBounds(data.regions), view) {
  const sheet = svg(host, "svg", { class: "section-sheet", role: "img", "aria-label": dimensions(profile) });
  host.querySelector(".node-orbit").after(sheet);
  const grid = svg(sheet, "path", { class: "section-grid" });
  const shape = svg(sheet, "g", {});
  const path = (regions) =>
    regions
      .flat()
      .map((r) => {
        let d = "";
        for (let i = 0; i < r.length; i += 2) d += (i ? "L" : "M") + r[i] + "," + r[i + 1];
        return d + "Z";
      })
      .join("");
  svg(shape, "path", { class: "profile-fill", d: path(data.regions) });
  const tools = svg(shape, "g", { class: "section-tools" });
  for (const ghost of data.ghosts ?? []) svg(tools, "path", { d: path(ghost.regions) });
  const marks = svg(sheet, "g", { class: "section-marks" });
  const { min, max, radial } = profile;
  let { zoom = 1, dx = 0, dy = 0 } = view ?? {};
  function paint() {
    const w = sheet.clientWidth,
      h = sheet.clientHeight;
    if (!w || !h) return;
    const compact = h < 300;
    const { scale, cx, cy } = frame(profile, Math.max(32, w - 142), Math.max(16, h - (compact ? 145 : 220)));
    const s = scale * zoom;
    const ox = w / 2 + dx - cx * s,
      oy = h / 2 - 9 + dy + cy * s;
    shape.setAttribute("transform", `translate(${ox} ${oy}) scale(${s} ${-s})`);
    if (!Number.isFinite(s) || s <= 0) return;
    const unit = 10 ** Math.floor(Math.log10(42 / s));
    const step = [1, 2, 5, 10].find((v) => v * unit * s >= 30) * unit;
    let d = "";
    for (let x = ox % (step * s); x < w; x += step * s) d += "M" + x + " 0v" + h;
    for (let y = oy % (step * s); y < h; y += step * s) d += "M0 " + y + "h" + w;
    grid.setAttribute("d", d);
    marks.replaceChildren();
    const text = (x, y, label, extra = {}) => svg(marks, "text", { x, y, ...extra }, label);
    const left = ox + (radial ? 0 : min[0]) * s,
      right = ox + max[0] * s;
    const bottom = oy - min[1] * s,
      top = oy - max[1] * s;
    if (radial) {
      svg(marks, "path", { class: "profile-axis", d: `M${ox} ${top - 20}V${bottom + 10}` });
      if (!compact) text(ox, top - 26, "Z");
    }
    if (compact) {
      text(12, h - 10, dimensions(profile), { "text-anchor": "start" });
      return;
    }
    const a = bottom + 16,
      b = right + 16;
    svg(marks, "path", {
      class: "section-dims",
      d: `M${left} ${a}H${right}m0 -4v8M${left} ${a - 4}v8M${b} ${top}V${bottom}m-4 0h8M${b - 4} ${top}h8`,
    });
    text(
      (left + right) / 2,
      a + 16,
      (radial ? "Radius " : "X ") + mm(max[0] - (radial ? 0 : min[0])) + " mm",
    );
    text(0, 0, (radial ? "Height " : "Y ") + mm(max[1] - min[1]) + " mm", {
      transform: `translate(${b + 15} ${(top + bottom) / 2}) rotate(-90)`,
    });
    text(12, h - 10, Number(step.toPrecision(3)) + " mm grid", { "text-anchor": "start" });
  }
  function fit() {
    dx = dy = 0;
    zoom = 1;
    paint();
  }
  function magnify(x, y, k) {
    const next = Math.max(0.15, Math.min(80, zoom * k));
    dx = x + ((dx - x) * next) / zoom;
    dy = y + ((dy - y) * next) / zoom;
    zoom = next;
  }
  const pointers = new Map();
  function gesture() {
    const [a, b = a] = pointers.values();
    return [
      (a.clientX + b.clientX) / 2,
      (a.clientY + b.clientY) / 2,
      Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY),
    ];
  }
  function move(x, y, k) {
    const r = sheet.getBoundingClientRect();
    magnify(x - r.left - r.width / 2, y - r.top - r.height / 2 + 9, k);
    paint();
  }
  sheet.onwheel = (e) => {
    e.preventDefault();
    move(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.002));
  };
  sheet.onpointerdown = (e) => {
    sheet.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, e);
  };
  sheet.onpointermove = (e) => {
    if (!pointers.has(e.pointerId)) return;
    const [u, v, d] = gesture();
    pointers.set(e.pointerId, e);
    const [x, y, r] = gesture();
    dx += x - u;
    dy += y - v;
    move(x, y, d ? r / d : 1);
  };
  sheet.onlostpointercapture = (e) => pointers.delete(e.pointerId);
  const observer = new ResizeObserver(paint);
  observer.observe(sheet);
  paint();
  return {
    fit,
    view: () => ({ zoom, dx, dy }),
    setGhosts(visible) {
      tools.style.display = visible ? "" : "none";
    },
    dispose() {
      observer.disconnect();
      sheet.remove();
    },
  };
}
