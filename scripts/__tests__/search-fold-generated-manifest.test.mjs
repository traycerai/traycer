import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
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

function sha256(path) {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

describe("search-fold generated artifact manifest", () => {
  it("pins the committed data to every generator input", () => {
    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8"));
    const inputPaths = {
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
    };

    expect(manifest.sourceSha256).toBe(SOURCE_SHA);
    expect(manifest.dataSha256).toBe(sha256(DATA_PATH));
    expect(Object.keys(manifest.inputs).sort()).toEqual(
      Object.keys(inputPaths).sort(),
    );
    for (const [relativePath, path] of Object.entries(inputPaths)) {
      expect(manifest.inputs[relativePath]).toBe(sha256(path));
    }
  });

  it("escapes astral UTF-16 code units as well as BMP non-ASCII", () => {
    expect(quoteSearchFoldString("😀")).toBe('"\\ud83d\\ude00"');
    expect(quoteSearchFoldString("é")).toBe('"\\u00e9"');
  });
});
