// Four lid screws share a layout and nominal diameter with the pilot holes.
// The pilot allowances here are illustrative. Adjust for the screw and stock.
import { placementPattern, screwHoleParameters } from "partforge/geometry";

const hole = screwHoleParameters();
const height = 14;
const sizes = { M2:2, "M2.5":2.5, M3:3, M4:4, M5:5, M6:6 };
const mounts = (p,z) => [-1,1].flatMap(i => [-1,1].map(j => [i*p.spanX/2,j*p.spanY/2,z]));

export default {
  meta: { title:"Screw hole", units:"mm" },
  parameters: [
    ...hole.sections,
    { id:"mounts", title:"Mounting layout", controls:[
      { key:"spanX", label:"Horizontal spacing", unit:"mm", min:30,max:62,step:1 },
      { key:"spanY", label:"Vertical spacing", unit:"mm", min:20,max:36,step:1 },
      { key:"lid", label:"Lid thickness", unit:"mm", min:2,max:10,step:.1 },
      { key:"pilotDepth", label:"Post pilot depth", unit:"mm", min:1,max:12,step:.1 },
      { key:"undersize", label:"Post pilot undersize", unit:"mm", min:.1,max:1,step:.05,
        description:"Subtract this from the screw diameter. Adjust for your material and fastener." },
    ] },
  ],
  defaults: { ...hole.defaults, spanX:56, spanY:32, lid:7, pilotDepth:9, undersize:.5 },
  parts: {
    lid: {
      label:"Lid", views:{ assembly:s=>s.at([0,0,height]), lid:s=>s },
      display:{color:0x5097cc}, export:{name:"lid"},
      build(k,p) {
        const plate = k.roundedBox({size:[80,54,p.lid],round:{side:6}});
        const cutter = k.screwHole(hole.options(p,p.lid));
        return plate.cutAll(placementPattern(cutter,mounts(p,p.lid)));
      },
    },
    base: {
      label:"Base and posts", views:["assembly","base"],
      display:{color:0x46576a}, export:{name:"base"},
      build(k,p) {
        const plate = k.roundedBox({size:[80,54,3],round:{side:6}});
        const posts = placementPattern(k.cylinder({d:14,h:height-2}),mounts(p,2));
        const body = k.union([plate,...posts]);
        const pilot = k.screwHole({
          size:p.holeSize, type:"pilot", through:false, depth:p.pilotDepth,
          diameter:sizes[p.holeSize] ?? p.holeDiameter,
          boreDiameter:(sizes[p.holeSize] ?? p.holeDiameter) - p.undersize,
          length:p.holeLength,
        });
        return body.cutAll(placementPattern(pilot,mounts(p,height)));
      },
    },
  },
  views:{ assembly:{label:"Assembly"}, lid:{label:"Lid"}, base:{label:"Base"} },
  verify:{expect:{_view:{overlaps:0}}},
};
