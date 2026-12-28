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

/** Ink Night pigment palette (RGB triples): sumi, washi, indigo, vermilion, gold, moss, teal. */
const P = {
  ink: '26, 23, 20',
  cream: '241, 230, 204',
  teal: '47, 133, 133',
  prussian: '31, 78, 121',
  ochre: '200, 150, 62',
  terracotta: '200, 64, 42',
  rose: '215, 142, 147',
};

const pc = (color: string, alpha = 1): string => `rgba(${color}, ${alpha})`;
const TILE = 256;
/** Sumi shadow tone for recessed grooves and cracks. */
const DARK = '26, 23, 20';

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
  chalk: '246, 238, 218',
  light: '241, 230, 204',
  line: '26, 23, 20',
  cool: '118, 138, 154',
  mid: '150, 128, 100',
  dim: '74, 62, 48',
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
  // Facade generators pass cool/dark bases; remap them onto a luminous washi sheet
  // (the slight input differences become paper-stock variations).
  const wr = Math.round(186 + base[0] * 0.45);
  const wg = Math.round(164 + base[1] * 0.42);
  const wb = Math.round(126 + base[2] * 0.4);
  for (let y = 0; y < TILE; y++) {
    const t = (y / TILE) * TAU;
    const k = Math.sin(t) * 3 + Math.sin(t * 2 + 0.4) * 1.2 + Math.sin(t * 3 + 1.1) * 1.3;
    ctx.fillStyle = `rgb(${Math.round(wr + k)}, ${Math.round(wg + k)}, ${Math.round(wb + k)})`;
    ctx.fillRect(0, y, TILE, 1);
  }
  hatchRect(ctx, rng, 0, 0, TILE, TILE, W.light, 0.28, 7.4, -1.12, 1.5);
  hatchRect(ctx, rng, 0, 0, TILE, TILE, DARK, 0.13, 9, 0.9, 1.6);
  speckle(ctx, rng, TILE, TILE, [W.light, W.mid, W.dim], 420, 0.12);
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

// ------------------------------------------------------------------ Japanese facade swatches
// Each 256 px tile is ~2.5 m of wall and wraps seamlessly. Materials are washi plaster,
// dark timber framing, koshi lattice, weathered planks and namako-kabe tile, drawn as
// sumi linework with restrained vermilion / indigo pigment.

/** Wrapped vertical timber posts with sumi edges and grain. */
function timberPosts(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  xs: number[],
  w: number,
  color: string,
  alpha: number,
): void {
  for (const x of xs) {
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(DARK, 0.4);
      ctx.fillRect(x - w / 2 - 2, 0, w + 4, TILE);
      ctx.fillStyle = pc(color, alpha);
      ctx.fillRect(x - w / 2, 0, w, TILE);
      ctx.strokeStyle = pc(DARK, 0.22);
      ctx.lineWidth = 1;
      for (let k = 0; k < 5; k++) {
        const gx = x - w / 2 + 2 + rng() * (w - 4);
        const gy = rng() * TILE;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + (rng() - 0.5) * 2, gy + 18 + rng() * 30);
        ctx.stroke();
      }
      ctx.fillStyle = pc(P.ink, 0.88);
      ctx.fillRect(x - w / 2 - 1.2, 0, 2, TILE);
      ctx.fillRect(x + w / 2 - 0.8, 0, 2, TILE);
      ctx.fillStyle = pc(W.chalk, 0.2);
      ctx.fillRect(x - w / 2 + 2, 0, Math.max(1, w * 0.14), TILE);
    });
  }
}

/** Wrapped horizontal timber beams with sumi edges and grain. */
function timberBeams(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  ys: number[],
  h: number,
  color: string,
  alpha: number,
): void {
  for (const y of ys) {
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(DARK, 0.4);
      ctx.fillRect(0, y - h / 2 - 2, TILE, h + 4);
      ctx.fillStyle = pc(color, alpha);
      ctx.fillRect(0, y - h / 2, TILE, h);
      ctx.strokeStyle = pc(DARK, 0.22);
      ctx.lineWidth = 1;
      for (let k = 0; k < 6; k++) {
        const gx = rng() * TILE;
        const gy = y - h / 2 + 2 + rng() * Math.max(1, h - 4);
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + 22 + rng() * 40, gy + (rng() - 0.5) * 1.6);
        ctx.stroke();
      }
      ctx.fillStyle = pc(P.ink, 0.88);
      ctx.fillRect(0, y - h / 2 - 1.2, TILE, 2);
      ctx.fillRect(0, y + h / 2 - 0.8, TILE, 2);
      ctx.fillStyle = pc(W.chalk, 0.2);
      ctx.fillRect(0, y - h / 2 + 2, TILE, Math.max(1, h * 0.14));
    });
  }
}

