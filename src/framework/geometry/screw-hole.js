// Nominal shank, ISO 273 fine/medium/coarse clearance, socket cap diameter
// (ISO 4762). Flat heads use the common 90° 2d envelope, not a tolerance
// guarantee. See the fastener references in AUTHORING-PARTS.
const metric = {
  M2:   [2,   2.2, 2.4, 2.6, 3.8],
  "M2.5":[2.5, 2.7, 2.9, 3.1, 4.5],
  M3:   [3,   3.2, 3.4, 3.6, 5.5],
  M4:   [4,   4.3, 4.5, 4.8, 7],
  M5:   [5,   5.3, 5.5, 5.8, 8.5],
  M6:   [6,   6.4, 6.6, 7, 10],
};
const fits = ["close", "normal", "loose"];
const seats = ["none", "countersink", "counterbore"];
const types = ["clearance", "pilot"];
const fail = message => { throw new Error("screwHole: " + message); };
function positive(value, name) {
  if (!Number.isFinite(value) || value <= 0) fail(name + " must be a positive number");
  return value;
}

export function screwHoleDimensions(options) {
  const { size = "M3", type = "clearance", fit = "normal", through = true,
    seat = type === "pilot" ? "none" : "countersink", depth, angle = 90, clearance = 0,
    offset = 0, length = 12 } = options ?? {};
  const custom = size === "custom";
  if (!custom && !Object.hasOwn(metric, size)) fail("unknown screw size");
  if (!types.includes(type) || !seats.includes(seat) || !fits.includes(fit)) fail("unknown type, seat or fit");
  if (typeof through !== "boolean") fail("through must be true or false");
  positive(depth, "depth");
  positive(length, "length");
  if (!Number.isFinite(clearance) || clearance < 0) fail("clearance must be nonnegative");
  if (!Number.isFinite(offset)) fail("offset must be finite");
  if (!Number.isFinite(angle) || angle <= 0 || angle >= 180) fail("angle must be between 0 and 180 degrees");
  const row = metric[size];
  const diameter = custom ? positive(options.diameter, "custom diameter") : row[0];
  const pilot = type === "pilot";
  const bore = positive(options.boreDiameter ?? (custom || pilot ? undefined : row[1 + fits.indexOf(fit)]),
    pilot ? "pilot boreDiameter" : "boreDiameter") + clearance;
  if (pilot ? bore >= diameter : bore < diameter)
    fail(pilot ? "pilot bore must be smaller than the screw" : "clearance bore must fit the screw");
  const sink = seat === "countersink";
  const seated = seat !== "none";
  const headDiameter = positive(options.headDiameter ?? (sink ? 2 * diameter : row?.[4] ?? 1.8 * diameter), "headDiameter");
  if (headDiameter <= Math.max(diameter,bore)) fail("headDiameter must exceed the bore and shank");
  const slope = Math.tan(angle * Math.PI / 360);
  const headHeight = sink ? (headDiameter - diameter) / (2 * slope)
    : positive(options.headHeight ?? diameter, "headHeight");
  const flush = sink ? (headDiameter - bore) / (2 * slope) : headHeight;
  if (options.recessDepth !== undefined && offset !== 0) fail("use either recessDepth or offset");
  if (!seated && (offset || options.recessDepth !== undefined)) fail("a recess requires a head seat");
  const recessDepth = seated ? positive(options.recessDepth ?? flush + offset, "recessDepth") : 0;
  if (recessDepth >= depth) fail("recess must leave material below the seat; increase depth or reduce recessDepth");
  // Extend the cone beyond the face along the same slope. Adding a fixed
  // radius here would change the angle, moving the flush seating plane.
  const mouth = sink ? bore + 2 * recessDepth * slope : headDiameter + (pilot ? clearance : bore - diameter);
  const seatDiameter = seated ? mouth : bore;
  const headTop = seated ? flush - recessDepth : headHeight;
  const title = (custom ? diameter + " mm" : size) + " " +
    (sink ? "Countersunk" : seated ? "Counterbored" : pilot ? "Pilot" : "Clearance") + " Hole";
  return { title, type, seat, through, depth, diameter, bore, seatDiameter, recessDepth,
    headDiameter, headHeight, headTop, angle, length };
}

export function holeProfile(d) {
  const extra = 0.2;
  const bottom = -d.depth - (d.through ? extra : 0);
  const profile = [[0,bottom],[d.bore/2,bottom]];
  if (d.recessDepth) {
    profile.push([d.bore/2,-d.recessDepth]);
    if (d.seat === "counterbore") profile.push([d.seatDiameter/2,-d.recessDepth]);
  }
  const rise = d.seat === "countersink" ? extra * Math.tan(d.angle * Math.PI/360) : 0;
  return [...profile,[d.seatDiameter/2 + rise,extra],[0,extra]];
}

