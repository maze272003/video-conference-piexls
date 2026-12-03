import { blob, dark, light, mix, px, rgb, type Ctx } from "./pixel";

// Companion pets: small 3/4-view critters that trot after their owner. Drawn by code, like
// everything else; nothing is traced or extracted from any game.
// Content is 28 x 28 px inside a 32 x 32 cell (2 px outline margin), painted at ART = 2:
// twice the pixel density of the world grid. Rows: down, left, right, up;
// columns: idle, step A, step B.
export const PET_W = 32;
export const PET_H = 32;
export const PET_FEET_Y = 28;

export const PET_KINDS = ["none", "cat", "dog", "bunny", "fox", "chick", "slime", "owl", "axolotl", "penguin", "hamster", "corgi", "dragon", "raccoon", "monkey", "shark", "hedgehog", "redpanda", "frog", "bat", "bear", "tiger", "squirrel", "sheep", "pig", "wolf", "deer", "cow", "turtle", "bee", "ghost", "crab", "robot"] as const;
export type PetKind = (typeof PET_KINDS)[number];

const EYE = "#241c34";
const SHADOW = "rgba(40,24,90,0.30)";

type R = (x: number, y: number, w: number, h: number, c: string) => void;

interface Quad {
  body: string;
  belly: string;
  accent: string; // ears / spots
  inner: string; // inner ear
  nose: string;
  ear: "point" | "flop" | "long";
  tail: "long" | "short" | "puff" | "bushy";
  muzzle: boolean;
}

const QUADS: Record<string, Quad> = {
  cat: { body: "#e8964a", belly: "#f8e2c4", accent: "#c26a2c", inner: "#f4a0a8", nose: "#e86878", ear: "point", tail: "long", muzzle: false },
  dog: { body: "#c99560", belly: "#f2dfc2", accent: "#7a4f30", inner: "#7a4f30", nose: "#2e2238", ear: "flop", tail: "short", muzzle: true },
  bunny: { body: "#f1eef8", belly: "#ffffff", accent: "#d8d2e8", inner: "#f6a8b8", nose: "#f0889c", ear: "long", tail: "puff", muzzle: false },
  fox: { body: "#e66a2a", belly: "#fff4e4", accent: "#4a2c2a", inner: "#4a2c2a", nose: "#2e2238", ear: "point", tail: "bushy", muzzle: true },
  // New quad-based pets
  corgi: { body: "#d4a574", belly: "#fff4e8", accent: "#8b5a2b", inner: "#8b5a2b", nose: "#2e2238", ear: "point", tail: "short", muzzle: true },
  raccoon: { body: "#8a8a9a", belly: "#e8e8f0", accent: "#2e2238", inner: "#e8a8b8", nose: "#2e2238", ear: "point", tail: "bushy", muzzle: true },
  redpanda: { body: "#c86a3a", belly: "#f8e8d8", accent: "#8a4a2a", inner: "#ffffff", nose: "#2e2238", ear: "point", tail: "bushy", muzzle: false },
  hedgehog: { body: "#b89060", belly: "#f0e0c8", accent: "#5a4030", inner: "#5a4030", nose: "#2e2238", ear: "point", tail: "short", muzzle: true },
  monkey: { body: "#a88868", belly: "#f0e0c8", accent: "#7a5a3a", inner: "#f4a0a8", nose: "#2e2238", ear: "point", tail: "long", muzzle: true },
  // More quad-based pets
  bear: { body: "#8a5a3a", belly: "#d4a878", accent: "#5a3a20", inner: "#5a3a20", nose: "#2e2238", ear: "point", tail: "short", muzzle: true },
  tiger: { body: "#e8883a", belly: "#f8e8c8", accent: "#2e2238", inner: "#f4a0a8", nose: "#e86878", ear: "point", tail: "long", muzzle: true },
  squirrel: { body: "#c8763a", belly: "#f8e8d0", accent: "#8a4a1a", inner: "#f4a0a8", nose: "#2e2238", ear: "point", tail: "bushy", muzzle: false },
  sheep: { body: "#f0eee8", belly: "#ffffff", accent: "#d8d4c8", inner: "#f4a0a8", nose: "#e86878", ear: "flop", tail: "puff", muzzle: false },
  pig: { body: "#f4a8b8", belly: "#ffd0d8", accent: "#e88898", inner: "#e88898", nose: "#e86878", ear: "flop", tail: "short", muzzle: true },
  wolf: { body: "#7a8a9a", belly: "#d8e0e8", accent: "#4a5a6a", inner: "#4a5a6a", nose: "#2e2238", ear: "point", tail: "bushy", muzzle: true },
  deer: { body: "#c89660", belly: "#f8e8d0", accent: "#8a5a30", inner: "#8a5a30", nose: "#2e2238", ear: "point", tail: "short", muzzle: true },
  cow: { body: "#f0eee8", belly: "#ffffff", accent: "#3a3a4a", inner: "#f4a0a8", nose: "#e88898", ear: "flop", tail: "short", muzzle: true },
};

