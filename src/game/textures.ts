import * as THREE from 'three';
import { makeRng, TAU } from './utils';
import type { BuildingStyle } from './city';

function canvas2d(width: number, height: number): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  return { canvas, ctx };
}

function toTexture(canvas: HTMLCanvasElement, srgb: boolean): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Wet, panel-built metal deck. One tile repeats across the whole arena. */
export function createFloorTextures(): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 1024;
  const rng = makeRng(90210);
  const albedo = canvas2d(size, size);
  const rough = canvas2d(size, size);
  const a = albedo.ctx;
  const r = rough.ctx;

  a.fillStyle = '#12161c';
  a.fillRect(0, 0, size, size);
  r.fillStyle = 'rgb(118,118,118)';
  r.fillRect(0, 0, size, size);

  const flecks = ['242, 234, 216', '63, 125, 131', '187, 138, 69', '178, 92, 61'];

  const cells = 4;
  const cs = size / cells;
  for (let y = 0; y < cells; y++) {
    for (let x = 0; x < cells; x++) {
      const px = x * cs;
      const py = y * cs;
      const v = 14 + Math.floor(rng() * 10);
      a.fillStyle = `rgb(${v + 2}, ${v + 5}, ${v + 8})`;
      a.fillRect(px + 3, py + 3, cs - 6, cs - 6);

      // Inner inset panel
      a.strokeStyle = 'rgba(63, 125, 131, 0.32)';
      a.lineWidth = 2;
      a.strokeRect(px + 20, py + 20, cs - 40, cs - 40);
      a.fillStyle = 'rgba(10, 14, 18, 0.6)';
      a.fillRect(px + 30, py + 30, cs - 60, cs - 60);

      // Panel seam
      a.strokeStyle = 'rgba(8, 9, 11, 0.95)';
      a.lineWidth = 7;
      a.strokeRect(px + 2, py + 2, cs - 4, cs - 4);
      a.strokeStyle = 'rgba(242, 234, 216, 0.16)';
      a.lineWidth = 1.5;
      a.strokeRect(px + 6, py + 6, cs - 12, cs - 12);

      // Corner bolts
      for (const [bx, by] of [
        [px + 14, py + 14],
        [px + cs - 14, py + 14],
        [px + 14, py + cs - 14],
        [px + cs - 14, py + cs - 14],
      ]) {
        a.fillStyle = 'rgba(242, 234, 216, 0.42)';
        a.beginPath();
        a.arc(bx, by, 3, 0, TAU);
        a.fill();
        a.fillStyle = 'rgba(15, 14, 12, 0.7)';
        a.beginPath();
        a.arc(bx + 1, by + 1, 1.6, 0, TAU);
        a.fill();
      }

      // Vent slots or hazard panel on some tiles
      if (rng() > 0.55) {
        a.fillStyle = 'rgba(8, 9, 11, 0.5)';
        for (let i = 0; i < 5; i++) a.fillRect(px + 50, py + 64 + i * 11, 100, 5);
      }
      if (rng() > 0.72) {
        a.save();
        a.beginPath();
        a.rect(px + cs - 104, py + cs - 66, 74, 26);
        a.clip();
        a.fillStyle = 'rgba(187, 138, 69, 0.78)';
        a.fillRect(px + cs - 104, py + cs - 66, 74, 26);
        a.fillStyle = 'rgba(38, 35, 31, 0.94)';
        for (let i = -4; i < 10; i++) {
          a.beginPath();
          a.moveTo(px + cs - 104 + i * 16, py + cs - 40);
          a.lineTo(px + cs - 96 + i * 16, py + cs - 66);
          a.lineTo(px + cs - 88 + i * 16, py + cs - 66);
          a.lineTo(px + cs - 96 + i * 16, py + cs - 40);
          a.closePath();
          a.fill();
        }
        a.restore();
      }

      // Per-panel roughness variation
      const rv = 104 + Math.floor(rng() * 54);
      r.fillStyle = `rgb(${rv},${rv},${rv})`;
      r.fillRect(px + 4, py + 4, cs - 8, cs - 8);
      // Seams are rough
      r.strokeStyle = 'rgb(215,215,215)';
      r.lineWidth = 8;
      r.strokeRect(px + 3, py + 3, cs - 6, cs - 6);
    }
  }

  // Fine grain
  for (let i = 0; i < 16000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const bright = rng() > 0.45;
    a.fillStyle = bright
      ? `rgba(${flecks[Math.floor(rng() * flecks.length)], 0.06})`
      : 'rgba(8, 9, 11, 0.08)';
    const s = rng() * 2.2 + 0.4;
    a.fillRect(x, y, s, s);
  }

  // Scuffs / streaks
  for (let i = 0; i < 70; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 20 + rng() * 110;
    const ang = (rng() - 0.5) * 0.5 + (rng() > 0.5 ? 0 : Math.PI / 2);
    const g = a.createLinearGradient(x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    const scuff = flecks[Math.floor(rng() * flecks.length)];
    g.addColorStop(0, `rgba(${scuff}, 0)`);
    g.addColorStop(0.5, `rgba(${scuff}, 0.11)`);
    g.addColorStop(1, `rgba(${scuff}, 0)`);
    a.strokeStyle = g;
    a.lineWidth = 0.8 + rng() * 1.6;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    a.stroke();

    // Matching roughness streak
    r.strokeStyle = 'rgba(40, 40, 40, 0.35)';
    r.lineWidth = 2;
    r.beginPath();
    r.moveTo(x, y);
    r.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    r.stroke();
  }

  // Wet puddles: smooth (low roughness) blobs with soft edges
  for (let i = 0; i < 16; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 55 + rng() * 150;
    const g = r.createRadialGradient(x, y, rad * 0.15, x, y, rad);
    g.addColorStop(0, 'rgba(22, 22, 22, 0.92)');
    g.addColorStop(0.55, 'rgba(34, 34, 34, 0.65)');
    g.addColorStop(1, 'rgba(60, 60, 60, 0)');
    r.fillStyle = g;
    r.beginPath();
    r.ellipse(x, y, rad, rad * (0.5 + rng() * 0.4), rng() * Math.PI, 0, TAU);
    r.fill();

    // Darken albedo slightly in the puddle
    const ag = a.createRadialGradient(x, y, rad * 0.1, x, y, rad);
    ag.addColorStop(0, 'rgba(6, 8, 12, 0.46)');
    ag.addColorStop(1, 'rgba(6, 8, 12, 0)');
    a.fillStyle = ag;
    a.beginPath();
    a.ellipse(x, y, rad, rad * 0.75, rng() * Math.PI, 0, TAU);
    a.fill();
  }

  const map = toTexture(albedo.canvas, true);
  const roughnessMap = toTexture(rough.canvas, false);
  map.repeat.set(3, 3);
  roughnessMap.repeat.set(3, 3);
  return { map, roughnessMap };
}

// ------------------------------------------------------------------ per-style wall material swatches

/** Coloured-pencil palette for the distant skyline tile (RGB triples on dark warm ink). */
const P = {
  ink: '38, 35, 31',
  cream: '242, 234, 216',
  teal: '63, 125, 131',
  prussian: '62, 95, 133',
  ochre: '187, 138, 69',
  terracotta: '178, 92, 61',
  rose: '169, 88, 104',
};

const pc = (color: string, alpha = 1): string => `rgba(${color}, ${alpha})`;
const TILE = 256;
/** Deep shadow tone for recessed grooves and cracks. */
const DARK = '8, 8, 10';

/**
 * Wall swatch tones: near-neutral graphite / chalk greys.
 *
 * The sketch pass floods any pixel with linear saturation above ~0.26 (and
 * l > ~0.09) with a saturated coloured-pencil fill, and these swatches repeat
 * every 2.5 m — so wall bases stay dark neutral grey and every mark stays a
 * near-neutral grey/cream: the walls render as paper + ink/graphite linework,
 * never as coloured patches that tile into window-like grids.
 */
const W = {
  chalk: '211, 209, 205',
  light: '197, 196, 193',
  line: '181, 181, 179',
  cool: '172, 181, 188',
  mid: '124, 124, 123',
  dim: '88, 88, 87',
};

/** Diagonal pencil hatching clipped to a rectangle. */
function hatchRect(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  x: number,
  y: number,
  w: number,
  h: number,
  color: string,
  alpha: number,
  spacing: number,
  angle: number,
  lw = 1,
): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const diag = Math.hypot(w, h);
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = Math.cos(angle);
  const dy = Math.sin(angle);
  const nx = -dy;
  const ny = dx;
  for (let d = -diag / 2; d <= diag / 2; d += spacing * (0.7 + rng() * 0.6)) {
    const ox = cx + nx * d;
    const oy = cy + ny * d;
    const len = diag * (0.55 + rng() * 0.12);
    ctx.strokeStyle = pc(color, alpha * (0.55 + rng() * 0.45));
    ctx.lineWidth = lw * (0.7 + rng() * 0.6);
    ctx.beginPath();
    ctx.moveTo(ox - dx * len, oy - dy * len);
    ctx.lineTo(ox + dx * len, oy + dy * len);
    ctx.stroke();
  }
  ctx.restore();
}

/** Fine pencil grain, wrapped across the tile edges so adjacent tiles meet cleanly. */
function speckle(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  w: number,
  h: number,
  colors: string[],
  count = 480,
  alpha = 0.07,
): void {
  for (let i = 0; i < count; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const s = 0.6 + rng() * 1.7;
    ctx.fillStyle = pc(colors[Math.floor(rng() * colors.length)]!, alpha * (0.4 + rng() * 0.6));
    ctx.fillRect(x, y, s, s);
    if (x < 3) ctx.fillRect(x + w, y, s, s);
    else if (x > w - 3) ctx.fillRect(x - w, y, s, s);
    if (y < 3) ctx.fillRect(x, y + h, s, s);
    else if (y > h - 3) ctx.fillRect(x, y - h, s, s);
  }
}

/** Seamless dark neutral base for the wall swatches: periodic drift, faint graphite hatch, wrapped grain. */
function swatchBase(ctx: CanvasRenderingContext2D, rng: () => number, base: [number, number, number]): void {
  for (let y = 0; y < TILE; y++) {
    const t = (y / TILE) * TAU;
    const k = Math.sin(t) * 3 + Math.sin(t * 2 + 0.4) * 1.2 + Math.sin(t * 3 + 1.1) * 1.3;
    ctx.fillStyle = `rgb(${Math.round(base[0] + k)}, ${Math.round(base[1] + k)}, ${Math.round(base[2] + k)})`;
    ctx.fillRect(0, y, TILE, 1);
  }
  hatchRect(ctx, rng, 0, 0, TILE, TILE, W.light, 0.15, 7.4, -1.12, 1.5);
  hatchRect(ctx, rng, 0, 0, TILE, TILE, DARK, 0.34, 9, 0.9, 1.6);
  speckle(ctx, rng, TILE, TILE, [W.light, W.mid, W.dim], 520, 0.1);
}

/** Repeat a rect fill across tile edges whenever it overflows the 256 px swatch. */
function wrapRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  style: string | CanvasGradient,
): void {
  ctx.fillStyle = style;
  for (let dy = -TILE; dy <= TILE; dy += TILE) {
    for (let dx = -TILE; dx <= TILE; dx += TILE) {
      const px = x + dx;
      const py = y + dy;
      if (px + w <= 0 || px >= TILE || py + h <= 0 || py >= TILE) continue;
      ctx.fillRect(px, py, w, h);
    }
  }
}

