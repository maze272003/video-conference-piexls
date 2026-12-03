import type { MapData, Prop } from "../../net/protocol";
import { ART, OUT, blob, dark, hash, light, px, slab, type Ctx } from "./pixel";

export const T = 16; // world px per tile (server, collision, protocol)
const TP = T * ART; // art px per tile (32): the painters' grid

// ---------- floors ----------
interface Floor {
  kind: "planks" | "carpet" | "plate" | "hatch";
  a: string;
  b: string;
  seam: string;
  edge: string;
  trim: string; // colour of the stripe on the wall face above this floor
}
// The names come from the server's map data; the look is decided here.
const FLOORS: Record<string, Floor> = {
  wood_light: { kind: "plate", a: "#f8f0be", b: "#f2e8ae", seam: "#d2c486", edge: "#b8aa68", trim: "#e8603c" },
  wood_warm: { kind: "planks", a: "#dcb658", b: "#d2ac4c", seam: "#a88434", edge: "#8a6a28", trim: "#f09030" },
  carpet_blue: { kind: "hatch", a: "#eaf2fa", b: "#dce8f4", seam: "#b4c4d8", edge: "#7890b8", trim: "#4a78d0" },
  carpet_teal: { kind: "carpet", a: "#52b0a0", b: "#4aa898", seam: "#3c9484", edge: "#2a7468", trim: "#2a9c90" },
  carpet_plum: { kind: "carpet", a: "#9a70b4", b: "#9068ac", seam: "#7c58a0", edge: "#5e4280", trim: "#8a52b0" },
  carpet_green: { kind: "carpet", a: "#62b070", b: "#5aa868", seam: "#4c9458", edge: "#367a44", trim: "#3c9c50" },
  tile_gray: { kind: "plate", a: "#d8dce8", b: "#d0d4e2", seam: "#b0b6ca", edge: "#9aa0b8", trim: "#7a7ab0" },
};

function floorTile(ctx: Ctx, f: Floor, tx: number, ty: number) {
  const x = tx * TP, y = ty * TP;
  if (f.kind === "planks") {
    // four 8-art-px planks per tile: alternate shades, staggered end joints, knots and grain
    for (let i = 0; i < 4; i++) {
      const row = ty * 4 + i;
      const shade = hash(tx, row, 1) < 0.4 ? f.b : f.a;
      px(ctx, x, y + i * 8, TP, 8, shade);
      px(ctx, x, y + i * 8, TP, 1, light(shade, 0.2));
      px(ctx, x, y + i * 8 + 7, TP, 1, f.seam);
      const j = Math.floor(hash(tx, row, 2) * 25) + 4;
      px(ctx, x + j, y + i * 8, 1, 8, f.seam);
      px(ctx, x + j + 1, y + i * 8 + 1, 1, 6, light(shade, 0.12));
      if (hash(tx, row, 3) < 0.35) px(ctx, x + ((j + 13) % 25) + 2, y + i * 8 + 5, 4, 1, dark(shade, 0.14)); // knot
      if (hash(tx, row, 12) < 0.3) px(ctx, x + 6 + Math.floor(hash(tx, row, 13) * 18), y + i * 8 + 3, 1, 4, light(shade, 0.08)); // grain
    }
  } else if (f.kind === "carpet") {
    // speckle weave: one-art-px checkerboard dither of the darker tone (seamless across tiles)
    px(ctx, x, y, TP, TP, f.a);
    for (let yy = 0; yy < TP; yy++)
      for (let xx = 0; xx < TP; xx++) {
        if ((xx + yy) % 2 === 0 && hash(tx * TP + xx, ty * TP + yy, 4) < 0.5) px(ctx, x + xx, y + yy, 1, 1, f.b);
      }
    for (let i = 0; i < 3; i++) {
      const hx = Math.floor(hash(tx, ty, 10 + i) * 28), hy = Math.floor(hash(tx, ty, 20 + i) * 28);
      px(ctx, x + hx, y + hy, 4, 2, light(f.a, 0.12));
    }
  } else if (f.kind === "hatch") {
    // pale lab floor with fine diagonal hatching; the 8-art-px period is seamless across tiles
    px(ctx, x, y, TP, TP, f.a);
    for (let yy = 0; yy < TP; yy++)
      for (let xx = 0; xx < TP; xx++) if ((xx + yy) % 8 === 0) px(ctx, x + xx, y + yy, 1, 1, f.b);
    px(ctx, x, y + TP - 2, TP, 2, f.seam);
    px(ctx, x + TP - 2, y, 2, TP, f.seam);
    px(ctx, x, y, TP - 2, 2, "#ffffff");
    px(ctx, x, y + 2, 2, TP - 6, light(f.a, 0.5));
  } else {
    // beveled plate: lit top-left edge, darker joint lines, a dot where four plates meet
    px(ctx, x, y, TP, TP, f.a);
    px(ctx, x, y + TP - 2, TP, 2, f.seam);
    px(ctx, x + TP - 2, y, 2, TP, f.seam);
    px(ctx, x, y, TP - 2, 2, light(f.a, 0.5));
    px(ctx, x, y + 2, 2, TP - 6, light(f.a, 0.3));
    px(ctx, x + TP - 4, y + TP - 4, 2, 2, dark(f.seam, 0.2));
    px(ctx, x + 4, y + 4, 10, 2, light(f.a, 0.35));
    px(ctx, x + 4, y + 6, 2, 6, light(f.a, 0.2));
  }
}

