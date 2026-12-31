// Rooms modelled in Blender (see blender/). Each comes as geometry, a picture of
// the light falling on every surface, and a view all round it for reflections.
// Nothing is lit while the page runs, so a room can have soft shadows from forty
// lamps and still cost less to draw than one real light.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const RANGE = 6; // as in blender/common.py

export type Look = {
  colour?: string;
  map?: THREE.Texture;
  rough?: number;
  metal?: number;
  /** Shines by itself, this bright. */
  glow?: number;
  /** See-through, this solid. */
  glass?: number;
  /** Strength of its reflections, 1 being true to the room. */
  shine?: number;
};

export type Room = {
  group: THREE.Group;
  points: Record<string, THREE.Vector3>;
  textures: THREE.Texture[];
  setLevel(level: number): void;
};

export type RoomSpec = {
  name: string;
  /** Where the room's own origin stands (the middle of its way in), facing -z. */
  origin: THREE.Vector3;
  /** Its inside, in its own space: half width, height, length. */
  size: [number, number, number];
  /** Where the all-round view was taken, in its own space (x, height, distance in). */
  eye: [number, number, number];
  exposure: number;
  looks: Record<string, Look>;
};

/** The all-round picture is stored square-rooted in eight bits; open it out to real brightness. */
function unpack(image: CanvasImageSource & { width: number; height: number }) {
  const canvas = document.createElement('canvas');
  const { width, height } = image;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  const from = context.getImageData(0, 0, width, height).data;
  const to = new Uint16Array(width * height * 4);
  const value = Array.from({ length: 256 }, (_, i) => THREE.DataUtils.toHalfFloat((i / 255) ** 2 * RANGE));
  const one = THREE.DataUtils.toHalfFloat(1);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const a = (y * width + x) * 4;
      const b = ((height - 1 - y) * width + x) * 4;
      to[b] = value[from[a]];
      to[b + 1] = value[from[a + 1]];
      to[b + 2] = value[from[a + 2]];
      to[b + 3] = one;
    }
  }
  const texture = new THREE.DataTexture(to, width, height, THREE.RGBAFormat, THREE.HalfFloatType);
  texture.mapping = THREE.EquirectangularReflectionMapping;
  texture.colorSpace = THREE.LinearSRGBColorSpace;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

const LIGHT_BEGIN = /* glsl */ `
  vec3 geometryPosition = - vViewPosition;
  vec3 geometryNormal = normal;
  vec3 geometryViewDir = normalize( vViewPosition );
  vec3 geometryClearcoatNormal = vec3( 0.0 );
  vec3 radiance = vec3( 0.0 );
  vec3 clearcoatRadiance = vec3( 0.0 );
`;
const LIGHT_MAPS = /* glsl */ `
  // The light worked out in Blender, for this very spot.
  vec3 stored = texture2D( uLight, vLightUv ).rgb;
  vec3 arriving = mix( vec3( 0.55 ), stored * stored * ${RANGE.toFixed(1)}, uHasLight );
  // A little more contrast than the straight sum: eight bits and a bright screen flatten soft shadows.
  arriving *= mix( 1.0, pow( max( dot( arriving, vec3( 0.3333 ) ), 0.004 ) / 0.42, 0.22 ), uHasLight );
  vec3 irradiance = arriving * PI * uGain;
  // What it mirrors: the room's own walls, found where the reflected ray meets them.
  vec3 ray = reflect( - geometryViewDir, geometryNormal );
  ray = normalize( mix( ray, geometryNormal, material.roughness * material.roughness ) );
  ray = inverseTransformDirection( ray, viewMatrix );
  vec3 reach = max( ( uBoxMax - vRoom ) / ray, ( uBoxMin - vRoom ) / ray );
  float hit = max( 0.0, min( min( reach.x, reach.y ), reach.z ) );
  vec3 toward = vRoom + ray * hit - uEye;
  radiance = textureCubeUV( envMap, toward, material.roughness ).rgb * uGain * uShine;
  // Corners that light does not reach do not shine either.
  radiance *= mix( 1.0, clamp( dot( arriving, vec3( 0.3333 ) ) * 2.6 + 0.08, 0.0, 1.0 ), uHasLight );
`;
const LIGHT_END = /* glsl */ `
  RE_IndirectSpecular( radiance, irradiance, clearcoatRadiance, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
`;

export type Downloaded = { model: THREE.Group; light: THREE.Texture; around: HTMLImageElement; points: Record<string, [number, number, number]> };

/** A dropped connection is given a second chance before the room is given up. */
const twice = <T>(ask: () => Promise<T>) => ask().catch(() => new Promise<void>((done) => { window.setTimeout(done, 1200); }).then(ask));

