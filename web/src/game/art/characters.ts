import { dark, light, mix, px, rgb, type Ctx } from "./pixel";

// Overworld characters: "chibi" proportions (the head is nearly half the sprite), 3/4 view,
// three walk frames per direction. Content is 32 x 48 px inside a 36 x 52 cell (2 px outline
// margin), painted at ART = 2: twice the pixel density of the world grid.
export const CELL_W = 36;
export const CELL_H = 52;
export const FEET_Y = 48; // y of the feet line inside a cell

export interface Look {
  skin: string;
  hair: string;
  hairStyle: number; // 0 short, 1 long, 2 bald, 3 spiky, 4 bun, 5 cap, 6 ponytail, 7 afro, 8 bob, 9 dreadlocks, 10 mohawk, 11 side-swept
  shirt: string;
  pants: string;
  facialHair?: number; // 0 none, 1 stubble, 2 beard, 3 mustache, 4 goatee
  accessory?: number; // 0 none, 1 glasses, 2 headphones, 3 headband, 4 flower
}

const SHOE = "#f2f0f6"; // white sneakers
const SOLE = "#8c88a4";
const EYE = "#241c34";

type P = (x: number, y: number, w: number, h: number, c: string) => void;

// two-band sneaker: bright upper, grey sole
function shoe(R: P, x: number, y: number, w: number) {
  R(x, y, w, 2, SHOE);
  R(x, y + 2, w, 2, SOLE);
}

// Layout (content coordinates, y grows down; y < 4 is room for spikes and buns):
//   head 24 x 22 at y4..25 · torso y26..35 · legs y36..39 · sneakers y40..43 · shadow y44..47

function headFront(R: P, k: Look) {
  const sk = k.skin;
  R(8, 4, 16, 2, sk);
  R(6, 6, 20, 2, sk);
  R(4, 8, 24, 16, sk);
  R(4, 22, 24, 2, dark(sk, 0.1));
  R(6, 24, 20, 2, dark(sk, 0.24));
  R(6, 8, 6, 2, light(sk, 0.18));
  R(5, 10, 2, 6, light(sk, 0.1)); // cheek catch-light
}

function faceFront(R: P, k: Look) {
  const bl = mix(k.skin, "#ff7c86", 0.38);
  R(10, 16, 2, 4, EYE);
  R(20, 16, 2, 4, EYE);
  R(11, 17, 1, 1, "#ffffff"); // eye highlights
  R(21, 17, 1, 1, "#ffffff");
  R(6, 20, 3, 2, bl);
  R(23, 20, 3, 2, bl);
  R(7, 22, 1, 1, dark(bl, 0.25));
  R(24, 22, 1, 1, dark(bl, 0.25));
  R(15, 23, 2, 1, mix(k.skin, "#c96a6a", 0.25)); // mouth
}

function hairTop(R: P, k: Look) {
  const h = k.hair, hl = light(h, 0.32), hd = dark(h, 0.3);
  R(8, 2, 16, 2, h);
  R(6, 4, 20, 2, h);
  R(4, 6, 24, 4, h);
  R(10, 2, 8, 2, hl);
  R(8, 4, 6, 2, hl);
  R(4, 8, 2, 2, hd);
  R(26, 8, 2, 2, hd);
  R(7, 8, 10, 1, light(h, 0.18)); // a strand across the fringe
}

function torso(R: P, k: Look, x: number, w: number, collar: boolean) {
  const s = k.shirt;
  R(x, 26, w, 10, s);
  R(x, 26, w, 2, light(s, 0.3));
  R(x, 28, 2, 6, light(s, 0.15));
  R(x, 34, w, 2, dark(s, 0.32));
  R(x + w - 2, 28, 2, 6, dark(s, 0.2));
  R(x + 4, 30, w - 8, 1, dark(s, 0.12)); // fold
  if (collar) R(x + w / 2 - 2, 26, 4, 2, k.skin);
}

function arm(R: P, k: Look, x: number, dy = 0) {
  R(x, 28 + dy * 2, 4, 4, dark(k.shirt, 0.14));
  R(x, 28 + dy * 2, 4, 2, k.shirt);
  R(x, 32 + dy * 2, 4, 2, k.skin);
}