// ---------- walls ----------
const WALL = {
  cap: "#544c78", capHi: "#6a6294",
  cream: "#f2e6bc", creamHi: "#fff8dc", creamSeam: "#e2d2a2",
  line: "#5a4a48", wain: "#c9a86e", wainHi: "#dcc088", base: "#8c6c48",
};

function wallTile(ctx: Ctx, tx: number, ty: number, isWall: (x: number, y: number) => boolean, trim: string) {
  const x = tx * TP, y = ty * TP;
  const below = isWall(tx, ty + 1);
  if (!below) {
    // banded wall face, doubled band-for-band (rows): cream 0-11 with a 2-px top highlight and
    // panel seams · line 12-13 · trim 14-19 · line 20-21 · wainscot 22-27 with grain dashes ·
    // baseboard 28-29 · dark outline 30-31. One subtle dither per band keeps the texture.
    px(ctx, x, y, TP, TP, WALL.cream);
    px(ctx, x, y, TP, 2, WALL.creamHi);
    for (const sx of [0, 16]) {
      px(ctx, x + sx, y + 2, 2, 10, WALL.creamSeam);
      px(ctx, x + sx + 2, y + 2, 2, 10, light(WALL.cream, 0.25));
    }
    if (hash(tx, ty, 61) < 0.5) px(ctx, x + 8 + Math.floor(hash(tx, ty, 62) * 16), y + 8, 2, 1, WALL.creamSeam); // plaster fleck
    px(ctx, x, y + 12, TP, 2, WALL.line);
    px(ctx, x, y + 14, TP, 6, trim);
    px(ctx, x, y + 14, TP, 2, light(trim, 0.35));
    px(ctx, x, y + 18, TP, 2, dark(trim, 0.3));
    if (hash(tx, ty, 63) < 0.6) px(ctx, x + 6 + Math.floor(hash(tx, ty, 64) * 20), y + 16, 3, 1, dark(trim, 0.12)); // weave fleck
    px(ctx, x, y + 20, TP, 2, WALL.line);
    px(ctx, x, y + 22, TP, 6, WALL.wain);
    px(ctx, x, y + 22, TP, 2, WALL.wainHi);
    for (const sx of [6, 22]) px(ctx, x + sx, y + 24, 2, 4, dark(WALL.wain, 0.2)); // grain dashes
    if (hash(tx, ty, 65) < 0.5) px(ctx, x + 10 + Math.floor(hash(tx, ty, 66) * 12), y + 26, 2, 1, dark(WALL.wain, 0.12)); // grain fleck
    px(ctx, x, y + 28, TP, 2, WALL.base);
    px(ctx, x, y + 28, TP, 1, light(WALL.base, 0.2));
    px(ctx, x, y + 30, TP, 2, OUT);
  } else {
    px(ctx, x, y, TP, TP, WALL.cap);
    for (let i = 0; i < 6; i++) {
      const hx = Math.floor(hash(tx, ty, 30 + i) * 30), hy = Math.floor(hash(tx, ty, 40 + i) * 30);
      px(ctx, x + hx, y + hy, 2, 2, WALL.capHi);
    }
  }
  // outline along edges that face open floor
  if (!isWall(tx - 1, ty)) px(ctx, x, y, 2, below ? TP : TP - 2, OUT);
  if (!isWall(tx + 1, ty)) px(ctx, x + TP - 2, y, 2, below ? TP : TP - 2, OUT);
  if (!isWall(tx, ty - 1)) px(ctx, x, y, TP, 2, OUT);
}

