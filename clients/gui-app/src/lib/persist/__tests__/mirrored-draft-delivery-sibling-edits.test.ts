import {
  harness,
  openRenderer,
  start,
  editedContent,
  mirroredDraft,
} from "./mirrored-draft-delivery.fixture";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { expect, it, vi } from "vitest";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import { MESSAGE_CONTENT } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  mountEchoHost,
  parkComposerProjection,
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

it.each(["text", "paste"])(
  "lets a sibling send the original while keeping an unseen replica edit (%s)",
  async (kind) => {
    const { main, ledger, renderer: editing } = await start();
    const store = editing.composer;
    store.setAuthoredComposerSnapshot(address, target.hostId, MESSAGE_CONTENT, {
      from: 1,
      to: 1,
    });
    const { draftId, generation } = store.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected shared ID");
    store.composerDraftRememberSynced(draftId, 1, generation, target.hostId);
    await main.flush();

    const release = parkComposerProjection(main, "w2");
    const sending = await openRenderer(main, ledger, "w2");
    expect(
      store.applyComposerHostDocument({
        ...mirroredDraft({
          draftId,
          kind: "chat-composer",
          chatId: address.chatId,
          content: MESSAGE_CONTENT,
        }),
        origin: "replica",
        ownerHostId: "other-host",
        adoption: { state: "adopted", hostId: "other-host" },
      }),
    ).toBe(true);
    expect(store.readComposerDraftSnapshot(address).origin).toBe("replica");
    const image = (attrs: Record<string, string>): JsonContent => ({
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "imageAttachment", attrs }] },
      ],
    });
    const finalContent =
      kind === "paste" ? image({ hash: "a".repeat(64) }) : editedContent;
    store.setAuthoredComposerSnapshot(
      address,
      target.hostId,
      kind === "paste" ? image({ b64content: "pending" }) : editedContent,
      {
        from: 1,
        to: 1,
      },
    );
    // The slot used to order sibling sends and the fork's mirrored
    // delivery are distinct until the edit is projected back.
    const fork = store.readComposerDraftSnapshot(address);
    expect(fork.draftId).not.toBe(draftId);
    expect(fork.supersedes).toBe(draftId);
    expect(
      editing.mirror.captureComposerDraftDeliveries(address, target.hostId)
        .draftDeliveries,
    ).toMatchObject([
      { draftId: fork.draftId, source: { draftId } },
      { draftId, target: { retract: true } },
    ]);
    if (kind === "paste")
      store.useComposerDraftStore
        .getState()
        .setSnapshot(address, finalContent, { from: 1, to: 1 });
    await main.flush();
    const observer = await openRenderer(main, ledger, "w4");
    expect(
      observer.composer.readComposerDraftSnapshot(address).content,
    ).toEqual(finalContent);
    expect(sending.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId,
      content: MESSAGE_CONTENT,
    });
    const messageId = dispatchCaptured(sending);
    expect(sending.session.sent.some((action) => action.kind === "send")).toBe(
      true,
    );
    release();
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
    await main.flush();
    expect(ledger.store.retiredState(draftId)).toBe("retired");
    const reopened = await openRenderer(main, ledger, "w3");
    const replacement = reopened.composer.readComposerDraftSnapshot(address);
    expect(replacement.draftId).not.toBe(draftId);
    expect(replacement.content).toEqual(finalContent);
  },
);

it.each(["caret movement", "authored edit", "paste with a lost reply"])(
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
    let lateContent: JsonContent = {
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
    } else if (change === "paste with a lost reply") {
      ledger.loseNextReply("w1", "author-composer-draft");
      stale.composer.setAuthoredComposerSnapshot(
        address,
        target.hostId,
        {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "imageAttachment", attrs: { b64content: "pending" } },
              ],
            },
          ],
        },
        { from: 1, to: 1 },
      );
      lateContent = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "imageAttachment", attrs: { hash: "a".repeat(64) } },
            ],
          },
        ],
      };
      store.setSnapshot(address, lateContent, { from: 1, to: 1 });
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

