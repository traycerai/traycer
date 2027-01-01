#!/usr/bin/env node
/**
 * Prints what a browser downloads before the first screen of a finished web
 * build: files, and bytes as the server sends them (brotli). To run by hand;
 * no job reads it.
 *
 *   node scripts/start-size.mjs [dist] [chunk ...]
 *
 * Each `chunk` is the start of a file name, such as `epic-surface`: what that
 * part needs beyond the app is printed too, its scripts only.
 */
import { readdirSync, readFileSync } from "node:fs";
import {
  basename,
  dirname,
  join,
  normalize,
  relative,
  resolve,
} from "node:path";
import { brotliCompressSync } from "node:zlib";

const [dist = "dist", ...chunks] = process.argv.slice(2);
const root = resolve(dist);
const files = new Set(
  readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name))),
);
const read = (file) => readFileSync(join(root, file), "utf8");
// Files name each other by lasting names; the page's map says which file each is.
const importMap = new Map(
  Object.entries(
    JSON.parse(
      /<script type="importmap"[^>]*>([^<]*)</.exec(read("index.html"))[1],
    ).imports,
  ).map(([name, file]) => [name.slice(1), file.slice(1)]),
);
const isScript = (file) => /\.m?js$/.test(file);

const FIXED_IMPORT = /(?:\bimport|\bfrom)\s*["'](\.{1,2}\/[^"']+)["']/g;
const LATER_IMPORT = /\bimport\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]/g;
// Every script and stylesheet Vite fetches along with a file's later imports.
const FETCHED_WITH = /["'`]\/?(app-assets\/[^"'`]+\.(?:m?js|css))["'`]/g;

function named(file, pattern) {
  return [...read(file).matchAll(pattern)]
    .map((match) => normalize(join(dirname(file), match[1])))
    .map((name) => importMap.get(name) ?? name)
    .filter((name) => files.has(name));
}

/** `starts` and everything they import before they can run. */
function closure(starts) {
  const seen = new Set();
  const open = [...starts];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (isScript(file)) open.push(...named(file, FIXED_IMPORT));
  }
  return seen;
}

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

const page = read("index.html");
const pageRefs = [...page.matchAll(/(?:src|href)="\/([^"]+)"/g)]
  .map((match) => match[1])
  .filter((file) => files.has(file));
const first = closure(pageRefs);
print("First page and entry", new Set(["index.html", ...first]));

const entries = [...first].filter(isScript);
const app = closure([
  ...entries.flatMap((file) => named(file, LATER_IMPORT)),
  ...entries.flatMap((file) =>
    [...read(file).matchAll(FETCHED_WITH)]
      .map((match) => match[1])
      .filter((name) => files.has(name)),
  ),
]).difference(first);
print("The app, before the first screen", app);

for (const chunk of chunks) {
  const starts = [...files].filter(
    (file) => isScript(file) && basename(file).startsWith(`${chunk}-`),
  );
  if (starts.length === 0) throw new Error(`No file starts with ${chunk}-`);
  print(
    `${chunk}, beyond the app`,
    closure(starts).difference(first).difference(app),
  );
}