function legs(r: R, q: Quad, xs: number[], frame: number) {
  const c = dark(q.body, 0.18);
  xs.forEach((x, i) => {
    const up = (frame === 1 && i % 2 === 0) || (frame === 2 && i % 2 === 1);
    r(x * 2, 22, 4, up ? 2 : 4, i < 2 ? q.body : c);
  });
}

function quadFront(r: R, q: Quad, frame: number, back: boolean) {
  const bob = 0;
  r(6, 26, 16, 2, SHADOW);
  legs(r, q, [4, 8], frame);
  // body
  r(6, 16 + bob, 16, 8, q.body);
  r(6, 22 + bob, 16, 2, dark(q.body, 0.2));
  if (!back) r(10, 18 + bob, 8, 4, q.belly);
  // tail
  if (back) {
    switch (q.tail) {
      case "long": r(12, 18, 4, 6, q.body); r(12, 14, 2, 4, q.body); r(13, 14, 1, 3, light(q.body, 0.25)); break;
      case "short": r(12, 20, 4, 4, q.body); r(13, 21, 1, 2, light(q.body, 0.25)); break;
      case "puff": r(10, 18, 8, 6, "#ffffff"); r(12, 18, 4, 2, light("#ffffff")); break;
      case "bushy": r(10, 16, 8, 8, q.body); r(10, 22, 8, 2, q.belly); r(12, 17, 2, 5, light(q.body, 0.18)); break;
    }
  } else if (q.tail === "long") { r(22, 12, 2, 8, q.body); r(23, 16, 1, 3, light(q.body, 0.25)); }
  else if (q.tail === "bushy") { r(22, 14, 4, 6, q.body); r(24, 14, 2, 2, q.belly); }
  // ears (behind the head)
  switch (q.ear) {
    case "point":
      r(4, 2, 6, 6, q.body); r(18, 2, 6, 6, q.body);
      r(4, 0, 4, 2, q.body); r(20, 0, 4, 2, q.body);
      if (!back) { r(6, 4, 2, 2, q.inner); r(20, 4, 2, 2, q.inner); }
      break;
    case "long": // bunny ears start at content y=0 so the 2px rim above them survives
      r(6, 0, 4, 10, q.body); r(18, 0, 4, 10, q.body);
      if (!back) { r(8, 2, 2, 6, q.inner); r(18, 2, 2, 6, q.inner); }
      break;
    case "flop":
      break;
  }
  // head
  r(6, 6, 16, 2, q.body);
  r(4, 8, 20, 8, q.body);
  r(6, 16, 16, 2, dark(q.body, 0.12));
  r(6, 8, 6, 2, light(q.body, 0.22));
  if (q.ear === "flop") {
    r(2, 8, 4, 8, q.accent); r(22, 8, 4, 8, q.accent);
    r(2, 10, 2, 5, light(q.accent, 0.2)); r(24, 10, 2, 5, light(q.accent, 0.2)); // inner-ear light on the visible edge
  }
  if (back) return;
  if (q.muzzle) { r(10, 12, 8, 4, q.belly); r(12, 14, 4, 1, dark(q.belly, 0.18)); } // shade line under the nose
  r(8, 10, 2, 4, EYE);
  r(18, 10, 2, 4, EYE);
  r(9, 11, 1, 1, "#ffffff"); // eye highlights
  r(19, 11, 1, 1, "#ffffff");
  r(12, 12, 4, 2, q.nose);
  r(6, 14, 2, 2, mix(q.body, "#ff7c86", 0.45));
  r(20, 14, 2, 2, mix(q.body, "#ff7c86", 0.45));
}

function quadSide(r: R, q: Quad, frame: number) {
  r(4, 26, 20, 2, SHADOW);
  // tail (behind the body)
  switch (q.tail) {
    case "long": r(24, 8, 2, 10, q.body); r(22, 16, 4, 2, q.body); r(25, 9, 1, 8, light(q.body, 0.22)); break;
    case "short": r(24, 12, 4, 4, q.body); r(25, 13, 1, 2, light(q.body, 0.22)); break;
    case "puff": r(22, 14, 6, 6, "#ffffff"); r(23, 14, 2, 2, light("#ffffff")); break;
    case "bushy": r(22, 10, 6, 10, q.body); r(24, 18, 4, 2, q.belly); r(26, 10, 2, 2, q.belly); r(24, 11, 1, 7, light(q.body, 0.15)); break;
  }
  // legs: front pair and back pair swing in opposite phase
  const f = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(8 + f, 22, 4, 4, q.body);
  r(18 - f, 22, 4, 4, dark(q.body, 0.18));
  // body
  r(8, 14, 16, 8, q.body);
  r(8, 20, 16, 2, dark(q.body, 0.2));
  r(10, 18, 10, 2, q.belly);
  r(10, 14, 10, 2, light(q.body, 0.2));
  // ears
  if (q.ear === "point") { r(6, 0, 6, 6, q.body); r(8, 2, 2, 2, q.inner); }
  if (q.ear === "long") { r(8, 0, 4, 8, q.body); r(8, 2, 2, 4, q.inner); }
  // head (facing left)
  r(2, 4, 12, 2, q.body);
  r(0, 6, 14, 8, q.body);
  r(2, 14, 12, 2, dark(q.body, 0.12));
  r(4, 6, 6, 2, light(q.body, 0.22));
  if (q.ear === "flop") { r(8, 6, 4, 8, q.accent); r(9, 8, 2, 4, light(q.accent, 0.2)); }
  // muzzle at the head's left edge (x=0) so the 2px rim outside the profile survives
  if (q.muzzle) { r(0, 10, 6, 4, q.belly); r(0, 10, 2, 2, q.nose); r(0, 12, 6, 1, dark(q.belly, 0.15)); }
  else r(0, 10, 2, 2, q.nose);
  r(4, 8, 2, 4, EYE);
  r(5, 9, 1, 1, "#ffffff"); // eye highlight
}

