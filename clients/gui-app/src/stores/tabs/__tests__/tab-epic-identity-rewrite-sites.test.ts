/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A chat composer and its queue actions keep the task they mounted with. A
 * path that rewrites a mounted tab's task in place must remount them first.
 *
 * Two things hold that line. The scans below: only the two sites named rewrite
 * a tab's task through `resolveTabEpicIdentity`, the raw setter that skips the
 * canvas guard is called only in the guarded public `setState` and in
 * `resolveTabEpicIdentity`, and the epic-migration intent that would carry a
 * rewrite to a tab already open has no caller. And the guard itself: every
 * other write goes through `guardCanvasMutation`, which refuses a change of a
 * tab's task while that tab holds a tile whose `instanceId` the store already
 * holds: it throws in dev and test, and in production logs an error and drops
 * the write. A tab with no tiles, or a write that also replaces the tile's
 * `instanceId`, passes; neither leaves a mounted composer, since tiles mount
 * by `instanceId` (`stores/epics/canvas/tile-identity-invariant.ts`, pinned by
 * `stores/epics/canvas/__tests__/store-tile-identity-invariant.test.ts`). So
 * these scans together with that invariant cover a direct write that skips
 * `resolveTabEpicIdentity`; neither alone does. A new path is the moment to
 * remount: see
 * https://github.com/traycerai/traycer/pull/4418#discussion_r4737310765 and
 * https://github.com/traycerai/traycer/pull/4418#discussion_r4737310776.
 */
const REMOUNT_RULE =
  "A chat composer and its queue actions keep the task they mounted with. A new path that rewrites a mounted tab's task in place must remount them first; see https://github.com/traycerai/traycer/pull/4418#discussion_r4737310765 and https://github.com/traycerai/traycer/pull/4418#discussion_r4737310776.";

const APP_ROOT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);

const PRODUCTION_SOURCE_PATHS = Object.keys(
  import.meta.glob([
    "/src/**/*.{ts,tsx}",
    "!/src/**/__tests__/**",
    "!/src/**/*.test.{ts,tsx}",
    "!/src/**/*.spec.{ts,tsx}",
  ]),
);

interface Line {
  readonly file: string;
  readonly number: number;
  readonly text: string;
}

/** Block and line comments blanked out, keeping every line number. */
function withoutComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:])\/\/.*$/gm, "$1");
}

const LINES: ReadonlyArray<Line> = PRODUCTION_SOURCE_PATHS.flatMap((key) => {
  const file = path.relative(APP_ROOT, path.join(APP_ROOT, key));
  return withoutComments(readFileSync(path.join(APP_ROOT, key), "utf8"))
    .split("\n")
    .map((text, index) => ({ file, number: index + 1, text }));
});

function linesMatching(pattern: RegExp): ReadonlyArray<Line> {
  return LINES.filter((line) => pattern.test(line.text));
}

/** The class method a line of the coordinator sits in. */
function enclosingMethod(file: string, number: number): string | null {
  let name: string | null = null;
  for (const line of LINES) {
    if (line.file !== file) continue;
    if (line.number > number) break;
    const match =
      /^ {2}(?:(?:private|public|protected|static|async)\s+)*([A-Za-z_]\w*)\s*[(<]/.exec(
        line.text,
      );
    if (match !== null) name = match[1];
  }
  return name;
}

const DECLARATION_HEADERS: ReadonlyArray<RegExp> = [
  /^(?:export\s+)?(?:async\s+)?function\s+(\w+)/,
  /^(?:export\s+)?(?:const|let)\s+(\w+)\s*=/,
  /^(\w+(?:\.\w+)+)\s*=/,
];

/** The top-level declaration a line sits in: the nearest column-0 header above it. */
function enclosingDeclaration(file: string, number: number): string | null {
  let name: string | null = null;
  for (const line of LINES) {
    if (line.file !== file) continue;
    if (line.number > number) break;
    for (const header of DECLARATION_HEADERS) {
      const match = header.exec(line.text);
      if (match !== null) name = match[1];
    }
  }
  return name;
}

const CANVAS_STORE = path.join("src", "stores", "epics", "canvas", "store.ts");
const COORDINATOR = path.join(
  "src",
  "stores",
  "tabs",
  "tab-command-coordinator.ts",
);
const INTENTS = path.join("src", "lib", "tab-navigation", "intents.ts");
const TAB_NAVIGATION = path.join("src", "lib", "tab-navigation.ts");

describe("where a mounted tab's task is rewritten in place", () => {
  it("scans the coordinator and the intents, so an empty scan cannot read as a clean tree", () => {
    const scanned = new Set(LINES.map((line) => line.file));
    expect(scanned).toContain(COORDINATOR);
    expect(scanned).toContain(INTENTS);
  });

  it("calls resolveTabEpicIdentity at exactly two sites, resolveMigratedEpicActivation and completePhaseMigration", () => {
    const calls = linesMatching(
      /(?<!function\s)\bresolveTabEpicIdentity\(/,
    ).map(
      (line) =>
        `${line.file} ${enclosingMethod(line.file, line.number) ?? "?"}`,
    );

    expect(calls.sort(), REMOUNT_RULE).toEqual([
      `${COORDINATOR} completePhaseMigration`,
      `${COORDINATOR} resolveMigratedEpicActivation`,
    ]);
  });

  it("has no caller of completeEpicMigrationIntent, only its definition and its re-export", () => {
    const mentions = linesMatching(/\bcompleteEpicMigrationIntent\b/).map(
      (line) => `${line.file} ${line.text.trim()}`,
    );

    expect(mentions.sort(), REMOUNT_RULE).toEqual([
      `${TAB_NAVIGATION} completeEpicMigrationIntent,`,
      `${INTENTS} export function completeEpicMigrationIntent(input: {`,
    ]);
  });

  it("produces the complete-epic-migration intent only in the intents module", () => {
    const producers = new Set(
      linesMatching(/\bkind:\s*"complete-epic-migration"/).map(
        (line) => line.file,
      ),
    );

    expect([...producers], REMOUNT_RULE).toEqual([INTENTS]);
  });

  it("calls rawPublicSetState only in the guarded public setState and in resolveTabEpicIdentity", () => {
    const calls = linesMatching(/\brawPublicSetState\(/).map(
      (line) =>
        `${line.file} ${enclosingDeclaration(line.file, line.number) ?? "?"}`,
    );

    expect(calls.sort(), REMOUNT_RULE).toEqual([
      `${CANVAS_STORE} resolveTabEpicIdentity`,
      `${CANVAS_STORE} useEpicCanvasStore.setState`,
      `${CANVAS_STORE} useEpicCanvasStore.setState`,
    ]);
  });

  it("binds the canvas store's setState only in the canvas store", () => {
    const files = new Set(
      linesMatching(/\buseEpicCanvasStore\.setState\.bind\(/).map(
        (line) => line.file,
      ),
    );

    expect([...files], REMOUNT_RULE).toEqual([CANVAS_STORE]);
  });
});
