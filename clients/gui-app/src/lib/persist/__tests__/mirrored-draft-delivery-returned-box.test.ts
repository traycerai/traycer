import { waitingSandboxSend } from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import type { DesktopStateTestMain } from "./desktop-state-test-bridge";
import type { ReturnedPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { address, target } from "./mirrored-draft-delivery-test-support";

const SANDBOX = {
  target: {
    kind: "existing",
    hostId: "sandbox-host",
    sandboxId: "sandbox-1",
    name: "box",
    configuration: { kind: "personal" },
    verb: "start",
  },
  clientRequestId: null,
} as const;

/** What the steps below need of a waiting send. */
interface OpenSend {
  readonly main: DesktopStateTestMain;
  readonly sendId: string;
  readonly firstLine: Promise<void>;
  readonly record: (returned: ReturnedPendingSandboxSend) => void;
  readonly notices: {
    readonly hold: () => void;
    readonly release: () => void;
    readonly count: () => number;
  };
  readonly newBot: typeof import("@/stores/epics/new-conversation-modal-store").useNewConversationModalStore;
  readonly returns: typeof import("@/lib/sandboxes/pending-sandbox-send");
}

/** A waiting send whose task composer is open, so the person can pick in it. */
async function openBoxSend() {
  const o = await waitingSandboxSend();
  o.renderer.mirror.bindNewChatDraftHost(address.epicId, target.hostId);
  // Main's word of the emptied box would take a pick made before it lands.
  await o.main.flush();
  return o;
}

/**
 * Stop the send onto its sandbox, holding back main's copy of the draft. Main
 * is not flushed first: that drops a pick from this window.
 */
function stopOntoSandbox(o: OpenSend) {
  o.notices.hold();
  const returned = o.returns.returnPendingSandboxSendToSandbox(o.sendId, {
    kind: "stage",
    ...SANDBOX,
  });
  expect(returned).toMatchObject({ kind: "task" });
  o.returns.afterSandboxReturn(o.sendId, returned, o.record);
}

/** Let main's copy reach the window; the record is written once it has. */
async function mainCopyArrives(o: OpenSend) {
  await o.main.flush();
  expect(o.notices.count()).toBeGreaterThan(0);
  o.notices.release();
  await o.main.flush();
  await o.firstLine;
}

function boxDraft(o: OpenSend) {
  return o.newBot.getState().draftPatchesByEpicId[address.epicId];
}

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
  const { recordNewChatAuthoredEdit } =
    await import("@/stores/epics/new-conversation-modal-store");
  const picked = { ...PICKED_SETTINGS, model: "picked-after-send" };
  o.newBot.getState().setSettings(address.epicId, picked);
  recordNewChatAuthoredEdit(address.epicId);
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
  const { recordNewChatAuthoredEdit } =
    await import("@/stores/epics/new-conversation-modal-store");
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
  recordNewChatAuthoredEdit(address.epicId);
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

it("leaves the returned sandbox out once another host was picked after the Send", async () => {
  const o = await openBoxSend();
  const { supersedeReturnedSandbox } =
    await import("@/lib/sandboxes/returned-sandbox");
  const { newConversationSurfaceKey } =
    await import("@/stores/host/surface-host-selection-store");
  supersedeReturnedSandbox(newConversationSurfaceKey(address.epicId));

  stopOntoSandbox(o);
  await mainCopyArrives(o);

  const box = boxDraft(o);
  expect(box).toMatchObject({
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
  });
  expect(box?.returnedSandbox ?? null).toBeNull();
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
