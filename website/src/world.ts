// The showroom itself: one continuous space the camera walks through as the
// page scrolls. Stone surfaces are the catalogue's own slab photographs; the
// bath products are real 3D models built to catalogue dimensions, fitted where
// they would be installed, with the water running.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import media from './media.json';
import { lit, setLevel, type Lamp } from './lit';
import { buildFacade, type Facade } from './facade';
import { CEILING, CORRIDOR_STRIP, ENTRY, FEATURE, FINALE, FORM, HALF, KITCHEN, KITCHEN_END, mix, RAIN, smooth, TIMELINE, VANITY, Walk, WING_END } from './walk';
import { bandTexture, canvasTexture, flat, glow, glowTexture, shade } from './kit';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { flame } from './flame';
import { buildSign, type Sign } from './logo';
import { dressRoom, fetchRoom, type Downloaded, type Look, type Room as Built } from './room';
import { armShower, basin, ceilingPanel, closet, controlPlate, flushPlate, handShower, metal, mixer, pedestal, wallSpout, type BasinSpec, type ClosetSpec, type PedestalKind } from './models';
import { FINE_RAIN, NEEDLE, SOFT_DROPS, handSpray, rainShower, stream, waterfall, type Water } from './water';

type MediaItem = {
  id: string; role: string; sku: string; title: string; brand: string; meta: string; file: string; aspect: number;
  shadow?: string; shadowScale?: number[];
};

export type Room = 'stone' | 'rain' | 'basin' | 'form' | 'kitchen';

export type Exhibit = {
  id: string;
  room: Room;
  title: string;
  brand: string;
  meta: string;
  index: number;
  total: number;
  position: THREE.Vector3;
  /** How far away, and how far off the line of sight, it still counts as "what you are looking at". */
  reach: number;
  cone: number;
};

const items = media as MediaItem[];

type Product = { id: string; title: string; brand: string; meta: string; basin?: BasinSpec; closet?: ClosetSpec };

/** The bath products on show. Sizes and finishes are from the makers' catalogues. */
const PRODUCTS: Record<string, Product> = {
  rainGold: { id: 'rain-gold', title: 'Rainshower Cosmopolitan 310', brand: 'Grohe', meta: 'Cool Sunrise · 380 mm arm · fine rain' },
  rainSunrise: { id: 'rain-sunrise', title: 'Rainshower Cosmopolitan 310', brand: 'Grohe', meta: 'Brushed Cool Sunrise · soft drops' },
  handRain: { id: 'hand-rain', title: 'Rainshower SmartActive 130', brand: 'Grohe', meta: 'Cool Sunrise hand shower · rain spray' },
  handJet: { id: 'hand-jet', title: 'Rainshower SmartActive 130', brand: 'Grohe', meta: 'Cool Sunrise hand shower · jet spray' },
  panel: { id: 'ceiling-panel', title: '3-function ceiling shower', brand: 'Aquant', meta: 'Brushed Gold · 580 × 480 mm · rain, waterfall, curtain' },
  basinGreen: {
    id: '78575-MFG', title: '78575 countertop basin', brand: 'Comlux', meta: 'Matt Forest Green · 600 × 375 × 140 mm',
    basin: { id: '78575-MFG', width: 0.6, depth: 0.375, height: 0.14, corner: 0.07, taper: 0.006, finish: { colour: '#56614a', matt: true } },
  },
  basinBlack: {
    id: 'G281C-MB', title: 'G281C round basin', brand: 'Comlux', meta: 'Matt Black · 345 × 345 × 155 mm',
    basin: { id: 'G281C-MB', width: 0.345, depth: 0.345, height: 0.155, corner: 0.1725, taper: 0.012, finish: { colour: '#1f1f21', matt: true } },
  },
  basinNavy: {
    id: '78589-MNB', title: '78589 countertop basin', brand: 'Comlux', meta: 'Matt Navy Blue · 500 × 355 × 145 mm',
    basin: { id: '78589-MNB', width: 0.5, depth: 0.355, height: 0.145, corner: 0.115, taper: 0.03, finish: { colour: '#2e3b58', matt: true } },
  },
  basinCappuccino: {
    id: '78575-MC', title: '78575 countertop basin', brand: 'Comlux', meta: 'Cappuccino · 600 × 375 × 140 mm',
    basin: { id: '78575-MC', width: 0.6, depth: 0.375, height: 0.14, corner: 0.07, taper: 0.006, finish: { colour: '#a8937d', matt: true } },
  },
  standMarquina: { id: 'YA-24170-1', title: 'YA-24170 standing basin', brand: 'Comlux', meta: 'Black Marquina on brushed rose gold · 445 × 445 × 900 mm' },
  standStatuario: { id: 'YA-2411', title: 'YA-2411 standing basin', brand: 'Comlux', meta: 'Statuario on walnut · 445 × 445 × 900 mm' },
  standFluted: { id: '8716-BG', title: '8716 fluted standing basin', brand: 'Comlux', meta: 'Brushed gold stainless steel · 450 × 370 × 800 mm' },
  standArmani: { id: 'YA-2430', title: 'YA-2430 standing basin', brand: 'Comlux', meta: 'Armani Grey on brushed rose gold · 445 × 445 × 890 mm' },
  wcGreen: {
    id: 'B-2351-MFG', title: 'B-2351 wall-hung WC', brand: 'Comlux', meta: 'Forest Green · rimless · 515 × 360 × 360 mm',
    closet: { id: 'B-2351-MFG', depth: 0.515, width: 0.36, height: 0.36, form: 'square', finish: { colour: '#55614b', matt: true } },
  },
  wcBlack: {
    id: 'ROTO-MB', title: 'ROTO wall-hung WC', brand: 'Comlux', meta: 'Matt Black · Tornado flush · 530 × 365 × 335 mm',
    closet: { id: 'ROTO-MB', depth: 0.53, width: 0.365, height: 0.335, form: 'round', finish: { colour: '#202022', matt: true } },
  },
  wcCappuccino: {
    id: 'B-2351-MC', title: 'B-2351 wall-hung WC', brand: 'Comlux', meta: 'Cappuccino · rimless · 515 × 360 × 360 mm',
    closet: { id: 'B-2351-MC', depth: 0.515, width: 0.36, height: 0.36, form: 'square', finish: { colour: '#b39f8a', matt: true } },
  },
  wcGrey: {
    id: 'ROTO-MDH', title: 'ROTO wall-hung WC', brand: 'Comlux', meta: 'Matt Grey · Tornado flush · 530 × 365 × 335 mm',
    closet: { id: 'ROTO-MDH', depth: 0.53, width: 0.365, height: 0.335, form: 'round', finish: { colour: '#6f7276', matt: true } },
  },
};
const byRole = (role: string) => items.filter((item) => item.role === role);
const find = (id: string) => items.find((item) => item.id === id)!;

/** How brightly each modelled room is exposed. */
const KITCHEN_LIGHT = 0.9;
const FINALE_LIGHT = 0.8;
/** Milliseconds one frame may cost at the sharpness chosen: half of what a 60 Hz screen allows. */
const FRAME_BUDGET = 8;
/** Seconds the camera takes to settle after the page does. Longer is silkier, shorter is more direct. */
const GLIDE = 0.34;
/** Longest the doors stay shut for the two large rooms, in milliseconds. */
const DOORS_OPEN_BY = 7000;
/** On the rail: in front of the last WC, just before the turn toward the kitchen. */
const KITCHEN_DOOR = 0.872 / TIMELINE;

const INK = new THREE.Color('#0b0a09');
const IVORY = new THREE.Color('#e9e2d6');
const DUSK = new THREE.Color('#59607a');

/** 0 in the dark rooms, 1 in the bright kitchen hall. */
const toneAt = (z: number) => smooth(2, -3, z) - smooth(KITCHEN_END + 0.7, KITCHEN_END - 0.9, z);

type Slab = { front: THREE.ShaderMaterial; mirror: THREE.MeshBasicMaterial; pool?: THREE.MeshBasicMaterial; z: number };

/** A recessed display bay off the corridor, addressed in its own wall coordinates. */
type Bay = {
  side: 1 | -1;
  centre: number;
  wallX: number;
  width: number;
  height: number;
  lamps: Lamp[];
  /** Models are added to this group, which has the bay's wall space as its own. */
  anchor: THREE.Group;
  mouth: THREE.Vector3;
  surfaces: THREE.ShaderMaterial[];
  shadows: THREE.MeshBasicMaterial[];
  glows: Array<{ material: THREE.MeshBasicMaterial; opacity: number }>;
  /** Water that runs whenever the bay is lit. */
  waters: Water[];
  /** Water that takes turns: each step runs for its number of seconds. */
  programme: Array<{ waters: Water[]; seconds: number }>;
  clock: number;
  /** u runs to the viewer's right along the back wall, d is distance out from it. */
  place(u: number, y: number, d: number): THREE.Vector3;
};

const worldOf = (bay: Bay, local: THREE.Vector3) => local.clone().applyMatrix4(bay.anchor.matrixWorld);

export class World {
  readonly exhibits: Exhibit[] = [];
  onExhibit: (exhibit: Exhibit | null) => void = () => {};
  onTone: (light: boolean) => void = () => {};

  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(54, 1, 0.2, 150);
  private fog = new THREE.Fog(INK.clone(), 4, 26);
  private textures = new Map<string, THREE.Texture>();
  private walk = new Walk(0.8, 0.5);

  private facade!: Facade;
  private slabs: Slab[] = [];
  private bays: Bay[] = [];
  private streams: THREE.Object3D[] = [];
  private mirrors: Array<{ glass: Reflector; bay: Bay }> = [];
  private flames: THREE.Object3D[] = [];
  private static reflecting = false;
  private blob = glowTexture('rgba(0,0,0,0.85)', 'rgba(0,0,0,0)');
  /** One set of lights for the 3D models, moved to whichever bay the visitor is at. */
  private rig: { spots: THREE.SpotLight[]; fill: THREE.PointLight; bay: Bay | null } = { spots: [], fill: new THREE.PointLight('#fff1de', 0, 0, 2), bay: null };
  private kitchen: Built | null = null;
  private finale: Built | null = null;
  private sign: Sign | null = null;
  private sky!: THREE.Mesh;
  private inRain = false;
  // Adaptive resolution: drop the pixel ratio on devices that cannot hold the frame rate.
  // Never more than about four million pixels: past that a large screen gains nothing but heat.
  private ratioCap = Math.min(window.devicePixelRatio, 2, Math.max(1, Math.sqrt(4.2e6 / (window.innerWidth * window.innerHeight))));
  private ratio = this.ratioCap;
  private frameAverage = 1 / 60;
  private frameClock = 0;
  /** The bright kitchen as seen from the far end of the building, before it is close enough to draw. */
  private farEnd!: THREE.Mesh;

