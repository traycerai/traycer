import { describe, expect, it } from "vitest";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import {
  latestCreatedConversationOwner,
  latestCreatedConversationOwnerForHost,
} from "@/hooks/worktree/use-latest-conversation-workspace-seed";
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
    expect(latestCreatedConversationOwner(projectionOf([]))).toBeNull();
  });

  it("selects the most recently created chat", () => {
    const olderUpdatedChat = chat("older-updated-chat", 1, 99);
    const newerChat = chat("newer-chat", 2, 2);

    expect(
      latestCreatedConversationOwner(
        projectionOf([olderUpdatedChat, newerChat]),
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
      latestCreatedConversationOwner(projectionOf([earlierId, laterId])),
    ).toEqual({
      id: laterId.id,
      ownerKind: "chat",
      createdAt: laterId.createdAt,
      hostId: laterId.hostId,
    });
  });
});

describe("latestCreatedConversationOwnerForHost", () => {
  const onHost = chat("on-host", 1, 1);
  const newerElsewhere = { ...chat("elsewhere", 2, 2), hostId: "host-2" };

  it("passes over a newer chat on another computer", () => {
    expect(
      latestCreatedConversationOwnerForHost(
        projectionOf([onHost, newerElsewhere]),
        "host-1",
      )?.id,
    ).toBe(onHost.id);
  });

  it("counts a legacy chat that names no computer", () => {
    const legacy = { ...chat("legacy", 3, 3), hostId: null };

    expect(
      latestCreatedConversationOwnerForHost(
        projectionOf([onHost, legacy]),
        "host-1",
      )?.id,
    ).toBe(legacy.id);
  });

  it("skips an archived conversation even when it is the newest on the computer", () => {
    const archived = { ...chat("archived", 3, 4), archivedAt: 4 };

    expect(
      latestCreatedConversationOwnerForHost(
        projectionOf([onHost, archived, newerElsewhere]),
        "host-1",
      )?.id,
    ).toBe(onHost.id);
    expect(
      latestCreatedConversationOwnerForHost(projectionOf([archived]), "host-1"),
    ).toBeNull();
  });

  it("returns null when every chat is on another computer", () => {
    expect(
      latestCreatedConversationOwnerForHost(
        projectionOf([newerElsewhere]),
        "host-1",
      ),
    ).toBeNull();
  });
});