/** Shoji paper panel: warm paper, ink lattice and timber frame. */
function shojiPanel(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  x: number,
  y: number,
  w: number,
  h: number,
  cols: number,
  rows: number,
  frame: string,
): void {
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  g.addColorStop(0, pc(P.cream, 0.92));
  g.addColorStop(1, pc('226, 207, 169', 0.92));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  for (let i = 0; i < 5; i++) {
    washBlob(ctx, x + rng() * w, y + rng() * h, 10 + rng() * 16, 8 + rng() * 12, i % 2 ? W.chalk : W.mid, 0.16);
  }
  ctx.fillStyle = pc(frame, 0.9);
  const tw = Math.max(2, Math.min(w, h) * 0.055);
  for (let c = 1; c < cols; c++) ctx.fillRect(x + (w * c) / cols - tw / 2, y, tw, h);
  for (let r = 1; r < rows; r++) ctx.fillRect(x, y + (h * r) / rows - tw / 2, w, tw);
  frameFill(ctx, x, y, w, h, frame, Math.max(3, tw * 1.5), 0.95);
  ctx.strokeStyle = pc(DARK, 0.35);
  ctx.lineWidth = 1;
  ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
}

/** Weathered horizontal wood planks (wrapped across the tile). */
function woodPlanks(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  y0: number,
  y1: number,
  plankH: number,
  color: string,
  alpha: number,
): void {
  for (let y = y0; y < y1; y += plankH) {
    const tone = alpha * (0.78 + rng() * 0.32);
    wrapRect(ctx, 0, y, TILE, plankH - 1.5, pc(color, tone));
    wrapRect(ctx, 0, y + plankH - 3.5, TILE, 2.4, pc(DARK, 0.55));
    wrapRect(ctx, 0, y + 1.2, TILE, 1.6, pc(W.chalk, 0.18));
    // Grain strokes.
    for (let k = 0; k < 3; k++) {
      const gx = rng() * TILE;
      const gy = y + 3 + rng() * Math.max(1, plankH - 8);
      const len = 20 + rng() * 60;
      tileWrap(ctx, () => {
        ctx.strokeStyle = pc(DARK, 0.24);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + len, gy + (rng() - 0.5) * 2);
        ctx.stroke();
      });
    }
    // Occasional plank butt joint.
    if (rng() < 0.55) {
      const jx = rng() * TILE;
      wrapRect(ctx, jx, y, 2, plankH - 2, pc(DARK, 0.5));
    }
  }
}

/** Vertical koshi lattice over a warm paper backing (wrapped). */
function koshiLattice(
  ctx: CanvasRenderingContext2D,
  rng: () => number,
  y0: number,
  y1: number,
  slatW: number,
  gap: number,
  color: string,
): void {
  wrapRect(ctx, 0, y0, TILE, y1 - y0, pc('226, 207, 169', 0.72));
  // Shadowed backing streaks.
  for (let i = 0; i < 6; i++) {
    washBlob(ctx, rng() * TILE, y0 + rng() * (y1 - y0), 18 + rng() * 22, 12 + rng() * 16, DARK, 0.12);
  }
  const step = slatW + gap;
  for (let x = 0; x < TILE; x += step) {
    wrapRect(ctx, x, y0, slatW, y1 - y0, pc(color, 0.92));
    wrapRect(ctx, x + slatW - 1, y0, 1.8, y1 - y0, pc(P.ink, 0.85));
    wrapRect(ctx, x, y0, 1.4, y1 - y0, pc(DARK, 0.4));
    wrapRect(ctx, x + 1.6, y0, 1.4, y1 - y0, pc(W.chalk, 0.16));
  }
  // Horizontal rails.
  for (const ry of [y0, (y0 + y1) / 2, y1]) {
    wrapRect(ctx, 0, ry - 3, TILE, 6, pc(color, 0.96));
    wrapRect(ctx, 0, ry - 4, TILE, 2, pc(P.ink, 0.9));
    wrapRect(ctx, 0, ry + 3, TILE, 2, pc(P.ink, 0.85));
  }
}

