#!/usr/bin/env node
/**
 * Prints what a browser downloads before the first screen of a finished web
 * build: files, and bytes as the server sends them (brotli). To run by hand;
 * `scripts/check-web-build.mjs` holds every build to a ceiling.
 *
 *   node scripts/start-size.mjs [dist] [chunk ...]
 *
 * Each `chunk` is the start of a file name, such as `epic-surface`: what that
 * part needs beyond the app is printed too, its scripts only.
 */
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { brotliCompressSync } from "node:zlib";
import { readWebStart } from "./web-start.mjs";

const [dist = "dist", ...chunks] = process.argv.slice(2);
const root = resolve(dist);
const { files, first, app, closure } = readWebStart(root);

const sizes = new Map();
function compressed(file) {
  if (!sizes.has(file)) {
    sizes.set(
      file,
      brotliCompressSync(readFileSync(join(root, file))).byteLength,
    );
  }
  return sizes.get(file);
}

function print(label, set) {
  const bytes = [...set].reduce((sum, file) => sum + compressed(file), 0);
  const kilobytes = Math.round(bytes / 1000).toLocaleString("en-US");
  console.log(`${label}: ${set.size} files, ${kilobytes} KB`);
}

print("First page and entry", first);
print("The app, before the first screen", app);

for (const chunk of chunks) {
  const starts = [...files].filter(
    (file) => /\.m?js$/.test(file) && basename(file).startsWith(`${chunk}-`),
  );
  if (starts.length === 0) throw new Error(`No file starts with ${chunk}-`);
  print(
    `${chunk}, beyond the app`,
    closure(starts).difference(first).difference(app),
  );
}