/** Draw a feature at all nine tile offsets so anything crossing an edge wraps. */
function tileWrap(ctx: CanvasRenderingContext2D, draw: () => void): void {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      ctx.save();
      ctx.translate(dx * TILE, dy * TILE);
      draw();
      ctx.restore();
    }
  }
}

/** Soft wrapped elliptical wash for plaster mottling, soot and grime. */
function washBlob(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  col: string,
  alpha: number,
): void {
  tileWrap(ctx, () => {
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, rx * 0.12, 0, 0, rx);
    g.addColorStop(0, pc(col, alpha));
    g.addColorStop(0.6, pc(col, alpha * 0.5));
    g.addColorStop(1, pc(col, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, TAU);
    ctx.fill();
  });
}

/** Segment layout for hand-drawn joints: [offset, length, wobble, alphaMul]. Built before wrapping. */
type JointSeg = [number, number, number, number];

function jointSegments(rng: () => number, total: number): JointSeg[] {
  const out: JointSeg[] = [];
  let pos = 0;
  while (pos < total - 0.01) {
    const len = Math.min(total - pos, 16 + rng() * 30);
    out.push([pos, len, (rng() - 0.5) * 1.1, 0.74 + rng() * 0.32]);
    pos += len;
  }
  return out;
}

/** Hand-drawn horizontal joint: dark groove above + neutral chalk/graphite edge with slight per-segment wobble. */
function handJointH(
  ctx: CanvasRenderingContext2D,
  segs: JointSeg[],
  x0: number,
  y: number,
  color: string,
  alpha: number,
  lw = 2.6,
  groove = 2.2,
): void {
  for (const [off, len, jit, am] of segs) {
    const x = x0 + off;
    const jy = y + jit;
    const a = alpha * am;
    const w = lw * (0.82 + am * 0.3);
    ctx.fillStyle = pc(DARK, 0.62);
    ctx.fillRect(x, jy - groove, len + 0.5, groove);
    ctx.fillStyle = pc(color, a);
    ctx.fillRect(x, jy, len + 0.5, w);
    ctx.fillStyle = pc(W.chalk, a * 0.42);
    ctx.fillRect(x + 1.5, jy + w * 0.26, Math.max(0, len - 3), Math.max(0.9, w * 0.24));
    ctx.fillStyle = pc(DARK, 0.2);
    ctx.fillRect(x, jy + w, len + 0.5, Math.max(1.3, groove * 0.6));
  }
}

/** Hand-drawn vertical joint: dark groove left + neutral chalk/graphite edge with slight per-segment wobble. */
function handJointV(
  ctx: CanvasRenderingContext2D,
  segs: JointSeg[],
  x: number,
  y0: number,
  color: string,
  alpha: number,
  lw = 2.4,
  groove = 2.2,
): void {
  for (const [off, len, jit, am] of segs) {
    const y = y0 + off;
    const jx = x + jit;
    const a = alpha * am;
    const w = lw * (0.82 + am * 0.3);
    ctx.fillStyle = pc(DARK, 0.62);
    ctx.fillRect(jx - groove, y, groove, len + 0.5);
    ctx.fillStyle = pc(color, a);
    ctx.fillRect(jx, y, w, len + 0.5);
    ctx.fillStyle = pc(W.chalk, a * 0.42);
    ctx.fillRect(jx + w * 0.26, y + 1.5, Math.max(0.9, w * 0.24), Math.max(0, len - 3));
    ctx.fillStyle = pc(DARK, 0.2);
    ctx.fillRect(jx + w, y, Math.max(1.3, groove * 0.6), len + 0.5);
  }
}

/** Hand-drawn rectangle (kept for the skyline tile and glass helpers). */
function inkRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, lw = 2.5, alpha = 0.9): void {
  ctx.strokeStyle = pc(P.ink, alpha * 0.5);
  ctx.lineWidth = lw * 2.1;
  ctx.strokeRect(x, y, w, h);
  ctx.strokeStyle = pc(P.ink, alpha);
  ctx.lineWidth = lw;
  ctx.strokeRect(x, y, w, h);
}

function frameFill(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string, t: number, alpha = 1): void {
  ctx.fillStyle = pc(color, alpha);
  ctx.fillRect(x, y, w, t);
  ctx.fillRect(x, y + h - t, w, t);
  ctx.fillRect(x, y, t, h);
  ctx.fillRect(x + w - t, y, t, h);
}

/**
 * Running-bond masonry: neutral per-brick washes, light graphite mortar strokes and
 * dark bed/perp grooves. courseH must divide TILE and unitW must be even.
 */
function brickWall(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  o: {
    courseH: number;
    unitW: number;
    mortar: string;
    mortarAlpha: number;
    mortarLw?: number;
    washes: string[];
    washAlpha?: number;
  },
): void {
  const { courseH, unitW, mortar, mortarAlpha, mortarLw = 2.2, washes, washAlpha = 0.2 } = o;
  const rows = Math.round(TILE / courseH);
  const cols = Math.round(TILE / unitW);

  // Per-brick tone variation (the same brick continues across the tile edge).
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (unitW / 2);
    for (let c = 0; c < cols; c++) {
      const x0 = c * unitW + off;
      const y0 = r * courseH;
      const q = rng();
      if (q < 0.62) {
        const col = washes[Math.floor(rng() * washes.length)]!;
        wrapRect(ctx, x0 + 2, y0 + 3, unitW - 4, courseH - 6, pc(col, washAlpha * (0.45 + rng() * 0.65)));
      } else if (q < 0.78) {
        wrapRect(ctx, x0 + 2, y0 + 3, unitW - 4, courseH - 6, pc(DARK, 0.16 + rng() * 0.16));
      }
      if (rng() < 0.1) {
        const nx = x0 + 4 + rng() * (unitW - 12);
        const ny = y0 + 4 + rng() * (courseH - 10);
        tileWrap(ctx, () => {
          ctx.strokeStyle = pc(W.chalk, 0.42);
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          ctx.moveTo(nx, ny);
          ctx.lineTo(nx + 5, ny + 3);
          ctx.stroke();
        });
      }
    }
  }

  // Bed joints (top of each course) and staggered perp joints, hand-drawn per brick.
  for (let r = 0; r < rows; r++) {
    const y0 = r * courseH;
    const off = (r % 2) * (unitW / 2);
    for (let c = 0; c < cols; c++) {
      const x0 = c * unitW + off;
      const ha = mortarAlpha * (0.68 + rng() * 0.32);
      const hj = (rng() - 0.5) * 0.9;
      wrapRect(ctx, x0, y0 - 1.3 + hj, unitW, 2.5, pc(DARK, 0.7));
      wrapRect(ctx, x0, y0 + 1.1 + hj, unitW, mortarLw * (0.85 + rng() * 0.3), pc(mortar, ha));
      wrapRect(ctx, x0 + 2, y0 + 1.4 + mortarLw + hj, unitW - 4, 0.9, pc(W.chalk, ha * 0.3));
      const va = mortarAlpha * (0.6 + rng() * 0.34);
      const vj = (rng() - 0.5) * 0.9;
      wrapRect(ctx, x0 + unitW - 1.3 + vj, y0 + 1.6, 2.3, courseH - 2.4, pc(DARK, 0.62));
      wrapRect(ctx, x0 + unitW + vj, y0 + 2.4, mortarLw * 0.85, courseH - 3.2, pc(mortar, va));
    }
  }
}

/** Cast-concrete / stone curtain-wall swatch: large 1.25 m precast panels, hand-drawn reveals, bolts and accents. */
function drawTower(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [72, 76, 84]);
  const half = TILE / 2;

  // Four large precast panels with subtle neutral cast tones and formwork hatch.
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 2; c++) {
      const x = c * half;
      const y = r * half;
      const light = (r + c) % 2 === 0;
      ctx.fillStyle = light ? pc(W.light, 0.05) : pc(DARK, 0.14);
      ctx.fillRect(x + 4, y + 4, half - 8, half - 8);
      hatchRect(ctx, rng, x + 4, y + 4, half - 8, half - 8, light ? W.line : W.dim, light ? 0.12 : 0.18, 8, -1.12, 1.3);
    }
  }
  for (let i = 0; i < 6; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 34 + rng() * 40, 22 + rng() * 30, i % 2 === 0 ? W.light : DARK, 0.08 + rng() * 0.07);
  }

  // Cast-in horizontal accent reveals on the two lighter panels (neutral graphite / cool-grey).
  for (const [ax, ay, col] of [
    [22, 62, W.light],
    [150, 190, W.cool],
  ] as const) {
    const segs = jointSegments(rng, 84);
    handJointH(ctx, segs, ax, ay, col, 0.58, 2.6, 2);
    ctx.fillStyle = pc(W.chalk, 0.3);
    ctx.fillRect(ax + 5, ay + 4.4, 74, 1.1);
  }

  // Vertical weather streaks (wrapped, neutral graphite / chalk).
  for (let i = 0; i < 7; i++) {
    const sx = 18 + rng() * (TILE - 36);
    const sy = rng() * TILE;
    const len = 55 + rng() * 110;
    const wd = 4 + rng() * 6;
    const col = i % 2 === 0 ? W.light : W.dim;
    const a = 0.16 + rng() * 0.14;
    tileWrap(ctx, () => {
      const g = ctx.createLinearGradient(0, sy, 0, sy + len);
      g.addColorStop(0, pc(col, 0));
      g.addColorStop(0.38, pc(col, a));
      g.addColorStop(1, pc(col, 0));
      ctx.fillStyle = g;
      ctx.fillRect(sx, sy, wd, len);
    });
  }

  // Form-tie cone bolts at every panel corner.
  for (const bx of [24, half - 24, half + 24, TILE - 24]) {
    for (const by of [24, half - 24, half + 24, TILE - 24]) {
      ctx.fillStyle = pc(DARK, 0.9);
      ctx.beginPath();
      ctx.arc(bx, by, 3.2, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = pc(W.chalk, 0.54);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(bx, by, 4.3, Math.PI * 0.85, Math.PI * 1.85);
      ctx.stroke();
    }
  }

  // Thin hand-drawn panel reveals (wrapped at the tile edges).
  const hSeg = jointSegments(rng, TILE);
  const vSeg = jointSegments(rng, TILE);
  tileWrap(ctx, () => {
    handJointV(ctx, vSeg, 0, 0, W.line, 0.54, 2.4, 2.2);
    handJointV(ctx, vSeg, half, 0, W.cool, 0.54, 2.4, 2.2);
    handJointH(ctx, hSeg, 0, 0, W.cool, 0.54, 2.4, 2.2);
    handJointH(ctx, hSeg, 0, half, W.line, 0.54, 2.4, 2.2);
  });
}

