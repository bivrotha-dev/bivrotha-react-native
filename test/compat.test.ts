// DX-49, DX-Q9: the tested-versions table of the README is the compat.json the CI workflows read,
// and the package declares the optional peer ranges the docs state.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (f: string) =>
  readFileSync(fileURLToPath(new URL(`../${f}`, import.meta.url)), "utf8");
const compat = JSON.parse(read("compat.json")) as {
  expo: {
    sdk: number;
    reactNative: string;
    newArch: boolean[];
    hermes: boolean;
    expoGo: boolean;
    devBuild: boolean;
  }[];
};
const yes = (b: boolean) => (b ? "yes" : "no");

/** The rows the README table must hold for compat.json. */
function rows(): string[] {
  return compat.expo.map((e) => {
    const arch = e.newArch.length === 2 ? "on and off" : e.newArch[0] ? "on" : "off";
    const cells = [e.sdk, e.reactNative, arch, yes(e.hermes), yes(e.expoGo), yes(e.devBuild)];
    return `| ${cells.join(" | ")} |`;
  });
}

describe("compat.json", () => {
  it("is what the README's tested-versions table lists, exactly", () => {
    const readme = read("README.md");
    const block = readme.split("<!-- compat:begin -->")[1]?.split("<!-- compat:end -->")[0] ?? "";
    expect(block.split("\n").filter((l) => /^\| \d/.test(l))).toEqual(rows());
    expect(block).toContain(
      "| Expo SDK | React Native | New Architecture | Hermes | Expo Go | Development build |",
    );
  });

  it("states that the package runs in Expo Go", () => {
    expect(read("README.md")).toContain("Runs in Expo Go: yes");
    for (const e of compat.expo) expect(e.expoGo).toBe(true);
  });

  it("lists each Expo SDK once, oldest first", () => {
    const sdks = compat.expo.map((e) => e.sdk);
    expect(sdks).toEqual([...new Set(sdks)].sort((a, b) => a - b));
  });
});

describe("package.json peer ranges", () => {
  const pkg = JSON.parse(read("package.json")) as {
    peerDependencies: Record<string, string>;
    peerDependenciesMeta: Record<string, { optional?: boolean }>;
    engines?: Record<string, string>;
  };
  it("declares react-native, expo, react and AsyncStorage, all optional", () => {
    expect(pkg.peerDependencies).toEqual({
      "@react-native-async-storage/async-storage": ">=1.17.0",
      expo: ">=47.0.0",
      react: ">=18.0.0",
      "react-native": ">=0.70.0",
    });
    for (const k of Object.keys(pkg.peerDependencies))
      expect(pkg.peerDependenciesMeta[k]?.optional).toBe(true);
  });
  it("does not disagree with the peer range about the React Native floor", () => {
    expect(pkg.engines?.["react-native"]).toBe(">=0.70.0");
  });
});

describe("the key example", () => {
  it("is bvp_..., never pk_live_", () => {
    expect(read("README.md")).not.toContain("pk_live_");
    expect(read("plugin/withBivrotha.js")).not.toContain("pk_live_");
  });
});