function legsFront(R: P, k: Look, frame: number) {
  const p = k.pants;
  const lUp = frame === 1, rUp = frame === 2;
  R(10, 36, 6, lUp ? 2 : 4, p);
  R(16, 36, 6, rUp ? 2 : 4, dark(p, 0.14));
  shoe(R, 8, lUp ? 38 : 40, 8);
  shoe(R, 16, rUp ? 38 : 40, 8);
  R(10, 36, 2, 2, light(p, 0.15));
}

/** Front-view hair. The face (eyes y16..19, blush y20..21, mouth y23) must stay visible. */
function hairFront(R: P, k: Look) {
  const h = k.hair, hd = dark(h, 0.3), hl = light(h, 0.32);
  switch (k.hairStyle) {
    case 2: // bald: just a shine on the dome
      R(10, 6, 6, 2, light(k.skin, 0.32));
      R(12, 5, 2, 1, light(k.skin, 0.45));
      return;
    case 5: // cap: crown, brim, badge and a brim shade
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 6, h);
      R(10, 2, 8, 2, hl);
      R(8, 4, 6, 2, hl);
      R(4, 12, 24, 2, hd);
      R(6, 14, 20, 1, dark(h, 0.45)); // brim
      R(6, 15, 20, 1, dark(h, 0.62)); // brim shade
      R(14, 6, 4, 4, "#f6f4ee"); // badge
      R(15, 7, 2, 2, "#d8d4c8");
      return;
    case 6: // ponytail: locks at the temples, tail beside the head
      hairTop(R, k);
      R(4, 10, 6, 4, h);
      R(22, 10, 6, 4, h);
      R(26, 8, 6, 20, h);
      R(26, 24, 6, 4, hd);
      R(27, 12, 1, 8, light(h, 0.25)); // strand highlights
      R(29, 16, 1, 6, light(h, 0.16));
      return;
    case 7: // afro: a round halo with the face set into it
      R(2, 0, 28, 28, h);
      R(2, 24, 28, 4, dark(h, 0.18)); // shaded underside of the halo
      R(4, 2, 24, 2, hl);
      R(6, 4, 20, 2, hl);
      R(6, 12, 20, 14, k.skin); // face opening
      R(6, 22, 20, 2, dark(k.skin, 0.1));
      R(6, 24, 20, 2, dark(k.skin, 0.24));
      faceFront(R, k);
      R(4, 8, 2, 2, light(h, 0.3)); // three curl highlights
      R(26, 12, 2, 2, light(h, 0.26));
      R(14, 8, 2, 2, light(h, 0.2));
      return;
    case 8: // bob: hair to the jaw with an inner-edge shade
      hairTop(R, k);
      R(2, 10, 6, 12, h);
      R(24, 10, 6, 12, h);
      R(6, 12, 2, 8, dark(h, 0.16));
      R(24, 12, 2, 8, dark(h, 0.16));
      R(2, 20, 6, 2, hd);
      R(24, 20, 6, 2, hd);
      return;
    case 9: // dreadlocks: a cap of hair with locks framing the face
      hairTop(R, k);
      R(6, 10, 4, 4, h); R(12, 10, 4, 4, h); R(18, 10, 4, 4, h); R(22, 10, 4, 4, h); // fringe locks
      R(2, 10, 4, 18, h); R(26, 10, 4, 18, h); // long side locks
      R(2, 26, 4, 2, hd); R(26, 26, 4, 2, hd); // tips
      R(12, 10, 4, 4, dark(h, 0.18)); R(22, 10, 4, 4, dark(h, 0.18)); // band shading
      R(26, 10, 4, 18, dark(h, 0.14));
      return;
    case 10: // mohawk: a centre crest with a top highlight streak
      R(13, -2, 6, 18, h);
      R(14, -2, 4, 4, hl);
      R(17, -2, 2, 18, dark(h, 0.22));
      return;
    case 11: // side-swept: parted low and swept across the forehead
      hairTop(R, k);
      R(2, 8, 28, 4, h); // the sweep's base
      R(2, 10, 14, 6, h); // deep side
      R(2, 14, 14, 2, hd); // the sweep's lower edge
      R(8, 10, 1, 5, light(h, 0.2)); // a fringe strand
      return;
  }
  hairTop(R, k);
  R(4, 10, 6, 4, h); // side locks
  R(22, 10, 6, 4, h);
  R(10, 10, 4, 2, h); // parted fringe
  R(18, 10, 4, 2, h);
  R(9, 10, 1, 4, hd); // inner shade line on the locks
  R(23, 10, 1, 4, hd);
  if (k.hairStyle === 1) {
    R(2, 10, 4, 18, h);
    R(26, 10, 4, 18, h);
    R(2, 24, 4, 4, hd);
    R(26, 24, 4, 4, hd);
    R(5, 10, 1, 14, dark(h, 0.25));
    R(25, 10, 1, 14, dark(h, 0.25));
  } else if (k.hairStyle === 3) {
    R(6, 0, 4, 2, h);
    R(14, -2, 4, 4, h);
    R(22, 0, 4, 2, h);
    R(15, -2, 2, 2, hl);
  } else if (k.hairStyle === 4) {
    R(10, -2, 12, 6, h);
    R(12, -2, 6, 2, hl);
    R(10, 2, 12, 2, hd);
    R(10, 0, 12, 1, dark(h, 0.45)); // wrap line
  }
}