/** Pale stone / concrete facade swatch: 128 × 64 running-bond panels, hand-drawn seams and faint banding. */
function drawOffice(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [78, 79, 80]);
  const ch = 64;
  const uw = 128;
  const rows = TILE / ch;

  // Per-panel tone wash + horizontal sedimentary streaks (wrapped, neutral).
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (uw / 2);
    for (let c = 0; c < 2; c++) {
      const x0 = c * uw + off;
      const y0 = r * ch;
      const q = rng();
      wrapRect(
        ctx,
        x0 + 4,
        y0 + 4,
        uw - 8,
        ch - 9,
        q < 0.5 ? pc(W.light, 0.04 + q * 0.06) : pc(DARK, 0.1 + (q - 0.5) * 0.16),
      );
      for (let k = 0; k < 3; k++) {
        const sx = x0 + 10 + rng() * 26;
        const sy = y0 + 14 + k * 15 + rng() * 5;
        const sl = uw * (0.35 + rng() * 0.42);
        wrapRect(ctx, sx, sy, sl, 2, pc(k % 2 === 0 ? W.line : W.light, 0.13 + rng() * 0.1));
      }
    }
  }

  // Subtle horizontal pencil bands through the panel mid-heights (hand-drawn).
  for (const by of [32, 160]) {
    const segs = jointSegments(rng, TILE);
    handJointH(ctx, segs, 0, by, W.line, 0.3, 2, 1.8);
    ctx.fillStyle = pc(W.chalk, 0.18);
    ctx.fillRect(0, by + 3.2, TILE, 1.1);
  }

  // Faint neutral stains + small nicks (wrapped).
  for (let i = 0; i < 5; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 30 + rng() * 46, 20 + rng() * 26, i % 2 ? W.light : DARK, 0.08 + rng() * 0.07);
  }
  for (let i = 0; i < 9; i++) {
    const nx = rng() * TILE;
    const ny = rng() * TILE;
    const nl = 4 + rng() * 7;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(W.chalk, 0.4);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.lineTo(nx + nl, ny + 2 + nl * 0.3);
      ctx.stroke();
    });
  }

  // Slab joints: hand-drawn horizontal courses + staggered vertical joints.
  for (let r = 0; r < rows; r++) {
    const y0 = r * ch;
    const off = (r % 2) * (uw / 2);
    const hSegs = jointSegments(rng, TILE);
    tileWrap(ctx, () => handJointH(ctx, hSegs, 0, y0, W.light, 0.6, 2.4, 2.2));
    for (let c = 0; c < 2; c++) {
      const vSegs = jointSegments(rng, ch - 4);
      tileWrap(ctx, () => handJointV(ctx, vSegs, off + c * uw, y0 + 2, W.line, 0.54, 2.2, 2.2));
    }
  }
}

/** Warm stucco/plaster swatch: neutral trowel sweeps, cracks, faint floor line and corner grime strip. */
function drawApartment(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [82, 76, 70]);

  // Soft trowel mottling (wrapped, neutral).
  for (let i = 0; i < 16; i++) {
    const light = i % 3 !== 0;
    washBlob(
      ctx,
      rng() * TILE,
      rng() * TILE,
      24 + rng() * 44,
      16 + rng() * 26,
      light ? W.light : DARK,
      (light ? 0.12 : 0.14) + rng() * 0.07,
    );
  }

  // Curved trowel sweeps (wrapped arcs, neutral graphite / chalk).
  for (let i = 0; i < 30; i++) {
    const cx = rng() * TILE;
    const cy = rng() * TILE;
    const rx = 26 + rng() * 46;
    const ry = 10 + rng() * 22;
    const rot = (rng() - 0.5) * 0.9;
    const a0 = rng() * TAU;
    const span = 0.4 + rng() * 0.85;
    const light = i % 4 !== 0;
    const col = light ? (i % 2 ? W.line : W.chalk) : DARK;
    const alpha = light ? (i % 3 === 0 ? 0.34 + rng() * 0.14 : 0.5 + rng() * 0.2) : 0.26 + rng() * 0.12;
    const lw = 1.6 + rng() * 1.5;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(col, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.ellipse(cx, cy, rx, ry, rot, a0, a0 + span);
      ctx.stroke();
    });
  }

  // Hairline plaster cracks (dark line with light graphite offset, wrapped).
  for (let i = 0; i < 3; i++) {
    let x = rng() * TILE;
    let y = rng() * TILE;
    let ang = rng() * TAU;
    const pts: Array<[number, number]> = [[x, y]];
    for (let k = 0; k < 5; k++) {
      ang += (rng() - 0.5) * 0.9;
      x += Math.cos(ang) * (9 + rng() * 12);
      y += Math.sin(ang) * (9 + rng() * 12);
      pts.push([x, y]);
    }
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(W.chalk, 0.55);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0] + 1.4, pts[0]![1] + 1.4);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0] + 1.4, pts[k]![1] + 1.4);
      ctx.stroke();
      ctx.strokeStyle = pc(DARK, 0.85);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.stroke();
    });
  }

  // Chipped plaster patches showing a slightly lighter grey base coat (wrapped irregular flakes, neutral).
  for (let i = 0; i < 3; i++) {
    const px = 26 + rng() * (TILE - 52);
    const py = 30 + rng() * (TILE - 60);
    const pr = 7 + rng() * 6;
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * TAU;
      const rr = pr * (0.6 + rng() * 0.55);
      pts.push([px + Math.cos(a) * rr * 1.35, py + Math.sin(a) * rr * 0.7]);
    }
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(W.mid, 0.5);
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = pc(DARK, 0.78);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.strokeStyle = pc(W.chalk, 0.58);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(pts[4]![0], pts[4]![1] + 1.2);
      ctx.lineTo(pts[5]![0], pts[5]![1] + 1.2);
      ctx.lineTo(pts[6]![0], pts[6]![1] + 1.2);
      ctx.stroke();
    });
  }

  // Faint horizontal floor line at the swatch edge (wraps cleanly, hand-drawn).
  const floorSegs = jointSegments(rng, TILE);
  tileWrap(ctx, () => handJointH(ctx, floorSegs, 0, 0, W.light, 0.62, 2.6, 2.2));

  // Corner grime strip running down the tile edge (wrapped): soft dark band + graphite streaks + stipple.
  tileWrap(ctx, () => {
    const g = ctx.createLinearGradient(-22, 0, 22, 0);
    g.addColorStop(0, pc(W.dim, 0));
    g.addColorStop(0.42, pc(W.dim, 0.3));
    g.addColorStop(0.5, pc(DARK, 0.5));
    g.addColorStop(0.58, pc(W.dim, 0.3));
    g.addColorStop(1, pc(W.dim, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-22, 0, 44, TILE);
  });
  for (let i = 0; i < 12; i++) {
    const gx = -15 + rng() * 30;
    const gy = rng() * TILE;
    const gl = 26 + rng() * 90;
    const col = i % 3 === 0 ? W.line : i % 3 === 1 ? W.mid : W.light;
    const alpha = i % 3 === 2 ? 0.36 + rng() * 0.14 : 0.5 + rng() * 0.22;
    const lw = 1.3 + rng() * 1.5;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(col, alpha);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(gx, gy);
      ctx.bezierCurveTo(gx + 2, gy + gl * 0.35, gx - 2, gy + gl * 0.7, gx + 1, gy + gl);
      ctx.stroke();
    });
  }
  for (let i = 0; i < 40; i++) {
    const gx = -18 + rng() * 36;
    const gy = rng() * TILE;
    wrapRect(ctx, gx, gy, 1.6 + rng() * 1.6, 1.6 + rng() * 1.6, pc(i % 3 === 0 ? W.dim : DARK, 0.55));
  }
}

/** Weathered brick swatch: running-bond courses, neutral mortar lines, graphite washes, chips and a steel patch. */
function drawIndustrial(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [72, 68, 64]);
  brickWall(ctx, rng, {
    courseH: 16,
    unitW: 32,
    mortar: W.light,
    mortarAlpha: 0.5,
    mortarLw: 2.1,
    washes: [W.mid, W.dim, W.light, W.dim],
    washAlpha: 0.24,
  });

  // Soot + damp weathering (wrapped neutral washes).
  for (const [x, y, rx, ry, col, a] of [
    [56, 66, 54, 40, DARK, 0.42],
    [184, 150, 60, 46, DARK, 0.4],
    [96, 206, 46, 34, W.dim, 0.26],
    [212, 44, 42, 32, W.dim, 0.28],
    [150, 226, 38, 30, W.mid, 0.18],
  ] as const) {
    washBlob(ctx, x, y, rx, ry, col, a);
  }

  // Vertical damp streaks (wrapped neutral graphite).
  for (let i = 0; i < 6; i++) {
    const sx = 16 + rng() * (TILE - 32);
    const sy = rng() * TILE;
    const len = 34 + rng() * 80;
    const wd = 4 + rng() * 5;
    const col = i % 2 ? W.dim : W.mid;
    const a = 0.26 + rng() * 0.16;
    tileWrap(ctx, () => {
      const g = ctx.createLinearGradient(0, sy, 0, sy + len);
      g.addColorStop(0, pc(col, 0));
      g.addColorStop(0.35, pc(col, a));
      g.addColorStop(1, pc(col, 0));
      ctx.fillStyle = g;
      ctx.fillRect(sx, sy, wd, len);
    });
  }

  // Chipped mortar corners + hairline cracks (neutral).
  for (let i = 0; i < 14; i++) {
    const cx = rng() * TILE;
    const cy = Math.round(rng() * 16) * 16;
    const cw = 5 + rng() * 8;
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(DARK, 0.78);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cw, cy + 2);
      ctx.lineTo(cx + cw * 0.55, cy + 5);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = pc(W.chalk, 0.42);
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cw, cy + 2);
      ctx.stroke();
    });
  }
  for (let i = 0; i < 3; i++) {
    const x0 = 20 + rng() * (TILE - 40);
    const y0 = 20 + rng() * (TILE - 40);
    const pts: Array<[number, number]> = [[x0, y0]];
    let x = x0;
    let y = y0;
    let ang = Math.PI / 2 + (rng() - 0.5) * 0.8;
    for (let k = 0; k < 4; k++) {
      ang += (rng() - 0.5) * 0.9;
      x += Math.cos(ang) * (8 + rng() * 10);
      y += Math.sin(ang) * (8 + rng() * 10);
      pts.push([x, y]);
    }
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(DARK, 0.88);
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.stroke();
      ctx.strokeStyle = pc(W.line, 0.38);
      ctx.lineWidth = 1.1;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0] + 1.6, pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0] + 1.6, pts[k]![1]);
      ctx.stroke();
    });
  }

  // Riveted steel cover plate: low-contrast neutral steel, dense pencil cross-hatch, no bright frame.
  const sx = 148;
  const sy = 86;
  const sw = 58;
  const sh = 38;
  ctx.fillStyle = pc(DARK, 0.55);
  ctx.fillRect(sx - 4, sy + 3, sw + 8, sh + 5);
  const sg = ctx.createLinearGradient(sx, sy, sx + sw, sy + sh);
  sg.addColorStop(0, 'rgb(92, 99, 106)');
  sg.addColorStop(0.55, 'rgb(74, 80, 86)');
  sg.addColorStop(1, 'rgb(56, 61, 66)');
  ctx.fillStyle = sg;
  ctx.fillRect(sx, sy, sw, sh);
  hatchRect(ctx, rng, sx + 1, sy + 1, sw - 2, sh - 2, W.light, 0.46, 4.4, -1.05, 1.3);
  hatchRect(ctx, rng, sx + 1, sy + 1, sw - 2, sh - 2, W.dim, 0.5, 5.6, 0.35, 1.4);
  hatchRect(ctx, rng, sx + 1, sy + 1, sw - 2, sh - 2, DARK, 0.4, 6.8, 1.1, 1.2);
  // Subtle bevel: a dim top-left highlight only, dark bottom/right shadow, no bright outline.
  ctx.fillStyle = pc(W.line, 0.4);
  ctx.fillRect(sx + 2, sy + 2, sw - 4, 1.6);
  ctx.fillRect(sx + 2, sy + 2, 1.6, sh - 4);
  ctx.fillStyle = pc(DARK, 0.82);
  ctx.fillRect(sx, sy + sh - 2.4, sw, 2.4);
  ctx.fillRect(sx + sw - 2.4, sy, 2.4, sh);
  ctx.strokeStyle = pc(DARK, 0.85);
  ctx.lineWidth = 2;
  ctx.strokeRect(sx + 0.5, sy + 0.5, sw - 1, sh - 1);
  for (const [rx, ry] of [
    [sx + 9, sy + 9],
    [sx + sw - 9, sy + 9],
    [sx + 9, sy + sh - 9],
    [sx + sw - 9, sy + sh - 9],
  ] as const) {
    ctx.fillStyle = pc(DARK, 0.9);
    ctx.beginPath();
    ctx.arc(rx, ry, 3, 0, TAU);
    ctx.fill();
    ctx.fillStyle = pc(W.chalk, 0.66);
    ctx.beginPath();
    ctx.arc(rx - 1, ry - 1, 1.5, 0, TAU);
    ctx.fill();
  }
}

