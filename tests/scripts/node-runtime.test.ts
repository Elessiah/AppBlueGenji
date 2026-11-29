import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "@jest/globals";
import { readSource } from "../helpers/read-source";

/**
 * Une seule version de Node partout (docs/features/NODE_RUNTIME.md) : la
 * version minimale annoncée, les types, le CI et le bump à la fusion. Monter de
 * version, c'est changer tous ces endroits ensemble — ce test signale celui
 * qu'on aurait oublié.
 */
type Manifest = { engines?: { node?: string }; devDependencies?: Record<string, string> };
type Lockfile = { packages: Record<string, { engines?: { node?: string }; version?: string }> };

const manifest = JSON.parse(readSource("package.json")) as Manifest;
const lockfile = JSON.parse(readSource("package-lock.json")) as Lockfile;

function nodeVersions(source: string): string[] {
  return [...source.matchAll(/node-version:\s*(\S+)/g)].map((match) => match[1] ?? "");
}

describe("version de Node", () => {
  it("engines_packageJson_requiresNode24", () => {
    expect(manifest.engines).toEqual({ node: ">=24" });
  });

  it("engines_lockfileRoot_matchesPackageJson", () => {
    expect(lockfile.packages[""]?.engines).toEqual({ node: ">=24" });
  });

  it("typesNode_devDependency_targetsNode24", () => {
    expect(manifest.devDependencies?.["@types/node"]).toBe("^24");
    expect(lockfile.packages["node_modules/@types/node"]?.version).toMatch(/^24\./);
  });

  it("setupAction_nodeVersion_is24", () => {
    expect(nodeVersions(readSource(".github/actions/setup/action.yml"))).toEqual(["'24'"]);
  });

  it("versionBump_nodeVersion_is24", () => {
    expect(nodeVersions(readSource(".github/workflows/version-bump.yml"))).toEqual(["'24'"]);
  });

  it("workflows_noNodeVersionLeftBehind_onlyNode24", () => {
    const workflows = readdirSync(join(__dirname, "..", "..", ".github", "workflows")).filter((name) => name.endsWith(".yml"));
    const versions = workflows.flatMap((name) => nodeVersions(readSource(`.github/workflows/${name}`)));

    expect(versions.filter((version) => version !== "'24'")).toEqual([]);
  });
});