/** Namako-kabe: dark tile wainscot with raised chalk diagonal joints (wrapped). */
function namakoWall(ctx: CanvasRenderingContext2D, rng: () => number, y0: number, y1: number): void {
  wrapRect(ctx, 0, y0, TILE, y1 - y0, pc('44, 62, 78', 0.82));
  const cell = 32;
  for (let y = y0; y < y1; y += cell) {
    for (let x = 0; x < TILE; x += cell) {
      const tone = rng();
      if (tone < 0.4) wrapRect(ctx, x + 3, y + 3, cell - 6, cell - 6, pc(DARK, 0.16));
      else if (tone > 0.75) wrapRect(ctx, x + 3, y + 3, cell - 6, cell - 6, pc(W.cool, 0.12));
    }
  }
  // Diagonal raised joints (two directions), wrapped.
  tileWrap(ctx, () => {
    ctx.strokeStyle = pc(W.chalk, 0.62);
    ctx.lineWidth = 3.2;
    for (let i = -TILE; i <= TILE * 2; i += cell) {
      ctx.beginPath();
      ctx.moveTo(i, y0);
      ctx.lineTo(i + (y1 - y0), y1);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(i, y1);
      ctx.lineTo(i + (y1 - y0), y0);
      ctx.stroke();
    }
    ctx.strokeStyle = pc(DARK, 0.55);
    ctx.lineWidth = 1.4;
    for (let i = -TILE; i <= TILE * 2; i += cell) {
      ctx.beginPath();
      ctx.moveTo(i + 2.6, y0);
      ctx.lineTo(i + (y1 - y0) + 2.6, y1);
      ctx.stroke();
    }
  });
  // Clip the diagonal joints to the wainscot band by re-covering above/below with paper.
  // (callers draw plaster above y0; the band bottom is the tile edge)
  void y0;
}

/** Lacquered vermilion temple / pagoda wall: plaster field, posts, beams, bracket marks. */
function drawTower(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [72, 76, 84]);
  // Plaster wash variation and fine mottling.
  for (let i = 0; i < 5; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 26 + rng() * 36, 18 + rng() * 26, i % 2 ? W.chalk : W.mid, 0.12);
  }
  // Subtle plaster panel joints.
  handJointH(ctx, jointSegments(rng, TILE), 0, 64, W.mid, 0.35, 1.8, 1.6);
  handJointH(ctx, jointSegments(rng, TILE), 0, 192, W.mid, 0.3, 1.8, 1.6);
  // Vermilion posts and beams with ink keylines.
  timberPosts(ctx, rng, [32, 160], 24, P.terracotta, 0.86);
  timberBeams(ctx, rng, [0, 128], 20, P.terracotta, 0.84);
  // Ochre bracket blocks under the beams.
  for (const bx of [64, 96, 192, 224]) {
    wrapRect(ctx, bx - 7, 16, 14, 12, pc(P.ochre, 0.8));
    wrapRect(ctx, bx - 7, 16, 14, 2.4, pc(P.ink, 0.85));
    wrapRect(ctx, bx - 7, 26, 14, 2.4, pc(P.ink, 0.7));
  }
  // Small round temple crest in each bay.
  for (const cx of [96, 224]) {
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(P.ink, 0.75);
      ctx.beginPath();
      ctx.arc(cx, 72, 13, 0, TAU);
      ctx.fill();
      ctx.fillStyle = pc(P.cream, 0.85);
      ctx.beginPath();
      ctx.arc(cx, 72, 9.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = pc(P.terracotta, 0.9);
      ctx.beginPath();
      ctx.arc(cx, 72, 5.5, 0, TAU);
      ctx.fill();
    });
  }
}

/** Ryokan plaster and dark timber frame with shoji panels. */
function drawOffice(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [64, 70, 78]);
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 28 + rng() * 34, 20 + rng() * 24, i % 2 ? W.chalk : W.dim, 0.11);
  }
  // Two shoji bays per tile with heavy timber frame around them.
  shojiPanel(ctx, rng, 22, 62, 92, 120, 4, 5, P.ink);
  shojiPanel(ctx, rng, 142, 62, 92, 120, 4, 5, P.ink);
  timberPosts(ctx, rng, [0, 128], 16, '74, 52, 36', 0.9);
  timberBeams(ctx, rng, [0, 40, 200, 240], 14, '74, 52, 36', 0.88);
  // Indigo plaster frieze between the beams.
  wrapRect(ctx, 0, 204, TILE, 28, pc(P.prussian, 0.24));
  // Small indigo noren crest marks along the top band.
  for (const cx of [64, 192]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.prussian, 0.7);
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(cx, 16, 8, 0, TAU);
      ctx.stroke();
    });
  }
}

/** Nagaya row house: weathered plank wainscot under plaster and timber posts. */
function drawApartment(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [76, 70, 64]);
  woodPlanks(ctx, rng, 92, TILE, 20, '112, 78, 50', 0.62);
  timberBeams(ctx, rng, [0, 84, 240], 14, '66, 46, 32', 0.9);
  timberPosts(ctx, rng, [0, 128], 14, '66, 46, 32', 0.86);
  // A narrow paper window in the plaster band (wrapped in x).
  shojiPanel(ctx, rng, 40, 22, 64, 44, 3, 2, P.ink);
  shojiPanel(ctx, rng, 168, 22, 64, 44, 3, 2, P.ink);
  // Plaster mottling.
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, rng() * TILE, rng() * 80, 26 + rng() * 26, 14 + rng() * 18, i % 2 ? W.chalk : W.mid, 0.14);
  }
}

