import { expect, it } from "vitest";
import {
  boxDraft,
  boxOnDisk,
  mainCopyArrives,
  openBoxSend,
  stopOntoSandbox,
} from "./mirrored-draft-delivery-returned-box.fixture";
import {
  type ComputerDrafts,
  computerDrafts,
  EMPTY_DOCUMENT,
  mirrorComputer,
  putNewChatDraft,
} from "@/lib/drafts/__tests__/listing-draft-host";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, target } from "./mirrored-draft-delivery-test-support";

/** A model picked in the emptied box, then Stop, with the box's computer on. */
async function returnBesideUploadedPick() {
  const o = await openBoxSend();
  const computer = computerDrafts(target.hostId, target.accountId);
  const first = mirrorComputer(o.renderer.mirror, computer);
  await first.listed;
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  o.newBot.getState().setSettings(address.epicId, picked);
  await first.session.flush(null);
  stopOntoSandbox(o);
  await mainCopyArrives(o);
  await first.session.flush(null);
  return { o, computer, first, picked };
}

function boxUploads(computer: ComputerDrafts): string[] {
  return computer.upserts
    .filter(({ kind }) => kind === "new-chat")
    .map(({ draftId }) => draftId);
}

it("uploads one draft for the box: the message goes on in the pick's", async () => {
  const { o, computer } = await returnBesideUploadedPick();

  const uploads = boxUploads(computer);
  // The pick alone, then the message.
  expect(uploads.length).toBeGreaterThanOrEqual(2);
  expect(new Set(uploads)).toEqual(new Set([boxDraft(o)?.draftId]));
  expect(computer.rows.get(uploads[0])).toMatchObject({
    portable: { content: MESSAGE_CONTENT },
  });
});

it("keeps the message in the box and on disk when the computer lists an empty draft last", async () => {
  const { o, computer, first, picked } = await returnBesideUploadedPick();
  const draftId = boxDraft(o)?.draftId;
  first.release();
  putNewChatDraft(computer, {
    draftId: "empty-other",
    epicId: address.epicId,
    content: EMPTY_DOCUMENT,
    revision: 1,
  });

  await mirrorComputer(o.renderer.mirror, computer).listed;
  await o.main.flush();

  const kept = { draftId, content: MESSAGE_CONTENT };
  expect(boxDraft(o)).toMatchObject({ ...kept, settings: picked });
  expect(await boxOnDisk(o.main)).toMatchObject(kept);
});