/** Back-view hair: no face to keep clear, so the styles are free to fill the head. */
function hairBack(R: P, k: Look) {
  const h = k.hair, hd = dark(h, 0.3), hl = light(h, 0.32);
  switch (k.hairStyle) {
    case 2: // bald: just a shine
      R(10, 6, 6, 2, light(k.skin, 0.32));
      R(12, 5, 2, 1, light(k.skin, 0.45));
      return;
    case 5: // cap
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 12, h);
      R(6, 18, 20, 2, hd);
      R(10, 2, 8, 2, hl);
      R(8, 4, 6, 2, hl);
      R(12, 14, 8, 2, hd); // strap
      return;
    case 6: // ponytail: centre part, tail down the middle
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 14, h);
      R(15, 2, 2, 8, dark(h, 0.22)); // centre part line
      R(13, 16, 6, 14, h);
      R(13, 26, 6, 4, hd);
      R(14, 18, 1, 8, light(h, 0.25)); // strand highlights
      R(16, 20, 1, 6, light(h, 0.16));
      return;
    case 7: // afro: the full halo
      R(2, 0, 28, 28, h);
      R(2, 24, 28, 4, dark(h, 0.18));
      R(4, 2, 24, 2, hl);
      R(6, 4, 20, 2, hl);
      R(4, 8, 2, 2, light(h, 0.3)); // three curl highlights
      R(26, 12, 2, 2, light(h, 0.26));
      R(14, 10, 2, 2, light(h, 0.2));
      return;
    case 8: // bob
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 14, h);
      R(4, 8, 2, 12, dark(h, 0.16)); // inner-edge shades
      R(26, 8, 2, 12, dark(h, 0.16));
      R(4, 18, 24, 2, hd);
      return;
    case 9: // dreadlocks: a cap with locks hanging down the back
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 12, h);
      for (let i = 0; i < 6; i++) R(4 + i * 4, 16, 4, 12, h);
      for (let i = 0; i < 3; i++) R(6 + i * 8, 24, 4, 4, hd); // tips
      R(8, 16, 4, 12, dark(h, 0.18)); R(16, 16, 4, 12, dark(h, 0.18)); R(24, 16, 4, 12, dark(h, 0.18)); // band shading
      return;
    case 10: // mohawk: the crest running away from us
      R(13, -2, 6, 22, h);
      R(14, -2, 4, 4, hl);
      R(17, 0, 2, 18, dark(h, 0.22));
      return;
    case 11: // side-swept
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(2, 6, 24, 18, h);
      R(2, 22, 24, 2, hd);
      R(6, 8, 1, 8, light(h, 0.2)); // a fringe strand
      return;
  }
  hairTop(R, k);
  R(4, 6, 24, 12, h); // the back of the head
  R(15, 2, 2, 6, dark(h, 0.22)); // centre part line
  if (k.hairStyle === 1) { // long hair falls past the shoulders
    R(2, 12, 6, 18, h);
    R(24, 12, 6, 18, h);
    R(2, 26, 6, 4, hd);
    R(24, 26, 6, 4, hd);
    R(4, 14, 1, 8, light(h, 0.2)); // strand shading
  } else if (k.hairStyle === 3) {
    R(6, 0, 4, 2, h);
    R(14, -2, 4, 4, h);
    R(22, 0, 4, 2, h);
    R(15, -2, 2, 2, hl);
  } else if (k.hairStyle === 4) { // bun
    R(14, -2, 8, 8, h);
    R(15, -2, 4, 2, hl);
    R(14, 1, 8, 1, dark(h, 0.45)); // wrap line
    R(14, 4, 8, 2, hd);
  }
}

