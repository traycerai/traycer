import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  blobHashesFromContent,
  composerDraftWrite,
  interviewDraftWrite,
  portableComposerFromLocal,
  requiredChatTarget,
} from "@/lib/drafts/draft-write-codec";
import { applyInterviewHostDocument } from "@/stores/composer/interview-draft-store";
import { readInterviewDraftSnapshot } from "@/stores/composer/interview-draft-store";
import type { DraftDocument } from "@traycer/protocol/host";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { epic1Chat } from "@/lib/drafts/__tests__/epic-1-chat";
import {
  docOfFileNodes,
  fileNodeAttrs,
} from "@/lib/composer/__tests__/file-attachment-fixtures";

const HASH = "ab".repeat(32);

function imageDoc(hash: string): JsonContent {
  return {
    type: "doc",
    content: [
      {
        type: "imageAttachment",
        attrs: {
          id: "img-1",
          fileName: "shot.png",
          hash,
          mimeType: "image/png",
        },
      },
    ],
  };
}

describe("portable composer writes", () => {
  it("saves a wire draft with composerMode chat", () => {
    expect(
      portableComposerFromLocal({
        content: imageDoc(HASH),
        selection: null,
        runSettings: null,
        closed: false,
      }).composerMode,
    ).toBe("chat");
  });
});

describe("an attached file in a published draft", () => {
  it("is not among the draft's blob hashes", () => {
    const files = docOfFileNodes([fileNodeAttrs({ hash: "cd".repeat(32) })]);

    expect(
      portableComposerFromLocal({
        content: {
          type: "doc",
          content: [
            ...(imageDoc(HASH).content ?? []),
            ...(files.content ?? []),
          ],
        },
        selection: null,
        runSettings: null,
        closed: false,
      }).blobHashes,
    ).toEqual([HASH]);
  });
});

describe("interview answers across the host round-trip", () => {
  beforeEach(() => {
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "user-1", username: "user-1" },
      profile: {
        userId: "user-1",
        userName: "user-1",
        email: "user-1@example.test",
      },
    });
  });

  afterEach(() => {
    useAuthStore.setState({
      status: "signed-out",
      contextMetadata: null,
      profile: null,
    });
  });

  it("keeps questionIdentity and selectedOptionIndices on both legs", () => {
    const target = requiredChatTarget({
      epicId: "epic-1",
      chatId: "chat-rt",
      blockId: "block-rt",
    });
    const write = interviewDraftWrite({
      draftId: "draft-rt",
      target,
      revision: 0,
      lastTouchedAt: 7,
      draft: {
        draftId: "draft-rt",
        hostRevision: 0,
        lastTouchedAt: 7,
        generation: 1,
        syncedGeneration: 0,
        pageIndex: 1,
        answers: [
          {
            questionIdentity: "q-1",
            selected: ["Beta"],
            selectedOptionIndices: [1],
            otherText: "",
            otherSelected: false,
          },
          // A genuinely legacy answer: labels only. It must come back legacy,
          // not with manufactured indices.
          {
            selected: ["Gamma"],
            otherText: "",
            otherSelected: false,
          },
        ],
      },
    });
    expect(write.kind).toBe("interview");
    if (write.kind !== "interview") return;
    expect(write.supersedes).toBeNull();
    expect(write.portable.answers).toEqual([
      {
        questionIdentity: "q-1",
        selected: ["Beta"],
        selectedOptionIndices: [1],
        otherText: "",
        otherSelected: false,
      },
      {
        questionIdentity: undefined,
        selected: ["Gamma"],
        selectedOptionIndices: undefined,
        otherText: "",
        otherSelected: false,
      },
    ]);

    const document: DraftDocument = {
      ...write,
      revision: 3,
      ownerHostId: "host-a",
      origin: "own",
      adoption: { state: "adopted", hostId: "host-a" },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    };
    applyInterviewHostDocument(document);
    const restored = readInterviewDraftSnapshot(
      epic1Chat("chat-rt"),
      "block-rt",
    );
    expect(restored?.answers[0]).toEqual({
      questionIdentity: "q-1",
      selected: ["Beta"],
      selectedOptionIndices: [1],
      otherText: "",
      otherSelected: false,
    });
    expect(restored?.answers[1]?.selectedOptionIndices).toBeUndefined();
  });
});

describe("draft write codec", () => {
  it("requires targetEpicId whenever targetChatId is set", () => {
    const write = composerDraftWrite({
      draftId: "d1",
      kind: "chat-composer",
      target: requiredChatTarget({
        epicId: "epic-1",
        chatId: "chat-1",
        blockId: null,
      }),
      revision: 0,
      lastTouchedAt: 1,
      content: imageDoc(HASH),
      selection: null,
      runSettings: null,
      workspace: null,
      closed: false,
      supersedes: "ancestor-1",
    });
    expect(write.target.chatId).toBe("chat-1");
    expect(write.target.epicId).toBe("epic-1");
    expect(write.kind).toBe("chat-composer");
    if (write.kind !== "chat-composer") return;
    expect(write.portable.blobHashes).toEqual([HASH]);
    expect(write.supersedes).toBe("ancestor-1");
  });

  it("collects sha256 image refs without inlining bytes", () => {
    expect(blobHashesFromContent(imageDoc(HASH))).toEqual([HASH]);
  });
});
