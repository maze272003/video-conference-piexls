// Walk-delta of the baked pet sheets (gauntlet "HD art + UI" F6 gate).
// The UX critic found 3 pets that glide in some directions: those directions have a
// 0 px frame delta between walk frames and idle, so the sprite translates across the
// map without a single ink change. This bakes the real painters headless (same fake
// canvas as artRim.test.ts — kept in sync deliberately so the committed rim gate stays
// untouched) and asserts the critic's check verbatim: for every pet kind and every
// direction, at least one walk frame must differ from the idle frame by more than
// 0 pixels. Only rows down/left/up are tested: the right-facing row is the mirrored
// left row, so it moves iff the left row moves.
// Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

// ---------------------------------------------------------------------------
// Minimal 2D context, identical to the one in artRim.test.ts.
// ---------------------------------------------------------------------------
class FakeCanvas {
  width = 0;
  height = 0;
  data = new Uint8ClampedArray(0);
  ctx: FakeCtx | null = null;

  getContext(_type: string, _opts?: unknown): FakeCtx | null {
    if (!this.ctx) {
      this.data = new Uint8ClampedArray(this.width * this.height * 4);
      this.ctx = new FakeCtx(this);
    }
    return this.ctx;
  }
}

type RGBA = [number, number, number, number]; // r, g, b, alpha in 0..255

class FakeCtx {
  fillStyle = "#000000";
  m: number[] = [1, 0, 0, 1, 0, 0]; // a b c d e f
  stack: number[][] = [];

  canvas: FakeCanvas;

  constructor(canvas: FakeCanvas) {
    this.canvas = canvas;
  }

  save() {
    this.stack.push([...this.m]);
  }
  restore() {
    const m = this.stack.pop();
    if (m) this.m = m;
  }
  translate(x: number, y: number) {
    this.m[4] += this.m[0] * x + this.m[2] * y;
    this.m[5] += this.m[1] * x + this.m[3] * y;
  }
  scale(x: number, y: number) {
    this.m[0] *= x;
    this.m[1] *= x;
    this.m[2] *= y;
    this.m[3] *= y;
  }

  colour(): RGBA {
    const s = String(this.fillStyle);
    if (s.startsWith("rgba")) {
      const p = s.slice(5, -1).split(",").map(Number);
      return [p[0], p[1], p[2], p[3] * 255];
    }
    const n = parseInt(s.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 255];
  }

  blend(x: number, y: number, c: RGBA) {
    const W = this.canvas.width, H = this.canvas.height, d = this.canvas.data;
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    const a = c[3] / 255;
    d[i] = c[0] * a + d[i] * (1 - a);
    d[i + 1] = c[1] * a + d[i + 1] * (1 - a);
    d[i + 2] = c[2] * a + d[i + 2] * (1 - a);
    d[i + 3] = 255 * a + d[i + 3] * (1 - a);
  }

  fillRect(x: number, y: number, w: number, h: number) {
    const [a, b, c, d, e, f] = this.m;
    const xs = [a * x + c * y + e, a * (x + w) + c * y + e, a * x + c * (y + h) + e, a * (x + w) + c * (y + h) + e];
    const ys = [b * x + d * y + f, b * (x + w) + d * y + f, b * x + d * (y + h) + f, b * (x + w) + d * (y + h) + f];
    const col = this.colour();
    for (let py = Math.floor(Math.min(...ys)); py < Math.ceil(Math.max(...ys)); py++)
      for (let px = Math.floor(Math.min(...xs)); px < Math.ceil(Math.max(...xs)); px++) this.blend(px, py, col);
  }

  clearRect(x: number, y: number, w: number, h: number) {
    const W = this.canvas.width, H = this.canvas.height, d = this.canvas.data;
    const [a, b, c, dd, e, f] = this.m;
    const xs = [a * x + c * y + e, a * (x + w) + c * y + e, a * x + c * (y + h) + e, a * (x + w) + c * (y + h) + e];
    const ys = [b * x + dd * y + f, b * (x + w) + dd * y + f, b * x + dd * (y + h) + f, b * (x + w) + dd * (y + h) + f];
    for (let py = Math.floor(Math.min(...ys)); py < Math.ceil(Math.max(...ys)); py++)
      for (let px = Math.floor(Math.min(...xs)); px < Math.ceil(Math.max(...xs)); px++) {
        if (px < 0 || py < 0 || px >= W || py >= H) continue;
        const i = (py * W + px) * 4;
        d[i] = d[i + 1] = d[i + 2] = d[i + 3] = 0;
      }
  }

