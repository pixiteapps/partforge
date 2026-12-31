// Draws one frame of the morph player on a canvas of its own: the ball, the goo
// growing out of it, and the forge the goo turns into. controller.js says what to
// draw; nothing here keeps time.
import * as THREE from "three";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { cadAppearance } from "../materials/resolve.js";
import { addViewerLights } from "../viewer-lighting.js";
import { blendPoses, createGlide, idlePose, modelMatrix, reach, targetPose, widen } from "./camera.js";
import { BALL_COLOR, N, SECONDS, TURN } from "./constants.js";
import { ballRadius, growField, shrinkField } from "./field.js";
import { createLook } from "./look.js";
import { createNets } from "./nets.js";

const BALL_DETAIL = 15; // 2,562 vertices
const GOO_FADED = 0.45; // how far into Color the last of the goo is gone
const INVISIBLE = 0.004;
const WARM_LAYERS = 4; // each frame; a divisor of N
// Grow's share of the way from the ball to the finished forge.
const GROW_SHARE = SECONDS.grow / (SECONDS.grow + SECONDS.color);

const smoothstep = (t) => t * t * (3 - 2 * t);
const smootherstep = (t) => t * t * t * (t * (6 * t - 15) + 10);

// Adds a transparent canvas to `element`. Throws, leaving nothing behind, where
// there is no WebGL. `onLook` is called when the person moves the view.
export function createScene(element, onLook = () => {}) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  const canvas = renderer.domElement;
  canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;display:block";

  const scene = new THREE.Scene();
  const camera = new THREE.Camera(); // stays at the origin; `stage` moves
  const stage = new THREE.Group();
  stage.matrixAutoUpdate = false;
  scene.add(stage);
  // As in the CAD viewer. Their places there become directions in every pose.
  const viewerLights = addViewerLights(scene);
  const lights = [viewerLights.hemisphere, viewerLights.key, viewerLights.fill];
  const lightDirections = lights.map((light) => light.position.clone().normalize());

  // A live viewer may be lit otherwise (its light theme is brighter): its target says
  // so in `lights`, and the light moves over with the pose.
  const ownLight = { intensities: lights.map((light) => light.intensity), ground: viewerLights.hemisphere.groundColor.clone() };
  const targetGround = new THREE.Color();
  function setLight(share) {
    const theirs = target?.lights;
    lights.forEach((light, i) => {
      const own = ownLight.intensities[i];
      light.intensity = theirs ? own + share * (theirs.intensities[i] - own) : own;
    });
    const { groundColor } = viewerLights.hemisphere;
    groundColor.copy(ownLight.ground);
    if (theirs) groundColor.lerp(targetGround.set(theirs.ground), share);
  }

  const { metalness, roughness } = cadAppearance(null);
  const surface = (options) => new THREE.MeshStandardMaterial({ color: BALL_COLOR, metalness, roughness, ...options });
  const add = (geometry, material, parent = stage) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false; // geometries change under their bounds, and camera has no frustum
    parent.add(mesh);
    return mesh;
  };

  // The ball alone, as a mesh: at rest no grid is needed.
  const ballGeometry = new THREE.IcosahedronGeometry(1, BALL_DETAIL);
  ballGeometry.deleteAttribute("uv");
  ballGeometry.deleteAttribute("normal");
  const sphere = mergeVertices(ballGeometry);
  ballGeometry.dispose();
  const directions = Float32Array.from(sphere.attributes.position.array);
  const ball = add(sphere, surface());

  // The goo, redrawn every frame from a distance field. It is pulled towards the
  // camera a little, so it covers the forge's mesh where the two coincide. It fades
  // with a second material, since one that switched would be compiled mid-animation.
  const field = new Float32Array(N * N * N);
  const nets = createNets();
  const gooGeometry = new THREE.BufferGeometry();
  const dynamic = (array, size) => new THREE.BufferAttribute(array, size).setUsage(THREE.DynamicDrawUsage);
  gooGeometry.setAttribute("position", dynamic(nets.positions, 3));
  gooGeometry.setAttribute("normal", dynamic(nets.normals, 3));
  gooGeometry.setIndex(dynamic(nets.indices, 1));
  const ahead = { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -40 };
  const goo = add(gooGeometry, surface(ahead));
  const fadingGoo = add(gooGeometry, surface({ ...ahead, transparent: true }));

  // The forge itself. `thick` is how much of the goo's thickness is left on it, and
  // `tint` how much of its own color and finish has come in.
  const uniforms = {
    thick: { value: 0 },
    tint: { value: 1 },
    gooColor: { value: new THREE.Color(BALL_COLOR) },
    gooFinish: { value: new THREE.Vector2(metalness, roughness) },
  };
  const forge = new THREE.Group();
  stage.add(forge);

  let shape = null;
  let target = null; // become()'s MorphTarget
  let ending = null; // its pose for the current shape
  let angle = 0;
  let turnedAt = 0; // the time `angle` is for
  let width = 0, height = 0; // the canvas, in CSS px
  const area = createGlide();
  let opacity = 1;
  let drawn = null; // the last frame

  function resize() {
    width = element.clientWidth;
    height = element.clientHeight;
    renderer.setPixelRatio(Math.min(2, globalThis.devicePixelRatio || 1));
    renderer.setSize(width, height, false);
  }

  function clearForge() {
    for (const mesh of [...forge.children]) {
      forge.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
  }

  function drawGoo(opacityNow) {
    const { vertices, indexCount } = nets.run(field, shape.bend);
    gooGeometry.setDrawRange(0, indexCount);
    const { position, normal } = gooGeometry.attributes;
    for (const [attribute, count] of [[position, 3 * vertices], [normal, 3 * vertices], [gooGeometry.index, indexCount]]) {
      attribute.clearUpdateRanges();
      attribute.addUpdateRange(0, count);
      attribute.needsUpdate = true;
    }
    goo.visible = opacityNow === 1;
    fadingGoo.visible = !goo.visible;
    fadingGoo.material.opacity = opacityNow;
  }

  // The browser compiles the goo's code as it first runs, and that held up the first
  // frame of Grow. So the ball's first frames run it on fields nobody sees, a few
  // layers at a time.
  let warmed = 0; // layers
  const nothing = { grid: field, sealed: field, blurred: field, way: field, bend: [field, field, field], middle: [0.01, 0.01, 0.01], entry: [0.01, 0.01, 0.01], leaves: 0 };
  function warmUp(time) {
    if (warmed === N) return;
    growField(nothing, 0.5, time, field, warmed, warmed += WARM_LAYERS);
    if (warmed === N) nets.run(field, nothing.bend);
  }

  function drawBall(time) {
    const { position } = sphere.attributes;
    for (let i = 0; i < directions.length; i += 3) {
      const x = directions[i], y = directions[i + 1], z = directions[i + 2];
      const radius = ballRadius(x, y, z, time);
      position.array[i] = x * radius;
      position.array[i + 1] = y * radius;
      position.array[i + 2] = z * radius;
    }
    position.needsUpdate = true;
    sphere.computeVertexNormals();
  }

  // Shows the shape at `way`, 0 the ball and 1 the finished forge.
  function setObjects(way, time) {
    goo.visible = fadingGoo.visible = forge.visible = false;
    ball.visible = !shape || way === 0;
    if (ball.visible) {
      warmUp(time);
      return drawBall(time);
    }
    if (way < GROW_SHARE) {
      const u = way / GROW_SHARE;
      growField(shape, u * u * (1.7 - 0.7 * u), time, field);
      return drawGoo(1);
    }
    const x = (way - GROW_SHARE) / (1 - GROW_SHARE);
    const thick = (1 - x) ** 2 * (1 + x);
    forge.visible = true;
    uniforms.thick.value = thick;
    uniforms.tint.value = smoothstep(x);
    // The goo shrinks along with the mesh and fades off it, so small holes open softly.
    const left = 1 - smootherstep(Math.min(1, x / GOO_FADED));
    if (left <= INVISIBLE) return;
    shrinkField(shape, thick, field);
    drawGoo(left);
  }

  function draw(frame) {
    drawn = frame;
    if (frame.opacity !== opacity) canvas.style.opacity = opacity = frame.opacity; // the whole layer, as one
    if (!width || !height) return;
    const { grow, color, blend, time } = frame;
    // A settle takes both down at once. Going by their sum keeps it on the same path
    // as the other phases, where color only moves while grow is 1.
    const way = grow === 1 && color === 1 ? 1 : GROW_SHARE * grow + (1 - GROW_SHARE) * color;
    setObjects(way, time);

    const areaNow = area.at(time, frame.still) ?? { left: 0, top: 0, width, height };
    if (!(areaNow.width > 0 && areaNow.height > 0)) return renderer.clear();
    // It waits in the person's hand, and for the ending.
    if (blend === 0 && !look.held()) angle += TURN * (time - turnedAt);
    turnedAt = time;
    const middle = ball.visible ? [0, 0, 0] : shape.middle;
    let pose = idlePose({ angle, middle, home: 1 - smootherstep(way), lights: lightDirections, look: look.at(areaNow, height, frame.still) }, areaNow);
    if (blend > 0 && target) {
      ending ??= targetPose(target, shape, lightDirections);
      pose = blendPoses(pose, ending, smoothstep(blend));
    }
    // A lopsided forge's goo, or a shape seen from near, reaches past the area, so the
    // viewport covers the whole canvas. At the end it must be the live viewer's to the pixel.
    const wider = 1 - smoothstep(blend);
    const { rect: at } = pose;
    pose = widen(pose, 1 + wider * (reach(at.left, at.width, width) - 1), 1 + wider * (reach(at.top, at.height, height) - 1));
    stage.matrix.copy(modelMatrix(pose));
    camera.projectionMatrix.copy(pose.projection);
    camera.projectionMatrixInverse.copy(pose.projection).invert();
    lights.forEach((light, i) => light.position.copy(pose.lights[i]));
    setLight(blend > 0 ? smoothstep(blend) : 0);
    const { rect } = pose;
    renderer.setViewport(rect.left, height - rect.top - rect.height, rect.width, rect.height);
    renderer.render(scene, camera);
  }

  // A restored context starts out blank. three's own listener came first and has set
  // it up again.
  const onRestored = () => { if (drawn) draw(drawn); };
  canvas.addEventListener("webglcontextrestored", onRestored);

  resize();
  element.append(canvas);
  const look = createLook(canvas, onLook);

  return {
    draw,
    resize,

    setArea: area.to,

    setShape(next) {
      clearForge();
      shape = next;
      ending = null;
      if (!shape) return;
      for (const { positions, normals, gooPositions, gooNormals, color, ...finish } of shape.meshes) {
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
        geometry.setAttribute("gooPositions", new THREE.BufferAttribute(gooPositions, 3));
        geometry.setAttribute("gooNormals", new THREE.BufferAttribute(gooNormals, 3));
        const material = surface({
          color,
          metalness: finish.metalness ?? metalness,
          roughness: finish.roughness ?? roughness,
          side: THREE.DoubleSide,
        });
        material.onBeforeCompile = (shader) => slimAndTint(shader, uniforms);
        add(geometry, material, forge);
      }
      renderer.compile(scene, camera); // now, not in the middle of Color
    },

    releaseLook: look.release,

    setTarget(next) {
      target = next;
      ending = null;
    },

    dispose() {
      canvas.removeEventListener("webglcontextrestored", onRestored);
      look.dispose();
      clearForge();
      for (const mesh of [ball, goo, fadingGoo]) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}

// The forge's vertices move from the goo's surface to their own places as `thick`
// goes from 1 to 0, and its color and finish from the goo's to its own as `tint` goes
// to 1.
//
// Out on the goo a few small triangles are folded over, on thin edges mostly. Their
// normals are the goo's and still right, but three would take the side seen for a
// back and turn them round, which shows as dark specks. The finished forge is drawn
// as the live viewer draws it.
function slimAndTint(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", "#include <common>\nuniform float thick;\nattribute vec3 gooPositions, gooNormals;")
    .replace("#include <beginnormal_vertex>", "vec3 objectNormal = normalize(mix(normal, gooNormals, thick) + vec3(1e-5));")
    .replace("#include <begin_vertex>", "vec3 transformed = mix(position, gooPositions, thick);");
  shader.fragmentShader = shader.fragmentShader
    .replace("#include <common>", "#include <common>\nuniform float thick, tint;\nuniform vec3 gooColor;\nuniform vec2 gooFinish; // metalness, roughness")
    .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(gooColor, diffuseColor.rgb, tint);")
    .replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nmetalnessFactor = mix(gooFinish.x, metalnessFactor, tint);")
    .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix(gooFinish.y, roughnessFactor, tint);")
    .replace("#include <normal_fragment_begin>", `#include <normal_fragment_begin>
if (thick > 0.0 && !gl_FrontFacing && dot(normalize(vNormal), normalize(vViewPosition)) > 0.0) normal = nonPerturbedNormal = normalize(vNormal);`);
}
