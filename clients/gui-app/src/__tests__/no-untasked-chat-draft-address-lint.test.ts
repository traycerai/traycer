/// <reference types="node" />

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * A chat's draft is keyed by its task and its chat, so a draft address that
 * names no task saves a draft no one can find again, and one that is cast into
 * shape hides the missing task from the compiler. The one place an address is
 * made from a loose pair is `chatDraftAddressFromKey`, which answers `null` for
 * a key it did not make. Nothing else in a file that works with draft addresses
 * may build one with a cast, a default or an empty task. Other `epicId: ""`
 * spellings (a host call made before any task exists) are not addresses and are
 * outside this scan.
 */
const DRAFT_ADDRESS_USER = /ChatDraftAddress|chatDraftKey|selectComposerDraft/;
const APP_ROOT = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

const UNTASKED_ADDRESS: ReadonlyArray<{
  readonly name: string;
  readonly pattern: RegExp;
}> = [
  { name: "a cast to ChatDraftAddress", pattern: /\bas\s+ChatDraftAddress\b/ },
  { name: "an empty task", pattern: /\bepicId\s*:\s*(?:""|''|``)/ },
  {
    name: "a default task",
    pattern: /\bepicId\s*(?:\?\?|\|\|)\s*(?:""|''|``)/,
  },
];

/**
 * Vite's glob keys are the file list: with no query and no `eager`, nothing is
 * loaded. Keys are rooted at the app (`/src/...`).
 */
const PRODUCTION_SOURCE_PATHS = Object.keys(
  import.meta.glob([
    "/src/**/*.{ts,tsx}",
    "!/src/**/__tests__/**",
    "!/src/**/*.test.{ts,tsx}",
    "!/src/**/*.spec.{ts,tsx}",
  ]),
);

function offenders(files: ReadonlyArray<string>): string[] {
  return files.flatMap((file) => {
    const text = readFileSync(file, "utf8");
    if (!DRAFT_ADDRESS_USER.test(text)) return [];
    const lines = text.split("\n");
    return lines.flatMap((line, index) =>
      UNTASKED_ADDRESS.filter(({ pattern }) => pattern.test(line)).map(
        ({ name }) =>
          `${path.relative(APP_ROOT, file)}:${String(index + 1)} ${name}`,
      ),
    );
  });
}

describe("chat draft addresses in production source", () => {
  const files = PRODUCTION_SOURCE_PATHS.map((key) => path.join(APP_ROOT, key));

  it("scans the draft address module and the composer, so an empty scan cannot read as a clean tree", () => {
    const scanned = files.map((file) => path.relative(APP_ROOT, file));
    expect(scanned).toContain(
      path.join("src", "lib", "drafts", "chat-draft-address.ts"),
    );
    expect(scanned).toContain(
      path.join("src", "components", "chat", "composer", "chat-composer.tsx"),
    );
  });

  it("finds each untasked construction it names", () => {
    const dirty = [
      "const a = { chatId } as ChatDraftAddress;",
      'const b = { epicId: "", chatId };',
      'const c = { epicId: epicId ?? "", chatId };',
      'const d = { epicId: epicId || "", chatId };',
    ];
    for (const line of dirty) {
      expect(UNTASKED_ADDRESS.some(({ pattern }) => pattern.test(line))).toBe(
        true,
      );
    }
    expect(
      UNTASKED_ADDRESS.some(({ pattern }) =>
        pattern.test("const e = { epicId: currentEpicId, chatId };"),
      ),
    ).toBe(false);
  });

  it("has no production file that builds a draft address with a cast, a default or an empty task", () => {
    expect(offenders(files)).toEqual([]);
  });
});
