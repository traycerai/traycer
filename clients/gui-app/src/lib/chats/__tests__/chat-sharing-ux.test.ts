import { describe, expect, it } from "vitest";
import {
  countOwnPrivateChats,
  decideChatSharingMenuEntry,
  deriveChatSharingDefaultOn,
  PARENT_BOT_PRIVATE_TOOLTIP,
  shouldShowSharedWithTaskIndicator,
  taskHasCollaborators,
  UNPUBLISHED_SHARING_TOOLTIP,
} from "@/lib/chats/chat-sharing-ux";

describe("decideChatSharingMenuEntry", () => {
  it("hides the entry when the host does not advertise the RPC", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "hidden",
        isChat: true,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("shows the entry disabled, with no tooltip, when Traycer cloud serves the task", () => {
    for (const visibility of ["private", "task"] as const) {
      expect(
        decideChatSharingMenuEntry({
          support: "disabled",
          isChat: true,
          canMutate: true,
          visibility,
          pending: false,
          parentBotPrivate: false,
        }),
      ).toEqual({
        kind: "entry",
        action: visibility === "task" ? "make-private" : "share",
        disabled: true,
        disabledTooltip: null,
      });
    }
  });

  it("hides a disabled entry on non-chat rows", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "disabled",
        isChat: false,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("hides the entry on non-chat rows", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: false,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({ kind: "hidden" });
  });

  it("offers Share with task when the folded cloud row is private", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: true,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({
      kind: "entry",
      action: "share",
      disabled: false,
      disabledTooltip: null,
    });
  });

  it("offers Make private when the folded cloud row is task-visible", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: true,
        canMutate: true,
        visibility: "task",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({
      kind: "entry",
      action: "make-private",
      disabled: false,
      disabledTooltip: null,
    });
  });

  it("disables the unpublished arm with the publishes-shortly tooltip", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: true,
        canMutate: true,
        visibility: null,
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({
      kind: "entry",
      action: "share",
      disabled: true,
      disabledTooltip: UNPUBLISHED_SHARING_TOOLTIP,
    });
  });

  it("disables every entry while a sharing write is in flight", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: true,
        canMutate: true,
        visibility: "task",
        pending: true,
        parentBotPrivate: false,
      }),
    ).toEqual({
      kind: "entry",
      action: "make-private",
      disabled: true,
      disabledTooltip: null,
    });
  });

  it("offers Share disabled with the bot-private tooltip under a private bot", () => {
    for (const visibility of ["private", "task", null] as const) {
      expect(
        decideChatSharingMenuEntry({
          support: "available",
          isChat: true,
          canMutate: true,
          visibility,
          pending: false,
          parentBotPrivate: true,
        }),
      ).toEqual({
        kind: "entry",
        action: "share",
        disabled: true,
        disabledTooltip: PARENT_BOT_PRIVATE_TOOLTIP,
      });
    }
  });

  it("keeps the entry hidden or tooltip-free for hidden and disabled support under a private bot", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "hidden",
        isChat: true,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: true,
      }),
    ).toEqual({ kind: "hidden" });
    expect(
      decideChatSharingMenuEntry({
        support: "disabled",
        isChat: true,
        canMutate: true,
        visibility: "private",
        pending: false,
        parentBotPrivate: true,
      }),
    ).toEqual({
      kind: "entry",
      action: "share",
      disabled: true,
      disabledTooltip: null,
    });
  });

  it("greys the entry out without a tooltip when the viewer cannot mutate", () => {
    expect(
      decideChatSharingMenuEntry({
        support: "available",
        isChat: true,
        canMutate: false,
        visibility: "private",
        pending: false,
        parentBotPrivate: false,
      }),
    ).toEqual({
      kind: "entry",
      action: "share",
      disabled: true,
      disabledTooltip: null,
    });
  });
});

describe("shouldShowSharedWithTaskIndicator", () => {
  it("shows only when the row is task-visible and the task has collaborators", () => {
    expect(
      shouldShowSharedWithTaskIndicator({
        visibility: "task",
        hasCollaborators: true,
      }),
    ).toBe(true);
    expect(
      shouldShowSharedWithTaskIndicator({
        visibility: "task",
        hasCollaborators: false,
      }),
    ).toBe(false);
    expect(
      shouldShowSharedWithTaskIndicator({
        visibility: "private",
        hasCollaborators: true,
      }),
    ).toBe(false);
    expect(
      shouldShowSharedWithTaskIndicator({
        visibility: null,
        hasCollaborators: true,
      }),
    ).toBe(false);
  });
});

describe("master-toggle derivation", () => {
  it("is off when every own row is private, including when there are none", () => {
    expect(deriveChatSharingDefaultOn([])).toBe(false);
    expect(deriveChatSharingDefaultOn([{ visibility: "private" }])).toBe(false);
  });

  it("is on when any own row is task-visible", () => {
    expect(
      deriveChatSharingDefaultOn([
        { visibility: "private" },
        { visibility: "task" },
      ]),
    ).toBe(true);
  });

  it("counts own private rows as the share-direction confirm number", () => {
    expect(countOwnPrivateChats([])).toBe(0);
    expect(
      countOwnPrivateChats([
        { visibility: "private" },
        { visibility: "task" },
        { visibility: "private" },
      ]),
    ).toBe(2);
  });
});

describe("taskHasCollaborators", () => {
  it("is false while the query has not answered, and for a solo owner", () => {
    expect(taskHasCollaborators(undefined)).toBe(false);
    expect(taskHasCollaborators({ directUsers: [{}], teams: [] })).toBe(false);
  });

  it("is true once a second person or a team grant is present", () => {
    expect(taskHasCollaborators({ directUsers: [{}, {}], teams: [] })).toBe(
      true,
    );
    expect(taskHasCollaborators({ directUsers: [{}], teams: [{}] })).toBe(true);
  });
});
