import { svg } from "./drawing.js";

const round = v => +v.toFixed(3);
export function patternCaption(p) {
  const count = p.instances.length;
  const radius = p.radius ?? p.pitchRadius;
  if (p.kind === "placement") return count + (count === 1 ? " placement" : " placements");
  return count + (count === 1 ? " copy" : " copies") +
    (p.step ? " · " + round(Math.hypot(...p.step)) + " mm step" :
      radius != null ? " · Ø" + round(2*radius) + " mm PCD" : " · " + p.angle + "°");
}

function projection(p) {
  const span = [0,1,2].map(i => {
    let lo = Infinity, hi = -Infinity;
    for (const offset of p.offsets) {
      lo = Math.min(lo,offset[i]);
      hi = Math.max(hi,offset[i]);
    }
    return hi-lo;
  });
  return [0,1,2].sort((a,b) => span[b]-span[a]).slice(0,2).sort();
}

export function patternRows(p, length) {
  const rows = [["Instances",p.instances.length]];
  const vector = v => v.map(round).join(", ");
  if (p.kind === "circular") {
    const radius = p.radius ?? p.pitchRadius;
    if (radius != null) rows.push(["Pitch circle",length(radius*2)],["Radius",length(radius)]);
    rows.push(["Axis",Array.isArray(p.axis) ? vector(p.axis) : p.axis],
      ["Center (mm)",vector(p.center)],["Angular span",p.angle+"°"],
      ["Angular spacing",round(p.angle/p.instances.length)+"°"],
      [radius == null ? "First rotation" : "Starting angle",round(p.orbitStart ?? p.startAngle)+"°"],
      ["Rotate copies",p.rotateCopies ? "Yes" : "No"]);
  } else {
    if (p.step) rows.push(["Spacing",length(Math.hypot(...p.step))],["Step (mm)",vector(p.step)]);
    rows.push(["Projection",projection(p).map(i => "XYZ"[i]).join("")]);
  }
  return rows;
}

export function patternDrawing(parent,p,width) {
  const count = p.instances.length, roundLayout = p.kind === "circular";
  const g = svg(parent,"g",{class:"pattern-diagram",transform:"translate("+width/2+" 57)"});
  const [a,b] = roundLayout ? [] : projection(p);
  let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity;
  if (!roundLayout) for (const offset of p.offsets) {
    minX=Math.min(minX,offset[a]); maxX=Math.max(maxX,offset[a]);
    minY=Math.min(minY,offset[b]); maxY=Math.max(maxY,offset[b]);
  }
  const scale = Math.min((width-44)/(maxX-minX || .001),46/(maxY-minY || .001));
  const radius = (p.radius ?? p.pitchRadius) === 0 ? 0 : 23;
  if (roundLayout) {
    svg(g,"circle",{class:"pattern-guide",r:radius});
    svg(g,"path",{class:"pattern-guide",d:"M-4 0h8M0 -4v8"});
  }
  const shown = Math.min(count, 160);
  for (let j=0;j<shown;j++) {
    const i = Math.floor(j*count/shown);
    const angle = ((p.orbitStart ?? p.startAngle)+i*p.angle/count)*Math.PI/180;
    const x = roundLayout ? radius*Math.cos(angle) : (p.offsets[i][a]-(maxX+minX)/2)*scale;
    const y = roundLayout ? radius*Math.sin(angle) : (p.offsets[i][b]-(maxY+minY)/2)*scale;
    svg(g,"circle",{cx:x,cy:-y,r:count>32?1.4:count>12?2.6:4.5,class:i?"marker":"first marker"});
  }
}