function windowDeco(ctx: Ctx, tx: number, ty: number) {
  const x = tx * TP, y = ty * TP;
  px(ctx, x + 4, y + 4, 24, 18, OUT);
  px(ctx, x + 6, y + 6, 20, 14, "#94d2f2");
  px(ctx, x + 6, y + 6, 20, 4, "#b8e6fa"); // sky band
  px(ctx, x + 6, y + 6, 20, 2, "#d2f0fc"); // sky gradient: lightest 2 px at the very top
  px(ctx, x + 16, y + 6, 2, 14, "#f2f6fa");
  px(ctx, x + 6, y + 12, 20, 2, "#f2f6fa");
  px(ctx, x + 8, y + 8, 4, 2, "#ffffff");
  px(ctx, x + 4, y + 22, 24, 2, light(WALL.cream, 0.4));
}
function posterDeco(ctx: Ctx, tx: number, ty: number) {
  const x = tx * TP, y = ty * TP;
  const cols = ["#e8685a", "#f2b84a", "#58b8a0", "#6a8ede", "#b878d0"];
  const c = cols[Math.floor(hash(tx, ty, 50) * cols.length)];
  px(ctx, x + 8, y + 4, 16, 18, OUT);
  px(ctx, x + 10, y + 6, 12, 14, "#f6f2e6");
  px(ctx, x + 12, y + 8, 8, 6, c);
  px(ctx, x + 12, y + 8, 8, 2, light(c, 0.2)); // lit top of the print
  px(ctx, x + 12, y + 16, 8, 2, dark("#f6f2e6", 0.25));
  // corner shading: the paper's bottom-right corner lifts and darkens in two steps
  px(ctx, x + 18, y + 16, 4, 4, dark("#f6f2e6", 0.1));
  px(ctx, x + 20, y + 18, 2, 2, dark("#f6f2e6", 0.2));
}

