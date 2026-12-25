// Minimal 3MF writer. 3MF is an OPC package (a zip) holding an XML model; it's a
// mesh format like STL but supports units and multiple named objects in one file,
// so a multi-part view exports as a single .3mf. Built from indexed meshes.
// Each object may carry an optional colour (0xRRGGBB); a coloured export is
// written so Bambu Studio, OrcaSlicer and PrusaSlicer each open it as a
// multi-colour print: OrcaSlicer and PrusaSlicer with every piece already on its
// own filament slot, Bambu Studio after its colour-matching dialog.
import { Zip, ZipDeflate, strToU8 } from "fflate";
import { exportCoord, weldForExport } from "./export-weld.js";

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
// The weld and how every coordinate is written live in export-weld.js, shared with
// the oracle's export-edge check so the check judges exactly the topology this
// file carries.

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
// The per-object settings file of Bambu Studio and OrcaSlicer: the only place
// OrcaSlicer takes the name and filament slot of a PART inside an object.
//
// The zip entry is named with a BACKSLASH on purpose. Bambu Studio decides that a
// 3MF is one of its own projects by looking up the entry
// "Metadata/model_settings.config" by exact name (is_bbs_project_3mf). A file it
// takes for a project, but that does not carry its "BambuStudio-" Application
// tag, opens with every piece grey: no colours, no slots, no dialog (feedback
// #307). Under this name the lookup misses, so Bambu Studio imports the file as a
// plain 3MF and offers its colours. Both importers turn a backslash into "/" in
// every entry name before they match it, so OrcaSlicer still finds the file and
// reads it, and Bambu Studio takes the part names from it. PrusaSlicer ignores it.
//
// This rests on how those two programs read a zip, not on anything 3MF says.
// Should OrcaSlicer stop reading the entry, its parts all open on slot 1; should
// Bambu Studio start to find it, the grey import is back. Check both apps before
// changing the name, and do not add a "BambuStudio-" tag instead: that makes
// Bambu Studio apply the slots without asking, in the colours of whatever
// filaments are loaded, and the file would claim to be something it is not.
const BAMBU_MODEL_CONFIG = "Metadata\\model_settings.config";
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

// One <object> per build item: a group with its pieces as parts, or a lone piece
// as its own single part. `items`: [{ id, name, members: [part index] }].
function bambuModelConfig(parts, slot, items) {
  const out = ['<?xml version="1.0" encoding="UTF-8"?>\n<config>\n'];
  for (const { id, name, members } of items) {
    out.push(
      ` <object id="${id}">\n` +
      `  <metadata key="name" value="${xmlEsc(name)}"/>\n` +
      `  <metadata key="extruder" value="${slot[members[0]]}"/>\n`
    );
    for (const i of members) {
      out.push(
        `  <part id="${i + 1}" subtype="normal_part">\n` +
        `   <metadata key="name" value="${xmlEsc(parts[i].name)}"/>\n` +
        `   <metadata key="extruder" value="${slot[i]}"/>\n` +
        "  </part>\n"
      );
    }
    out.push(" </object>\n");
  }
  out.push("</config>\n");
  return out.join("");
}