  drawImage(src: FakeCanvas, dx: number, dy: number) {
    // only ever used for the mirrored right-facing row: translate + scale(-1, 1)
    const [a, b, c, d, e, f] = this.m;
    for (let sy = 0; sy < src.height; sy++)
      for (let sx = 0; sx < src.width; sx++) {
        const s = (sy * src.width + sx) * 4;
        if (src.data[s + 3] === 0) continue;
        const xA = a * (dx + sx) + c * (dy + sy) + e, xB = a * (dx + sx + 1) + c * (dy + sy + 1) + e;
        const yA = b * (dx + sx) + d * (dy + sy) + f, yB = b * (dx + sx + 1) + d * (dy + sy + 1) + f;
        const px = Math.floor(Math.min(xA, xB));
        const py = Math.floor(Math.min(yA, yB));
        if (Math.ceil(Math.max(xA, xB)) - px === 1 && Math.ceil(Math.max(yA, yB)) - py === 1)
          this.blend(px, py, [src.data[s], src.data[s + 1], src.data[s + 2], src.data[s + 3]]);
      }
  }

  getImageData(x: number, y: number, w: number, h: number) {
    const out = new Uint8ClampedArray(w * h * 4);
    const W = this.canvas.width;
    for (let yy = 0; yy < h; yy++)
      for (let xx = 0; xx < w; xx++) {
        const s = ((y + yy) * W + (x + xx)) * 4, t = (yy * w + xx) * 4;
        for (let k = 0; k < 4; k++) out[t + k] = this.canvas.data[s + k];
      }
    return { width: w, height: h, data: out };
  }

  putImageData(img: { width: number; height: number; data: Uint8ClampedArray }, x: number, y: number) {
    const W = this.canvas.width;
    for (let yy = 0; yy < img.height; yy++)
      for (let xx = 0; xx < img.width; xx++) {
        const t = ((y + yy) * W + (x + xx)) * 4, s = (yy * img.width + xx) * 4;
        for (let k = 0; k < 4; k++) this.canvas.data[t + k] = img.data[s + k];
      }
  }
}

globalThis.document = { createElement: (_tag: string) => new FakeCanvas() } as unknown as Document;

register("./tsresolve.mjs", import.meta.url);
const pets = await import("../src/game/art/pets.ts");
const { drawPetSheet, PET_W, PET_H, PET_KINDS } = pets;
type PetCtx = Parameters<typeof drawPetSheet>[0];

function bakePet(kind: number): FakeCanvas {
  const sheet = new FakeCanvas();
  sheet.width = PET_W * 3;
  sheet.height = PET_H * 4;
  drawPetSheet(sheet.getContext("2d")! as unknown as PetCtx, kind);
  return sheet;
}

/** One cell copied out of the sheet, so the checks below stay cell-local. */
function cellOf(sheet: FakeCanvas, col: number, row: number, w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const s = ((row * h + y) * sheet.width + col * w + x) * 4, t = (y * w + x) * 4;
      for (let k = 0; k < 4; k++) out[t + k] = sheet.data[s + k];
    }
  return out;
}

/** Pixels whose RGBA differs in any channel; alpha counts, so the rim moves with the ink. */
function diffPixels(a: Uint8ClampedArray, b: Uint8ClampedArray): number {
  let n = 0;
  for (let i = 0; i < a.length; i += 4)
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
  return n;
}

test("baked pet sheets walk in every direction (F6 gate: frame diff > 0 per kind per direction)", () => {
  assert.equal(PET_W, 32, "pet cells must be 32x32 art px");
  assert.equal(PET_H, 32, "pet cells must be 32x32 art px");
  const dirs = ["down", "left", "up"]; // right is the mirrored left row, skip it
  const gliding: string[] = [];
  for (let kind = 1; kind < PET_KINDS.length; kind++) {
    const sheet = bakePet(kind);
    for (let d = 0; d < dirs.length; d++) {
      const row = d === 2 ? 3 : d; // down, left, up rows
      const idle = cellOf(sheet, 0, row, PET_W, PET_H);
      const stepA = diffPixels(idle, cellOf(sheet, 1, row, PET_W, PET_H));
      const stepB = diffPixels(idle, cellOf(sheet, 2, row, PET_W, PET_H));
      if (stepA === 0 && stepB === 0)
        gliding.push(`pet:${PET_KINDS[kind]} ${dirs[d]} — step A ${stepA} px, step B ${stepB} px frame delta`);
    }
  }
  assert.equal(
    gliding.length,
    0,
    `${gliding.length} gliding pet cells (idle == both walk frames, the pet slides without animating):\n  ${gliding.join("\n  ")}`,
  );
});
