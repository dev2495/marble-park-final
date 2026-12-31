// The Marble Park sign: the monogram, the name and the line under it, as lit
// letters standing off the wall. One sign, used on the building and inside it.
import * as THREE from 'three';
import { DECAL, canvasTexture, flat, glow, glowTexture } from './kit';

/** The monogram's three strokes, in the units of the logo drawing (1337 wide, 830 tall, y down). */
function strokes() {
  const line = (points: Array<[number, number]>) => points.map(([x, y]) => new THREE.Vector2(x, y));
  const curve = new THREE.CubicBezierCurve(new THREE.Vector2(715, 180), new THREE.Vector2(790, 85), new THREE.Vector2(890, 22), new THREE.Vector2(990, 22));
  const sweep = [
    ...line([[210, 830]]),
    ...curve.getPoints(22),
    ...Array.from({ length: 64 }, (_, i) => {
      const angle = THREE.MathUtils.degToRad(-90 + (192.9 * (i + 1)) / 64);
      return new THREE.Vector2(990 + Math.cos(angle) * 325, 347 + Math.sin(angle) * 325);
    }),
  ];
  return [line([[24, 830], [24, 62], [367, 512]]), sweep, line([[818, 265], [818, 830]])];
}

/** A flat band of the given width following the points, mitred at its corners, as a solid. */
function band(points: THREE.Vector2[], width: number, depth: number) {
  const left: THREE.Vector2[] = [];
  const right: THREE.Vector2[] = [];
  points.forEach((point, i) => {
    const into = points[i].clone().sub(points[Math.max(0, i - 1)]).normalize();
    const out = points[Math.min(points.length - 1, i + 1)].clone().sub(points[i]).normalize();
    if (i === 0) into.copy(out);
    if (i === points.length - 1) out.copy(into);
    const normal = new THREE.Vector2(-(into.y + out.y), into.x + out.x).normalize();
    const mitre = Math.min(3.2, 1 / Math.max(0.2, normal.dot(new THREE.Vector2(-into.y, into.x))));
    left.push(point.clone().addScaledVector(normal, (width / 2) * mitre));
    right.push(point.clone().addScaledVector(normal, (-width / 2) * mitre));
  });
  return new THREE.ExtrudeGeometry(new THREE.Shape([...left, ...right.reverse()]), { depth, bevelEnabled: false });
}

function lettering(text: string, weight: number, spacing: number, width: number, height: number, colour: THREE.Color) {
  const texture = canvasTexture(2048, 256, (context) => {
    // Set to fill the board exactly, whatever font the device ends up with.
    const measure = (size: number) => {
      context.font = `${weight} ${size}px "Manrope Variable", Manrope, sans-serif`;
      return [...text].reduce((sum, ch) => sum + context.measureText(ch).width, 0) + spacing * size * (text.length - 1);
    };
    const size = 100 * (2028 / measure(100));
    measure(size);
    const cap = context.measureText('M').actualBoundingBoxAscent;
    context.fillStyle = '#fff';
    context.textBaseline = 'alphabetic';
    context.scale(1, 236 / cap);
    let x = 10;
    for (const ch of text) { context.fillText(ch, x, (246 * cap) / 236); x += context.measureText(ch).width + spacing * size; }
  });
  texture.anisotropy = 8;
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false, fog: false, toneMapped: false, ...DECAL });
  material.color = colour;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
  mesh.renderOrder = 2;
  return mesh;
}

export type Sign = { group: THREE.Group; setLevel(level: number): void };

/**
 * The sign, `width` metres across its name, centred on the origin and facing +z,
 * with z = 0 on the wall behind it. `halo` is how strongly it lights that wall.
 */
export function buildSign(width: number, halo: number): Sign {
  const group = new THREE.Group();
  const unit = width / 8.25;
  const face = new THREE.MeshBasicMaterial({ color: '#fff1d8', fog: false, toneMapped: false });
  const edge = flat('#c08e4e', { fog: false });
  const scale = (2.75 * unit) / 1337;
  for (const points of strokes()) {
    const mark = new THREE.Mesh(band(points, 62, 0.055 / scale), [face, edge]);
    mark.scale.set(scale, -scale, scale);
    // The drawing's y runs down, so the solid is mirrored; draw both faces.
    mark.position.set(-668 * scale, 2.3 * unit, 0.05);
    group.add(mark);
  }
  face.side = THREE.DoubleSide;
  edge.side = THREE.DoubleSide;
  const name = lettering('MARBLE PARK', 700, 0.13, width, 0.8 * unit, face.color);
  name.position.set(0, -0.35 * unit, 0.07);
  const line = lettering('TILES  |  STONE  |  SURFACES', 600, 0.16, 7.5 * unit, 0.33 * unit, face.color);
  line.position.set(0, -1.28 * unit, 0.05);
  const spillTexture = glowTexture('rgba(255,186,112,0.5)', 'rgba(255,186,112,0)');
  const spill = glow(spillTexture, halo);
  const low = new THREE.Mesh(new THREE.PlaneGeometry(10.6 * unit, 2.8 * unit), spill);
  low.position.set(0, -0.45 * unit, 0.012);
  const high = new THREE.Mesh(new THREE.PlaneGeometry(4.4 * unit, 3.4 * unit), spill);
  high.position.set(0, 1.4 * unit, 0.012);
  group.add(name, line, low, high);
  const cream = new THREE.Color('#fff1d8');
  const warm = new THREE.Color('#c08e4e');
  return {
    group,
    setLevel(level) {
      face.color.copy(cream).multiplyScalar(0.12 + 0.88 * level);
      edge.color.copy(warm).multiplyScalar(0.12 + 0.88 * level);
      spill.opacity = halo * level;
    },
  };
}