export async function fetchRoom(name: string, manager: THREE.LoadingManager): Promise<Downloaded> {
  // Their names never change, so the build's fingerprint goes along: new code never meets an old room.
  const file = (end: string) => `/rooms/${name}${end}?v=${__ROOMS__}`;
  const textures = new THREE.TextureLoader(manager);
  const small = Math.min(window.screen.width, window.screen.height) < 700 || window.matchMedia('(hover: none)').matches;
  const [model, light, around, points] = await Promise.all([
    twice(() => new GLTFLoader(manager).loadAsync(file('.glb'))),
    twice(() => textures.loadAsync(file(`-light${small ? '-small' : ''}.webp`))),
    twice(() => textures.loadAsync(file('-around.webp'))),
    twice(() => fetch(file('-points.json')).then((reply) => { if (!reply.ok) throw new Error(reply.statusText); return reply.json() as Promise<Downloaded['points']>; })),
  ]);
  return { model: model.scene, light, around: around.image as HTMLImageElement, points };
}

export function dressRoom({ model, light, around, points }: Downloaded, spec: RoomSpec, renderer: THREE.WebGLRenderer): Room {
  light.flipY = false;
  light.colorSpace = THREE.NoColorSpace;
  light.generateMipmaps = false;
  light.minFilter = THREE.LinearFilter;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const view = unpack(around);
  const environment = pmrem.fromEquirectangular(view).texture;
  view.dispose();
  pmrem.dispose();

  const [half, height, length] = spec.size;
  const gain = { value: spec.exposure };
  const { origin } = spec;
  const shared = {
    uLight: { value: light }, uGain: gain,
    uBoxMin: { value: new THREE.Vector3(origin.x - half, origin.y, origin.z - length) },
    uBoxMax: { value: new THREE.Vector3(origin.x + half, origin.y + height, origin.z) },
    uEye: { value: new THREE.Vector3(origin.x + spec.eye[0], origin.y + spec.eye[1], origin.z - spec.eye[2]) },
  };
  const glows: Array<{ material: THREE.MeshBasicMaterial; colour: THREE.Color }> = [];

  const dress = (name: string): THREE.Material => {
    const look = spec.looks[name];
    if (!look) throw new Error(`${spec.name}: no look for ${name}`);
    if (look.glow !== undefined) {
      const colour = new THREE.Color(look.colour ?? '#ffffff').multiplyScalar(look.glow);
      const material = new THREE.MeshBasicMaterial({ color: colour.clone(), map: look.map ?? null, fog: false });
      glows.push({ material, colour });
      return material;
    }
    const material = new THREE.MeshStandardMaterial({
      color: look.colour ?? '#ffffff', map: look.map ?? null, roughness: look.rough ?? 0.5, metalness: look.metal ?? 0, envMap: environment, fog: false,
      ...(look.glass !== undefined ? { transparent: true, opacity: look.glass, depthWrite: false, side: THREE.DoubleSide } : {}),
    });
    const own = { uHasLight: { value: look.glass !== undefined ? 0 : 1 }, uShine: { value: look.shine ?? 1 } };
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, shared, own);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n#ifndef USE_UV1\nattribute vec2 uv1;\n#endif\nvarying vec2 vLightUv; varying vec3 vRoom;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvLightUv = uv1; vRoom = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uLight; uniform float uGain, uHasLight, uShine; uniform vec3 uBoxMin, uBoxMax, uEye; varying vec2 vLightUv; varying vec3 vRoom;')
        .replace('#include <lights_fragment_begin>', LIGHT_BEGIN)
        .replace('#include <lights_fragment_maps>', LIGHT_MAPS)
        .replace('#include <lights_fragment_end>', LIGHT_END);
    };
    material.customProgramCacheKey = () => 'room';
    return material;
  };

  const group = new THREE.Group();
  group.position.copy(origin);
  const materials = new Map<string, THREE.Material>();
  model.updateMatrixWorld(true);
  model.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const name = (mesh.material as THREE.Material).name;
    if (!materials.has(name)) materials.set(name, dress(name));
    const piece = new THREE.Mesh(mesh.geometry, materials.get(name)!);
    piece.applyMatrix4(mesh.matrixWorld);
    if (spec.looks[name].glass !== undefined) piece.renderOrder = 3;
    group.add(piece);
  });
  return {
    group,
    textures: [light, ...new Set(Object.values(spec.looks).flatMap((look) => (look.map ? [look.map] : [])))],
    // Blender's x, y (inward), z (up) to the page's x, up, z.
    points: Object.fromEntries(Object.entries(points).map(([name, [x, y, z]]) => [name, new THREE.Vector3(origin.x + x, origin.y + z, origin.z - y)])),
    setLevel(level) {
      gain.value = spec.exposure * level;
      for (const { material, colour } of glows) material.color.copy(colour).multiplyScalar(level);
    },
  };
}
