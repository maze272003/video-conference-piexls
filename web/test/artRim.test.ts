// Rim-completeness of the baked avatar and pet sheets (gauntlet "HD art + UI" F3/F4/F5 gate).
// Dimension checks alone would pass a rimless sheet, so this bakes the real painters headless
// on a minimal fake canvas and inspects every cell: any opaque pixel that touches the cell
// edge or a transparent neighbour must carry the dark outline tone — the rim is
// mix(ink, #120e1c, 0.7), so even a rim grown from white ink stays under 100 per channel,
// while silhouette ink does not. Ink found at the cell edge is the exact signature of a
// clipped rim (side-view muzzle/nose at x=-2, headphone cup at x=33, bunny ears at y=-2).
// Run: node --test web/test
import { test } from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
import type { Look } from "../src/game/art/characters.ts";

// ---------------------------------------------------------------------------
// Minimal 2D context: exactly the surface the painters touch — createElement,
// canvas width/height, getContext("2d", { willReadFrequently }), fillStyle,
// fillRect, clearRect, save/restore/translate/scale, drawImage (the mirrored
// right-facing row), getImageData, putImageData. All painter coordinates are
// integers and the outline passes are plain JS over ImageData, so the bake is
// reproduced pixel for pixel. The only tolerated divergence from a real canvas
// is sub-1 rounding inside rgba shadow compositing, which both the outline
// passes (alpha >= 200) and this test (same threshold) ignore.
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
const chars = await import("../src/game/art/characters.ts");
const pets = await import("../src/game/art/pets.ts");
const { drawSheet, CELL_W, CELL_H } = chars;
const { drawPetSheet, PET_W, PET_H, PET_KINDS } = pets;
type CharCtx = Parameters<typeof drawSheet>[0];
type PetCtx = Parameters<typeof drawPetSheet>[0];

const OPAQUE = 200; // the same alpha threshold the painters' outline passes use

/** The rim is mix(ink, #120e1c, 0.7): every channel stays under 100 even for white ink. */
function isOutlineTone(r: number, g: number, b: number): boolean {
  return r <= 100 && g <= 100 && b <= 100;
}

function hex(r: number, g: number, b: number): string {
  return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
}

function bakeChar(look: Look): FakeCanvas {
  const sheet = new FakeCanvas();
  sheet.width = CELL_W * 3;
  sheet.height = CELL_H * 4;
  drawSheet(sheet.getContext("2d")! as unknown as CharCtx, look);
  return sheet;
}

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

interface Violation {
  sheet: string;
  cell: string;
  x: number;
  y: number;
  colour: string;
}

/**
 * Reports every opaque pixel whose 4-neighbour is transparent or lies outside the cell but
 * whose colour is not the outline tone — ink the 2 art px rim failed to wrap. This is the
 * strict form of "outline-coloured or within 2px of an outline pixel": after the two
 * dilation passes a rim always separates ink from transparency, so any ink touching
 * transparency or the cell edge is a clipped rim, never a near-miss. Limitation: ink dark
 * enough to look like the outline tone (all channels <= 100) at the cell edge would pass —
 * no current painter draws silhouette ink that dark, the eyes are interior.
 */
function rimViolations(sheet: FakeCanvas, name: string, cellW: number, cellH: number): Violation[] {
  const out: Violation[] = [];
  const dirs = ["down", "left", "right", "up"];
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 3; col++) {
      const d = cellOf(sheet, col, row, cellW, cellH);
      const opaque = (x: number, y: number) =>
        x >= 0 && y >= 0 && x < cellW && y < cellH && d[(y * cellW + x) * 4 + 3] >= OPAQUE;
      for (let y = 0; y < cellH; y++)
        for (let x = 0; x < cellW; x++) {
          if (!opaque(x, y)) continue;
          const i = (y * cellW + x) * 4;
          if (isOutlineTone(d[i], d[i + 1], d[i + 2])) continue;
          if (opaque(x - 1, y) && opaque(x + 1, y) && opaque(x, y - 1) && opaque(x, y + 1)) continue;
          out.push({
            sheet: name,
            cell: `${dirs[row]} frame ${col}`,
            x,
            y,
            colour: hex(d[i], d[i + 1], d[i + 2]),
          });
        }
    }
  return out;
}

