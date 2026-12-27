import { describe, expect, it } from "vitest";
import { chatProposalRights } from "@/components/epic-canvas/renderers/chat-tile-session-state";

const OWN = { ownedByViewer: true, pendingMove: false, archivedAt: null };
const TEAM = { ...OWN, ownedByViewer: false };

function rights(
  over: Partial<Parameters<typeof chatProposalRights>[0]>,
): Parameters<typeof chatProposalRights>[0] {
  return {
    chat: OWN,
    hostLetsAct: true,
    confirmedOwner: true,
    canEditTask: true,
    readOnlyNotice: null,
    ...over,
  };
}

describe("chatProposalRights", () => {
  it("gives the chat's owner its cards", () => {
    expect(chatProposalRights(rights({}))).toEqual({
      canWrite: true,
      canEdit: true,
      canDismissConnect: true,
    });
  });

  it("lets a teammate write in a team bot's chat, whose cards stay its owner's", () => {
    expect(chatProposalRights(rights({ chat: TEAM }))).toEqual({
      canWrite: true,
      canEdit: false,
      canDismissConnect: false,
    });
  });

  it.each([
    { confirmedOwner: true, canEditTask: true, canEdit: true },
    { confirmedOwner: false, canEditTask: true, canEdit: false },
    { confirmedOwner: true, canEditTask: false, canEdit: false },
  ])(
    "checks owner ($confirmedOwner) and task editor ($canEditTask) while waiting for the record",
    ({ confirmedOwner, canEditTask, canEdit }) => {
      expect(
        chatProposalRights(rights({ chat: null, confirmedOwner, canEditTask })),
      ).toEqual({
        canWrite: true,
        canDismissConnect: canEditTask,
        canEdit,
      });
    },
  );

  it.each([
    {
      name: "is unlisted, and its computer lets the person only read",
      over: { chat: null, hostLetsAct: false },
    },
    {
      name: "is unlisted, and read-only here",
      over: { chat: null, readOnlyNotice: "Copy" },
    },
    { name: "is archived", over: { chat: { ...OWN, archivedAt: 1 } } },
    { name: "is moving", over: { chat: { ...OWN, pendingMove: true } } },
    { name: "is read-only here", over: { chat: TEAM, readOnlyNotice: "Copy" } },
  ])("takes no message in a chat that $name", ({ over }) => {
    expect(chatProposalRights(rights(over))).toEqual({
      canWrite: false,
      canEdit: false,
      canDismissConnect: false,
    });
  });
});