// ---------- props ----------
const WOOD = "#c08a52";
function desk(ctx: Ctx, x: number, y: number, w: number) {
  px(ctx, x + 4, y + 28, w - 8, 4, "rgba(40,24,80,0.22)");
  slab(ctx, x, y + 10, w, 20, WOOD, 6);
  px(ctx, x + 4, y + 30, 4, 2, OUT);
  px(ctx, x + w - 8, y + 30, 4, 2, OUT);
  const cx = x + w / 2;
  // monitor: 2-px stand shadow, then a diagonal glare line across the screen
  px(ctx, cx - 6, y + 16, 12, 2, "rgba(40,24,80,0.2)");
  px(ctx, cx - 12, y, 24, 18, OUT);
  px(ctx, cx - 10, y + 2, 20, 14, "#404a68");
  px(ctx, cx - 8, y + 4, 16, 10, "#7ad6f0");
  px(ctx, cx - 8, y + 4, 16, 2, "#c8f4ff");
  px(ctx, cx - 8, y + 6, 2, 4, "#c8f4ff");
  for (let i = 0; i < 3; i++) px(ctx, cx + 6 - i * 4, y + 5 + i * 3, 2, 2, "#c8f4ff");
  px(ctx, cx - 2, y + 16, 4, 4, "#404a68");
  // keyboard and mouse: key grid with 1-px gaps
  px(ctx, cx - 10, y + 20, 20, 6, OUT);
  px(ctx, cx - 8, y + 20, 16, 4, "#f0f0f6");
  for (let ky = 0; ky < 2; ky++)
    for (let kx = 0; kx < 5; kx++) px(ctx, cx - 7 + kx * 3, y + 21 + ky * 2, 2, 1, "#c4c8d4");
  px(ctx, cx + 12, y + 20, 6, 6, OUT);
  px(ctx, cx + 14, y + 20, 2, 4, "#f0f0f6");
}
function chair(ctx: Ctx, x: number, y: number) {
  px(ctx, x + 8, y + 26, 16, 4, "rgba(40,24,80,0.2)");
  px(ctx, x + 8, y + 2, 16, 14, OUT);
  px(ctx, x + 10, y + 4, 12, 10, "#4a5f9c");
  px(ctx, x + 10, y + 4, 12, 2, "#7088c4");
  px(ctx, x + 10, y + 6, 2, 8, "#7088c4"); // backrest highlight down the lit left edge
  px(ctx, x + 6, y + 16, 20, 8, OUT);
  px(ctx, x + 8, y + 18, 16, 4, "#5e76b4");
  px(ctx, x + 8, y + 21, 16, 1, dark("#5e76b4", 0.24)); // cushion shade line
  px(ctx, x + 14, y + 24, 4, 4, OUT);
  px(ctx, x + 8, y + 28, 6, 2, OUT);
  px(ctx, x + 18, y + 28, 6, 2, OUT);
}
function plant(ctx: Ctx, x: number, y: number) {
  px(ctx, x + 6, y + 28, 20, 4, "rgba(40,24,80,0.22)");
  // leaves at 2x: blob()'s built-in outline is 1 art px, so ring each leaf to 2 px by hand
  const leaf = (cx: number, cy: number, rx: number, ry: number, c: string) => {
    blob(ctx, cx, cy, rx + 2, ry + 2, OUT, null);
    blob(ctx, cx, cy, rx, ry, c, null);
  };
  leaf(x + 16, y + 11, 11, 9, "#3f9c56");
  leaf(x + 10, y + 16, 6, 5, "#2e8148");
  leaf(x + 22, y + 14, 6, 5, "#5cbc6c");
  px(ctx, x + 12, y + 6, 4, 2, "#9ce29a");
  px(ctx, x + 20, y + 10, 2, 2, "#9ce29a");
  // 1-px leaf veins
  px(ctx, x + 16, y + 5, 1, 10, dark("#3f9c56", 0.3));
  px(ctx, x + 10, y + 13, 1, 5, dark("#2e8148", 0.3));
  px(ctx, x + 22, y + 11, 1, 5, dark("#5cbc6c", 0.3));
  px(ctx, x + 8, y + 20, 16, 12, OUT);
  px(ctx, x + 10, y + 22, 12, 8, "#c8683c");
  px(ctx, x + 8, y + 20, 16, 4, "#a8502c");
  px(ctx, x + 10, y + 20, 12, 2, "#e48c5a"); // pot rim highlight
  px(ctx, x + 10, y + 22, 2, 8, "#dc7c4c");
}
function couch(ctx: Ctx, x: number, y: number, w: number) {
  // blue bench with yellow seat cushions
  px(ctx, x + 2, y + 28, w - 4, 4, "rgba(40,24,80,0.22)");
  px(ctx, x, y + 2, w, 14, OUT);
  px(ctx, x + 2, y + 4, w - 4, 10, "#4a78d0");
  px(ctx, x + 2, y + 4, w - 4, 2, "#8ab0f4");
  px(ctx, x + 2, y + 12, w - 4, 2, "#3058a8");
  px(ctx, x + 6, y + 14, w - 12, 14, OUT);
  px(ctx, x + 8, y + 16, w - 16, 10, "#f4cc48");
  px(ctx, x + 8, y + 16, w - 16, 2, "#fff09a");
  px(ctx, x + 8, y + 24, w - 16, 2, "#c89c28");
  for (let sx = 32; sx < w - 8; sx += 32) px(ctx, x + sx, y + 16, 2, 10, "#c89c28");
  // seat cushion stitch dots (deterministic layout, clipped to the last cushion)
  for (let sx = 8; sx < w - 8; sx += 32) {
    px(ctx, x + sx + 8, y + 20, 2, 2, "#c89c28");
    if (sx + 20 < w - 12) px(ctx, x + sx + 20, y + 20, 2, 2, "#c89c28");
  }
  px(ctx, x, y + 8, 8, 22, OUT);
  px(ctx, x + 2, y + 10, 4, 18, "#3a68c0");
  px(ctx, x + 2, y + 10, 4, 2, "#8ab0f4");
  px(ctx, x + 4, y + 12, 2, 16, dark("#3a68c0", 0.25)); // armrest inner shade
  px(ctx, x + w - 8, y + 8, 8, 22, OUT);
  px(ctx, x + w - 6, y + 10, 4, 18, "#3058a8");
  px(ctx, x + w - 6, y + 10, 4, 2, "#8ab0f4");
  px(ctx, x + w - 6, y + 12, 2, 16, dark("#3058a8", 0.25)); // armrest inner shade
}
function table(ctx: Ctx, x: number, y: number, w: number, h: number) {
  px(ctx, x + 4, y + h - 6, w - 8, 6, "rgba(40,24,80,0.22)");
  slab(ctx, x, y + 4, w, h - 8, "#d8a86c", 8);
  // a few things on top so meeting rooms feel used
  for (let i = 0; i < Math.floor(w / 32); i++) {
    const px0 = x + 10 + i * 28 + Math.floor(hash(x, i, 7) * 6);
    const py0 = y + 14 + Math.floor(hash(y, i, 8) * (h - 36)); // spread items over the table's depth
    if (h >= 48) {
      px(ctx, px0 + 2, py0 + 8, 8, 2, "rgba(40,24,80,0.2)"); // small shadow under each item
      px(ctx, px0, py0, 12, 8, OUT);
      px(ctx, px0 + 2, py0 + 2, 8, 4, i % 2 ? "#f4f4f8" : "#8ad4ee");
    }
  }
}
function reception(ctx: Ctx, x: number, y: number, w: number) {
  px(ctx, x + 4, y + 28, w - 8, 4, "rgba(40,24,80,0.22)");
  px(ctx, x, y + 2, w, 26, OUT);
  px(ctx, x + 2, y + 6, w - 4, 10, "#fff6dc"); // cream top
  px(ctx, x + 2, y + 6, w - 4, 2, "#ffffff");
  px(ctx, x + 2, y + 14, w - 4, 2, "#d8c8a0");
  px(ctx, x + 2, y + 16, w - 4, 12, "#e8603c"); // coral front
  px(ctx, x + 2, y + 16, w - 4, 2, "#f89070");
  px(ctx, x + 2, y + 26, w - 4, 2, "#b8402a");
  // vertical panel rhythm: doubled stripe steps
  for (let sx = 32; sx < w - 2; sx += 32) {
    px(ctx, x + sx, y + 18, 2, 8, "#b8402a");
    px(ctx, x + sx + 2, y + 18, 2, 8, "#f47c58");
  }
  // bell and monitor
  px(ctx, x + w / 2 - 6, y + 2, 12, 6, OUT);
  px(ctx, x + w / 2 - 4, y + 2, 8, 4, "#ffc84a");
  px(ctx, x + w / 2 - 4, y + 2, 2, 2, "#fff0a0"); // bell highlight dot
  px(ctx, x + w - 44, y - 2, 20, 14, OUT);
  px(ctx, x + w - 42, y, 16, 10, "#7ad6f0");
  px(ctx, x + w - 42, y, 16, 2, "#c8f4ff");
}
function bookshelf(ctx: Ctx, x: number, y: number, w: number) {
  px(ctx, x, y, w, 32, OUT);
  px(ctx, x + 2, y + 2, w - 4, 28, "#4e3220");
  const books = ["#e05a50", "#4a86d8", "#f0c84a", "#58b868", "#8a62cc", "#f09a3a", "#e8e4d8"];
  for (let row = 0; row < 2; row++) {
    let bx = x + 4;
    const base = y + 14 + row * 14;
    let i = 0;
    while (bx < x + w - 6) {
      const bw = 4 + Math.floor(hash(bx, row, 5) * 3);
      const bh = 8 + Math.floor(hash(bx, row, 6) * 5);
      if (hash(bx, row, 9) > 0.08) {
        const c = books[(i + row * 3) % books.length];
        const off = hash(bx, row, 11) < 0.2 ? 1 : 0; // some books lean a pixel
        px(ctx, bx + off, base - bh, bw, bh, c);
        if (off) px(ctx, bx, base - bh + 2, bw, bh - 2, c);
        px(ctx, bx + off, base - bh, bw, 1, light(c, 0.45)); // 1-px spine top highlight
        px(ctx, bx + off, base - bh, 1, bh, light(c, 0.28)); // lit left edge
      }
      bx += bw;
      i++;
    }
    px(ctx, x + 2, base, w - 4, 2, "#8e5c36");
  }
  px(ctx, x + 2, y + 2, w - 4, 2, "#7a5232");
}
function coffee(ctx: Ctx, x: number, y: number) {
  px(ctx, x + 6, y + 28, 20, 4, "rgba(40,24,80,0.22)");
  px(ctx, x + 6, y, 20, 30, OUT);
  px(ctx, x + 8, y + 2, 16, 26, "#8c94ac");
  px(ctx, x + 8, y + 2, 16, 4, "#b4bcd0");
  px(ctx, x + 10, y + 6, 12, 6, "#1e2a3c");
  px(ctx, x + 18, y + 8, 2, 2, "#58e070");
  px(ctx, x + 12, y + 14, 8, 6, OUT);
  px(ctx, x + 12, y + 20, 8, 6, "#f6f2e6");
  px(ctx, x + 12, y + 20, 8, 2, "#c8c4b6");
  px(ctx, x + 22, y + 6, 2, 2, "#e85a50");
  // steam wisps above the vent: two pixels, staggered, deterministic via hash
  const sx = x + 8 + Math.floor(hash(x, 0, 21) * 8);
  px(ctx, sx, y - 2, 2, 2, "rgba(240,248,255,0.5)");
  px(ctx, sx + 2, y - 6, 2, 2, "rgba(240,248,255,0.32)");
}
function whiteboard(ctx: Ctx, x: number, y: number, w: number) {
  px(ctx, x + 2, y + 2, w - 4, 26, OUT);
  px(ctx, x + 4, y + 4, w - 8, 20, "#f6f8fc");
  px(ctx, x + 4, y + 22, w - 8, 2, "#d6dae6");
  const cols = ["#e05a50", "#4a86d8", "#58b868"];
  for (let i = 0; i < 4; i++) {
    const lw = 16 + Math.floor(hash(x, i, 11) * (w - 44));
    const ly = y + 6 + i * 4;
    // marker strokes: the bottom row is inset one pixel, so both ends read as rounded
    px(ctx, x + 8, ly, lw, 1, cols[i % 3]);
    px(ctx, x + 9, ly + 1, lw - 2, 1, cols[i % 3]);
  }
  // sticky note pinned by one magnet
  px(ctx, x + w - 18, y + 8, 8, 8, "#f2b84a");
  px(ctx, x + w - 16, y + 6, 2, 2, "#e05a50");
  px(ctx, x + w - 16, y + 6, 1, 1, "#ff9a8a");
  px(ctx, x + 2, y + 28, w - 4, 2, "#9aa0b4");
}
function lamp(ctx: Ctx, x: number, y: number) {
  // glow: two alpha rings (0.16 inner, 0.08 outer) instead of one
  px(ctx, x + 2, y - 2, 28, 22, "rgba(255,226,122,0.08)");
  px(ctx, x + 6, y + 2, 20, 14, "rgba(255,226,122,0.16)");
  px(ctx, x + 8, y + 4, 16, 10, OUT);
  px(ctx, x + 10, y + 6, 12, 6, "#ffe27a");
  px(ctx, x + 10, y + 6, 12, 2, "#fff4b8");
  px(ctx, x + 14, y + 14, 4, 14, OUT);
  px(ctx, x + 10, y + 28, 12, 4, OUT);
  px(ctx, x + 12, y + 28, 8, 2, "#6a6f88");
}
function rug(ctx: Ctx, x: number, y: number, w: number, h: number) {
  // green rug with a dotted border band and a scattered-dot field
  px(ctx, x, y, w, h, "#1e4a30");
  px(ctx, x + 2, y + 2, w - 4, h - 4, "#3c8c58");
  px(ctx, x + 4, y + 4, w - 8, h - 8, "#78c886");
  px(ctx, x + 8, y + 8, w - 16, h - 16, "#4aa068");
  // border band dots double-step
  for (let xx = 8; xx < w - 8; xx += 8) {
    px(ctx, x + xx, y + 6, 2, 2, "#3c8c58");
    px(ctx, x + xx, y + h - 8, 2, 2, "#3c8c58");
  }
  for (let yy = 8; yy < h - 8; yy += 8) {
    px(ctx, x + 6, y + yy, 2, 2, "#3c8c58");
    px(ctx, x + w - 8, y + yy, 2, 2, "#3c8c58");
  }
  // field dots at 2-px pens
  for (let yy = 14; yy < h - 14; yy += 8)
    for (let xx = 14 + ((yy / 8) % 2) * 4; xx < w - 14; xx += 8) px(ctx, x + xx, y + yy, 2, 2, "#8ad894");
}

