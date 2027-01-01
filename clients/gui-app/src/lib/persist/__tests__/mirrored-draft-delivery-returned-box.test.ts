import { cleanup, waitingSandboxSend } from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import { installFakeWebLocks } from "@/lib/persist/test-support/fake-web-locks";
import {
  boxDraft,
  boxOnDisk,
  mainCopyArrives,
  openBoxSend,
  type OpenSend,
  SANDBOX,
  stopOntoSandbox,
} from "./mirrored-draft-delivery-returned-box.fixture";
import {
  MESSAGE_CONTENT,
  pendingSend,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, target } from "./mirrored-draft-delivery-test-support";
import type { DesktopDraftDelivery } from "@traycer-clients/shared/landing-send-operations";

it("puts a stopped message with its settings and sandbox into a closed, empty box", async () => {
  const o = await waitingSandboxSend();

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    returnedSandbox: SANDBOX,
    ownerHostId: target.hostId,
  });
});

it("keeps a model picked after the Send and brings the message and sandbox", async () => {
  const o = await openBoxSend();
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  o.newBot.getState().setSettings(address.epicId, picked);
  await o.main.flush();
  expect(boxDraft(o)?.settings).toEqual(picked);

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: picked,
    returnedSandbox: SANDBOX,
  });
});

it("keeps a folder added after the Send and brings the message, settings and sandbox", async () => {
  const o = await openBoxSend();
  const { emptyLandingDraftWorkspaceSnapshot } =
    await import("@/stores/home/landing-draft-store");
  o.newBot
    .getState()
    .addResolvedFolders(address.epicId, emptyLandingDraftWorkspaceSnapshot(), [
      {
        path: "/work/app",
        name: "app",
        repoIdentifier: null,
        hostId: target.hostId,
      },
    ]);
  await o.main.flush();
  expect(boxDraft(o)?.workspace?.folders).toEqual(["/work/app"]);

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    workspace: { folders: ["/work/app"] },
    returnedSandbox: SANDBOX,
  });
});

it.each([
  {
    dropped: false,
    outcome:
      "leaves the returned sandbox out once another host was picked after the Send",
  },
  {
    dropped: true,
    outcome: "keeps the returned sandbox once an empty box's pick was dropped",
  },
])("$outcome", async ({ dropped }) => {
  const o = await openBoxSend();
  const { forgetPlacementPick, supersedeReturnedSandbox } =
    await import("@/lib/sandboxes/returned-sandbox");
  const { dropEmptyNewBotPick } = await import("@/lib/composer/new-bot-pick");
  const { newConversationSurfaceKey } =
    await import("@/stores/host/surface-host-selection-store");
  const surfaceKey = newConversationSurfaceKey(address.epicId);
  cleanup.push(() => forgetPlacementPick(surfaceKey));
  supersedeReturnedSandbox(surfaceKey);
  if (dropped) dropEmptyNewBotPick(address.epicId);

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  const box = boxDraft(o);
  expect(box).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
  });
  if (dropped) expect(box?.returnedSandbox).toMatchObject(SANDBOX);
  else expect(box?.returnedSandbox ?? null).toBeNull();
});

it("keeps what the person types before main's copy arrives, after the message", async () => {
  const o = await openBoxSend();
  const { recordNewChatAuthoredEdit } =
    await import("@/stores/epics/new-conversation-modal-store");
  stopOntoSandbox(o);
  const typed = {
    type: "doc",
    content: [
      ...(MESSAGE_CONTENT.content ?? []),
      { type: "paragraph", content: [{ type: "text", text: "and one more" }] },
    ],
  };

  // A key press comes in a later task than the Stop.
  await new Promise((done) => setImmediate(done));
  o.newBot.getState().setContent(address.epicId, typed);
  recordNewChatAuthoredEdit(address.epicId);
  await mainCopyArrives(o);

  expect(boxDraft(o)).toMatchObject({
    content: typed,
    settings: PICKED_SETTINGS,
    returnedSandbox: SANDBOX,
  });
});

/** The task's New bot dialog, open; it mounts again for a new `box`. */
async function openNewBotDialog() {
  const { useNewConversationModalOpenStore } =
    await import("@/stores/epics/new-conversation-modal-open-store");
  const request = {
    epicId: address.epicId,
    tabId: "tab-1",
    placement: null,
    parentId: null,
    hostId: null,
  };
  useNewConversationModalOpenStore.getState().open(request);
  return { request, dialog: useNewConversationModalOpenStore };
}

it("mounts the open, empty New bot dialog again with the message, before main's copy arrives", async () => {
  const o = await openBoxSend();
  const { request, dialog } = await openNewBotDialog();

  stopOntoSandbox(o);

  const reopened = dialog.getState().request;
  expect(reopened).toMatchObject(request);
  expect(reopened?.box).toBeDefined();
  expect(boxDraft(o)?.content).toEqual(MESSAGE_CONTENT);
});