/** Mill / workshop: white plaster with exposed half-timbering and diagonal braces. */
function drawIndustrial(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [70, 74, 70]);
  for (let i = 0; i < 5; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 30 + rng() * 32, 20 + rng() * 22, i % 2 ? W.chalk : W.dim, 0.12);
  }
  // Half-timbered braces in the lower bays.
  tileWrap(ctx, () => {
    ctx.strokeStyle = pc('74, 52, 36', 0.86);
    ctx.lineWidth = 12;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(8, 184);
    ctx.lineTo(120, 248);
    ctx.moveTo(136, 248);
    ctx.lineTo(248, 184);
    ctx.stroke();
    ctx.strokeStyle = pc(P.ink, 0.8);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(2, 176);
    ctx.lineTo(114, 240);
    ctx.moveTo(142, 240);
    ctx.lineTo(254, 176);
    ctx.stroke();
  });
  timberPosts(ctx, rng, [0, 128], 18, '74, 52, 36', 0.9);
  timberBeams(ctx, rng, [0, 128, 248], 18, '74, 52, 36', 0.88);
  // Small ochre-painted mill cross in the upper bay.
  for (const cx of [64, 192]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.ochre, 0.78);
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(cx - 14, 64);
      ctx.lineTo(cx + 14, 64);
      ctx.moveTo(cx, 50);
      ctx.lineTo(cx, 78);
      ctx.stroke();
      ctx.strokeStyle = pc(P.ink, 0.7);
      ctx.lineWidth = 1.8;
      ctx.strokeRect(cx - 20, 44, 40, 40);
    });
  }
}

/** Machiya townhouse: dark koshi lattice storefront under plaster and beam. */
function drawShop(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [82, 74, 70]);
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, rng() * TILE, rng() * 70, 28 + rng() * 30, 16 + rng() * 18, i % 2 ? W.chalk : W.mid, 0.14);
  }
  koshiLattice(ctx, rng, 84, TILE, 9, 9, '62, 42, 28');
  timberBeams(ctx, rng, [0, 70, 84], 16, '58, 40, 28', 0.92);
  timberPosts(ctx, rng, [0, 128], 14, '58, 40, 28', 0.9);
  // Indigo noren strip hanging from the upper beam.
  for (const [nx, nw] of [
    [30, 44],
    [86, 44],
    [158, 44],
    [214, 44],
  ] as const) {
    wrapRect(ctx, nx, 28, nw, 34, pc(P.prussian, 0.6));
    wrapRect(ctx, nx, 28, nw, 3, pc(P.ink, 0.8));
    wrapRect(ctx, nx, 60, nw, 3, pc(P.ink, 0.6));
  }
  // Small cream crest on each noren panel.
  for (const cx of [52, 108, 180, 236]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.cream, 0.86);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.arc(cx, 45, 7, 0, TAU);
      ctx.stroke();
    });
  }
}

/** Watchtower: bold vermilion lacquer bands over plaster with dark timber posts. */
function drawDeco(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [78, 74, 72]);
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 26 + rng() * 30, 18 + rng() * 22, i % 2 ? W.chalk : W.dim, 0.12);
  }
  // Plaster fields between wide vermilion beams.
  timberBeams(ctx, rng, [0, 128], 30, P.terracotta, 0.88);
  timberBeams(ctx, rng, [30, 98, 158, 226], 7, '58, 40, 28', 0.86);
  timberPosts(ctx, rng, [0, 128], 22, '54, 38, 28', 0.9);
  // Gold studs on the vermilion beams.
  for (const by of [0, 128]) {
    for (const bx of [26, 54, 84, 110, 154, 182, 212, 238]) {
      wrapRect(ctx, bx - 4, by - 4, 8, 8, pc(P.ochre, 0.92));
      wrapRect(ctx, bx - 4, by - 4, 8, 1.8, pc(P.ink, 0.8));
    }
  }
  // Diamond crest in each plaster panel.
  for (const cx of [64, 192]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.prussian, 0.72);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx, 48);
      ctx.lineTo(cx + 18, 64);
      ctx.lineTo(cx, 80);
      ctx.lineTo(cx - 18, 64);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = pc(P.ochre, 0.7);
      ctx.beginPath();
      ctx.arc(cx, 64, 4.5, 0, TAU);
      ctx.fill();
    });
  }
}

