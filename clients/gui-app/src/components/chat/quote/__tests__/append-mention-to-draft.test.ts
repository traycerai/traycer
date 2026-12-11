import "../../../../../__tests__/test-browser-apis";
import { afterEach, describe, expect, it } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { mentionAttachmentFromDragSource } from "@/components/chat/composer/composer-drag-attachment";
import { WORKSPACE_FILE_DND_TYPE } from "@/components/epic-canvas/dnd/dnd";
import { workspaceFileRefFromTreePath } from "@/components/epic-canvas/workspace-file/workspace-file-ref";
import { mentionAttachmentFromAttrs } from "@/lib/composer/tiptap-json-content";
import type { MentionAttachment } from "@/lib/composer/types";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useNewConversationModalStore } from "@/stores/epics/new-conversation-modal-store";

import {
  appendMentionToDraft,
  appendMentionToNewConversationDraft,
} from "../append-mention-to-draft";

afterEach(() => {
  useComposerDraftStore.setState({ drafts: {} });
  useNewConversationModalStore.setState({ draftPatchesByEpicId: {} });
});

/** The mention a file tree row carries: the one a drag of that row inserts. */
function fileRowMention(): MentionAttachment {
  const ref = workspaceFileRefFromTreePath(
    "host-1",
    "/repo",
    "src/index.ts",
    "index.ts",
  );
  if (ref === null) throw new Error("expected a file ref");
  const mention = mentionAttachmentFromDragSource(
    {
      kind: WORKSPACE_FILE_DND_TYPE,
      epicId: "epic-1",
      viewTabId: "tab-1",
      ref,
    },
    "host-1",
  );
  if (mention === null) throw new Error("expected a file mention");
  return mention;
}

function paragraph(text: string): JsonContent {
  return { type: "paragraph", content: [{ type: "text", text }] };
}

describe("appendMentionToDraft", () => {
  it("appends the row's file chip after what is already typed", () => {
    useComposerDraftStore
      .getState()
      .replaceDraft(
        epic1Chat("chat-1"),
        { type: "doc", content: [paragraph("look at")] },
        null,
      );

    appendMentionToDraft(epic1Chat("chat-1"), fileRowMention());

    const blocks =
      readComposerDraftSnapshot(epic1Chat("chat-1")).content.content ?? [];
    expect(blocks[0]).toEqual(paragraph("look at"));
    const [chip, trailing] = blocks[1].content ?? [];
    expect(mentionAttachmentFromAttrs(chip.attrs)).toMatchObject({
      contextType: "file",
      relPath: "src/index.ts",
      label: "index.ts",
    });
    // Typing continues after the chip, not inside it.
    expect(trailing).toEqual({ type: "text", text: " " });
  });

  it("leaves the caret after the chip and never sends", () => {
    appendMentionToDraft(epic1Chat("chat-1"), fileRowMention());
    const draft = readComposerDraftSnapshot(epic1Chat("chat-1"));

    expect(draft.selection).toBeNull();
    expect(draft.resetEpoch).toBeGreaterThan(0);
  });
});

describe("appendMentionToNewConversationDraft", () => {
  it("seeds the new-conversation draft of that task with the chip", () => {
    appendMentionToNewConversationDraft("epic-1", fileRowMention());

    const content =
      useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"]
        ?.content;
    const chip = content?.content?.at(-1)?.content?.[0];
    expect(mentionAttachmentFromAttrs(chip?.attrs)).toMatchObject({
      contextType: "file",
      relPath: "src/index.ts",
    });
  });
});
