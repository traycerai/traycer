import { chatDraftKey } from "@/lib/drafts/chat-draft-address";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  owner: "user-1",
  drafts: {} as Record<string, unknown>,
  submitted: {} as Record<string, boolean>,
  fresh: {} as Record<string, unknown>,
  interviews: [] as Array<unknown>,
}));

vi.mock("@/lib/persist/draft-owner", () => ({
  currentDraftOwner: () => state.owner,
}));
vi.mock("@/stores/composer/composer-draft-store", () => ({
  useComposerDraftStore: {
    getState: () => ({
      drafts: state.drafts,
      pendingSubmittedDraftDeletes: state.submitted,
    }),
  },
}));
vi.mock("@/stores/composer/interview-draft-store", () => ({
  heldInterviewDrafts: () => state.interviews,
}));
vi.mock("@/stores/epics/new-conversation-modal-store", () => ({
  useNewConversationModalStore: {
    getState: () => ({ draftPatchesByEpicId: state.fresh }),
  },
}));

import { unsentTaskText } from "../task-loss-drafts";

function doc(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

beforeEach(() => {
  state.owner = "user-1";
  state.drafts = {};
  state.submitted = {};
  state.fresh = {};
  state.interviews = [];
});

describe("unsentTaskText", () => {
  it("keeps own unsent chat text and omits quotes, replicas, sibling tasks, and another user", () => {
    state.drafts = {
      [chatDraftKey({ epicId: "task-a", chatId: "chat-a" })]: {
        content: doc("own unsent message"),
      },
      [chatDraftKey({ epicId: "task-a", chatId: "chat-b" })]: {
        origin: "replica",
        content: doc("replica"),
      },
      [chatDraftKey({ epicId: "task-b", chatId: "chat-c" })]: {
        content: doc("sibling task"),
      },
      [chatDraftKey({ epicId: "task-a", chatId: "chat-d" })]: {
        draftId: "sent-id",
        content: doc("already submitted"),
      },
      [chatDraftKey({ epicId: "task-a", chatId: "chat-e" })]: {
        content: {
          type: "blockquote",
          content: [{ type: "text", text: "quoted" }],
        },
      },
    };
    state.submitted = { "sent-id": true };
    state.fresh = {
      "task-a": { content: doc("my new message") },
      "task-b": { content: doc("another task") },
    };
    state.interviews = [
      {
        address: { epicId: "task-a" },
        draft: {
          answers: [{ otherText: "my answer", selected: ["private prompt"] }],
        },
      },
    ];

    expect(unsentTaskText("user-1", "task-a")).toEqual([
      "own unsent message",
      "my new message",
      "my answer",
    ]);
    expect(unsentTaskText("user-2", "task-a")).toEqual([]);
  });
});
