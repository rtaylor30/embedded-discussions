// A deliberately small linker for this project's local, named, unaliased ESM imports.
// Keep the public exports in index.mjs. Unsupported syntax fails the build.
import { readFile, mkdir, writeFile } from "node:fs/promises";

const parts = [], seen = new Set();
async function visit(file) {
  if (seen.has(file)) return;
  seen.add(file);
  let code = await readFile(new URL("./src/" + file, import.meta.url), "utf8");
  const imports = /^import \{ [\w, ]+ \} from "\.\/([\w]+\.mjs)";\n/gm;
  for (const [,child] of code.matchAll(imports)) await visit(child);
  code = code.replace(imports, "");
  if (file === "index.mjs") code = code.replace(/^(export \{ [\w, ]+ \}) from "\.\/[\w]+\.mjs";/gm,"$1;");
  else code = code.replace(/^export (?=(?:function|class|const) )/gm, "");
  if (/^\s*import\b|\bfrom\s+["']\.\//m.test(code)) throw new SyntaxError("Unsupported import in " + file);
  parts.push("// src/" + file + "\n" + code.trim());
}
await visit("index.mjs");
const output = parts.join("\n\n") + "\n";
await import("data:text/javascript," + encodeURIComponent(output));
await mkdir(new URL("./dist/",import.meta.url), { recursive:true });
await writeFile(new URL("./dist/embedded-discussions.mjs",import.meta.url),output);
console.log("Built dist/embedded-discussions.mjs (" + Buffer.byteLength(output) + " bytes)");
