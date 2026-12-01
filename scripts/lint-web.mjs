// Static checks for bug classes that slipped past tsc and the browser suite once.
// Run: node scripts/lint-web.mjs  (part of scripts/gauntlet.sh)
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../web/src");
const rules = [
  {
    // An expression-bodied effect returns its value to React as the cleanup. Chrome 154 made
    // scrollIntoView() return a Promise and the chat panel crashed the whole UI on the next message.
    id: "effect-returns-value",
    re: /use(?:Layout|Insertion)?Effect\(\(\)\s*=>\s*(?![\s{])/g,
    fix: "give the effect a block body: useEffect(() => { ... }, deps)",
  },
  {
    // An async effect returns a Promise to React as its cleanup: the same crash.
    id: "async-effect",
    re: /use(?:Layout|Insertion)?Effect\(\s*async\b/g,
    fix: "call an async function from inside a synchronous effect",
  },
  {
    // User-visible text goes through the i18n dictionary (AGENTS.md).
    id: "inline-ui-text",
    re: /(?:aria-label|title|placeholder)="[A-Za-z][^"]*\s[^"]*"/g,
    fix: "move the string to web/src/i18n.ts and use t()",
  },
  {
    // Hooks must never be called conditionally behind logical or ternary operators.
    id: "conditional-hook",
    re: /(?:[?&]{2}|\?\s*)\s*use[A-Z]\w*\(/g,
    fix: "call hooks unconditionally at the top level of the component",
  },
];

let bad = 0;
const walk = (dir) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.(tsx?|jsx?)$/.test(f.name)) {
      const src = fs.readFileSync(p, "utf8");
      for (const r of rules) {
        for (const m of src.matchAll(r.re)) {
          const line = src.slice(0, m.index).split("\n").length;
          console.log(`${path.relative(process.cwd(), p)}:${line} ${r.id}: ${r.fix}`);
          bad++;
        }
      }
    }
  }
};
walk(root);

// Cross-file rule: every PET_KINDS name in game/art/pets.ts needs a "pet.<name>" key in
// i18n.ts, and every "pet.*" key needs a PET_KINDS entry. A missing key renders the raw key
// ("pet.bear") as the chip label on Join and in Settings; an extra key is dead copy. Both
// lists are read as source text, like the regex rules above.
{
  const petsFile = path.join(root, "game/art/pets.ts");
  const i18nFile = path.join(root, "i18n.ts");
  const petsSrc = fs.readFileSync(petsFile, "utf8");
  const i18nSrc = fs.readFileSync(i18nFile, "utf8");
  const decl = petsSrc.match(/export const PET_KINDS = \[([^\]]*)\]/);
  const kinds = decl ? [...decl[1].matchAll(/"(\w+)"/g)].map((m) => m[1]) : [];
  const petKeys = [...i18nSrc.matchAll(/"pet\.(\w+)":/g)].map((m) => m[1]);
  const kindsLine = decl ? petsSrc.slice(0, decl.index).split("\n").length : 1;
  const firstPet = i18nSrc.indexOf('"pet.');
  const petLine = firstPet >= 0 ? i18nSrc.slice(0, firstPet).split("\n").length : 1;
  const i18nRel = path.relative(process.cwd(), i18nFile);
  for (const k of kinds)
    if (!petKeys.includes(k)) {
      console.log(`${i18nRel}:${petLine} pet-key-missing: add "pet.${k}" — PET_KINDS (game/art/pets.ts:${kindsLine}) lists it`);
      bad++;
    }
  for (const k of petKeys)
    if (!kinds.includes(k)) {
      console.log(`${i18nRel}:${petLine} pet-key-extra: "pet.${k}" has no PET_KINDS entry in game/art/pets.ts`);
      bad++;
    }
}

console.log(bad ? `${bad} problem(s)` : "web lint clean");
process.exit(bad ? 1 : 0);
