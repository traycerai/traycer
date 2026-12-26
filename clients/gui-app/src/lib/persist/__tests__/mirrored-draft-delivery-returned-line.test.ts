import {
  editedContent,
  waitingSandboxSend,
} from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, target } from "./mirrored-draft-delivery-test-support";

async function openBoxSend() {
  const o = await waitingSandboxSend();
  o.renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  return o;
}

it.each([
  "returnPendingSandboxSend",
  "returnPendingSandboxSendToDraft",
] as const)(
  "writes the line of a message %s put away in Drafts once, after its send is gone",
  async (by) => {
    const o = await openBoxSend();
    o.newBot.getState().setContent(address.epicId, editedContent);
    const draftId = o.returns.pendingSandboxRecoveryDraftId(o.sendId);

    const returned = o.returns[by](o.sendId);
    expect(returned).toEqual({ kind: "landing-draft", draftId });
    o.returns.afterSandboxReturn(o.sendId, returned, o.record);
    await o.firstLine;
    await o.main.flush();
    await o.ledger.disk.flush();

    expect(o.lines).toEqual([{ returned, stillPending: false }]);
  },
);

/** The message goes back to the free New bot box while main's copy is held. */
async function returnedToHeldBox() {
  const o = await openBoxSend();
  o.notices.hold();
  const returned = o.returns.returnPendingSandboxSend(o.sendId);
  expect(returned).toMatchObject({ kind: "task" });
  o.returns.afterSandboxReturn(o.sendId, returned, o.record);
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  expect(o.lines).toEqual([]);
  return o;
}

it("writes the line of a message back in the New bot box once main's copy arrives, naming that draft", async () => {
  const o = await returnedToHeldBox();
  const { newChatDraftSlotId } =
    await import("@/lib/persist/draft-take-source");

  o.notices.release();
  await o.main.flush();

  const box = o.newBot.getState().draftPatchesByEpicId[address.epicId];
  expect(box?.content).toEqual(MESSAGE_CONTENT);
  expect(o.lines).toMatchObject([
    {
      returned: {
        kind: "task",
        draftId: newChatDraftSlotId(target.accountId, address.epicId, box),
      },
      stillPending: false,
    },
  ]);
});

it("writes no line when the account signs out before main's copy arrives", async () => {
  const o = await returnedToHeldBox();
  const { useAuthStore } = await import("@/stores/auth/auth-store");

  useAuthStore.getState().setSignedOut();
  o.notices.release();
  await o.main.flush();

  expect(o.lines).toEqual([]);
});