function chick(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#ffd84a", wing = "#f2b52e", beak = "#f08a2c";
  const hop = frame === 1 ? -2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(10, 22, 2, 4, beak); r(16, 22, 2, 4, beak);
  if (frame === 2) r(16, 24, 4, 2, beak); else r(8, 24, 4, 2, beak);
  blob(ctx, ox + 2 + 14, oy + 2 + 15 + hop, 10, 9, body, null);
  r(10, 6 + hop, 8, 2, light(body, 0.3));
  r(12, 4 + hop, 4, 2, body); // tuft
  if (dir === 3) { r(6, 14 + hop, 4, 6, wing); r(18, 14 + hop, 4, 6, wing); return; }
  if (dir === 1) {
    r(14, 14 + hop, 6, 6, wing);
    r(8, 12 + hop, 2, 4, EYE);
    r(9, 13 + hop, 1, 1, "#ffffff"); // eye highlight
    r(2, 14 + hop, 4, 2, beak);
    return;
  }
  r(4, 16 + hop, 4, 4, wing); r(20, 16 + hop, 4, 4, wing);
  r(10, 12 + hop, 2, 4, EYE); r(16, 12 + hop, 2, 4, EYE);
  r(11, 13 + hop, 1, 1, "#ffffff"); r(17, 13 + hop, 1, 1, "#ffffff"); // eye highlights
  r(12, 16 + hop, 4, 2, beak);
  r(12, 18 + hop, 4, 1, dark(beak, 0.3)); // lower mandible shade
}

function slime(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#3fc9a6";
  const squish = frame === 1 ? 1 : frame === 2 ? -1 : 0; // wider + shorter, then taller
  const rx = 12 + squish * 1.2, ry = 9 - squish * 1.6;
  r(4, 26, 20, 2, SHADOW);
  blob(ctx, ox + 2 + 14, oy + 2 + 25 - ry, rx, ry, body, null);
  r(Math.round(14 - rx), 24, Math.round(rx * 2), 2, dark(body, 0.25));
  const top = Math.round(25 - ry * 2) + 2;
  r(8, top + 2, 4, 2, light(body, 0.6));
  r(8, top + 4, 2, 2, light(body, 0.45));
  if (dir === 3) return;
  const ey = Math.round(25 - ry) - 2;
  if (dir === 1) { r(6, ey, 2, 4, EYE); r(12, ey, 2, 4, EYE); r(7, ey + 1, 1, 1, "#ffffff"); return; }
  r(10, ey, 2, 4, EYE); r(18, ey, 2, 4, EYE);
  r(11, ey + 1, 1, 1, "#ffffff"); r(19, ey + 1, 1, 1, "#ffffff"); // eye highlights
  r(12, ey + 4, 6, 2, dark(body, 0.45));
}

function owl(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#8c6a4e", belly = "#e8d4b0", feet = "#f0b040";
  const hop = frame === 1 ? -2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(10, 24, 2, 2, feet); r(16, 24, 2, 2, feet);
  blob(ctx, ox + 2 + 14, oy + 2 + 15 + hop, 10, 10, body, null);
  r(6, 4 + hop, 4, 4, body); r(18, 4 + hop, 4, 4, body); // tufts
  if (dir === 3) { r(8, 14 + hop, 12, 2, dark(body, 0.2)); r(10, 18 + hop, 8, 2, dark(body, 0.2)); return; }
  if (dir === 1) {
    r(4, 10 + hop, 6, 6, "#ffffff"); r(4, 12 + hop, 2, 2, EYE);
    r(5, 12 + hop, 1, 1, "#ffffff"); // eye highlight
    r(2, 16 + hop, 2, 2, feet);
    r(14, 14 + hop, 8, 8, dark(body, 0.18));
    return;
  }
  r(10, 18 + hop, 8, 6, belly);
  r(6, 10 + hop, 6, 6, "#ffffff"); r(16, 10 + hop, 6, 6, "#ffffff");
  r(8, 12 + hop, 2, 2, EYE); r(18, 12 + hop, 2, 2, EYE);
  r(9, 12 + hop, 1, 1, "#ffffff"); r(19, 12 + hop, 1, 1, "#ffffff"); // eye highlights
  r(12, 16 + hop, 4, 2, feet);
  r(12, 18 + hop, 4, 1, dark(feet, 0.35)); // beak shade
}

