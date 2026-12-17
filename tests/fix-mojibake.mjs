// One-shot repair: find and repair UTF-8 text that PowerShell's ANSI round-trip double-encoded.
// Reads each file as UTF-8, replaces known mojibake sequences, writes back as UTF-8 without BOM.
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const files = [
  "customer.js", "counter.js", "styles.css", "index.html", "counter.html",
  "utils.js", "sync.js", "menu-data.js", "README.md", "contract.md", "phase-state.md"
];
// Mojibake (UTF-8 bytes read as Windows-1252) -> intended character.
const pairs = [
  ["\u00e2\u20ac\u00a2", "\u2022"],   // â€¢ -> bullet
  ["\u00e2\u20ac\u201d", "\u2014"],   // â€” -> em dash
  ["\u00e2\u20ac\u201c", "\u2013"],   // â€“ -> en dash
  ["\u00e2\u20ac\u00a6", "\u2026"],   // â€¦ -> ellipsis
  ["\u00c3\u2014", "\u00d7"],         // Ã— -> multiplication sign
  ["\u00e2\u20ac\u0153", "\u201c"],   // â€œ -> left double quote
  ["\u00e2\u20ac\u009d", "\u201d"],   // â€ -> right double quote
  ["\u00e2\u20ac\u02dc", "\u2018"],
  ["\u00e2\u20ac\u2122", "\u2019"],
  ["\u00c2\u00a0", "\u00a0"]
];

for (const file of files) {
  const full = path.join(root, file);
  if (!fs.existsSync(full)) continue;
  let text = fs.readFileSync(full, "utf8");
  let changes = 0;
  for (const [bad, good] of pairs) {
    if (text.includes(bad)) {
      changes += text.split(bad).length - 1;
      text = text.split(bad).join(good);
    }
  }
  if (changes > 0) {
    fs.writeFileSync(full, text, "utf8");
    console.log(file + ": repaired " + changes + " mojibake sequence(s)");
  } else {
    console.log(file + ": clean");
  }
}