/** Painted plaster + tiled wainscot swatch: faint neutral stripes, dado rail, tile lines and chipped paint. */
function drawShop(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [82, 74, 70]);

  const dadoY = 176;
  const tileTop = 186;
  const tileH = 30;
  const tileW = 32;
  const tileBottom = tileTop + tileH * 2;

  // Upper wall: faint neutral stripes with hand-drawn pinstripes.
  for (let k = 0; k < TILE / tileW; k++) {
    const x = k * tileW;
    ctx.fillStyle = k % 2 === 0 ? pc(W.light, 0.08) : pc(DARK, 0.16);
    ctx.fillRect(x, 0, tileW, dadoY);
    ctx.fillStyle = pc(DARK, 0.42);
    ctx.fillRect(x - 1.5, 0, 3, dadoY);
    ctx.fillStyle = pc(W.line, 0.55);
    ctx.fillRect(x + 1.5, 0, 2, dadoY);
    if (k % 2 === 0) {
      ctx.fillStyle = pc(W.dim, 0.34);
      ctx.fillRect(x + 3.5, 0, 1.2, dadoY);
    }
  }
  for (let i = 0; i < 9; i++) {
    washBlob(ctx, rng() * TILE, rng() * dadoY, 30 + rng() * 40, 20 + rng() * 30, i % 2 ? W.light : DARK, 0.08 + rng() * 0.08);
  }

  // Chipped paint flakes on the plaster (wrapped irregular flakes, neutral).
  for (let i = 0; i < 3; i++) {
    const px = rng() * TILE;
    const py = 20 + rng() * (dadoY - 60);
    const pr = 5 + rng() * 5;
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 7; k++) {
      const a = (k / 7) * TAU;
      const rr = pr * (0.6 + rng() * 0.55);
      pts.push([px + Math.cos(a) * rr * 1.35, py + Math.sin(a) * rr * 0.7]);
    }
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(W.mid, 0.5);
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = pc(DARK, 0.78);
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.strokeStyle = pc(W.chalk, 0.5);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(pts[4]![0], pts[4]![1] + 1.2);
      ctx.lineTo(pts[5]![0], pts[5]![1] + 1.2);
      ctx.lineTo(pts[6]![0], pts[6]![1] + 1.2);
      ctx.stroke();
    });
  }
  // A few vertical damp drips below the upper wall (neutral graphite).
  for (let i = 0; i < 4; i++) {
    const sx = 16 + rng() * (TILE - 32);
    const sy = 10 + rng() * 100;
    const len = 18 + rng() * 34;
    const wd = 3 + rng() * 3;
    const col = i % 2 ? W.mid : W.line;
    const a = 0.42 + rng() * 0.16;
    tileWrap(ctx, () => {
      const g = ctx.createLinearGradient(0, sy, 0, sy + len);
      g.addColorStop(0, pc(col, 0));
      g.addColorStop(0.4, pc(col, a));
      g.addColorStop(1, pc(col, 0));
      ctx.fillStyle = g;
      ctx.fillRect(sx, sy, wd, len);
    });
  }

  // Dado rail: light neutral trim band between ink rules (hand-drawn).
  const dadoSegs = jointSegments(rng, TILE);
  handJointH(ctx, dadoSegs, 0, dadoY, W.light, 0.7, 4.2, 2.2);
  ctx.fillStyle = pc(W.chalk, 0.5);
  ctx.fillRect(0, dadoY + 1.1, TILE, 1.2);
  ctx.fillStyle = pc(DARK, 0.8);
  ctx.fillRect(0, dadoY + 4.8, TILE, 2);
  ctx.fillStyle = pc(W.dim, 0.55);
  ctx.fillRect(0, dadoY + 7.6, TILE, 1.6);

  // Wainscot: two rows of glazed tiles with subtle neutral washes and glaze glints.
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < TILE / tileW; c++) {
      const x = c * tileW;
      const y = tileTop + r * tileH;
      const q = rng();
      ctx.fillStyle =
        q < 0.4
          ? pc(W.light, 0.06 + q * 0.1)
          : q < 0.75
            ? pc(DARK, 0.1 + (q - 0.4) * 0.16)
            : pc(DARK, 0.18 + (q - 0.75) * 0.2);
      ctx.fillRect(x + 2, y + 2, tileW - 4, tileH - 4);
      if (rng() < 0.6) {
        const gx = x + 5 + rng() * 10;
        const ga = 0.4 + rng() * 0.2;
        ctx.strokeStyle = pc(W.chalk, ga);
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(gx, y + 21);
        ctx.lineTo(gx + 9, y + 7);
        ctx.stroke();
      }
    }
  }
  // Grout lines (hand-drawn).
  for (let c = 0; c < TILE / tileW; c++) {
    const segs = jointSegments(rng, tileBottom - tileTop);
    tileWrap(ctx, () => handJointV(ctx, segs, c * tileW, tileTop, W.light, 0.56, 1.9, 2));
  }
  for (let r = 0; r <= 2; r++) {
    const y = tileTop + r * tileH;
    ctx.fillStyle = pc(DARK, 0.74);
    ctx.fillRect(0, y - 2, TILE, 2);
    ctx.fillStyle = pc(W.line, 0.56);
    ctx.fillRect(0, y, TILE, 1.9);
  }

  // Base trim at the bottom edge of the swatch (skirting / floor line).
  ctx.fillStyle = pc(DARK, 0.78);
  ctx.fillRect(0, tileBottom, TILE, 2);
  ctx.fillStyle = pc(W.light, 0.68);
  ctx.fillRect(0, tileBottom + 2, TILE, 4);
  ctx.fillStyle = pc(W.mid, 0.6);
  ctx.fillRect(0, tileBottom + 6, TILE, 2);
  ctx.fillStyle = pc(DARK, 0.78);
  ctx.fillRect(0, tileBottom + 8, TILE, 2);
}

/** Fluted deco stone swatch: 16 reeded ribs, soft neutral shading and a chevron / stepped trim band. */
function drawDeco(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [86, 82, 74]);
  const rib = 16;

  // Reeded ribs: per-rib shading gradient + crisp groove and neutral chalk ridge.
  for (let k = 0; k < TILE / rib; k++) {
    const x = k * rib;
    const g = ctx.createLinearGradient(x, 0, x + rib, 0);
    g.addColorStop(0, pc(DARK, 0.44));
    g.addColorStop(0.3, pc(DARK, 0.06));
    g.addColorStop(0.55, pc(W.mid, 0.22));
    g.addColorStop(0.72, pc(W.chalk, 0.26));
    g.addColorStop(1, pc(DARK, 0.36));
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, rib, TILE);
    ctx.fillStyle = pc(DARK, 0.84);
    ctx.fillRect(x, 0, 2.2, TILE);
    ctx.fillStyle = pc(W.line, 0.52);
    ctx.fillRect(x + 7, 0, 2.4, TILE);
    ctx.fillStyle = pc(W.chalk, 0.44);
    ctx.fillRect(x + 8.1, 0, 1, TILE);
  }

  // Subtle weathering: vertical streaks (neutral).
  for (let i = 0; i < 6; i++) {
    const sx = 12 + rng() * (TILE - 24);
    const sy = rng() * TILE;
    const len = 40 + rng() * 90;
    const wd = 5 + rng() * 6;
    const col = i % 2 ? W.dim : DARK;
    const a = 0.2 + rng() * 0.12;
    tileWrap(ctx, () => {
      const g = ctx.createLinearGradient(0, sy, 0, sy + len);
      g.addColorStop(0, pc(col, 0));
      g.addColorStop(0.4, pc(col, a));
      g.addColorStop(1, pc(col, 0));
      ctx.fillStyle = g;
      ctx.fillRect(sx, sy, wd, len);
    });
  }
  // Chipped ridges (chalk tick + dark shadow).
  for (let i = 0; i < 10; i++) {
    const cx = rng() * TILE;
    const cy = rng() * TILE;
    const cw = 5 + rng() * 7;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(W.chalk, 0.42);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + cw, cy + 2.5);
      ctx.stroke();
      ctx.strokeStyle = pc(DARK, 0.72);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(cx, cy + 1.8);
      ctx.lineTo(cx + cw * 0.8, cy + 3.8);
      ctx.stroke();
    });
  }

  // Chevron / stepped trim band (64 px period in x, wraps seamlessly, neutral pencil).
  const bandTop = 104;
  const bandBot = 158;
  for (const ry of [bandTop, bandBot]) {
    const segs = jointSegments(rng, TILE);
    handJointH(ctx, segs, 0, ry, W.light, 0.54, 2.2, 2);
    ctx.fillStyle = pc(W.chalk, 0.34);
    ctx.fillRect(0, ry + 0.6, TILE, 1);
  }
  const chevron = (dy: number, col: string, alpha: number, lw: number): void => {
    ctx.strokeStyle = pc(col, alpha);
    ctx.lineWidth = lw;
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    for (let i = 0; i <= 9; i++) {
      const x = i * 32 - 32;
      const y = 131 + dy + (i % 2 === 0 ? -12 : 12);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };
  chevron(-7, W.mid, 0.62, 2);
  chevron(0, DARK, 0.82, 6.4);
  chevron(0, W.line, 0.85, 3.2);
  chevron(0, W.chalk, 0.6, 1.2);

  // Short stepped key blocks above the peaks (neutral).
  for (let i = 0; i < 4; i++) {
    const px = 32 + i * 64;
    ctx.fillStyle = pc(W.line, 0.66);
    ctx.fillRect(px - 7, 107.6, 14, 3.2);
    ctx.fillStyle = pc(DARK, 0.7);
    ctx.fillRect(px - 7, 110.8, 14, 1.5);
  }
}

