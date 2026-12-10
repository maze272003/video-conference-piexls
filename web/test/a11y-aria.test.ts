// Accessibility: every icon-only button in web/src/ui has an aria-label.
// Run: node --test web/test/a11y-aria.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";

const uiDir = join(process.cwd(), "web/src/ui");
const files = readdirSync(uiDir).filter((f) => f.endsWith(".tsx"));

test("every icon-only button has an aria-label", () => {
  const violations: string[] = [];
  for (const file of files) {
    const src = readFileSync(join(uiDir, file), "utf8");
    // Find all <button ...> ... </button> pairs
    const buttonRe = /<button\b([^>]*)>([\s\S]*?)<\/button>/g;
    let match: RegExpExecArray | null;
    while ((match = buttonRe.exec(src)) !== null) {
      const attrs = match[1];
      const inner = match[2].trim();
      // Strip HTML tags to check for visible text content
      const textOnly = inner.replace(/<[^>]*>/g, "").trim();
      // Skip buttons with visible text content (text is the accessible name)
      if (textOnly.length > 0) continue;
      // Icon-only button: must have aria-label or aria-labelledby
      if (!attrs.includes("aria-label") && !attrs.includes("aria-labelledby")) {
        violations.push(`${file}: icon-only button without aria-label`);
      }
    }
  }
  if (violations.length > 0) {
    assert.fail("Icon-only buttons missing aria-label:\n" + violations.join("\n"));
  }
});
