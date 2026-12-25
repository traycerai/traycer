import type { JsonContent } from "@traycer/protocol/common/registry";
import { EMPTY_DOCUMENT, insertToken, type DraftDocument } from "../document";

/** A file mention, drawn as `@app.ts`. */
export const FILE_MENTION: JsonContent = {
  type: "mention",
  attrs: {
    contextType: "file",
    path: "src/app.ts",
    relPath: "src/app.ts",
    label: "app.ts",
  },
};

export function plain(text: string): DraftDocument {
  return { ...EMPTY_DOCUMENT, text };
}

/** `before`, then the file mention and its space, then `after`. */
export function mentioned(before: string, after: string): DraftDocument {
  return insertToken(
    plain(before + after),
    before.length,
    before.length,
    FILE_MENTION,
  ).doc;
}
