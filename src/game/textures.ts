import * as THREE from 'three';
import { BUILDINGS, VILLAGE_FIELDS, type BuildingStyle } from './city';
import { DISTRICTS, WORLD } from './constants';
import { grassDensity } from './terrain';
import { makeRng, TAU } from './utils';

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
  ink: '24, 21, 18',
  cream: '248, 236, 206',
  teal: '42, 138, 138',
  prussian: '34, 88, 140',
  ochre: '224, 166, 60',
  terracotta: '214, 66, 38',
  rose: '224, 146, 150',
};

const pc = (color: string, alpha = 1): string => `rgba(${color}, ${alpha})`;
const TILE = 256;
/** Sumi shadow tone for recessed grooves and cracks. */
const DARK = '26, 23, 20';

/** Wall swatch tones: warm chalk / timber browns used by the facade painters. */
const W = {
  chalk: '250, 242, 222',
  light: '246, 234, 206',
  line: '24, 21, 18',
  cool: '120, 144, 168',
  mid: '156, 132, 100',
  dim: '70, 58, 44',
};

/** Seamless dark neutral base for the wall swatches: clean painted plaster with gentle drift. */
function swatchBase(ctx: CanvasRenderingContext2D, _rng: () => number, base: [number, number, number]): void {
  // Facade generators pass cool/dark bases; remap them onto a luminous washi sheet
  // (the slight input differences become paper-stock variations).
  const wr = Math.round(196 + base[0] * 0.42);
  const wg = Math.round(176 + base[1] * 0.4);
  const wb = Math.round(138 + base[2] * 0.38);
  for (let y = 0; y < TILE; y++) {
    const t = (y / TILE) * TAU;
    const k = Math.sin(t) * 4 + Math.sin(t * 2 + 0.4) * 1.8 + Math.sin(t * 3 + 1.1) * 1.4;
    ctx.fillStyle = `rgb(${Math.round(wr + k)}, ${Math.round(wg + k)}, ${Math.round(wb + k)})`;
    ctx.fillRect(0, y, TILE, 1);
  }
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

/** Clean horizontal joint: dark groove above + painted highlight edge. */
function cleanJointH(
  ctx: CanvasRenderingContext2D,
  x0: number,
  y: number,
  color: string,
  alpha: number,
  lw = 2.6,
  groove = 2.2,
): void {
  ctx.fillStyle = pc(DARK, 0.62);
  ctx.fillRect(x0, y - groove, TILE, groove);
  ctx.fillStyle = pc(color, alpha);
  ctx.fillRect(x0, y, TILE, lw);
  ctx.fillStyle = pc(W.chalk, alpha * 0.42);
  ctx.fillRect(x0 + 1.5, y + lw * 0.26, TILE - 3, Math.max(0.9, lw * 0.24));
  ctx.fillStyle = pc(DARK, 0.2);
  ctx.fillRect(x0, y + lw, TILE, Math.max(1.3, groove * 0.6));
}

/** Clean vertical joint: dark groove left + painted highlight edge. */
function cleanJointV(
  ctx: CanvasRenderingContext2D,
  x: number,
  y0: number,
  color: string,
  alpha: number,
  lw = 2.4,
  groove = 2.2,
): void {
  ctx.fillStyle = pc(DARK, 0.62);
  ctx.fillRect(x - groove, y0, groove, TILE);
  ctx.fillStyle = pc(color, alpha);
  ctx.fillRect(x, y0, lw, TILE);
  ctx.fillStyle = pc(W.chalk, alpha * 0.42);
  ctx.fillRect(x + lw * 0.26, y0 + 1.5, Math.max(0.9, lw * 0.24), TILE - 3);
  ctx.fillStyle = pc(DARK, 0.2);
  ctx.fillRect(x + lw, y0, Math.max(1.3, groove * 0.6), TILE);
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

/** Wrapped vertical timber posts with sumi edges, rounded highlight and grain. */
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
      // Soft cast shadow either side.
      ctx.fillStyle = pc(DARK, 0.4);
      ctx.fillRect(x - w / 2 - 2.2, 0, w + 4.4, TILE);
      ctx.fillStyle = pc(color, alpha);
      ctx.fillRect(x - w / 2, 0, w, TILE);
      // Rounded lacquer/wood sheen: pale left shoulder rolling into core shadow.
      const sheen = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
      sheen.addColorStop(0, 'rgba(0,0,0,0)');
      sheen.addColorStop(0.2, pc(W.chalk, 0.3 * alpha));
      sheen.addColorStop(0.36, 'rgba(0,0,0,0)');
      sheen.addColorStop(0.72, 'rgba(0,0,0,0)');
      sheen.addColorStop(1, pc(DARK, 0.42));
      ctx.fillStyle = sheen;
      ctx.fillRect(x - w / 2, 0, w, TILE);
      // Grain strokes: dark fibre + a couple of pale highlights.
      for (let k = 0; k < 7; k++) {
        const gx = x - w / 2 + 2.4 + rng() * (w - 4.8);
        const gy = rng() * TILE;
        const light = k % 3 === 0;
        ctx.strokeStyle = light ? pc(W.chalk, 0.18) : pc(DARK, 0.28);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + (rng() - 0.5) * 2.2, gy + 18 + rng() * 34);
        ctx.stroke();
      }
      // Sumi keylines with a fine inner catch-light.
      ctx.fillStyle = pc(P.ink, 0.92);
      ctx.fillRect(x - w / 2 - 1.4, 0, 2, TILE);
      ctx.fillRect(x + w / 2 - 0.6, 0, 2, TILE);
      ctx.fillStyle = pc(W.chalk, 0.3);
      ctx.fillRect(x - w / 2 + 1.6, 0, Math.max(1, w * 0.12), TILE);
    });
  }
}

/** Wrapped horizontal timber beams with sumi edges, rounded highlight and grain. */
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
      ctx.fillRect(0, y - h / 2 - 2.2, TILE, h + 4.4);
      ctx.fillStyle = pc(color, alpha);
      ctx.fillRect(0, y - h / 2, TILE, h);
      const sheen = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
      sheen.addColorStop(0, 'rgba(0,0,0,0)');
      sheen.addColorStop(0.2, pc(W.chalk, 0.3 * alpha));
      sheen.addColorStop(0.38, 'rgba(0,0,0,0)');
      sheen.addColorStop(0.74, 'rgba(0,0,0,0)');
      sheen.addColorStop(1, pc(DARK, 0.42));
      ctx.fillStyle = sheen;
      ctx.fillRect(0, y - h / 2, TILE, h);
      for (let k = 0; k < 7; k++) {
        const gx = rng() * TILE;
        const gy = y - h / 2 + 2.4 + rng() * Math.max(1, h - 4.8);
        ctx.strokeStyle = k % 3 === 0 ? pc(W.chalk, 0.18) : pc(DARK, 0.28);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + 22 + rng() * 42, gy + (rng() - 0.5) * 1.6);
        ctx.stroke();
      }
      ctx.fillStyle = pc(P.ink, 0.92);
      ctx.fillRect(0, y - h / 2 - 1.4, TILE, 2);
      ctx.fillRect(0, y + h / 2 - 0.6, TILE, 2);
      ctx.fillStyle = pc(W.chalk, 0.3);
      ctx.fillRect(0, y - h / 2 + 1.6, TILE, Math.max(1, h * 0.12));
    });
  }
}