/** Side-view hair (facing left): the face strip is x4..15; hair fills from x16 back. */
function hairSide(R: P, k: Look) {
  const h = k.hair, hd = dark(h, 0.3), hl = light(h, 0.32);
  switch (k.hairStyle) {
    case 2: // bald: just a shine
      R(10, 6, 6, 2, light(k.skin, 0.32));
      R(12, 5, 2, 1, light(k.skin, 0.45));
      return;
    case 5: // cap: the brim points the way we face
      R(8, 2, 16, 2, h);
      R(6, 4, 20, 2, h);
      R(4, 6, 24, 6, h);
      R(10, 2, 8, 2, hl);
      R(8, 4, 6, 2, hl);
      R(0, 12, 16, 1, dark(h, 0.45)); // brim
      R(0, 13, 12, 1, dark(h, 0.62)); // brim shade
      R(18, 12, 10, 6, h); // back of the cap
      return;
    case 6: // ponytail: the tail hangs behind
      hairTop(R, k);
      R(16, 10, 12, 18, h);
      R(16, 24, 12, 4, hd);
      R(18, 12, 1, 8, light(h, 0.25)); // strand highlights
      R(24, 16, 1, 6, light(h, 0.16));
      return;
    case 7: // afro: the halo with the face strip opened into it
      R(2, 0, 28, 28, h);
      R(2, 24, 28, 4, dark(h, 0.18));
      R(4, 2, 24, 2, hl);
      R(6, 4, 20, 2, hl);
      R(4, 12, 12, 14, k.skin); // face opening
      R(4, 22, 12, 2, dark(k.skin, 0.1));
      R(4, 24, 12, 2, dark(k.skin, 0.24));
      R(4, 8, 2, 2, light(h, 0.3)); // three curl highlights
      R(26, 12, 2, 2, light(h, 0.26));
      R(14, 8, 2, 2, light(h, 0.2));
      return;
    case 8: // bob: the edge crosses the cheek
      hairTop(R, k);
      R(16, 10, 12, 12, h);
      R(4, 10, 6, 2, h); // fringe at the forehead
      R(4, 20, 24, 2, hd); // the bob's edge in front of the cheek
      return;
    case 9: // dreadlocks: locks hanging behind the face
      hairTop(R, k);
      for (let i = 0; i < 4; i++) R(16 + i * 4, 10, 4, 18, h);
      R(18, 24, 4, 4, hd); R(26, 24, 4, 4, hd); // tips
      R(20, 10, 4, 18, dark(h, 0.18)); R(28, 10, 4, 18, dark(h, 0.18)); // band shading
      return;
    case 10: // mohawk: the crest runs front to back along the top
      R(2, -2, 28, 10, h);
      R(4, -2, 20, 2, hl);
      R(25, -2, 5, 10, dark(h, 0.22));
      return;
    case 11: // side-swept: a deep fringe across the forehead
      hairTop(R, k);
      R(16, 10, 12, 12, h);
      R(2, 10, 14, 4, h);
      R(2, 13, 14, 1, hd);
      R(6, 11, 1, 3, light(h, 0.2)); // a fringe strand
      return;
  }
  hairTop(R, k);
  R(16, 10, 12, 12, h); // hair falls behind the ear
  R(4, 10, 6, 2, h);
  R(24, 20, 4, 2, hd);
  if (k.hairStyle === 1) { // long hair behind the shoulder
    R(16, 22, 12, 8, h);
    R(16, 28, 12, 2, hd);
    R(18, 24, 1, 4, light(h, 0.2)); // strand shading
  } else if (k.hairStyle === 3) {
    R(6, 0, 4, 2, h);
    R(14, -2, 4, 4, h);
    R(22, 0, 4, 2, h);
    R(15, -2, 2, 2, hl);
  } else if (k.hairStyle === 4) { // bun
    R(20, -2, 8, 8, h);
    R(20, -2, 4, 2, hl);
    R(20, 1, 8, 1, dark(h, 0.45)); // wrap line
    R(20, 4, 8, 2, hd);
  }
}