it("writes the line once, naming the draft the box holds at the end", async () => {
  const o = await openBoxSend();
  const { newChatDraftSlotId } =
    await import("@/lib/persist/draft-take-source");

  stopOntoSandbox(o);
  await o.main.flush();
  expect(o.lines).toEqual([]);
  await mainCopyArrives(o);

  expect(o.lines).toMatchObject([
    {
      returned: {
        kind: "task",
        draftId: newChatDraftSlotId(
          target.accountId,
          address.epicId,
          boxDraft(o),
        ),
      },
      stillPending: false,
    },
  ]);
});

const SECOND_MESSAGE = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "the next one" }] },
  ],
};

interface BoxSend {
  readonly sendId: string;
  readonly drafts: readonly DesktopDraftDelivery[];
}

/** Type a second message in the emptied box and send it to a sandbox too. */
async function sendFromBox(o: OpenSend): Promise<BoxSend> {
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  o.newBot.getState().setContent(address.epicId, SECOND_MESSAGE);
  modal.recordNewChatAuthoredEdit(address.epicId);
  await o.main.flush();
  const patch = boxDraft(o);
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the second message's draft");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected desktop draft admission");
  await o.main.flush();
  const sendId = crypto.randomUUID();
  const drafts = [
    { draftId: patch.draftId, target, source, sandboxSendId: sendId },
  ];
  expect(
    o.renderer.port.reserveDesktopSandboxDraft(
      sendId,
      address.epicId,
      target.accountId,
      drafts,
    ),
  ).toBe(true);
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "chat", parentId: null, placement: null },
      content: SECOND_MESSAGE,
      draftDeliveries: drafts,
    }),
  );
  o.newBot.getState().clearDraft(address.epicId, null);
  await o.main.flush();
  return { sendId, drafts };
}

/** The second send's chat was created and its first turn started. */
async function deliver(o: OpenSend, second: BoxSend): Promise<void> {
  const scope = {
    hostId: target.hostId,
    epicId: address.epicId,
    chatId: "second-chat",
    accountId: target.accountId,
  };
  const messageId = crypto.randomUUID();
  expect(
    o.renderer.port.trackDesktopChatDraftSend(scope, messageId, second.drafts, {
      clientActionId: crypto.randomUUID(),
      content: SECOND_MESSAGE,
      settings: PICKED_SETTINGS,
      accountContext: { type: "PERSONAL" },
      worktreeIntent: null,
    }),
  ).toBe(true);
  o.renderer.port.settleDesktopChatDraftSend(scope, messageId, true);
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  usePendingSandboxSendStore.getState().remove(second.sendId);
  await o.main.flush();
}

it.each([
  { second: "delivered", settle: deliver },
  { second: "still waiting", settle: () => Promise.resolve() },
])(
  "puts the first of two messages back beside a pick, with the second $second",
  async ({ settle }) => {
    const o = await openBoxSend();
    const second = await sendFromBox(o);
    await settle(o, second);
    const picked = { ...PICKED_SETTINGS, model: "picked-after-both" };
    o.newBot.getState().setSettings(address.epicId, picked);
    await o.main.flush();

    stopOntoSandbox(o);
    await mainCopyArrives(o);

    const returned = {
      content: MESSAGE_CONTENT,
      settings: picked,
      returnedSandbox: SANDBOX,
    };
    expect(boxDraft(o)).toMatchObject(returned);
    await o.main.flush();
    expect(boxDraft(o)).toMatchObject(returned);
    expect(await boxOnDisk(o.main)).toMatchObject({
      content: MESSAGE_CONTENT,
      settings: { model: picked.model },
    });
  },
);

it("brings the message's folder back beside a model picked since", async () => {
  const o = await openBoxSend();
  const { emptyLandingDraftWorkspaceSnapshot } =
    await import("@/stores/home/landing-draft-store");
  o.newBot
    .getState()
    .addResolvedFolders(address.epicId, emptyLandingDraftWorkspaceSnapshot(), [
      {
        path: "/work/sent",
        name: "sent",
        repoIdentifier: null,
        hostId: target.hostId,
      },
    ]);
  const second = await sendFromBox(o);
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  o.newBot.getState().setSettings(address.epicId, picked);
  await o.main.flush();
  expect(boxDraft(o)?.workspace ?? null).toBeNull();

  const { holdPendingSandboxSendOwnership } =
    await import("@/lib/sandboxes/pending-sandbox-send-ownership");
  // The fixture's locks are one queue, which the first send holds.
  const locks = installFakeWebLocks();
  cleanup.push(() => locks.restore());
  const owner = holdPendingSandboxSendOwnership(second.sendId);
  cleanup.push(owner.release);
  await owner.ready;
  const sent = { ...o, sendId: second.sendId };
  stopOntoSandbox(sent);
  await mainCopyArrives(sent);
  await o.main.flush();

  const whole = {
    content: SECOND_MESSAGE,
    settings: picked,
    workspace: { folders: ["/work/sent"] },
  };
  expect(boxDraft(o)).toMatchObject(whole);
  expect(await boxOnDisk(o.main)).toMatchObject({
    content: SECOND_MESSAGE,
    workspace: { folders: ["/work/sent"] },
  });
});