it.each([null, "ancestor"])(
  "keeps a sibling editing %s off an unseen replica ID",
  async (ancestor) => {
    const { main, ledger, renderer } = await start();
    const replica = {
      ...mirroredDraft({
        draftId: "unseen-replica",
        kind: "chat-composer",
        chatId: address.chatId,
        content: MESSAGE_CONTENT,
      }),
      origin: "replica" as const,
      ownerHostId: "other-host",
      adoption: { state: "adopted" as const, hostId: "other-host" },
    };
    if (ancestor !== null) {
      expect(
        renderer.composer.applyComposerHostDocument({
          ...replica,
          draftId: ancestor,
        }),
      ).toBe(true);
      await main.flush();
    }
    const release = parkComposerProjection(main, "w2");
    const editor = await openRenderer(main, ledger, "w2");
    const host = mountEchoHost(editor, target.hostId);
    harness.cleanup.push(() =>
      editor.mirror.releaseDraftMirrorSession(target.hostId),
    );
    await host.subscribed;
    editor.mirror.bindComposerDraftHost(address, target.hostId);
    harness.cleanup.push(() =>
      editor.mirror.unbindComposerDraftHost(address, target.hostId),
    );
    expect(
      renderer.composer.applyComposerHostDocument({
        ...replica,
        supersedes: ancestor,
      }),
    ).toBe(true);
    await main.flush();
    expect(editor.composer.readComposerDraftSnapshot(address).draftId).toBe(
      ancestor,
    );
    editor.composer.setAuthoredComposerSnapshot(
      address,
      target.hostId,
      editedContent,
      { from: 1, to: 1 },
    );
    const fresh = editor.composer.readComposerDraftSnapshot(address).draftId;
    expect(fresh).toEqual(expect.any(String));
    expect(fresh).not.toBe("unseen-replica");
    expect(fresh).not.toBe(ancestor);
    await main.flush();
    release();
    await host.session.flush(null);
    expect(host.upserts).toMatchObject([
      { draftId: fresh, supersedes: ancestor },
    ]);
    const reopened = await openRenderer(main, ledger, "w3");
    expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
      draftId: fresh,
      content: editedContent,
    });
  },
);

it("waits for the shared row before mirroring first input over an admitted replica", async () => {
  const { main, ledger, renderer } = await start();
  const release = parkComposerProjection(main, "w2");
  const editor = await openRenderer(main, ledger, "w2");
  const host = mountEchoHost(editor, target.hostId);
  harness.cleanup.push(() =>
    editor.mirror.releaseDraftMirrorSession(target.hostId),
  );
  await host.subscribed;
  await host.session.refresh();
  editor.mirror.bindComposerDraftHost(address, target.hostId);
  harness.cleanup.push(() =>
    editor.mirror.unbindComposerDraftHost(address, target.hostId),
  );
  const store = renderer.composer;
  store.setAuthoredComposerSnapshot(address, target.hostId, MESSAGE_CONTENT, {
    from: 1,
    to: 1,
  });
  const { draftId, generation } = store.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected shared ID");
  store.composerDraftRememberSynced(draftId, 1, generation, target.hostId);
  await main.flush();
  expect(
    store.applyComposerHostDocument({
      ...mirroredDraft({
        draftId,
        kind: "chat-composer",
        chatId: address.chatId,
        content: MESSAGE_CONTENT,
      }),
      origin: "replica",
      ownerHostId: "other-host",
      adoption: { state: "adopted", hostId: "other-host" },
    }),
  ).toBe(true);
  await main.flush();
  expect(main.service.mirroredDraftOwner(draftId)).toBe("other-host");
  expect(editor.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
  editor.composer.setAuthoredComposerSnapshot(
    address,
    target.hostId,
    editedContent,
    { from: 1, to: 1 },
  );
  await host.session.flush(null);
  expect(host.upserts).toEqual([]);
  await main.flush();
  release();
  await main.flush();
  await host.session.flush(null);
  expect(host.upserts.at(-1)).toMatchObject({
    kind: "chat-composer",
    portable: { content: editedContent },
  });
});
