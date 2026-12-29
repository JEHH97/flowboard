import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

/**
 * Architecture boundaries, enforced in `npm run check`.
 *
 * Web (apps/web/src):
 * - Dependencies point app -> features -> shared. Shared code never
 *   imports a feature; features never import app routes.
 * - Cross-feature imports are forbidden except through the target
 *   feature's public contract, `features/<name>/index.ts`, which
 *   lists exactly what other features may use. The board screen is
 *   the composition point, but it composes contracts, not internals.
 * - App routes likewise enter a feature only through its index.
 *
 * API (apps/api/src):
 * - Platform code never imports a domain module.
 * - Cross-module imports are forbidden except through the target
 *   module's service contract, `modules/<name>/service.ts`.
 *   Orchestration adapters (api-public, jobs) follow the same rule:
 *   they call services, never another module's routes or internals.
 *   Composition roots (apps/api/src/*.ts) wire modules together.
 *
 * Shared contracts (packages/shared) stay framework-free and never
 * import an app.
 *
 * There is no allowlist beyond these contracts: a new cross-domain
 * need is met by exporting it from the owner's index/service, which
 * keeps the dependency explicit and reviewable.
 */
const roots = ["apps/web/src", "apps/api/src", "packages/shared/src"];
const violations = [];

async function walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(file);
    else if (/\.(ts|tsx)$/.test(entry.name)) await check(file);
  }
}

/** Import specifiers from `from "..."`, `export ... from` and `import("...")`. */
function specifiers(text) {
  return [
    ...text.matchAll(/from\s+["']([^"']+)["']/g),
    ...text.matchAll(/import\s*\(\s*["']([^"']+)["']\s*\)/g),
  ].map((match) => match[1]);
}

/** Path segments of `file` relative to `root`, or null when outside. */
function segments(file, root) {
  const relative = path.relative(root, file);
  if (relative.startsWith("..")) return null;
  return relative.split(path.sep);
}

function checkWeb(file, target, spec) {
  const source = segments(file, "apps/web/src");
  const dest = segments(target, "apps/web/src");
  if (!source || !dest) return;
  if (source[0] === "shared" && dest[0] === "features")
    violations.push(`${file} -> ${spec}: shared must not import features`);
  if (source[0] === "features" && dest[0] === "app")
    violations.push(`${file} -> ${spec}: features must not import app routes`);
  if (dest[0] !== "features") return;
  const sourceFeature = source[0] === "features" ? source[1] : null;
  if (sourceFeature === dest[1]) return;
  // Cross-feature (or app -> feature): only the public contract,
  // features/<name> or features/<name>/index.
  const isContract =
    dest.length === 2 || (dest.length === 3 && dest[2] === "index");
  if (!isContract)
    violations.push(
      `${file} -> ${spec}: cross-feature imports must go through ` +
        `features/${dest[1]}/index.ts (the public contract)`,
    );
}

function checkApi(file, target, spec) {
  const source = segments(file, "apps/api/src");
  const dest = segments(target, "apps/api/src");
  if (!source || !dest) return;
  if (source[0] === "platform" && dest[0] === "modules")
    violations.push(`${file} -> ${spec}: platform must not import modules`);
  if (source[0] !== "modules" || dest[0] !== "modules") return;
  if (source[1] === dest[1]) return;
  // Cross-module: only the service contract, modules/<name>/service.
  const isContract = dest.length === 3 && dest[2] === "service";
  if (!isContract)
    violations.push(
      `${file} -> ${spec}: cross-module imports must go through ` +
        `modules/${dest[1]}/service.ts (the service contract)`,
    );
}

async function check(file) {
  const text = await readFile(file, "utf8");
  for (const spec of specifiers(text)) {
    if (!spec.startsWith(".")) {
      if (
        file.startsWith("packages/shared/") &&
        ["react", "next", "fastify"].includes(spec)
      )
        violations.push(
          `${file} -> ${spec}: shared contracts stay framework-free`,
        );
      continue;
    }
    const target = path
      .normalize(path.join(path.dirname(file), spec))
      .replace(/\.(js|ts|tsx)$/, "");
    if (file.startsWith("apps/web/")) checkWeb(file, target, spec);
    if (file.startsWith("apps/api/")) checkApi(file, target, spec);
    if (file.startsWith("packages/shared/") && target.includes("apps/"))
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
