// STEP writer for the OCCT backend: replicad's `exportSTEP` (taken from 0.23.1, on
// OCCT 8's bindings since replicad 1.2.1) and the
// `createAssembly` it calls, changed in how each body's colour is made and in
// when the writer's model is made (so every file's header names AP242; below).
//
// replicad gets colour wrong twice. A body with no colour is painted its default
// red, so every exported part opened red in a CAD tool. And a colour it is given
// is built with `Quantity_ColorRGBA(r/255, g/255, b/255, a)` — a LINEAR-RGB
// constructor — from an sRGB hex, while OCCT's STEP writer converts linear to
// sRGB on the way out, so each colour landed lighter than asked (#3366cc was
// written as #7caae7). Here every body gets a colour (the viewer's no-material
// drafting colour when it has none of its own), converted sRGB → linear with
// OCCT's own Convert_sRGB_To_LinearRGB — the exact inverse of the writer's
// conversion — before it reaches that constructor, so a body's COLOUR_RGB is
// the 0xRRGGBB the caller passed. (Building the colour as Quantity_TOC_sRGB
// directly would be tidier, but this WASM build does not bind that enum.)
//
// Everything else — the XCAF document, naming, the writer's modes and statics,
// the FS round trip, and which native objects are handed to GC — is replicad's
// own (but for the work session, below), so this writes the same file replicad did apart from the colours and the
// first file in a process, whose header replicad left saying AP214. The
// document handle passed to Transfer is deliberately never freed: the document
// itself is owned by its WrappingObj (as replicad's AssemblyExporter owns it),
// and freeing the handle too would destroy it twice.
//
// A body may instead carry a `mesh` ({ positions, indices }: an organic sub-part Manifold
// meshed). OCCT 8 can write tessellated geometry, but only from a face that carries a
// triangulation, and this build binds neither BRep_Builder nor RWStl to make one from
// JavaScript (docs/research/occt8-spike.md). So its `shape` is a small
// stand-in that OCCT writes with the body's name and colour, and step-tessellated.js then
// turns the stand-in into an AP242 tessellated solid in the written text.
import { NO_MATERIAL_COLOR } from "../materials/resolve.js";
import { spliceTessellated } from "./step-tessellated.js";

const isColor = (c) => Number.isInteger(c) && c >= 0 && c <= 0xffffff;

// 0xRRGGBB → sRGB channels in 0..1. A missing or unusable colour falls back to
// the no-material colour: appearance never fails an export.
function srgbChannels(color) {
  const c = isColor(color) ? color : NO_MATERIAL_COLOR;
  return [(c >> 16) & 255, (c >> 8) & 255, c & 255].map((v) => v / 255);
}

// bodies: [{ name, shape (a replicad Shape), color? (0xRRGGBB), mesh? }] → ArrayBuffer.
export function writeStep(replicad, bodies) {
  const oc = replicad.getOC();
  const r = replicad.GCWithScope();
  const text = (s) => r(new oc.TCollection_ExtendedString(s, true));

  const doc = new replicad.WrappingObj(new oc.TDocStd_Document(text("XmlOcaf")));
  oc.XCAFDoc_ShapeTool.SetAutoNaming(false);
  const mainLabel = r(doc.wrapped.Main());
  const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(mainLabel);
  const colorTool = oc.XCAFDoc_DocumentTool.ColorTool(mainLabel);
  for (const { name, shape, color } of bodies) {
    const node = r(shapeTool.NewShape());
    shapeTool.SetShape(node, shape.wrapped);
    oc.TDataStd_Name.Set(node, text(name));
    const [red, green, blue] = srgbChannels(color).map((v) => oc.Quantity_Color.Convert_sRGB_To_LinearRGB(v));
    colorTool.SetColor(node, r(new oc.Quantity_ColorRGBA(red, green, blue, 1)), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
  }
  shapeTool.UpdateAssemblies();

  // The work session is owned by the writer (OCCT 8's binding wraps it in the writer's
  // Handle, a shared reference count), so it is never handed to GC itself. replicad hands
  // the raw session to GC as well, which freed it twice once both finalizers ran: OCCT's
  // heap was then corrupt, and a later export failed with "memory access out of bounds"
  // (test/step-writer-gc-occt.test.js).
  const session = new oc.XSControl_WorkSession();
  const writer = r(new oc.STEPCAFControl_Writer(session, false));
  oc.Interface_Static.SetIVal("write.surfacecurve.mode", 1);
  oc.Interface_Static.SetIVal("write.precision.mode", 0);
  oc.Interface_Static.SetIVal("write.step.assembly", 2);
  oc.Interface_Static.SetIVal("write.step.schema", 5);
  // The header's FILE_SCHEMA is fixed when the writer's model is made, which
  // constructing the writer does — before the statics above are set. They cannot
  // go first: the process's first STEP writer is what defines them, so until then
  // SetIVal is a silent no-op. So the first file in a process said AP214 (OCCT's
  // default) over an AP242 body. Re-initialising with a fresh model now stamps
  // the header with the schema the body is written in, on every export.
  writer.Init(session, true);
  writer.SetColorMode(true);
  writer.SetLayerMode(true);
  writer.SetNameMode(true);
  const progress = r(new oc.Message_ProgressRange());
  // OCCT 8's binding takes Transfer's multi-file name as a std::string, so the
  // null that meant "one file" cannot be passed; Perform is Transfer(AsIs, no
  // multi-file) + Write, which is what this did.
  const filename = "partforge-export.step";
  if (!writer.Perform(doc.wrapped, filename, progress)) throw new Error("STEP write failed");
  const file = oc.FS.readFile(`/${filename}`);
  oc.FS.unlink(`/${filename}`);
  // OCCT writes the bodies in the order it was given them, which is how the splice finds
  // each stand-in.
  const meshes = bodies.flatMap(({ mesh }, index) => (mesh ? [{ index, ...mesh }] : []));
  if (meshes.length === 0) return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength);
  const spliced = spliceTessellated(new TextDecoder().decode(file), meshes);
  return spliced.buffer.slice(spliced.byteOffset, spliced.byteOffset + spliced.byteLength);
}
