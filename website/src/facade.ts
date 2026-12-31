// The building from the street at dusk, modelled on the elevation it is being
// built to: a wide field of staggered stone panels with light standing in the
// joints, a tall slatted timber bay, a dark stone pylon carrying the
// departments, the lit Marble Park sign, and a full-height glass shopfront
// under a deep timber-lined canopy. Broad lit steps run down between long
// planters to the pavement and the road the visitor starts on.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { lit, type Lamp } from './lit';
import { DECAL, bandTexture, canvasTexture, flat, glow, glowTexture } from './kit';
import { LOBBY_BACK } from './walk';

export const STORE_Z = 0; // the glass line of the shopfront

// The whole front, measured off the architect's elevation, in metres.
const PYLON: [number, number] = [-12.83, -10.9];
const SLATS: [number, number] = [-10.8, -8.46];
const STONE_RIGHT = 12.4;
const GLASS_LEFT = -8.46;
const GLASS_RIGHT = 9.57;
const CANOPY_Y = 5.2;
const CANOPY_TOP = 5.65;
const TOP = 14.2;
const DROP = 0.6; // the showroom floor stands this far above the pavement

/** Stone panels: left, right, bottom, top, and how far each one stands proud (0 recessed to 3). */
const PANELS: Array<[number, number, number, number, number]> = [
  [-8.45, -7.76, 10.17, 14.13, 1], [-7.76, -6.95, 10.22, 14.32, 3], [-6.95, -6.24, 11.3, 14.21, 1], [-6.24, -5.81, 12.29, 14.13, 0],
  [-6.28, -5.81, 10.22, 12.29, 0], [-6.95, -6.28, 10.22, 11.3, 1], [-5.81, -5.33, 11.25, 14.24, 2], [-5.33, -4.38, 11.25, 14.29, 3],
  [-5.81, -4.85, 9.02, 11.25, 2], [-4.85, -4.36, 9.02, 11.25, 0], [-4.36, -3.45, 10.22, 14.18, 2], [-4.33, -3.45, 5.66, 10.22, 0],
  [-3.45, -2.95, 12.29, 14.13, 0], [-2.95, -1.47, 12.34, 14.23, 3], [-3.45, -2.71, 10.22, 12.29, 0], [-2.71, -1.98, 10.22, 12.34, 1],
  [-3.45, -1.98, 8.1, 10.22, 2], [-1.98, -1.47, 8.33, 12.34, 0], [-1.47, -0.31, 11.21, 14.18, 3], [-1.47, -0.28, 8.47, 11.21, 1],
  [-0.31, 0.96, 11.77, 14.27, 3], [-0.28, 1.27, 8.47, 11.77, 1], [0.96, 1.27, 11.77, 14.18, 1], [-8.45, -7.66, 5.66, 10.17, 2],
  [-7.66, -7.05, 7.15, 10.17, 0], [-7.05, -5.84, 7.15, 10.22, 2], [-7.66, -5.81, 5.66, 7.15, 1], [-5.81, -4.36, 5.66, 9.02, 2],
  [-3.45, -2.6, 5.66, 8.1, 0], [-2.6, -1.98, 5.66, 8.1, 0], [-1.98, -0.43, 5.66, 8.33, 2], [-0.43, 0.96, 5.66, 8.47, 3],
  [1.24, 1.59, 11.89, 14.21, 1], [1.59, 1.97, 11.81, 14.21, 0], [1.24, 2.27, 8.12, 11.89, 2], [1.97, 2.98, 11.5, 14.29, 3],
  [2.27, 2.98, 9.61, 11.5, 0], [2.98, 5.2, 11.5, 14.21, 1], [2.98, 4.11, 9.18, 11.5, 2], [4.11, 5.23, 9.18, 11.5, 1],
  [5.23, 6.95, 10.67, 14.21, 2], [5.23, 6.95, 9.18, 10.67, 2], [6.95, 7.94, 12.31, 14.21, 1], [7.94, 9.41, 12.31, 14.29, 3],
  [6.95, 8.31, 9.18, 12.31, 2], [8.31, 9.45, 9.18, 12.31, 1], [9.41, 10.29, 11.36, 14.17, 0], [9.45, 10.29, 9.57, 11.36, 0],
  [10.29, 11.85, 12.31, 14.25, 1], [10.29, 11.85, 9.6, 12.31, 3], [10.29, 11.85, 7.14, 9.6, 1], [11.85, 12.32, 5.66, 14.3, 2],
  [2.31, 10.29, 7.14, 9.18, 2], [2.31, 2.98, 9.18, 9.61, 2], [9.45, 10.29, 9.18, 9.57, 0], [0.96, 1.59, 5.66, 8.12, 0],
  [1.59, 2.29, 5.66, 8.12, 1], [2.29, 2.98, 5.66, 7.14, 2], [2.98, 3.54, 5.66, 7.14, 0], [3.54, 4.09, 5.66, 7.14, 1],
  [4.09, 5.68, 5.66, 7.14, 2], [5.68, 5.92, 5.66, 7.14, 0], [5.92, 6.95, 5.66, 7.14, 1], [6.95, 8.22, 5.66, 7.14, 2],
  [8.22, 8.35, 5.66, 7.14, 0], [8.35, 9.45, 5.66, 7.14, 2], [9.45, 10.29, 5.66, 7.14, 0], [10.29, 11.04, 5.66, 7.14, 2],
  [11.04, 11.85, 5.66, 7.14, 1],
];
const PROUD = [0.08, 0.2, 0.34, 0.5];

/** Light standing in the joints: where across the front, from what height to what height. */
const SLITS: Array<[number, number, number]> = [
  [-8.42, 5.66, 14.13], [-6.16, 12.29, 14.13], [-6.9, 10.22, 11.28], [-4.85, 9.23, 11.21], [-5.78, 7.13, 9.56], [-5.74, 5.66, 7.11],
  [-3.38, 12.31, 14.13], [-1.93, 8.34, 12.32], [-0.28, 11.25, 14.18], [-2.55, 5.66, 8.08], [-0.37, 5.66, 8.45], [1.96, 11.81, 14.25],
  [1.32, 8.14, 11.89], [2.21, 5.66, 8.06], [10.18, 11.38, 14.09], [10.23, 9.16, 9.56], [11.93, 9.18, 11.5], [11.94, 5.66, 8.08],
  [8.29, 5.66, 7.1],
];

/** The mark on the sign, as three folded bands. */
const MARK: Array<Array<[number, number]>> = [
  [[5.78, 11.11], [7, 9.98], [7.76, 10.71], [7.76, 9.3], [7.46, 9.3], [7.46, 10.06], [7, 9.59], [5.78, 10.74]],
  [[5.56, 10.7], [6.91, 9.3], [6.55, 9.3], [5.56, 10.26]],
  [[5.72, 9.97], [6, 9.67], [6, 9.3], [5.72, 9.3]],
];

