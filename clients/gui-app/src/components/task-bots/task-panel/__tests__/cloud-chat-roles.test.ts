import { describe, expect, it } from "vitest";
import type { ChatParentKind } from "@traycer/protocol/host/epic/chat-records";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { cloudChatRowKey } from "@/lib/chats/unified-chat-list";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { cloudChatRoles, heldParentKindIn } from "../cloud-chat-roles";

const TASK = "task-1";
const OWNER = "teammate";

function row(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: TASK, chatId, ownerUserId: OWNER },
    ownerHostId: "their-host",
    createdAt: 100,
    visibility: "task",
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 200,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

function keyOf(chatId: string): string {
  return cloudChatRowKey({ taskId: TASK, ownerUserId: OWNER, chatId });
}

function held(
  kinds: Readonly<Record<string, ChatParentKind>>,
): (chat: CloudChatSummaryV13) => ChatParentKind | null {
  return (chat) => kinds[chat.identity.chatId] ?? null;
}

describe("cloudChatRoles for a row its computer has not labelled", () => {
  it("gives a row under a parent nothing states no role, so no list guesses a pane for it", () => {
    const roles = cloudChatRoles({
      rows: [row("no-role", { parentChatId: "parent-not-held" })],
      statesKinds: true,
      heldParentKind: held({}),
      ownChatIds: [],
    });

    expect(roles.has(keyOf("no-role"))).toBe(false);
  });

  it("gives a row whose held parent kind is unconfirmed no role either", () => {
    const roles = cloudChatRoles({
      rows: [row("pending", { parentChatId: "parent-not-held" })],
      statesKinds: true,
      heldParentKind: held({ pending: "unconfirmed" }),
      ownChatIds: [],
    });

    expect(roles.has(keyOf("pending"))).toBe(false);
  });

  it("reads a row by the parent kind the task's own record list states for it", () => {
    const roles = cloudChatRoles({
      rows: [
        row("under-artifact", { parentChatId: "a" }),
        row("under-none", { parentChatId: "c" }),
      ],
      statesKinds: true,
      heldParentKind: held({
        "under-artifact": "artifact",
        "under-none": "none",
      }),
      ownChatIds: [],
    });

    expect(roles.get(keyOf("under-artifact"))).toBe("artifact-chat");
    expect(roles.get(keyOf("under-none"))).toBe("bot");
  });

  it("reads a row under one of its owner's rows as that chat's agent, and a top-level one as a bot", () => {
    const roles = cloudChatRoles({
      rows: [row("top", {}), row("child", { parentChatId: "top" })],
      statesKinds: true,
      heldParentKind: held({}),
      ownChatIds: [],
    });

    expect(roles.get(keyOf("top"))).toBe("bot");
    expect(roles.get(keyOf("child"))).toBe("agent");
  });

  it("gives a row from a list that states no kinds no role", () => {
    const roles = cloudChatRoles({
      rows: [row("top", {})],
      statesKinds: false,
      heldParentKind: held({}),
      ownChatIds: [],
    });

    expect(roles.size).toBe(0);
  });

  it("keeps the stated kind of a labelled row whatever its parent", () => {
    const roles = cloudChatRoles({
      rows: [
        row("stated", { chatKind: "bot", parentChatId: "parent-not-held" }),
      ],
      statesKinds: true,
      heldParentKind: held({}),
      ownChatIds: [],
    });

    expect(roles.get(keyOf("stated"))).toBe("bot");
  });
});

describe("heldParentKindIn", () => {
  function projected(
    userId: string | null,
    parentKind: ChatParentKind | undefined,
  ): ChatProjection {
    return {
      id: "chat-1",
      title: "",
      parentId: "parent",
      parentKind,
      createdAt: 0,
      updatedAt: 0,
      userId,
      ownedByViewer: false,
      hostId: "host-a",
      isTitleEditedByUser: false,
      docResident: false,
      pendingMove: false,
      archivedAt: null,
      settings: null,
    };
  }

  function lookup(chats: ChatProjection[], id: string): ChatParentKind | null {
    return heldParentKindIn({
      allIds: chats.map((chat) => chat.id),
      byId: Object.fromEntries(chats.map((chat) => [chat.id, chat])),
    })(row(id, {}));
  }

  it("answers the kind the open task holds for the same chat of the same owner", () => {
    expect(lookup([projected(OWNER, "artifact")], "chat-1")).toBe("artifact");
  });

  it("answers nothing for a chat of another owner, a chat the task does not hold, or a row stating no kind", () => {
    expect(
      lookup([projected("someone-else", "artifact")], "chat-1"),
    ).toBeNull();
    expect(lookup([projected(OWNER, "artifact")], "chat-2")).toBeNull();
    expect(lookup([projected(OWNER, undefined)], "chat-1")).toBeNull();
  });
});