/** Shrine / temple: luminous plaster with vermilion posts, beams and a lattice transom. */
function drawCivic(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [80, 76, 70]);
  for (let i = 0; i < 5; i++) {
    washBlob(ctx, rng() * TILE, rng() * TILE, 30 + rng() * 34, 22 + rng() * 24, i % 2 ? W.chalk : W.mid, 0.13);
  }
  // Transom lattice near the top.
  for (let x = 16; x < TILE - 12; x += 16) {
    wrapRect(ctx, x, 26, 6, 34, pc(P.terracotta, 0.82));
    wrapRect(ctx, x, 26, 6, 2, pc(P.ink, 0.8));
  }
  wrapRect(ctx, 0, 22, TILE, 5, pc(P.ink, 0.82));
  wrapRect(ctx, 0, 58, TILE, 5, pc(P.ink, 0.82));
  // Vermilion posts and beams.
  timberPosts(ctx, rng, [28, 156], 28, P.terracotta, 0.88);
  timberBeams(ctx, rng, [0, 128], 24, P.terracotta, 0.86);
  // Ochre lotus-petal bracket row under the main beam.
  for (let x = 8; x < TILE; x += 24) {
    wrapRect(ctx, x, 12, 12, 10, pc(P.ochre, 0.72));
    wrapRect(ctx, x, 12, 12, 2, pc(P.ink, 0.8));
  }
  // Small ink enso crest in each bay.
  for (const cx of [92, 220]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.ink, 0.72);
      ctx.lineWidth = 4.2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, 76, 16, 0.35, TAU - 0.5);
      ctx.stroke();
    });
  }
}

/** Kura storehouse: white plaster over namako-kabe tile wainscot and dark timber band. */
function drawLoft(ctx: CanvasRenderingContext2D, rng: () => number): void {
  swatchBase(ctx, rng, [82, 80, 76]);
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, rng() * TILE, rng() * 120, 28 + rng() * 34, 16 + rng() * 20, i % 2 ? W.chalk : W.mid, 0.13);
  }
  namakoWall(ctx, rng, 138, TILE);
  timberBeams(ctx, rng, [0, 132, 138, 250], 12, '58, 40, 28', 0.9);
  timberPosts(ctx, rng, [0, 128], 14, '58, 40, 28', 0.86);
  // Small barred plaster window in the upper white field.
  shojiPanel(ctx, rng, 42, 26, 44, 54, 2, 3, P.ink);
  shojiPanel(ctx, rng, 170, 26, 44, 54, 2, 3, P.ink);
}