/** A small seeded generator, so the stone coursing is the same on every visit. */
function random(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Foliage: dusk-dark leaves lit warm from below by the uplights, with clumpy variation. */
function foliage(dark: string, lit: string, leaves?: THREE.Texture) {
  const material = new THREE.ShaderMaterial({
    side: THREE.DoubleSide, alphaToCoverage: true,
    uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, { uDark: { value: new THREE.Color(dark) }, uLit: { value: new THREE.Color(lit) }, uLeaves: { value: null }, uUseLeaves: { value: leaves ? 1 : 0 } }]),
    vertexShader: /* glsl */ `
      varying vec3 vNormal; varying vec3 vWorld; varying vec2 vUv;
      #include <fog_pars_vertex>
      void main() {
        vUv = uv;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vWorld = world.xyz; vNormal = normalize(mat3(modelMatrix) * normal);
        vec4 mvPosition = viewMatrix * world;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uDark; uniform vec3 uLit; uniform sampler2D uLeaves; uniform float uUseLeaves;
      varying vec3 vNormal; varying vec3 vWorld; varying vec2 vUv;
      #include <fog_pars_fragment>
      float hash(vec3 p) { return fract(sin(dot(p, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
      void main() {
        float leaf = 1.0;
        float cover = 1.0;
        if (uUseLeaves > 0.5) {
          vec4 sheet = texture2D(uLeaves, vUv);
          cover = smoothstep(0.25, 0.6, sheet.a);
          if (cover < 0.05) discard;
          leaf = sheet.r;
        }
        vec3 N = normalize(vNormal);
        float y = abs(vWorld.y);
        float sky = 0.35 + 0.65 * max(N.y, 0.0);
        float under = max(-N.y, 0.0) * 0.8 + max(dot(N, normalize(vec3(0.0, -0.2, 1.0))), 0.0) * 0.35;
        float speck = 0.88 + 0.24 * hash(floor(vWorld * 5.0));
        vec3 colour = (uDark * sky * speck + uLit * under * exp(-max(y - 1.2, 0.0) * 0.32) * speck) * (0.55 + 0.6 * leaf);
        gl_FragColor = vec4(colour, cover);
        #include <colorspace_fragment>
        #include <fog_fragment>
      }`,
    fog: true,
  });
  material.uniforms.uLeaves.value = leaves ?? null;
  return material;
}

/** A sheet of painted leaves with transparent gaps, for the tree crowns. */
function leafSheet(rand: () => number) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const context = canvas.getContext('2d')!;
  context.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 150; i += 1) {
    const x = 22 + rand() * 212;
    const y = 30 + rand() * 196;
    const shade = Math.floor(150 + rand() * 105);
    context.save();
    context.translate(x, y);
    context.rotate(rand() * Math.PI * 2);
    context.fillStyle = `rgb(${shade},${shade},${shade})`;
    context.beginPath();
    context.ellipse(0, 0, 7 + rand() * 6, 3 + rand() * 2.5, 0, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }
  const texture = new THREE.CanvasTexture(canvas);
  return texture;
}

/**
 * A tree crown made of many leaf cards inside an ellipsoid. Each card's
 * normal points out from the crown's centre, so light wraps the whole crown
 * like foliage rather than flat cards.
 */
function leafCrown(rand: () => number, radius: number, cards: number, squash = 0.78) {
  const position: number[] = [];
  const normal: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const quaternion = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const corner = new THREE.Vector3();
  for (let i = 0; i < cards; i += 1) {
    // Biased toward the surface of the crown, where leaves catch the light.
    const u = rand() * Math.PI * 2;
    const v = Math.acos(2 * rand() - 1);
    const r = radius * (0.55 + 0.45 * Math.cbrt(rand()));
    const centre = new THREE.Vector3(Math.sin(v) * Math.cos(u) * r, Math.cos(v) * r * squash, Math.sin(v) * Math.sin(u) * r);
    const out = centre.clone().normalize();
    const size = radius * (0.28 + rand() * 0.16);
    quaternion.setFromEuler(euler.set(rand() * Math.PI, rand() * Math.PI, rand() * Math.PI));
    const base = position.length / 3;
    for (const [cx, cy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      corner.set(cx * size / 2, cy * size / 2, 0).applyQuaternion(quaternion).add(centre);
      position.push(corner.x, corner.y, corner.z);
      normal.push(out.x, out.y, out.z);
      uv.push((cx + 1) / 2, (cy + 1) / 2);
    }
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(position, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geometry.setIndex(index);
  return geometry;
}

/** Fair-faced architectural stone, painted: a brown-grey ground, soft clouding and fine upright grain. */
function stoneFace(rand: () => number) {
  const size = 1024;
  const texture = canvasTexture(size, size, (context) => {
    context.fillStyle = '#b3a595';
    context.fillRect(0, 0, size, size);
    for (let i = 0; i < 200; i += 1) {
      const x = rand() * size;
      const y = rand() * size;
      const r = 60 + rand() * 200;
      const g = context.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rand() > 0.5 ? 'rgba(214,200,182,0.07)' : 'rgba(104,90,76,0.05)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      context.fillStyle = g;
      context.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // Upright grain, as if cut with the bed standing.
    for (let i = 0; i < 900; i += 1) {
      const x = rand() * size;
      const from = rand() * size;
      const dark = rand() > 0.45;
      context.strokeStyle = dark ? `rgba(84,70,58,${0.03 + rand() * 0.07})` : `rgba(226,212,194,${0.03 + rand() * 0.07})`;
      context.lineWidth = 0.6 + rand() * 2.4;
      context.beginPath();
      context.moveTo(x, from);
      context.lineTo(x + (rand() - 0.5) * 8, from + 120 + rand() * 500);
      context.stroke();
    }
    for (let i = 0; i < 5000; i += 1) {
      context.fillStyle = `rgba(74,62,52,${0.05 + rand() * 0.16})`;
      const r = rand() * 1.5 + 0.3;
      context.fillRect(rand() * size, rand() * size, r, r);
    }
  });
  texture.anisotropy = 8;
  return texture;
}

/** Walnut, painted: long grain running up the board. */
function woodGrain(rand: () => number) {
  return canvasTexture(128, 512, (context) => {
    context.fillStyle = '#7d6552';
    context.fillRect(0, 0, 128, 512);
    for (let i = 0; i < 130; i += 1) {
      context.strokeStyle = `rgba(${40 + rand() * 50},${22 + rand() * 26},${10 + rand() * 16},${0.12 + rand() * 0.28})`;
      context.lineWidth = 0.5 + rand() * 2;
      const x = rand() * 128;
      context.beginPath();
      context.moveTo(x, 0);
      context.bezierCurveTo(x + rand() * 8 - 4, 170, x + rand() * 8 - 4, 340, x + rand() * 6 - 3, 512);
      context.stroke();
    }
  });
}

/** Soft light or shade laid over the front as one mesh: quads whose strength runs from corner to corner. */
class Wash {
  private position: number[] = [];
  private colour: number[] = [];
  /** Strengths at bottom-left, bottom-right, top-right, top-left. */
  quad(x0: number, x1: number, y0: number, y1: number, z: number, a: [number, number, number, number], tint: [number, number, number] = [1, 1, 1]) {
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
    for (const i of [0, 1, 2, 0, 2, 3]) {
      this.position.push(corners[i][0], corners[i][1], z);
      this.colour.push(tint[0], tint[1], tint[2], a[i]);
    }
  }
  /** Fading away sideways from x0, the way light grazes a wall. */
  graze(x0: number, x1: number, y0: number, y1: number, z: number, strength: number, tint: [number, number, number]) {
    const steps = 7;
    const at = (t: number) => strength * Math.exp(-3.4 * t) * (1 - t);
    for (let i = 0; i < steps; i += 1) {
      const a = (i / steps) ** 1.6;
      const b = ((i + 1) / steps) ** 1.6;
      this.quad(x0 + (x1 - x0) * a, x0 + (x1 - x0) * b, y0, y1, z, [at(a), at(b), at(b), at(a)], tint);
    }
  }
  mesh(blending: THREE.Blending) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.colour, 4));
    return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending, fog: false, side: THREE.DoubleSide, ...DECAL }));
  }
}