function axolotl(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#f7a8c4", gill = "#e8507e", belly = "#ffd6e4";
  const f = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(4, 26, 20, 2, SHADOW);
  if (dir === 1) {
    r(8 + f, 22, 4, 4, body); r(18 - f, 22, 4, 4, dark(body, 0.15));
    r(20, 16, 8, 4, body); r(26, 14, 2, 4, gill); // tail
    r(22, 17, 2, 2, light(body, 0.25)); // tail highlight
    blob(ctx, ox + 2 + 15, oy + 2 + 18, 9, 5, body, null);
    blob(ctx, ox + 2 + 8, oy + 2 + 11, 8, 7, body, null);
    r(8, 2, 2, 4, gill); r(12, 4, 2, 4, gill); r(14, 8, 4, 2, gill);
    r(4, 10, 2, 2, EYE); r(5, 10, 1, 1, "#ffffff"); // eye highlight
    r(0, 14, 4, 2, dark(body, 0.35));
    return;
  }
  r(8, 22, 4, frame === 1 ? 2 : 4, body); r(16, 22, 4, frame === 2 ? 2 : 4, body);
  blob(ctx, ox + 2 + 14, oy + 2 + 19, 8, 5, body, null);
  if (dir === 3) r(12, 22, 4, 4, body);
  // gills: three fronds a side
  r(0, 6, 4, 2, gill); r(0, 10, 4, 2, gill); r(2, 14, 4, 2, gill);
  r(24, 6, 4, 2, gill); r(24, 10, 4, 2, gill); r(22, 14, 4, 2, gill);
  blob(ctx, ox + 2 + 14, oy + 2 + 11, 10, 7, body, null);
  r(8, 6, 6, 2, light(body, 0.3));
  if (dir === 3) return;
  r(10, 18, 8, 4, belly);
  r(8, 10, 2, 4, EYE); r(18, 10, 2, 4, EYE);
  r(9, 11, 1, 1, "#ffffff"); r(19, 11, 1, 1, "#ffffff"); // eye highlights
  r(12, 14, 4, 2, dark(body, 0.4));
}

function penguin(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#2e2238", belly = "#ffffff", beak = "#f0a030", feet = "#f0a030";
  const bob = frame === 1 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(10, 22 + bob, 2, 4, feet); r(16, 22 + bob, 2, 4, feet);
  // body
  blob(ctx, ox + 2 + 14, oy + 2 + 16 + bob, 10, 10, body, null);
  // belly patch
  if (dir !== 3) r(10, 14 + bob, 8, 8, belly);
  if (dir === 3) { r(8, 14 + bob, 12, 2, dark(body, 0.2)); r(10, 18 + bob, 8, 2, dark(body, 0.2)); return; }
  if (dir === 1) {
    r(14, 14 + bob, 6, 6, "#3a2a5a"); // wing
    r(8, 12 + bob, 2, 4, EYE);
    r(9, 13 + bob, 1, 1, "#ffffff"); // eye highlight
    r(2, 14 + bob, 4, 2, beak);
    return;
  }
  r(4, 16 + bob, 4, 4, "#3a2a5a"); r(20, 16 + bob, 4, 4, "#3a2a5a"); // wings
  r(10, 12 + bob, 2, 4, EYE); r(16, 12 + bob, 2, 4, EYE);
  r(11, 13 + bob, 1, 1, "#ffffff"); r(17, 13 + bob, 1, 1, "#ffffff"); // eye highlights
  r(12, 16 + bob, 4, 2, beak);
  r(12, 18 + bob, 4, 1, dark(beak, 0.35)); // beak shade
}

function hamster(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#d4b890", belly = "#f8e8d8", cheek = "#f4a0a8";
  const stuff = frame === 2; // cheek stuffing on frame 2
  const hop = frame === 1 ? -2 : frame === 2 ? 2 : 0; // whole-sprite hop in every direction (critic F6)
  r(6, 26, 16, 2, SHADOW);
  r(10, 22 + hop, 2, 4, "#8a7a60"); r(16, 22 + hop, 2, 4, "#8a7a60");
  blob(ctx, ox + 2 + 14, oy + 2 + 17 + hop, 10, 9, body, null);
  if (dir !== 3) r(10, 16 + hop, 8, 6, belly);
  if (dir === 3) { r(8, 16 + hop, 12, 2, dark(body, 0.2)); return; }
  if (dir === 1) {
    r(14, 14 + hop, 6, 6, dark(body, 0.15));
    r(8, 12 + hop, 2, 4, EYE);
    r(9, 13 + hop, 1, 1, "#ffffff"); // eye highlight
    r(2, 14 + hop, 4, 2, "#8a7a60");
    return;
  }
  r(4, 16 + hop, 4, 4, dark(body, 0.15)); r(20, 16 + hop, 4, 4, dark(body, 0.15));
  r(10, 12 + hop, 2, 4, EYE); r(16, 12 + hop, 2, 4, EYE);
  r(11, 13 + hop, 1, 1, "#ffffff"); r(17, 13 + hop, 1, 1, "#ffffff"); // eye highlights
  r(12, 16 + hop, 4, 2, "#8a7a60");
  r(12, 18 + hop, 4, 1, dark(belly, 0.3)); // mouth shade under the nose
  if (stuff) { r(6, 14 + hop, 6, 4, cheek); r(16, 14 + hop, 6, 4, cheek); }
}