function facialHairFront(R: P, k: Look) {
  if (!k.facialHair) return;
  const fh = k.hair;
  const fhd = dark(fh, 0.4);
  if (k.facialHair === 1) { // stubble
    R(8, 20, 16, 4, fhd);
  } else if (k.facialHair === 2) { // beard
    R(8, 20, 16, 2, fhd); // cheek line
    R(8, 22, 16, 10, fh);
    R(8, 30, 16, 2, fhd); // bottom edge
  } else if (k.facialHair === 3) { // mustache
    R(13, 20, 6, 1, fhd);
    R(11, 21, 10, 2, fh);
  } else if (k.facialHair === 4) { // goatee
    R(13, 24, 6, 6, fh);
    R(13, 28, 6, 2, fhd);
  }
}

function facialHairSide(R: P, k: Look) {
  if (!k.facialHair) return;
  const fh = k.hair;
  const fhd = dark(fh, 0.4);
  if (k.facialHair === 1) { // stubble along the jaw
    R(4, 22, 12, 3, fhd);
  } else if (k.facialHair === 2) { // beard along the profile
    R(5, 20, 11, 10, fh);
    R(5, 28, 11, 2, fhd);
  } else if (k.facialHair === 3) { // mustache at the tip of the profile
    R(4, 21, 5, 2, fh);
  } else if (k.facialHair === 4) { // goatee below the chin
    R(6, 24, 5, 5, fh);
    R(6, 27, 5, 2, fhd);
  }
}

function facialHairBack(R: P, k: Look) {
  if (!k.facialHair || (k.facialHair !== 2 && k.facialHair !== 4)) return;
  const fh = k.hair; // hint at the sides, just as before
  R(2, 24, 4, 8, fh);
  R(26, 24, 4, 8, fh);
}

function accessoryFront(R: P, k: Look) {
  if (!k.accessory) return;
  if (k.accessory === 1) { // glasses: wire frames, bridge, temples, lens shine
    const F = "#2e2238", D = "#1a1526";
    R(8, 15, 6, 1, F); R(8, 19, 6, 1, F); R(8, 15, 1, 5, F); R(13, 15, 1, 5, F);
    R(18, 15, 6, 1, F); R(18, 19, 6, 1, F); R(18, 15, 1, 5, F); R(23, 15, 1, 5, F);
    R(14, 16, 4, 1, D); // bridge
    R(4, 16, 4, 1, D); R(24, 16, 4, 1, D); // temples
    R(9, 16, 1, 1, "#ffffff"); // lens shine
  } else if (k.accessory === 2) { // headphones: cups with outlines
    const h = k.hair, c = dark(h, 0.45);
    R(2, 8, 6, 16, h);
    R(24, 8, 6, 16, h); // x24..29 mirrors the left cup x2..7, rim survives at x30..33
    R(3, 9, 4, 1, c); R(3, 22, 4, 1, c); R(3, 9, 1, 14, c); R(6, 9, 1, 14, c);
    R(25, 9, 4, 1, c); R(25, 22, 4, 1, c); R(25, 9, 1, 14, c); R(28, 9, 1, 14, c);
  } else if (k.accessory === 3) { // headband
    R(6, 4, 20, 2, "#e86878");
    R(6, 6, 20, 2, dark("#e86878", 0.3));
  } else if (k.accessory === 4) { // flower
    R(24, 4, 6, 4, "#ff7c86");
    R(22, 6, 2, 2, "#ffb8c8");
    R(28, 6, 2, 2, "#ffb8c8");
  }
}