/** An open, many-stemmed tree: slim trunks leaning apart, each carrying loose clouds of leaves. */
function tree(rand: () => number, height: number, spread: number, clouds: number) {
  const wood: THREE.BufferGeometry[] = [];
  const crown: THREE.BufferGeometry[] = [];
  const limb = (from: THREE.Vector3, to: THREE.Vector3, r0: number, r1: number) => {
    const along = to.clone().sub(from);
    const geometry = new THREE.CylinderGeometry(r1, r0, along.length(), 7, 1, true);
    geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.clone().normalize()));
    geometry.translate((from.x + to.x) / 2, (from.y + to.y) / 2, (from.z + to.z) / 2);
    wood.push(geometry);
  };
  const stems = 4;
  for (let s = 0; s < stems; s += 1) {
    const angle = (s / stems) * Math.PI * 2 + rand();
    const lean = spread * (0.24 + rand() * 0.16);
    const knee = new THREE.Vector3(Math.cos(angle) * lean * 0.45, height * (0.3 + rand() * 0.08), Math.sin(angle) * lean * 0.45);
    const fork = new THREE.Vector3(Math.cos(angle) * lean, height * (0.52 + rand() * 0.1), Math.sin(angle) * lean);
    const r = height * 0.013;
    limb(new THREE.Vector3(Math.cos(angle) * 0.05, 0, Math.sin(angle) * 0.05), knee, r * 1.5, r * 1.1);
    limb(knee, fork, r * 1.1, r * 0.8);
    for (let c = 0; c < clouds; c += 1) {
      const turn = angle + (rand() - 0.5) * 2.6;
      const out = spread * (0.2 + rand() * 0.34);
      const tip = new THREE.Vector3(Math.cos(turn) * out, height * (0.62 + rand() * 0.34), Math.sin(turn) * out);
      if (c < 3) limb(fork, tip, r * 0.6, r * 0.25);
      const size = spread * (0.17 + rand() * 0.09);
      const leaves = leafCrown(rand, size, 90, 0.72);
      leaves.translate(tip.x, tip.y, tip.z);
      crown.push(leaves);
    }
  }
  return { wood: mergeGeometries(wood)!, crown: mergeGeometries(crown)! };
}

export type Facade = {
  sky: THREE.Mesh;
  /** Call once per frame with the visitor's distance along the street (z). */
  update(z: number): void;
};