  private target = 0;
  /** How far along the scroll the visitor is now: it glides to the target on a spring, so every wheel, trackpad and thumb feels the same. */
  private place = 0;
  private placeSpeed = 0;
  private beat = 1 / 60;
  /** Eye x y z, heading, pitch, distance to what is looked at. */
  private state = [0, 1.7, 15, 0, 0, 7];
  private tanV = 0.5;
  /** Everything standing in the scene, with the stretch of the building it occupies. */
  private rooms: Array<{ object: THREE.Object3D; from: number; to: number; near: boolean }> = [];
  private frame = 0;
  private lookX = 0;
  private pointer = new THREE.Vector2();
  private pointerEase = new THREE.Vector2();
  private eye = new THREE.Vector3();
  private gaze = new THREE.Vector3();
  private scratch = new THREE.Vector3();
  private active: Exhibit | null = null;
  private light = false;
  private spread = 1;
  private turn = 0.3;
  private still: boolean;
  private built = false;
  private warmed = false;
  /** The kitchen and the last room are in place. */
  private roomsOpen = false;

  constructor(canvas: HTMLCanvasElement, reducedMotion: boolean) {
    this.still = reducedMotion;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.ratio);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // Tone mapping applies to the 3D models (the surface shaders handle their own light).
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    const environment = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = environment.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.5;
    environment.dispose();
    this.scene.fog = this.fog;
    this.scene.background = INK.clone();
    this.resize();
  }

  async load(onProgress: (ratio: number) => void) {
    const manager = new THREE.LoadingManager();
    const share = { pictures: 0, rooms: 0, ready: 0 };
    const report = () => onProgress(0.45 * share.pictures + 0.35 * share.rooms + 0.2 * share.ready);
    manager.onProgress = (_url, loaded, total) => { share.pictures = Math.max(share.pictures, loaded / total); report(); };
    const started = performance.now();
    // The two large rooms download alongside the pictures of the first ones.
    const roomManager = new THREE.LoadingManager();
    roomManager.onProgress = (_url, loaded, total) => { share.rooms = Math.max(share.rooms, loaded / Math.max(6, total)); report(); };
    const downloads = Promise.all([fetchRoom('kitchen', roomManager), fetchRoom('finale', roomManager)]);
    downloads.catch(() => undefined); // answered below
    const loader = new THREE.TextureLoader(manager);
    const anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    const fetch = async (key: string, file: string) => {
      const texture = await loader.loadAsync(file);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = anisotropy;
      this.textures.set(key, texture);
    };
    // The street sign and the pylon are lettered in the site's own typeface.
    await Promise.all(['700 100px "Manrope Variable"', '600 100px "Manrope Variable"'].map((font) => document.fonts.load(font).catch(() => []))).catch(() => undefined);
    await Promise.all([
      ...items.filter((item) => item.role !== 'sink' && item.role !== 'door' && item.role !== 'feature').map((item) => fetch(item.id, item.file)),
      ...['tex-walnut', 'tex-quartz', 'tex-cast', 'tex-nero', 'tex-screen'].map((name) => fetch(name, `/media/${name}.webp?v=${__ROOMS__}`)),
    ]);
    this.build();
    // On a good line the whole building is ready before the doors open. On a slow one they open after a
    // few seconds with the kitchen still on its way: the walk waits at the end of the bath wing until it
    // is here, and if it never comes, that is where the walk ends.
    const patience = Math.max(0, DOORS_OPEN_BY - (performance.now() - started));
    const arrived = await Promise.race([downloads, new Promise<null>((done) => { window.setTimeout(() => done(null), patience); })]).catch(() => null);
    if (arrived) this.openRooms(arrived);
    await this.warm((ratio) => { share.ready = ratio; report(); });
    if (!arrived) {
      downloads.then((late) => { this.openRooms(late); return this.prepare(); }).then(() => { this.roomsOpen = true; })
        .catch((problem) => { if (import.meta.env.DEV) console.error(problem); });
    }
    this.roomsOpen = Boolean(arrived);
    onProgress(1);
  }

  /** Length of the walk, in screens of scrolling, for this shape of screen. */
  get screens() { return this.walk.pace.screens; }

  /** Scroll position (0 to 1) of a point on the rail, and the other way round. */
  toScroll(rail: number) { return this.walk.pace.toScroll(rail); }
  toRail(scroll: number) { return this.walk.pace.toRail(scroll); }

  setProgress(progress: number) { this.target = progress; }

  /** Be there at once, for jumps between rooms behind a dark screen. */
  snap() { this.place = this.goal(); this.placeSpeed = 0; }

  /** Where the visitor is heading, but no further than the part of the building that is open. */
  private goal() { return Math.min(this.target, this.roomsOpen || !this.warmed ? 1 : this.toScroll(KITCHEN_DOOR)); }

  setPointer(x: number, y: number) { this.pointer.set(x, y); }

  resize() {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const aspect = width / height;
    this.renderer.setSize(width, height, false);
    this.camera.aspect = aspect;
    this.camera.fov = aspect < 0.8 ? 70 : aspect < 1.25 ? 62 : 54;
    this.camera.updateProjectionMatrix();
    const tanV = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    this.tanV = tanV;
    this.walk = new Walk(tanV * aspect, tanV);
    // Portrait screens see a narrow slice, so the gallery slabs move in toward the centre line.
    this.turn = aspect < 0.8 ? 0.75 : 0.3;
    this.applySpread(aspect < 0.8 ? 0.58 : aspect < 1.25 ? 0.8 : 1);
    const [mirrorWidth, mirrorHeight] = this.mirrorSize();
    for (const { glass } of this.mirrors) glass.getRenderTarget().setSize(mirrorWidth, mirrorHeight);
  }

  private applySpread(spread: number) {
    if (spread === this.spread) return;
    this.scene.traverse((object) => {
      const baseX = object.userData.baseX as number | undefined;
      if (baseX !== undefined) object.position.x = baseX * spread;
    });
    for (const exhibit of this.exhibits) if (exhibit.room === 'stone') exhibit.position.x = (exhibit.position.x / this.spread) * spread;
    this.spread = spread;
  }

  // ---------------------------------------------------------------- build

  private add<T extends THREE.Object3D>(object: T, x = 0, y = 0, z = 0) {
    object.position.set(x, y, z);
    this.scene.add(object);
    return object;
  }

  private plane(width: number, height: number, material: THREE.Material) {
    return new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  }

  private box(width: number, height: number, depth: number, material: THREE.Material | THREE.Material[]) {
    return new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
  }

  /** A horizontal surface facing up (or down, for ceilings). */
  private level(width: number, depth: number, material: THREE.Material, x: number, y: number, z: number, down = false) {
    const mesh = this.plane(width, depth, material);
    mesh.rotation.x = down ? Math.PI / 2 : -Math.PI / 2;
    return this.add(mesh, x, y, z);
  }

  /** A wall running along the corridor at x, facing the centre line. */
  private wall(side: number, x: number, from: number, to: number, height: number, material: THREE.Material, y = 0) {
    const mesh = this.plane(Math.abs(from - to), height, material);
    mesh.rotation.y = -side * Math.PI / 2;
    return this.add(mesh, x, y + height / 2, (from + to) / 2);
  }

  private build() {
    this.scene.add(new THREE.HemisphereLight('#fff6ea', '#5a5148', 0.6));
    for (let i = 0; i < 3; i += 1) {
      const spot = new THREE.SpotLight('#fff0dc', 0, 0, 0.72, 0.85, 2);
      this.rig.spots.push(spot);
      this.scene.add(spot, spot.target);
    }
    this.scene.add(this.rig.fill);
    this.facade = buildFacade(this.scene, this.textures, (object) => this.reflect(object));
    this.sky = this.facade.sky;
    this.buildCorridor();
    this.buildGallery();
    this.buildRainBay();
    this.buildVanityBay();
    this.buildFormBay();
    // Objects are placed for a wide screen; pull them in if this one is narrow.
    const spread = this.spread;
    this.spread = 1;
    this.applySpread(spread);
    this.note(this.scene.children);
  }

  /** Note where things stand, for `cull`. */
  private note(objects: THREE.Object3D[]) {
    this.scene.updateMatrixWorld(true);
    const anchors = new Set<THREE.Object3D>(this.bays.slice(0, 3).map((bay) => bay.anchor));
    const pouring = new Set<THREE.Object3D>(this.bays.slice(0, 3).flatMap((bay) => [...bay.waters, ...bay.programme.flatMap((entry) => entry.waters)]).map((water) => water.object));
    const bounds = new THREE.Box3();
    for (const object of objects) {
      if (object === this.sky || object === this.farEnd || (object as THREE.Light).isLight || this.rig.spots.some((spot) => spot.target === object)) continue;
      bounds.setFromObject(object);
      if (bounds.isEmpty()) continue;
      this.rooms.push({ object, from: bounds.min.z, to: bounds.max.z, near: anchors.has(object) || pouring.has(object) });
    }
  }

  /**
   * Everything the graphics card has to prepare is prepared here, while the
   * loader is still up. The mirrors draw into a texture, which needs its own
   * version of every material: left to the first frame at the basins, that work
   * stopped the page dead for a second or more just after the rain room.
   */
  private async warm(onStep: (ratio: number) => void) {
    const breath = () => new Promise<void>((done) => { window.setTimeout(done, 0); });
    const renderer = this.renderer;
    for (const texture of this.textures.values()) {
      await (texture.image as HTMLImageElement).decode?.().catch(() => undefined);
      renderer.initTexture(texture);
      await breath();
    }
    onStep(0.3);
    await renderer.compileAsync(this.scene, this.camera).catch(() => undefined);
    onStep(0.6);
    if (this.mirrors.length) {
      const toneMapping = renderer.toneMapping;
      renderer.setRenderTarget(this.mirrors[0].glass.getRenderTarget());
      renderer.toneMapping = THREE.NoToneMapping;
      const ready = renderer.compileAsync(this.scene, this.camera);
      renderer.setRenderTarget(null);
      renderer.toneMapping = toneMapping;
      await ready.catch(() => undefined);
    }
    onStep(0.8);
    // One frame in every room, so geometry and mirrors are on the card too.
    this.built = true;
    const settled = this.still;
    this.still = true;
    const target = this.target;
    const spots = Array.from({ length: 30 }, (_, i) => i / 29);
    for (const [i, spot] of spots.entries()) {
      this.target = spot;
      this.draw(0, 0.016);
      onStep(0.8 + 0.2 * (i / spots.length));
      await breath();
    }
    this.calibrate();
    this.target = target;
    this.still = settled;
    this.snap();
    this.active = null;
    this.onExhibit(null);
    this.warmed = true;
  }

  /**
   * The spine of the building, now a bright stone gallery: warm travertine-toned
   * walls washed from a cove above, a polished cream marble floor laid in large
   * book-matched slabs, and one fine line of light down the ceiling.
   */
  private buildCorridor() {
    const length = ENTRY - WING_END;
    const mid = (ENTRY + WING_END) / 2;
    // Polished floor, slightly see-through over the mirrored room beneath it.
    const floor = lit({
      map: this.textures.get('slab-06'), repeat: [(HALF * 2) / 1.2, length / 2.4], book: true, grout: 0.3,
      gloss: 1.3, ambient: 0.92, opacity: 0.86, strip: { ...CORRIDOR_STRIP, fill: 0.25, shine: 1.1 },
    });
    this.level(HALF * 2, length, floor, 0, 0, mid).renderOrder = -1;
    this.level(HALF * 2, length, flat('#f1ece4'), 0, CEILING, mid, true);

    // The showroom's feature wall: tall cast panels in warm sand, some with a raised arch, a few
    // of those lit amber from the foot. Five courses to the ceiling.
    const arches = lit({ colour: '#c6b096', noise: 0.14, ambient: 0.5, strip: { ...CORRIDOR_STRIP, fill: 0.95, shine: 0 }, relief: { kind: 'arch', size: [0.4, CEILING / 5], depth: 0.02 } });
    const plaster = lit({ colour: '#dccbb3', noise: 0.08, ambient: 0.6, strip: { ...CORRIDOR_STRIP, fill: 1.0, shine: 0 } });
    const brass = flat('#b39363');
    const wash = glow(bandTexture('rgba(255,222,178,0.2)', true, 0), 1);
    // Solid wall wherever there is no bay opening.
    const opening = (bay: { centre: number; width: number }) => [bay.centre + bay.width / 2, bay.centre - bay.width / 2];
    const [rainFrom, rainTo] = opening(RAIN);
    const [vanityFrom, vanityTo] = opening(VANITY);
    const [formFrom, formTo] = opening(FORM);
    const runs: Record<string, number[][]> = {
      '-1': [[ENTRY, rainFrom], [rainTo, formFrom], [formTo, WING_END]],
      '1': [[ENTRY, vanityFrom], [vanityTo, WING_END]],
    };
    for (const side of [-1, 1]) {
      for (const [from, to] of runs[String(side)]) {
        this.wall(side, side * HALF, from, to, CEILING, arches);
        // Cove light washing down the wall, and a brass shadow-gap skirting.
        this.wall(side, side * (HALF - 0.01), from, to, 2.2, wash, CEILING - 2.2);
        this.add(this.box(0.02, 0.018, from - to, brass), side * (HALF - 0.012), 0.07, (from + to) / 2);
      }
      // The cove itself: a slim lit slot where wall meets ceiling.
      this.add(this.box(0.04, 0.03, length - 1, flat('#fff3df')), side * (HALF - 0.05), CEILING - 0.03, mid);
    }

    // Facing the vanity, a framed book-matched panel of Quarzo Verde: what its mirrors show.
    const panelLamps: Lamp[] = [-1, 1].map((k) => ({ position: [-1.6, CEILING - 0.3, VANITY.centre + k * 1.1], target: [-HALF, 1.8, VANITY.centre + k * 1.1], intensity: 1.1, angle: 34 }));
    const verde = lit({ map: this.textures.get('slab-03'), repeat: [4, 1], book: true, grout: 0.3, gloss: 0.9, ambient: 0.6, lamps: panelLamps });
    this.wall(-1, -HALF + 0.03, VANITY.centre + 2.1, VANITY.centre - 2.1, 2.5, verde, 0.65);
    for (const y of [0.64, 3.16]) this.add(this.box(0.03, 0.025, 4.24, brass), -HALF + 0.03, y, VANITY.centre);
    for (const k of [-1, 1]) this.add(this.box(0.03, 2.55, 0.025, brass), -HALF + 0.03, 1.9, VANITY.centre + k * 2.11);

    // The line of light down the middle of the ceiling, and its image in the floor.
    this.add(this.box(0.07, 0.02, length - 1, flat('#fff6e8')), 0, CEILING - 0.02, mid);
    this.add(this.box(0.07, 0.02, length - 1, flat('#d8c9b2')), 0, -(CEILING - 0.02), mid);

    // End of the corridor: a wide opening into the kitchen hall.
    const end = WING_END;
    for (const side of [-1, 1]) this.add(this.box(2.1, CEILING, 0.46, plaster), side * 2.55, CEILING / 2, end + 0.02);
    this.add(this.box(3, CEILING - 3.3, 0.46, plaster), 0, (CEILING + 3.3) / 2, end + 0.02);
    this.farEnd = this.add(this.plane(HALF * 2, CEILING, flat('#e9e2d6', { fog: false, transparent: true, depthWrite: false })), 0, CEILING / 2, end + 0.4);
  }

  /** Standing slabs, each one a real tile at close to real scale, spotlit on a bronze plinth. */
  private buildGallery() {
    const slabs = byRole('slab');
    const edge = flat('#cdbfa8');
    const shoe = flat('#2c2621');
    const brass = flat('#b39363');
    const can = flat('#3a332c');
    const lens = flat('#fff2da');
    const pool = glowTexture('rgba(255,214,160,0.22)', 'rgba(255,214,160,0)');
    slabs.forEach((item, index) => {
      const hand = index % 2 === 0 ? 1 : -1;
      const height = 2.7;
      const width = height * item.aspect;
      const x = hand * 2.15;
      const z = -9.5 - index * 2.15;
      const yaw = -hand * 0.5;
      const map = this.textures.get(item.id)!;
      const lampAt: [number, number, number] = [x + Math.sin(yaw) * 2.2, CEILING - 0.5, z + Math.cos(yaw) * 2.2];
      const front = lit({
        map, ambient: 0.66, gloss: 1, strip: { ...CORRIDOR_STRIP, fill: 0.4, shine: 1.2 },
        lamps: [{ position: lampAt, target: [x, 1.6, z], intensity: 0.85, angle: 30, colour: '#fff1dc' }],
      });
      const mirror = new THREE.MeshBasicMaterial({ map, side: THREE.DoubleSide });
      const group = new THREE.Group();
      const slab = this.box(width, height, 0.05, [edge, edge, edge, edge, front, edge]);
      slab.position.y = 0.14 + height / 2;
      const reflection = this.plane(width, height, mirror);
      reflection.scale.y = -1;
      reflection.position.set(0, -(0.14 + height / 2), 0.02);
      reflection.renderOrder = -3;
      const base = this.box(width + 0.14, 0.13, 0.36, shoe);
      base.position.y = 0.065;
      const trim = this.box(width + 0.14, 0.012, 0.36, brass);
      trim.position.y = 0.136;
      const light = new THREE.MeshBasicMaterial({ map: pool, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
      const lightPool = this.plane(width + 2.2, 2.6, light);
      lightPool.rotation.x = -Math.PI / 2;
      lightPool.position.set(0, 0.006, 0.9);
      group.add(slab, reflection, base, trim, lightPool);
      group.rotation.y = yaw;
      group.userData.baseX = x;
      this.add(group, x, 0, z);

      // The spotlight that lights it.
      this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 0.16, 16), can), lampAt[0], CEILING - 0.08, lampAt[2]);
      this.level(0.07, 0.07, lens, lampAt[0], CEILING - 0.165, lampAt[2], true);

      this.slabs.push({ front, mirror, pool: light, z });
      this.exhibits.push({
        id: item.id, room: 'stone', title: item.title, brand: item.brand, meta: item.meta, index: index + 1, total: slabs.length,
        position: new THREE.Vector3(x, 1.6, z), reach: 6.6, cone: 62,
      });
    });
  }

  // ---------------------------------------------------------------- bays

  /** A recessed display bay off the corridor with a stone back wall washed by three ceiling spots. */
  private bay(spec: { side: 1 | -1; centre: number; width: number; depth: number }, height: number, cladding: { id: string; tile: [number, number] }, floorId: string, stoneSides = false): Bay {
    const { side, centre, width, depth } = spec;
    const wallX = side * (HALF + depth);
    const midX = side * (HALF + depth / 2);
    const surfacesExtra: THREE.ShaderMaterial[] = [];
    const lamps: Lamp[] = [-1, 0, 1].map((k) => ({
      position: [wallX - side * 0.6, height - 0.04, centre + k * width * 0.31],
      target: [wallX, height * 0.42, centre + k * width * 0.31],
      intensity: 1.35, angle: 42,
    }));
    const stone = lit({
      map: this.textures.get(cladding.id), repeat: [width / cladding.tile[0], height / cladding.tile[1]],
      book: true, grout: 0.6, gloss: 0.9, ambient: 0.2, lamps, side: THREE.DoubleSide,
    });
    // Side walls not in stone are Hey Concrete Ridge, in a deep taupe.
    const plaster = lit({ colour: '#7a6f64', noise: 0.18, ambient: 0.42, lamps, relief: { kind: 'ridge', size: [0.12, 1], depth: 0.03 } });
    // The bay floor is a dark glaze over the room's own reflection.
    const floor = lit({
      map: this.textures.get(floorId), colour: '#8e8a86', repeat: [depth / 0.6, width / 1.2],
      grout: 0.7, gloss: 1.2, ambient: 0.16, lamps, opacity: 0.74,
    });
    const back = this.plane(width, height, stone);
    back.rotation.y = -side * Math.PI / 2;
    this.add(back, wallX, height / 2, centre);
    this.reflect(back);
    // Side walls: plaster, or the same stone as the back wall for a fully clad room.
    for (const end of [1, -1]) {
      // Stone side walls get their own pair of downlights grazing them.
      const cheekLamps: Lamp[] = [0.42, 0.78].map((k) => {
        const along = centre + side * end * (width / 2);
        const inset = centre + side * end * (width / 2 - 0.45);
        return { position: [wallX - side * depth * k, height - 0.04, inset], target: [wallX - side * depth * k, height * 0.42, along], intensity: 1.1, angle: 40 };
      });
      const sides = stoneSides
        ? lit({ map: this.textures.get(cladding.id), repeat: [depth / cladding.tile[0], height / cladding.tile[1]], book: true, grout: 0.6, gloss: 0.9, ambient: 0.24, lamps: cheekLamps, side: THREE.DoubleSide })
        : plaster;
      if (stoneSides) {
        surfacesExtra.push(sides);
        for (const lamp of cheekLamps) this.level(0.08, 0.08, flat('#fff0d2'), lamp.position[0], height - 0.004, lamp.position[2], true);
      }
      const cheek = this.plane(depth, height, sides);
      cheek.rotation.y = end === 1 ? Math.PI : 0;
      this.add(cheek, midX, height / 2, centre + end * width / 2);
    }
    this.level(depth, width, floor, midX, 0.002, centre).renderOrder = -1;
    // A few millimetres above the beam's underside, so the two never share a plane.
    this.level(depth, width, flat('#1e1a17'), midX, height + 0.005, centre, true);
    // The beam over the opening, a brass edge, and the three downlights.
    const beam = lit({ colour: '#e6ddd0', noise: 0.16, ambient: 0.66, strip: { ...CORRIDOR_STRIP, fill: 1.1, shine: 0 } });
    this.add(this.box(0.3, CEILING - height, width, beam), side * (HALF + 0.15), (CEILING + height) / 2, centre);
    this.add(this.box(0.03, 0.03, width - 0.1, flat('#b39363')), side * (HALF + 0.022), height - 0.017, centre);
    // Brass edges down each side of the opening, set just inside it: no face shares a plane with
    // the gallery wall or the side wall, so the edge cannot flicker as the camera passes.
    for (const end of [1, -1]) this.add(this.box(0.04, height, 0.04, flat('#b39363')), side * (HALF + 0.022), height / 2, centre + end * (width / 2 - 0.021));
    const lens = flat('#fff0d2');
    for (const lamp of lamps) this.level(0.09, 0.09, lens, lamp.position[0], height - 0.004, lamp.position[2], true);

    const anchor = new THREE.Group();
    anchor.position.set(wallX, 0, centre);
    anchor.rotation.y = -side * Math.PI / 2;
    this.scene.add(anchor);
    anchor.updateMatrixWorld();

    const bay: Bay = {
      side, centre, wallX, width, height, lamps, anchor,
      mouth: new THREE.Vector3(side * HALF, 1.5, centre),
      surfaces: [stone, plaster, floor, ...surfacesExtra], shadows: [], glows: [], waters: [], programme: [], clock: 0,
      place: (u, y, d) => new THREE.Vector3(wallX - side * d, y, centre + side * u),
    };
    this.bays.push(bay);
    return bay;
  }

  /** The image of an object in a polished floor: the same thing upside down, drawn before the floor. */
  private reflect(object: THREE.Object3D, parent: THREE.Object3D = this.scene) {
    const copy = object.clone();
    copy.position.y = -object.position.y;
    copy.scale.y = -object.scale.y;
    copy.traverse((child) => { child.renderOrder = -3; });
    parent.add(copy);
    return copy;
  }

  /** Add a model to a bay at a point given in the bay's wall space. */
  private fit(bay: Bay, model: THREE.Object3D, u: number, y: number, d: number) {
    model.position.set(u, y, d);
    bay.anchor.add(model);
    model.updateMatrixWorld(true);
    return model;
  }

  /** A soft dark patch: a contact shadow on a wall (facing out of it) or on a horizontal surface. */
  private contact(bay: Bay, size: [number, number], u: number, y: number, d: number, onWall: boolean, strength = 0.6) {
    const material = shade(this.blob);
    material.userData.strength = strength;
    const patch = this.plane(size[0], size[1], material);
    if (!onWall) patch.rotation.x = -Math.PI / 2;
    patch.renderOrder = 1;
    this.fit(bay, patch, u, y, d);
    bay.shadows.push(material);
  }

  private show(room: Room, product: Product, position: THREE.Vector3, index: number, total: number, cone = 15) {
    this.exhibits.push({ id: product.id, room, title: product.title, brand: product.brand, meta: product.meta, index, total, position, reach: 12, cone });
  }

  private pour(bay: Bay, water: Water, always = true) {
    this.scene.add(water.object);
    if (always) bay.waters.push(water);
    return water;
  }

  /**
   * Five showers, each fitted and running: two arm-mounted rain heads out of
   * the back wall, two slide-rail hand showers angled into the room, and a
   * concealed ceiling panel stepping through rain, twin waterfalls and mist.
   */
  private buildRainBay() {
    const bay = this.bay(RAIN, RAIN.height, { id: 'wall-01', tile: [1.2, 2.4] }, 'slab-02', true);
    const floor = 0.01;
    const world = (local: THREE.Vector3) => worldOf(bay, local);
    const direction = (local: THREE.Vector3) => local.clone().applyQuaternion(bay.anchor.quaternion).normalize();

    // Arm showers: Grohe Rainshower Cosmopolitan 310, 380 mm arm, each out of a side wall.
    const arm = (product: Product, end: 1 | -1, finish: THREE.MeshPhysicalMaterial, index: number, fine: boolean) => {
      const model = armShower({ arm: 0.38, head: 0.31, finish });
      // Wall-space for a side wall: the arm points back into the room along u.
      model.group.rotation.y = -end * Math.PI / 2;
      this.fit(bay, model.group, end * (bay.width / 2), 2.32, 1.0);
      const centre = model.group.localToWorld(model.spray.clone());
      const r = model.radius;
      this.pour(bay, rainShower(
        fine
          ? { x: centre.x, depth: r * 2, z0: centre.z - r, z1: centre.z + r, top: centre.y, floor, columns: 21, rows: 21, spread: 0.07, round: true }
          : { x: centre.x, depth: r * 2, z0: centre.z - r, z1: centre.z + r, top: centre.y, floor, columns: 12, rows: 12, spread: 0.2, round: true, heavy: true },
        fine ? FINE_RAIN : SOFT_DROPS, fine ? 1 : 0.85,
      ));
      this.show('rain', product, new THREE.Vector3(centre.x, 1.7, centre.z), index, 5, 12);
    };
    // Gold on black marble: polished Cool Sunrise on one side, brushed on the other.
    arm(PRODUCTS.rainGold, -1, metal('#d8b77c', 0.14), 1, true);
    arm(PRODUCTS.rainSunrise, 1, metal('#c9a46c', 0.32), 5, false);

    // Hand showers on slide rails, each angled out and in toward the middle of the room.
    const gold = metal('#d4b27a', 0.2);
    const hand = (product: Product, u: number, inward: number, face: 'white' | 'chrome', index: number, wide: boolean) => {
      const aim = new THREE.Vector3(inward * 0.42, -0.55, 0.72);
      const model = handShower({ rail: [0.95, 1.9], holder: 1.6, aim, head: 0.13, finish: gold, face });
      // Its concealed thermostat, beside the rail.
      this.fit(bay, controlPlate(gold), u - inward * 0.32, 1.12, 0);
      this.contact(bay, [0.3, 0.3], u - inward * 0.32, 1.1, 0.004, true, 0.35);
      this.fit(bay, model.group, u, 0, 0);
      const from = world(model.spray.clone().add(new THREE.Vector3(u, 0, 0)));
      const towards = direction(model.aim);
      this.pour(bay, wide
        ? handSpray({ from: [from.x, from.y, from.z], aim: [towards.x, towards.y, towards.z], cone: 15, jets: 56, force: 2.2, floor }, { ...FINE_RAIN, alpha: 0.5, breakFrom: 0.35, breakTo: 1.1 })
        : handSpray({ from: [from.x, from.y, from.z], aim: [towards.x, towards.y, towards.z], cone: 6, jets: 34, force: 3.1, floor }, NEEDLE));
      this.contact(bay, [0.26, 1.2], u, 1.42, 0.006, true, 0.4);
      this.show('rain', product, new THREE.Vector3(from.x, 1.5, from.z), index, 5, 12);
    };
    hand(PRODUCTS.handRain, -1.15, 1, 'chrome', 2, true);
    hand(PRODUCTS.handJet, 1.15, -1, 'chrome', 4, false);

    // The ceiling panel, flush with the ceiling, 580 × 480 mm.
    const out = RAIN.out;
    const panel = ceilingPanel({ width: 0.58, depth: 0.48, finish: metal('#c7a46f', 0.34) });
    this.fit(bay, panel, 0, bay.height - 0.008, out);
    const at = (u: number, d: number) => world(new THREE.Vector3(u, bay.height - 0.016, out + d));
    const centre = at(0, 0);
    const field = rainShower({ x: centre.x, depth: 0.27, z0: centre.z - 0.17, z1: centre.z + 0.17, top: centre.y, floor, columns: 26, rows: 15, spread: 0.05 }, { ...FINE_RAIN, alpha: 0.42 }, 1.1);
    const slotA = at(0, -0.18);
    const slotB = at(0, 0.18);
    const fallA = waterfall({ x: slotA.x, z: slotA.z, length: 0.36, along: 'z', top: slotA.y, floor });
    const fallB = waterfall({ x: slotB.x, z: slotB.z, length: 0.36, along: 'z', top: slotB.y, floor });
    // The outer curtain: a rectangle of fine jets round the edge, hollow in the middle.
    const curtain = rainShower({ x: centre.x, depth: 0.44, z0: centre.z - 0.27, z1: centre.z + 0.27, top: centre.y, floor, columns: 36, rows: 26, spread: 0.04, hollow: 0.86 }, { ...FINE_RAIN, alpha: 0.5 }, 0.7);
    for (const water of [field, fallA, fallB, curtain]) this.pour(bay, water, false);
    bay.programme = [
      { waters: [field], seconds: 5.2 },
      { waters: [fallA, fallB], seconds: 4.2 },
      { waters: [curtain], seconds: 4.6 },
    ];
    this.show('rain', PRODUCTS.panel, new THREE.Vector3(centre.x, 1.7, centre.z), 3, 5, 12);

    // A brass channel drain under the showers, and haze where the water lands.
    this.fit(bay, this.box(bay.width - 0.5, 0.008, 0.05, flat('#b39363')), 0, 0.006, 0.95);
    const haze = glow(glowTexture('rgba(200,225,255,0.12)', 'rgba(200,225,255,0)'), 0);
    this.fit(bay, this.plane(bay.width, 1.3, haze), 0, 0.5, 1.3);
    bay.glows.push({ material: haze, opacity: 1 });
  }

  /**
   * A floating stone vanity with four Comlux countertop basins under round
   * mirrors, and on each side wall two Comlux standing basins under tall lit
   * mirrors, every tap running. The mirrors are real reflections.
   */
  private buildVanityBay() {
    const bay = this.bay(VANITY, 3.0, { id: 'slab-12', tile: [1.2, 1.8] }, 'slab-14', true);
    const top = 0.86;
    const counter = lit({ map: this.textures.get('slab-04'), repeat: [1, 5.8 / 2.4], book: true, grout: 0.4, gloss: 1.1, ambient: 0.42, lamps: bay.lamps });
    const cabinet = lit({ colour: '#3b2b21', noise: 0.22, ambient: 0.34, lamps: bay.lamps });
    bay.surfaces.push(counter, cabinet);
    this.fit(bay, this.box(5.8, 0.05, 0.6, counter), 0, top - 0.025, 0.3);
    this.fit(bay, this.box(5.6, 0.34, 0.54, cabinet), 0, top - 0.22, 0.27);
    this.fit(bay, this.box(5.6, 0.012, 0.012, flat('#b39363')), 0, top - 0.22, 0.545);
    // Light spilling from under the floating vanity.
    const under = glow(glowTexture('rgba(255,205,150,0.34)', 'rgba(255,205,150,0)'), 0);
    const spill = this.plane(7, 2.4, under);
    spill.rotation.x = -Math.PI / 2;
    this.fit(bay, spill, 0, 0.01, 0.55);
    bay.glows.push({ material: under, opacity: 1 });

    // What a mirror shows from across the room, until the visitor is close enough for the real reflection.
    const mirrorFace = canvasTexture(128, 128, (context) => {
      const gradient = context.createLinearGradient(0, 0, 128, 128);
      gradient.addColorStop(0, '#77736d');
      gradient.addColorStop(0.45, '#3a3632');
      gradient.addColorStop(0.55, '#4e4943');
      gradient.addColorStop(1, '#25211d');
      context.fillStyle = gradient;
      context.fillRect(0, 0, 128, 128);
    });
    const halo = glowTexture('rgba(255,214,165,0.5)', 'rgba(255,214,165,0)');
    const brass = flat('#c3a26c');
    const stations: Product[] = [PRODUCTS.basinGreen, PRODUCTS.basinBlack, PRODUCTS.basinNavy, PRODUCTS.basinCappuccino];
    const backMirrors: THREE.BufferGeometry[] = [];
    const total = stations.length + 4;
    stations.forEach((product, index) => {
      const spec = product.basin!;
      const u = (index - 1.5) * 1.42;
      // Backlit round mirror in a fine brass ring.
      const glowDisc = glow(halo, 0);
      this.fit(bay, this.plane(1.7, 1.7, glowDisc), u, 1.86, 0.02);
      this.fit(bay, new THREE.Mesh(new THREE.CircleGeometry(0.37, 64), new THREE.MeshBasicMaterial({ map: mirrorFace })), u, 1.86, 0.045);
      backMirrors.push(new THREE.CircleGeometry(0.37, 64).translate(u, 1.86, 0));
      this.fit(bay, new THREE.Mesh(new THREE.RingGeometry(0.37, 0.386, 64), brass), u, 1.86, 0.052);
      bay.glows.push({ material: glowDisc, opacity: 1 });

      // The basin sits on the stone; the mixer stands behind it with its spout over the bowl.
      const d = 0.32;
      const model = basin(spec);
      this.fit(bay, model, u, top, d);
      this.contact(bay, [spec.width * 1.15, spec.depth * 1.15], u, top + 0.002, d, false, 0.7);
      const mixerD = d - spec.depth / 2 - 0.04;
      const outletD = d - spec.depth * 0.08;
      const tap = mixer({ height: spec.height + 0.25, reach: outletD - mixerD + 0.009, finish: 'black' });
      this.fit(bay, tap.group, u, top, mixerD);
      this.contact(bay, [0.1, 0.1], u, top + 0.002, mixerD, false, 0.6);
      const outlet = worldOf(bay, tap.outlet.clone().add(new THREE.Vector3(u, top, mixerD)));
      const floorY = top + (model.userData.floorY as number) + 0.004;
      this.run(bay, outlet, floorY, 0.015);
      this.show('basin', product, bay.place(u, top + 0.2, d), index + 1, total, 14);
    });
    this.mirror(bay, mergeGeometries(backMirrors)!, bay.anchor, 0.05);

    // Standing basins against the side walls, two to a wall, each under a tall backlit mirror.
    const stones = { marquina: this.textures.get('wall-01')!, statuario: this.textures.get('slab-04')!, armani: this.textures.get('slab-14')! };
    const roseGold = metal('#cf9f86', 0.24);
    const gold = metal('#d2ad6e', 0.26);
    const walls: Array<{ end: 1 | -1; pieces: Array<[Product, PedestalKind, THREE.Material]> }> = [
      { end: -1, pieces: [[PRODUCTS.standMarquina, 'marquina', roseGold], [PRODUCTS.standStatuario, 'statuario', gold]] },
      { end: 1, pieces: [[PRODUCTS.standFluted, 'fluted', gold], [PRODUCTS.standArmani, 'armani', roseGold]] },
    ];
    const pill = (w: number, h: number) => {
      const r = w / 2;
      const shape = new THREE.Shape();
      shape.moveTo(-r, -(h / 2 - r));
      shape.lineTo(-r, h / 2 - r);
      shape.absarc(0, h / 2 - r, r, Math.PI, 0, true);
      shape.lineTo(r, -(h / 2 - r));
      shape.absarc(0, -(h / 2 - r), r, 0, Math.PI, true);
      return shape;
    };
    const tallHalo = glowTexture('rgba(255,214,165,0.42)', 'rgba(255,214,165,0)');
    let number = stations.length;
    for (const { end, pieces } of walls) {
      // The side wall's own frame: x runs along it (out of the bay is +x for end -1), z out of it.
      const cheek = new THREE.Group();
      cheek.position.set(end * (bay.width / 2), 0, 0);
      cheek.rotation.y = -end * Math.PI / 2;
      bay.anchor.add(cheek);
      cheek.updateMatrixWorld(true);
      const glassShapes: THREE.BufferGeometry[] = [];
      const gap = 0.05;
      pieces.forEach(([product, kind, finish], i) => {
        const d = i === 0 ? 1.2 : 2.12;
        const along = end * d;
        const piece = pedestal(kind, stones);
        const radius = kind === 'fluted' ? 0.37 / 2 : 0.2225;
        const out = gap + radius;
        piece.group.position.set(along, 0, out);
        cheek.add(piece.group);
        piece.group.updateMatrixWorld(true);
        const rim = kind === 'fluted' ? 0.8 : 0.9;
        // Contact shadow on the floor, and the spout above the bowl with its water running.
        const shadow = shade(this.blob);
        shadow.userData.strength = 0.75;
        const patch = this.plane(0.8, 0.8, shadow);
        patch.rotation.x = -Math.PI / 2;
        patch.renderOrder = 1;
        patch.position.set(along, 0.008, out);
        cheek.add(patch);
        bay.shadows.push(shadow);
        const spout = wallSpout(finish, out);
        spout.group.position.set(along, rim + 0.24, 0);
        cheek.add(spout.group);
        spout.group.updateMatrixWorld(true);
        const outlet = spout.group.localToWorld(spout.outlet.clone());
        this.run(bay, outlet, piece.floor + 0.004, 0.013);
        // The mirror: a tall pill of glass with a brass edge and a halo of light behind it.
        const mirrorY = rim + 0.86;
        const haloMaterial = glow(tallHalo, 0);
        const haloPlane = this.plane(1.3, 1.9, haloMaterial);
        haloPlane.position.set(along, mirrorY, 0.006);
        cheek.add(haloPlane);
        bay.glows.push({ material: haloMaterial, opacity: 1 });
        const shape = pill(0.52, 0.96);
        const fallback = new THREE.Mesh(new THREE.ShapeGeometry(shape, 24), new THREE.MeshBasicMaterial({ map: mirrorFace }));
        fallback.position.set(along, mirrorY, 0.012);
        cheek.add(fallback);
        glassShapes.push(new THREE.ShapeGeometry(shape, 24).translate(along, mirrorY, 0));
        const frameShape = pill(0.55, 0.99);
        frameShape.holes.push(new THREE.Path(pill(0.52, 0.96).getPoints(48)));
        const frame = new THREE.Mesh(new THREE.ShapeGeometry(frameShape, 24), brass);
        frame.position.set(along, mirrorY, 0.018);
        cheek.add(frame);
        number += 1;
        this.show('basin', product, cheek.localToWorld(new THREE.Vector3(along, 0.95, out)), number, total, 14);
      });
      this.mirror(bay, mergeGeometries(glassShapes)!, cheek, 0.016);
    }
  }

  /** A running tap: a ribbon of water from the outlet down to where it lands, turned to the visitor each frame. */
  private run(bay: Bay, outlet: THREE.Vector3, floorY: number, width: number) {
    const water = stream(width);
    water.object.position.copy(outlet);
    water.setLength(outlet.y - floorY);
    this.pour(bay, water);
    this.streams.push(water.object);
  }

  /**
   * A true mirror: the room is drawn again from the mirrored viewpoint, once
   * for all the glass in one plane. It only draws while the visitor is at its
   * bay and the glass is in view; from further off a painted mirror stands in.
   */
  private mirror(bay: Bay, geometry: THREE.BufferGeometry, parent: THREE.Object3D, z: number) {
    const [width, height] = this.mirrorSize();
    const glass = new Reflector(geometry, { textureWidth: width, textureHeight: height, color: 0x817c76, clipBias: 0.002, multisample: this.ratioCap > 1.5 ? 4 : 0 });
    (glass.material as THREE.ShaderMaterial).toneMapped = false;
    glass.position.z = z;
    glass.visible = false;
    // Inside a reflection the other mirrors step aside for their painted stand-ins, so the
    // glass never recurses or shows a stale image.
    const draw = glass.onBeforeRender.bind(glass);
    glass.onBeforeRender = (...args) => {
      if (World.reflecting) return;
      // The mirrors take turns, one a frame: each reflection is at most a frame or two old, which cannot be seen.
      const showing = this.mirrors.filter((entry) => entry.glass.visible);
      const turn = showing.findIndex((entry) => entry.glass === glass);
      if (this.warmed && glass.userData.drawn && (this.frame + turn) % showing.length !== 0) return;
      glass.userData.drawn = true;
      World.reflecting = true;
      const others = this.mirrors.filter((entry) => entry.glass !== glass && entry.glass.visible);
      for (const entry of others) entry.glass.visible = false;
      try { draw(...args); } finally {
        for (const entry of others) entry.glass.visible = true;
        World.reflecting = false;
      }
    };
    parent.add(glass);
    this.mirrors.push({ glass, bay });
  }

  private mirrorSize() {
    const width = Math.min(1280, Math.round(window.innerWidth * Math.min(window.devicePixelRatio, 2) * 0.6));
    return [width, Math.round(width * (window.innerHeight / window.innerWidth))];
  }

  /**
   * Four Comlux wall-hung WCs on a stone-clad duct wall: a book-matched Onice
   * room with a polished ledge running its full width, lit from beneath, each
   * pan under its flush plate with a brass roll holder beside it.
   */
  private buildFormBay() {
    const bay = this.bay(FORM, 3.0, { id: 'slab-10', tile: [1.2, 2.4] }, 'slab-14', true);
    const seat = 0.4; // top of the seat above the floor
    const duct = 0.2; // the duct wall stands this far out from the back wall
    const ledgeY = 1.08;
    // The duct wall in the same stone, with a Statuario ledge over it.
    const cladding = lit({ map: this.textures.get('slab-10'), repeat: [bay.width / 1.2, ledgeY / 2.4], book: true, grout: 0.5, gloss: 1, ambient: 0.26, lamps: bay.lamps });
    const ledgeStone = lit({ map: this.textures.get('slab-04'), repeat: [bay.width / 2.4, 1], gloss: 1.2, ambient: 0.5, lamps: bay.lamps });
    bay.surfaces.push(cladding, ledgeStone);
    this.fit(bay, this.box(bay.width - 0.004, ledgeY, duct, [cladding, cladding, flat('#2a2420'), flat('#2a2420'), cladding, cladding]), 0, ledgeY / 2, duct / 2);
    this.fit(bay, this.box(bay.width - 0.004, 0.03, duct + 0.05, ledgeStone), 0, ledgeY + 0.015, (duct + 0.05) / 2);
    // A line of light under the ledge's lip, washing down the stone.
    this.fit(bay, this.box(bay.width - 0.1, 0.006, 0.01, flat('#fff1dc')), 0, ledgeY - 0.004, duct + 0.03);
    const wash = glow(bandTexture('rgba(255,222,180,0.45)', true, 0), 0);
    this.fit(bay, this.plane(bay.width - 0.1, 0.6, wash), 0, ledgeY - 0.3, duct + 0.003);
    bay.glows.push({ material: wash, opacity: 1 });
    // Objects on the ledge: a brass vase of dried stems, and a pair of stone candle holders.
    const brassVase = metal('#c7a46b', 0.28);
    const vase = new THREE.Mesh(new THREE.LatheGeometry([new THREE.Vector2(0, 0), new THREE.Vector2(0.055, 0), new THREE.Vector2(0.07, 0.08), new THREE.Vector2(0.04, 0.2), new THREE.Vector2(0.03, 0.26), new THREE.Vector2(0.034, 0.27)], 40), brassVase);
    this.fit(bay, vase, -2.75, ledgeY + 0.03, 0.12);
    const stem = flat('#8a6a45');
    for (let i = 0; i < 7; i += 1) {
      const rod = this.box(0.004, 0.55 + (i % 3) * 0.08, 0.004, stem);
      rod.rotation.z = (i - 3) * 0.09;
      rod.rotation.x = ((i % 2) - 0.5) * 0.15;
      this.fit(bay, rod, -2.75 + (i - 3) * 0.012, ledgeY + 0.5, 0.12);
    }
    const candleStone = lit({ map: this.textures.get('wall-01'), ambient: 0.5, gloss: 0.8, lamps: bay.lamps });
    for (const [u, h] of [[2.6, 0.16], [2.78, 0.1]] as const) {
      this.fit(bay, new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, h, 32), candleStone), u, ledgeY + 0.03 + h / 2, 0.12);
      this.fit(bay, new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.02, 24), flat('#f3ece0')), u, ledgeY + 0.04 + h, 0.12);
    }

    const pairs: Array<[Product, 'black' | 'chrome' | 'graphite', boolean]> = [
      [PRODUCTS.wcGreen, 'graphite', false],
      [PRODUCTS.wcBlack, 'black', true],
      [PRODUCTS.wcCappuccino, 'chrome', false],
      [PRODUCTS.wcGrey, 'black', true],
    ];
    const holderBrass = metal('#c9a66e', 0.25);
    const paper = new THREE.MeshPhysicalMaterial({ color: '#f4f1ec', roughness: 0.9 });
    pairs.forEach(([product, plateFinish, portrait], index) => {
      const spec = product.closet!;
      const u = (index - 1.5) * 1.42;
      const model = closet(spec);
      this.fit(bay, model, u, seat - spec.height, duct);
      this.reflect(model, bay.anchor);
      this.contact(bay, [spec.width * 1.5, spec.height * 1.6], u, seat - spec.height * 0.62, duct + 0.006, true, 0.55);
      this.contact(bay, [spec.width * 1.7, spec.depth * 1.6], u, 0.008, duct + spec.depth * 0.55, false, 0.55);
      const plate = flushPlate(plateFinish, portrait);
      this.fit(bay, plate, u, 0.86, duct + 0.004);
      this.contact(bay, [0.34, 0.3], u, 0.84, duct + 0.003, true, 0.3);
      // A brass roll holder to the right of each pan.
      const holder = new THREE.Group();
      const rose = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.022, 0.012, 32), holderBrass);
      rose.rotation.x = Math.PI / 2;
      rose.position.z = 0.006;
      const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.13, 16), holderBrass);
      arm.rotation.z = Math.PI / 2;
      arm.position.set(0.065, 0, 0.06);
      const bend = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, 0.06, 16), holderBrass);
      bend.rotation.x = Math.PI / 2;
      bend.position.set(0, 0, 0.03);
      const roll = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.1, 40), paper);
      roll.rotation.z = Math.PI / 2;
      roll.position.set(0.065, -0.04, 0.06);
      holder.add(rose, arm, bend, roll);
      this.fit(bay, holder, u + 0.42, 0.62, duct);
      this.show('form', product, bay.place(u, 0.3, duct + 0.3), index + 1, pairs.length, 16);
    });
    // A warm wash along the floor line.
    const floorWash = glow(glowTexture('rgba(255,210,160,0.2)', 'rgba(255,210,160,0)'), 0);
    const strip = this.plane(6.8, 2.4, floorWash);
    strip.rotation.x = -Math.PI / 2;
    this.fit(bay, strip, 0, 0.01, 0.8);
    bay.glows.push({ material: floorWash, opacity: 1 });
  }

  // ------------------------------------------------------ kitchen, finale

  /** The two rooms modelled in Blender: what each of their materials looks like here. */
  private openRooms([kitchen, finale]: Downloaded[]) {
    const stone = (id: string) => {
      const texture = this.textures.get(id)!.clone();
      texture.wrapS = THREE.MirroredRepeatWrapping;
      texture.wrapT = THREE.MirroredRepeatWrapping;
      texture.needsUpdate = true;
      return texture;
    };
    const screen = this.textures.get('tex-screen')!;
    screen.flipY = false;
    screen.needsUpdate = true;
    const quartz = stone('tex-quartz');
    const walnut: Look = { map: stone('tex-walnut'), colour: '#d8cdc4', rough: 0.45, shine: 0.6 };
    const looks: Record<string, Look> = {
      walnut,
      'stone-statuario': { map: stone('slab-04'), rough: 0.2 },
      'stone-nero': { map: stone('tex-nero'), rough: 0.28 },
      floor: { map: stone('floor-01'), colour: '#e4ddd4', rough: 0.34, shine: 0.6 },
      plaster: { colour: '#e9e2d6', rough: 0.95, shine: 0.3 },
      trim: { colour: '#e9e2d6', rough: 0.95, shine: 0.3 },
      bronze: { colour: '#8a6844', rough: 0.34, metal: 1 },
      black: { colour: '#1a1a1c', rough: 0.42 },
      blackglass: { colour: '#08080a', rough: 0.07 },
      steel: { colour: '#c3c6ca', rough: 0.2, metal: 1, shine: 1.25 },
      rosegold: { colour: '#dcb09b', rough: 0.16, metal: 1, shine: 1.2 },
      brass: { colour: '#cbaa72', rough: 0.24, metal: 1 },
      iron: { colour: '#1d1d20', rough: 0.6 },
      'quartz-black': { map: quartz, colour: '#363638', rough: 0.5 },
      'quartz-grey': { map: quartz, colour: '#a5a19c', rough: 0.45 },
      'quartz-white': { map: quartz, colour: '#ffffff', rough: 0.45 },
      'quartz-crater': { map: quartz, colour: '#eef6f1', rough: 0.45 },
      'quartz-concrete': { map: quartz, colour: '#8f8f7f', rough: 0.45 },
      'quartz-espresso': { map: quartz, colour: '#443b38', rough: 0.45 },
      'quartz-croma': { map: quartz, colour: '#c6cac8', rough: 0.45 },
      ceramic: { colour: '#f1ece2', rough: 0.3 },
      clay: { colour: '#ad8a72', rough: 0.85, shine: 0.4 },
      sage: { colour: '#7d8570', rough: 0.55 },
      oak: { colour: '#b09272', rough: 0.6 },
      red: { colour: '#8f2a20', rough: 0.22 },
      green: { colour: '#5a7040', rough: 0.4 },
      leaf: { colour: '#46663a', rough: 0.55 },
      lemon: { colour: '#d6b657', rough: 0.42 },
      bread: { colour: '#a87a4e', rough: 0.8 },
      linen: { colour: '#d9cfbf', rough: 0.95, shine: 0.3 },
      screen: { map: screen, glow: 1.1 },
      led: { colour: '#ffdba8', glow: 2.6 },
      ovenglow: { colour: '#ff9a48', glow: 2 },
      lamp: { colour: '#ffeed2', glow: 3.4 },
      clear: { colour: '#ffffff', rough: 0.04, glass: 0.12, shine: 1.4 },
      reeded: { map: this.reeds(), colour: '#ffffff', rough: 0.22, glass: 1 },
      smoked: { colour: '#2a211a', rough: 0.05, glass: 0.26 },
    };
    const cast = stone('tex-cast');
    this.kitchen = dressRoom(kitchen, {
      name: 'kitchen', origin: new THREE.Vector3(0, 0, KITCHEN.z), size: [KITCHEN.half, KITCHEN.height, KITCHEN.length], eye: [0.9, 1.5, 7.6], exposure: KITCHEN_LIGHT, looks,
    }, this.renderer);
    this.finale = dressRoom(finale, {
        name: 'finale', origin: new THREE.Vector3(0, 0, FINALE.z), size: [FINALE.half, FINALE.height, FINALE.length], eye: [0, 1.6, FINALE.length - 5], exposure: FINALE_LIGHT,
        looks: {
          cast: { map: cast, colour: '#bfab95', rough: 0.86, shine: 0.4 },
          'stone-floor': { map: stone('slab-14'), colour: '#c9c2ba', rough: 0.36, shine: 0.8 },
          walnut, dark: { colour: '#16130f', rough: 0.95, shine: 0.3 }, black: looks.black, brass: { colour: '#efd9a8', rough: 0.4, metal: 1, shine: 2.6 },
          ember: { colour: '#ffa13c', glow: 2.6 }, lamp: looks.lamp, led: { colour: '#ffd39a', glow: 2 },
          'stone-nero': looks['stone-nero'], pot: { map: cast, colour: '#8b8378', rough: 0.8 }, soil: { colour: '#2b2119', rough: 1 }, stem: { colour: '#5b6b35', rough: 0.6 }, leaf: { colour: '#4b6140', rough: 0.55 },
        },
    }, this.renderer);
    const before = new Set(this.scene.children);
    this.buildKitchen(this.kitchen);
    this.buildFinale(this.finale);
    this.note(this.scene.children.filter((object) => !before.has(object)));
  }

  /** For rooms that arrive after the doors are open: get them on to the graphics card in small steps, unseen. */
  private async prepare() {
    const breath = () => new Promise<void>((done) => { window.setTimeout(done, 30); });
    for (const texture of [...(this.kitchen?.textures ?? []), ...(this.finale?.textures ?? [])]) { this.renderer.initTexture(texture); await breath(); }
    await this.renderer.compileAsync(this.scene, this.camera).catch(() => undefined);
  }

  /** Reeded glass: upright ribs, each bright on one side and clear on the other. */
  private reeds() {
    const texture = canvasTexture(64, 4, (context) => {
      for (let x = 0; x < 64; x += 1) {
        const across = (x / 64) * Math.PI * 2;
        const light = 0.5 + 0.5 * Math.cos(across);
        context.fillStyle = `rgba(${Math.round(150 + 90 * light)},${Math.round(128 + 84 * light)},${Math.round(100 + 74 * light)},${(0.2 + 0.36 * light).toFixed(3)})`;
        context.fillRect(x, 0, 1, 4);
      }
    });
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(58, 1);
    texture.anisotropy = 8;
    return texture;
  }

  /** The kitchen's running taps, flames and captions, on the points marked in the model. */
  private buildKitchen({ group, points }: Built) {
    this.scene.add(group);
    // Two bays without surfaces of their own, so the water runs only while the visitor is there.
    const near = (side: 1 | -1, x: number, z: number): Bay => {
      const anchor = new THREE.Group();
      this.scene.add(anchor);
      const bay: Bay = {
        side, centre: z, wallX: x, width: 10, height: KITCHEN.height, anchor, mouth: new THREE.Vector3(x, 1.4, z), surfaces: [], shadows: [], glows: [], waters: [], programme: [], clock: 0,
        lamps: [-3, 0, 3].map((d) => ({ position: [x, 2.7, z + d], target: [x, 0.9, z + d], intensity: 1, angle: 40 })),
        place: (u, y, d) => new THREE.Vector3(x - side * d, y, z + side * u),
      };
      this.bays.push(bay);
      return bay;
    };
    const wash = near(1, 2.4, points.tap1.z);
    for (let i = 0; i < 3; i += 1) this.run(wash, points[`tap${i}`], points[`pool${i}`].y, 0.011);
    const island = near(1, 0.3, points.island1.z);
    this.run(island, points.isletap0, points.islepool0.y, 0.011);
    this.run(island, points.isletap2, points.islepool2.y, 0.011);
    const radius = [0.058, 0.056, 0.056];
    for (let i = 0; i < 3; i += 1) {
      const fire = flame(radius[i]);
      fire.position.copy(points[`flame${i}`]);
      this.scene.add(fire);
      this.flames.push(fire);
    }
    const total = 11;
    const show = (product: Product, position: THREE.Vector3, index: number, reach = 4.2, cone = 24) => this.exhibits.push({ id: product.id, room: 'kitchen', title: product.title, brand: product.brand, meta: product.meta, index, total, position, reach, cone });
    show({ id: 'bio-07', title: 'Bio-07 built-in oven', brand: 'Carysil', meta: '75 L, 8.8" touch screen, with the MWO-1 microwave above' }, points.oven, 1);
    show({ id: 'miracle-bravo', title: 'Miracle hood · Bravo 90-5 hob', brand: 'Carysil', meta: 'Black glass, touch, 1350 m³/h · five brass burners on 8 mm glass' }, points.hood0, 2);
    show({ id: 'tune-t-bravo', title: 'Tune T hood · Bravo 78-4 hob', brand: 'Carysil', meta: 'Matt black, BLDC motor, Bluetooth · four brass burners' }, points.hood1, 3);
    show({ id: 'crysta-pro', title: 'Crysta Plus hood · Pro 75-3 hob', brand: 'Carysil', meta: 'Filterless, motion sensor · three brass burners, auto ignition' }, points.hood2, 4);
    show({ id: 'waltz-560-fe', title: 'Waltz 560 FE workstation sink', brand: 'Carysil', meta: 'Deep Black quartz, rose gold kit · 560 × 510 mm' }, points.waltz0, 5);
    show({ id: 'waltz-610', title: 'Waltz 610 workstation sink', brand: 'Carysil', meta: 'Metallico quartz, rose gold kit · 610 × 508 mm' }, points.waltz1, 6);
    show({ id: 'waltz-780', title: 'Waltz 780 workstation sink', brand: 'Carysil', meta: 'Snova quartz, rose gold kit · 780 × 510 mm' }, points.waltz2, 7);
    ['sink-01', 'sink-02', 'sink-03', 'sink-05'].map(find).forEach((item, i) => show(item, points[`island${i}`], 8 + i, 3, 22));
  }

  /** The last room: a wall of cast arches under the same sign that hangs on the building. */
  private buildFinale({ group }: Built) {
    this.scene.add(group);
    this.sign = buildSign(4.5, 0.3);
    this.sign.group.position.set(0, 2.95, FEATURE + 0.102);
    this.scene.add(this.sign.group);
  }

  // --------------------------------------------------------------- frame

  /**
   * Before the doors open: draw the heaviest views and time them, then choose the sharpness this
   * device can hold with room to spare. Finding out during the walk would mean stuttering first.
   */
  private calibrate() {
    const context = this.renderer.getContext();
    const pixel = new Uint8Array(4);
    const settle = () => context.readPixels(0, 0, 1, 1, context.RGBA, context.UNSIGNED_BYTE, pixel); // waits for the card
    const cost = () => {
      let worst = 0;
      for (const spot of [0, 0.42, 0.52, this.kitchen ? 0.72 : 0.25]) {
        this.target = spot;
        this.draw(0, 0.016);
        settle();
        const started = performance.now();
        for (let i = 0; i < 3; i += 1) this.draw(0, 0.016);
        settle();
        worst = Math.max(worst, (performance.now() - started) / 3);
      }
      return worst;
    };
    const least = Math.min(this.ratioCap, window.devicePixelRatio > 1.5 ? 1 : 0.75);
    for (let round = 0; round < 2; round += 1) {
      const spent = cost();
      if (spent <= FRAME_BUDGET || this.ratio <= least) break;
      this.sharpen(Math.max(least, this.ratio * Math.sqrt(FRAME_BUDGET / spent)));
    }
    this.ratioCap = this.ratio;
  }

  private sharpen(ratio: number) {
    this.ratio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(window.innerWidth, window.innerHeight, false);
  }

  /**
   * If a device slows down later (heat, a low battery), give up some sharpness. Changing it costs a
   * frame, so it waits until the visitor pauses, unless frames are already badly late.
   */
  private adapt(delta: number) {
    if (delta >= 0.1) return; // a throttled or backgrounded tab, not a slow device
    this.frameAverage += (delta - this.frameAverage) * 0.04;
    this.frameClock += delta;
    if (this.frameClock < 2.5) return;
    const resting = Math.abs(this.placeSpeed) < 0.0004;
    if (!resting && this.frameAverage < 1 / 34) return;
    if (this.frameAverage > 1 / 50 && this.ratio > 0.75) this.sharpen(Math.max(0.75, this.ratio - 0.25));
    else if (this.frameAverage < 1 / 57 && this.ratio < this.ratioCap) this.sharpen(Math.min(this.ratioCap, this.ratio + 0.25));
    else return;
    this.frameClock = 0;
  }

  /**
   * A critically damped spring toward the target: starts and stops softly, never overshoots.
   * Browsers report frame times that wobble by a millisecond or two around the screen's real
   * beat; followed literally, that wobble shows as a tremble. So the spring keeps to the beat.
   */
  private glide(delta: number) {
    const goal = this.goal();
    if (this.still) { this.place = goal; return; }
    const steady = Math.abs(delta - this.beat) < this.beat * 0.4;
    if (steady) this.beat += (delta - this.beat) * 0.06; else if (delta < 0.05) this.beat += (delta - this.beat) * 0.2;
    const step = steady ? this.beat : delta;
    const omega = 2 / GLIDE;
    const change = this.place - goal;
    const pull = (this.placeSpeed + omega * change) * step;
    const decay = Math.exp(-omega * step);
    this.placeSpeed = (this.placeSpeed - omega * pull) * decay;
    this.place = goal + (change + pull) * decay;
  }

  /** Draw only the part of the building that can be seen from here; the rest costs nothing. */
  private cull(z: number, sideways: boolean) {
    // Past the end of the haze nothing shows, and from inside a bay there is only the bay and what it faces.
    const ahead = z > 2 ? Math.max(52, z + 45) : sideways && this.camera.aspect < 2 ? 17 : Math.min(62, this.fog.far + 4);
    const behind = z > 2 ? 60 : 17;
    for (const room of this.rooms) {
      const gap = Math.max(z - room.to, 0); // how far ahead it begins
      const past = Math.max(room.from - z, 0); // how far behind it ends
      room.object.visible = gap < (room.near ? Math.min(ahead, 24) : ahead) && past < behind;
    }
  }

  render(time: number, delta: number) {
    if (!this.warmed) return;
    this.adapt(delta);
    this.draw(time, delta);
  }

  private draw(time: number, delta: number) {
    if (!this.built) return;
    this.frame += 1;
    this.glide(delta);
    const state = this.walk.along(this.place, this.state);
    const z = state[2];

    this.pointerEase.lerp(this.pointer, this.still ? 0 : 1 - Math.exp(-delta * 3));
    const inGallery = smooth(-2, -6, z) * (1 - smooth(-35, -39, z));
    const drift = this.still ? 0 : Math.sin(z * 0.21) * 0.32 * this.spread * inGallery;
    this.eye.set(state[0] + drift, state[1], z);
    const level = Math.cos(state[4]) * state[5];
    this.gaze.set(this.eye.x - drift + Math.sin(state[3]) * level, state[1] + Math.sin(state[4]) * state[5], z - Math.cos(state[3]) * level);

    // What the visitor is looking at: the closest thing near the line of sight.
    const forward = this.scratch.copy(this.gaze).sub(this.eye).normalize();
    let nearest: Exhibit | null = null;
    let best = Infinity;
    let activeScore = Infinity;
    for (const exhibit of this.exhibits) {
      const dx = exhibit.position.x - this.eye.x;
      const dy = exhibit.position.y - this.eye.y;
      const dz = exhibit.position.z - this.eye.z;
      const distance = Math.hypot(dx, dy, dz);
      if (distance > exhibit.reach || distance < 0.4) continue;
      const cosine = (dx * forward.x + dy * forward.y + dz * forward.z) / distance;
      const angle = Math.acos(Math.min(1, Math.max(-1, cosine))) * 57.2958;
      if (angle > exhibit.cone) continue;
      const score = angle / exhibit.cone + distance / exhibit.reach;
      if (exhibit === this.active) activeScore = score;
      if (score < best) { best = score; nearest = exhibit; }
    }
    // Hysteresis: the caption stays put unless another product is clearly the one in view.
    if (this.active && activeScore < Infinity && nearest !== this.active && best > activeScore - 0.14) nearest = this.active;
    if (nearest !== this.active) { this.active = nearest; this.onExhibit(nearest); }

    // In the gallery the head turns a little toward each slab.
    const lookGoal = nearest && nearest.room === 'stone' ? nearest.position.x * this.turn : 0;
    this.lookX = mix(this.lookX, lookGoal, this.still ? 1 : 1 - Math.exp(-delta * 2.2));
    // Pointer parallax, applied across the view whichever way the camera faces.
    const rightX = -forward.z;
    const rightZ = forward.x;
    const sway = this.pointerEase.x * 0.5;
    this.camera.position.set(this.eye.x + rightX * this.pointerEase.x * 0.1, this.eye.y + this.pointerEase.y * 0.04, this.eye.z + rightZ * this.pointerEase.x * 0.1);
    // Out on the street the building is seen the way an architect would photograph it: the camera
    // held level and the lens shifted up, so walls stay upright. It becomes an ordinary view at the steps.
    const shift = Math.max(smooth(7, 17, z), smooth(KITCHEN_END - 1, FEATURE + 12.5, z));
    const flat = Math.hypot(this.gaze.x - this.eye.x, this.gaze.z - this.eye.z);
    const rise = (this.gaze.y - this.eye.y) / flat;
    this.camera.lookAt(this.gaze.x + this.lookX + rightX * sway, mix(this.gaze.y, this.eye.y, shift) + this.pointerEase.y * 0.25, this.gaze.z + rightZ * sway);
    const lens = (rise * shift) / this.tanV;
    if (this.camera.projectionMatrix.elements[9] !== lens) {
      this.camera.projectionMatrix.elements[9] = lens;
      this.camera.projectionMatrixInverse.copy(this.camera.projectionMatrix).invert();
    }

    // Each tap's stream is a flat ribbon, so it is kept turned toward the visitor.
    const yaw = Math.atan2(-forward.x, -forward.z);
    for (const water of this.streams) water.rotation.y = yaw;
    // Gas flames flicker.
    if (!this.still) this.flames.forEach((fire, i) => { fire.scale.set(1, 0.85 + 0.3 * Math.abs(Math.sin(time * 19 + i * 1.7) * Math.sin(time * 7.3 + i)), 1); });

    // The shopfront doors slide apart as the visitor walks up.
    this.facade.update(z);

    // Light changes from night stone to the bright hall and back.
    const tone = toneAt(z);
    const outside = smooth(-3, 6, z);
    this.fog.color.copy(INK).lerp(IVORY, tone).lerp(DUSK, outside);
    (this.scene.background as THREE.Color).copy(this.fog.color);
    this.sky.visible = z > -8;
    // The last room is seen whole: almost no haze between the visitor and the wall.
    const finale = smooth(KITCHEN_END + 0.5, KITCHEN_END - 2.5, z);
    this.fog.near = mix(mix(mix(4, 9, tone), 62, outside), 22, finale);
    this.fog.far = mix(mix(mix(27, 48, tone), 150, outside), 90, finale);
    this.farEnd.visible = z > -52 || !this.kitchen;
    (this.farEnd.material as THREE.MeshBasicMaterial).opacity = this.kitchen ? smooth(-52, -26, z) : 1;
    // The page chrome turns dark-on-light in the bright gallery, and back for the night outside, the kitchen and the finale.
    // The rain room's dark stone takes light text, like the night outside.
    const rainLevel = this.bays.length > 0 ? smooth(13, 5.2, this.eye.distanceTo(this.bays[0].mouth)) : 0;
    this.inRain = this.inRain ? rainLevel > 0.5 : rainLevel > 0.64;
    const inRain = this.inRain;
    const light = z < -1.5 && z > KITCHEN.z + 1.5 && !inRain;
    if (light !== this.light) { this.light = light; this.onTone(light); }

    // Spotlights come up as the visitor approaches each slab, and the closing wall.
    for (const slab of this.slabs) this.lightSlab(slab, smooth(14, 5, z - slab.z));
    const arrival = smooth(FINALE.length + 6, 11, z - FEATURE);
    this.finale?.setLevel(0.8 + 0.2 * arrival);
    this.sign?.setLevel(0.4 + 0.6 * arrival);

    // Each bay lights up, and its water turns on, as the visitor arrives.
    const step = this.still ? 10 : delta;
    let atBay: { bay: Bay; level: number } | null = null;
    for (const bay of this.bays) {
      const level = smooth(13, 5.2, this.eye.distanceTo(bay.mouth));
      if (!atBay || level > atBay.level) atBay = { bay, level };
      for (const surface of bay.surfaces) setLevel(surface, 0.3 + 0.7 * level);
      for (const shadow of bay.shadows) shadow.opacity = (shadow.userData.strength ?? 0.6) * (0.4 + 0.6 * level);
      for (const entry of bay.glows) entry.material.opacity = entry.opacity * level;
      const running = level > 0.82;
      for (const entry of this.mirrors) if (entry.bay === bay) entry.glass.visible = level > 0.45;
      for (const water of bay.waters) { water.setOn(running); water.tick(time, step); }
      if (bay.programme.length) {
        const total = bay.programme.reduce((sum, entry) => sum + entry.seconds, 0);
        bay.clock = running ? (bay.clock + delta) % total : 0;
        let elapsed = 0;
        for (const entry of bay.programme) {
          const current = running && bay.clock >= elapsed && bay.clock < elapsed + entry.seconds;
          for (const water of entry.waters) { water.setOn(current); water.tick(time, step); }
          elapsed += entry.seconds;
        }
      }
    }

    this.cull(z, Math.abs(Math.sin(state[3])) > 0.75 && z > WING_END + 2);

    // The model lights follow the visitor to the bay they are at.
    if (atBay) {
      const { bay, level } = atBay;
      if (this.rig.bay !== bay) {
        this.rig.bay = bay;
        bay.lamps.forEach((lamp, i) => {
          this.rig.spots[i].position.set(...lamp.position);
          this.rig.spots[i].target.position.set(lamp.target[0] - bay.side * 1.4, lamp.target[1] * 0.6, lamp.target[2]);
          this.rig.spots[i].target.updateMatrixWorld();
        });
        this.rig.fill.position.set(bay.side * (HALF - 0.2), 2.4, bay.centre);
      }
      for (const spot of this.rig.spots) spot.intensity = 16 * (0.25 + 0.75 * level);
      this.rig.fill.intensity = 5 * (0.3 + 0.7 * level);
      this.scene.environmentIntensity = 0.35 + 0.3 * level;
    }

    this.renderer.render(this.scene, this.camera);
  }

  private lightSlab(slab: Slab, level: number) {
    setLevel(slab.front, 0.62 + 0.38 * level);
    slab.mirror.color.setScalar((0.62 + 0.38 * level) * 0.55);
    if (slab.pool) slab.pool.opacity = level;
  }
}
