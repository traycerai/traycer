import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

export const SOURCE_SHA =
  "e97345da79baf2ab6a72304fe84732b5d0c4b4c6adc888679fd17a6a546ec195";

export function readDucet(inputPath) {
  const source = readFileSync(inputPath, "utf8");
  if (createHash("sha256").update(source).digest("hex") !== SOURCE_SHA) {
    throw new Error("Expected unmodified Unicode allkeys-4.0.0.txt");
  }
  const singles = new Map();
  for (const line of source.split("\n")) {
    const match = /^([0-9A-F]+)\s*;\s*(.*)/u.exec(line);
    if (match === null) continue;
    const point = Number.parseInt(match[1], 16);
    const weights = [...match[2].matchAll(/\[[.*]([0-9A-F]+)\./gu)]
      .map((weight) => Number.parseInt(weight[1], 16))
      .filter((weight) => weight !== 0);
    singles.set(point, weights);
  }
  return singles;
}

export function sourceWeights(point, singles) {
  const explicit = singles.get(point);
  if (explicit !== undefined) return explicit;
  let base = 0xfbc0;
  if (point >= 0x4e00 && point <= 0x9fa5) base = 0xfb40;
  else if (point >= 0x3400 && point <= 0x4db5) base = 0xfb80;
  return [base + (point >>> 15), (point & 0x7fff) | 0x8000];
}

export function weightsHex(weights) {
  return weights.map((weight) => weight.toString(16).padStart(4, "0")).join("");
}

// Match UTF-16 code units so supplementary scalars emit escaped surrogate pairs.
export function quoteSearchFoldString(value) {
  return JSON.stringify(value).replace(/[\u007f-\uffff]/g, (char) => {
    return `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`;
  });
}
