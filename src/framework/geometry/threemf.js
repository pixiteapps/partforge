// Minimal 3MF writer. 3MF is an OPC package (a zip) holding an XML model; it's a
// mesh format like STL but supports units and multiple named objects in one file,
// so a multi-part view exports as a single .3mf. Built from indexed meshes.
// Each object may carry an optional colour (0xRRGGBB); a coloured export is
// written so Bambu Studio, OrcaSlicer and PrusaSlicer each open it with every
// piece already on its own filament slot.
import { Zip, ZipDeflate, strToU8 } from "fflate";

const CONTENT_TYPES =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
  "</Types>";

const RELS =
  '<?xml version="1.0" encoding="UTF-8"?>\n' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
  "</Relationships>";

const xmlEsc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c]));
const r = (x) => +x.toFixed(4); // 0.1 µm precision — finer than any printer, much smaller XML

// Weld coincident vertices and drop triangles that collapse to zero area.
//
// This is what keeps a .3mf manifold, and it has no STL equivalent: STL is vertex
// soup, so a consumer re-stitches triangles by POSITION and never sees how the
// mesh was indexed. 3MF reads topology from the indices instead, so two triangles
// that meet along an edge must literally cite the same two vertex ids — otherwise
// each counts the shared edge as its own boundary and slicers report the solid as
// non-manifold. The OCCT backend triangulates every B-rep face independently and
// concatenates the results, so it hands us one copy of each seam vertex PER
// adjacent face; welding here is what closes that mesh. (Manifold's own output is
// already welded, so for that backend this is a no-op beyond the copy.)
//
// Welding uses `r` — exactly the precision the file is written at — so any two
// vertices that would print identical coordinates always collapse to one id. A
// looser tolerance would move geometry; a tighter one would leave split vertices
// sitting at coordinates the file cannot tell apart.
function weld(positions, indices) {
  const idOf = new Map(); // "x,y,z" → canonical vertex id
  const coord = []; // canonical id → rounded x,y,z (flat)
  const canon = new Uint32Array(positions.length / 3);
  for (let i = 0, v = 0; i < positions.length; i += 3, v++) {
    const x = r(positions[i]), y = r(positions[i + 1]), z = r(positions[i + 2]);
    const key = `${x},${y},${z}`;
    let id = idOf.get(key);
    if (id === undefined) { id = coord.length / 3; idOf.set(key, id); coord.push(x, y, z); }
    canon[v] = id;
  }
  // Emit vertices in order of first use by a surviving triangle, so a vertex left
  // behind by a dropped degenerate never ships as an unreferenced <vertex>.
  const emitted = new Map(); // canonical id → written vertex index
  const verts = [], tris = [];
  const emit = (id) => {
    let at = emitted.get(id);
    if (at === undefined) {
      at = verts.length / 3;
      emitted.set(id, at);
      verts.push(coord[id * 3], coord[id * 3 + 1], coord[id * 3 + 2]);
    }
    return at;
  };
  for (let k = 0; k < indices.length; k += 3) {
    const a = canon[indices[k]], b = canon[indices[k + 1]], c = canon[indices[k + 2]];
    if (a === b || b === c || a === c) continue; // zero area at print precision — carries no surface
    tris.push(emit(a), emit(b), emit(c));
  }
  return { verts, tris };
}

// The 3MF materials extension, for <m:colorgroup>. The prefix must be exactly
// "m": OrcaSlicer and Bambu Studio match the literal tag names "m:colorgroup"
// and "m:color", not the namespace.
const MATERIAL_NS = "http://schemas.microsoft.com/3dmanufacturing/material/2015/02";
// Lowest colour-group id. Groups share the id space with objects (1..n), so a
// file with a thousand objects or more starts its groups just past them.
const FIRST_COLOR_GROUP_ID = 1000;
// PrusaSlicer's own per-object settings file. It reads no standard 3MF colour;
// this is the only place it takes a filament slot from.
const PRUSA_MODEL_CONFIG = "Metadata/Slic3r_PE_model.config";
// Characters of model XML gathered before each push into the deflate stream.
const CHUNK_CHARS = 1 << 20;
const hexColor = (c) => `#${c.toString(16).padStart(6, "0").toUpperCase()}FF`;

// PrusaSlicer takes an object's volumes from this file once the object is
// listed in it, so each entry needs one <volume> spanning every triangle the
// object wrote. An object whose triangles all welded away is left out: a volume
// with none makes PrusaSlicer refuse the whole file, and an unlisted object
// loads the way it does from any other 3MF.
function prusaModelConfig(parts, slot, triangleCounts) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'];
  parts.forEach((p, i) => {
    if (!triangleCounts[i]) return;
    const name = xmlEsc(p.name);
    out.push(
      ` <object id="${i + 1}" instances_count="1">\n` +
      `  <metadata type="object" key="name" value="${name}"/>\n` +
      `  <metadata type="object" key="extruder" value="${slot[i]}"/>\n` +
      `  <volume firstid="0" lastid="${triangleCounts[i] - 1}">\n` +
      `   <metadata type="volume" key="name" value="${name}"/>\n` +
      `   <metadata type="volume" key="volume_type" value="ModelPart"/>\n` +
      "  </volume>\n" +
      " </object>\n"
    );
  });
  out.push("</config>\n");
  return out.join("");
}