/** Every cell must have ink (never an empty sprite) and never pure black (AGENTS.md art rule). */
function sheetSanity(sheet: FakeCanvas, name: string, cellW: number, cellH: number): void {
  const dirs = ["down", "left", "right", "up"];
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 3; col++) {
      const d = cellOf(sheet, col, row, cellW, cellH);
      let ink = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] >= OPAQUE) {
          ink++;
          assert.ok(d[i] + d[i + 1] + d[i + 2] > 0, `${name} ${dirs[row]} frame ${col} has a pure black pixel`);
        }
      }
      assert.ok(ink > 0, `${name} ${dirs[row]} frame ${col} is empty`);
    }
}

function report(violations: Violation[]): string {
  const shown = violations.slice(0, 12).map((v) => `${v.sheet} ${v.cell} (${v.x},${v.y}) ${v.colour}`);
  return `${violations.length} unrimmed ink pixels; first ${shown.length}:\n  ${shown.join("\n  ")}`;
}

// light hair: dark hair would fall under the outline-tone threshold and hide cup ink
const BASE = { skin: "#e8b890", hair: "#c8a05a", shirt: "#4a8c4a", pants: "#3a4a6a" };
const looks: Look[] = [];
for (let hairStyle = 0; hairStyle <= 11; hairStyle++)
  for (let accessory = 0; accessory <= 4; accessory++)
    looks.push({ ...BASE, hairStyle, accessory, facialHair: 0 });
for (let facialHair = 1; facialHair <= 4; facialHair++)
  looks.push({ ...BASE, hairStyle: 0, accessory: 0, facialHair });

test("baked avatar sheets are rim-complete in every cell (F4 gate)", () => {
  assert.equal(CELL_W, 36, "avatar cells must be 36x52 art px");
  assert.equal(CELL_H, 52, "avatar cells must be 36x52 art px");
  const bad: Violation[] = [];
  for (const look of looks) {
    const sheet = bakeChar(look);
    assert.equal(sheet.width, CELL_W * 3, "sheet is 3 frames wide");
    assert.equal(sheet.height, CELL_H * 4, "sheet is 4 directions tall");
    const name = `char hair${look.hairStyle} acc${look.accessory} fh${look.facialHair ?? 0}`;
    sheetSanity(sheet, name, CELL_W, CELL_H);
    bad.push(...rimViolations(sheet, name, CELL_W, CELL_H));
  }
  assert.equal(bad.length, 0, report(bad));
});

test("baked pet sheets are rim-complete in every cell (F3/F5 gate)", () => {
  assert.equal(PET_W, 32, "pet cells must be 32x32 art px");
  assert.equal(PET_H, 32, "pet cells must be 32x32 art px");
  const bad: Violation[] = [];
  for (let kind = 1; kind < PET_KINDS.length; kind++) {
    const sheet = bakePet(kind);
    assert.equal(sheet.width, PET_W * 3, "sheet is 3 frames wide");
    assert.equal(sheet.height, PET_H * 4, "sheet is 4 directions tall");
    const name = `pet:${PET_KINDS[kind]}`;
    sheetSanity(sheet, name, PET_W, PET_H);
    bad.push(...rimViolations(sheet, name, PET_W, PET_H));
  }
  assert.equal(bad.length, 0, report(bad));
});

test("the bake is deterministic: same look, same pet, byte-identical sheets", () => {
  const a = bakeChar(looks[0]), b = bakeChar(looks[0]);
  assert.deepEqual(a.data, b.data, "character bake drifted between runs");
  const pa = bakePet(PET_KINDS.indexOf("dog")), pb = bakePet(PET_KINDS.indexOf("dog"));
  assert.deepEqual(pa.data, pb.data, "pet bake drifted between runs");
});
