import {
  harness,
  openRenderer,
  start,
  editedContent,
} from "./mirrored-draft-delivery.fixture";
import { expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  target,
} from "./mirrored-draft-delivery-test-support";

it("publishes a live row again to a renderer opened while the retirement ledger was unread", async () => {
  const { main, ledger, renderer: first } = await start();
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const draftId = first.composer.readComposerDraftSnapshot(address).draftId;
  expect(draftId).not.toBeNull();
  await main.flush();

  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("retirement ledger temporarily unreadable");
  });
  ledger.store.load();
  const second = await openRenderer(main, ledger, "w2");
  expect(second.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  read.mockRestore();
  ledger.store.load();
  await main.flush();

  expect(second.composer.readComposerDraftSnapshot(address).draftId).toBe(
    draftId,
  );
  expect(second.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

it.each(["caret movement", "authored edit"])(
  "requires authorship before a late %s creates a successor",
  async (change) => {
    const { main, ledger, renderer: stale } = await start();
    stale.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    const { draftId } = stale.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected original draft");
    await main.flush();

    const sending = await openRenderer(main, ledger, "w2");
    sending.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    await main.flush();
    expect(stale.composer.readComposerDraftSnapshot(address).content).toEqual(
      editedContent,
    );
    expect(sending.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId,
      content: MESSAGE_CONTENT,
    });
    const messageId = dispatchCaptured(sending);
    sending.session.callbacks().onMessageDeliveryChanged({
      ...base,
      kind: "messageDeliveryChanged",
      delivery: {
        messageId,
        revision: 1,
        state: {
          phase: "started",
          turnId: "turn",
          assistantMessageId: "assistant-message",
        },
        worktreeIntent: null,
      },
    });
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    const lateContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "typed after confirmation" }],
        },
      ],
    };
    const store = stale.composer.useComposerDraftStore.getState();
    if (change === "caret movement") {
      store.setSelection(address, { from: 2, to: 2 }, target.hostId);
    } else {
      stale.composer.setAuthoredComposerSnapshot(
        address,
        target.hostId,
        lateContent,
        { from: 1, to: 1 },
      );
    }
    await main.flush();
    const reopened = await openRenderer(main, ledger, "w3");
    const restored = reopened.composer.readComposerDraftSnapshot(address);
    if (change === "caret movement") {
      expect(restored.draftId).toBeNull();
    } else {
      expect(restored.draftId).not.toBe(draftId);
      expect(restored.content).toEqual(lateContent);
    }
  },
);

it("keeps the sending window detached when main republishes the record for a different draft", async () => {
  const { main, renderer, ledger } = await start();
  const other = { ...address, chatId: "other-chat" };
  const drafts = renderer.composer.useComposerDraftStore.getState();
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  drafts.replaceDraft(other, editedContent, null);
  const otherId = renderer.composer.readComposerDraftSnapshot(other).draftId;
  if (otherId === null) throw new Error("expected other draft");
  await main.flush();

  dispatchCaptured(renderer);
  renderer.composer.detachComposerDraftAfterDispatch(address);
  expect(
    renderer.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  // A sibling finishes an unrelated draft while the first is still in flight.
  ledger.openWindow("other").landingSends.call({
    kind: "retire-draft",
    draftId: otherId,
    clearRevision: 0,
    deleteTarget: target,
    hostDeleted: false,
    hostDelivered: true,
  });
  await main.flush();
  expect(renderer.composer.readComposerDraftSnapshot(other).draftId).toBeNull();
  expect(
    renderer.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it.each([undefined, "legacy-composer-chat"])(
  "retires a legacy composer row restored with persisted ID %s",
  async (legacyId) => {
    window.localStorage.clear();
    const { chatDraftKey } = await import("@/lib/drafts/chat-draft-address");
    window.localStorage.setItem(
      "traycer-gui-app:composer-drafts-by-task",
      JSON.stringify({
        state: {
          drafts: {
            [chatDraftKey(address)]: {
              content: MESSAGE_CONTENT,
              selection: null,
              ...(legacyId === undefined ? {} : { draftId: legacyId }),
            },
          },
          pendingSubmittedDraftDeletes: {},
        },
        version: 1,
      }),
    );
    const main = await DesktopStateTestMain.create();
    harness.preferences = main;
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    harness.retirements = ledger;
    const sending = await openRenderer(main, ledger, "w1");
    const { draftId } = sending.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected derived legacy draft ID");
    await main.flush();

    const messageId = dispatchCaptured(sending);
    sending.composer.detachComposerDraftAfterDispatch(address);
    sending.session.callbacks().onMessageDeliveryChanged({
      ...base,
      kind: "messageDeliveryChanged",
      delivery: {
        messageId,
        revision: 1,
        state: {
          phase: "started",
          turnId: "turn",
          assistantMessageId: "assistant-message",
        },
        worktreeIntent: null,
      },
    });
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    await main.flush();
    const reopened = await openRenderer(main, ledger, "w2");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);
