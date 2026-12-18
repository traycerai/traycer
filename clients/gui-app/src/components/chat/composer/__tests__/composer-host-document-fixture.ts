import type { JsonContent } from "@traycer/protocol/common/registry";
import type { DraftDocument } from "@traycer/protocol/host";

/** An adopted `host-1` chat-composer draft in `epic-1`, as the host sends it. */
export function composerHostDocument(input: {
  readonly draftId: string;
  readonly chatId: string;
  readonly revision: number;
  readonly content: JsonContent;
  readonly selection: { readonly from: number; readonly to: number } | null;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: "chat-composer",
    opening: null,
    target: { epicId: "epic-1", chatId: input.chatId, blockId: null },
    revision: input.revision,
    lastTouchedAt: 1,
    workspace: null,
    ownerHostId: "host-1",
    origin: "own",
    // The ancestor a fork-only draft replaces (#1913). An ordinary host
    // document has none.
    supersedes: null,
    adoption: { state: "adopted", hostId: "host-1" },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: input.content,
      selection: input.selection,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}