const DIMS: Record<string, [number, number]> = {
  desk: [2, 1], chair: [1, 1], plant: [1, 1], couch: [3, 1], table: [3, 2], reception_desk: [6, 1],
  bookshelf: [2, 1], coffee: [1, 1], whiteboard: [3, 1], rug: [4, 3], lamp: [1, 1],
  note: [1, 1], image: [1, 1], embed: [2, 1], portal: [1, 1], spotlight: [1, 1],
};
export function propRect(p: Prop) {
  const d = DIMS[p.t] ?? [1, 1];
  return { x: p.x * TP, y: p.y * TP, w: (p.w ?? d[0]) * TP, h: (p.h ?? d[1]) * TP };
}
function drawProp(ctx: Ctx, p: Prop) {
  const { x, y, w, h } = propRect(p);
  switch (p.t) {
    case "rug": return rug(ctx, x, y, w, h);
    case "desk": return desk(ctx, x, y, w);
    case "chair": return chair(ctx, x, y);
    case "plant": return plant(ctx, x, y);
    case "couch": return couch(ctx, x, y, w);
    case "table": return table(ctx, x, y, w, h);
    case "reception_desk": return reception(ctx, x, y, w);
    case "bookshelf": return bookshelf(ctx, x, y, w);
    case "coffee": return coffee(ctx, x, y);
    case "whiteboard": return whiteboard(ctx, x, y, w);
    case "lamp": return lamp(ctx, x, y);
    case "note":
      px(ctx, x + 6, y + 2, 20, 28, OUT);
      px(ctx, x + 8, y + 4, 16, 20, "#fff4d0");
      px(ctx, x + 8, y + 22, 16, 2, "#e8dcb0"); // shade row along the paper's bottom edge
      for (let row = 8; row < 22; row += 6) px(ctx, x + 10, y + row, 12, 2, "#847754");
      return;
    case "image":
    case "embed":
      px(ctx, x + 2, y + 2, w - 4, 24, OUT);
      px(ctx, x + 4, y + 4, w - 8, 18, "#78c8dc");
      px(ctx, x + 4, y + 20, w - 8, 2, dark("#78c8dc", 0.18)); // water shade row at the horizon
      px(ctx, x + 8, y + 10, w - 16, 10, "#297854");
      px(ctx, x + 8, y + 6, 6, 4, "#fff4b0");
      px(ctx, x + w / 2 - 2, y + 26, 4, 4, OUT);
      return;
    case "portal":
      for (let ring = 0; ring < 3; ring++) {
        const inset = 2 + ring * 4;
        px(ctx, x + inset, y + inset, 32 - inset * 2, 32 - inset * 2, [OUT, "#8860c8", "#92e8e0"][ring]);
      }
      px(ctx, x + 10, y + 20, 12, 2, dark("#92e8e0", 0.22)); // shade row at the inner ring's base
      return;
    case "spotlight":
      px(ctx, x + 2, y + 4, 28, 24, OUT);
      px(ctx, x + 4, y + 6, 24, 20, "#ffdb66");
      px(ctx, x + 4, y + 24, 24, 2, dark("#ffdb66", 0.22)); // shade row at the base
      px(ctx, x + 14, y + 8, 4, 10, "#785028");
      px(ctx, x + 8, y + 14, 16, 4, "#785028");
      px(ctx, x + 12, y + 18, 8, 4, "#785028");
      return;
  }
}

