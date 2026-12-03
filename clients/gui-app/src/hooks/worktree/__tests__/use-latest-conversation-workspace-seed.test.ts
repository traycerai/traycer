import { describe, expect, it } from "vitest";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { latestCreatedConversationOwner } from "@/hooks/worktree/use-latest-conversation-workspace-seed";

function chat(
  id: string,
  createdAt: number,
  updatedAt: number,
): ChatProjection {
  return {
    id,
    title: id,
    parentId: null,
    createdAt,
    updatedAt,
    userId: null,
    ownedByViewer: true,
    hostId: "host-1",
    isTitleEditedByUser: false,
    // Ordinary registry-backed chat - this suite exercises workspace-seed
    // ordering, not doc residency.
    docResident: false,
    pendingMove: false,
    archivedAt: null,
    settings: null,
  };
}

describe("latestCreatedConversationOwner", () => {
  it("returns null when the epic has no chats", () => {
    expect(
      latestCreatedConversationOwner({
        chats: { allIds: [], byId: {} },
      }),
    ).toBeNull();
  });

  it("selects the most recently created chat", () => {
    const olderUpdatedChat = chat("older-updated-chat", 1, 99);
    const newerChat = chat("newer-chat", 2, 2);

    expect(
      latestCreatedConversationOwner({
        chats: {
          allIds: [olderUpdatedChat.id, newerChat.id],
          byId: {
            [olderUpdatedChat.id]: olderUpdatedChat,
            [newerChat.id]: newerChat,
          },
        },
      }),
    ).toEqual({
      id: newerChat.id,
      ownerKind: "chat",
      createdAt: newerChat.createdAt,
      hostId: newerChat.hostId,
    });
  });

  it("breaks equal createdAt ties by the greater id", () => {
    const earlierId = chat("a-chat", 1, 1);
    const laterId = chat("b-chat", 1, 1);

    expect(
      latestCreatedConversationOwner({
        chats: {
          allIds: [earlierId.id, laterId.id],
          byId: {
            [earlierId.id]: earlierId,
            [laterId.id]: laterId,
          },
        },
      }),
    ).toEqual({
      id: laterId.id,
      ownerKind: "chat",
      createdAt: laterId.createdAt,
      hostId: laterId.hostId,
    });
  });
});