/** Civic ashlar swatch: large neutral stone blocks, hand-drawn joints, lifting holes and pencil hatching. */
function drawCivic(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [86, 84, 78]);
  const ch = 64;
  const uw = 128;
  const rows = TILE / ch;

  // Blocks: neutral tone wash, top-lit bevel, pencil hatching, chisel marks and lifting holes.
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (uw / 2);
    for (let c = 0; c < 2; c++) {
      const x0 = c * uw + off;
      const y0 = r * ch;
      const q = rng();
      const warm = q < 0.5;
      const bx = x0 + 4;
      const by = y0 + 4;
      const bw = uw - 8;
      const bh = ch - 9;
      const wash = warm ? pc(W.light, 0.06 + q * 0.08) : pc(DARK, 0.08 + (q - 0.5) * 0.12);
      const hatchA = 0.5 + rng() * 0.2;
      const chisels: Array<[number, number, number]> = [];
      for (let k = 0; k < 3; k++) chisels.push([bx + 10 + rng() * (bw - 34), by + 10 + rng() * (bh - 22), 8 + rng() * 10]);
      const holes: Array<[number, number]> = [
        [bx + 22, by + bh - 18],
        [bx + bw - 22, by + 16],
      ];
      tileWrap(ctx, () => {
        ctx.fillStyle = wash;
        ctx.fillRect(bx, by, bw, bh);
        const g = ctx.createLinearGradient(bx, by, bx + bw, by + bh);
        g.addColorStop(0, pc(W.chalk, 0.12));
        g.addColorStop(0.45, pc(W.chalk, 0));
        g.addColorStop(1, pc(DARK, 0.3));
        ctx.fillStyle = g;
        ctx.fillRect(bx, by, bw, bh);
        // Fine ink hatching + a few light graphite strokes.
        hatchRect(ctx, rng, bx, by, bw, bh, DARK, hatchA, 5.8, -1.02, 1.4);
        hatchRect(ctx, rng, bx, by, bw, bh, W.mid, 0.24, 9.5, 0.72, 1.3);
        for (const [cx, cy, cl] of chisels) {
          ctx.strokeStyle = pc(W.chalk, 0.42);
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + cl, cy - cl * 0.35);
          ctx.stroke();
        }
        for (const [hx, hy] of holes) {
          ctx.fillStyle = pc(DARK, 0.9);
          ctx.beginPath();
          ctx.arc(hx, hy, 3, 0, TAU);
          ctx.fill();
          ctx.strokeStyle = pc(W.line, 0.5);
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.arc(hx, hy, 3.9, 0.2, Math.PI - 0.2);
          ctx.stroke();
        }
      });
    }
  }

  // Large ashlar joints: hand-drawn horizontal beds and staggered perp joints.
  for (let r = 0; r < rows; r++) {
    const off = (r % 2) * (uw / 2);
    const y0 = r * ch;
    for (let c = 0; c < 2; c++) {
      const x0 = c * uw + off;
      const ha = 0.56 + rng() * 0.12;
      const hSegs = jointSegments(rng, uw);
      tileWrap(ctx, () => handJointH(ctx, hSegs, x0, y0, W.light, ha, 2.6, 2.6));
      const va = 0.5 + rng() * 0.12;
      const vSegs = jointSegments(rng, ch - 4);
      tileWrap(ctx, () => handJointV(ctx, vSegs, x0, y0 + 2, W.line, va, 2.2, 2.4));
      wrapRect(ctx, x0 + 6, y0 + 5.2, uw - 12, 1.4, pc(W.dim, 0.36));
    }
  }

  // Soft weathering + corner chips along the bed joints (wrapped, neutral).
  for (let i = 0; i < 6; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 28 + rng() * 36, 18 + rng() * 24, i % 2 ? DARK : W.light, 0.08 + rng() * 0.07);
  }
  for (let i = 0; i < 8; i++) {
    const cx = rng() * TILE;
    const cy = Math.floor(rng() * 4) * ch;
    const len = 5 + rng() * 7;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(W.chalk, 0.42);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + len, cy + 2.2);
      ctx.stroke();
    });
  }
}

/** Old brick swatch: running bond, light neutral mortar, grey headers, soot and low-contrast stone repairs. */
function drawLoft(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [78, 70, 64]);
  brickWall(ctx, rng, {
    courseH: 16,
    unitW: 32,
    mortar: W.light,
    mortarAlpha: 0.58,
    mortarLw: 2.1,
    washes: [W.mid, W.dim, W.light, W.dim],
    washAlpha: 0.26,
  });

  // Scattered cooler grey header bricks through the bond (subtle cool-grey tone).
  for (let i = 0; i < 9; i++) {
    const c = Math.floor(rng() * 8);
    const r = Math.floor(rng() * 16);
    const off = (r % 2) * 16;
    wrapRect(ctx, c * 32 + off + 2, r * 16 + 3, 28, 10, pc(W.cool, 0.22 + rng() * 0.12));
  }

  // Soot / weather washes (wrapped neutral).
  for (const [x, y, rx, ry, col, a] of [
    [70, 40, 60, 40, DARK, 0.4],
    [190, 190, 64, 44, DARK, 0.38],
    [140, 86, 46, 34, W.dim, 0.26],
    [40, 170, 40, 30, W.mid, 0.2],
  ] as const) {
    washBlob(ctx, x, y, rx, ry, col, a);
  }

  // Stone repair patches: low-contrast grey tone only, hatched and jointed (no bright rims or frames).
  const patch = (px: number, py: number, pw: number, ph: number): void => {
    ctx.fillStyle = 'rgb(82, 80, 76)';
    ctx.fillRect(px, py, pw, ph);
    const g = ctx.createLinearGradient(px, py, px + pw, py + ph);
    g.addColorStop(0, pc(W.chalk, 0.16));
    g.addColorStop(0.5, pc(W.chalk, 0));
    g.addColorStop(1, pc(DARK, 0.28));
    ctx.fillStyle = g;
    ctx.fillRect(px, py, pw, ph);
    hatchRect(ctx, rng, px + 1, py + 1, pw - 2, ph - 2, DARK, 0.3, 4.6, -1.05, 1.3);
    hatchRect(ctx, rng, px + 1, py + 1, pw - 2, ph - 2, W.mid, 0.32, 5.4, 0.85, 1.3);
    ctx.fillStyle = pc(DARK, 0.7);
    ctx.fillRect(px, py + ph - 2.2, pw, 2.2);
    ctx.fillRect(px + pw - 2.2, py, 2.2, ph);
    ctx.fillStyle = pc(W.dim, 0.55);
    ctx.fillRect(px, py, pw, 1.4);
    ctx.fillRect(px, py, 1.4, ph);
  };
  patch(96, 112, 64, 32);
  // Split the big repair into two stone blocks with a mortar joint.
  ctx.fillStyle = pc(DARK, 0.7);
  ctx.fillRect(127, 114, 2.4, 28);
  ctx.fillStyle = pc(W.dim, 0.5);
  ctx.fillRect(129.4, 115, 1.2, 26);
  patch(192, 64, 32, 16);

  // Worn mortar ticks at the bed joints + hairline cracks (neutral).
  for (let i = 0; i < 16; i++) {
    const nx = rng() * TILE;
    const ny = Math.round(rng() * 16) * 16 + 2;
    const nl = 4 + rng() * 7;
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(W.chalk, 0.55);
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(nx, ny);
      ctx.lineTo(nx + nl, ny - 0.8);
      ctx.stroke();
    });
  }
  for (let i = 0; i < 3; i++) {
    const x0 = 20 + rng() * (TILE - 40);
    const y0 = 20 + rng() * (TILE - 40);
    const pts: Array<[number, number]> = [[x0, y0]];
    let x = x0;
    let y = y0;
    let ang = Math.PI / 2 + (rng() - 0.5) * 0.7;
    for (let k = 0; k < 4; k++) {
      ang += (rng() - 0.5) * 0.8;
      x += Math.cos(ang) * (7 + rng() * 9);
      y += Math.sin(ang) * (7 + rng() * 9);
      pts.push([x, y]);
    }
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(DARK, 0.88);
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.stroke();
      ctx.strokeStyle = pc(W.line, 0.36);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0] + 1.5, pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0] + 1.5, pts[k]![1]);
      ctx.stroke();
    });
  }
}

/** Abandoned-city grime: moss colonies, soot/water streaks, rust runs, cracks and chipped plaster. */
function addAbandonedDecay(ctx: CanvasRenderingContext2D, rng: () => number, style: BuildingStyle): void {
  const mossHeavy = style === 'apartment' || style === 'industrial' || style === 'loft' || style === 'shop' || style === 'deco';
  const sooty = style === 'industrial' || style === 'tower' || style === 'office' || style === 'loft';
  const rusty = style === 'industrial' || style === 'loft' || style === 'office' || style === 'tower' || style === 'shop';
  const moss = '96, 136, 62';
  const mossDark = '46, 70, 32';
  const mossLight = '152, 178, 82';
  const rust = '162, 82, 46';

  // Soot / damp washes.
  const sootCount = sooty ? 12 : 7;
  for (let i = 0; i < sootCount; i++) {
    washBlob(
      ctx,
      rng() * TILE,
      rng() * TILE,
      18 + rng() * 44,
      14 + rng() * 30,
      i % 4 === 0 ? W.dim : DARK,
      0.14 + rng() * 0.16,
    );
  }

  // Vertical grime / water drips running down the wall (wrapped).
  const dripCount = sooty ? 14 : 8;
  for (let i = 0; i < dripCount; i++) {
    const x = rng() * TILE;
    const y = rng() * TILE;
    const len = 26 + rng() * 90;
    const w = 1.3 + rng() * 3.2;
    const isRust = rusty && i % 4 === 0;
    tileWrap(ctx, () => {
      const g = ctx.createLinearGradient(0, y, 0, y + len);
      const col = isRust ? rust : DARK;
      g.addColorStop(0, pc(col, isRust ? 0.46 : 0.42));
      g.addColorStop(0.35, pc(col, isRust ? 0.3 : 0.26));
      g.addColorStop(1, pc(col, 0));
      ctx.fillStyle = g;
      ctx.fillRect(x - w / 2, y, w, len);
      ctx.strokeStyle = pc(W.chalk, 0.28);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x + w * 0.7, y);
      ctx.lineTo(x + w * 0.7, y + len * 0.75);
      ctx.stroke();
    });
  }

  // Moss colonies creeping out of joints and the lower wall.
  const clusters = mossHeavy ? 3 : 2;
  for (let c = 0; c < clusters; c++) {
    const cx = rng() * TILE;
    const cy = 140 + rng() * 108; // lower half of the tile
    const spread = 14 + rng() * 20;
    for (let i = 0; i < 6; i++) {
      const a = rng() * TAU;
      const rr = spread * (0.25 + rng() * 0.75);
      const bx = cx + Math.cos(a) * rr * 1.25;
      const by = cy + Math.sin(a) * rr * 0.75;
      const br = 5 + rng() * 9;
      washBlob(ctx, bx, by, br, br * 0.68, i % 3 === 0 ? mossLight : i % 3 === 1 ? moss : mossDark, 0.2 + rng() * 0.22);
      // leafy stipple + tiny pencil flicks
      tileWrap(ctx, () => {
        for (let k = 0; k < 4; k++) {
          const lx = bx + (rng() - 0.5) * br * 2.2;
          const ly = by + (rng() - 0.5) * br * 1.4;
          ctx.fillStyle = pc(k % 2 === 0 ? moss : mossDark, 0.35 + rng() * 0.35);
          ctx.fillRect(lx, ly, 1.4 + rng() * 1.8, 1.2 + rng() * 1.4);
          ctx.strokeStyle = pc(k % 3 === 0 ? mossLight : moss, 0.35 + rng() * 0.25);
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(lx, ly);
          ctx.lineTo(lx + (rng() - 0.5) * 6, ly + 3 + rng() * 5);
          ctx.stroke();
        }
      });
    }
    // trailing moss run down from the colony
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(moss, 0.34);
      ctx.lineWidth = 1.5 + rng() * 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.bezierCurveTo(cx + 4, cy + 14, cx - 3, cy + 28, cx + 2, cy + 40 + rng() * 22);
      ctx.stroke();
    });
  }

  // Hairline cracks with a chalk offset.
  const crackCount = 3;
  for (let i = 0; i < crackCount; i++) {
    let x = rng() * TILE;
    let y = rng() * TILE;
    let ang = rng() * TAU;
    const pts: Array<[number, number]> = [[x, y]];
    for (let k = 0; k < 5; k++) {
      ang += (rng() - 0.5) * 0.9;
      x += Math.cos(ang) * (8 + rng() * 12);
      y += Math.sin(ang) * (8 + rng() * 12);
      pts.push([x, y]);
    }
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(DARK, 0.82);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.stroke();
      ctx.strokeStyle = pc(W.chalk, 0.34);
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pts[0]![0] + 1.5, pts[0]![1] + 0.7);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0] + 1.5, pts[k]![1] + 0.7);
      ctx.stroke();
    });
  }

  // Chipped plaster / missing patches exposing the dark coat beneath.
  const patches = mossHeavy ? 3 : 1;
  for (let i = 0; i < patches; i++) {
    const px = 26 + rng() * (TILE - 52);
    const py = 26 + rng() * (TILE - 52);
    const pr = 6 + rng() * 10;
    const pts: Array<[number, number]> = [];
    for (let k = 0; k < 8; k++) {
      const a = (k / 8) * TAU;
      const rr = pr * (0.55 + rng() * 0.6);
      pts.push([px + Math.cos(a) * rr * 1.3, py + Math.sin(a) * rr * 0.75]);
    }
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(DARK, 0.55);
      ctx.beginPath();
      ctx.moveTo(pts[0]![0], pts[0]![1]);
      for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k]![0], pts[k]![1]);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = pc(W.chalk, 0.5);
      ctx.lineWidth = 1.2;
      ctx.stroke();
    });
  }
}

