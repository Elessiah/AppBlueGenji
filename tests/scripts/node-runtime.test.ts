import { readdirSync } from "node:fs";
import { join, relative } from "node:path";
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

const ROOT = join(__dirname, "..", "..");

function nodeVersions(source: string): string[] {
  return [...source.matchAll(/node-version:\s*(\S+)/g)].map((match) => match[1] ?? "");
}

/** Chemins (depuis la racine) des fichiers YAML d'un dossier, sous-dossiers compris. */
function yamlFiles(dir: string, names: RegExp): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: "utf8" })
    .filter((name) => names.test(name))
    .map((name) => relative(ROOT, join(ROOT, dir, name)).replaceAll("\\", "/"));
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

  it("workflows_ymlAndYaml_onlyNode24", () => {
    const workflows = yamlFiles(".github/workflows", /\.ya?ml$/);
    const versions = workflows.flatMap((path) => nodeVersions(readSource(path)));

    expect(workflows).toContain(".github/workflows/ci.yml");
    expect(versions.filter((version) => version !== "'24'")).toEqual([]);
  });

  it("actions_everyActionYml_onlyNode24", () => {
    const actions = yamlFiles(".github/actions", /(^|[/\\])action\.ya?ml$/);
    const versions = actions.flatMap((path) => nodeVersions(readSource(path)));

    expect(actions).toContain(".github/actions/setup/action.yml");
    expect(versions.filter((version) => version !== "'24'")).toEqual([]);
  });

  it("changesJob_ciWorkflow_pinsNode24", () => {
    const ci = readSource(".github/workflows/ci.yml");
    const changesJob = ci.slice(ci.indexOf("\n  changes:"), ci.indexOf("\n  lint:"));

    expect(changesJob).toContain("uses: actions/setup-node@");
    expect(nodeVersions(changesJob)).toEqual(["'24'"]);
  });

  it("readme_prerequisite_saysNode24", () => {
    const readme = readSource("README.md");

    expect(readme).toContain("Node.js 24+");
    expect(readme).not.toContain("Node.js 20");
  });
});

/**
 * Versions épinglées dont l'`action.yml` déclare `runs.using: node24` (lu sur
 * GitHub). En épingler une autre, c'est l'ajouter ici après l'avoir lu.
 */
const NODE24_ACTIONS = new Set([
  "actions/checkout@fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09", // v5.1.0
  "actions/setup-node@a0853c24544627f65ddf259abe73b1d18a591444", // v5.0.0
  "actions/cache@caa296126883cff596d87d8935842f9db880ef25", // v5.1.0
  "actions/upload-artifact@b7c566a772e6b6bfb58ed0dc250532a479d7789f", // v6.0.0
]);

const githubYaml = [
  ...yamlFiles(".github/workflows", /\.ya?ml$/),
  ...yamlFiles(".github/actions", /(^|[/\\])action\.ya?ml$/),
].map(readSource).join("\n");

const remoteUses = [...githubYaml.matchAll(/uses:\s*([^\s#]+)/g)]
  .map((match) => match[1] ?? "")
  .filter((target) => !target.startsWith("./"));

describe("actions GitHub", () => {
  it("actions_everyUses_pinnedByFullSha", () => {
    expect(remoteUses.length).toBeGreaterThan(0);
    expect(remoteUses.filter((target) => !/@[0-9a-f]{40}$/.test(target))).toEqual([]);
  });

  it("actions_everyPinnedUses_onNode24AllowList", () => {
    expect(remoteUses.filter((target) => !NODE24_ACTIONS.has(target))).toEqual([]);
  });

  it("workflows_nodeVersionFile_notUsed", () => {
    expect(githubYaml).not.toContain("node-version-file");
  });
});
