import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// Runs on a built package (`pnpm build && pnpm test`): without dist/ there is nothing to check.
const root = fileURLToPath(new URL("..", import.meta.url).href);
const built = existsSync(resolve(root, "dist"));

describe.skipIf(!built)("packaging", () => {
  const pkg = JSON.parse(readFileSync(resolve(root, "package.json"), "utf8"));
  const entry = pkg.exports["."] as Record<string, string>;

  it("serves Metro and require() the CommonJS file and import the ESM one", () => {
    expect(entry["react-native"]).toBe("./dist/index.js");
    expect(entry.require).toBe("./dist/index.js");
    expect(entry.import).toBe("./dist/esm/index.js");
    expect(pkg.main).toBe(entry.require);
    expect(pkg.module).toBe(entry.import);
    for (const t of [entry.import, entry.require, entry.default, pkg.main, pkg.module]) {
      expect(existsSync(resolve(root, t as string)), t).toBe(true);
    }
  });

  it("marks dist/esm as ESM so Node does not read it as CommonJS", () => {
    const m = JSON.parse(readFileSync(resolve(root, "dist/esm/package.json"), "utf8"));
    expect(m.type).toBe("module");
  });

  it("ships a source map next to both builds", () => {
    for (const t of [entry.import, entry.require]) {
      expect(existsSync(resolve(root, `${t}.map`)), `${t}.map`).toBe(true);
    }
  });

  it("imports with an explicit extension everywhere, so Node can load the ESM build", () => {
    const esm = readFileSync(resolve(root, "dist/esm/index.js"), "utf8");
    expect(esm).not.toMatch(/from\s*["']\.\/[^"']*(?<!\.js)["']/);
  });
});