/** Abandoned-city grime: moss colonies, soot/water streaks, rust runs, cracks and chipped plaster. */
function addAbandonedDecay(ctx: CanvasRenderingContext2D, rng: () => number, style: BuildingStyle): void {
  const mossHeavy = style === 'apartment' || style === 'industrial' || style === 'loft' || style === 'shop' || style === 'deco';
  const sooty = style === 'industrial' || style === 'tower' || style === 'office' || style === 'loft';
  const rusty = style === 'industrial' || style === 'loft' || style === 'office' || style === 'tower' || style === 'shop';
  const moss = '94, 123, 61';
  const mossDark = '60, 82, 42';
  const mossLight = '140, 160, 90';
  const rust = '200, 64, 42';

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

/** Sparse distant facade tile: washi plaster, timber rails and one warm shoji window. */
export function createWindowTexture(): THREE.CanvasTexture {
  const rng = makeRng(4411);
  const { canvas, ctx } = canvas2d(TILE, TILE);
  swatchBase(ctx, rng, [42, 43, 45]);

  // Hand-drawn floor courses wrap cleanly across the tile.
  handJointH(ctx, jointSegments(rng, TILE), 0, 96, W.mid, 0.6, 2.2, 2);
  handJointH(ctx, jointSegments(rng, TILE), 0, 224, W.mid, 0.5, 1.8, 1.8);
  handJointV(ctx, jointSegments(rng, TILE), 196, 0, W.mid, 0.42, 1.8, 1.8);

  // One glowing shoji window with a dark timber surround.
  shojiPanel(ctx, rng, 58, 126, 56, 68, 3, 4, P.ink);
  ctx.fillStyle = pc(P.terracotta, 0.82);
  ctx.fillRect(50, 196, 72, 6);
  ctx.fillStyle = pc(P.ink, 0.85);
  ctx.fillRect(50, 202, 72, 2);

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

/** Center floor emblem decal: brushed enso, vermilion sun disc and five shrine-seal marks. */
export function createEmblemTexture(): THREE.CanvasTexture {
  const s = 1024;
  const { canvas, ctx } = canvas2d(s, s);
  const c = s / 2;
  ctx.clearRect(0, 0, s, s);
  ctx.translate(c, c);
  const ink = '#1A1714';
  const indigo = '#2C4666';
  const vermilion = '#C8402A';
  const gold = '#C8963E';
  const rng = makeRng(0x09e11b1e);

  // Brushed ensō: uneven width, slightly open ring, dry gaps.
  const enso = (radius: number, width: number, color: string, startA: number, sweep: number, seedGap: number) => {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    for (let i = 0; i < 48; i++) {
      const t0 = i / 48;
      const t1 = (i + 1.6) / 48;
      if (t0 > 1) break;
      const a0 = startA + sweep * Math.min(t0, 1);
      const a1 = startA + sweep * Math.min(t1, 1);
      const w = width * (0.45 + 0.75 * Math.sin(Math.PI * Math.min(1, t0 * 1.05)) + 0.15 * rng());
      if (Math.sin(t0 * 19 + seedGap) > 0.93) continue; // dry bristle gap
      ctx.lineWidth = w;
      ctx.globalAlpha = 0.72 + 0.28 * Math.sin(Math.PI * t0);
      ctx.beginPath();
      ctx.arc(0, 0, radius + (rng() - 0.5) * 4, a0, a1);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  };
  enso(440, 16, ink, -Math.PI / 2 + 0.22, TAU - 0.42, 0.4);
  enso(395, 7, indigo, -Math.PI / 2 - 0.4, TAU - 0.9, 2.1);
  enso(330, 10, gold, 0.3, TAU - 0.8, 4.3);

  // Ink ticks around the outer ring.
  ctx.strokeStyle = indigo;
  ctx.lineCap = 'butt';
  for (let i = 0; i < 48; i++) {
    if (i % 4 === 0) continue;
    const a = (i / 48) * TAU;
    const r0 = 458;
    const r1 = i % 4 === 2 ? 478 : 470;
    ctx.lineWidth = 2.5 + rng() * 1.5;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }

  // Vermilion sun disc with a hand-painted edge.
  ctx.fillStyle = vermilion;
  ctx.beginPath();
  for (let i = 0; i <= 72; i++) {
    const a = (i / 72) * TAU;
    const r = 250 + Math.sin(a * 5 + 1.2) * 4 + (rng() - 0.5) * 3;
    const x = Math.cos(a) * r;
    const y = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = 'rgba(26, 23, 20, 0.55)';
  ctx.lineWidth = 6;
  ctx.stroke();

  // Painted "AKANE" in washi with a sumi outline.
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '700 196px Caveat, "Patrick Hand", sans-serif';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ink;
  ctx.lineWidth = 18;
  ctx.strokeText('AKANE', 0, -12);
  ctx.fillStyle = '#F1E6CC';
  ctx.fillText('AKANE', 0, -12);

  ctx.fillStyle = ink;
  ctx.font = '400 32px "Share Tech Mono", monospace';
  ctx.fillText('P R O V I N C E', 0, 128);

  // Five small seal marks around the ring: the five shrine seals.
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i / 5) * TAU;
    const x = Math.cos(a) * 363;
    const y = Math.sin(a) * 363;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a + Math.PI / 2);
    ctx.fillStyle = i === 0 ? gold : vermilion;
    ctx.fillRect(-20, -20, 40, 40);
    ctx.strokeStyle = '#F1E6CC';
    ctx.lineWidth = 4;
    ctx.strokeRect(-13, -13, 26, 26);
    ctx.fillStyle = '#F1E6CC';
    ctx.beginPath();
    ctx.arc(0, 0, 5, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Painted woodblock cartouche signs: opaque washi board, sumi rules, pigment lettering. */
export function createSignTexture(
  variant: 'sector' | 'city' | 'warning',
): THREE.CanvasTexture {
  const w = 1024;
  const h = 512;
  const { canvas, ctx } = canvas2d(w, h);
  const rng = makeRng(variant === 'sector' ? 7 : variant === 'city' ? 19 : 31);

  // Washi board with soft fibre mottling.
  ctx.fillStyle = '#E9DBB9';
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 18; i++) {
    const x = rng() * w;
    const y = rng() * h;
    const r = 60 + rng() * 180;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const warm = rng() > 0.5;
    g.addColorStop(0, warm ? 'rgba(248, 240, 221, 0.35)' : 'rgba(150, 132, 100, 0.18)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Fibre flecks.
  for (let i = 0; i < 260; i++) {
    ctx.strokeStyle = rng() > 0.5 ? 'rgba(255, 248, 230, 0.22)' : 'rgba(92, 78, 58, 0.12)';
    ctx.lineWidth = 0.7 + rng() * 1.2;
    const x = rng() * w;
    const y = rng() * h;
    const a = rng() * Math.PI;
    const l = 8 + rng() * 34;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }

  const ink = '#1A1714';
  const indigo = '#2C4666';
  const vermilion = '#C8402A';
  const gold = '#C8963E';
  const acc = variant === 'warning' ? vermilion : variant === 'city' ? gold : indigo;

  // Sumi keyline border with brush-thick corners.
  ctx.strokeStyle = ink;
  ctx.lineWidth = 8;
  ctx.strokeRect(20, 20, w - 40, h - 40);
  ctx.strokeStyle = acc;
  ctx.lineWidth = 4;
  ctx.strokeRect(38, 38, w - 76, h - 76);
  // Corner seals.
  ctx.fillStyle = vermilion;
  ctx.fillRect(58, 58, 34, 34);
  ctx.fillRect(w - 92, h - 92, 34, 34);

  ctx.textBaseline = 'middle';

  if (variant === 'sector') {
    ctx.fillStyle = indigo;
    ctx.font = '400 30px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('// AKANE PROVINCE', 70, 108);
    ctx.textAlign = 'right';
    ctx.fillText('FIVE SEALS REMAIN', w - 70, 108);
    ctx.textAlign = 'left';
    ctx.fillStyle = ink;
    ctx.font = '700 236px Caveat, Rajdhani, sans-serif';
    ctx.fillText('AKANE', 56, 258);
    ctx.fillStyle = vermilion;
    ctx.font = '700 62px Rajdhani, sans-serif';
    ctx.fillText('FIVE SHRINE SEALS AWAIT', 68, 400);
    ctx.fillStyle = indigo;
    ctx.fillRect(68, 440, 580, 7);
    ctx.fillRect(668, 440, 80, 7);
    ctx.fillRect(768, 440, 24, 7);
  } else if (variant === 'city') {
    ctx.fillStyle = indigo;
    ctx.font = '400 30px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('OLD JAPAN // AKANE', 70, 104);
    ctx.fillStyle = ink;
    ctx.font = '700 250px Caveat, Rajdhani, sans-serif';
    ctx.fillText('YOKAI', 58, 258);
    ctx.fillStyle = vermilion;
    ctx.font = '700 98px Rajdhani, sans-serif';
    ctx.fillText('HAUNT THE NIGHT', 66, 408);
    ctx.fillStyle = gold;
    for (let i = 0; i < 5; i++) ctx.fillRect(760 + i * 34, 360, 22, 62);
  } else {
    ctx.fillStyle = vermilion;
    ctx.font = '400 32px "Share Tech Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText('!! SEAL BREAKING !!', 70, 104);
    ctx.fillStyle = ink;
    ctx.font = '700 190px Caveat, Rajdhani, sans-serif';
    ctx.fillText('DANGER', 58, 238);
    ctx.fillStyle = vermilion;
    ctx.font = '700 104px Rajdhani, sans-serif';
    ctx.fillText('INK YOKAI NEAR', 66, 360);
    // Brushed vermilion enso with a sumi exclamation mark.
    ctx.strokeStyle = vermilion;
    ctx.lineWidth = 12;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(850, 216, 82, 0.3, TAU - 0.4);
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.font = '700 118px Rajdhani, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('!', 850, 220);
    ctx.textAlign = 'left';
    ctx.fillStyle = ink;
    ctx.fillRect(66, 420, 840, 9);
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
  ctx.fillStyle = 'rgba(200, 150, 62, 0.9)';
  ctx.fillRect(0, 0, w, h);
  for (let i = -2; i < 18; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(26, 23, 20, 0.95)' : 'rgba(200, 64, 42, 0.92)';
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
 * Ink corruption ground creep: sumi and vermilion tendril scribbles and ink-bloom
 * petal clusters on a transparent canvas. Loose ink + pencil passes so the sketch
 * post-pass reads it as a stain on the street, not a pasted sticker.
 */
export function createCreepTexture(): THREE.CanvasTexture {
  const S = 512;
  const PAD = 36;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0x6179642e);
  ctx.clearRect(0, 0, S, S);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const INK = '26, 23, 20';
  const DARK = '44, 70, 102';
  const OLIVE = '200, 64, 42';
  const OLIVE_MID = '58, 50, 46';
  const PALE = '215, 142, 147';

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

  /** Tapered hand-drawn stroke: sumi underlay, ink/vermilion body, thin blossom edge. */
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

  /** Ink-bloom petal cluster: overlapping hatched fans anchored at (x,y). */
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

      // Concentric ink rings + radial petal hatching.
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
    // Wet ink wash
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

    // Ink blooms nested around the core.
    const shelves = Math.round(3 * scale) + 1;
    for (let i = 0; i < shelves; i++) {
      const ang = rng() * TAU;
      const rr = rng() * spread * 0.34;
      const sx = Math.max(PAD + 34, Math.min(S - PAD - 34, ax + Math.cos(ang) * rr));
      const sy = Math.max(PAD + 34, Math.min(S - PAD - 34, ay + Math.sin(ang) * rr));
      shelfCluster(sx, sy, (20 + rng() * 16) * (0.6 + scale * 0.6), rng() > 0.5 ? 1 : -1);
    }

    // Petal flecks / pencil stipple.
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
 * Vermilion ink blot decal: irregular overlapping lobes, thin run-off streaks,
 * dry-paper highlights and sumi flecks, fading to zero alpha at the edges.
 */
export function createBloodTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0xb100d57e);
  ctx.clearRect(0, 0, S, S);
  const cx = S / 2;
  const cy = S / 2;

  // Vermilion / sumi ink splat instead of photoreal blood.
  const DEEP = '58, 22, 18';
  const DARK = '120, 34, 24';
  const MID = '200, 64, 42';
  const WET = '236, 170, 120';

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

/** Tileable washi-stone street: pale paper-stone slabs with sumi joints and indigo wash. */
export function createStreetTextures(): { map: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture } {
  const size = 512;
  const rng = makeRng(7331);
  const albedo = canvas2d(size, size);
  const rough = canvas2d(size, size);
  const a = albedo.ctx;
  const r = rough.ctx;
  a.fillStyle = '#d6c6a3';
  a.fillRect(0, 0, size, size);
  r.fillStyle = 'rgb(180,180,180)';
  r.fillRect(0, 0, size, size);

  // Large soft washes: indigo in the hollows, warm washi highlights on worn stone.
  for (let i = 0; i < 26; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const rad = 30 + rng() * 100;
    const g = a.createRadialGradient(x, y, 0, x, y, rad);
    g.addColorStop(0, rng() > 0.42 ? 'rgba(44, 70, 102, 0.11)' : 'rgba(248, 240, 221, 0.2)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    a.fillStyle = g;
    a.beginPath();
    a.arc(x, y, rad, 0, TAU);
    a.fill();
    // wrap the wash across tile edges
    a.beginPath();
    a.arc(x - size, y, rad, 0, TAU);
    a.fill();
    a.beginPath();
    a.arc(x, y - size, rad, 0, TAU);
    a.fill();
  }

  // Stone slab joints (sumi ink rules, wrapped).
  const cells = 4;
  const cs = size / cells;
  a.strokeStyle = 'rgba(26, 23, 20, 0.34)';
  a.lineCap = 'round';
  for (let i = 0; i < cells; i++) {
    for (let pass = 0; pass < 2; pass++) {
      a.lineWidth = 1.6 + rng() * 1.4;
      const p = i * cs + (rng() - 0.5) * 3 + 2;
      a.beginPath();
      if (pass === 0) {
        a.moveTo(0, p);
        a.bezierCurveTo(cs, p + (rng() - 0.5) * 4, cs * 2, p + (rng() - 0.5) * 4, size, p);
      } else {
        a.moveTo(p, 0);
        a.bezierCurveTo(p + (rng() - 0.5) * 4, cs, p + (rng() - 0.5) * 4, cs * 2, p, size);
      }
      a.stroke();
    }
  }

  // Paper/stone grain.
  for (let i = 0; i < 6000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const s = 0.6 + rng() * 1.8;
    const q = rng();
    a.fillStyle =
      q > 0.62
        ? `rgba(250, 244, 228, ${0.06 + rng() * 0.1})`
        : q > 0.28
          ? `rgba(96, 82, 62, ${0.05 + rng() * 0.09})`
          : `rgba(44, 70, 102, ${0.05 + rng() * 0.07})`;
    a.fillRect(x, y, s, s);
  }

  // Sumi cracks.
  for (let i = 0; i < 12; i++) {
    let x = rng() * size;
    let y = rng() * size;
    let ang = rng() * TAU;
    a.strokeStyle = 'rgba(26, 23, 20, 0.4)';
    a.lineWidth = 0.8 + rng() * 1.4;
    a.beginPath();
    a.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      ang += (rng() - 0.5) * 0.9;
      x += Math.cos(ang) * (10 + rng() * 18);
      y += Math.sin(ang) * (10 + rng() * 18);
      a.lineTo(x, y);
    }
    a.stroke();
  }

  const map = toTexture(albedo.canvas, true);
  map.repeat.set(1, 1);
  const roughnessMap = toTexture(rough.canvas, false);
  return { map, roughnessMap };
}
