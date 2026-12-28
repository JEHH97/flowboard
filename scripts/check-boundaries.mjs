import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
const roots = ["apps/web/src", "apps/api/src", "packages/shared/src"];
const violations = [];
async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(file);
    else if (/\.(ts|tsx)$/.test(entry.name)) await check(file);
  }
}
async function check(file) {
  const text = await readFile(file, "utf8");
  const imports = [...text.matchAll(/from\s+["']([^"']+)["']/g)].map(
    (m) => m[1],
  );
  for (const spec of imports) {
    if (!spec.startsWith(".")) continue;
    const target = path.normalize(path.join(path.dirname(file), spec));
    if (
      file.includes("apps/web/src/shared/") &&
      target.includes("apps/web/src/features/")
    )
      violations.push(`${file} -> ${spec}: shared must not import features`);
    if (
      file.includes("apps/web/src/features/") &&
      target.includes("apps/web/src/app/")
    )
      violations.push(
        `${file} -> ${spec}: features must not import app routes`,
      );
    if (
      file.includes("apps/api/src/platform/") &&
      target.includes("apps/api/src/modules/")
    )
      violations.push(`${file} -> ${spec}: platform must not import modules`);
    if (
      file.startsWith("packages/shared/") &&
      (target.includes("apps/") || ["react", "next", "fastify"].includes(spec))
    )
      violations.push(
        `${file} -> ${spec}: shared contracts stay framework-free`,
      );
  }
}
for (const root of roots) await walk(root);
if (violations.length) {
  console.error(violations.join("\n"));
  process.exit(1);
}
console.log("Architecture boundaries OK");
