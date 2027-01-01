import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// A draft's files reach a computer only by the rules of who owns it, so the
// ways to send a file's bytes are listed here.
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
    if (
      !/uploadMessageFile|FileAttachment|putDraftBlobs|bytesBase64/.test(text)
    )
      return [];
    const parsed = ts.createSourceFile(path, text, ts.ScriptTarget.Latest);
    return [{ path, code: PRINTER.printFile(parsed) }];
  });

function filesMatching(pattern: RegExp): string[] {
  return SOURCES.filter(({ code }) => pattern.test(code)).map(
    ({ path }) => path,
  );
}

const FILE_SENDERS = [
  "hooks/composer/use-composer-paste.ts", // Attach, and an upload taken up again.
  "lib/composer/file-attachment-upload.ts", // The uploads themselves.
  "lib/composer/message-files.ts", // A message's files, at Send.
  "lib/drafts/saved-draft-files.ts", // A saved draft's files.
  "lib/sandboxes/sandbox-setup-fix-file.ts", // A setup log attached to a request for a fix.
];

const DRAFT_BLOB_SENDERS = [
  "components/epic-canvas/renderers/use-chat-message-actions.ts", // An edited message's images.
  "components/home/hooks/use-stage-draft-images.ts", // A New task draft's images, before Send.
  "components/sandboxes/use-early-image-upload.ts", // Images ahead of a sandbox send.
  "hooks/epic/use-epic-chat-mutations.ts", // A sent message's images.
  "hooks/epic/use-epic-create-mutation.ts", // A new chat's images.
  "lib/composer/attachments-by-hash.ts", // Images a send names by hash.
  "lib/drafts/cloud-draft-copy-sync.ts", // A draft's web backup images.
  "lib/drafts/draft-blob-transport.ts", // The uploads themselves.
  "lib/drafts/draft-inventory-actions.ts", // A draft restored from the list.
  "lib/drafts/draft-mirror-coordinator.ts", // A saved draft's images.
  "lib/drafts/queued-prompt-blob-repair.ts", // A queued prompt whose images are gone.
];

describe("who sends a file's bytes to a computer", () => {
  it("uploads attached files only from the listed files", () => {
    expect(
      filesMatching(
        /\b(?:uploadMessageFile|attachFileAttachment|resumeFileAttachmentUpload)\b|\bkind:\s*"file",[^{}]*\bbytesBase64\b/,
      ),
    ).toEqual(FILE_SENDERS);
  });

  it("uploads draft images only from the listed files", () => {
    expect(
      filesMatching(/\bputDraftBlobs(?:ForWrite|WithProgress)?\b/),
    ).toEqual(DRAFT_BLOB_SENDERS);
  });
});
