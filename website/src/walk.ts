// The walk itself: where the camera goes, which way it faces, and how much
// scrolling each step of it takes. No drawing here, so it can be checked alone.
import type { Strip } from './lit';

export const LOBBY_BACK = -3; // the gallery corridor begins here, behind the shopfront

export const HALF = 3.6; // half-width of the corridor
export const CEILING = 5.2;
export const WING_END = -70; // gallery and bath wing share one corridor
export const KITCHEN_END = -98;
export const FEATURE = -116; // the closing wall
export const ENTRY = LOBBY_BACK; // the gallery begins behind the shopfront lobby
export const CORRIDOR_STRIP: Strip = { x: 0, y: 5.18, from: ENTRY, to: WING_END, colour: '#ffe4bd' };
export const KITCHEN_STRIP: Strip = { x: 1.7, y: 5.38, from: WING_END - 0.5, to: KITCHEN_END, colour: '#ffffff' };

// The three display bays: which wall, where along the corridor, how wide.
export const RAIN = { side: -1 as const, centre: -46, width: 6.4, depth: 2.6, out: 1.25, height: 3.3 };
export const VANITY = { side: 1 as const, centre: -54.5, width: 6.4, depth: 2.8 };
export const FORM = { side: -1 as const, centre: -63, width: 6.4, depth: 1.8 };

// Kitchen stations along the side walls: Waltz workstations on the right, cooking on the left.
// Both rows stand alongside the island, inside the kitchen's original length.
export const WORKSTATIONS = [-76.6, -80.6, -84.6];
export const OVEN_Z = -75.5;
export const COOKING = [-79.1, -82.9, -86.7];

/**
 * The walk is laid out on its own scale and then normalised, so a room can be
 * given more time without retiming everything after it. TIMELINE is its length.
 */
export const TIMELINE = 1.245;
const RAW_STOPS = { arrival: 0, stone: 0.12, rain: 0.365, basin: 0.498, form: 0.775, kitchen: 0.918, visit: 1.2 };
// Where each room begins on the rail, for the side navigation.
export const STOPS = Object.fromEntries(Object.entries(RAW_STOPS).map(([key, value]) => [key, value / TIMELINE])) as typeof RAW_STOPS;

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/**
 * The camera rail: progress, eye x y z, look-at x y z. It is rebuilt for the
 * shape of the screen, so each display is framed whole on a wide monitor and
 * on a phone alike. `tanH` is the tangent of half the horizontal field of view.
 */