// Only requested by construction inspection. Length is the straight shank.
export function screwProfile(d) {
  const shoulder = d.headTop - d.headHeight;
  const bottom = shoulder - d.length;
  const profile = [[0,bottom],[d.diameter/2,bottom],[d.diameter/2,shoulder]];
  if (d.seat !== "countersink") profile.push([d.headDiameter/2,shoulder]);
  return [...profile,[d.headDiameter/2,d.headTop],[0,d.headTop]];
}

// Author-time helper. The returned section contains only plain schema data.
// Read the active keys inside build so the inspector can trace them directly.
export function screwHoleParameters(prefix = "hole") {
  const key = name => prefix + name[0].toUpperCase() + name.slice(1);
  const defaults = {};
  const controls = [];
  function add(name, label, value, spec, when) {
    defaults[key(name)] = value;
    controls.push({key:key(name), label, ...spec, ...(when ? {when} : {})});
  }
  const select = values => ({type:"select", options:values.map(value => ({
    value, label:value[0].toUpperCase()+value.slice(1),
  }))});
  const mm = (min, max, step = .1) => ({type:"number", min, max, step, unit:"mm"});
  const custom = {[key("size")]:"custom"};
  const seated = {[key("seat")]:{ne:"none"}};
  const automatic = { ...mm(0,100,.05), description:"Zero uses the calculated dimension." };
  add("size","Screw size","M3",select([...Object.keys(metric),"custom"]));
  add("diameter","Screw diameter",3,mm(.1,50),custom);
  add("type","Hole type","clearance",select(types));
  add("seat","Head seat","countersink",select(seats));
  add("fit","Fit","normal",select(fits),{
    [key("type")]:"clearance", [key("size")]:{ne:"custom"}, [key("boreDiameter")]:0,
  });
  add("through","Through hole",1,{type:"checkbox"});
  add("depth","Blind depth",5,mm(.1,500),{[key("through")]:0});
  add("position","Head position","flush",select(["flush","recessed","proud"]),
    {...seated,[key("recessDepth")]:0});
  add("amount","Head offset",.2,mm(.01,50,.01),
    {...seated,[key("recessDepth")]:0,[key("position")]:{ne:"flush"}});
  add("pilotDiameter","Pilot diameter",2.5,{...mm(.1,50,.05),
    description:"Set for the actual screw and material. The example value is for M3."},{[key("type")]:"pilot"});
  const advancedStart = controls.length;
  add("boreDiameter","Bore override",0,automatic,{[key("type")]:"clearance"});
  add("headDiameter","Head diameter",0,automatic);
  add("headHeight","Head height",0,automatic,{[key("seat")]:{ne:"countersink"}});
  add("recessDepth","Recess depth",0,automatic,seated);
  add("angle","Included angle",90,{type:"number",min:10,max:170,step:1,unit:"°"},{[key("seat")]:"countersink"});
  add("clearance","Extra diametral clearance",0,mm(0,5,.05));
  add("length","Screw shank length",12,mm(.1,500));

  function options(p, thickness) {
    const get = name => p[key(name)];
    const size = get("size"), seat = get("seat"), type = get("type"), through = !!get("through");
    const o = { size, type, seat, through, depth:through ? thickness : get("depth"),
      clearance:get("clearance"), length:get("length") };
    if (!through && o.depth >= thickness) fail("blind depth must be less than material thickness");
    if (size === "custom") o.diameter = get("diameter");
    if (type === "pilot") o.boreDiameter = get("pilotDiameter");
    else if (get("boreDiameter")) o.boreDiameter = get("boreDiameter");
    else if (size === "custom") o.boreDiameter = o.diameter + .4;
    else o.fit = get("fit");
    if (get("headDiameter")) o.headDiameter = get("headDiameter");
    if (seat === "countersink") o.angle = get("angle");
    else if (get("headHeight")) o.headHeight = get("headHeight");
    if (seat !== "none") {
      if (get("recessDepth")) o.recessDepth = get("recessDepth");
      else if (get("position") !== "flush") o.offset = get("amount") * (get("position") === "proud" ? -1 : 1);
    }
    return o;
  }
  const sections = [
    {id:prefix, title:"Screw hole", controls:controls.slice(0,advancedStart)},
    {id:prefix+"Advanced", title:"Advanced dimensions", controls:controls.slice(advancedStart), collapsed:true},
  ];
  return {sections, defaults, options};
}