function dragon(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#4a8c4a", belly = "#8ce88c", wing = "#3a6a3a", horn = "#f0a030";
  const flap = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(10, 22, 2, 4, "#3a5a3a"); r(16, 22, 2, 4, "#3a5a3a");
  // body
  blob(ctx, ox + 2 + 14, oy + 2 + 17, 10, 8, body, null);
  if (dir !== 3) r(10, 16, 8, 6, belly);
  // wings
  if (dir === 3) {
    r(4, 12 + flap, 6, 6, wing); r(22, 12 + flap, 6, 6, wing);
    return;
  }
  if (dir === 1) {
    r(14, 14 + flap, 8, 6, wing);
    r(8, 12, 2, 4, EYE);
    r(9, 13, 1, 1, "#ffffff"); // eye highlight
    r(2, 14, 4, 2, "#3a5a3a");
    r(0, 6, 4, 4, horn);
    r(0, 6, 2, 2, light(horn, 0.3)); // horn highlight
    return;
  }
  r(4, 16 + flap, 4, 4, wing); r(20, 16 + flap, 4, 4, wing);
  r(10, 12, 2, 4, EYE); r(16, 12, 2, 4, EYE);
  r(11, 13, 1, 1, "#ffffff"); r(17, 13, 1, 1, "#ffffff"); // eye highlights
  r(12, 16, 4, 2, "#3a5a3a");
  r(12, 18, 4, 1, dark(belly, 0.2)); // mouth shade
  // horns
  r(6, 2, 4, 4, horn); r(22, 2, 4, 4, horn);
  r(6, 2, 2, 2, light(horn, 0.3)); r(22, 2, 2, 2, light(horn, 0.3)); // horn highlights
}

function shark(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#6a8aa8", belly = "#a8c8e8", fin = "#4a6a8a";
  const swim = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  // body (horizontal swimmer)
  blob(ctx, ox + 2 + 14, oy + 2 + 17, 12, 7, body, null);
  if (dir !== 3) r(8, 16, 12, 4, belly);
  // dorsal fin
  r(14, 10 + swim, 4, 6, fin);
  r(14, 10 + swim, 2, 2, light(fin, 0.28)); // leading-edge highlight
  // pectoral fins
  if (dir === 3) {
    r(6, 16, 4, 4, fin); r(22, 16, 4, 4, fin);
    return;
  }
  if (dir === 1) {
    r(18, 14, 6, 4, fin);
    r(6, 14, 2, 4, EYE);
    r(7, 15, 1, 1, "#ffffff"); // eye highlight
    r(0, 14, 4, 2, fin);
    // tail
    r(20, 12, 6, 6, fin);
    return;
  }
  r(4, 14, 4, 4, fin); r(20, 14, 4, 4, fin);
  r(10, 12, 2, 4, EYE); r(16, 12, 2, 4, EYE);
  r(11, 13, 1, 1, "#ffffff"); r(17, 13, 1, 1, "#ffffff"); // eye highlights
  // gills
  r(8, 16, 2, 2, dark(body, 0.3)); r(8, 18, 2, 2, dark(body, 0.3));
  // tail
  r(20, 12, 6, 6, fin);
}

function frog(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#5aa84a", belly = "#a8e88a", spot = "#3a7a3a";
  const hop = frame === 1 ? -4 : frame === 2 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(10, 22 + hop, 2, 4, "#3a7a3a"); r(16, 22 + hop, 2, 4, "#3a7a3a");
  blob(ctx, ox + 2 + 14, oy + 2 + 15 + hop, 11, 8, body, null);
  if (dir !== 3) r(10, 14 + hop, 8, 6, belly);
  // spots
  r(8, 12 + hop, 2, 2, spot); r(22, 12 + hop, 2, 2, spot); r(14, 10 + hop, 2, 2, spot);
  if (dir === 3) { r(8, 14 + hop, 12, 2, dark(body, 0.2)); return; }
  if (dir === 1) {
    r(14, 14 + hop, 6, 4, dark(body, 0.15));
    r(8, 12 + hop, 2, 4, EYE);
    r(9, 13 + hop, 1, 1, "#ffffff"); // eye highlight
    r(2, 14 + hop, 4, 2, "#3a7a3a");
    return;
  }
  r(4, 16 + hop, 4, 4, dark(body, 0.15)); r(20, 16 + hop, 4, 4, dark(body, 0.15));
  r(10, 12 + hop, 2, 4, EYE); r(16, 12 + hop, 2, 4, EYE);
  r(11, 13 + hop, 1, 1, "#ffffff"); r(17, 13 + hop, 1, 1, "#ffffff"); // eye highlights
  r(12, 16 + hop, 4, 2, "#3a7a3a");
  r(12, 18 + hop, 4, 1, dark(belly, 0.25)); // mouth shade
}