export function makeRail(tanH: number, tanV: number): number[][] {
  const stand = (width: number, min: number, max: number) => Math.min(max, Math.max(min, width / (2 * tanH)));
  // The street: far enough back to take in the whole frontage (on a phone, the doors and the sign).
  const portrait = tanH < 0.62;
  const startZ = 0.4 + Math.min(36, Math.max(15.5, (portrait ? 12.4 : 35) / (2 * tanH), 8.2 / tanV));
  const sx = portrait ? 5.4 : 0;
  // Rain room: stand back far enough to see all five showers, then drift across and in.
  const rainPlane = -(HALF + RAIN.depth) + RAIN.out;
  // On a tall screen that would leave the room small, so it closes in and pans a little instead.
  const whole = 7 / (2 * tanH);
  const tall = (RAIN.height + 0.3) / (2 * tanV * 0.62);
  const rainStand = Math.min(7.9, Math.max(3.5, whole <= tall * 1.1 ? whole : tall));
  const rainX = rainPlane + rainStand;
  const rainPan = Math.max(0.4, (7 - 2 * rainStand * tanH) / 2 + 0.25);
  // Vanity: a little above counter height, the way basins are seen when you walk up to them.
  // Portrait screens stand closer (framed on height) and pan along the counter instead.
  const vanityWall = HALF + VANITY.depth;
  const basinStand = Math.min(stand(4.4, 2.3, 6), Math.max(2.3, 1.8 / (2 * tanV * 0.6)));
  const basinX = vanityWall - 0.3 - basinStand;
  const basinY = 0.86 + Math.min(0.85, basinStand * 0.32);
  const basinPan = Math.max(1.2, (4.7 - 2 * basinStand * tanH) / 2);
  // Standing basins on the side walls of the vanity: turn to one wall, then the other.
  const cheekStand = Math.min(3.5, Math.max(stand(2.1, 2.3, 3.5), 2.3 / (2 * tanV * 0.8)));
  const cheekX = vanityWall - 1.65;
  const zL = VANITY.centre - VANITY.width / 2;
  const zR = VANITY.centre + VANITY.width / 2;
  const wall = -(HALF + FORM.depth);
  // Close enough to each WC to read its glaze and form, its flush plate in frame.
  const wcX = Math.min(HALF - 0.6, wall + 0.2 + Math.min(3.2, Math.max(stand(1.5, 1.9, 3.2), 1.25 / (2 * tanV * 0.75))));
  // Kitchen side walls: close enough to read a sink or a hob, back enough for the hood above it.
  // Capped so the island's pendants never come between the visitor and the wall.
  const workStand = Math.min(2.7, Math.max(stand(1.6, 1.7, 3), 1.3 / (2 * tanV * 0.7)));
  const cookStand = Math.min(2.6, Math.max(stand(1.9, 2.1, 3.4), 2.3 / (2 * tanV * 0.85)));
  // Closing wall: as close as still shows its full width.
  const finish = FEATURE + Math.max(stand(14.6, 9, 13.5), 6.6 / (2 * tanV * 0.72));
  // A row of stations seen one at a time: a short pause at each, a smooth move between.
  const dwell = (from: number, to: number, zs: number[], view: (z: number) => number[]) => {
    const step = (to - from) / (zs.length - 0.45);
    return zs.flatMap((z, i) => [
      [from + step * i, ...view(z + 0.12)],
      [from + step * (i + 0.55), ...view(z - 0.12)],
    ]);
  };
  const raw = [
    [0.0, sx, 1.65, startZ, sx, 5.7, 0],
    [0.05, sx * 0.4, 1.7, 10.5, sx * 0.25, 3.6, 0],
    [0.088, 0, 1.7, 3.6, 0, 2.1, -5],
    [0.12, 0, 1.65, -3.6, 0, 1.7, -10.6],
    [0.35, 0, 1.65, -38.6, 0, 1.65, -45.6],
    [0.38, rainX * 0.5, 1.65, -42.4, -6.2, 1.7, -45.4],
    [0.405, rainX, 1.62, RAIN.centre + rainPan, -6.2, 1.82, RAIN.centre + rainPan * 0.8],
    [0.475, rainX - 0.5, 1.6, RAIN.centre - rainPan, -6.2, 1.72, RAIN.centre - rainPan * 0.8],
    [0.505, mix(0.2, basinX, 0.35), 1.72, -50.4, vanityWall - 1.2, 1.25, -52.6],
    [0.53, basinX, basinY, VANITY.centre + basinPan, vanityWall - 0.18, 1.12, VANITY.centre + basinPan * 0.92],
    [0.605, basinX, basinY, VANITY.centre - basinPan, vanityWall - 0.18, 1.12, VANITY.centre - basinPan * 0.92],
    [0.635, cheekX - 0.1, 1.45, zL + cheekStand + 0.2, cheekX + 0.1, 1.12, zL],
    [0.668, cheekX + 0.1, 1.42, zL + cheekStand - 0.15, cheekX - 0.1, 1.08, zL],
    [0.69, cheekX, 1.5, VANITY.centre - 0.3, vanityWall + 0.6, 1.3, VANITY.centre],
    [0.712, cheekX - 0.1, 1.45, zR - cheekStand - 0.2, cheekX + 0.1, 1.12, zR],
    [0.745, cheekX + 0.1, 1.42, zR - cheekStand + 0.15, cheekX - 0.1, 1.08, zR],
    [0.765, 2.4, 1.6, -55.6, -1, 1.25, -61],
    // The WC wall in a three-quarter view, drifting along it.
    [0.78, -0.3, 1.55, -58.6, wall, 0.8, -61.2],
    ...dwell(0.805, 0.875, [1.5, 0.5, -0.5, -1.5].map((k) => FORM.centre + k * 1.42), (z) => [wcX, 1.18, z + 0.45, wall + 0.2, 0.55, z - 0.05]),
    [0.91, 0, 1.65, -67.6, 0, 1.6, -75],
    // The cooking wall on the left, across to the Waltz workstations on the right, then over the island.
    [0.932, -0.8, 1.7, -72.6, -4.8, 1.4, -75.2],
    ...dwell(0.945, 1.018, [OVEN_Z, ...COOKING], (z) => [-4.55 + cookStand, 1.72, z + 0.7, -4.8, 1.45, z - 0.1]),
    [1.032, 0, 1.75, -88, 0, 1.4, -96],
    ...dwell(1.045, 1.11, WORKSTATIONS.slice().reverse(), (z) => [4.5 - workStand, 1.72, z - 0.7, 4.62, 0.95, z + 0.1]),
    [1.135, 0, 2.3, -73.6, 0, 0.5, -77.2],
    [1.165, 0, 2.3, -80.2, 0, 0.5, -83.8],
    [1.2, 0, 1.7, KITCHEN_END - 3.2, 0, 2.5, KITCHEN_END - 12],
    [TIMELINE, 0, 1.7, finish, 0, 2.75, FEATURE],
  ];
  return raw.map(([at, ...rest]) => [at / TIMELINE, ...rest]);
}

/** Raw position on the rail for each step of scrolling, so the picture moves at an even pace. */
export type Pace = {
  /** Rail position for a scroll position (both 0 to 1). */
  toRail(scroll: number): number;
  /** Scroll position for a rail position. */
  toScroll(rail: number): number;
  /** Length of the walk, in screens of scrolling. */
  screens: number;
};