// parts: [{ name, positions, indices, color? }] → ArrayBuffer of the .3mf zip.
// `color` (0xRRGGBB) is optional per part. When NO part carries one, the file is
// byte-for-byte what it was before colour support — no colour resources, no pid,
// no slicer config.
//
// When any does, each distinct colour is one filament SLOT, numbered from 1 in
// order of first use, and the slot reaches the three slicers two ways:
//
// - One <m:colorgroup> per slot, each holding its one colour; an object cites
//   its group with pid and pindex="0". OrcaSlicer keeps one colour per group and
//   ignores pindex, and both it and Bambu Studio hand out filament slots in
//   group-id order, one per distinct colour — so slot n is group n. (A single
//   core-spec <basematerials> group, which this writer used before, is read by
//   Bambu Studio but not by OrcaSlicer.)
// - Metadata/Slic3r_PE_model.config, giving each object `extruder` = its slot,
//   for PrusaSlicer, which reads no colour from a 3MF.
//
// What arrives is the slot NUMBER. OrcaSlicer and PrusaSlicer show each slot in
// the colour of the filament loaded there; Bambu Studio also offers the file's
// colours. Checked by loading a file in OrcaSlicer 2.4.2 and PrusaSlicer 2.9.4
// from the command line and reading back the slots each assigned.
//
// A part with no colour in a coloured export shares slot 1 rather than taking a
// filament of its own.
export function meshTo3MF(parts) {
  const colored = parts.some((p) => p.color != null);
  const palette = []; // slot - 1 → colour
  for (const p of parts) if (p.color != null && !palette.includes(p.color)) palette.push(p.color);
  const slot = colored ? parts.map((p) => (p.color == null ? 1 : palette.indexOf(p.color) + 1)) : [];
  const firstGroupId = Math.max(FIRST_COLOR_GROUP_ID, parts.length + 1);

  // The model XML is written straight into the zip in chunks, never joined
  // into one string. A print-quality mesh writes ~45 characters per vertex and
  // per triangle, so about 6M triangles is already past V8's ~536M-character
  // string limit ("Invalid string length", feedback #244) — and the one string
  // plus its UTF-8 copy were two full-size buffers alive at once. Chunking keeps
  // the peak near the compressed output, which is ~10x smaller.
  const chunks = [];
  let failed = null;
  const zip = new Zip((err, data) => {
    if (err) failed = err;
    else chunks.push(data);
  });
  const addFile = (name, text) => {
    const f = new ZipDeflate(name, { level: 6 }); // 3MF XML is highly repetitive — compresses ~10×
    zip.add(f);
    f.push(strToU8(text), true);
  };
  addFile("[Content_Types].xml", CONTENT_TYPES);
  addFile("_rels/.rels", RELS);

  const model = new ZipDeflate("3D/3dmodel.model", { level: 6 });
  zip.add(model);
  let buf = [];
  let size = 0;
  const write = (s) => {
    buf.push(s);
    size += s.length;
    if (size >= CHUNK_CHARS) flush();
  };
  const flush = () => {
    if (buf.length) model.push(strToU8(buf.join("")));
    buf = [];
    size = 0;
  };

  write('<?xml version="1.0" encoding="UTF-8"?>');
  write(`<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"${colored ? ` xmlns:m="${MATERIAL_NS}"` : ""}>`);
  write("<resources>");
  palette.forEach((c, i) => write(`<m:colorgroup id="${firstGroupId + i}"><m:color color="${hexColor(c)}"/></m:colorgroup>`));
  const triangleCounts = []; // per object, after the weld — the Prusa config spans them
  parts.forEach((p, i) => {
    const mat = colored ? ` pid="${firstGroupId + slot[i] - 1}" pindex="0"` : "";
    write(`<object id="${i + 1}" type="model" name="${xmlEsc(p.name)}"${mat}><mesh><vertices>`);
    const { verts: v, tris: t } = weld(p.positions, p.indices);
    triangleCounts.push(t.length / 3);
    for (let k = 0; k < v.length; k += 3) write(`<vertex x="${v[k]}" y="${v[k + 1]}" z="${v[k + 2]}"/>`);
    write("</vertices><triangles>");
    for (let k = 0; k < t.length; k += 3) write(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
    write("</triangles></mesh></object>");
  });
  write("</resources><build>");
  parts.forEach((p, i) => write(`<item objectid="${i + 1}"/>`));
  write("</build></model>");
  flush();
  model.push(new Uint8Array(0), true);
  if (colored) addFile(PRUSA_MODEL_CONFIG, prusaModelConfig(parts, slot, triangleCounts));
  zip.end();
  // fflate's synchronous ZipDeflate reports through the callback before end()
  // returns, so the archive is complete here.
  if (failed) throw failed;

  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out.buffer;
}
