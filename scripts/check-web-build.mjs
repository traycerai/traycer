// Fails when a finished build of the website (`clients/web/dist`)
// holds something that must never be public, or lacks a file it cannot go out
// without. Run it on the real build: a test with a stubbed entry cannot show
// what the bundler left in.
//
//   node scripts/check-web-build.mjs <folder>
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { readWebStart } from "../clients/web/scripts/web-start.mjs";

/** Text no file may hold, and what finding it means. */
const FORBIDDEN_TEXT = [
  ["iap-service-account", "the login wall's key file"],
  ["/__traycer/dev-host", "the development computer lookup"],
];
/**
 * What the page server needs to serve any page: the page, its sandbox loader,
 * and the safety headers it sends with every answer.
 */
const REQUIRED_FILES = [
  "index.html",
  "sandbox/index.html",
  "page-headers.json",
];
const FORBIDDEN_FILE = "keys/iap-service-account.json";
/** A Settings page in a script of its own, named after its route file. */
const SPLIT_ROUTE_FILE = /^app-assets\/settings\.[^/]+\.js$/;
/** A sibling rule that any element can match. */
const ANY_SIBLING = /[+~]\s*\*(?![\w/])/;
/** The comment a bundler ends a file with when it wrote a source map. */
const SOURCE_MAP_LINK = /[#@]\s*sourceMappingURL=\S+\s*(?:\*\/)?\s*$/;

/**
 * What may load before the first screen, for everyone, on every new release.
 * `node scripts/start-size.mjs dist` in `clients/web` prints what does.
 */
const MOST_START_FILES = 200;
const MOST_START_BYTES = 16_500_000;

const [root] = process.argv.slice(2);
if (root === undefined) {
  console.error("usage: node scripts/check-web-build.mjs <folder>");
  process.exit(2);
}

const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name));
const names = files.map((file) => relative(root, file).split(sep).join("/"));

const problems = [];
for (const name of REQUIRED_FILES) {
  if (!names.includes(name)) problems.push(`${name} is missing`);
}
// A build that stops splitting its pages still works, and sends every one of
// them before the first screen.
if (!names.some((name) => SPLIT_ROUTE_FILE.test(name))) {
  problems.push("no page was split off (no app-assets/settings.<page> script)");
}
files.forEach((file, index) => {
  const name = names[index];
  if (name === FORBIDDEN_FILE || name.endsWith(`/${FORBIDDEN_FILE}`)) {
    problems.push(`${name}: the login wall's key file`);
  }
  if (name.endsWith(".map")) problems.push(`${name}: a source map`);
  const bytes = readFileSync(file);
  if (
    /\.(?:css|m?js)$/.test(name) &&
    SOURCE_MAP_LINK.test(bytes.toString("utf8"))
  ) {
    problems.push(`${name}: names its source map`);
  }
  if (name.endsWith(".css") && ANY_SIBLING.test(bytes.toString("utf8"))) {
    problems.push(
      `${name}: a style rule for "+ *" or "~ *", which restyles the whole page with every popup: name the elements`,
    );
  }
  // A key's own header line, not code that only names one (the app hides keys).
  const keyHeader =
    /-----BEGIN (?:(?:[A-Z]+ )*PRIVATE KEY|PGP PRIVATE KEY BLOCK)-----/;
  if (keyHeader.test(bytes.toString("latin1"))) {
    problems.push(`${name}: holds a private key`);
  }
  for (const [text, meaning] of FORBIDDEN_TEXT) {
    if (bytes.includes(text)) {
      problems.push(`${name}: holds "${text}" (${meaning})`);
    }
  }
});

if (names.includes("index.html")) {
  const { first, app } = readWebStart(root);
  const start = [...first, ...app];
  const bytes = start.reduce(
    (sum, name) => sum + statSync(join(root, name)).size,
    0,
  );
  if (start.length > MOST_START_FILES) {
    problems.push(
      `${start.length} files load before the first screen, more than ${MOST_START_FILES}: see clients/web/scripts/start-files.ts`,
    );
  }
  if (bytes > MOST_START_BYTES) {
    problems.push(
      `${bytes} bytes load before the first screen, more than ${MOST_START_BYTES}: load a part that is not on it when it opens, as clients/gui-app/src/components/late-parts.ts does`,
    );
  }
}

if (problems.length > 0) {
  console.error(`The web build may not ship:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`Checked ${files.length} files of the web build.`);
