// Monaco carries its own copy of DOMPurify, so `overrides` in package.json cannot update it.
// The open advisories against that copy (GHSA-qm7q-q8h9-jg8q, GHSA-hrxw-jjj6-2g2j) need the option
// SAFE_FOR_TEMPLATES. This check fails when that stops being true for the installed Monaco or for
// our own code, and says when a fixed Monaco is installed. See docs/MONACO_DOMPURIFY.md.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FIXED = [3, 5, 0];

const monaco = JSON.parse(readFileSync(join(root, "node_modules/monaco-editor/package.json"), "utf8"));
const declared = monaco.dependencies?.dompurify ?? "unknown";
const parts = declared.split(".").map(Number);
const fixed = parts.every(Number.isInteger) && FIXED.map((n, i) => parts[i] - n).find((d) => d !== 0) >= 0;
const isFixed = fixed || declared === FIXED.join(".");
console.log(`monaco-editor ${monaco.version}, DOMPurify inside: ${declared}`);

const files = (dir) =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && /\.(m?js|tsx?)$/.test(e.name))
    .map((e) => join(e.parentPath, e.name));

const problems = [];

// In the bundle that the browser loads, the option may be read by DOMPurify, never set.
let reads = 0;
for (const file of files(join(root, "node_modules/monaco-editor/min/vs"))) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(/SAFE_FOR_TEMPLATES/g)) {
    const around = text.slice(Math.max(0, m.index - 12), m.index + 30);
    if (/\.SAFE_FOR_TEMPLATES\s*\|\|\s*(!1|false)/.test(around)) reads += 1;
    else problems.push(`${relative(root, file)}: SAFE_FOR_TEMPLATES is used in a new way: ${around}`);
  }
}
if (!isFixed && reads === 0) problems.push("DOMPurify was not found in the bundle: this check no longer sees what it checks");

// Our own code must not hand HTML to Monaco's renderer or use the vulnerable option.
for (const file of files(join(root, "src"))) {
  const m = readFileSync(file, "utf8").match(/SAFE_FOR_TEMPLATES|supportHtml|dangerouslySetInnerHTML/);
  if (m) problems.push(`${relative(root, file)}: ${m[0]} needs a review, see docs/MONACO_DOMPURIFY.md`);
}

if (problems.length) {
  console.error(problems.join("\n"));
  process.exit(1);
}
console.log(isFixed ? "This Monaco has the fix: this check and the document can be removed." : "The vulnerable option is not used anywhere.");
