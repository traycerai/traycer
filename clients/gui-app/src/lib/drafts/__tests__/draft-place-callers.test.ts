import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Lists, saves, deletes and retracts of a computer's drafts go through
// `draftPlace`, so that where they are kept can be decided in one place.
const SRC = join(import.meta.dirname, "../../..");
const PRINTER = ts.createPrinter({ removeComments: true });
// Each production file that can matter here, without its comments.
const SOURCES = globSync(["**/*.ts", "**/*.tsx"], {
  cwd: SRC,
  exclude: ["**/node_modules", "**/__tests__", "**/*.test.*"],
})
  .sort()
  .flatMap((path) => {
    const text = readFileSync(join(SRC, path), "utf8");
    if (!/drafts\.|draft-place|sendCheckedDraftDelete/.test(text)) return [];
    const parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
    return [{ path, code: PRINTER.printFile(parsed) }];
  });

// A request or subscribe call that names the method, or a `method:` option of a
// host query or mutation. `method:` beside `version:` only states a floor.
const DRAFT_REQUEST =
  /(?:\.(?:request|requestWithOptions|requestWithSignal|requestAsVersion|subscribe\w*)\s*(?:<[^()]*>)?\s*(?:\?\.)?\(\s*|\bmethod:\s*(?=["'`]drafts\.\w+["'`](?!\s*,\s*version:)))["'`](drafts\.\w+)["'`]/g;

const ALLOWED_REQUESTS = {
  // The place itself.
  "lib/drafts/draft-place.ts": [
    "drafts.delete",
    "drafts.deleteForHost",
    "drafts.list",
    "drafts.listForHost",
    "drafts.retract",
    "drafts.saveForHost",
    "drafts.upsert",
  ],
  "lib/drafts/checked-draft-delete.ts": ["drafts.deleteChecked"], // The place's checked delete.
  // Image and file bytes, stored and read by hash.
  "lib/drafts/draft-blob-transport.ts": ["drafts.putBlob", "drafts.readBlob"], // Draft images.
  "hooks/drafts/use-drafts-put-file-blob-mutation.ts": ["drafts.putBlob"], // An attached file.
  // Which files a computer lacks, and a file of the person's cloud drafts.
  "lib/composer/message-files.ts": ["drafts.findFiles", "drafts.readFile"],
  "lib/drafts/saved-draft-files.ts": ["drafts.putBlob"], // A saved draft's files.
  // The live stream of a computer's own drafts.
  "lib/drafts/draft-mirror-session.ts": ["drafts.subscribe"],
  // The stream that says the person's cloud drafts changed.
  "lib/drafts/cloud-draft-changes.ts": ["drafts.subscribeChanges"],
  // Traycer cloud's own drafts, which no computer keeps.
  "lib/drafts/cloud-draft-copy-sync.ts": ["drafts.mutateWhole"],
  "lib/drafts/pool-drafts.ts": [
    "drafts.delete",
    "drafts.list",
    "drafts.upsert",
  ],
  "hooks/drafts/use-pool-drafts.ts": ["drafts.list"], // The cloud draft list.
  "lib/drafts/cloud-draft-image-recovery.ts": ["drafts.readBlob"], // A cloud draft's images.
};

describe("draft calls for a computer go through draftPlace", () => {
  it("makes drafts requests only in the allowed files", () => {
    const requests = SOURCES.flatMap(({ path, code }) => {
      const methods = Array.from(
        code.matchAll(DRAFT_REQUEST),
        (match) => match[1],
      );
      return methods.length === 0
        ? []
        : [[path, [...new Set(methods)].sort()] as const];
    });

    expect(Object.fromEntries(requests)).toEqual(ALLOWED_REQUESTS);
  });

  it("sends a checked delete only through the place", () => {
    const users = SOURCES.filter(({ code }) =>
      /\bsendCheckedDraftDelete\b/.test(code),
    ).map(({ path }) => path);

    expect(users).toEqual([
      "lib/drafts/checked-draft-delete.ts",
      "lib/drafts/draft-place.ts",
    ]);
  });

  // `upsertMirroredDraft` first checks that the desktop did not send the draft.
  it("saves through a place only in the mirror coordinator", () => {
    const savers = SOURCES.filter(
      ({ code }) =>
        /\/draft-place["']/.test(code) && /\.save\s*(?:\?\.)?\(/.test(code),
    ).map(({ path }) => path);

    expect(savers).toEqual(["lib/drafts/draft-mirror-coordinator.ts"]);
  });
});
