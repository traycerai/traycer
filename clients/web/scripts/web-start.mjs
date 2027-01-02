/**
 * What a browser fetches before the first screen of a finished web build, read
 * from the built files themselves.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";

const FIXED_IMPORT = /(?:\bimport|\bfrom)\s*["'](\.{1,2}\/[^"']+)["']/g;
const LATER_IMPORT = /\bimport\(\s*["'`](\.{1,2}\/[^"'`]+)["'`]/g;
// Every script and stylesheet Vite fetches along with a file's later imports.
const FETCHED_WITH = /["'`]\/?(app-assets\/[^"'`]+\.(?:m?js|css))["'`]/g;
const IMPORT_MAP = /<script type="importmap"[^>]*>([^<]*)</;

// The entry asks for these, and on a task's page only.
const TASK_PAGE_FILES = /<template id="task-page-files">.*?<\/template>/;

const isScript = (file) => /\.m?js$/.test(file);

/**
 * `first` is the page and what its own tags fetch, `app` what the entry loads
 * after it. `closure` follows the imports of any other files of the build.
 */
export function readWebStart(root) {
  const files = new Set(
    readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        relative(root, join(entry.parentPath, entry.name)).replaceAll(
          "\\",
          "/",
        ),
      ),
  );
  const read = (file) => readFileSync(join(root, file), "utf8");
  const page = read("index.html");
  const map = IMPORT_MAP.exec(page);
  if (map === null) throw new Error("index.html holds no import map");
  // Files name each other by lasting names; the map says which file each is.
  const importMap = new Map(
    Object.entries(JSON.parse(map[1]).imports).map(([name, file]) => [
      name.slice(1),
      file.slice(1),
    ]),
  );

  const named = (file, pattern) =>
    [...read(file).matchAll(pattern)]
      .map((match) =>
        normalize(join(dirname(file), match[1])).replaceAll("\\", "/"),
      )
      .map((name) => importMap.get(name) ?? name)
      .filter((name) => files.has(name));

  /** `starts` and everything they import before they can run. */
  const closure = (starts) => {
    const seen = new Set();
    const open = [...starts];
    for (let file = open.pop(); file !== undefined; file = open.pop()) {
      if (seen.has(file)) continue;
      seen.add(file);
      if (isScript(file)) open.push(...named(file, FIXED_IMPORT));
    }
    return seen;
  };

  const tags = [
    ...page.replace(TASK_PAGE_FILES, "").matchAll(/(?:src|href)="\/([^"]+)"/g),
  ]
    .map((match) => match[1])
    .filter((file) => files.has(file));
  const fetched = closure(tags);
  const entries = [...fetched].filter(isScript);
  const app = closure([
    ...entries.flatMap((file) => named(file, LATER_IMPORT)),
    ...entries.flatMap((file) =>
      [...read(file).matchAll(FETCHED_WITH)]
        .map((match) => match[1])
        .filter((name) => files.has(name)),
    ),
  ]).difference(fetched);
  return { files, first: new Set(["index.html", ...fetched]), app, closure };
}