/** Shoji paper panel: warm glowing paper, crisp ink lattice and timber frame. */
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
  g.addColorStop(0, 'rgba(252, 236, 192, 0.97)');
  g.addColorStop(0.55, 'rgba(247, 218, 162, 0.97)');
  g.addColorStop(1, 'rgba(230, 194, 132, 0.97)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  // Warm lantern-lit core behind the paper.
  const cg = ctx.createRadialGradient(x + w / 2, y + h * 0.5, 0, x + w / 2, y + h * 0.5, Math.max(w, h) * 0.66);
  cg.addColorStop(0, 'rgba(255, 248, 218, 0.66)');
  cg.addColorStop(0.55, 'rgba(255, 228, 170, 0.26)');
  cg.addColorStop(1, 'rgba(255, 216, 152, 0)');
  ctx.fillStyle = cg;
  ctx.fillRect(x, y, w, h);
  // Soft warm age mottling (never grain).
  for (let i = 0; i < 4; i++) {
    washBlob(ctx, x + rng() * w, y + rng() * h, 8 + rng() * 12, 7 + rng() * 10, i % 2 ? '255, 244, 212' : W.mid, 0.14);
  }
  // Lattice: fine dark timber bars with a faint lit edge.
  ctx.fillStyle = pc(frame, 0.95);
  const tw = Math.max(2, Math.min(w, h) * 0.052);
  for (let c = 1; c < cols; c++) ctx.fillRect(x + (w * c) / cols - tw / 2, y, tw, h);
  for (let r = 1; r < rows; r++) ctx.fillRect(x, y + (h * r) / rows - tw / 2, w, tw);
  ctx.fillStyle = 'rgba(255, 238, 196, 0.24)';
  for (let c = 1; c < cols; c++) ctx.fillRect(x + (w * c) / cols + tw / 2, y, 1, h);
  for (let r = 1; r < rows; r++) ctx.fillRect(x, y + (h * r) / rows + tw / 2, w, 1);
  // Chunky timber surround with inner bevel light.
  const fw = Math.max(3, tw * 1.5);
  frameFill(ctx, x, y, w, h, frame, fw, 0.98);
  ctx.strokeStyle = pc(W.chalk, 0.24);
  ctx.lineWidth = 0.9;
  ctx.strokeRect(x + fw * 0.5, y + fw * 0.5, w - fw, h - fw);
  ctx.strokeStyle = pc(DARK, 0.45);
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
    const tone = alpha * (0.8 + rng() * 0.32);
    wrapRect(ctx, 0, y, TILE, plankH - 1.5, pc(color, tone));
    // Soft weathered streak along the plank.
    if (rng() > 0.4) {
      wrapRect(ctx, 0, y + plankH * 0.32, TILE, plankH * 0.3, pc(DARK, 0.1));
    }
    wrapRect(ctx, 0, y + plankH - 3.6, TILE, 2.4, pc(DARK, 0.62));
    wrapRect(ctx, 0, y + plankH - 1.4, TILE, 1.1, pc(W.chalk, 0.12));
    wrapRect(ctx, 0, y + 1.1, TILE, 1.8, pc(W.chalk, 0.24));
    // Grain strokes.
    for (let k = 0; k < 4; k++) {
      const gx = rng() * TILE;
      const gy = y + 3 + rng() * Math.max(1, plankH - 8);
      const len = 20 + rng() * 62;
      tileWrap(ctx, () => {
        ctx.strokeStyle = k === 0 ? pc(W.chalk, 0.14) : pc(DARK, 0.26);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + len, gy + (rng() - 0.5) * 2);
        ctx.stroke();
      });
    }
    // Occasional plank butt joint.
    if (rng() < 0.55) {
      const jx = rng() * TILE;
      wrapRect(ctx, jx, y, 2.2, plankH - 2, pc(DARK, 0.56));
      wrapRect(ctx, jx + 2.2, y, 1, plankH - 2, pc(W.chalk, 0.16));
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
  // Warm lamp-lit paper backing.
  const bg = ctx.createLinearGradient(0, y0, 0, y1);
  bg.addColorStop(0, pc('252, 234, 190', 0.9));
  bg.addColorStop(0.55, pc('246, 216, 160', 0.88));
  bg.addColorStop(1, pc('226, 190, 130', 0.86));
  wrapRect(ctx, 0, y0, TILE, y1 - y0, bg);
  // Shadowed backing streaks between the slats.
  for (let i = 0; i < 8; i++) {
    washBlob(ctx, rng() * TILE, y0 + rng() * (y1 - y0), 16 + rng() * 22, 12 + rng() * 16, DARK, 0.16);
  }
  const step = slatW + gap;
  for (let x = 0; x < TILE; x += step) {
    wrapRect(ctx, x, y0, slatW, y1 - y0, pc(color, 0.94));
    // Slat sheen.
    wrapRect(ctx, x + 1.6, y0, Math.max(1, slatW * 0.24), y1 - y0, pc(W.chalk, 0.24));
    wrapRect(ctx, x + slatW - 1.4, y0, 1.8, y1 - y0, pc(P.ink, 0.9));
    wrapRect(ctx, x, y0, 1.4, y1 - y0, pc(DARK, 0.46));
  }
  // Horizontal rails.
  for (const ry of [y0, (y0 + y1) / 2, y1]) {
    wrapRect(ctx, 0, ry - 3, TILE, 6, pc(color, 0.98));
    wrapRect(ctx, 0, ry - 4, TILE, 2, pc(P.ink, 0.92));
    wrapRect(ctx, 0, ry + 3, TILE, 2, pc(P.ink, 0.88));
    wrapRect(ctx, 0, ry - 2.2, TILE, 1.1, pc(W.chalk, 0.22));
  }
}