// ---------- whole map ----------
export function bakeMapCanvas(map: MapData): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = map.w * TP;
  canvas.height = map.h * TP;
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = false;

  const isWall = (x: number, y: number) => x < 0 || y < 0 || x >= map.w || y >= map.h || map.walls[y][x] === "#";
  const areaAt = new Int16Array(map.w * map.h).fill(-1);
  for (let pass = 0; pass < 2; pass++)
    map.areas.forEach((a, i) => {
      if ((a.kind === "room") !== (pass === 1)) return;
      for (let y = a.y; y < a.y + a.h; y++) for (let x = a.x; x < a.x + a.w; x++) areaAt[y * map.w + x] = i;
    });
  const areaOf = (x: number, y: number) => (x < 0 || y < 0 || x >= map.w || y >= map.h ? -2 : areaAt[y * map.w + x]);
  const floorOf = (x: number, y: number) => {
    const i = areaAt[y * map.w + x];
    return FLOORS[i >= 0 ? map.areas[i].floor : "tile_gray"] ?? FLOORS.tile_gray;
  };

  // 1. floors
  for (let ty = 0; ty < map.h; ty++) for (let tx = 0; tx < map.w; tx++) if (!isWall(tx, ty)) floorTile(ctx, floorOf(tx, ty), tx, ty);
  // 2. carpet edges where a carpet meets another area, plus contact shadow under wall faces
  for (let ty = 0; ty < map.h; ty++)
    for (let tx = 0; tx < map.w; tx++) {
      if (isWall(tx, ty)) continue;
      const f = floorOf(tx, ty);
      const x = tx * TP, y = ty * TP, me = areaOf(tx, ty);
      if (f.kind === "carpet") {
        const edge = (nx: number, ny: number) => !isWall(nx, ny) && areaOf(nx, ny) !== me;
        if (edge(tx - 1, ty)) {
          px(ctx, x, y, 4, TP, f.edge);
          for (let yy = 2; yy < TP; yy += 8) px(ctx, x + 4, y + yy, 2, 2, light(f.edge, 0.5));
        }
        if (edge(tx + 1, ty)) {
          px(ctx, x + TP - 4, y, 4, TP, f.edge);
          for (let yy = 2; yy < TP; yy += 8) px(ctx, x + TP - 6, y + yy, 2, 2, light(f.edge, 0.5));
        }
        if (edge(tx, ty - 1)) {
          px(ctx, x, y, TP, 4, f.edge);
          for (let xx = 2; xx < TP; xx += 8) px(ctx, x + xx, y + 4, 2, 2, light(f.edge, 0.5));
        }
        if (edge(tx, ty + 1)) {
          px(ctx, x, y + TP - 4, TP, 4, f.edge);
          for (let xx = 2; xx < TP; xx += 8) px(ctx, x + xx, y + TP - 6, 2, 2, light(f.edge, 0.5));
        }
      }
      if (isWall(tx, ty - 1)) {
        px(ctx, x, y, TP, 6, "rgba(40,24,90,0.24)");
        px(ctx, x, y + 6, TP, 4, "rgba(40,24,90,0.10)");
      }
      if (isWall(tx - 1, ty)) px(ctx, x, y, 4, TP, "rgba(40,24,90,0.14)");
      // doorway threshold: an open tile squeezed between walls gets a doormat. The walls on both sides
      // must run on past the gap (a door frame), so a narrow corridor between two walls gets none.
      const scan = (dx: number, dy: number) => {
        for (let k = 1; k <= 2; k++) if (isWall(tx + dx * k, ty + dy * k)) return isWall(tx + dx * (k + 1), ty + dy * (k + 1));
        return false;
      };
      if ((scan(-1, 0) && scan(1, 0)) || (scan(0, -1) && scan(0, 1))) {
        px(ctx, x + 2, y + 6, TP - 4, TP - 12, "#7c3040");
        px(ctx, x + 4, y + 8, TP - 8, TP - 16, "#b8505c");
        px(ctx, x + 4, y + 8, TP - 8, 2, "#d87880");
        px(ctx, x + 8, y + 12, TP - 16, 2, "#e8b0b0");
      }
    }
  // 3. floor decor, then walls, then furniture (back to front)
  const props = [...map.props].sort((a, b) => a.y + (propRect(a).h / TP) - (b.y + propRect(b).h / TP));
  for (const p of props) if (p.t === "rug") drawProp(ctx, p);
  for (let ty = 0; ty < map.h; ty++)
    for (let tx = 0; tx < map.w; tx++)
      if (isWall(tx, ty)) wallTile(ctx, tx, ty, isWall, isWall(tx, ty + 1) || ty + 1 >= map.h ? WALL.cap : floorOf(tx, ty + 1).trim);
  for (let ty = 0; ty < map.h; ty++)
    for (let tx = 0; tx < map.w; tx++) {
      if (!isWall(tx, ty) || isWall(tx, ty + 1) || ty + 1 >= map.h) continue; // only visible wall faces
      if (ty === 0 && tx % 8 === 3) windowDeco(ctx, tx, ty);
      else if (ty > 0 && tx % 6 === 2 && hash(tx, ty, 60) < 0.7) posterDeco(ctx, tx, ty);
    }
  for (const p of props) if (p.t !== "rug") drawProp(ctx, p);
  return canvas;
}
