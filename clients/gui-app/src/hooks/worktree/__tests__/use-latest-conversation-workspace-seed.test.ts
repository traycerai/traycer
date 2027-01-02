import { describe, expect, it } from "vitest";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { latestCreatedConversationOwner } from "@/hooks/worktree/use-latest-conversation-workspace-seed";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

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

function projectionOf(
  chats: ReadonlyArray<ChatProjection>,
): Pick<OpenEpicState, "chats"> {
  return {
    chats: {
      allIds: chats.map((entry) => entry.id),
      byId: Object.fromEntries(chats.map((entry) => [entry.id, entry])),
    },
  };
}

describe("latestCreatedConversationOwner", () => {
  it("returns null when the epic has no chats", () => {
    expect(
      latestCreatedConversationOwner(projectionOf([]), "host-1"),
    ).toBeNull();
  });

  it("selects the most recently created chat", () => {
    const olderUpdatedChat = chat("older-updated-chat", 1, 99);
    const newerChat = chat("newer-chat", 2, 2);

    expect(
      latestCreatedConversationOwner(
        projectionOf([olderUpdatedChat, newerChat]),
        "host-1",
      ),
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
      latestCreatedConversationOwner(
        projectionOf([earlierId, laterId]),
        "host-1",
      ),
    ).toEqual({
      id: laterId.id,
      ownerKind: "chat",
      createdAt: laterId.createdAt,
      hostId: laterId.hostId,
    });
  });
});

describe("latestCreatedConversationOwner", () => {
  const onHost = chat("on-host", 1, 1);
  const newerElsewhere = { ...chat("elsewhere", 2, 2), hostId: "host-2" };

  it("passes over a newer chat on another computer only when a host is specified", () => {
    const task = projectionOf([onHost, newerElsewhere]);
    expect(latestCreatedConversationOwner(task, "host-1")?.id).toBe(onHost.id);
    expect(latestCreatedConversationOwner(task, null)?.id).toBe(
      newerElsewhere.id,
    );
  });

  it("counts a legacy chat that names no computer", () => {
    const legacy = { ...chat("legacy", 3, 3), hostId: null };

    expect(
      latestCreatedConversationOwner(projectionOf([onHost, legacy]), "host-1")
        ?.id,
    ).toBe(legacy.id);
  });

  it("keeps archived settings on the chosen computer while that chat is held", () => {
    const archived = { ...chat("archived", 3, 4), archivedAt: 4 };

    expect(
      latestCreatedConversationOwner(
        projectionOf([onHost, archived, newerElsewhere]),
        "host-1",
      )?.id,
    ).toBe(archived.id);
    expect(
      latestCreatedConversationOwner(
        projectionOf([onHost, newerElsewhere]),
        "host-1",
      )?.id,
    ).toBe(onHost.id);
  });

  it("returns null when every chat is on another computer", () => {
    expect(
      latestCreatedConversationOwner(projectionOf([newerElsewhere]), "host-1"),
    ).toBeNull();
  });
});