function bat(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#3a2a4a", wing = "#2a1a3a", ear = "#2a1a3a";
  const flap = frame === 1 ? -4 : frame === 2 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  // hanging/upside-down body
  blob(ctx, ox + 2 + 14, oy + 2 + 11, 8, 7, body, null);
  if (dir === 3) {
    // wings folded
    r(6, 6 + flap, 4, 8, wing); r(22, 6 + flap, 4, 8, wing);
    return;
  }
  if (dir === 1) {
    r(16, 8, 8 + flap, 6, wing);
    r(6, 8, 2, 4, EYE);
    r(7, 9, 1, 1, "#ffffff"); // eye highlight
    r(0, 10, 2, 2, ear);
    r(0, 4, 4, 4, ear);
    r(1, 5, 2, 2, light(ear, 0.3)); // inner ear
    return;
  }
  r(4, 10 + flap, 4, 4, wing); r(20, 10 + flap, 4, 4, wing);
  r(10, 8, 2, 4, EYE); r(16, 8, 2, 4, EYE);
  r(11, 9, 1, 1, "#ffffff"); r(17, 9, 1, 1, "#ffffff"); // eye highlights
  // ears
  r(6, 2, 4, 4, ear); r(22, 2, 4, 4, ear);
  r(7, 3, 2, 2, light(ear, 0.3)); r(23, 3, 2, 2, light(ear, 0.3)); // inner ears
}

function turtle(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const shell = "#5a9a4a", shellDark = "#2e5a2e", skin = "#a8c878";
  const bob = frame === 1 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(8, 22 + bob, 4, 4, skin); r(16, 22 + bob, 4, 4, skin);
  if (dir === 3) {
    blob(ctx, ox + 2 + 14, oy + 2 + 14 + bob, 11, 9, shell, null);
    r(6, 12 + bob, 16, 2, shellDark);
    r(8, 16 + bob, 12, 2, shellDark);
    r(10, 20 + bob, 8, 2, shellDark);
    return;
  }
  if (dir === 1) {
    blob(ctx, ox + 2 + 16, oy + 2 + 14 + bob, 10, 9, shell, null);
    r(12, 8 + bob, 4, 2, light(shell, 0.2)); // shell highlight
    r(10, 10 + bob, 12, 2, shellDark);
    r(12, 14 + bob, 8, 2, shellDark);
    r(10, 18 + bob, 10, 2, shellDark);
    r(0, 12 + bob, 8, 6, skin);
    r(2, 14 + bob, 2, 2, EYE);
    r(3, 14 + bob, 1, 1, "#ffffff"); // eye highlight
    return;
  }
  blob(ctx, ox + 2 + 14, oy + 2 + 16 + bob, 11, 8, shell, null);
  r(4, 10 + bob, 4, 2, light(shell, 0.2)); // shell highlight, left of the head
  r(6, 14 + bob, 16, 2, shellDark);
  r(8, 18 + bob, 12, 2, shellDark);
  blob(ctx, ox + 2 + 14, oy + 2 + 10 + bob, 6, 5, skin, null);
  r(10, 8 + bob, 2, 2, EYE); r(16, 8 + bob, 2, 2, EYE);
  r(11, 8 + bob, 1, 1, "#ffffff"); r(17, 8 + bob, 1, 1, "#ffffff"); // eye highlights
  r(12, 12 + bob, 4, 2, shellDark);
}

function bee(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#f0c040", stripe = "#2e2238", wing = "#e8e8f8";
  const flap = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(6, 26, 16, 2, SHADOW);
  r(2, 10 + flap, 4, 6, wing); r(22, 10 - flap, 4, 6, wing);
  blob(ctx, ox + 2 + 14, oy + 2 + 16, 9, 8, body, null);
  r(6, 14, 16, 2, stripe);
  r(6, 18, 16, 2, stripe);
  r(10, 10, 4, 2, light(body, 0.3)); // thorax shine
  if (dir === 3) return;
  if (dir === 1) {
    r(8, 12, 2, 4, EYE);
    r(9, 13, 1, 1, "#ffffff"); // eye highlight
    r(0, 16, 2, 2, stripe);
    r(8, 4, 2, 4, stripe);
    return;
  }
  r(8, 12, 2, 4, EYE); r(18, 12, 2, 4, EYE);
  r(9, 13, 1, 1, "#ffffff"); r(19, 13, 1, 1, "#ffffff"); // eye highlights
  r(8, 4, 2, 4, stripe); r(18, 4, 2, 4, stripe);
}