const FACADES: Record<BuildingStyle, { seed: number; draw: (ctx: CanvasRenderingContext2D, rng: () => number) => void }> = {
  tower: { seed: 5101, draw: drawTower },
  office: { seed: 5202, draw: drawOffice },
  apartment: { seed: 5303, draw: drawApartment },
  industrial: { seed: 5404, draw: drawIndustrial },
  shop: { seed: 5505, draw: drawShop },
  deco: { seed: 5606, draw: drawDeco },
  civic: { seed: 5707, draw: drawCivic },
  loft: { seed: 5808, draw: drawLoft },
};

/**
 * Per-style wall material swatches: seamless 256 px tiles representing roughly
 * 2.5 m × 2.5 m of wall (RepeatWrapping both axes, SRGB). Near-neutral graphite
 * bases + linework only, so the sketch pass renders them as paper + ink/graphite
 * material drawings (no windows, doors, signs or colour fills).
 */
export function createFacadeTextures(): Record<BuildingStyle, THREE.CanvasTexture> {
  const out = {} as Record<BuildingStyle, THREE.CanvasTexture>;
  for (const style of Object.keys(FACADES) as BuildingStyle[]) {
    const { canvas, ctx } = canvas2d(TILE, TILE);
    const spec = FACADES[style];
    spec.draw(ctx, makeRng(spec.seed));
    addAbandonedDecay(ctx, makeRng(spec.seed ^ 0x9e3779b9), style);
    out[style] = toTexture(canvas, true);
  }
  return out;
}

/** Sparse skyline facade tile: quiet neutral wall + one small dusty-blue lit window. */
export function createWindowTexture(): THREE.CanvasTexture {
  const rng = makeRng(4411);
  const { canvas, ctx } = canvas2d(TILE, TILE);
  swatchBase(ctx, rng, [42, 43, 45]);

  // Hand-drawn floor courses wrap cleanly across the tile.
  handJointH(ctx, jointSegments(rng, TILE), 0, 96, W.line, 0.72, 2.2, 2);
  handJointH(ctx, jointSegments(rng, TILE), 0, 224, W.mid, 0.5, 1.8, 1.8);
  handJointV(ctx, jointSegments(rng, TILE), 196, 0, W.mid, 0.42, 1.8, 1.8);

  // One small recessed window with muted blue glazing (~1.2 m × 3 m on a tall box).
  const wx = 58;
  const wy = 130;
  const ww = 48;
  const wh = 62;
  ctx.fillStyle = pc(W.dim, 0.9);
  ctx.fillRect(wx - 5, wy - 5, ww + 10, wh + 10);
  const g = ctx.createLinearGradient(0, wy, 0, wy + wh);
  g.addColorStop(0, 'rgb(90, 120, 136)');
  g.addColorStop(1, 'rgb(60, 84, 102)');
  ctx.fillStyle = g;
  ctx.fillRect(wx, wy, ww, wh);
  ctx.fillStyle = pc(W.light, 0.32);
  ctx.beginPath();
  ctx.moveTo(wx + 3, wy + 3);
  ctx.lineTo(wx + ww * 0.46, wy + 3);
  ctx.lineTo(wx + 3, wy + wh * 0.4);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = pc(P.ink, 0.95);
  ctx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
  ctx.fillRect(wx, wy + wh * 0.48 - 2, ww, 4);
  frameFill(ctx, wx, wy, ww, wh, P.ink, 4, 0.95);
  ctx.fillStyle = pc(W.light, 0.85);
  ctx.fillRect(wx - 7, wy + wh + 4, ww + 14, 3.5);
  ctx.fillStyle = pc(P.ink, 0.85);
  ctx.fillRect(wx - 7, wy + wh + 7.5, ww + 14, 2);
  inkRect(ctx, wx, wy, ww, wh, 2, 0.9);

  const tex = toTexture(canvas, true);
  // The skyline boxes have 0..1 face UVs, so bake a sparse tile count.
  tex.repeat.set(2, 6);
  return tex;
}

