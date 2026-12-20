// The normal scene, camera and exports never acquire the inspection geometry.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { depthRangeFor } from "../depth-range.js";

export function profileGeometry(regions) {
  const edges = [];
  function points(ring) {
    const vertices = [];
    for (let i = 0; i < ring.length; i += 2) {
      vertices.push(new THREE.Vector2(ring[i], ring[i+1]));
      const j = (i+2) % ring.length;
      edges.push(ring[i], ring[i+1], 0, ring[j], ring[j+1], 0);
    }
    return vertices;
  }
  const shapes = regions.map(([outer, ...holes]) => {
    const shape = new THREE.Shape(points(outer));
    shape.holes = holes.map(h => new THREE.Path(points(h)));
    return shape;
  });
  return { geometry: new THREE.ShapeGeometry(shapes), edges: new Float32Array(edges) };
}

function solidGeometry({ positions, normals, indices, edges }) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  if (indices?.length) geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  if (normals?.length) geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  else geometry.computeVertexNormals();
  return { geometry, edges };
}

export function inspectionScene(camera, target, surface, requestRender) {
  const scene = new THREE.Scene();
  const controls = new OrbitControls(camera, surface);
  controls.target.copy(target);
  controls.update();
  controls.addEventListener("change", requestRender);
  const group = new THREE.Group();
  group.matrixAutoUpdate = false;
  const key = new THREE.DirectionalLight(0xffffff, 2.3);
  key.position.set(5, 8, 4);
  scene.add(group, key, new THREE.HemisphereLight(0xffffff, 0xd5e0f4, 1.65));
  const sphere = new THREE.Sphere();
  const localBounds = new THREE.Sphere();
  let placement, first = true;
  function updatePlacement() {
    if (!placement) return;
    placement.updateWorldMatrix(true, false);
    group.matrix.copy(placement.matrixWorld);
    group.matrixWorldNeedsUpdate = true;
    sphere.copy(localBounds).applyMatrix4(group.matrix);
  }
  const ortho = camera.isOrthographicCamera;
  const halfHeight = (camera.top - camera.bottom) / 2;
  function clear() {
    for (const resource of new Set(group.children.flatMap(c => [c.geometry, c.material]))) resource.dispose();
    group.clear();
    placement = null;
    sphere.makeEmpty();
    requestRender();
  }
  function addGeometry(data, ghost, section = false) {
    const { geometry, edges } = data.regions ? profileGeometry(data.regions) : solidGeometry(data);
    const material = ghost
      ? new THREE.MeshBasicMaterial()
      : data.regions
      ? new THREE.MeshBasicMaterial({ color: 0x699df4, transparent: true, opacity: .6, side: THREE.DoubleSide })
      : new THREE.MeshStandardMaterial({ color: 0x92abc4, roughness: .8, side: THREE.DoubleSide });
    material.polygonOffset = true;
    material.polygonOffsetFactor = 1;
    material.polygonOffsetUnits = 1;
    // Render through the result so even a completely enclosed cutter is legible.
    // Keeping the tool out of the depth buffer avoids flicker on coincident faces.
    const tint = { color: 0xf59435, transparent: true, depthTest: false, depthWrite: false };
    if (section) tint.color = 0x943eee;
    const mesh = new THREE.Mesh(geometry, material);
    if (ghost) {
      material.setValues({ ...tint, opacity: .32, side: data.regions ? THREE.DoubleSide : THREE.FrontSide });
      mesh.renderOrder = 2;
    }
    mesh.userData.ghost = ghost;
    if (section) {
      const v = a => new THREE.Vector3().fromArray(a);
      const matrix = new THREE.Matrix4().makeBasis(v(data.x), v(data.y), v(data.x).cross(v(data.y))).setPosition(v(data.origin));
      geometry.applyMatrix4(matrix);
      if (edges) new THREE.BufferAttribute(edges,3).applyMatrix4(matrix);
      tint.color = 0x501498;
      material.opacity = .46;
    }
    group.add(mesh);
    if (edges?.length || !edges) {
      const lines = edges ? new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(edges, 3))
        : new THREE.EdgesGeometry(geometry, 30);
      const line = new THREE.LineSegments(lines, new THREE.LineBasicMaterial(
        ghost ? { ...tint, opacity: .92 } : { color: data.regions ? 0x387cee : 0x24344c }
      ));
      line.userData.ghost = ghost;
      if (ghost) line.renderOrder = 3;
      group.add(line);
    }
    geometry.computeBoundingSphere();
    if (section && data.degrees) rotationGuide(geometry, data.degrees);
  }
  function rotationGuide(geometry, degrees) {
    geometry.computeBoundingBox();
    const { min, max } = geometry.boundingBox;
    const radius = max.x * .82;
    const gap = Math.max(max.x, max.z-min.z) * .09;
    const z = max.z + gap;
    const end = THREE.MathUtils.degToRad(degrees);
    function line(points, dashed = false) {
      const style = { color:0x7136c5, transparent:true, depthTest:false, depthWrite:false };
      const material = dashed ? new THREE.LineDashedMaterial({ ...style, dashSize:gap*.5, gapSize:gap*.3 })
        : new THREE.LineBasicMaterial(style);
      const object = new THREE.Line(new THREE.BufferGeometry().setFromPoints(points), material);
      object.userData.ghost = true;
      object.geometry.computeBoundingSphere();
      object.renderOrder = 4;
      if (dashed) object.computeLineDistances();
      group.add(object);
    }
    line([new THREE.Vector3(0,0,min.z-gap),new THREE.Vector3(0,0,z+gap)],true);
    const point = (a,r=radius) => new THREE.Vector3(r*Math.cos(a),r*Math.sin(a),z);
    line(Array.from({ length:97 }, (_,i) => point(end*i/96)));
    const back = end - Math.sign(end)*Math.min(.13, Math.abs(end)*.4);
    line([point(back,radius*.92),point(end),point(back,radius*1.08)]);
  }
  function setGhosts(visible) {
    localBounds.makeEmpty();
    for (const child of group.children) {
      child.visible = !child.userData.ghost || visible;
      if (child.visible && child.geometry.boundingSphere) localBounds.union(child.geometry.boundingSphere.clone().translate(child.position));
    }
    updatePlacement();
    requestRender();
  }
  function show(data, parent) {
    clear();
    const shared = new Map();
    for (const part of data.instances ?? [data]) {
      if (!(part.regions?.length || part.positions?.length)) continue;
      const template = shared.get(part.positions);
      if (template) {
        for (const object of template) {
          const clone = object.clone();
          clone.position.fromArray(part.translation);
          group.add(clone);
        }
      } else {
        const start = group.children.length;
        addGeometry(part, false);
        if (part.translation) {
          const objects = group.children.slice(start);
          for (const object of objects) object.position.fromArray(part.translation);
          shared.set(part.positions,objects);
        }
      }
    }
    if (!group.children.length) return false;
    for (const ghost of data.ghosts ?? []) addGeometry(ghost, true);
    for (const profile of data.overlays ?? []) addGeometry(profile, true, true);
    placement = parent;
    setGhosts(true);
    // A full-screen graph becomes a split view on selection. Fit once in
    // that much smaller viewport, then keep the user's framing across nodes.
    if (first && surface.clientWidth < 520) fit();
    first = false;
    return true;
  }
  function fit(top = false) {
    if (sphere.isEmpty()) return;
    const offset = camera.position.clone().sub(controls.target);
    if (top) offset.set(0,0,1).transformDirection(group.matrix);
    // Reserve space for the operation name and bottom actions.
    const h = surface.clientHeight || 1;
    const fraction = Math.min((surface.clientWidth || 1)/h, Math.max(.35, 1 - 146/h));
    const radius = Math.max(.001, sphere.radius) * 1.04;
    if (ortho) camera.zoom = halfHeight * fraction / radius;
    const halfAngle = ortho ? Math.PI / 6 : Math.atan(Math.tan(camera.fov * Math.PI / 360) * fraction);
    controls.target.copy(sphere.center);
    camera.position.copy(sphere.center).addScaledVector(offset.normalize(), radius / Math.sin(halfAngle));
    controls.update();
    requestRender();
  }
  function render(renderer, background) {
    updatePlacement();
    scene.background = background;
    const aspect = (surface.clientWidth || 1) / (surface.clientHeight || 1);
    if (ortho) {
      camera.right = halfHeight * aspect;
      camera.left = -camera.right;
    } else camera.aspect = aspect;
    if (!sphere.isEmpty()) {
      camera.updateMatrixWorld();
      const { near, far } = depthRangeFor({
        distance: Math.max(0, -sphere.center.clone().applyMatrix4(camera.matrixWorldInverse).z), radius: sphere.radius,
        projection: ortho ? "orthographic" : "perspective",
      });
      camera.near = near;
      camera.far = far;
    }
    camera.updateProjectionMatrix();
    renderer.render(scene, camera);
  }
  return { show, clear, fit, setGhosts, render, dispose() {
    controls.removeEventListener("change", requestRender);
    controls.dispose();
    clear();
  } };
}