function ghost(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#f0f0f8", shade = "#c0c0d0";
  const bob = frame === 1 ? -2 : frame === 2 ? 2 : 0;
  r(4, 26, 20, 2, SHADOW);
  blob(ctx, ox + 2 + 14, oy + 2 + 14 + bob, 10, 11, body, null);
  r(6, 24 + bob, 2, 2, shade);
  r(14, 24 + bob, 2, 2, shade);
  r(20, 24 + bob, 2, 2, shade);
  if (dir === 3) return;
  if (dir === 1) {
    r(6, 10 + bob, 2, 4, EYE); r(12, 10 + bob, 2, 4, EYE);
    r(7, 11 + bob, 1, 1, "#ffffff"); // eye highlight
    return;
  }
  r(8, 10 + bob, 2, 4, EYE); r(18, 10 + bob, 2, 4, EYE);
  r(9, 11 + bob, 1, 1, "#ffffff"); r(19, 11 + bob, 1, 1, "#ffffff"); // eye highlights
  r(12, 14 + bob, 4, 2, shade);
}

function crab(r: R, ctx: Ctx, ox: number, oy: number, dir: number, frame: number) {
  const body = "#e85040", claw = "#c83030", leg = "#a82828";
  const bob = frame === 1 ? 2 : 0;
  r(4, 26, 20, 2, SHADOW);
  r(4, 22 + bob, 4, 2, leg); r(20, 22 + bob, 4, 2, leg);
  r(6, 20 + bob, 2, 2, leg); r(20, 20 + bob, 2, 2, leg);
  blob(ctx, ox + 2 + 14, oy + 2 + 18 + bob, 9, 6, body, null);
  r(2, 14 + bob, 6, 6, claw); r(20, 14 + bob, 6, 6, claw);
  r(2, 14 + bob, 6, 2, light(claw, 0.25)); r(20, 14 + bob, 6, 2, light(claw, 0.25)); // claw highlights
  if (dir === 3) return;
  if (dir === 1) {
    r(8, 16 + bob, 2, 4, EYE);
    r(9, 17 + bob, 1, 1, "#ffffff"); // eye highlight
    return;
  }
  r(8, 16 + bob, 2, 4, EYE); r(18, 16 + bob, 2, 4, EYE);
  r(9, 17 + bob, 1, 1, "#ffffff"); r(19, 17 + bob, 1, 1, "#ffffff"); // eye highlights
  r(12, 22 + bob, 4, 2, dark(body, 0.3));
}

function robot(r: R, _ctx: Ctx, _ox: number, _oy: number, dir: number, frame: number) {
  const metal = "#a8b0c0", metalDark = "#6a7080", metalLight = "#d0d8e8", glow = "#4ad0f0";
  const glowC = frame === 1 ? dark(glow, 0.35) : frame === 2 ? light(glow, 0.45) : glow;
  r(6, 26, 16, 2, SHADOW);

  if (dir === 3) {
    // back view: no face, back panel, antenna visible
    r(8, 22, 4, 4, metalDark);
    r(16, 22, 4, 4, metalDark);
    // body
    r(6, 14, 16, 8, metal);
    r(6, 14, 16, 2, metalLight);
    r(6, 20, 16, 2, metalDark);
    // back panel / vents
    r(10, 16, 8, 4, dark(metal, 0.35));
    r(10, 16, 8, 2, dark(metal, 0.5));
    r(12, 20, 4, 2, metalDark);
    // head
    r(8, 6, 12, 8, metal);
    r(8, 6, 12, 2, metalLight);
    r(8, 12, 12, 2, metalDark);
    // antenna (seen from behind)
    r(14, 2, 2, 4, metalDark);
    r(12, 0, 6, 2, glowC);
    // arms
    r(2, 16, 4, 6, metal);
    r(22, 16, 4, 6, metal);
    r(2, 16, 4, 2, metalLight);
    r(22, 16, 4, 2, metalLight);
    return;
  }

  if (dir === 1) {
    // side view (facing left)
    r(8, 22, 4, 4, metalDark);
    r(18, 22, 4, 4, metalDark);
    // body
    r(8, 14, 16, 8, metal);
    r(8, 14, 16, 2, metalLight);
    r(8, 20, 16, 2, metalDark);
    // chest panel
    r(14, 16, 8, 4, dark(metal, 0.35));
    r(16, 18, 4, 2, glowC);
    // head (juts forward-left)
    r(4, 6, 12, 8, metal);
    r(4, 6, 12, 2, metalLight);
    r(4, 12, 12, 2, metalDark);
    // eye
    r(6, 10, 2, 2, glowC);
    r(7, 10, 1, 1, "#ffffff"); // eye highlight
    // snout/vent
    r(0, 10, 4, 2, metalDark);
    // antenna
    r(8, 2, 2, 4, metalDark);
    r(6, 0, 6, 2, glowC);
    // near-side arm
    r(10, 16, 4, 6, metal);
    r(10, 16, 4, 2, metalLight);
    return;
  }

  // front view (dir 0)
  r(8, 22, 4, 4, metalDark);
  r(16, 22, 4, 4, metalDark);
  // body
  r(6, 14, 16, 8, metal);
  r(6, 14, 16, 2, metalLight);
  r(6, 20, 16, 2, metalDark);
  // chest panel + core light
  r(10, 16, 8, 4, dark(metal, 0.35));
  r(12, 18, 4, 2, glowC);
  // head
  r(8, 6, 12, 8, metal);
  r(8, 6, 12, 2, metalLight);
  r(8, 12, 12, 2, metalDark);
  // eyes
  r(10, 8, 2, 4, glowC);
  r(16, 8, 2, 4, glowC);
  r(11, 9, 1, 1, "#ffffff"); r(17, 9, 1, 1, "#ffffff"); // eye highlights
  // mouth grille
  r(10, 12, 8, 2, dark(metal, 0.5));
  r(12, 12, 2, 2, dark(metalDark, 0.3)); r(15, 12, 2, 2, dark(metalDark, 0.3)); // grille slots
  // antenna
  r(14, 2, 2, 4, metalDark);
  r(12, 0, 6, 2, glowC);
  // arms
  r(2, 16, 4, 6, metal);
  r(22, 16, 4, 6, metal);
  r(2, 16, 4, 2, metalLight);
  r(22, 16, 4, 2, metalLight);
}