function accessorySide(R: P, k: Look) {
  if (!k.accessory) return;
  if (k.accessory === 1) { // glasses: one lens and the arm back to the ear
    const F = "#2e2238";
    R(6, 15, 6, 1, F); R(6, 19, 6, 1, F); R(6, 15, 1, 5, F); R(11, 15, 1, 5, F);
    R(12, 16, 8, 1, F);
    R(7, 16, 1, 1, "#ffffff"); // lens shine
  } else if (k.accessory === 2) { // headphones: band over the crown, cup on the ear
    const h = k.hair, c = dark(h, 0.45);
    R(4, 0, 24, 2, h);
    R(16, 10, 8, 10, h);
    R(17, 11, 6, 1, c); R(17, 18, 6, 1, c); R(17, 11, 1, 8, c); R(22, 11, 1, 8, c);
  } else if (k.accessory === 3) { // headband
    R(4, 4, 24, 2, "#e86878");
    R(4, 6, 24, 2, dark("#e86878", 0.3));
  } else if (k.accessory === 4) { // flower at the crown
    R(24, 4, 6, 4, "#ff7c86");
    R(22, 6, 2, 2, "#ffb8c8");
    R(28, 6, 2, 2, "#ffb8c8");
  }
}

function accessoryBack(R: P, k: Look) {
  if (!k.accessory) return;
  if (k.accessory === 2) { // headphones seen from behind
    const h = k.hair, c = dark(h, 0.45);
    R(2, 8, 6, 16, h);
    R(24, 8, 6, 16, h); // x24..29 mirrors the left cup x2..7, rim survives at x30..33
    R(3, 9, 4, 1, c); R(3, 22, 4, 1, c); R(3, 9, 1, 14, c); R(6, 9, 1, 14, c);
    R(25, 9, 4, 1, c); R(25, 22, 4, 1, c); R(25, 9, 1, 14, c); R(28, 9, 1, 14, c);
    R(6, 4, 24, 2, h); // the band over the crown
  } else if (k.accessory === 3) { // headband
    R(6, 4, 20, 2, "#e86878");
  }
}

export function drawChar(ctx: Ctx, ox: number, oy: number, dir: number, frame: number, k: Look) {
  const R: P = (x, y, w, h, c) => px(ctx, ox + 2 + x, oy + 4 + y, w, h, c);
  R(6, 44, 20, 2, "rgba(40,24,90,0.30)");
  R(8, 46, 16, 2, "rgba(40,24,90,0.18)");

  if (dir === 0) {
    legsFront(R, k, frame);
    torso(R, k, 8, 16, true);
    arm(R, k, 4, frame === 2 ? 1 : 0);
    arm(R, k, 24, frame === 1 ? 1 : 0);
    headFront(R, k);
    faceFront(R, k);
    hairFront(R, k);
    facialHairFront(R, k);
    accessoryFront(R, k);
  } else if (dir === 3) {
    legsFront(R, k, frame);
    torso(R, k, 8, 16, false);
    arm(R, k, 4, frame === 1 ? 1 : 0);
    arm(R, k, 24, frame === 2 ? 1 : 0);
    headFront(R, k);
    hairBack(R, k);
    facialHairBack(R, k);
    accessoryBack(R, k);
  } else {
    // dir 1 = facing left; dir 2 is the mirror image, produced by the caller
    const p = k.pants;
    if (frame === 0) {
      R(12, 36, 8, 4, p);
      shoe(R, 10, 40, 10);
    } else if (frame === 1) {
      R(16, 36, 6, 4, dark(p, 0.15));
      shoe(R, 16, 40, 8);
      R(8, 36, 6, 2, p);
      shoe(R, 6, 38, 8);
    } else {
      R(8, 36, 6, 4, dark(p, 0.15));
      shoe(R, 6, 40, 8);
      R(16, 36, 6, 2, p);
      shoe(R, 16, 38, 8);
    }
    torso(R, k, 10, 12, false);
    const swing = (frame === 1 ? -1 : frame === 2 ? 1 : 0) * 2;
    R(12 + swing, 28, 6, 4, dark(k.shirt, 0.16));
    R(12 + swing, 28, 6, 2, k.shirt);
    R(12 + swing, 32, 6, 2, k.skin);
    const sk = k.skin;
    R(8, 4, 16, 2, sk);
    R(6, 6, 20, 2, sk);
    R(4, 8, 24, 16, sk);
    R(4, 22, 24, 2, dark(sk, 0.1));
    R(6, 24, 20, 2, dark(sk, 0.24));
    R(4, 8, 6, 2, light(sk, 0.18));
    hairSide(R, k);
    // the face is drawn after the hair so no style can grow over it
    R(8, 16, 2, 4, EYE);
    R(8, 16, 1, 1, "#ffffff"); // eye highlight
    R(6, 20, 4, 2, mix(sk, "#ff7c86", 0.38));
    R(18, 14, 3, 6, dark(sk, 0.15)); // the ear, in front of the hair
    R(19, 16, 1, 2, dark(sk, 0.3)); // inner ear
    facialHairSide(R, k);
    accessorySide(R, k);
  }
}