export function buildFacade(scene: THREE.Scene, textures: Map<string, THREE.Texture>, reflect: (object: THREE.Object3D) => THREE.Object3D): Facade {
  const rand = random(20261120);
  const add = <T extends THREE.Object3D>(object: T, x = 0, y = 0, z = 0, parent: THREE.Object3D = scene) => {
    object.position.set(x, y, z);
    parent.add(object);
    return object;
  };
  const box = (w: number, h: number, d: number, m: THREE.Material | THREE.Material[]) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
  const plane = (w: number, h: number, m: THREE.Material) => new THREE.Mesh(new THREE.PlaneGeometry(w, h), m);
  const level = (w: number, d: number, m: THREE.Material, x: number, y: number, z: number, down = false, parent: THREE.Object3D = scene) => {
    const mesh = plane(w, d, m);
    mesh.rotation.x = down ? Math.PI / 2 : -Math.PI / 2;
    return add(mesh, x, y, z, parent);
  };
  /** A box as bare geometry, in place, for merging. */
  const block = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const merged = (parts: THREE.BufferGeometry[], material: THREE.Material, parent: THREE.Object3D = scene) => {
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, material);
    parent.add(mesh);
    return mesh;
  };
  const WARM: [number, number, number] = [1, 0.6, 0.25];
  const lightLine = flat('#ffe3b6', { fog: false });

  // ------------------------------------------------------------------ sky
  const sky = new THREE.Mesh(new THREE.SphereGeometry(120, 48, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
      float fbm(vec2 p) { float v = 0.0; float a = 0.5; for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; } return v; }
      void main() {
        float h = clamp(vDir.y, -0.2, 1.0);
        vec3 zenith = vec3(0.15, 0.26, 0.48);
        vec3 mid = vec3(0.40, 0.50, 0.68);
        vec3 low = vec3(0.74, 0.68, 0.72);
        vec3 horizon = vec3(0.98, 0.73, 0.56);
        vec3 colour = mix(horizon, low, smoothstep(0.0, 0.07, h));
        colour = mix(colour, mid, smoothstep(0.07, 0.25, h));
        colour = mix(colour, zenith, smoothstep(0.25, 0.85, h));
        // Long soft clouds catching the last of the sun low down.
        vec2 q = vDir.xz / max(h + 0.12, 0.05) * vec2(0.5, 1.6);
        float cloud = smoothstep(0.52, 0.8, fbm(q * 1.4 + 3.0)) * smoothstep(0.02, 0.1, h) * (1.0 - smoothstep(0.25, 0.55, h));
        colour = mix(colour, vec3(0.98, 0.74, 0.62), cloud * 0.55);
        gl_FragColor = vec4(colour, 1.0);
        #include <colorspace_fragment>
      }`,
  }));
  sky.renderOrder = -10;
  add(sky, 0, 0, 10);

  // ----------------------------------------------------- street and plaza
  const downlightX = [-9.4, -7.2, -5, -2.4, 0, 2.4, 5, 7.2, 9.4, 11.4];
  const paveLamps: Lamp[] = [-6, -1.8, 1.8, 6].map((x) => ({ position: [x, CANOPY_Y - 0.05, 1.8], target: [x, 0, 2.6], intensity: 0.9, angle: 40, colour: '#ffd7a6' }));
  const paving = lit({
    map: textures.get('slab-14'), colour: '#d8d0c6', repeat: [30 / 1.2, 6.5 / 1.2], grout: 0.4, gloss: 1.1,
    ambient: 0.4, opacity: 0.84, lamps: paveLamps,
  });
  level(30, 6.5, paving, 0, 0, STORE_Z + 3.25).renderOrder = -1;
  // The paving catches the lit shopfront as a warm sheen.
  level(GLASS_RIGHT - GLASS_LEFT, 4.2, glow(bandTexture('rgba(255,206,146,0.4)', true, 0), 1), (GLASS_LEFT + GLASS_RIGHT) / 2, 0.004, STORE_Z + 2.1);

  const kerbStone = lit({ colour: '#4d4844', noise: 0.25, ambient: 0.42 });
  const stepStone = lit({ colour: '#5b554f', noise: 0.25, ambient: 0.5 });
  const pavement = lit({ map: textures.get('slab-14'), colour: '#c2b3a4', repeat: [80 / 1.2, 3], grout: 0.35, ambient: 0.42 });
  const asphalt = lit({ colour: '#38363a', noise: 0.45, ambient: 0.5, gloss: 0.4 });
  // Four broad steps between the planters, a line of light under every nosing.
  const RISERS = 4;
  const TREAD = 0.36;
  const STEP_HALF = 5.75;
  const stepsZ = STORE_Z + 5.6;
  const glowUnder = new Wash();
  for (let i = 0; i < RISERS; i += 1) {
    const top = -(i * DROP) / RISERS;
    const z = stepsZ + i * TREAD;
    add(plane(STEP_HALF * 2, DROP / RISERS, stepStone), 0, top - DROP / RISERS / 2, z);
    if (i < RISERS - 1) level(STEP_HALF * 2, TREAD, stepStone, 0, top - DROP / RISERS, z + TREAD / 2);
    add(box(STEP_HALF * 2 - 0.1, 0.014, 0.014, lightLine), 0, top - 0.025, z + 0.012);
    glowUnder.quad(-STEP_HALF, STEP_HALF, top - DROP / RISERS, top - 0.02, z + 0.006, [0.08, 0.08, 0.75, 0.75], WARM);
  }
  scene.add(glowUnder.mesh(THREE.AdditiveBlending));
  const stepsEnd = stepsZ + (RISERS - 1) * TREAD;
  const kerbZ = stepsEnd + 2.7;
  level(80, kerbZ - stepsEnd, pavement, 0, -DROP, (kerbZ + stepsEnd) / 2);
  for (const side of [-1, 1]) level(34, stepsEnd - stepsZ + 1.3, kerbStone, side * (STEP_HALF + 17), -DROP - 0.002, (stepsZ - 1.3 + stepsEnd) / 2);
  // The lit steps and shopfront lie on the pavement as long warm reflections.
  level(STEP_HALF * 2 + 1, 2.6, glow(bandTexture('rgba(255,196,128,0.42)', true, 0), 1), 0, -DROP + 0.004, stepsEnd + 1.3);
  add(box(80, 0.15, 0.2, kerbStone), 0, -DROP - 0.075, kerbZ + 0.1);
  level(80, 40, asphalt, 0, -DROP - 0.15, kerbZ + 20.2);
  const dash = flat('#a39d95');
  for (let x = -38; x < 40; x += 7) level(2.6, 0.1, dash, x, -DROP - 0.145, kerbZ + 5.2);

  // ------------------------------------------------------------- building
  const building = new THREE.Group();
  scene.add(building);

  const stone = lit({
    map: stoneFace(rand), colour: '#e9dac8', ambient: 0.5, gloss: 0.04,
    lamps: [
      // The last of the sky from high on the left, so each panel's edge reads.
      { position: [-46, 30, 30], target: [2, 9, 0], intensity: 0.34, angle: 50, colour: '#dcd6ea' },
      // Warm light off the top of the canopy, climbing the stone.
      { position: [-5, CANOPY_TOP + 0.05, 2.6], target: [-5, 10, 0.4], intensity: 0.2, angle: 60, colour: '#ffcf9c' },
      { position: [7, CANOPY_TOP + 0.05, 2.6], target: [7, 10, 0.4], intensity: 0.24, angle: 60, colour: '#ffcf9c' },
    ],
  });
  const FACE = 0.08; // where the recessed plane of the front begins
  const face = (proud: number) => FACE + PROUD[proud];
  const panels = PANELS.map(([x0, x1, y0, y1, proud]) => ({ x0, x1, y0, y1, z: face(proud) }));
  const parts = panels.map(({ x0, x1, y0, y1, z }) => {
    const geometry = block(x0 + 0.012, x1 - 0.012, y0 + 0.012, y1 - 0.012, FACE - 0.05, z);
    // Each panel shows its own cut of the stone, at one scale, so no two read as copies.
    const uv = geometry.attributes.uv as THREE.BufferAttribute;
    const su = Math.min(0.9, (x1 - x0) / 4.5);
    const sv = Math.min(0.9, (y1 - y0) / 4.5);
    const ou = rand() * (1 - su);
    const ov = rand() * (1 - sv);
    for (let k = 0; k < uv.count; k += 1) uv.setXY(k, ou + uv.getX(k) * su, ov + uv.getY(k) * sv);
    return geometry;
  });
  add(plane(STONE_RIGHT - SLATS[0], TOP - 0.3 - CANOPY_TOP, flat('#2c2621')), (SLATS[0] + STONE_RIGHT) / 2, (CANOPY_TOP + TOP - 0.3) / 2, FACE - 0.03, building);
  merged(parts, stone, building);

  // Shade where a panel stands proud of its neighbour: under its foot and down its sides.
  const shadeOver = new Wash();
  const near = 0.05;
  for (const upper of panels) {
    for (const lower of panels) {
      const depth = upper.z - lower.z;
      if (depth < 0.02) continue;
      const z = lower.z + 0.004;
      const a = Math.max(upper.x0, lower.x0);
      const b = Math.min(upper.x1, lower.x1);
      if (b - a > 0.03 && Math.abs(upper.y0 - lower.y1) < near) shadeOver.quad(a, b, Math.max(lower.y0, lower.y1 - depth * 1.9), lower.y1, z, [0, 0, 0.72, 0.72], [0.05, 0.035, 0.025]);
      const c = Math.max(upper.y0, lower.y0);
      const d = Math.min(upper.y1, lower.y1);
      if (d - c > 0.03 && Math.abs(upper.x1 - lower.x0) < near) shadeOver.quad(lower.x0, Math.min(lower.x1, lower.x0 + depth * 0.95), c, d, z, [0.6, 0, 0, 0.6], [0.05, 0.035, 0.025]);
      if (d - c > 0.03 && Math.abs(upper.x0 - lower.x1) < near) shadeOver.quad(Math.max(lower.x0, lower.x1 - depth * 0.5), lower.x1, c, d, z, [0, 0.36, 0.36, 0], [0.05, 0.035, 0.025]);
    }
  }
  building.add(shadeOver.mesh(THREE.NormalBlending));

  // The light in the joints: a bright core tucked behind one panel, washing across the next.
  const lightOver = new Wash();
  const cores: THREE.BufferGeometry[] = [];
  for (const [x, y0, y1] of SLITS) {
    const beside = panels.filter((panel) => panel.x0 <= x + 0.14 && panel.x1 > x + 0.14 && panel.y0 < y1 - 0.05 && panel.y1 > y0 + 0.05);
    for (const panel of beside.length ? beside : [{ x1: x + 0.6, y0, y1, z: face(0) }]) {
      const a = Math.max(y0, panel.y0);
      const b = Math.min(y1, panel.y1);
      cores.push(block(x - 0.035, x + 0.035, a + 0.02, b - 0.02, panel.z - 0.02, panel.z + 0.025));
      lightOver.graze(x, Math.min(panel.x1, x + 1.05), a, b, panel.z + 0.008, 0.72, WARM);
    }
    const before = panels.find((panel) => panel.x1 >= x - 0.1 && panel.x0 < x - 0.1 && panel.y0 < (y0 + y1) / 2 && panel.y1 > (y0 + y1) / 2);
    if (before) lightOver.graze(x, x - 0.22, y0, y1, before.z + 0.008, 0.4, WARM);
  }
  merged(cores, flat('#ffe4b0', { fog: false }), building);

  // The timber bay: upright walnut battens over a dark backing, warmed from both edges.
  const wood = woodGrain(rand);
  const timber = lit({ map: wood, colour: '#c4a78e', ambient: 0.52, lamps: [{ position: [-9.6, CANOPY_TOP, 1.6], target: [-9.6, 11, 0.3], intensity: 0.35, angle: 34, colour: '#ffcf96' }] });
  const battens: THREE.BufferGeometry[] = [];
  for (let x = SLATS[0] + 0.06; x < SLATS[1] - 0.05; x += 0.118) battens.push(block(x, x + 0.062, CANOPY_TOP, TOP - 0.05, 0.12, 0.3));
  add(plane(SLATS[1] - SLATS[0], TOP - 0.1 - CANOPY_TOP, flat('#17100c')), (SLATS[0] + SLATS[1]) / 2, (TOP - 0.1 + CANOPY_TOP) / 2, 0.1, building);
  merged(battens, timber, building);
  lightOver.graze(SLATS[0], SLATS[0] + 0.9, CANOPY_TOP, 13.2, 0.31, 0.75, WARM);
  lightOver.graze(SLATS[1], SLATS[1] - 0.5, CANOPY_TOP, TOP - 0.1, 0.31, 0.45, WARM);

  // The pylon: dark stone carrying the departments, a line of light down its inner edge.
  const pylonTop = 13.2;
  const pylonFace = 0.62;
  const pylon = lit({ map: textures.get('slab-02'), colour: '#c9b8aa', ambient: 0.4, gloss: 0.1 });
  add(box(PYLON[1] - PYLON[0], pylonTop + DROP, 1.3, pylon), (PYLON[0] + PYLON[1]) / 2, (pylonTop - DROP) / 2, pylonFace - 0.65, building);
  add(box(0.05, pylonTop - 0.1, 0.05, lightLine), PYLON[1] + 0.05, pylonTop / 2, 0.42, building);
  const labels = canvasTexture(512, 1536, (context) => {
    context.clearRect(0, 0, 512, 1536);
    context.textBaseline = 'middle';
    context.font = '600 62px "Manrope Variable", Manrope, sans-serif';
    const words: Array<[string, number]> = [['VITRIFIED', 60], ['TILES', 150], ['PORCELAIN', 420], ['TILES', 510], ['SLABS', 790], ['MOSAICS', 1070], ['STONE', 1350]];
    context.fillStyle = 'rgba(255,238,214,0.95)';
    for (const [text, y] of words) {
      let x = 20;
      for (const ch of text) { context.fillText(ch, x, y); x += context.measureText(ch).width + 9; }
    }
    context.fillStyle = 'rgba(255,226,186,0.5)';
    for (const y of [285, 650, 930, 1210]) context.fillRect(150, y, 70, 5);
  });
  labels.anisotropy = 8;
  add(plane(1.66, 4.98, new THREE.MeshBasicMaterial({ map: labels, transparent: true, depthWrite: false, fog: false, ...DECAL })), (PYLON[0] + PYLON[1]) / 2 + 0.08, 7.3, pylonFace + 0.004, building);

  // The sign: solid lit letters stood off the stone, their light spilling softly behind them.
  const signFace = face(2);
  const cream = new THREE.MeshBasicMaterial({ color: '#fff1d8', fog: false, toneMapped: false });
  for (const points of MARK) {
    const shape = new THREE.Shape(points.map(([x, y]) => new THREE.Vector2(x, y)));
    const mark = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.05, bevelEnabled: false }), [cream, flat('#c99a5c')]);
    add(mark, 0, 0, signFace + 0.05, building);
  }
  const lettering = (text: string, weight: number, spacing: number, width: number, height: number) => {
    const texture = canvasTexture(2048, 256, (context) => {
      context.clearRect(0, 0, 2048, 256);
      // Set to fill the board exactly, whatever font the device ends up with.
      context.textBaseline = 'alphabetic';
      const measure = (size: number) => { context.font = `${weight} ${size}px "Manrope Variable", Manrope, sans-serif`; return [...text].reduce((sum, ch) => sum + context.measureText(ch).width, 0) + spacing * size * (text.length - 1); };
      const size = 100 * (2028 / measure(100));
      measure(size);
      const cap = context.measureText('M').actualBoundingBoxAscent;
      context.fillStyle = '#fff';
      context.save();
      context.scale(1, 236 / cap);
      let x = 10;
      for (const ch of text) { context.fillText(ch, x, (246 * cap) / 236); x += context.measureText(ch).width + spacing * size; }
      context.restore();
    });
    texture.anisotropy = 8;
    const material = new THREE.MeshBasicMaterial({ map: texture, color: '#fff1d8', transparent: true, depthWrite: false, fog: false, toneMapped: false, ...DECAL });
    return plane(width, height, material);
  };
  const signX = 7.12;
  add(lettering('MARBLE PARK', 700, 0.13, 8.25, 0.8), signX, 8.47, signFace + 0.07, building).renderOrder = 2;
  add(lettering('TILES  |  STONE  |  SURFACES', 600, 0.16, 7.5, 0.33), signX, 7.54, signFace + 0.05, building).renderOrder = 2;
  const spill = glowTexture('rgba(255,186,112,0.5)', 'rgba(255,186,112,0)');
  add(plane(10.6, 2.6, glow(spill, 0.5)), signX, 8.35, signFace + 0.012, building);
  add(plane(3.6, 3.2, glow(spill, 0.5)), 6.85, 10.55, signFace + 0.012, building);
  building.add(lightOver.mesh(THREE.AdditiveBlending));

  // ------------------------------------------------------- canopy & glass
  const canopyFront = 2.95;
  const canopyLeft = -10.5;
  const canopyRight = STONE_RIGHT + 0.35;
  const metalDark = flat('#241f1b');
  add(box(canopyRight - canopyLeft, CANOPY_TOP - CANOPY_Y, canopyFront + 0.1, metalDark), (canopyLeft + canopyRight) / 2, (CANOPY_Y + CANOPY_TOP) / 2, canopyFront / 2 - 0.05, building);
  const soffit = lit({ map: wood, colour: '#d8b494', repeat: [(canopyRight - canopyLeft) / 0.3, 1], grout: 0.8, ambient: 0.62 });
  const soffitMesh = level(canopyRight - canopyLeft - 0.1, canopyFront, soffit, (canopyLeft + canopyRight) / 2, CANOPY_Y - 0.004, canopyFront / 2, true, building);
  soffitMesh.renderOrder = 0;
  const lens = flat('#fff2da', { fog: false });
  const lenses: THREE.BufferGeometry[] = [];
  const pool = glowTexture('rgba(255,212,160,0.36)', 'rgba(255,212,160,0)');
  const halo = glowTexture('rgba(255,214,160,0.75)', 'rgba(255,214,160,0)');
  for (const x of downlightX) {
    lenses.push(new THREE.CircleGeometry(0.07, 20).rotateX(Math.PI / 2).translate(x, CANOPY_Y - 0.012, 1.7));
    level(0.9, 0.9, glow(halo, 0.8), x, CANOPY_Y - 0.01, 1.7, true, building);
    level(2.4, 2.8, glow(pool, 0.8), x, 0.006, 1.9);
  }
  merged(lenses, lens, building);

  // Either side of the glass: a dark stone pier, then timber battens returning to the shopfront.
  const pier = lit({ map: textures.get('slab-02'), colour: '#b5a598', ambient: 0.42, lamps: paveLamps });
  const infill = [[PYLON[1], -9.75, -9.7, GLASS_LEFT], [11, STONE_RIGHT, GLASS_RIGHT, 10.95]];
  const sideBattens: THREE.BufferGeometry[] = [];
  for (const [p0, p1, b0, b1] of infill) {
    add(box(p1 - p0, CANOPY_Y, 0.9, pier), (p0 + p1) / 2, CANOPY_Y / 2, 0.05, building);
    add(plane(b1 - b0, CANOPY_Y, flat('#17100c')), (b0 + b1) / 2, CANOPY_Y / 2, 0.02, building);
    for (let x = b0 + 0.04; x < b1 - 0.05; x += 0.118) sideBattens.push(block(x, x + 0.062, 0, CANOPY_Y, 0.03, 0.2));
  }
  merged(sideBattens, lit({ map: wood, colour: '#c9a98f', ambient: 0.55, lamps: [-9.1, 10.2].map((x) => ({ position: [x, CANOPY_Y - 0.05, 1.5], target: [x, 1.6, 0.2], intensity: 0.7, angle: 40, colour: '#ffd3a0' })) }), building);

  // The shopfront: sheets of clear glass butted edge to edge, two dark columns, and the doors between them.
  const frame = flat('#1d1914');
  const glassSky = canvasTexture(4, 128, (context) => {
    const gradient = context.createLinearGradient(0, 0, 0, 128);
    gradient.addColorStop(0, 'rgba(150,170,205,0.16)');
    gradient.addColorStop(0.45, 'rgba(150,170,205,0.04)');
    gradient.addColorStop(1, 'rgba(150,170,205,0.02)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 4, 128);
  });
  const glass = new THREE.MeshBasicMaterial({ map: glassSky, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide });
  const store = new THREE.Group();
  scene.add(store);
  const COLUMN = 3.15;
  const JAMB = 2.46;
  const framing: THREE.BufferGeometry[] = [];
  for (const side of [-1, 1]) {
    framing.push(block(side * COLUMN - 0.13, side * COLUMN + 0.13, 0, CANOPY_Y, -0.13, 0.13));
    framing.push(block(side * JAMB - 0.035, side * JAMB + 0.035, 0, CANOPY_Y, -0.07, 0.07));
    add(plane(COLUMN - JAMB, CANOPY_Y, glass), side * (COLUMN + JAMB) / 2, CANOPY_Y / 2, STORE_Z, store);
  }
  for (const [a, b, joints] of [[GLASS_LEFT, -COLUMN, [-6.95, -5.15]], [COLUMN, GLASS_RIGHT, [5.4, 7.4]]] as const) {
    add(plane(b - a, CANOPY_Y, glass), (a + b) / 2, CANOPY_Y / 2, STORE_Z, store);
    for (const x of joints) framing.push(block(x - 0.009, x + 0.009, 0, CANOPY_Y, -0.012, 0.012));
    framing.push(block(a, b, 0, 0.05, -0.05, 0.05), block(a, b, CANOPY_Y - 0.07, CANOPY_Y, -0.05, 0.05));
  }
  merged(framing, frame, store);
  const doors: Array<{ leaf: THREE.Object3D; side: number }> = [];
  for (const side of [-1, 1]) {
    const leaf = new THREE.Group();
    const w = JAMB - 0.04;
    const h = CANOPY_Y - 0.04;
    add(plane(w, h, glass), 0, h / 2, 0, leaf);
    merged([
      block(-w / 2, w / 2, 0.01, 0.09, -0.025, 0.025), block(-w / 2, w / 2, h - 0.06, h, -0.025, 0.025),
      block(-w / 2, -w / 2 + 0.018, 0, h, -0.02, 0.02), block(w / 2 - 0.018, w / 2, 0, h, -0.02, 0.02),
    ], frame, leaf);
    merged([block(-side * (w / 2 - 0.12) - 0.016, -side * (w / 2 - 0.12) + 0.016, 0.55, 2.35, 0.05, 0.085)], flat('#15110e'), leaf);
    add(leaf, side * (w / 2 + 0.01), 0, STORE_Z - 0.09);
    doors.push({ leaf, side });
  }

  // ----------------------------------------------------------------- lobby
  // What the street sees through the glass: a warm double-height showroom.
  const lobby = new THREE.Group();
  scene.add(lobby);
  const lobbyLamps = (xs: number[], intensity = 1.1): Lamp[] => xs.map((x) => ({ position: [x, CANOPY_Y - 0.1, -1.2], target: [x, 1.6, LOBBY_BACK], intensity, angle: 38, colour: '#ffd6a0' }));
  const mid = (GLASS_LEFT + GLASS_RIGHT) / 2;
  const width = GLASS_RIGHT - GLASS_LEFT;
  const floor = lit({ map: textures.get('slab-06'), colour: '#f0dcc0', repeat: [width / 1.2, 3 / 2.4], book: true, grout: 0.3, gloss: 1.3, ambient: 0.74, opacity: 0.86 });
  level(width, -LOBBY_BACK, floor, mid, 0, LOBBY_BACK / 2).renderOrder = -1;
  level(width, -LOBBY_BACK, flat('#cdb491'), mid, CANOPY_Y, LOBBY_BACK / 2, true, lobby);
  // Left of the gallery: the arched wall, with full slabs standing in a slim dark rack before it.
  const archWall = lit({ colour: '#d8c3a4', noise: 0.1, ambient: 0.62, relief: { kind: 'arch', size: [0.4, CANOPY_Y / 5], depth: 0.02 }, lamps: lobbyLamps([-7.4, -5.6, -4.2], 0.7) });
  add(plane(-3.6 - GLASS_LEFT, CANOPY_Y, archWall), (GLASS_LEFT - 3.6) / 2, CANOPY_Y / 2, LOBBY_BACK, lobby);
  const rack: THREE.BufferGeometry[] = [];
  const rackX = [-7.75, -6.55, -5.35, -4.25];
  rack.push(block(rackX[0] - 0.05, rackX[3] + 0.05, 0.02, 0.12, -2.62, -2.3), block(rackX[0] - 0.05, rackX[3] + 0.05, 2.9, 2.97, -2.62, -2.3));
  for (const x of rackX) rack.push(block(x - 0.03, x + 0.03, 0.1, 2.95, -2.6, -2.32));
  merged(rack, frame, lobby);
  ['slab-03', 'slab-07', 'slab-09'].forEach((id, i) => {
    const x = (rackX[i] + rackX[i + 1]) / 2;
    const w = rackX[i + 1] - rackX[i] - 0.1;
    add(plane(w, 2.72, lit({ map: textures.get(id), ambient: 0.8, gloss: 0.8, lamps: lobbyLamps([x], 0.6) })), x, 1.5, -2.44, lobby);
  });
  level(4, 1.4, glow(pool, 1), -6, 0.012, -2.2, false, lobby);
  // Right of the gallery: the reception, a dark stone panel edged with light behind the desk.
  const pale = lit({ colour: '#dcc8aa', noise: 0.08, ambient: 0.66, lamps: lobbyLamps([4.6, 6.4, 8.6], 0.7) });
  add(plane(GLASS_RIGHT - 3.6, CANOPY_Y, pale), (GLASS_RIGHT + 3.6) / 2, CANOPY_Y / 2, LOBBY_BACK, lobby);
  const receptionX = 5.55;
  add(plane(3.5, 4, glow(glowTexture('rgba(255,204,140,0.9)', 'rgba(255,204,140,0)'), 1)), receptionX, 2.35, LOBBY_BACK + 0.02, lobby);
  add(box(2.5, 2.7, 0.08, lit({ map: textures.get('slab-02'), colour: '#e6d4c4', ambient: 0.6, gloss: 0.6, lamps: lobbyLamps([receptionX], 0.8) })), receptionX, 2.4, LOBBY_BACK + 0.12, lobby);
  const deskZ = -1.5;
  add(box(1.35, 1.05, 0.7, lit({ map: textures.get('slab-14'), colour: '#e8dccb', ambient: 0.85 })), receptionX - 0.72, 0.525, deskZ, lobby);
  add(box(1.35, 1.05, 0.7, lit({ map: textures.get('slab-02'), colour: '#d8c6b6', ambient: 0.62 })), receptionX + 0.63, 0.525, deskZ, lobby);
  // Three rings of light over the desk.
  const ringLight = flat('#fff2d8', { fog: false });
  const rings: THREE.BufferGeometry[] = [];
  for (const [rx, ry, r] of [[-0.45, 3.45, 0.5], [0.4, 3.25, 0.62], [0.95, 3.6, 0.38]]) {
    rings.push(new THREE.TorusGeometry(r, 0.022, 10, 72).rotateX(Math.PI / 2).translate(receptionX + rx, ry, deskZ));
    add(box(0.006, CANOPY_Y - ry, 0.006, metalDark), receptionX + rx, (CANOPY_Y + ry) / 2, deskZ, lobby);
  }
  merged(rings, ringLight, lobby);
  add(plane(3.4, 2, glow(halo, 0.5)), receptionX + 0.2, 3.4, deskZ + 0.02, lobby);
  // A line of tall sample panels turned to the visitor, and the showroom's line on the wall beyond.
  ['slab-02', 'slab-05', 'slab-08', 'slab-11'].forEach((id, i) => {
    const panel = add(plane(0.52, 2.7, lit({ map: textures.get(id), ambient: 0.78, gloss: 0.4 })), 7.35 + i * 0.36, 1.5, -2.7 + i * 0.5, lobby);
    panel.rotation.y = -0.75;
  });
  const words = canvasTexture(512, 512, (context) => {
    context.clearRect(0, 0, 512, 512);
    context.fillStyle = 'rgba(74,54,38,0.92)';
    context.font = '600 74px "Manrope Variable", Manrope, sans-serif';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    ['BIG IDEAS', 'IN', 'TILES'].forEach((line, i) => context.fillText(line, 256, 130 + i * 126));
  });
  const endWall = lit({ colour: '#dcc6a6', noise: 0.08, ambient: 0.68, lamps: lobbyLamps([9], 0.6) });
  add(plane(1.5, CANOPY_Y, endWall), GLASS_RIGHT - 0.75, CANOPY_Y / 2, -0.75, lobby);
  add(plane(1.25, 1.25, new THREE.MeshBasicMaterial({ map: words, transparent: true, depthWrite: false, ...DECAL })), GLASS_RIGHT - 0.75, 2.75, -0.74, lobby);
  const sideWall = lit({ colour: '#cfb898', noise: 0.08, ambient: 0.6 });
  for (const [x, facing] of [[GLASS_LEFT, 1], [GLASS_RIGHT, -1]] as const) {
    const wall = plane(-LOBBY_BACK, CANOPY_Y, sideWall);
    wall.rotation.y = facing * Math.PI / 2;
    add(wall, x, CANOPY_Y / 2, LOBBY_BACK / 2, lobby);
  }
  // Track lighting on the ceiling, clear of the way through.
  const track: THREE.BufferGeometry[] = [];
  const spots: THREE.BufferGeometry[] = [];
  for (const [a, b] of [[GLASS_LEFT + 0.6, -3.9], [3.9, GLASS_RIGHT - 0.6]]) {
    track.push(block(a, b, CANOPY_Y - 0.14, CANOPY_Y - 0.1, -1.32, -1.28));
    for (let x = a + 0.3; x < b; x += 0.75) {
      track.push(new THREE.CylinderGeometry(0.045, 0.045, 0.17, 12).rotateX(0.5).translate(x, CANOPY_Y - 0.24, -1.33));
      spots.push(new THREE.CircleGeometry(0.036, 12).rotateX(Math.PI / 2 + 0.5).translate(x, CANOPY_Y - 0.318, -1.376));
    }
  }
  merged(track, flat('#1c1a18'), lobby);
  merged(spots, lens, lobby);

  // ------------------------------------------------- planters, trees, lights
  const planterStone = lit({ colour: '#38332f', noise: 0.3, ambient: 0.5 });
  const sheet = leafSheet(rand);
  const leaves = foliage('#33492a', '#d8b468', sheet);
  const shrubLeaves = foliage('#2f4a28', '#c2a65e', sheet);
  const greenery = new THREE.Group();
  scene.add(greenery);
  const trunkWood: THREE.BufferGeometry[] = [];
  const crowns: THREE.BufferGeometry[] = [];
  const hedges: THREE.BufferGeometry[] = [];
  const plant = (x: number, y: number, z: number, height: number, spread: number, clouds: number) => {
    const { wood: stems, crown } = tree(rand, height, spread, clouds);
    trunkWood.push(stems.translate(x, y, z));
    crowns.push(crown.translate(x, y, z));
  };
  const planterZ = STORE_Z + 5.35;
  const planterTop = 0.24;
  const uplight = glowTexture('rgba(255,196,120,0.55)', 'rgba(255,196,120,0)');
  for (const side of [-1, 1]) {
    for (const [a, b] of [[STEP_HALF + 0.05, 13.1], [14.7, 24]]) {
      const x0 = side > 0 ? a : -b;
      const x1 = side > 0 ? b : -a;
      add(box(x1 - x0, planterTop + DROP, 2.7, planterStone), (x0 + x1) / 2, (planterTop - DROP) / 2, planterZ, greenery);
      level(x1 - x0 - 0.2, 2.5, flat('#1b2216'), (x0 + x1) / 2, planterTop + 0.004, planterZ, false, greenery);
      // A low clipped edge along the front, looser planting behind it.
      for (let x = x0 + 0.25; x < x1; x += 0.42) hedges.push(leafCrown(rand, 0.3, 46, 0.62).translate(x, planterTop + 0.13, planterZ + 0.95 + rand() * 0.12));
      for (let x = x0 + 0.5; x < x1 - 0.3; x += 0.95) hedges.push(leafCrown(rand, 0.36 + rand() * 0.2, 70, 0.8).translate(x, planterTop + 0.32, planterZ + rand() * 0.5));
    }
    // A cylinder bollard with a slot of light, where each planter ends.
    const bx = side * 13.9;
    const bollard = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 2.4, 32), lit({ colour: '#7b5d43', ambient: 0.5, lamps: paveLamps }));
    add(bollard, bx, 1.2 - DROP, planterZ + 0.95, greenery);
    add(box(0.07, 2.2, 0.03, lightLine), bx, 1.2 - DROP, planterZ + 0.95 + 0.235, greenery);
    add(plane(0.9, 2.7, glow(glowTexture('rgba(255,196,120,0.7)', 'rgba(255,196,120,0)'), 0.8)), bx, 1.2 - DROP, planterZ + 0.95 + 0.26, greenery);
    level(2.4, 3, glow(uplight, 0.8), bx, -DROP + 0.006, stepsEnd + 1.2);
  }
  plant(-11.1, planterTop, planterZ - 0.2, 4.1, 3.5, 7);
  plant(-8, planterTop, planterZ, 2.3, 2.1, 5);
  plant(9.6, planterTop, planterZ, 2.2, 2.4, 5);
  plant(-16.4, planterTop, planterZ - 0.6, 6.2, 5, 8);
  plant(15.8, planterTop, planterZ - 0.4, 5, 4.4, 8);
  for (const [x, size] of [[-11.1, 3], [-8, 2], [9.6, 2.2], [-16.4, 3.6], [15.8, 3.4]]) level(size, size * 0.7, glow(uplight, 1), x, planterTop + 0.02, planterZ, false, greenery);
  merged(trunkWood, lit({ colour: '#6e553c', ambient: 0.5 }), greenery);
  merged(crowns, leaves, greenery);
  merged(hedges, shrubLeaves, greenery);
  // Beyond the plot: a dark line of garden, so the building does not stand on the horizon.
  const treeline = canvasTexture(2048, 128, (context) => {
    context.clearRect(0, 0, 2048, 128);
    for (let i = 0; i < 9000; i += 1) {
      const x = rand() * 2048;
      const top = 44 + 16 * Math.sin(x * 0.011) + 10 * Math.sin(x * 0.037 + 2) + 5 * Math.sin(x * 0.13);
      const y = top + rand() ** 1.6 * (128 - top);
      const g = 24 + rand() * 22 + (y > 90 ? 6 : 0);
      context.fillStyle = `rgb(${Math.round(g * 0.95)},${Math.round(g)},${Math.round(g * 0.78)})`;
      context.beginPath();
      context.ellipse(x, y, 1 + rand() * 2.4, 1 + rand() * 1.6, rand() * 3, 0, Math.PI * 2);
      context.fill();
    }
    context.fillStyle = '#1c2119';
    context.fillRect(0, 84, 2048, 44);
  });
  const garden = new THREE.MeshBasicMaterial({ map: treeline, transparent: true, alphaTest: 0.4, fog: false });
  for (const side of [-1, 1]) add(plane(40, 3.6, garden), side * 32.5, 1.05, -4, greenery);

  // The plaza's polish carries the front upside down.
  for (const object of [building, store, lobby]) reflect(object);
  const doorImages = doors.map(({ leaf }) => reflect(leaf));

  return {
    sky,
    update(z: number) {
      // The doors slide apart as the visitor reaches the steps.
      const open = Math.min(1, Math.max(0, (10 - z) / 5.5));
      const eased = open * open * (3 - 2 * open);
      doors.forEach(({ leaf, side }, i) => {
        leaf.position.x = side * (JAMB / 2 - 0.01 + eased * (JAMB - 0.2));
        doorImages[i].position.x = leaf.position.x;
      });
    },
  };
}