export function drawPet(ctx: Ctx, ox: number, oy: number, dir: number, frame: number, kind: number) {
  const name = PET_KINDS[kind];
  const r: R = (x, y, w, h, c) => px(ctx, ox + 2 + x, oy + 2 + y, w, h, c);
  const q = QUADS[name];
  if (q) {
    if (dir === 1) quadSide(r, q, frame);
    else quadFront(r, q, frame, dir === 3);
    return;
  }
  if (name === "chick") chick(r, ctx, ox, oy, dir, frame);
  else if (name === "slime") slime(r, ctx, ox, oy, dir, frame);
  else if (name === "owl") owl(r, ctx, ox, oy, dir, frame);
  else if (name === "axolotl") axolotl(r, ctx, ox, oy, dir, frame);
  else if (name === "penguin") penguin(r, ctx, ox, oy, dir, frame);
  else if (name === "hamster") hamster(r, ctx, ox, oy, dir, frame);
  else if (name === "dragon") dragon(r, ctx, ox, oy, dir, frame);
  else if (name === "shark") shark(r, ctx, ox, oy, dir, frame);
  else if (name === "frog") frog(r, ctx, ox, oy, dir, frame);
  else if (name === "bat") bat(r, ctx, ox, oy, dir, frame);
  else if (name === "turtle") turtle(r, ctx, ox, oy, dir, frame);
  else if (name === "bee") bee(r, ctx, ox, oy, dir, frame);
  else if (name === "ghost") ghost(r, ctx, ox, oy, dir, frame);
  else if (name === "crab") crab(r, ctx, ox, oy, dir, frame);
  else if (name === "robot") robot(r, ctx, ox, oy, dir, frame);
}

/**
 * Adds a 2 art px outline around opaque pixels of one cell, tinted by the neighbouring
 * colour (2 art px is one world px at ART = 2 — the same visual weight the old 1 world px
 * rim had; never pure black, so body, belly and accent stay separate shapes).
 * Per cell, so nothing bleeds between rows.
 */
function outline(ctx: Ctx, cx: number, cy: number) {
  const img = ctx.getImageData(cx, cy, PET_W, PET_H);
  const d = img.data;
  const [dr, dg, db] = rgb("#120e1c");
  // two dilation passes grow the rim 2 art px out from the silhouette
  for (let pass = 0; pass < 2; pass++) {
    const src = new Uint8ClampedArray(d);
    const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < PET_W && y < PET_H && src[(y * PET_W + x) * 4 + 3] >= 200 ? (y * PET_W + x) * 4 : -1);
    for (let y = 0; y < PET_H; y++)
      for (let x = 0; x < PET_W; x++) {
        const i = (y * PET_W + x) * 4;
        if (src[i + 3] >= 200) continue;
        const n = [at(x, y + 1), at(x - 1, y), at(x + 1, y), at(x, y - 1)].find((v) => v >= 0);
        if (n === undefined) continue;
        d[i] = src[n] + (dr - src[n]) * 0.7;
        d[i + 1] = src[n + 1] + (dg - src[n + 1]) * 0.7;
        d[i + 2] = src[n + 2] + (db - src[n + 2]) * 0.7;
        d[i + 3] = 255;
      }
  }
  ctx.putImageData(img, cx, cy);
}

/** Draws the 3 x 4 sheet of one pet (rows: down, left, right, up). */
export function drawPetSheet(ctx: Ctx, kind: number) {
  const tmp = document.createElement("canvas");
  tmp.width = PET_W;
  tmp.height = PET_H;
  const tctx = tmp.getContext("2d", { willReadFrequently: true })!;
  for (let f = 0; f < 3; f++) {
    for (const dir of [0, 1, 3]) drawPet(ctx, f * PET_W, dir * PET_H, dir, f, kind);
    tctx.clearRect(0, 0, PET_W, PET_H);
    drawPet(tctx, 0, 0, 1, f, kind);
    ctx.save();
    ctx.translate(f * PET_W + PET_W, 2 * PET_H);
    ctx.scale(-1, 1);
    ctx.drawImage(tmp, 0, 0);
    ctx.restore();
  }
  for (let row = 0; row < 4; row++) for (let f = 0; f < 3; f++) outline(ctx, f * PET_W, row * PET_H);
}