/**
 * Adds a 2 art px outline around opaque pixels, per cell so nothing bleeds between rows
 * (2 art px is one world px at ART = 2 — the same visual weight the old 1 world px rim had).
 * The outline takes a very dark version of the neighbouring colour instead of flat black,
 * which keeps hair, skin and clothes reading as separate shapes.
 */
export function outlineCell(ctx: Ctx, cx: number, cy: number) {
  const img = ctx.getImageData(cx, cy, CELL_W, CELL_H);
  const d = img.data;
  const [dr, dg, db] = rgb("#120e1c");
  // two dilation passes grow the rim 2 art px out from the silhouette
  for (let pass = 0; pass < 2; pass++) {
    const src = new Uint8ClampedArray(d);
    const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < CELL_W && y < CELL_H && src[(y * CELL_W + x) * 4 + 3] >= 200 ? (y * CELL_W + x) * 4 : -1);
    for (let y = 0; y < CELL_H; y++)
      for (let x = 0; x < CELL_W; x++) {
        const i = (y * CELL_W + x) * 4;
        if (src[i + 3] >= 200) continue;
        const n = [at(x, y + 1), at(x - 1, y), at(x + 1, y), at(x, y - 1)].find((v) => v >= 0);
        if (n === undefined) continue;
        const t = 0.7;
        d[i] = src[n] + (dr - src[n]) * t;
        d[i + 1] = src[n + 1] + (dg - src[n + 1]) * t;
        d[i + 2] = src[n + 2] + (db - src[n + 2]) * t;
        d[i + 3] = 255;
      }
  }
  ctx.putImageData(img, cx, cy);
}

/** Draws the whole 3x4 sheet (rows: down, left, right, up; columns: idle, step A, step B). */
export function drawSheet(ctx: Ctx, k: Look) {
  const tmp = document.createElement("canvas");
  tmp.width = CELL_W;
  tmp.height = CELL_H;
  const tctx = tmp.getContext("2d", { willReadFrequently: true })!;
  for (let f = 0; f < 3; f++) {
    for (const dir of [0, 1, 3]) drawChar(ctx, f * CELL_W, dir * CELL_H, dir, f, k);
    // right-facing = mirrored left-facing
    tctx.clearRect(0, 0, CELL_W, CELL_H);
    drawChar(tctx, 0, 0, 1, f, k);
    ctx.save();
    ctx.translate(f * CELL_W + CELL_W, 2 * CELL_H);
    ctx.scale(-1, 1);
    ctx.drawImage(tmp, 0, 0);
    ctx.restore();
  }
  for (let r = 0; r < 4; r++) for (let f = 0; f < 3; f++) outlineCell(ctx, f * CELL_W, r * CELL_H);
}