// parts: [{ name, positions, indices, color?, group? }] → ArrayBuffer of the .3mf zip.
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
// What arrives in OrcaSlicer and PrusaSlicer is the slot NUMBER, shown in the
// colour of the filament loaded there. Bambu Studio instead shows the file's
// colours in its "Import Model: Simplify Colors / Filament Matching" dialog,
// matches each to the nearest loaded filament, and has the user pick one for a
// colour with no near match before it imports.
//
// A part with no colour in a coloured export shares slot 1 rather than taking a
// filament of its own.
//
// `group` (a name) marks the pieces of one multi-colour print: parts that share
// one are a single thing on the bed. In a coloured export, each group of two or
// more pieces with triangles is written as a components object over its pieces'
// meshes, and that object is the build item — it stands where the group's first
// piece would have. The slicers read it differently:
//
// - OrcaSlicer opens the group as ONE object with a part per piece. It does not
//   take a part's slot from its colour group, so the file also carries the model
//   config (BAMBU_MODEL_CONFIG above), naming every part and its `extruder`.
// - Bambu Studio shows its colour dialog and, once the user confirms, opens the
//   group as ONE object with a part per piece, each on the filament matched to
//   its colour, named from the model config.
// - PrusaSlicer asks whether to load the file as one object with several parts.
//   "No" gives each piece as its own object, where it was built against the
//   others; "Yes" gives one object with a part per piece. Its slots come from
//   Slic3r_PE_model.config.
//
// Checked by opening a file in the APPS: Bambu Studio 2.9.2.65, OrcaSlicer 2.4.2
// and PrusaSlicer 2.9.8. Their command lines do not read a file the way the
// apps do (0.220 was checked there, and opened grey in the Bambu Studio app),
// so a check made there says nothing about what a person sees. PrusaSlicer's
// slot numbers were not visible in the app (a single-extruder profile); they
// were last read back from its command line. An export with no group is
// byte-for-byte what it was before groups.
export function meshTo3MF(parts) {
  const colored = parts.some((p) => p.color != null);
  const grouped = new Map(); // group → part indices, in order
  if (colored) parts.forEach((p, i) => {
    if (p.group == null) return;
    if (!grouped.has(p.group)) grouped.set(p.group, []);
    grouped.get(p.group).push(i);
  });
  for (const [group, members] of grouped) if (members.length < 2) grouped.delete(group);
  const palette = []; // slot - 1 → colour
  for (const p of parts) if (p.color != null && !palette.includes(p.color)) palette.push(p.color);
  const slot = colored ? parts.map((p) => (p.color == null ? 1 : palette.indexOf(p.color) + 1)) : [];
  // Components objects take the ids after the meshes', so colour groups start past both.
  const firstGroupId = Math.max(FIRST_COLOR_GROUP_ID, parts.length + grouped.size + 1);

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
    const { verts: v, tris: t } = weldForExport(p.positions, p.indices);
    triangleCounts.push(t.length / 3);
    for (let k = 0; k < v.length; k += 3) write(`<vertex x="${exportCoord(v[k])}" y="${exportCoord(v[k + 1])}" z="${exportCoord(v[k + 2])}"/>`);
    write("</vertices><triangles>");
    for (let k = 0; k < t.length; k += 3) write(`<triangle v1="${t[k]}" v2="${t[k + 1]}" v3="${t[k + 2]}"/>`);
    write("</triangles></mesh></object>");
  });
  // Build items, in part order. A group is written here, after every mesh it names
  // (a component must cite an object already defined), from the pieces that kept
  // triangles; one left with fewer than two is plain objects again. A piece of a
  // written group that kept no triangles is no item at all.
  const items = [];
  const seen = new Set();
  let nextId = parts.length + 1;
  parts.forEach((p, i) => {
    const members = grouped.get(p.group)?.filter((m) => triangleCounts[m] > 0);
    if (!members || members.length < 2) { items.push({ id: i + 1, name: p.name, members: [i] }); return; }
    if (seen.has(p.group)) return;
    seen.add(p.group);
    const id = nextId++;
    write(`<object id="${id}" type="model" name="${xmlEsc(p.group)}"><components>${members.map((m) => `<component objectid="${m + 1}"/>`).join("")}</components></object>`);
    items.push({ id, name: p.group, members });
  });
  const anyGroup = seen.size > 0;
  write("</resources><build>");
  for (const { id } of items) write(`<item objectid="${id}"/>`);
  write("</build></model>");
  flush();
  model.push(new Uint8Array(0), true);
  if (colored) addFile(PRUSA_MODEL_CONFIG, prusaModelConfig(parts, slot, triangleCounts));
  if (anyGroup) addFile(BAMBU_MODEL_CONFIG, bambuModelConfig(parts, slot, items.filter(({ members }) => members.some((m) => triangleCounts[m] > 0))));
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