const DEG = Math.PI / 180;
const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

export class Walk {
  /** progress, x, y, z, heading, pitch, distance to what is being looked at */
  private keys: number[][];
  readonly pace: Pace;

  constructor(tanH: number, tanV: number) {
    // The rail is written as look-at points; the camera follows headings instead. Easing between
    // look-at points on either side of the visitor whips the view round as the point passes them,
    // while easing the heading turns it evenly.
    let heading = 0;
    this.keys = makeRail(tanH, tanV).map(([at, x, y, z, lx, ly, lz]) => {
      const dx = lx - x;
      const dy = ly - y;
      const dz = lz - z;
      const flat = Math.hypot(dx, dz);
      heading += wrap(Math.atan2(dx, -dz) - heading);
      return [at, x, y, z, heading, Math.atan2(dy, flat), Math.min(9, Math.max(2, Math.hypot(flat, dy)))];
    });
    this.pace = this.measure();
  }

  /** Smooth path through the keyframes: monotone cubic, so the camera never overshoots a key and drifts back. */
  at(progress: number, out: number[]) {
    const keys = this.keys;
    const p = Math.min(1, Math.max(0, progress));
    let i = 0;
    while (i < keys.length - 2 && p > keys[i + 1][0]) i += 1;
    const a = keys[i];
    const b = keys[i + 1];
    const before = keys[i - 1];
    const after = keys[i + 2];
    const span = b[0] - a[0];
    const t = (p - a[0]) / span;
    const t2 = t * t;
    const t3 = t2 * t;
    for (let c = 1; c <= 6; c += 1) {
      const slope = (b[c] - a[c]) / span;
      const ma = before ? tangent((a[c] - before[c]) / (a[0] - before[0]), slope, a[0] - before[0], span) : slope;
      const mb = after ? tangent(slope, (after[c] - b[c]) / (after[0] - b[0]), span, after[0] - b[0]) : slope;
      out[c - 1] = (2 * t3 - 3 * t2 + 1) * a[c] + (t3 - 2 * t2 + t) * span * ma + (-2 * t3 + 3 * t2) * b[c] + (t3 - t2) * span * mb;
    }
    return out;
  }

  /**
   * How fast the picture moves at each point (turning, plus travel seen at the
   * distance of what is being looked at), and from it how much scrolling each
   * piece of the rail is given: no piece may rush past, and none may stand still.
   */
  private measure(): Pace {
    const N = 3000;
    const FASTEST = 190 * DEG; // of picture movement in one screen of scrolling
    const SLOWEST = 60 * DEG;
    const RAW = 12; // screens for the whole rail before evening out
    const cost = new Float64Array(N);
    let last = this.at(0, []).slice();
    for (let i = 0; i < N; i += 1) {
      const next = this.at((i + 1) / N, []).slice();
      const travel = Math.hypot(next[0] - last[0], next[1] - last[1], next[2] - last[2]) / next[5];
      const turn = Math.hypot((next[3] - last[3]) * Math.cos(next[4]), next[4] - last[4]);
      const flow = travel + turn;
      cost[i] = Math.max(flow / FASTEST, Math.min(RAW / N, flow / SLOWEST));
      last = next;
    }
    // Changes of pace are themselves eased, over roughly a third of a screen either way.
    const eased = new Float64Array(N);
    const reach = 60;
    for (let i = 0; i < N; i += 1) {
      let sum = 0;
      let weight = 0;
      for (let k = -reach; k <= reach; k += 1) {
        const j = i + k;
        if (j < 0 || j >= N) continue;
        const w = Math.exp(-4 * (k / reach) ** 2);
        sum += cost[j] * w;
        weight += w;
      }
      eased[i] = sum / weight;
    }
    const table = new Float64Array(N + 1);
    for (let i = 0; i < N; i += 1) table[i + 1] = table[i] + eased[i];
    const screens = table[N];
    for (let i = 0; i <= N; i += 1) table[i] /= screens;
    return {
      screens,
      toScroll(rail) {
        const x = Math.min(1, Math.max(0, rail)) * N;
        const i = Math.min(N - 1, Math.floor(x));
        return mix(table[i], table[i + 1], x - i);
      },
      toRail(scroll) {
        const s = Math.min(1, Math.max(0, scroll));
        let low = 0;
        let high = N;
        while (high - low > 1) {
          const middle = (low + high) >> 1;
          if (table[middle] <= s) low = middle; else high = middle;
        }
        return (low + (s - table[low]) / Math.max(1e-12, table[high] - table[low])) / N;
      },
    };
  }
}

/** Fritsch-Carlson tangent: zero where the direction reverses, otherwise a weighted harmonic mean. */
function tangent(left: number, right: number, before: number, after: number) {
  if (left * right <= 0) return 0;
  const w1 = 2 * after + before;
  const w2 = after + 2 * before;
  return (w1 + w2) / (w1 / left + w2 / right);
}
