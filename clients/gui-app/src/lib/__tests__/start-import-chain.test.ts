import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC = resolve(__dirname, "../..");

/** The modules `components/late-parts.ts` loads on demand. */
const LATE_PARTS = [
  ...new Set(
    Array.from(
      readFileSync(resolve(SRC, "components/late-parts.ts"), "utf8").matchAll(
        /\bimport\("@\/([^"]+)"\)/g,
      ),
      ([, path]) => `/src/${path}.tsx`,
    ),
  ),
];

/**
 * What these files hold loads when it is opened. One fixed import from anywhere
 * the app starts with puts all of it back into the start, and nothing else
 * fails when that happens.
 */
const LOADED_LATER = [
  "components/settings/settings-modal-content.tsx",
  "/tile-render.tsx",
  "test-support/",
  ...LATE_PARTS,
];

/** The source file an import names, or `null` for a package or an asset. */
function sourceFile(from: string, specifier: string): string | null {
  let path: string;
  if (specifier.startsWith(".")) path = resolve(dirname(from), specifier);
  else if (specifier.startsWith("@/")) path = resolve(SRC, specifier.slice(2));
  else return null;
  const found = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]
    .map((ending) => path + ending)
    .find((file) => existsSync(file) && statSync(file).isFile());
  return found !== undefined && /\.tsx?$/.test(found) ? found : null;
}

function isTypeOnly(
  statement: ts.ImportDeclaration | ts.ExportDeclaration,
): boolean {
  if (ts.isExportDeclaration(statement)) return statement.isTypeOnly;
  const clause = statement.importClause;
  if (clause === undefined) return false;
  if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
  const named = clause.namedBindings;
  return (
    clause.name === undefined &&
    named !== undefined &&
    ts.isNamedImports(named) &&
    named.elements.length > 0 &&
    named.elements.every((element) => element.isTypeOnly)
  );
}

/** Every check walks most of the app again, so each file is read only once. */
const importsByFile = new Map<string, ReadonlyArray<string>>();

function fixedImports(file: string): ReadonlyArray<string> {
  const known = importsByFile.get(file);
  if (known !== undefined) return known;
  const imports = readFixedImports(file);
  importsByFile.set(file, imports);
  return imports;
}

function readFixedImports(file: string): ReadonlyArray<string> {
  // A route file's page is its own download (`autoCodeSplitting`).
  const isRoute =
    /\/routes\/[^/]+$/.test(file) && !/-components|__root/.test(file);
  const source = ts.createSourceFile(
    file,
    readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    false,
  );
  return source.statements.flatMap((statement) => {
    if (
      !ts.isImportDeclaration(statement) &&
      !ts.isExportDeclaration(statement)
    ) {
      return [];
    }
    const from = statement.moduleSpecifier;
    if (from === undefined || !ts.isStringLiteral(from)) return [];
    if (isTypeOnly(statement)) return [];
    if (isRoute && /-components$|^@\/components\//.test(from.text)) return [];
    const target = sourceFile(file, from.text);
    return target === null ? [] : [target];
  });
}

/** The shortest chain of fixed imports from `entry` to each file of `ends`. */
function chainsTo(
  entry: string,
  ends: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const start = resolve(SRC, entry);
  const importer = new Map<string, string | null>([[start, null]]);
  const queue = [start];
  const chains: string[] = [];
  for (const file of queue) {
    if (ends.some((end) => file.includes(end))) {
      const chain: string[] = [];
      for (
        let step: string | null = file;
        step !== null;
        step = importer.get(step) ?? null
      ) {
        chain.unshift(relative(SRC, step));
      }
      chains.push(chain.join("\n  > "));
      continue;
    }
    for (const target of fixedImports(file)) {
      if (importer.has(target)) continue;
      importer.set(target, file);
      queue.push(target);
    }
  }
  return chains;
}

describe("what the app starts with", () => {
  it("reaches nothing that loads when it is opened", () => {
    expect(chainsTo("traycer-app.tsx", LOADED_LATER)).toEqual([]);
  });

  // The task page's own start: what it draws before anyone opens more in it.
  it("reaches no late part from the task page", () => {
    expect(
      chainsTo("components/epic-tabs/epic-surface.tsx", LATE_PARTS),
    ).toEqual([]);
    expect(
      chainsTo(
        "components/epic-canvas/surface-host/hosted-chat-surfaces.tsx",
        LATE_PARTS,
      ),
    ).toEqual([]);
  });

  it("finds every late part as a file", () => {
    expect(LATE_PARTS).not.toEqual([]);
    expect(
      LATE_PARTS.filter((part) => !existsSync(resolve(SRC, "..") + part)),
    ).toEqual([]);
  });

  // Guards the reader: were it to follow nothing, the check above would pass.
  it("names the chain to a file that does import one", () => {
    expect(
      chainsTo("components/settings/settings-surface.tsx", LOADED_LATER).join(
        "\n",
      ),
    ).toContain(
      "components/settings/settings-surface.tsx\n  > components/settings/settings-modal-content.tsx",
    );
  });
});

// They only ask whether this is the website on its own address. The sign-out
// cleanup behind `hosted-sign-in.ts` loads the stores, some of which import
// these helpers back, and a module then reads a constant still unset.
describe("the route guards and the dashboard link helpers", () => {
  it.each(["lib/router-auth.ts", "lib/auth/platform-base-url.ts"])(
    "%s does not reach the sign-out cleanup",
    (entry) => {
      expect(chainsTo(entry, ["lib/auth/web-sign-out-cleanup.ts"])).toEqual([]);
    },
  );
});