/** Namako-kabe: dark tile wainscot with raised chalk diagonal joints (wrapped). */
function namakoWall(ctx: CanvasRenderingContext2D, rng: () => number, y0: number, y1: number): void {
  wrapRect(ctx, 0, y0, TILE, y1 - y0, pc('40, 64, 96', 0.86));
  const cell = 32;
  for (let y = y0; y < y1; y += cell) {
    for (let x = 0; x < TILE; x += cell) {
      const tone = rng();
      if (tone < 0.4) wrapRect(ctx, x + 3, y + 3, cell - 6, cell - 6, pc(DARK, 0.18));
      else if (tone > 0.72) wrapRect(ctx, x + 3, y + 3, cell - 6, cell - 6, pc(W.cool, 0.2));
      // Soft tile glaze highlight.
      if (rng() < 0.3) wrapRect(ctx, x + 6, y + 5, cell - 14, 4, pc(W.chalk, 0.14));
    }
  }
  // Diagonal raised joints (two directions), wrapped.
  tileWrap(ctx, () => {
    ctx.strokeStyle = pc(W.chalk, 0.7);
    ctx.lineWidth = 3.4;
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
    ctx.strokeStyle = pc(DARK, 0.6);
    ctx.lineWidth = 1.5;
    for (let i = -TILE; i <= TILE * 2; i += cell) {
      ctx.beginPath();
      ctx.moveTo(i + 2.8, y0);
      ctx.lineTo(i + (y1 - y0) + 2.8, y1);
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
  cleanJointH(ctx, 0, 64, W.mid, 0.35, 1.8, 1.6);
  cleanJointH(ctx, 0, 192, W.mid, 0.3, 1.8, 1.6);
  // Vermilion posts and beams with ink keylines.
  timberPosts(ctx, rng, [32, 160], 24, P.terracotta, 0.86);
  timberBeams(ctx, rng, [0, 128], 20, P.terracotta, 0.84);
  // Ochre bracket blocks under the beams.
  for (const bx of [64, 96, 192, 224]) {
    wrapRect(ctx, bx - 7, 16, 14, 12, pc(P.ochre, 0.9));
    wrapRect(ctx, bx - 7, 16, 14, 3, pc('255, 226, 150', 0.45));
    wrapRect(ctx, bx - 7, 16, 14, 2.4, pc(P.ink, 0.88));
    wrapRect(ctx, bx - 7, 26, 14, 2.4, pc(P.ink, 0.76));
  }
  // Small round temple crest in each bay.
  for (const cx of [96, 224]) {
    tileWrap(ctx, () => {
      ctx.fillStyle = pc(P.ink, 0.82);
      ctx.beginPath();
      ctx.arc(cx, 72, 13.5, 0, TAU);
      ctx.fill();
      ctx.fillStyle = pc(P.cream, 0.92);
      ctx.beginPath();
      ctx.arc(cx, 72, 9.8, 0, TAU);
      ctx.fill();
      ctx.fillStyle = pc(P.terracotta, 0.96);
      ctx.beginPath();
      ctx.arc(cx, 72, 5.8, 0, TAU);
      ctx.fill();
      ctx.fillStyle = pc(P.ochre, 0.9);
      ctx.beginPath();
      ctx.arc(cx, 72, 2.2, 0, TAU);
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
  timberPosts(ctx, rng, [0, 128], 16, '88, 58, 34', 0.9);
  timberBeams(ctx, rng, [0, 40, 200, 240], 14, '88, 58, 34', 0.88);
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
  woodPlanks(ctx, rng, 92, TILE, 20, '130, 88, 52', 0.62);
  timberBeams(ctx, rng, [0, 84, 240], 14, '80, 52, 30', 0.9);
  timberPosts(ctx, rng, [0, 128], 14, '80, 52, 30', 0.86);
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
    ctx.strokeStyle = pc('88, 58, 34', 0.86);
    ctx.lineWidth = 12;
    ctx.lineCap = 'butt';
    ctx.beginPath();
    ctx.moveTo(8, 184);
    ctx.lineTo(120, 248);
    ctx.moveTo(136, 248);
    ctx.lineTo(248, 184);
    ctx.stroke();
    // Lit edge along the top of each brace.
    ctx.strokeStyle = pc(W.chalk, 0.2);
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(10, 180);
    ctx.lineTo(122, 244);
    ctx.moveTo(134, 244);
    ctx.lineTo(246, 180);
    ctx.stroke();
    ctx.strokeStyle = pc(P.ink, 0.86);
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(2, 176);
    ctx.lineTo(114, 240);
    ctx.moveTo(142, 240);
    ctx.lineTo(254, 176);
    ctx.stroke();
  });
  timberPosts(ctx, rng, [0, 128], 18, '88, 58, 34', 0.9);
  timberBeams(ctx, rng, [0, 128, 248], 18, '88, 58, 34', 0.88);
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
  koshiLattice(ctx, rng, 84, TILE, 9, 9, '76, 48, 26');
  timberBeams(ctx, rng, [0, 70, 84], 16, '72, 46, 26', 0.92);
  timberPosts(ctx, rng, [0, 128], 14, '72, 46, 26', 0.9);
  // Indigo noren strip hanging from the upper beam.
  for (const [nx, nw] of [
    [30, 44],
    [86, 44],
    [158, 44],
    [214, 44],
  ] as const) {
    wrapRect(ctx, nx, 28, nw, 34, pc(P.prussian, 0.68));
    wrapRect(ctx, nx, 28, nw, 4, pc('92, 152, 206', 0.42));
    wrapRect(ctx, nx, 28, nw, 3, pc(P.ink, 0.86));
    wrapRect(ctx, nx, 60, nw, 3, pc(P.ink, 0.66));
  }
  // Small cream crest on each noren panel.
  for (const cx of [52, 108, 180, 236]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.cream, 0.92);
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(cx, 45, 7.5, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = pc(P.ochre, 0.85);
      ctx.beginPath();
      ctx.arc(cx, 45, 2.2, 0, TAU);
      ctx.fill();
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
  timberBeams(ctx, rng, [30, 98, 158, 226], 7, '72, 46, 26', 0.86);
  timberPosts(ctx, rng, [0, 128], 22, '66, 42, 26', 0.9);
  // Gold studs on the vermilion beams.
  for (const by of [0, 128]) {
    for (const bx of [26, 54, 84, 110, 154, 182, 212, 238]) {
      wrapRect(ctx, bx - 4, by - 4, 8, 8, pc(P.ochre, 0.96));
      wrapRect(ctx, bx - 3, by - 3, 3, 3, pc('255, 232, 164', 0.6));
      wrapRect(ctx, bx - 4, by - 4, 8, 1.8, pc(P.ink, 0.84));
    }
  }
  // Diamond crest in each plaster panel.
  for (const cx of [64, 192]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.prussian, 0.82);
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.moveTo(cx, 48);
      ctx.lineTo(cx + 18, 64);
      ctx.lineTo(cx, 80);
      ctx.lineTo(cx - 18, 64);
      ctx.closePath();
      ctx.stroke();
      ctx.fillStyle = pc(P.ochre, 0.88);
      ctx.beginPath();
      ctx.arc(cx, 64, 4.8, 0, TAU);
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
    wrapRect(ctx, x, 26, 6, 34, pc(P.terracotta, 0.9));
    wrapRect(ctx, x + 1.2, 27, 1.6, 32, pc('255, 170, 128', 0.32));
    wrapRect(ctx, x, 26, 6, 2, pc(P.ink, 0.86));
  }
  wrapRect(ctx, 0, 22, TILE, 5, pc(P.ink, 0.88));
  wrapRect(ctx, 0, 58, TILE, 5, pc(P.ink, 0.88));
  // Vermilion posts and beams.
  timberPosts(ctx, rng, [28, 156], 28, P.terracotta, 0.9);
  timberBeams(ctx, rng, [0, 128], 24, P.terracotta, 0.88);
  // Ochre lotus-petal bracket row under the main beam.
  for (let x = 8; x < TILE; x += 24) {
    wrapRect(ctx, x, 12, 12, 10, pc(P.ochre, 0.88));
    wrapRect(ctx, x + 2, 13, 8, 2.4, pc('255, 228, 154', 0.45));
    wrapRect(ctx, x, 12, 12, 2, pc(P.ink, 0.86));
  }
  // Small ink enso crest in each bay, with a gold seal dot.
  for (const cx of [92, 220]) {
    tileWrap(ctx, () => {
      ctx.strokeStyle = pc(P.ink, 0.84);
      ctx.lineWidth = 4.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, 76, 16, 0.35, TAU - 0.5);
      ctx.stroke();
      ctx.fillStyle = pc(P.ochre, 0.85);
      ctx.beginPath();
      ctx.arc(cx, 76, 3.4, 0, TAU);
      ctx.fill();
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
  timberBeams(ctx, rng, [0, 132, 138, 250], 12, '72, 46, 26', 0.9);
  timberPosts(ctx, rng, [0, 128], 14, '72, 46, 26', 0.86);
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

  // Soft worn plaster patches (smooth washes, no outline).
  const patches = mossHeavy ? 3 : 1;
  for (let i = 0; i < patches; i++) {
    const px = 26 + rng() * (TILE - 52);
    const py = 26 + rng() * (TILE - 52);
    const pr = 10 + rng() * 14;
    washBlob(ctx, px, py, pr * 1.2, pr * 0.8, DARK, 0.22);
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
 * Per-style wall material swatches: seamless 512 px tiles (256 px logical) representing roughly
 * 2.5 m × 2.5 m of wall (RepeatWrapping both axes, SRGB), painted with clean
 * timber, plaster and tile motifs.
 */
export function createFacadeTextures(): Record<BuildingStyle, THREE.CanvasTexture> {
  const out = {} as Record<BuildingStyle, THREE.CanvasTexture>;
  const scale = 2;
  for (const style of Object.keys(FACADES) as BuildingStyle[]) {
    const { canvas, ctx } = canvas2d(TILE * scale, TILE * scale);
    ctx.scale(scale, scale);
    const spec = FACADES[style];
    spec.draw(ctx, makeRng(spec.seed));
    addAbandonedDecay(ctx, makeRng(spec.seed ^ 0x9e3779b9), style);
    // Under-eave rain streaks and damp moss at the base (AO grounding).
    const g = ctx.createLinearGradient(0, 0, 0, TILE);
    g.addColorStop(0, 'rgba(26, 23, 20, 0.22)');
    g.addColorStop(0.12, 'rgba(26, 23, 20, 0)');
    g.addColorStop(0.8, 'rgba(40, 52, 26, 0)');
    g.addColorStop(1, 'rgba(52, 68, 34, 0.32)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, TILE, TILE);
    out[style] = toTexture(canvas, true);
  }
  return out;
}

/** Kawara roof tile and warm thatch tiles (neutral albedo multiplied by roof vertex tint). */
export function createRoofTextures(): { tile: THREE.CanvasTexture; thatch: THREE.CanvasTexture } {
  // Kawara: vertical ribbed indigo-grey tile rows with soft pale highlights, per-tile tone shifts and sumi joints.
  const size = 512;
  const { canvas, ctx } = canvas2d(size, size);
  const rng = makeRng(0xf00d1);
  ctx.fillStyle = '#b7bdc6';
  ctx.fillRect(0, 0, size, size);
  const cols = 8;
  const cw = size / cols;
  const rowH = size / 8;
  for (let c = 0; c < cols; c++) {
    const x = c * cw;
    // Rounded rib: dark pan between tiles, pale glaze ridge, soft shadow into the next pan.
    const g = ctx.createLinearGradient(x, 0, x + cw, 0);
    g.addColorStop(0, 'rgba(26, 32, 44, 0.62)');
    g.addColorStop(0.14, 'rgba(52, 62, 80, 0.42)');
    g.addColorStop(0.4, 'rgba(234, 240, 246, 0.66)');
    g.addColorStop(0.56, 'rgba(190, 200, 212, 0.36)');
    g.addColorStop(0.84, 'rgba(74, 86, 106, 0.36)');
    g.addColorStop(1, 'rgba(22, 26, 36, 0.68)');
    ctx.fillStyle = g;
    ctx.fillRect(x, 0, cw, size);
    for (let r = 0; r < 8; r++) {
      const y = r * rowH;
      const q = rng();
      if (q < 0.4) {
        ctx.fillStyle = `rgba(30, 36, 50, ${0.06 + rng() * 0.12})`;
        ctx.fillRect(x, y, cw, rowH);
      } else if (q > 0.62) {
        ctx.fillStyle = `rgba(228, 234, 240, ${0.05 + rng() * 0.1})`;
        ctx.fillRect(x + 3, y + 4, cw - 6, rowH - 8);
      }
      // Tile lap: shadowed lip at the bottom, pale catch-light at the top.
      const lg = ctx.createLinearGradient(0, y + rowH - 20, 0, y + rowH);
      lg.addColorStop(0, 'rgba(22, 26, 38, 0)');
      lg.addColorStop(0.7, 'rgba(22, 26, 38, 0.5)');
      lg.addColorStop(1, 'rgba(14, 18, 28, 0.74)');
      ctx.fillStyle = lg;
      ctx.fillRect(x, y + rowH - 20, cw, 20);
      ctx.fillStyle = 'rgba(246, 240, 224, 0.36)';
      ctx.fillRect(x + 3, y + 3, cw - 6, 3);
      ctx.fillStyle = 'rgba(30, 36, 50, 0.56)';
      ctx.fillRect(x, y, cw, 3.2);
      // Occasional chipped glaze fleck on the ridge.
      if (rng() < 0.18) {
        ctx.fillStyle = 'rgba(250, 244, 226, 0.4)';
        ctx.fillRect(x + cw * 0.36, y + 10 + rng() * (rowH - 26), 3 + rng() * 4, 2.4);
      }
    }
  }
  // Soft moss/dirt weathering specks.
  for (let i = 0; i < 3600; i++) {
    const q = rng();
    ctx.fillStyle = q > 0.78 ? 'rgba(70, 96, 50, 0.22)' : q > 0.5 ? 'rgba(26, 30, 38, 0.14)' : 'rgba(238, 236, 224, 0.12)';
    const s = 1 + rng() * 2.6;
    ctx.beginPath();
    ctx.ellipse(rng() * size, rng() * size, s, s * (0.5 + rng() * 0.5), 0, 0, TAU);
    ctx.fill();
  }
  const tile = new THREE.CanvasTexture(canvas);
  tile.colorSpace = THREE.SRGBColorSpace;
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.anisotropy = 8;

  // Thatch: warm straw strands running down the slope with layered shadow bands.
  const th = canvas2d(size, size);
  const c = th.ctx;
  c.fillStyle = '#c9b17e';
  c.fillRect(0, 0, size, size);
  const trng = makeRng(0x7a7c4);
  // Broad tone clumps so the straw reads as layered bundles.
  for (let i = 0; i < 46; i++) {
    const x = trng() * size;
    const y = trng() * size;
    const r = 34 + trng() * 86;
    const cl = c.createRadialGradient(x, y, 0, x, y, r);
    const dark = trng() > 0.5;
    cl.addColorStop(0, dark ? 'rgba(122, 92, 48, 0.17)' : 'rgba(238, 216, 162, 0.2)');
    cl.addColorStop(1, 'rgba(0, 0, 0, 0)');
    c.fillStyle = cl;
    c.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Straw strands (wrapped vertically so the tile repeats cleanly).
  for (let i = 0; i < 5600; i++) {
    const x = trng() * size;
    const y = trng() * size;
    const len = 22 + trng() * 62;
    const dx = (trng() - 0.5) * 6;
    const light = trng() > 0.52;
    c.strokeStyle = light
      ? `rgba(246, 226, 172, ${0.2 + trng() * 0.28})`
      : `rgba(92, 68, 34, ${0.2 + trng() * 0.3})`;
    c.lineWidth = 0.8 + trng() * 1.5;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + dx, y + len);
    c.stroke();
    if (y + len > size) {
      c.beginPath();
      c.moveTo(x, y - size);
      c.lineTo(x + dx, y + len - size);
      c.stroke();
    }
  }
  // Layered thatch bands: deep shadow lip, loose bright fringe below.
  for (let y = 0; y < size; y += 104) {
    const g = c.createLinearGradient(0, y, 0, y + 28);
    g.addColorStop(0, 'rgba(46, 32, 16, 0.5)');
    g.addColorStop(0.45, 'rgba(58, 42, 22, 0.22)');
    g.addColorStop(1, 'rgba(46, 32, 16, 0)');
    c.fillStyle = g;
    c.fillRect(0, y, size, 28);
    c.fillStyle = 'rgba(250, 230, 178, 0.22)';
    c.fillRect(0, y + 28, size, 3);
    c.fillStyle = 'rgba(40, 28, 14, 0.35)';
    c.fillRect(0, y, size, 2.4);
  }
  const thatch = new THREE.CanvasTexture(th.canvas);
  thatch.colorSpace = THREE.SRGBColorSpace;
  thatch.wrapS = thatch.wrapT = THREE.RepeatWrapping;
  thatch.anisotropy = 8;
  return { tile, thatch };
}

/** Painted ground map for the 136 m playable square: moonlit meadow, packed-earth lanes, flagstone plazas, fields, canal stones and soft AO. */
export function createTerrainTextures(): THREE.CanvasTexture {
  const size = 1024;
  const { canvas, ctx } = canvas2d(size * 2, size * 2);
  ctx.scale(2, 2);
  const rng = makeRng(0x7e44a1);
  const S = size / (WORLD.HALF * 2);
  const px = (x: number): number => (x + WORLD.HALF) * S;
  const pz = (z: number): number => (z + WORLD.HALF) * S;

  // Base meadow / packed earth wash: layered moonlit greens, dry earth and cool dusk pools.
  ctx.fillStyle = '#77854e';
  ctx.fillRect(0, 0, size, size);
  const washCols = ['88, 112, 60', '150, 142, 96', '112, 128, 66', '168, 150, 112', '74, 102, 86', '124, 138, 84'];
  for (let i = 0; i < 560; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 12 + rng() * 76;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const col = washCols[Math.floor(rng() * washCols.length)];
    g.addColorStop(0, `rgba(${col}, ${0.16 + rng() * 0.24})`);
    g.addColorStop(0.6, `rgba(${col}, 0.1)`);
    g.addColorStop(1, `rgba(${col}, 0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  for (let i = 0; i < 28; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const r = 90 + rng() * 170;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, rng() > 0.45 ? 'rgba(132, 168, 190, 0.11)' : 'rgba(46, 58, 40, 0.13)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // Fine soil / grain speckle.
  for (let i = 0; i < 16000; i++) {
    const q = rng();
    ctx.fillStyle =
      q > 0.64 ? 'rgba(226, 214, 176, 0.14)' : q > 0.34 ? 'rgba(54, 70, 40, 0.16)' : 'rgba(96, 74, 48, 0.12)';
    const s = 0.8 + rng() * 1.6;
    ctx.fillRect(rng() * size, rng() * size, s, s);
  }
  // Fine grass-blade strokes: short tapered blades in mixed greens so the meadow ground reads as turf.
  // Stroke density follows grassDensity so sparse/bald patches stay sparser on the painted ground too.
  ctx.lineCap = 'round';
  for (let i = 0; i < 26000; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const dens = grassDensity(x / S - WORLD.HALF, y / S - WORLD.HALF);
    if (rng() > 0.1 + dens * 0.95) continue;
    const tone = rng();
    const len = 2.5 + rng() * 4.5;
    const lean = (rng() - 0.5) * 2.2;
    const aMul = 0.45 + dens * 0.75;
    ctx.strokeStyle =
      tone > 0.62
        ? `rgba(172, 194, 108, ${(0.24 + rng() * 0.22) * aMul})`
        : tone > 0.3
          ? `rgba(82, 112, 56, ${(0.28 + rng() * 0.24) * aMul})`
          : `rgba(126, 148, 84, ${(0.22 + rng() * 0.2) * aMul})`;
    ctx.lineWidth = 0.7 + rng() * 0.9;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + lean * 0.4, y - len * 0.55, x + lean, y - len);
    ctx.stroke();
  }
  // Sparse soft grass tufts: three tiny dabs each, never hatching.
  for (let i = 0; i < 1600; i++) {
    const x = rng() * size;
    const y = rng() * size;
    const dens = grassDensity(x / S - WORLD.HALF, y / S - WORLD.HALF);
    if (rng() > 0.2 + dens * 0.8) continue;
    const tone = rng();
    for (let b = 0; b < 3; b++) {
      const a = rng() * TAU;
      const d = rng() * 1.6;
      ctx.fillStyle =
        tone > 0.55 ? 'rgba(158, 176, 96, 0.3)' : tone > 0.25 ? 'rgba(74, 100, 52, 0.3)' : 'rgba(160, 146, 104, 0.24)';
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * d, y + Math.sin(a) * d, 1.5 + rng() * 1.8, 0.8 + rng() * 1.0, a, 0, TAU);
      ctx.fill();
    }
  }

  // Tilled fields from the village layout: dark damp soil beds, raised ridge tops and furrow shadows
  // matching the 3D ridges (rows along local x), fine clod speckle and a thin grassy bund rim.
  for (const f of VILLAGE_FIELDS) {
    ctx.save();
    ctx.translate(px(f.x), pz(f.z));
    ctx.rotate(-f.rotY);
    const w = f.w * S;
    const d = f.d * S;
    ctx.fillStyle = 'rgba(42, 32, 20, 0.32)';
    ctx.fillRect(-w / 2 - 6, -d / 2 - 6, w + 12, d + 12);
    ctx.fillStyle = 'rgba(50, 36, 22, 0.72)';
    ctx.fillRect(-w / 2 - 2, -d / 2 - 2, w + 4, d + 4);
    // Tilled soil base (dark damp earth, slightly varied per crop).
    ctx.fillStyle = f.crop === 0 ? '#4c3620' : f.crop === 1 ? '#54402a' : '#463524';
    ctx.fillRect(-w / 2, -d / 2, w, d);
    const rows = Math.max(4, Math.round(f.d / 0.62));
    const rowH = d / rows;
    for (let r = 0; r < rows; r++) {
      const y = -d / 2 + (r + 0.5) * rowH;
      // Raised ridge top (lighter band, lit from the upper left).
      const rg = ctx.createLinearGradient(0, y - rowH * 0.36, 0, y + rowH * 0.36);
      rg.addColorStop(0, 'rgba(124, 94, 60, 0.9)');
      rg.addColorStop(0.55, 'rgba(84, 62, 38, 0.9)');
      rg.addColorStop(1, 'rgba(52, 38, 22, 0.9)');
      ctx.fillStyle = rg;
      ctx.fillRect(-w / 2 + 3, y - rowH * 0.36, w - 6, rowH * 0.56);
      // Furrow shadow between ridges.
      ctx.fillStyle = 'rgba(22, 15, 9, 0.55)';
      ctx.fillRect(-w / 2 + 1, y + rowH * 0.3, w - 2, rowH * 0.3);
    }
    // Fine soil-clod speckle.
    const clods = Math.round(w * d * 0.09);
    for (let i = 0; i < clods; i++) {
      const cx2 = -w / 2 + rng() * w;
      const cy2 = -d / 2 + rng() * d;
      const q = rng();
      ctx.fillStyle = q > 0.6 ? 'rgba(140, 110, 74, 0.36)' : q > 0.3 ? 'rgba(30, 22, 14, 0.4)' : 'rgba(96, 72, 44, 0.34)';
      ctx.fillRect(cx2, cy2, 1 + rng() * 1.8, 1 + rng() * 1.4);
    }
    // Grassy bund rim around all four edges.
    ctx.fillStyle = 'rgba(110, 128, 70, 0.85)';
    ctx.fillRect(-w / 2 - 1.5, -d / 2 - 1.5, w + 3, 3);
    ctx.fillRect(-w / 2 - 1.5, d / 2 - 1.5, w + 3, 3);
    ctx.fillRect(-w / 2 - 1.5, -d / 2, 3, d);
    ctx.fillRect(w / 2 - 1.5, -d / 2, 3, d);
    ctx.fillStyle = 'rgba(162, 178, 102, 0.4)';
    ctx.fillRect(-w / 2, -d / 2 - 1, w, 1.2);
    ctx.restore();
  }

  // Stone district plazas: feathered rims, concentric flagstone courses, medallion rings and mossy edges.
  for (const d of DISTRICTS) {
    const cx = px(d.x);
    const cz = pz(d.z);
    const r = 8.4 * S;
    // Damp mossy rim + soft AO halo outside the paving.
    const rim = ctx.createRadialGradient(cx, cz, r * 0.72, cx, cz, r * 1.24);
    rim.addColorStop(0, 'rgba(38, 46, 34, 0)');
    rim.addColorStop(0.62, 'rgba(38, 46, 34, 0.32)');
    rim.addColorStop(1, 'rgba(38, 46, 34, 0)');
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(cx, cz, r * 1.24, 0, TAU);
    ctx.fill();
    // Painted stone field, moonlit from the upper-left.
    const g = ctx.createRadialGradient(cx - r * 0.18, cz - r * 0.18, r * 0.12, cx, cz, r);
    g.addColorStop(0, 'rgba(206, 194, 162, 0.97)');
    g.addColorStop(0.55, 'rgba(188, 174, 142, 0.94)');
    g.addColorStop(0.86, 'rgba(168, 156, 124, 0.84)');
    g.addColorStop(1, 'rgba(140, 138, 110, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cz, r, 0, TAU);
    ctx.fill();
    // Flagstone courses: alternating warm/cool stone wedges across five rings.
    const ringEdges = [0.2, 0.36, 0.52, 0.68, 0.84, 0.97];
    for (let ri = 0; ri < ringEdges.length - 1; ri++) {
      const r0 = r * ringEdges[ri]!;
      const r1 = r * ringEdges[ri + 1]!;
      const segs = 10 + ri * 4;
      const phase = (ri % 2) * (Math.PI / segs);
      for (let k = 0; k < segs; k++) {
        const a0 = phase + (k / segs) * TAU;
        const a1 = phase + ((k + 1) / segs) * TAU;
        const q = rng();
        if (q < 0.42) ctx.fillStyle = `rgba(248, 240, 214, ${0.06 + rng() * 0.1})`;
        else if (q < 0.78) ctx.fillStyle = `rgba(96, 86, 66, ${0.05 + rng() * 0.09})`;
        else ctx.fillStyle = `rgba(118, 134, 110, ${0.06 + rng() * 0.07})`;
        ctx.beginPath();
        ctx.arc(cx, cz, r1 - 0.6, a0 + 0.008, a1 - 0.008);
        ctx.arc(cx, cz, r0 + 0.6, a1 - 0.008, a0 + 0.008, true);
        ctx.closePath();
        ctx.fill();
      }
    }
    // Concentric ring joints: soft groove with a worn pale lip.
    for (let ri = 1; ri < ringEdges.length - 1; ri++) {
      const rr = r * ringEdges[ri]!;
      ctx.strokeStyle = 'rgba(88, 78, 58, 0.34)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(cx, cz, rr, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = 'rgba(250, 242, 216, 0.3)';
      ctx.lineWidth = 0.9;
      ctx.beginPath();
      ctx.arc(cx, cz, rr - 1.1, 0, TAU);
      ctx.stroke();
    }
    // Radial joints, broken at each course.
    ctx.strokeStyle = 'rgba(88, 78, 58, 0.26)';
    ctx.lineWidth = 1.1;
    for (let ri = 0; ri < ringEdges.length - 1; ri++) {
      const r0 = r * ringEdges[ri]! + 0.8;
      const r1 = r * ringEdges[ri + 1]! - 0.8;
      const segs = 10 + ri * 4;
      const phase = (ri % 2) * (Math.PI / segs);
      for (let k = 0; k < segs; k++) {
        const a = phase + (k / segs) * TAU;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * r0, cz + Math.sin(a) * r0);
        ctx.lineTo(cx + Math.cos(a) * r1, cz + Math.sin(a) * r1);
        ctx.stroke();
      }
    }
    // Centre medallion: subtle shrine rings with an ochre inlay line.
    for (const [fr, col, lw] of [
      [0.22, 'rgba(84, 74, 56, 0.46)', 1.5],
      [0.17, 'rgba(214, 168, 78, 0.42)', 1.8],
      [0.11, 'rgba(84, 74, 56, 0.38)', 1.3],
    ] as const) {
      ctx.strokeStyle = col;
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.arc(cx, cz, r * fr, 0, TAU);
      ctx.stroke();
    }
    // Moss and grass creeping over the rim.
    for (let i = 0; i < 30; i++) {
      const a = rng() * TAU;
      const rr = r * (0.86 + rng() * 0.2);
      const x = cx + Math.cos(a) * rr;
      const y = cz + Math.sin(a) * rr;
      const br = 2.5 + rng() * 5.5;
      const mg = ctx.createRadialGradient(x, y, 0, x, y, br);
      mg.addColorStop(0, rng() > 0.5 ? 'rgba(86, 114, 58, 0.42)' : 'rgba(58, 80, 44, 0.36)');
      mg.addColorStop(1, 'rgba(58, 80, 44, 0)');
      ctx.fillStyle = mg;
      ctx.beginPath();
      ctx.arc(x, y, br, 0, TAU);
      ctx.fill();
    }
  }

  // Canal (z = 25, x -28..-6): damp mossy banks, slabbed stone and a dark wet channel bed.
  {
    const cz = 25;
    // Wet apron spreading onto the surrounding ground.
    ctx.fillStyle = 'rgba(40, 56, 50, 0.5)';
    ctx.fillRect(px(-29.6), pz(cz - 2.9), 23.8 * S, 5.8 * S);
    // Bank slabs on both sides, damp and mossy toward the grass edge.
    for (const sz of [-1, 1]) {
      const zA = cz + sz * 1.72;
      const zB = cz + sz * 2.6;
      const y0 = Math.min(pz(zA), pz(zB));
      const h = Math.abs(pz(zA) - pz(zB));
      const g = ctx.createLinearGradient(0, y0, 0, y0 + h);
      g.addColorStop(0, sz < 0 ? 'rgba(46, 58, 54, 0.96)' : 'rgba(108, 114, 98, 0.96)');
      g.addColorStop(1, sz < 0 ? 'rgba(108, 114, 98, 0.96)' : 'rgba(46, 58, 54, 0.96)');
      ctx.fillStyle = g;
      ctx.fillRect(px(-28.3), y0, 22.6 * S, h);
      for (let x = -28.2; x < -5.8; x += 0.82 + rng() * 0.4) {
        const sw = (0.66 + rng() * 0.34) * S;
        const alpha = 0.12 + rng() * 0.16;
        ctx.fillStyle = rng() > 0.5 ? `rgba(212, 208, 186, ${alpha})` : `rgba(32, 42, 38, ${alpha})`;
        ctx.fillRect(px(x), y0 + 1.6, sw, Math.max(2, h - 3.2));
      }
      // Wet moss crawling along the outer bank edge.
      for (let i = 0; i < 34; i++) {
        const x = px(-28.6 + rng() * 23.2);
        const y = pz(cz + sz * (2.25 + rng() * 0.55));
        const br = 2 + rng() * 4.5;
        const mg = ctx.createRadialGradient(x, y, 0, x, y, br);
        mg.addColorStop(0, 'rgba(70, 102, 58, 0.4)');
        mg.addColorStop(1, 'rgba(70, 102, 58, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(x, y, br, 0, TAU);
        ctx.fill();
      }
    }
    // Channel bed: deep wet teal-indigo with soft reflection streaks.
    const bedG = ctx.createLinearGradient(0, pz(cz - 1.72), 0, pz(cz + 1.72));
    bedG.addColorStop(0, 'rgba(26, 52, 58, 0.98)');
    bedG.addColorStop(0.5, 'rgba(34, 74, 84, 0.98)');
    bedG.addColorStop(1, 'rgba(26, 52, 58, 0.98)');
    ctx.fillStyle = bedG;
    ctx.fillRect(px(-28), pz(cz - 1.72), 22 * S, 3.44 * S);
    for (let i = 0; i < 30; i++) {
      const x = px(-27.5 + rng() * 21);
      const y = pz(cz + (rng() - 0.5) * 2.4);
      const w = (0.6 + rng() * 2.2) * S;
      ctx.fillStyle = rng() > 0.5 ? 'rgba(118, 162, 178, 0.2)' : 'rgba(16, 32, 40, 0.26)';
      ctx.beginPath();
      ctx.ellipse(x, y, w, 1.2 + rng() * 1.2, 0, 0, TAU);
      ctx.fill();
    }
    // Bridge cast shadow across the channel (bridge spans x -19.1..-14.9).
    const bg = ctx.createLinearGradient(px(-19.6), 0, px(-14.4), 0);
    bg.addColorStop(0, 'rgba(8, 12, 18, 0)');
    bg.addColorStop(0.5, 'rgba(8, 12, 18, 0.5)');
    bg.addColorStop(1, 'rgba(8, 12, 18, 0)');
    ctx.fillStyle = bg;
    ctx.fillRect(px(-19.6), pz(cz - 2.4), 5.2 * S, 4.8 * S);
  }

  // Packed-earth lanes along the three avenues (x/z = -34, 0, 34), 6.2 m wide.
  const laneW = 6.2 * S;
  for (const s of [-34, 0, 34]) {
    for (const vertical of [true, false]) {
      const c = px(s);
      const x0 = vertical ? c - laneW / 2 : 0;
      const y0 = vertical ? 0 : c - laneW / 2;
      const w = vertical ? laneW : size;
      const h = vertical ? size : laneW;
      // Worn packed earth: lighter crown, darker damp shoulders.
      const lg = vertical
        ? ctx.createLinearGradient(x0, 0, x0 + laneW, 0)
        : ctx.createLinearGradient(0, y0, 0, y0 + laneW);
      lg.addColorStop(0, 'rgba(146, 124, 88, 0.86)');
      lg.addColorStop(0.16, 'rgba(190, 162, 116, 0.92)');
      lg.addColorStop(0.5, 'rgba(206, 178, 130, 0.94)');
      lg.addColorStop(0.84, 'rgba(190, 162, 116, 0.92)');
      lg.addColorStop(1, 'rgba(146, 124, 88, 0.86)');
      ctx.fillStyle = lg;
      ctx.fillRect(x0, y0, w, h);
      // Soft moonlit / damp earth patches across the lane.
      for (let i = 0; i < 90; i++) {
        const u = rng();
        const v = rng();
        const lx = vertical ? c + (u - 0.5) * laneW : v * size;
        const ly = vertical ? v * size : c + (u - 0.5) * laneW;
        const rr = (0.5 + rng() * 1.8) * S;
        const col = rng() > 0.55 ? '216, 190, 142' : rng() > 0.5 ? '128, 108, 76' : '102, 108, 84';
        ctx.fillStyle = `rgba(${col}, ${0.1 + rng() * 0.14})`;
        ctx.beginPath();
        ctx.ellipse(lx, ly, rr, rr * (0.6 + rng() * 0.5), rng() * TAU, 0, TAU);
        ctx.fill();
      }
      // Roughen lane edges with soft earth and grass blobs.
      for (let i = 0; i < 260; i++) {
        const side = rng() > 0.5 ? 1 : -1;
        const off = side * (laneW / 2 + (rng() - 0.35) * 11);
        const along = rng() * size;
        const x = vertical ? c + off : along;
        const y = vertical ? along : c + off;
        const rr = (0.5 + rng() * 1.9) * S;
        ctx.fillStyle =
          rng() > 0.72
            ? rng() > 0.5
              ? 'rgba(112, 136, 72, 0.32)'
              : 'rgba(64, 88, 48, 0.3)'
            : rng() > 0.5
              ? 'rgba(190, 162, 116, 0.4)'
              : 'rgba(136, 116, 82, 0.34)';
        ctx.beginPath();
        ctx.ellipse(x, y, rr, rr * (0.6 + rng() * 0.5), rng() * TAU, 0, TAU);
        ctx.fill();
      }
      // Wheel ruts.
      ctx.strokeStyle = 'rgba(108, 88, 60, 0.26)';
      ctx.lineWidth = 2.4;
      for (const off of [-1.2, 1.2]) {
        for (let pass = 0; pass < 2; pass++) {
          ctx.beginPath();
          if (vertical) {
            ctx.moveTo(c + off * S, 0);
            ctx.bezierCurveTo(c + off * S + (rng() - 0.5) * 8, size * 0.33, c + off * S + (rng() - 0.5) * 8, size * 0.66, c + off * S, size);
          } else {
            ctx.moveTo(0, c + off * S);
            ctx.bezierCurveTo(size * 0.33, c + off * S + (rng() - 0.5) * 8, size * 0.66, c + off * S + (rng() - 0.5) * 8, size, c + off * S);
          }
          ctx.stroke();
        }
      }
      // Fine pebbles: soft under-shadow + pale top dab, scattered across the packed earth.
      for (let i = 0; i < 320; i++) {
        const across = rng() > 0.45 ? (rng() - 0.5) * laneW : ((rng() + rng()) / 2 - 0.5) * laneW * 1.8;
        const along = rng() * size;
        const lx = vertical ? c + across : along;
        const ly = vertical ? along : c + across;
        const pr = (0.07 + rng() * 0.15) * S;
        ctx.fillStyle = 'rgba(74, 60, 42, 0.4)';
        ctx.beginPath();
        ctx.ellipse(lx + 0.8, ly + 0.9, pr, pr * 0.72, rng() * TAU, 0, TAU);
        ctx.fill();
        const pq = rng();
        ctx.fillStyle =
          pq > 0.66 ? 'rgba(228, 214, 180, 0.62)' : pq > 0.33 ? 'rgba(172, 160, 136, 0.58)' : 'rgba(124, 108, 82, 0.55)';
        ctx.beginPath();
        ctx.ellipse(lx, ly, pr, pr * 0.72, rng() * TAU, 0, TAU);
        ctx.fill();
      }
      // Worn stepping stones down the middle: soft shadow, stone top and moon catch-light.
      for (let t = -64; t <= 64; t += 2.8) {
        const jx = (rng() - 0.5) * 0.5;
        const sx = vertical ? s + jx : t + (rng() - 0.5) * 0.7;
        const sz = vertical ? t + (rng() - 0.5) * 0.7 : s + jx;
        const rx = (0.52 + rng() * 0.2) * S;
        const ry = (0.36 + rng() * 0.18) * S;
        const rot = rng() * TAU;
        const scx = px(sx);
        const scz = pz(sz);
        ctx.fillStyle = 'rgba(52, 42, 28, 0.34)';
        ctx.beginPath();
        ctx.ellipse(scx + 1, scz + 1.2, rx * 1.06, ry * 1.06, rot, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(220, 208, 178, 0.74)';
        ctx.beginPath();
        ctx.ellipse(scx, scz, rx, ry, rot, 0, TAU);
        ctx.fill();
        ctx.fillStyle = 'rgba(248, 240, 216, 0.42)';
        ctx.beginPath();
        ctx.ellipse(scx - rx * 0.16, scz - ry * 0.2, rx * 0.62, ry * 0.55, rot, 0, TAU);
        ctx.fill();
      }
      // Grass tufts creeping over the lane shoulders.
      for (let i = 0; i < 150; i++) {
        const side = rng() > 0.5 ? 1 : -1;
        const off = side * (laneW / 2 + (rng() - 0.55) * 6);
        const along = rng() * size;
        const x = vertical ? c + off : along;
        const y = vertical ? along : c + off;
        for (let b = 0; b < 3; b++) {
          const a = rng() * TAU;
          const dd = rng() * 1.4;
          ctx.fillStyle = rng() > 0.5 ? 'rgba(128, 152, 78, 0.42)' : 'rgba(70, 96, 50, 0.4)';
          ctx.beginPath();
          ctx.ellipse(x + Math.cos(a) * dd, y + Math.sin(a) * dd, 1.4 + rng() * 1.5, 0.8 + rng() * 0.8, a, 0, TAU);
          ctx.fill();
        }
      }
    }
  }

  // Soft ambient occlusion + dirt apron around each building (layered, feathered, never hard-edged).
  for (const b of BUILDINGS) {
    const x = px(b.x - b.w / 2);
    const y = pz(b.z - b.d / 2);
    const w = b.w * S;
    const h = b.d * S;
    const pad = 1.25 * S;
    ctx.fillStyle = 'rgba(38, 44, 34, 0.1)';
    ctx.fillRect(x - pad * 2.1, y - pad * 2.1, w + pad * 4.2, h + pad * 4.2);
    ctx.fillStyle = 'rgba(38, 36, 26, 0.17)';
    ctx.fillRect(x - pad * 1.5, y - pad * 1.5, w + pad * 3, h + pad * 3);
    ctx.fillStyle = 'rgba(34, 30, 22, 0.27)';
    ctx.fillRect(x - pad, y - pad, w + pad * 2, h + pad * 2);
    ctx.fillStyle = 'rgba(128, 108, 78, 0.42)';
    ctx.fillRect(x - pad * 0.62, y - pad * 0.62, w + pad * 1.24, h + pad * 1.24);
    ctx.fillStyle = 'rgba(206, 192, 158, 0.5)';
    ctx.fillRect(x - 2.2, y - 2.2, w + 4.4, h + 4.4);
    ctx.fillStyle = 'rgba(26, 22, 16, 0.46)';
    ctx.fillRect(x, y, w, h);
    ctx.fillStyle = 'rgba(16, 14, 12, 0.34)';
    ctx.fillRect(x + 1.5, y + 1.5, w - 3, h - 3);
  }

  // World edge moss/dirt rim: feathered inward with soft moss blobs.
  for (const [lw, alpha] of [
    [26, 0.14],
    [16, 0.3],
    [8, 0.42],
  ] as const) {
    ctx.strokeStyle = `rgba(54, 70, 38, ${alpha})`;
    ctx.lineWidth = lw;
    ctx.strokeRect(lw / 2 + 2, lw / 2 + 2, size - lw - 4, size - lw - 4);
  }
  for (let i = 0; i < 260; i++) {
    const side = Math.floor(rng() * 4);
    const along = rng() * size;
    const depth = rng() * 26;
    const x = side === 0 ? depth : side === 1 ? size - depth : along;
    const y = side === 2 ? depth : side === 3 ? size - depth : along;
    const rr = 3 + rng() * 10;
    const g = ctx.createRadialGradient(x, y, 0, x, y, rr);
    g.addColorStop(0, rng() > 0.5 ? 'rgba(66, 88, 44, 0.4)' : 'rgba(42, 44, 30, 0.34)');
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rr, 0, TAU);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Sparse distant facade tile: washi plaster, timber rails and one warm shoji window. */
export function createWindowTexture(): THREE.CanvasTexture {
  const rng = makeRng(4411);
  const { canvas, ctx } = canvas2d(TILE, TILE);
  swatchBase(ctx, rng, [42, 43, 45]);

  // Hand-drawn floor courses wrap cleanly across the tile.
  cleanJointH(ctx, 0, 96, W.mid, 0.6, 2.2, 2);
  cleanJointH(ctx, 0, 224, W.mid, 0.5, 1.8, 1.8);
  cleanJointV(ctx, 196, 0, W.mid, 0.42, 1.8, 1.8);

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

/** Soft radial glow sprite: bright core with a smooth, wide falloff to transparent edges. */
export function createGlowTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = canvas2d(S, S);
  const c = S / 2;
  const g = ctx.createRadialGradient(c, c, 0, c, c, c);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.12, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.28, 'rgba(255,255,255,0.52)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.22)');
  g.addColorStop(0.74, 'rgba(255,255,255,0.07)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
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
 * Ink corruption ground creep: soft sumi and vermilion stains on a transparent
 * canvas. Smooth layered pools with rounded blotches, no linework.
 */
export function createCreepTexture(): THREE.CanvasTexture {
  const S = 512;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0x6179642e);
  ctx.clearRect(0, 0, S, S);

  const INK = '26, 23, 20';
  const DEEP = '44, 70, 102';
  const VERM = '200, 64, 42';

  /** Soft stain fading to zero alpha, so the decal has no hard edge. */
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

  const anchors: Array<[number, number, number]> = [
    [250, 250, 1],
    [346, 344, 0.62],
    [170, 350, 0.55],
  ];
  for (const [ax, ay, scale] of anchors) {
    const spread = 72 * scale;
    // Layered ink wash.
    for (let i = 0; i < 5; i++) {
      const ang = rng() * TAU;
      const rr = rng() * spread * 0.6;
      const rx = (42 + rng() * 34) * scale;
      stain(ax + Math.cos(ang) * rr, ay + Math.sin(ang) * rr * 0.8, rx, rx * (0.6 + rng() * 0.28), rng() * Math.PI, i % 2 === 0 ? DEEP : INK, 0.24 + rng() * 0.1);
    }
    // Vermilion core wash.
    for (let i = 0; i < 3; i++) {
      const ang = rng() * TAU;
      const rr = rng() * spread * 0.35;
      const rx = (16 + rng() * 16) * scale;
      stain(ax + Math.cos(ang) * rr, ay + Math.sin(ang) * rr * 0.8, rx, rx * 0.7, rng() * Math.PI, VERM, 0.26 + rng() * 0.1);
    }
    // Rounded droplets scattered around the pool.
    for (let i = 0; i < Math.round(7 * scale); i++) {
      const ang = rng() * TAU;
      const rr = spread * (0.6 + rng() * 0.7);
      const fx = ax + Math.cos(ang) * rr;
      const fy = ay + Math.sin(ang) * rr * 0.85;
      if (fx < 46 || fx > S - 46 || fy < 46 || fy > S - 46) continue;
      stain(fx, fy, 3.5 + rng() * 4.5, 3.5 + rng() * 4.5, 0, i % 3 === 0 ? VERM : DEEP, 0.3 + rng() * 0.16);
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

/** Minecraft-style grass tuft cutout: a fan of tapered blades on a transparent background. */
export function createGrassTexture(): THREE.CanvasTexture {
  const S = 256;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(0x6a55);
  ctx.clearRect(0, 0, S, S);
  const blades = 15;
  for (let i = 0; i < blades; i++) {
    const t = (i + 0.5) / blades;
    const baseX = S * (0.14 + t * 0.72) + (rng() - 0.5) * S * 0.05;
    const baseY = S - 2;
    const len = S * (0.46 + rng() * 0.48);
    const bend = (t - 0.5) * S * 0.6 + (rng() - 0.5) * S * 0.28;
    const tipX = baseX + bend;
    const tipY = baseY - len - rng() * S * 0.06;
    const ctrlX = baseX + bend * 0.36;
    const ctrlY = baseY - len * 0.58;
    const wBase = S * (0.04 + rng() * 0.022);
    const dark = rng() < 0.5;
    const grad = ctx.createLinearGradient(0, baseY, 0, tipY);
    grad.addColorStop(0, dark ? '#2f4a22' : '#3c5e28');
    grad.addColorStop(0.55, dark ? '#5f8a36' : '#76a340');
    grad.addColorStop(1, dark ? '#a6c95a' : '#c2dd6e');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(baseX - wBase, baseY);
    ctx.quadraticCurveTo(ctrlX - wBase * 0.7, ctrlY, tipX, tipY);
    ctx.quadraticCurveTo(ctrlX + wBase * 0.7, ctrlY, baseX + wBase, baseY);
    ctx.closePath();
    ctx.fill();
    // Centre vein highlight so each blade catches the moonlight.
    ctx.strokeStyle = 'rgba(226, 244, 162, 0.4)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(baseX, baseY - 4);
    ctx.quadraticCurveTo(ctrlX, ctrlY, tipX, tipY + 3);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/** Linear multiplier pattern map (white base + dark linework) tiled across yokai surfaces. */
function patternTexture(
  seed: number,
  draw: (ctx: CanvasRenderingContext2D, S: number, rng: () => number) => void,
  repeat = 2,
): THREE.CanvasTexture {
  const S = 128;
  const { canvas, ctx } = canvas2d(S, S);
  const rng = makeRng(seed);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, S, S);
  draw(ctx, S, rng);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeat, repeat);
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}

/** Procedural surface patterns for the woodblock yokai (multiplied into the cel pigment). */
export function createYokaiTextures(): Record<'washi' | 'cloth' | 'scales' | 'fur' | 'feathers' | 'oni' | 'chitin', THREE.CanvasTexture> {
  return {
    // Washi lantern paper: faint horizontal laid lines, long fibres and flecks.
    washi: patternTexture(0x9a511, (ctx, S, rng) => {
      for (let y = 0; y < S; y += 8) {
        ctx.fillStyle = 'rgba(120, 104, 80, 0.12)';
        ctx.fillRect(0, y, S, 1.4);
      }
      for (let i = 0; i < 90; i++) {
        const x = rng() * S;
        const y = rng() * S;
        const a = rng() * TAU;
        const len = 8 + rng() * 26;
        ctx.strokeStyle = rng() < 0.75 ? `rgba(120, 104, 80, ${0.16 + rng() * 0.2})` : `rgba(70, 58, 44, ${0.2 + rng() * 0.2})`;
        ctx.lineWidth = 0.8 + rng() * 0.8;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + Math.cos(a) * len * 0.5 + (rng() - 0.5) * 6, y + Math.sin(a) * len * 0.5, x + Math.cos(a) * len, y + Math.sin(a) * len);
        ctx.stroke();
      }
      for (let i = 0; i < 40; i++) {
        ctx.fillStyle = 'rgba(90, 72, 50, 0.22)';
        ctx.fillRect(rng() * S, rng() * S, 1.5, 1.5);
      }
    }),
    // Woven cloth: diagonal asanoha-style weave with stitched rows.
    cloth: patternTexture(0xc107, (ctx, S, rng) => {
      ctx.lineWidth = 1.4;
      for (let k = -S; k < S * 2; k += 16) {
        ctx.strokeStyle = 'rgba(50, 42, 38, 0.28)';
        ctx.beginPath();
        ctx.moveTo(k, 0);
        ctx.lineTo(k + S, S);
        ctx.stroke();
        ctx.strokeStyle = 'rgba(50, 42, 38, 0.2)';
        ctx.beginPath();
        ctx.moveTo(k + S, 0);
        ctx.lineTo(k, S);
        ctx.stroke();
      }
      for (let y = 4; y < S; y += 16) {
        ctx.fillStyle = 'rgba(30, 26, 24, 0.26)';
        for (let x = (y % 32 === 4 ? 4 : 12); x < S; x += 16) ctx.fillRect(x, y, 2.2, 2.2);
      }
      for (let i = 0; i < 120; i++) {
        ctx.fillStyle = 'rgba(40, 32, 28, 0.14)';
        ctx.fillRect(rng() * S, rng() * S, 2.5, 1);
      }
    }),
    // Serpent scales: overlapping arcs in staggered rows.
    scales: patternTexture(0x5ca1e5, (ctx, S, rng) => {
      const r = 11;
      for (let row = 0; row < 6; row++) {
        const y = row * r * 1.15 + 8;
        const off = row % 2 ? r : 0;
        for (let x = -r * 2 + off; x < S + r; x += r * 2) {
          ctx.fillStyle = `rgba(20, 46, 52, ${0.16 + rng() * 0.08})`;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI);
          ctx.fill();
          ctx.strokeStyle = 'rgba(12, 34, 40, 0.45)';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(x, y, r, 0, Math.PI);
          ctx.stroke();
        }
      }
    }),
    // Fur: dense short curved strands with mixed dark/light tufts.
    fur: patternTexture(0xfa12, (ctx, S, rng) => {
      for (let i = 0; i < 420; i++) {
        const x = rng() * S;
        const y = rng() * S;
        const len = 5 + rng() * 10;
        const lean = (rng() - 0.5) * 6;
        ctx.strokeStyle =
          rng() < 0.7 ? `rgba(52, 32, 16, ${0.18 + rng() * 0.22})` : `rgba(255, 238, 210, ${0.25 + rng() * 0.25})`;
        ctx.lineWidth = 0.9 + rng() * 0.9;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.quadraticCurveTo(x + lean * 0.4, y + len * 0.5, x + lean, y + len);
        ctx.stroke();
      }
    }),
    // Feathers: layered chevrons and quill shafts.
    feathers: patternTexture(0xfea7, (ctx, S, rng) => {
      for (let row = 0; row < 8; row++) {
        const y = row * 16 + 10;
        const off = row % 2 ? 8 : 0;
        for (let x = -16 + off; x < S + 16; x += 16) {
          ctx.strokeStyle = `rgba(12, 14, 24, ${0.26 + rng() * 0.14})`;
          ctx.lineWidth = 1.3;
          ctx.beginPath();
          ctx.moveTo(x, y - 9);
          ctx.quadraticCurveTo(x + 7, y, x, y + 10);
          ctx.quadraticCurveTo(x + 11, y + 1, x + 16, y - 9);
          ctx.stroke();
          ctx.strokeStyle = 'rgba(190, 206, 230, 0.22)';
          ctx.beginPath();
          ctx.moveTo(x + 3, y - 6);
          ctx.lineTo(x + 4, y + 8);
          ctx.stroke();
        }
      }
    }),
    // Oni skin: painted swirl tattoos, mottled hide patches and tiger stripes.
    oni: patternTexture(0x0f1, (ctx, S, rng) => {
      for (let i = 0; i < 9; i++) {
        const x = rng() * S;
        const y = rng() * S;
        const r = 10 + rng() * 16;
        ctx.strokeStyle = `rgba(40, 8, 8, ${0.3 + rng() * 0.18})`;
        ctx.lineWidth = 2 + rng() * 2;
        ctx.beginPath();
        for (let a = 0; a < 4.4; a += 0.25) {
          const rr = r * (1 - a / 7);
          const px = x + Math.cos(a + i) * rr;
          const py = y + Math.sin(a + i) * rr;
          if (a === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      for (let i = 0; i < 12; i++) {
        const y = rng() * S;
        ctx.fillStyle = `rgba(50, 10, 8, ${0.16 + rng() * 0.12})`;
        ctx.beginPath();
        ctx.ellipse(rng() * S, y, 10 + rng() * 12, 3 + rng() * 4, (rng() - 0.5) * 0.8, 0, TAU);
        ctx.fill();
      }
    }),
    // Spider chitin: banded segments, fine cross-hatch and pale speckles.
    chitin: patternTexture(0xc417, (ctx, S, rng) => {
      for (let y = 0; y < S; y += 14) {
        ctx.fillStyle = 'rgba(30, 20, 10, 0.2)';
        ctx.fillRect(0, y, S, 3);
        ctx.fillStyle = 'rgba(255, 240, 214, 0.24)';
        ctx.fillRect(0, y + 5, S, 1.2);
      }
      for (let i = 0; i < 70; i++) {
        ctx.fillStyle = `rgba(28, 18, 10, ${0.18 + rng() * 0.2})`;
        ctx.fillRect(rng() * S, rng() * S, 1.5 + rng() * 2, 1.5 + rng() * 2);
      }
    }),
  };
}

/** Minecraft-style crop sprite atlas: 3 columns (leafy greens, wheat, feathery greens) on transparent background. */
export function createCropAtlas(): THREE.CanvasTexture {
  const W = 384;
  const H = 256;
  const cw = 128;
  const { canvas, ctx } = canvas2d(W, H);
  const rng = makeRng(0xc409);
  ctx.clearRect(0, 0, W, H);

  // Teardrop leaf growing upward from (cx, baseY), rotated by ang radians, with base→tip gradient.
  const leaf = (cx: number, baseY: number, ang: number, len: number, w: number, cBase: string, cTip: string, vein = true) => {
    ctx.save();
    ctx.translate(cx, baseY);
    ctx.rotate(ang);
    const grad = ctx.createLinearGradient(0, 0, 0, -len);
    grad.addColorStop(0, cBase);
    grad.addColorStop(1, cTip);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(-w, -len * 0.3, -w * 0.9, -len * 0.8, 0, -len);
    ctx.bezierCurveTo(w * 0.9, -len * 0.8, w, -len * 0.3, 0, 0);
    ctx.fill();
    if (vein) {
      ctx.strokeStyle = 'rgba(26, 44, 22, 0.45)';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(0, -2);
      ctx.lineTo(0, -len * 0.92);
      ctx.stroke();
    }
    ctx.restore();
  };

  // Column 0: leafy greens — layered cabbage / lettuce rosette (blue-green outer, pale inner).
  {
    const cx = cw * 0.5;
    const by = H - 6;
    const rings: Array<[number, number, [string, string]]> = [
      [5, 120, ['#34543f', '#6b9478']],
      [5, 92, ['#4a7452', '#93b980']],
      [4, 62, ['#789c62', '#c8dda0']],
    ];
    for (let ring = 0; ring < rings.length; ring++) {
      const [n, len, cols] = rings[ring]!;
      for (let i = 0; i < n; i++) {
        const a = ((i + (ring % 2) * 0.5) / n - 0.5) * (ring === 0 ? 1.5 : 1.1) + (rng() - 0.5) * 0.1;
        leaf(cx + (rng() - 0.5) * 16 * (2 - ring), by, a, len * (0.9 + rng() * 0.2), 25 - ring * 4, cols[0], cols[1]);
      }
    }
  }

  // Column 1: wheat — thin curved golden stalks with kernels near the top.
  {
    const cx0 = cw * 1.5;
    const by = H - 6;
    for (let i = 0; i < 9; i++) {
      const bx = cx0 + (i - 4) * 11 + (rng() - 0.5) * 6;
      const topY = 58 + rng() * 30 + Math.abs(i - 4) * 6;
      const bend = (i - 4) * 4 + (rng() - 0.5) * 14;
      const stalk = ctx.createLinearGradient(0, by, 0, topY);
      stalk.addColorStop(0, '#67662c');
      stalk.addColorStop(1, '#d2b253');
      ctx.strokeStyle = stalk;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + bend * 0.3, (by + topY) / 2, bx + bend, topY);
      ctx.stroke();
      // Grain ear: overlapping kernels angled up from the stalk top.
      const earDx = bend * 0.4 + (rng() - 0.5) * 8;
      const earLen = 42 + rng() * 14;
      const ang = Math.atan2(earDx, earLen);
      const kernels = 7;
      for (let k = 0; k < kernels; k++) {
        const t = k / (kernels - 1);
        const px = bx + bend + earDx * t;
        const py = topY - earLen * t;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(ang + (k % 2 ? 0.4 : -0.4));
        ctx.fillStyle = k % 3 === 0 ? '#ecd27a' : k % 3 === 1 ? '#d8b24a' : '#c49a36';
        ctx.strokeStyle = 'rgba(92, 66, 20, 0.65)';
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.ellipse(0, 0, 4.2, 7.5, 0, 0, TAU);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      // Awns (thin whiskers) from the ear tip.
      for (let k = 0; k < 3; k++) {
        ctx.strokeStyle = 'rgba(214, 184, 90, 0.75)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(bx + bend + earDx, topY - earLen);
        ctx.lineTo(bx + bend + earDx + (k - 1) * 8 + earDx * 0.5, topY - earLen - 18);
        ctx.stroke();
      }
    }
  }

  // Column 2: feathery root-greens — long serrated fan leaves, deep green to light tips.
  {
    const cx0 = cw * 2.5;
    const by = H - 6;
    for (let i = 0; i < 11; i++) {
      const a = ((i / 10) - 0.5) * 1.7 + (rng() - 0.5) * 0.14;
      const len = 100 + rng() * 70 - Math.abs(i - 5) * 5;
      const baseCol = i % 2 ? '#2c4c2a' : '#356029';
      const tipCol = i % 2 ? '#7ea64e' : '#97bb5c';
      leaf(cx0 + (rng() - 0.5) * 10, by, a, len, 12 + rng() * 5, baseCol, tipCol, true);
      // Small serrated side leaflets along the blade.
      const dirX = Math.sin(a);
      const dirY = -Math.cos(a);
      const sideX = Math.cos(a);
      const sideY = Math.sin(a);
      for (let k = 1; k <= 4; k++) {
        const t = 0.24 + k * 0.15;
        const px = cx0 + dirX * len * t;
        const py = by + dirY * len * t;
        for (const s of [-1, 1]) {
          ctx.save();
          ctx.translate(px + sideX * s * 4, py + sideY * s * 4);
          ctx.rotate(a + s * 1.05);
          ctx.fillStyle = k < 3 ? baseCol : tipCol;
          ctx.beginPath();
          ctx.ellipse(0, -7, 4.4, 8.5, 0, 0, TAU);
          ctx.fill();
          ctx.restore();
        }
      }
    }
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  return tex;
}
