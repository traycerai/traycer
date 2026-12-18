import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join, matchesGlob, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  quoteSearchFoldString,
  SOURCE_SHA,
} from "../../protocol/scripts/search-fold-source.mjs";

const SCRIPT_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../protocol/scripts",
);
const DATA_PATH = join(SCRIPT_DIR, "../src/common/search-fold-data.ts");
const MANIFEST_PATH = join(SCRIPT_DIR, "search-fold-generated-manifest.json");
const WORKSPACE_ROOT = join(SCRIPT_DIR, "../..");
const GENERATOR_INPUT_PATHS = {
  "generate-search-fold.mjs": join(SCRIPT_DIR, "generate-search-fold.mjs"),
  "search-fold-source.mjs": join(SCRIPT_DIR, "search-fold-source.mjs"),
  "search-fold-mysql-overrides.json": join(
    SCRIPT_DIR,
    "search-fold-mysql-overrides.json",
  ),
  "../src/common/search-fold-baseline.ts": join(
    SCRIPT_DIR,
    "../src/common/search-fold-baseline.ts",
  ),
  "../src/common/search-fold-data.LICENSE": join(
    SCRIPT_DIR,
    "../src/common/search-fold-data.LICENSE",
  ),
};

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("search-fold generated artifact manifest", () => {
  it("pins the committed data to every generator input", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    expect(manifest.sourceSha256).toBe(SOURCE_SHA);
    expect(manifest.dataSha256).toBe(sha256(DATA_PATH));
    expect(Object.keys(manifest.inputs).sort()).toEqual(
      Object.keys(GENERATOR_INPUT_PATHS).sort(),
    );
    for (const [relativePath, path] of Object.entries(GENERATOR_INPUT_PATHS)) {
      expect(manifest.inputs[relativePath]).toBe(sha256(path));
    }
  });

  // This test reads files outside `scripts/`, so Nx caches its result by the
  // `test` target's inputs alone: a file the test pins that is not one of them
  // can change and leave a cached pass in place.
  it("is rerun whenever a file it pins changes: each is an input of the scripts test target", () => {
    const project = JSON.parse(
      readFileSync(join(WORKSPACE_ROOT, "scripts/project.json"), "utf8"),
    );
    const workspaceInputs = project.targets.test.inputs.flatMap((input) =>
      typeof input === "string" && input.startsWith("{workspaceRoot}/")
        ? [input.slice("{workspaceRoot}/".length)]
        : [],
    );
    const pinnedFiles = [
      ...Object.values(GENERATOR_INPUT_PATHS),
      DATA_PATH,
      MANIFEST_PATH,
    ].map((path) => relative(WORKSPACE_ROOT, path));

    for (const file of pinnedFiles)
      expect(
        workspaceInputs.some((glob) => matchesGlob(file, glob)),
        `${file} is not an input of the scripts project's test target`,
      ).toBe(true);
  });

  it("escapes astral UTF-16 code units as well as BMP non-ASCII", () => {
    expect(quoteSearchFoldString("😀")).toBe('"\\ud83d\\ude00"');
    expect(quoteSearchFoldString("é")).toBe('"\\u00e9"');
  });
});