/** Soft radial glow sprite. */
export function createGlowTexture(): THREE.CanvasTexture {
  const { canvas, ctx } = canvas2d(128, 128);
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.28)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Center floor emblem decal. */
export function createEmblemTexture(): THREE.CanvasTexture {
  const s = 1024;
  const { canvas, ctx } = canvas2d(s, s);
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.translate(c, c);

  // Lifted palette hues so additive blending on the dark floor keeps them readable.
  const teal = '#4a8b91';
  const ochre = '#cc9850';
  const terracotta = '#b8603f';
  const cream = '#f2ead8';

  // Outer ring: soft glow stroke + crisp core
  ctx.strokeStyle = teal;
  ctx.globalAlpha = 0.22;
  ctx.lineWidth = 18;
  ctx.beginPath();
  ctx.arc(0, 0, 440, 0, TAU);
  ctx.stroke();
  ctx.globalAlpha = 0.9;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(0, 0, 440, 0, TAU);
  ctx.stroke();

  ctx.globalAlpha = 0.4;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, 0, 410, 0, TAU);
  ctx.stroke();

  // Bold segmented outer arcs
  ctx.strokeStyle = ochre;
  ctx.lineWidth = 26;
  ctx.globalAlpha = 0.22;
  for (let i = 0; i < 3; i++) {
    const a0 = -Math.PI / 2 + i * (TAU / 3) + 0.1;
    ctx.beginPath();
    ctx.arc(0, 0, 375, a0, a0 + TAU / 3 - 0.2);
    ctx.stroke();
  }
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = 14;
  for (let i = 0; i < 3; i++) {
    const a0 = -Math.PI / 2 + i * (TAU / 3) + 0.1;
    ctx.beginPath();
    ctx.arc(0, 0, 375, a0, a0 + TAU / 3 - 0.2);
    ctx.stroke();
  }

  // Tick marks
  ctx.strokeStyle = teal;
  ctx.globalAlpha = 0.75;
  ctx.lineWidth = 3;
  for (let i = 0; i < 72; i++) {
    const a = (i / 72) * TAU;
    const long = i % 6 === 0;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * (long ? 270 : 288), Math.sin(a) * (long ? 270 : 288));
    ctx.lineTo(Math.cos(a) * 318, Math.sin(a) * 318);
    ctx.stroke();
  }

  // Inner tech ring
  ctx.strokeStyle = ochre;
  ctx.globalAlpha = 0.62;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, 258, 0, TAU);
  ctx.stroke();
  ctx.strokeStyle = terracotta;
  ctx.beginPath();
  ctx.arc(0, 0, 205, 0, TAU);
  ctx.stroke();

  // Wedge cutouts
  ctx.globalCompositeOperation = 'destination-out';
  ctx.lineWidth = 26;
  for (let i = 0; i < 4; i++) {
    const a = Math.PI / 4 + (i * Math.PI) / 2;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * 380, Math.sin(a) * 380);
    ctx.lineTo(Math.cos(a) * 460, Math.sin(a) * 460);
    ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';

  // Big center text
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.globalAlpha = 0.35;
  ctx.fillStyle = teal;
  ctx.font = '700 198px Rajdhani, sans-serif';
  ctx.fillText('09', 4, -8);
  ctx.globalAlpha = 1;
  ctx.fillStyle = 'rgba(242, 234, 216, 0.97)';
  ctx.font = '700 190px Rajdhani, sans-serif';
  ctx.fillText('09', 0, -12);

  ctx.fillStyle = ochre;
  ctx.font = '400 32px "Share Tech Mono", monospace';
  ctx.fillText('S E C T O R', 0, -128);
  ctx.fillStyle = ochre;
  ctx.fillText('B R E A C H   P O I N T', 0, 118);

  // Corner brackets
  ctx.strokeStyle = teal;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 8;
  for (let i = 0; i < 4; i++) {
    ctx.save();
    ctx.rotate((i * Math.PI) / 2 + Math.PI / 4);
    ctx.beginPath();
    ctx.moveTo(455, 330);
    ctx.lineTo(455, 395);
    ctx.lineTo(390, 395);
    ctx.stroke();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Billboard sign textures. Additive blending turns the dark ink background transparent. */
export function createSignTexture(
  variant: 'sector' | 'city' | 'warning',
): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const { canvas, ctx } = canvas2d(w, h);
  // Very dark warm ink: stays near-transparent under additive blending.
  ctx.fillStyle = '#141210';
  ctx.fillRect(0, 0, w, h);

  // Lifted pencil hues so additive signs read against the night scene.
  const teal = '#4f979d';
  const ochre = '#d49d52';
  const terracotta = '#c6603f';
  const cream = '#f2ead8';
  const acc = variant === 'warning' ? terracotta : variant === 'city' ? ochre : teal;
  const rng = makeRng(variant === 'sector' ? 7 : variant === 'city' ? 19 : 31);

  // Scanlines & glitch bands
  ctx.fillStyle = acc;
  ctx.globalAlpha = 0.08;
  for (let y = 0; y < h; y += 6) ctx.fillRect(0, y, w, 2);
  ctx.globalAlpha = 0.16;
  for (let i = 0; i < 7; i++) ctx.fillRect(rng() * w, rng() * h, 60 + rng() * 240, 4 + rng() * 8);
  ctx.globalAlpha = 1;

  // Border
  ctx.strokeStyle = acc;
  ctx.lineWidth = 5;
  ctx.strokeRect(22, 22, w - 44, h - 44);
  ctx.lineWidth = 2;
  ctx.strokeRect(38, 38, w - 76, h - 76);
  // Corner notches
  ctx.fillStyle = acc;
  ctx.fillRect(22, 22, 70, 12);
  ctx.fillRect(22, 22, 12, 70);
  ctx.fillRect(w - 92, h - 34, 70, 12);
  ctx.fillRect(w - 34, h - 92, 12, 70);

  ctx.textBaseline = 'middle';

  if (variant === 'sector') {
    ctx.fillStyle = teal;
    ctx.font = '400 30px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('// DISTRICT 09', 70, 108);
    ctx.textAlign = 'right';
    ctx.fillText('ORBITAL LINK: STABLE', w - 70, 108);
    ctx.textAlign = 'left';
    ctx.fillStyle = cream;
    ctx.font = '700 190px Rajdhani, sans-serif';
    ctx.fillText('SECTOR 09', 62, 262);
    ctx.fillStyle = ochre;
    ctx.font = '700 62px Rajdhani, sans-serif';
    ctx.fillText('BREACH PROTOCOL ACTIVE', 68, 392);
    ctx.fillStyle = teal;
    ctx.fillRect(68, 430, 580, 6);
    ctx.fillRect(668, 430, 80, 6);
    ctx.fillRect(768, 430, 24, 6);
  } else if (variant === 'city') {
    ctx.fillStyle = ochre;
    ctx.font = '400 30px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('NIGHT DISTRICT // 2089', 70, 108);
    ctx.fillStyle = cream;
    ctx.font = '700 236px Rajdhani, sans-serif';
    ctx.fillText('NEON', 58, 262);
    ctx.fillStyle = teal;
    ctx.font = '700 132px Rajdhani, sans-serif';
    ctx.fillText('NEVER SLEEPS', 66, 408);
    ctx.fillStyle = ochre;
    for (let i = 0; i < 5; i++) ctx.fillRect(760 + i * 34, 360, 22, 62);
  } else {
    ctx.fillStyle = acc;
    ctx.font = '400 32px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('!! CONTAINMENT ALERT !!', 70, 108);
    ctx.fillStyle = cream;
    ctx.font = '700 172px Rajdhani, sans-serif';
    ctx.fillText('DANGER', 62, 236);
    ctx.fillStyle = acc;
    ctx.font = '700 112px Rajdhani, sans-serif';
    ctx.fillText('LIVE FIRE ZONE', 66, 350);
    ctx.strokeStyle = acc;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(840, 150);
    ctx.lineTo(920, 290);
    ctx.lineTo(760, 290);
    ctx.closePath();
    ctx.stroke();
    ctx.font = '700 104px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('!', 840, 255);
    ctx.textAlign = 'left';
    ctx.fillRect(66, 410, 840, 8);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Small warning / lane-decal texture for the deck. */
export function createWarningTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 128;
  const { canvas, ctx } = canvas2d(w, h);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = 'rgba(187, 138, 69, 0.88)';
  ctx.fillRect(0, 0, w, h);
  for (let i = -2; i < 18; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(38, 35, 31, 0.95)' : 'rgba(178, 92, 61, 0.92)';
    ctx.beginPath();
    ctx.moveTo(i * 40, h);
    ctx.lineTo(i * 40 + 20, h);
    ctx.lineTo(i * 40 + 68, 0);
    ctx.lineTo(i * 40 + 48, 0);
    ctx.closePath();
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Cordyceps ground creep: dark olive tendril scribbles and bracket-fungus shelf
 * clusters on a transparent canvas. Loose ink + pencil passes so the sketch
 * post-pass reads it as growth on the street, not a pasted sticker.
 */
export function createCreepTexture(): THREE.CanvasTexture {
  const S = 512;
  const PAD = 36;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0x6179642e);
  ctx.clearRect(0, 0, S, S);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const INK = '18, 21, 11';
  const DARK = '43, 52, 24';
  const OLIVE = '82, 96, 44';
  const OLIVE_MID = '106, 118, 56';
  const PALE = '150, 156, 86';

  const inBounds = (x: number, y: number): boolean => x > PAD && x < S - PAD && y > PAD && y < S - PAD;

  /** Soft irregular stain fading to zero alpha, so the decal has no hard edge. */
  const stain = (x: number, y: number, rx: number, ry: number, rot: number, color: string, alpha: number): void => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, rx * 0.12, 0, 0, rx);
    g.addColorStop(0, pc(color, alpha));
    g.addColorStop(0.55, pc(color, alpha * 0.5));
    g.addColorStop(1, pc(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, TAU);
    ctx.fill();
    ctx.restore();
  };

  /** Tapered hand-drawn stroke: ink underlay, olive body, thin pale pencil edge. */
  const inkStroke = (pts: Array<[number, number]>, w0: number, w1: number, alpha: number): void => {
    for (let i = 0; i < pts.length - 1; i++) {
      const k = i / Math.max(1, pts.length - 2);
      const w = w0 + (w1 - w0) * k;
      const [ax, ay] = pts[i]!;
      const [bx, by] = pts[i + 1]!;
      ctx.strokeStyle = pc(INK, alpha * 0.52);
      ctx.lineWidth = w + 2.2;
      ctx.beginPath();
      ctx.moveTo(ax + 1.2, ay + 1.1);
      ctx.lineTo(bx + 1.2, by + 1.1);
      ctx.stroke();

      ctx.strokeStyle = pc(i % 3 === 0 ? OLIVE_MID : OLIVE, alpha * (0.76 + rng() * 0.24));
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx, by);
      ctx.stroke();

      if (w > 3.2) {
        ctx.strokeStyle = pc(PALE, alpha * 0.3);
        ctx.lineWidth = Math.max(1, w * 0.22);
        ctx.beginPath();
        ctx.moveTo(ax - w * 0.26, ay - w * 0.26);
        ctx.lineTo(bx - w * 0.26, by - w * 0.26);
        ctx.stroke();
      }
    }
  };

  const tendril = (x: number, y: number, ang: number, len: number, width: number, depth: number): void => {
    let px = x;
    let py = y;
    let a = ang;
    const steps = Math.max(4, Math.round(len / 13));
    const step = len / steps;
    const curl = (rng() - 0.5) * 0.34;
    const pts: Array<[number, number]> = [[px, py]];
    let branchAt = depth > 0 ? 2 + Math.floor(rng() * Math.max(1, steps - 3)) : -1;
    let branchSide = rng() > 0.5 ? 1 : -1;
    for (let i = 0; i < steps; i++) {
      a += curl * 0.34 + (rng() - 0.5) * 0.72;
      px += Math.cos(a) * step;
      py += Math.sin(a) * step;
      if (!inBounds(px, py)) break;
      pts.push([px, py]);
      if (depth > 0 && i === branchAt) {
        tendril(px, py, a + branchSide * (0.5 + rng() * 0.55), len * (0.32 + rng() * 0.24), width * 0.56, depth - 1);
        branchSide *= -1;
        branchAt += 2 + Math.floor(rng() * 3);
        if (branchAt >= steps - 1) branchAt = -1;
      }
    }
    if (pts.length < 2) return;
    inkStroke(pts, width, Math.max(1.8, width * 0.3), 0.86);

    // Wiry curled tip on some of the longest tendrils.
    if (depth === 0 && rng() > 0.4) {
      const tipW = Math.max(1.6, width * 0.3);
      const tip: Array<[number, number]> = [[px, py]];
      let tx = px;
      let ty = py;
      let ta = a;
      for (let i = 0; i < 5; i++) {
        ta += 0.52 + rng() * 0.3;
        tx += Math.cos(ta) * (tipW * 2.8 + 2.5);
        ty += Math.sin(ta) * (tipW * 2.8 + 2.5);
        if (!inBounds(tx, ty)) break;
        tip.push([tx, ty]);
      }
      if (tip.length > 2) inkStroke(tip, tipW, tipW * 0.55, 0.8);
    }
  };

  /** Bracket-fungus shelf cluster: overlapping hatched fans anchored at (x,y). */
  const shelfCluster = (x: number, y: number, r: number, side: number): void => {
    const count = 2 + Math.floor(rng() * 3);
    for (let s = 0; s < count; s++) {
      const sr = r * (0.62 + rng() * 0.48);
      const ang = side * (0.1 + rng() * 0.55) + (rng() - 0.5) * 0.35;
      const a0 = ang - 0.62 - rng() * 0.25;
      const a1 = ang + 0.62 + rng() * 0.25;
      const ox = x + (rng() - 0.5) * r * 0.55;
      const oy = y + (rng() - 0.5) * r * 0.55;
      stain(ox + Math.cos(ang) * sr * 0.4, oy + Math.sin(ang) * sr * 0.4, sr * 1.05, sr * 0.8, ang, DARK, 0.32);

      const segs = 7;
      ctx.beginPath();
      ctx.moveTo(ox, oy);
      for (let i = 0; i <= segs; i++) {
        const aa = a0 + ((a1 - a0) * i) / segs;
        const rr = sr * (0.84 + 0.16 * Math.sin(i * 2.4 + s));
        ctx.lineTo(ox + Math.cos(aa) * rr, oy + Math.sin(aa) * rr);
      }
      ctx.closePath();
      ctx.fillStyle = pc(s % 2 === 0 ? OLIVE : DARK, 0.56 + rng() * 0.18);
      ctx.fill();
      ctx.strokeStyle = pc(INK, 0.82);
      ctx.lineWidth = 3.4;
      ctx.stroke();

      // Concentric growth bands + radial gill hatching.
      for (let b = 1; b <= 2; b++) {
        ctx.strokeStyle = pc(b === 1 ? DARK : PALE, b === 1 ? 0.55 : 0.4);
        ctx.lineWidth = 1.6 + b * 0.6;
        ctx.beginPath();
        ctx.arc(ox, oy, sr * (0.34 + b * 0.22), a0 + 0.08, a1 - 0.08);
        ctx.stroke();
      }
      const gills = 4 + Math.floor(rng() * 3);
      for (let g = 1; g < gills; g++) {
        const aa = a0 + ((a1 - a0) * g) / gills;
        ctx.strokeStyle = pc(INK, 0.4 + rng() * 0.18);
        ctx.lineWidth = 1 + rng() * 1.1;
        ctx.beginPath();
        ctx.moveTo(ox + Math.cos(aa) * sr * 0.3, oy + Math.sin(aa) * sr * 0.3);
        ctx.lineTo(ox + Math.cos(aa) * sr * 0.92, oy + Math.sin(aa) * sr * 0.92);
        ctx.stroke();
      }
    }
  };

  // Colony anchors: one main patch + two satellites inside the safe margin.
  const anchors: Array<[number, number, number]> = [
    [244, 246, 1],
    [348, 340, 0.62],
    [172, 352, 0.55],
  ];
  for (const [ax, ay, scale] of anchors) {
    const spread = 128 * scale;
    // Damp rot wash
    for (let i = 0; i < 4; i++) {
      const ang = rng() * TAU;
      const rr = rng() * spread * 0.62;
      const rx = (46 + rng() * 44) * scale;
      stain(
        Math.max(PAD + rx, Math.min(S - PAD - rx, ax + Math.cos(ang) * rr)),
        Math.max(PAD + rx, Math.min(S - PAD - rx, ay + Math.sin(ang) * rr)),
        rx,
        rx * (0.55 + rng() * 0.35),
        rng() * Math.PI,
        i % 2 === 0 ? OLIVE : DARK,
        0.2 + rng() * 0.12,
      );
    }

    // Tendril roots radiating out from the colony core.
    const roots = Math.round(7 * scale) + 2;
    for (let i = 0; i < roots; i++) {
      const ang = (i / roots) * TAU + (rng() - 0.5) * 0.9;
      const rr = rng() * spread * 0.4;
      const rx = ax + Math.cos(ang) * rr;
      const ry = ay + Math.sin(ang) * rr;
      if (!inBounds(rx, ry)) continue;
      tendril(rx, ry, ang + (rng() - 0.5) * 0.5, (66 + rng() * 86) * (0.65 + scale * 0.6), 4.4 + rng() * 3.2, 2);
    }

    // Shelf blobs nested around the core.
    const shelves = Math.round(3 * scale) + 1;
    for (let i = 0; i < shelves; i++) {
      const ang = rng() * TAU;
      const rr = rng() * spread * 0.34;
      const sx = Math.max(PAD + 34, Math.min(S - PAD - 34, ax + Math.cos(ang) * rr));
      const sy = Math.max(PAD + 34, Math.min(S - PAD - 34, ay + Math.sin(ang) * rr));
      shelfCluster(sx, sy, (20 + rng() * 16) * (0.6 + scale * 0.6), rng() > 0.5 ? 1 : -1);
    }

    // Spore flecks / pencil stipple.
    for (let i = 0; i < Math.round(36 * scale); i++) {
      const ang = rng() * TAU;
      const rr = Math.sqrt(rng()) * spread * 1.05;
      const fx = ax + Math.cos(ang) * rr;
      const fy = ay + Math.sin(ang) * rr;
      if (!inBounds(fx, fy)) continue;
      const s = 1.2 + rng() * 2.6;
      ctx.fillStyle = pc(i % 3 === 0 ? PALE : i % 3 === 1 ? OLIVE : DARK, 0.24 + rng() * 0.32);
      ctx.fillRect(fx, fy, s, s);
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Dark crimson blood pool decal: irregular overlapping lobes, thin run-off
 * streaks, wet glints and a dried rim, fading to zero alpha at the edges so it
 * sits on the deck without a hard cutout.
 */
export function createBloodTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0xb100d57e);
  ctx.clearRect(0, 0, S, S);
  const cx = S / 2;
  const cy = S / 2;

  const DEEP = '92, 9, 10';
  const DARK = '146, 14, 14';
  const MID = '196, 22, 18';
  const WET = '246, 78, 58';

  const blob = (x: number, y: number, rx: number, ry: number, rot: number, color: string, alpha: number): void => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, ry / rx);
    const g = ctx.createRadialGradient(0, 0, rx * 0.12, 0, 0, rx);
    g.addColorStop(0, pc(color, alpha));
    g.addColorStop(0.62, pc(color, alpha * 0.82));
    g.addColorStop(1, pc(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, rx, 0, TAU);
    ctx.fill();
    ctx.restore();
  };

  // main pooled mass: wide overlapping lobes with uneven reach
  const lobes = 8 + Math.floor(rng() * 4);
  for (let i = 0; i < lobes; i++) {
    const ang = (i / lobes) * TAU + (rng() - 0.5) * 0.75;
    const dist = 16 + rng() * 34;
    const rx = 34 + rng() * 34;
    blob(cx + Math.cos(ang) * dist, cy + Math.sin(ang) * dist, rx, rx * (0.62 + rng() * 0.3), rng() * Math.PI, i % 3 === 0 ? MID : DARK, 0.9);
  }
  blob(cx, cy, 58, 48, rng() * Math.PI, DEEP, 0.92);
  blob(cx - 8, cy - 6, 44, 34, rng() * Math.PI, MID, 0.55);

  // run-off / splatter streaks crawling away from the pool
  const streaks = 8 + Math.floor(rng() * 5);
  for (let i = 0; i < streaks; i++) {
    const ang = rng() * TAU;
    const start = 26 + rng() * 22;
    const len = 30 + rng() * 44;
    const w = 4 + rng() * 7;
    const x0 = cx + Math.cos(ang) * start;
    const y0 = cy + Math.sin(ang) * start;
    const x1 = cx + Math.cos(ang) * (start + len);
    const y1 = cy + Math.sin(ang) * (start + len);
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, pc(DARK, 0.7));
    g.addColorStop(0.7, pc(DEEP, 0.55));
    g.addColorStop(1, pc(DEEP, 0));
    ctx.strokeStyle = g;
    ctx.lineCap = 'round';
    ctx.lineWidth = w;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.quadraticCurveTo(
      (x0 + x1) / 2 + (rng() - 0.5) * 14,
      (y0 + y1) / 2 + (rng() - 0.5) * 14,
      x1,
      y1,
    );
    ctx.stroke();
    // droplet at the tip
    if (rng() > 0.35) {
      ctx.fillStyle = pc(DEEP, 0.6 + rng() * 0.25);
      ctx.beginPath();
      ctx.arc(x1 + (rng() - 0.5) * 6, y1 + (rng() - 0.5) * 6, 1.6 + rng() * 2.2, 0, TAU);
      ctx.fill();
    }
  }

  // wet glossy highlights catching the moon
  for (let i = 0; i < 14; i++) {
    const ang = rng() * TAU;
    const rr = Math.sqrt(rng()) * 62;
    const x = cx + Math.cos(ang) * rr;
    const y = cy + Math.sin(ang) * rr * 0.82;
    const rx = 4 + rng() * 10;
    blob(x, y, rx, rx * 0.32, ang + 0.6, WET, 0.22 + rng() * 0.2);
  }

  // dark ink rim flecks around the clot
  for (let i = 0; i < 40; i++) {
    const ang = rng() * TAU;
    const rr = 46 + rng() * 54;
    ctx.fillStyle = pc(DEEP, 0.25 + rng() * 0.35);
    const s = 1 + rng() * 2.4;
    ctx.fillRect(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr * 0.85, s, s);
  }

  // guarantee fully transparent edges (no clamped edge artifacts)
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(cx, cy, S * 0.3, cx, cy, S * 0.49);
  mask.addColorStop(0, 'rgba(0,0,0,1)');
  mask.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'source-over';

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Tileable wet asphalt for the open-city streets. */
export function createStreetTextures(): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const rng = makeRng(7331);
  const albedo = canvas2d(size, size);
  const rough = canvas2d(size, size);
  const a = albedo.ctx;
  const r = rough.ctx;
  a.fillStyle = '#0f1218';
  a.fillRect(0, 0, size, size);
  r.fillStyle = 'rgb(150,150,150)';
  r.fillRect(0, 0, size, size);

  const flecks = ['242, 234, 216', '79, 151, 157', '204, 154, 86', '178, 92, 61'];

  // Large worn patches
  for (let i = 0; i < 26; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 24 + rng() * 90;
    const g = a.createRadialGradient(x, y, 0, x, y, rad);
    const bright = rng() > 0.5;
    g.addColorStop(0, bright ? 'rgba(63, 125, 131, 0.22)' : 'rgba(8, 9, 11, 0.38)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    a.fillStyle = g;
    a.beginPath();
    a.arc(x, y, rad, 0, TAU);
    a.fill();
  }

  // Fine aggregate grain
  for (let i = 0; i < 9000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const s = 0.6 + rng() * 1.6;
    a.fillStyle = rng() > 0.45
      ? `rgba(${flecks[Math.floor(rng() * flecks.length)], 0.07})`
      : 'rgba(8, 9, 11, 0.16)';
    a.fillRect(x, y, s, s);
  }

  // Tar seams / cracks
  for (let i = 0; i < 14; i++) {
    let x = rng() * size;
    let y = rng() * size;
    let ang = rng() * TAU;
    a.strokeStyle = 'rgba(10, 8, 7, 0.58)';
    a.lineWidth = 1 + rng() * 1.6;
    a.beginPath();
    a.moveTo(x, y);
    for (let k = 0; k < 6; k++) {
      ang += (rng() - 0.5) * 0.9;
      x += Math.cos(ang) * (12 + rng() * 20);
      y += Math.sin(ang) * (12 + rng() * 20);
      a.lineTo(x, y);
    }
    a.stroke();
  }

  // Tyre sheen streaks (ochre + dusty teal + terracotta bounce)
  for (let i = 0; i < 30; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const len = 50 + rng() * 130;
    const ang = rng() > 0.5 ? 0 : Math.PI / 2;
    const g = a.createLinearGradient(x, y, x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    const q = rng();
    const sheen = q > 0.68 ? '204, 154, 86' : q > 0.34 ? '79, 151, 157' : '178, 92, 61';
    g.addColorStop(0, `rgba(${sheen}, 0)`);
    g.addColorStop(0.5, `rgba(${sheen}, 0.13)`);
    g.addColorStop(1, `rgba(${sheen}, 0)`);
    a.strokeStyle = g;
    a.lineWidth = 1.5 + rng() * 2.5;
    a.beginPath();
    a.moveTo(x, y);
    a.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    a.stroke();
  }

  // Puddles: smooth low-roughness blobs
  for (let i = 0; i < 18; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 22 + rng() * 62;
    const rx = rad;
    const ry = rad * (0.5 + rng() * 0.4);
    const rot = rng() * Math.PI;
    const rg = r.createRadialGradient(x, y, rad * 0.12, x, y, rad);
    rg.addColorStop(0, 'rgba(22, 22, 22, 0.94)');
    rg.addColorStop(0.6, 'rgba(40, 40, 40, 0.6)');
    rg.addColorStop(1, 'rgba(70, 70, 70, 0)');
    r.fillStyle = rg;
    r.beginPath();
    r.ellipse(x, y, rx, ry, rot, 0, TAU);
    r.fill();
    const ag = a.createRadialGradient(x, y, rad * 0.08, x, y, rad);
    ag.addColorStop(0, 'rgba(6, 8, 12, 0.56)');
    ag.addColorStop(1, 'rgba(6, 8, 12, 0)');
    a.fillStyle = ag;
    a.beginPath();
    a.ellipse(x, y, rx, ry, rot, 0, TAU);
    a.fill();
  }

  const map = toTexture(albedo.canvas, true);
  const roughnessMap = toTexture(rough.canvas, false);
  return { map, roughnessMap };
}
