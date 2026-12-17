/**
 * bun protocol/scripts/generate-search-fold.mjs /path/to/allkeys-4.0.0.txt [--check]
 * Source: https://www.unicode.org/Public/UCA/4.0.0/allkeys-4.0.0.txt
 * Reproducible from pinned DUCET and the measured MySQL override file.
 * In traycerai/traycer-internal, packages/common/scripts/measure-search-fold.mjs
 * reads this DUCET file and compares each non-surrogate BMP scalar's weight to
 * a local MySQL utf8mb4_unicode_ci VARCHAR column. It records the differences
 * in protocol/scripts/search-fold-mysql-overrides.json in this repository.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { foldSearchBaseline } from "../src/common/search-fold-baseline.ts";
import {
  readDucet,
  sourceWeights,
  SOURCE_SHA,
  quoteSearchFoldString,
} from "./search-fold-source.mjs";

const inputPath = process.argv[2];
if (inputPath === undefined) {
  throw new Error(
    "Usage: bun generate-search-fold.mjs /path/to/allkeys-4.0.0.txt [--check]",
  );
}
const source = readDucet(inputPath);
const overridePath = new URL(
  "./search-fold-mysql-overrides.json",
  import.meta.url,
);
const measured = JSON.parse(readFileSync(overridePath, "utf8"));
if (
  measured.sourceSha256 !== SOURCE_SHA ||
  measured.collation !== "utf8mb4_unicode_ci"
) {
  throw new Error("Measured overrides target a different source/collation");
}
const overrides = new Map(measured.overrides);
const rows = [];
const known = new Set();
const atoms = new Map();
for (let point = 0; point <= 0xffff; point += 1) {
  if (point >= 0xd800 && point <= 0xdfff) continue;
  const input = String.fromCodePoint(point);
  if (source.has(point)) known.add(input);
  const override = overrides.get(point);
  const weights =
    override === undefined
      ? sourceWeights(point, source)
      : [...override.matchAll(/.{4}/gu)].map(([hex]) =>
          Number.parseInt(hex, 16),
        );
  rows.push({ input, weights });
  if (weights.length !== 1) continue;
  const candidates = atoms.get(weights[0]) ?? [];
  candidates.push(input);
  atoms.set(weights[0], candidates);
}
// Prefer baseline-stable scalars as primary representatives, preserving
// ordinary ASCII keys without shipping the whole MySQL weight table.
const representatives = new Map();
for (const [weight, candidates] of atoms) {
  const stable = candidates.filter((char) => foldSearchBaseline(char) === char);
  const choices = stable.length > 0 ? stable : candidates;
  choices.sort((left, right) => left.codePointAt(0) - right.codePointAt(0));
  representatives.set(weight, choices[0]);
}
function canonical(weights) {
  let output = "";
  for (let index = 0; index < weights.length; index += 1) {
    const weight = weights[index];
    if (weight >= 0xfb40 && weight < 0xfffd) {
      // UCA 4 implicit two-element weights. Recover the scalar instead of
      // shipping the unified ideographs (or inventing collision-prone tokens).
      let base = 0xfbc0;
      if (weight < 0xfb80) base = 0xfb40;
      else if (weight < 0xfbc0) base = 0xfb80;
      const tail = weights[++index];
      if (tail === undefined || tail < 0x8000) {
        throw new Error("Bad implicit weight");
      }
      const point = ((weight - base) << 15) + (tail & 0x7fff);
      output += String.fromCodePoint(point);
    } else {
      const representative = representatives.get(weight);
      if (representative === undefined) {
        throw new Error(`No representative for ${weight.toString(16)}`);
      }
      output += representative;
    }
  }
  return output;
}

// MySQL unicode_ci does not apply contractions or normalize Hangul. Unknown
// BMP scalars retain implicit identity weights; supplementary equality and
// PAD SPACE are handled explicitly by the runtime, separately from LIKE.
const singles = new Map();
for (const { input, weights } of rows) {
  const output = canonical(weights);
  const baseline = known.has(input) ? foldSearchBaseline(input) : input;
  if (output !== baseline) singles.set(input, output);
}
const points = [...known]
  .map((char) => char.codePointAt(0))
  .sort((a, b) => a - b);
const ranges = [];
for (const point of points) {
  const previous = ranges.at(-1);
  if (previous !== undefined && previous[1] + 1 === point) previous[1] = point;
  else ranges.push([point, point]);
}

function emit(name, entries) {
  const lines = [...entries]
    .sort(([left], [right]) => {
      if (left < right) return -1;
      if (left > right) return 1;
      return 0;
    })
    .map(([input, output]) => {
      const left = quoteSearchFoldString(input);
      const right = quoteSearchFoldString(output);
      const line = `  [${left}, ${right}],`;
      return line.length <= 80
        ? line
        : `  [\n    ${left},\n    ${right},\n  ],`;
    });
  return `export const ${name}: ReadonlyMap<string, string> = new Map([\n${lines.join("\n")}\n]);\n`;
}
const weightPages = [...new Set(points.map((point) => point >>> 8))];
const rangeLines = ranges
  .map(([start, end]) => `  [0x${start.toString(16)}, 0x${end.toString(16)}],`)
  .join("\n");
const licensePath = "../src/common/search-fold-data.LICENSE";
const licenseLines = readFileSync(new URL(licensePath, import.meta.url), "utf8")
  .trimEnd()
  .split("\n")
  .map((line) => (line.length === 0 ? " *" : ` * ${line}`));
const unformatted = [
  "/*! @license Unicode-3.0",
  ...licenseLines,
  " */",
  "// Generated by protocol/scripts/generate-search-fold.mjs. Do not edit.",
  `// Unicode DUCET 4.0.0, SHA-256 ${SOURCE_SHA}`,
  "// MySQL utf8mb4_unicode_ci; measured overrides in scripts/search-fold-mysql-overrides.json.",
  "",
  emit("SEARCH_FOLD_SCALARS", singles),
  "// MySQL UCA4 allocates weights for exactly the pages containing DUCET singles.",
  "export const SEARCH_LIKE_WEIGHT_PAGES: ReadonlySet<number> = new Set([",
  ...weightPages.map((page) => `  0x${page.toString(16)},`),
  "]);",
  "",
  "export const SEARCH_FOLD_BASELINE_RANGES: readonly (readonly [number, number])[] = [",
  rangeLines,
  "];",
  "",
].join("\n");
const dataPath = new URL("../src/common/search-fold-data.ts", import.meta.url);
const formatted = spawnSync(
  process.execPath,
  ["x", "--no-install", "oxfmt", "--stdin-filepath", fileURLToPath(dataPath)],
  {
    cwd: new URL("../..", import.meta.url),
    input: unformatted,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "inherit"],
  },
);
if (formatted.error) throw formatted.error;
if (formatted.status !== 0)
  throw new Error("Could not format search-fold data");
const output = formatted.stdout;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const inputFiles = [
  "generate-search-fold.mjs",
  "search-fold-source.mjs",
  "search-fold-mysql-overrides.json",
  "../src/common/search-fold-baseline.ts",
  licensePath,
];
const manifest = {
  sourceSha256: SOURCE_SHA,
  dataSha256: sha256(output),
  inputs: Object.fromEntries(
    inputFiles.map((file) => [
      file,
      sha256(readFileSync(new URL(file, import.meta.url))),
    ]),
  ),
};
const manifestPath = new URL(
  "./search-fold-generated-manifest.json",
  import.meta.url,
);
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
if (process.argv.includes("--check")) {
  if (
    readFileSync(dataPath, "utf8") !== output ||
    readFileSync(manifestPath, "utf8") !== manifestText
  ) {
    throw new Error(
      "Search-fold data/manifest differs from pinned generator inputs; regenerate",
    );
  }
} else {
  writeFileSync(dataPath, output);
  writeFileSync(manifestPath, manifestText);
}
console.log(
  `${singles.size} scalar exceptions; ${ranges.length} membership ranges`,
);
