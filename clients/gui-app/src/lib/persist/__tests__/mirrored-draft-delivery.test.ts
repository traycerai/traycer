import type { ListChatRecordsResponseV18 } from "@traycer/protocol/host/epic/chat-records";
import { UNARY_RESPONSE_TIMEOUT_MS } from "@traycer/protocol/host-transport/remote/config";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import {
  chatRecoveryDraftId,
  HELD_LANDING_SEND_DEADLINE_MS,
} from "@traycer-clients/shared/landing-send-operations";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import type { ChatTranscriptDerived } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatQueueState } from "@traycer/protocol/host/agent/gui/subscribe";
import { expect, it, vi } from "vitest";
import {
  type DraftDocument,
  type DraftsUpsertResponse,
  type DraftWrite,
} from "@traycer/protocol/host/drafts/schemas";
import { fakeDraftStreamClient } from "@/lib/drafts/__tests__/draft-mirror-test-stream";
import { QueryClient } from "@tanstack/react-query";
import { hostRpcRegistry } from "@traycer/protocol/host";
import {
  HostClient,
  type VersionedHostRequester,
} from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS } from "@/lib/drafts/draft-capability";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "./desktop-state-test-bridge";
import { nodeDesktopStateFs } from "../../../../../desktop/src/electron-main/desktop-state/desktop-state-service";
import {
  FaultyLandingSendsFs,
  LandingSendsTestMain,
} from "./landing-sends-test-main";
import {
  ManualSendsClock,
  UndeliveredSendsTestMain,
} from "./undelivered-sends-test-main";
import { UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
  pendingSend,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { createStubBrowserAnnotationPayloadFor } from "@/lib/browser-view/annotation/__tests__/browser-annotation-fixtures";

import {
  address,
  base,
  createMirroredDraftDeliveryHarness,
  dispatchCaptured,
  identity,
  parkComposerProjection,
  target,
  type Renderer,
} from "./mirrored-draft-delivery-test-support";

const harness = createMirroredDraftDeliveryHarness();
const {
  alignRendererLaunchTime,
  openRenderer,
  openRendererBeforeSnapshot,
  start,
  cleanup,
} = harness;

it("holds a confirmed mirrored delivery through a failed ledger write and Clear", async () => {
  const { main, ledger, renderer } = await start();
  const draftId = "late-host-confirmation";
  ledger.fs.failNext = "write";
  renderer.port.recordDesktopDraftDelivery({ draftId, target });
  expect(ledger.store.retiredState(draftId)).toBe("unknown");

  await main.service.clear({ requestId: "clear" });
  ledger.clock.advance(1_000);

  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: target },
  ]);
  expect(
    await readFile(join(main.directory, "landing-sends.json"), "utf8"),
  ).toContain(draftId);
});

it.each(["first press", "retry after host refusal", "restored window"])(
  "removes a task composer draft on confirmation after %s",
  async (path) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a task composer draft ID");
    await main.flush();
    const renderer =
      path === "restored window"
        ? await openRenderer(main, ledger, "w2")
        : first;
    const { session, composer, mirror } = renderer;
    expect(composer.readComposerDraftSnapshot(address).draftId).toBe(draftId);
    const dispatch = () => {
      const sent = session.handle.store.getState().sendMessage({
        content: MESSAGE_CONTENT,
        sender: { type: "user", userId: target.accountId },
        settings: PICKED_SETTINGS,
        attachments: [],
        deliveryPolicy: "auto",
        restore: {
          content: MESSAGE_CONTENT,
          browserAnnotations: [],
          ...mirror.captureComposerDraftDeliveries(address, target.hostId),
        },
      });
      if (sent === null) throw new Error("expected a chat send");
      return sent;
    };
    const acknowledge = (
      clientActionId: string,
      status: "accepted" | "rejected",
    ) => {
      session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        clientActionId,
        action: "send",
        status,
        reason: status === "rejected" ? "try again" : null,
        code: status === "rejected" ? "SEND_REFUSED" : null,
        backgroundStopTaskIds: [],
        token: null,
      });
    };
    let deliveredDraftId = draftId;
    if (path === "retry after host refusal") {
      const firstSend = dispatch();
      composer.detachComposerDraftAfterDispatch(address);
      acknowledge(firstSend.clientActionId, "rejected");
      await main.flush();
      const returned = composer.readComposerDraftSnapshot(address);
      expect(returned.content).toEqual(MESSAGE_CONTENT);
      if (returned.draftId === null)
        throw new Error("expected the refused prompt back");
      expect(returned.draftId).not.toBe(draftId);
      deliveredDraftId = returned.draftId;
    }
    const delivered = dispatch();
    acknowledge(delivered.clientActionId, "accepted");
    expect(ledger.view().deliveries).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ draftId: deliveredDraftId }),
      ]),
    );
    session.callbacks().onMessageDeliveryChanged({
      ...base,
      kind: "messageDeliveryChanged",
      delivery: {
        messageId: delivered.messageId,
        revision: 1,
        state: {
          phase: "started",
          turnId: "turn",
          assistantMessageId: "assistant-message",
        },
        worktreeIntent: null,
      },
    });

    expect(ledger.view().deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          draftId: deliveredDraftId,
          deleteTarget: target,
        }),
      ]),
    );
    await main.flush();
    expect(
      first.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    expect(composer.readComposerDraftSnapshot(address).draftId).toBeNull();
    await main.flush();
    expect(
      await readFile(
        join(main.directory, "composer-drafts-by-task.json"),
        "utf8",
      ),
    ).not.toContain(draftId);
  },
);

it.each(["answer", "skip", "reconnect snapshot"])(
  "retires interview answers after %s settles the interview",
  async (path) => {
    const { main, ledger, renderer } = await start();
    const { session, interview, chat } = renderer;
    const blockId = "interview-a";
    const callbacks = session.callbacks();
    callbacks.onInterviewRequested({
      ...base,
      kind: "interviewRequested",
      blockId,
      requestedAt: 1,
    });
    interview.useInterviewDraftStore.getState().saveDraft(address, blockId, {
      pageIndex: 0,
      answers: [{ selected: ["A"], otherText: "", otherSelected: false }],
    });
    const row = interview.readInterviewDraftSnapshot(address, blockId);
    if (row === null) throw new Error("expected an interview draft");
    await main.flush();
    const lifecycle = {
      ...base,
      blockId,
      resolvedAt: 2,
      settlementId: "answer-1",
      settlementSource: "gui" as const,
      delivery: null,
    };
    if (path === "answer") {
      expect(
        session.handle.store.getState().interviewAnswer(blockId, []),
      ).not.toBeNull();
      expect(ledger.store.retiredState(row.draftId)).toBe("live");
      callbacks.onInterviewAnswered({
        ...lifecycle,
        kind: "interviewAnswered",
        answers: [],
      });
    } else if (path === "skip") {
      expect(
        session.handle.store.getState().interviewSkip(blockId, "skipped", []),
      ).not.toBeNull();
      expect(ledger.store.retiredState(row.draftId)).toBe("live");
      callbacks.onInterviewErrored({
        ...lifecycle,
        kind: "interviewErrored",
        outcome: "skipped",
        reason: "skipped",
        draftAnswers: [],
      });
    } else {
      chat.emitLegacySnapshot(callbacks, identity, {
        pendingFallback: undefined,
        pendingReturn: undefined,
      });
    }
    expect(ledger.view().deliveries).toMatchObject([
      { draftId: row.draftId, deleteTarget: target },
    ]);
    await main.flush();
    expect(interview.readInterviewDraftSnapshot(address, blockId)).toBeNull();
    expect(
      await readFile(
        join(main.directory, "interview-drafts-by-task.json"),
        "utf8",
      ),
    ).not.toContain(row.draftId);
  },
);

it("withholds a persisted composer draft while confirmed retirement is pending on open", async () => {
  const { main, ledger, renderer: first } = await start();
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = first.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected original draft");
  await main.flush();

  ledger.fs.failNext = "write";
  first.port.recordDesktopDraftDelivery({ draftId, target });
  expect(ledger.store.retiredState(draftId)).toBe("unknown");
  const second = await openRenderer(main, ledger, "w2");
  expect(second.composer.readComposerDraftSnapshot(address).draftId).toBeNull();
});

const editedContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "only in W2" }] },
  ],
};

it("keeps a sibling's edit which never went in the confirmed send", async () => {
  const { main, ledger, renderer: first } = await start();
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = first.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected original draft");
  await main.flush();
  const messageId = dispatchCaptured(first);
  const sibling = await openRenderer(main, ledger, "w2");
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );

  first.session.callbacks().onMessageDeliveryChanged({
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
  const after = await openRenderer(main, ledger, "w3");
  expect(after.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  expect(after.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
});

it.each(["readable", "unread"])(
  "retires a chat draft from replacement-window delivery evidence with the ledger %s",
  async (ledgerStatus) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected original draft");
    await main.flush();
    const messageId = dispatchCaptured(first);
    first.composer.detachComposerDraftAfterDispatch(address);
    await main.flush();
    first.session.handle.dispose();
    ledger.closeWindow("w1");

    await ledger.close();
    const path = join(main.directory, "landing-sends.json");
    const saved = await readFile(path, "utf8");
    if (ledgerStatus === "unread") await writeFile(path, "{");
    const clock = new ManualSendsClock();
    const restarted = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      clock,
    );
    harness.retirements = restarted;
    alignRendererLaunchTime(clock);
    const after = await openRenderer(main, restarted, "w2");
    after.session.callbacks().onMessageDeliveryChanged({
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
    expect(
      after.session.handle.store.getState().messageDelivery?.messageId,
    ).toBe(messageId);
    if (ledgerStatus === "unread") {
      expect(restarted.store.retiredState(draftId)).toBe("unknown");
      after.session.handle.dispose();
      restarted.closeWindow("w2");
      await writeFile(path, saved);
      clock.advance(1_000);
    }
    expect(restarted.store.retiredState(draftId)).toBe("retired");
    expect(restarted.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
  },
);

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
      store.replaceDraft(address, lateContent, null);
      stale.composer.recordComposerAuthoredEdit(address);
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

it("keeps an authored sibling edit when two windows increment the same starting revision", async () => {
  const { main, ledger, renderer: sender } = await start();
  const baseContent = {
    type: "doc",
    content: [
      { type: "paragraph", content: [{ type: "text", text: "shared base" }] },
    ],
  };
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, baseContent, null);
  sender.composer.recordComposerAuthoredEdit(address);
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected shared draft");
  await main.flush();

  const release = parkComposerProjection(main, "w2");
  const sibling = await openRenderer(main, ledger, "w2");
  expect(sibling.composer.readComposerDraftSnapshot(address).content).toEqual(
    baseContent,
  );
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  sender.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const sentRevision =
    sender.composer.readComposerDraftSnapshot(address).revision;
  const messageId = dispatchCaptured(sender);
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  expect(sibling.composer.readComposerDraftSnapshot(address)).toMatchObject({
    draftId,
    content: editedContent,
    revision: sentRevision,
  });
  await main.flush();
  const before = await openRenderer(main, ledger, "w3");
  expect(before.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  release();

  sender.session.callbacks().onMessageDeliveryChanged({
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
  const after = await openRenderer(main, ledger, "w4");
  expect(after.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  expect(after.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
});

it("keeps another admitted payload when a window sends the older version it still shows", async () => {
  const { main, ledger, renderer: first } = await start();
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  first.composer.recordComposerAuthoredEdit(address);
  await main.flush();

  const release = parkComposerProjection(main, "w2");
  const sending = await openRenderer(main, ledger, "w2");
  const { draftId } = sending.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the shared draft");
  first.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  first.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  expect(sending.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );

  const messageId = dispatchCaptured(sending);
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
  expect(reopened.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: editedContent,
  });
  expect(reopened.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    draftId,
  );
});

it("keeps a newer edit after Clear and refuses the previously taken host draft", async () => {
  const { main, ledger, renderer } = await start();
  // Start from a nonzero Clear generation so the proof must carry it.
  await main.service.clear({ requestId: "earlier-clear" });
  const drafts = renderer.composer.useComposerDraftStore.getState();
  drafts.replaceDraft(address, editedContent, null);
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  drafts.replaceDraft(address, editedContent, null);
  drafts.replaceDraft(address, MESSAGE_CONTENT, null);
  const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected a draft");
  await main.flush();
  const submission = renderer.mirror.captureComposerDraftDeliveries(
    address,
    target.hostId,
  );
  expect(submission.draftDeliveries?.[0]?.source).toMatchObject({
    draftId,
    clearRevision: main.service.clearFence()?.revision,
  });
  const messageId = dispatchCaptured(renderer);

  await main.service.clear({ requestId: "sibling-clear" });
  const sibling = await openRenderer(main, ledger, "w2");
  expect(
    sibling.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
  expect(
    sibling.composer.applyComposerHostDocument({
      draftId,
      kind: "chat-composer",
      target: { ...address, blockId: null },
      revision: 2,
      lastTouchedAt: 1,
      workspace: null,
      supersedes: null,
      ownerHostId: target.hostId,
      origin: "own",
      adoption: { state: "adopted", hostId: target.hostId },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
      portable: {
        content: MESSAGE_CONTENT,
        selection: null,
        runSettings: null,
        composerMode: "chat",
        blobHashes: [],
        closed: false,
      },
    }),
  ).toBe(false);
  await main.flush();
  sibling.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  sibling.composer.recordComposerAuthoredEdit(address);
  await main.flush();
  const before = await openRenderer(main, ledger, "w3");
  const edited = before.composer.readComposerDraftSnapshot(address);
  expect(edited.draftId).not.toBe(draftId);
  expect(edited.content).toEqual(editedContent);

  renderer.session.callbacks().onMessageDeliveryChanged({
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
  const after = await openRenderer(main, ledger, "w4");
  expect(after.composer.readComposerDraftSnapshot(address).content).toEqual(
    editedContent,
  );
  expect(after.composer.readComposerDraftSnapshot(address).draftId).toBe(
    edited.draftId,
  );
});

function readSuccessor(renderer: Renderer, predecessorId: string) {
  const row = renderer.composer.readComposerDraftSnapshot(address);
  expect(row.content).toEqual(editedContent);
  const { draftId } = row;
  if (draftId === null) throw new Error("expected a saved successor");
  expect(draftId).not.toBe(predecessorId);
  return { ...row, draftId };
}

async function beginSuccessorUpsert(
  renderer: Renderer,
  draft: string | (() => Promise<string>),
  owner: string,
  hostRows: Map<string, DraftDocument> | undefined,
): Promise<() => Promise<void>> {
  const sent = Promise.withResolvers<DraftWrite>();
  const acknowledged = Promise.withResolvers<DraftsUpsertResponse>();
  const messenger = new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => crypto.randomUUID(),
    handlers: {},
  });
  const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
  messenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
    drafts: [...(hostRows?.values() ?? [])],
    tombstones: [],
    snapshotSeq: 0,
  }));
  messenger.setHandlerAtVersion("drafts.upsert", callerVersion, ({ draft }) => {
    sent.resolve(draft);
    return acknowledged.promise;
  });
  messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    ({ draftId }) => ({ deleted: hostRows?.delete(draftId) === true }),
  );
  const entry = { ...mockLocalHostEntry, hostId: owner };
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: (id) => (id === owner ? entry : null),
    messenger,
  });
  host.setRequestContext(
    createRequestContextFixture({
      identity: {
        userId: target.accountId,
        username: target.accountId,
        providerHandle: null,
      },
      origin: "renderer",
    }),
  );
  cleanup.push(() => host.dispose());
  const session = renderer.mirror.acquireDraftMirrorSession({
    hostId: owner,
    streamClient: fakeDraftStreamClient(),
    timing: undefined,
    client: host.createRequester(entry),
  });
  cleanup.push(() => renderer.mirror.releaseDraftMirrorSession(owner));
  renderer.mirror.bindComposerDraftHost(address, owner);
  const draftId = typeof draft === "string" ? draft : await draft();
  const upload = session.flush(typeof draft === "string" ? [draftId] : null);
  const write = await Promise.race([
    sent.promise,
    upload.then(() => {
      throw new Error("the successor flush finished without dispatching");
    }),
  ]);
  expect(write.draftId).toBe(draftId);
  if (write.kind !== "chat-composer")
    throw new Error("expected a composer upsert");
  return () => {
    const draft: DraftDocument = {
      ...write,
      revision: 1,
      ownerHostId: owner,
      supersedes: null,
      origin: "own",
      adoption: { state: "adopted", hostId: owner },
      publication: {
        status: "unpublished",
        lastPublishedAt: null,
        publishedRevision: null,
        halted: null,
      },
    };
    hostRows?.set(draft.draftId, draft);
    acknowledged.resolve({ draft });
    return upload;
  };
}

it.each(["refusal", "reconnect", "accepted then reconnect"] as const)(
  "publishes a hosted draft returned after %s before deleting the old row",
  async (cause) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a task composer draft");
    const rows = new Map<string, DraftDocument>();
    const acknowledgeOriginal = await beginSuccessorUpsert(
      first,
      draftId,
      target.hostId,
      rows,
    );
    await acknowledgeOriginal();
    await main.flush();

    const second = await openRenderer(main, ledger, "w2");
    const acknowledgeReturn = await beginSuccessorUpsert(
      second,
      async () => {
        const messageId = dispatchCaptured(second);
        if (cause === "refusal") {
          second.port.settleDesktopChatDraftSend(
            { ...target, ...address },
            messageId,
            false,
          );
        } else {
          if (cause === "accepted then reconnect") {
            const frame = second.session.sent.find(
              (entry) => entry.kind === "send",
            );
            if (frame === undefined)
              throw new Error("expected the first Send frame");
            second.session.callbacks().onActionAck({
              ...base,
              kind: "actionAck",
              action: "send",
              status: "accepted",
              reason: null,
              code: null,
              backgroundStopTaskIds: [],
              clientActionId: frame.clientActionId,
              token: null,
            });
          }
          const callbacks = second.session.callbacks();
          callbacks.onConnectionStatus("reconnecting", null, null, null);
          second.chat.emitLegacySnapshot(callbacks, identity, {
            pendingFallback: undefined,
            pendingReturn: undefined,
          });
        }
        await main.flush();
        const returned = second.composer.readComposerDraftSnapshot(address);
        expect(returned.content).toEqual(MESSAGE_CONTENT);
        if (returned.draftId === null)
          throw new Error("expected the returned draft");
        expect(returned.draftId).not.toBe(draftId);
        return returned.draftId;
      },
      target.hostId,
      rows,
    );
    expect(ledger.view().deliveries).toEqual([]);
    await acknowledgeReturn();
    await main.flush();
    ledger.clock.advance(1_000);
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    const returned = second.composer.readComposerDraftSnapshot(address);
    if (returned.draftId === null) throw new Error("expected a returned draft");
    expect([...rows.keys()]).toEqual([draftId, returned.draftId]);
    ledger.closeWindow("w1");
    const { startHeldLandingSends } =
      await import("@/lib/epics/held-landing-sends");
    const stop = startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: second.mirror.draftMirrorClientForHost,
    });
    cleanup.push(stop);
    await vi.waitFor(() => {
      expect([...rows.keys()]).toEqual([returned.draftId]);
      expect(
        ledger
          .view()
          .deliveries.every(({ deleteTarget }) => deleteTarget === null),
      ).toBe(true);
    });

    const retryId = dispatchCaptured(second);
    second.port.settleDesktopChatDraftSend(
      { ...target, ...address },
      retryId,
      true,
    );
    await main.flush();
    ledger.clock.advance(1_000);
    await vi.waitFor(() => {
      expect([...rows.keys()]).toEqual([]);
      expect(
        ledger
          .view()
          .deliveries.every(({ deleteTarget }) => deleteTarget === null),
      ).toBe(true);
    });
    stop();
    await ledger.close();
    await main.quit();
    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRenderer(restarted, reopened, "after-retry");
    expect(
      reader.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
    expect(
      reopened
        .view()
        .deliveries.every(({ deleteTarget }) => deleteTarget === null),
    ).toBe(true);
    expect(
      JSON.parse(
        await readFile(join(main.directory, "landing-sends.json"), "utf8"),
      ),
    ).toMatchObject({ body: { chatSends: [] } });
  },
);

async function unverifyOpeningAccount(): Promise<void> {
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  const auth = useAuthStore.getState();
  if (auth.profile === null || auth.contextMetadata === null)
    throw new Error("expected the saved identity");
  auth.setUnverifiedSession(auth.profile, auth.contextMetadata);
}

function installFifoTakeLocks(): {
  readonly requests: string[];
  readonly restore: () => void;
} {
  const requests: string[] = [];
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  let unlocked = Promise.resolve();
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request(
        name: string,
        _options: LockOptions,
        callback: (lock: Lock) => Promise<unknown>,
      ): Promise<unknown> {
        requests.push(name);
        const result = unlocked.then(() =>
          callback({ name, mode: "exclusive" }),
        );
        unlocked = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return {
    requests,
    restore: () => {
      if (previous === undefined) Reflect.deleteProperty(navigator, "locks");
      else Object.defineProperty(navigator, "locks", previous);
    },
  };
}

function mirroredDraft(input: {
  readonly draftId: string;
  readonly kind: "chat-composer" | "new-chat";
  readonly chatId: string | null;
  readonly content: JsonContent;
}): DraftDocument {
  return {
    draftId: input.draftId,
    kind: input.kind,
    target: { epicId: address.epicId, chatId: input.chatId, blockId: null },
    revision: 1,
    lastTouchedAt: 1,
    workspace: null,
    supersedes: null,
    ownerHostId: target.hostId,
    origin: "own",
    adoption: { state: "adopted", hostId: target.hostId },
    publication: {
      status: "unpublished",
      lastPublishedAt: null,
      publishedRevision: null,
      halted: null,
    },
    portable: {
      content: input.content,
      selection: null,
      runSettings: null,
      composerMode: "chat",
      blobHashes: [],
      closed: false,
    },
  };
}

async function seedMirroredModalDraft(renderer: Renderer, draftId: string) {
  await renderer.mirror.applyIncomingDraftDocument(
    mirroredDraft({
      draftId,
      kind: "new-chat",
      chatId: null,
      content: MESSAGE_CONTENT,
    }),
  );
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  const patch =
    modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
      address.epicId
    ];
  if (patch?.draftId !== draftId)
    throw new Error("expected the mirrored modal draft");
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected the taken modal row");
  return { draftId, target, source };
}

async function openRecoveryDrafts(
  ledger: LandingSendsTestMain,
  windowId: string,
) {
  const window = ledger.openWindow(windowId);
  const landing = await import("@/stores/home/landing-draft-store");
  const { createDesktopPerWindowProjectionBridge } =
    await import("@/lib/windows/per-window-projection-debounce");
  const projection = createDesktopPerWindowProjectionBridge({
    update: window.updateWindowState,
  });
  landing.setLandingDraftDesktopProjectionBridge(projection);
  landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
  window.onSnapshot(landing.applyLandingDraftDesktopProjection);
  cleanup.push(() => projection.dispose());
  return { window, landing };
}

async function confirmModalDraftDelete(
  ledger: LandingSendsTestMain,
  host: {
    readonly messenger: MockHostMessenger<typeof hostRpcRegistry>;
    readonly client: VersionedHostRequester<typeof hostRpcRegistry>;
  },
  draftId: string,
  status: "signed-in" | "unverified",
): Promise<void> {
  const deleted = vi.fn((request: { readonly draftId: string }) => ({
    deleted: request.draftId === draftId,
  }));
  host.messenger.setHandlerAtVersion(
    "drafts.delete",
    { major: 1, minor: 0 },
    deleted,
  );
  if (status === "unverified") {
    const { useAuthStore } = await import("@/stores/auth/auth-store");
    useAuthStore.setState({ status: "signed-in" });
  }
  const { startHeldLandingSends } =
    await import("@/lib/epics/held-landing-sends");
  cleanup.push(
    startHeldLandingSends({
      clientFor: () => null,
      deleteClientFor: (hostId) =>
        hostId === target.hostId ? host.client : null,
    }),
  );
  await vi.waitFor(() => {
    expect(deleted).toHaveBeenCalledExactlyOnceWith({
      draftId: draftId,
    });
    expect(ledger.view().deliveries).toMatchObject([
      { draftId: draftId, deleteTarget: null },
    ]);
  });
}

it.each([
  ["modal", "signed-in", "on time"],
  ["side chat", "signed-in", "on time"],
  ["modal", "unverified", "on time"],
  ["modal", "signed-in", "after a slow reply"],
  ["side chat", "signed-in", "after a transport timeout"],
  ["modal", "signed-in", "when a listed chat has no first message"],
  ["modal", "signed-in", "after an unavailable return"],
  ["modal", "signed-in", "without a dialable host"],
  ["modal", "signed-in", "with a dialable sibling"],
  ["modal", "signed-in", "with a newer sibling edit"],
] as const)(
  "resolves a resumed %s opening at its saved deadline while %s (%s)",
  async (surface, status, timing) => {
    const { main, ledger, renderer } = await start();
    const destination = { ...target, ...address, chatId: "pending-opening" };
    const actionId = crypto.randomUUID();
    const messageId = crypto.randomUUID();
    const sentAt = 1_000_000;
    const handoff = {
      hostId: target.hostId,
      userId: target.accountId,
      epicId: address.epicId,
      chatId: destination.chatId,
      clientActionId: actionId,
      messageId,
      content: MESSAGE_CONTENT,
      settings: PICKED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      createdAt: sentAt,
    };
    const attachHandoffs = (
      under: DesktopStateTestMain,
      clock: ManualSendsClock,
    ) =>
      UndeliveredSendsTestMain.attach({
        service: under.service,
        folder: under.directory,
        clock,
        fs: new FaultyLandingSendsFs(),
        staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
      });
    const sends = await attachHandoffs(main, ledger.clock);
    const undelivered = await import("@/lib/persist/undelivered-sends-port");
    undelivered.installDesktopUndeliveredSends(sends.bridgeFor("w1"));
    const { registerFirstMessageHandoff } =
      await import("@/stores/epics/initial-chat-handoff-store");
    expect(registerFirstMessageHandoff(handoff)).toBe(true);
    const hostDraftId = "mirrored-modal-opening";
    const deliveries =
      surface === "modal"
        ? [await seedMirroredModalDraft(renderer, hostDraftId)]
        : (() => {
            renderer.composer.useComposerDraftStore
              .getState()
              .replaceDraft(address, MESSAGE_CONTENT, null);
            return renderer.mirror.captureComposerDraftDeliveries(
              address,
              target.hostId,
            ).draftDeliveries;
          })();
    expect(deliveries).toHaveLength(1);
    const hasSiblingEdit = timing === "with a newer sibling edit";
    if (hasSiblingEdit) {
      await openRenderer(main, ledger, "modal-editing-sibling");
      const sibling =
        await import("@/stores/epics/new-conversation-modal-store");
      sibling.useNewConversationModalStore
        .getState()
        .setContent(address.epicId, editedContent);
      sibling.recordNewChatAuthoredEdit(address.epicId);
      await main.flush();
    }
    await main.flush();
    expect(
      renderer.port.trackDesktopChatDraftSend(
        destination,
        messageId,
        deliveries,
        handoff,
      ),
    ).toBe(true);
    await main.flush();
    if (surface === "modal") {
      expect(
        JSON.parse(
          await readFile(join(main.directory, "landing-sends.json"), "utf8"),
        ),
      ).toMatchObject({
        body: {
          chatSends: [{ drafts: [{ draftId: hostDraftId, target }] }],
        },
      });
    }
    await sends.close();
    await ledger.close();
    await main.quit();

    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRenderer(
      restarted,
      reopened,
      "after-opening-restart",
    );
    const { window: recoveryWindow, landing } = await openRecoveryDrafts(
      reopened,
      "after-opening-restart",
    );
    reader.port.installDesktopLandingSends(recoveryWindow.landingSends);
    if (timing === "after an unavailable return") {
      const { landingSends } = recoveryWindow;
      let unavailable = true;
      reader.port.installDesktopLandingSends({
        ...landingSends,
        call(request) {
          if (request.kind === "refuse-chat-draft-send" && unavailable) {
            unavailable = false;
            return {
              kind: "unavailable",
              reason: "main did not receive the call",
            };
          }
          return landingSends.call(request);
        },
      });
    }
    const afterSends = await attachHandoffs(restarted, reopened.clock);
    const afterUndelivered =
      await import("@/lib/persist/undelivered-sends-port");
    afterUndelivered.installDesktopUndeliveredSends(
      afterSends.bridgeFor("after-opening-restart"),
    );
    const afterHandoff =
      await import("@/stores/epics/initial-chat-handoff-store");
    await afterHandoff.useInitialChatHandoffStore.persist.rehydrate();
    expect(
      afterHandoff.selectInitialChatHandoff(
        afterHandoff.useInitialChatHandoffStore.getState(),
        handoff,
      ),
    ).toMatchObject({ createdAt: sentAt, messageId });
    const afterModal =
      await import("@/stores/epics/new-conversation-modal-store");
    const emptyList = {
      kind: "snapshot" as const,
      listStamp: null,
      chats: [],
      publicationRedirectRevision: null,
    };
    const late = Promise.withResolvers<ListChatRecordsResponseV18>();
    const readySibling = timing === "with a dialable sibling";
    const refusedReturn = timing === "after an unavailable return";
    const twoWindows = [
      "with a dialable sibling",
      "after an unavailable return",
    ].includes(timing);
    const listed = [
      "when a listed chat has no first message",
      "with a dialable sibling",
    ].includes(timing);
    const list = vi.fn(
      (): ListChatRecordsResponseV18 | Promise<ListChatRecordsResponseV18> => {
        if (
          timing === "after a slow reply" ||
          timing === "after a transport timeout"
        )
          return late.promise;
        if (!listed) return emptyList;
        return {
          ...emptyList,
          chats: [
            {
              chatId: destination.chatId,
              publicId: null,
              ownerUserId: target.accountId,
              originHostId: target.hostId,
              title: "",
              isTitleEditedByUser: false,
              parentChatId: null,
              createdAt: sentAt,
              updatedAt: sentAt,
              archived: false,
              archivedAt: null,
              runSettingsSummary: null,
              revision: 1,
              visibility: "private",
              origin: "own",
              docResident: true,
              evicted: false,
              pendingMove: false,
            },
          ],
        };
      },
    );
    const readReplica = vi.fn(() => ({
      outcome: {
        status: "ok" as const,
        chat: {
          chatId: destination.chatId,
          userId: target.accountId,
          hostId: target.hostId,
          title: "",
          createdAt: sentAt,
          updatedAt: sentAt,
        },
        messages: readySibling ? [{ role: "user", messageId }] : [],
        events: [],
      },
    }));
    const messenger = new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: {
        "epic.listChatRecords": list,
        "epic.chatReplicaRead": readReplica,
      },
    });
    const host = new HostClient({
      registry: hostRpcRegistry,
      invalidator: createHostQueryInvalidator(new QueryClient()),
      findHostById: () => ({ ...mockLocalHostEntry, hostId: target.hostId }),
      messenger,
    });
    cleanup.push(() => host.dispose());
    host.setRequestContext(
      createRequestContextFixture({
        identity: {
          userId: target.accountId,
          username: target.accountId,
          providerHandle: null,
        },
        origin: "renderer",
      }),
    );
    const client = host.createRequester({
      ...mockLocalHostEntry,
      hostId: target.hostId,
    });
    const { startHeldChatDraftTakes } =
      await import("@/lib/epics/held-chat-draft-takes");
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    vi.setSystemTime(sentAt + 5_000);
    if (status === "unverified") await unverifyOpeningAccount();
    const locks = installFifoTakeLocks();
    cleanup.push(locks.restore);
    if (refusedReturn) {
      list.mockImplementationOnce(() => emptyList);
      list.mockImplementationOnce(() => late.promise);
    }
    const stop = startHeldChatDraftTakes({
      windowStartedAt: Date.now(),
      clientFor: () =>
        ["without a dialable host", "with a dialable sibling"].includes(timing)
          ? null
          : client,
    });
    cleanup.push(stop);
    if (twoWindows) {
      cleanup.push(
        startHeldChatDraftTakes({
          windowStartedAt: Date.now(),
          clientFor: () => client,
        }),
      );
    }
    await vi.advanceTimersByTimeAsync(84_999);
    expect(list).not.toHaveBeenCalled();
    expect(
      reader.port.readDesktopChatDraftTakes(target.accountId),
    ).toMatchObject([{ actionId, returned: false, resumed: true }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(list).toHaveBeenCalledTimes(
      Number(timing !== "without a dialable host"),
    );
    if (timing === "without a dialable host") {
      await vi.advanceTimersByTimeAsync(999);
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
    }
    if (["after a slow reply", "after a transport timeout"].includes(timing)) {
      const delay =
        timing === "after a slow reply" ? 1_200 : UNARY_RESPONSE_TIMEOUT_MS;
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);
      if (timing === "after a slow reply") late.resolve(emptyList);
      else late.reject(new Error("the response frame timed out"));
      await vi.advanceTimersByTimeAsync(1);
    } else if (refusedReturn) {
      expect(locks.requests).toHaveLength(2);
      expect(
        afterHandoff.selectInitialChatHandoff(
          afterHandoff.useInitialChatHandoffStore.getState(),
          handoff,
        ),
      ).toMatchObject({ messageId });
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(list).toHaveBeenCalledTimes(1);
    }
    if (readySibling) await vi.advanceTimersByTimeAsync(1_000);
    expect(readReplica).toHaveBeenCalledTimes(Number(listed));
    await restarted.flush();
    reopened.clock.advance(1_000);
    const verifyRecovery = async (): Promise<void> => {
      if (surface === "modal") {
        const modalDraft =
          afterModal.useNewConversationModalStore.getState()
            .draftPatchesByEpicId[address.epicId];
        if (hasSiblingEdit) {
          expect(modalDraft).toMatchObject({
            content: editedContent,
            ownerHostId: target.hostId,
            hostRevision: 0,
          });
          expect(typeof modalDraft?.draftId).toBe("string");
          expect(modalDraft?.draftId).not.toBe(hostDraftId);
        } else expect(modalDraft?.content).toBeUndefined();
        const recoveryId = chatRecoveryDraftId(actionId);
        const { listDraftInventory } =
          await import("@/lib/drafts/draft-inventory");
        await vi.waitFor(async () => {
          await reopened.disk.flush();
          await restarted.flush();
          const drafts = recoveryWindow.firstSnapshot().landingDrafts;
          expect(drafts).toMatchObject(
            readySibling
              ? []
              : [
                  {
                    id: recoveryId,
                    closed: true,
                    content: {
                      content: [
                        MESSAGE_CONTENT.content?.[0],
                        expect.anything(),
                      ],
                    },
                  },
                ],
          );
          const inventory = listDraftInventory({
            scope: { surface: "landing", activeDraftId: null },
            filter: "all",
            landing: landing.useLandingDraftStore.getState().drafts,
            composer: {},
            newChat:
              afterModal.useNewConversationModalStore.getState()
                .draftPatchesByEpicId,
            openChatDraftKeys: new Set(),
            liveSessionHostIds: new Set([target.hostId]),
          }).map(({ id, kind }) => ({ id, kind }));
          expect(inventory).toHaveLength(
            Number(!readySibling) + Number(hasSiblingEdit),
          );
          if (!readySibling)
            expect(inventory).toContainEqual({
              id: recoveryId,
              kind: "landing",
            });
          if (hasSiblingEdit)
            expect(inventory).toContainEqual({
              id: modalDraft?.draftId,
              kind: "new-chat",
            });
          expect(reopened.view().deliveries).toMatchObject([
            { draftId: hostDraftId, deleteTarget: target },
          ]);
          expect(
            JSON.parse(
              await readFile(
                join(restarted.directory, "landing-sends.json"),
                "utf8",
              ),
            ),
          ).toMatchObject({ body: { chatSends: [] } });
        });
        await confirmModalDraftDelete(
          reopened,
          { messenger, client },
          hostDraftId,
          status,
        );
        if (hasSiblingEdit) {
          stop();
          await afterSends.close();
          await reopened.close();
          await restarted.quit();
          const nextMain = await DesktopStateTestMain.createIn(
            restarted.directory,
            new DesktopStateTestAuthSession(),
            nodeDesktopStateFs,
          );
          harness.preferences = nextMain;
          const nextLedger = await LandingSendsTestMain.attach(
            nextMain.service,
            nextMain.directory,
            new ManualSendsClock(),
          );
          harness.retirements = nextLedger;
          const next = await openRenderer(
            nextMain,
            nextLedger,
            "after-opening-restart",
          );
          const { landing: nextLanding } = await openRecoveryDrafts(
            nextLedger,
            "after-opening-restart",
          );
          const recovered = nextLanding.useLandingDraftStore
            .getState()
            .drafts.find(({ id }) => id === recoveryId);
          if (recovered === undefined)
            throw new Error("expected the saved recovery draft");
          const upsert = vi.fn(
            ({
              draft,
            }: {
              readonly draft: DraftWrite;
            }): DraftsUpsertResponse => ({
              draft: {
                ...draft,
                revision: 1,
                ownerHostId: target.hostId,
                origin: "own",
                supersedes: null,
                adoption: { state: "adopted", hostId: target.hostId },
                publication: {
                  status: "unpublished",
                  lastPublishedAt: null,
                  publishedRevision: null,
                  halted: null,
                },
              },
            }),
          );
          const { callerVersion } = RELEASED_DRAFT_LIST_AND_UPSERT_OPTIONS;
          messenger.setHandlerAtVersion("drafts.list", callerVersion, () => ({
            drafts: [],
            tombstones: [],
            snapshotSeq: 0,
          }));
          messenger.setHandlerAtVersion("drafts.upsert", callerVersion, upsert);
          next.mirror.bindLandingAdoptionHost(target.hostId);
          next.mirror.acquireDraftMirrorSession({
            hostId: target.hostId,
            streamClient: fakeDraftStreamClient(),
            timing: undefined,
            client,
          });
          cleanup.push(() =>
            next.mirror.releaseDraftMirrorSession(target.hostId),
          );
          await vi.waitFor(() => {
            expect(upsert).toHaveBeenCalledTimes(1);
            expect(upsert.mock.calls[0]?.[0].draft).toMatchObject({
              draftId: recoveryId,
              kind: "landing",
              portable: { content: recovered.content },
            });
          });
          return;
        }
      } else {
        expect(
          reader.composer.readComposerDraftSnapshot(address).content,
        ).toEqual(MESSAGE_CONTENT);
      }
      expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual(
        [],
      );
      expect(reader.session.sent).toEqual([]);
      if (!readySibling)
        expect(
          afterHandoff.selectInitialChatHandoff(
            afterHandoff.useInitialChatHandoffStore.getState(),
            handoff,
          ),
        ).toBeNull();
      await afterSends.close();
    };
    await verifyRecovery();
  },
);

it.each(["present", "absent"] as const)(
  "settles a resumed task-chat send after the launch deadline with its message %s from the complete index",
  async (evidence) => {
    const { main, ledger, renderer } = await start();
    const draftId = "mirrored-interrupted-send";
    await renderer.mirror.applyIncomingDraftDocument(
      mirroredDraft({
        draftId,
        kind: "chat-composer",
        chatId: address.chatId,
        content: MESSAGE_CONTENT,
      }),
    );
    await main.flush();
    const messageId = dispatchCaptured(renderer);
    await main.flush();
    await ledger.close();
    await main.quit();

    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRendererBeforeSnapshot(
      restarted,
      reopened,
      "resumed-send",
      null,
    );
    const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    vi.setSystemTime(deadline - 1);
    const callbacks = reader.session.callbacks();
    const { store } = reader.session.handle;
    callbacks.onConnectionStatus("open", null, null, null);
    callbacks.onWindowedSnapshot(
      windowedProofSnapshot({
        rowCount: 2,
        tailFromOrdinal: 1,
        tailMessages: [unrelatedTailMessage],
        queue: { status: "idle", items: [] },
      }),
    );

    expect(store.getState().pendingUserMessages).toMatchObject([
      { messageId, content: MESSAGE_CONTENT },
    ]);
    expect(
      reader.port.readDesktopChatDraftTakes(target.accountId),
    ).toMatchObject([{ messageId, resumed: true, returned: false }]);
    await vi.advanceTimersByTimeAsync(1);
    expect(reopened.view().deliveries).toEqual([]);
    expect(store.getState().pendingUserMessages).toHaveLength(1);

    callbacks.onSkeletonChunk({
      ...base,
      kind: "skeletonChunk",
      chunk: {
        epoch: 1,
        fromOrdinal: 0,
        isFinal: true,
        entries: [
          {
            rowId:
              evidence === "present" ? messageId : "unrelated-earlier-message",
            createdAt: 1,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
          {
            rowId: unrelatedTailMessage.messageId,
            createdAt: unrelatedTailMessage.timestamp,
            role: "user",
            byteLength: 64,
            bodyDigest: "1",
          },
        ],
      },
    });
    await restarted.flush();
    reopened.clock.advance(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getState().pendingUserMessages).toEqual([]);
    expect(reader.session.sent).toEqual([]);
    expect(reopened.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    expect(
      JSON.parse(
        await readFile(join(restarted.directory, "landing-sends.json"), "utf8"),
      ),
    ).toMatchObject({ body: { chatSends: [] } });
    const replacement = reader.composer.readComposerDraftSnapshot(address);
    if (evidence === "present") {
      expect(replacement.draftId).toBeNull();
      expect(store.getState().errorNotices).toEqual([]);
    } else {
      expect(replacement.content).toEqual(MESSAGE_CONTENT);
      expect(replacement.draftId).not.toBe(draftId);
      expect(store.getState().errorNotices).toMatchObject([
        { code: "SEND_RESTORED" },
      ]);
    }
  },
);

async function dispatchSandboxFallback(
  main: DesktopStateTestMain,
  renderer: Renderer,
): Promise<{
  draftId: string;
  messageId: string;
  clientActionId: string;
  sandboxSendId: string;
}> {
  const modal = await import("@/stores/epics/new-conversation-modal-store");
  modal.useNewConversationModalStore
    .getState()
    .setContent(address.epicId, MESSAGE_CONTENT);
  const patch =
    modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
      address.epicId
    ];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the originating modal draft");
  const { draftId } = patch;
  const source = modal.newChatDraftTakeSource(address.epicId, patch);
  if (source === undefined) throw new Error("expected desktop draft admission");
  await main.flush();
  const sandboxSendId = crypto.randomUUID();
  const drafts = [{ draftId, target, source, sandboxSendId }];
  expect(
    renderer.port.reserveDesktopSandboxDraft(
      sandboxSendId,
      address.epicId,
      target.accountId,
      drafts,
    ),
  ).toBe(true);
  const messageId = crypto.randomUUID();
  const clientActionId = crypto.randomUUID();
  const input = {
    clientActionId,
    messageId,
    content: MESSAGE_CONTENT,
    settings: PICKED_SETTINGS,
    worktreeIntent: null,
  };
  expect(
    renderer.port.trackDesktopChatDraftSend(
      { ...address, ...target },
      messageId,
      drafts,
      input,
    ),
  ).toBe(true);
  const { store } = renderer.session.handle;
  expect(
    store.getState().sendSeededUserMessage({
      ...input,
      sender: { type: "user", userId: target.accountId },
      draftDeliveries: drafts,
    })?.messageId,
  ).toBe(messageId);
  return { draftId, messageId, clientActionId, sandboxSendId };
}

it.each([
  ["save", "previous prompt"],
  ["save", "previous prompt before the deadline"],
  ["save", "a differing transcript message"],
  ["save", "removed item that originally had an inline image"],
  ["save", "same text after a settings-only edit"],
  ["save", "same text in a different queue item"],
  ["save", "removed item"],
  ["save", "edited prompt"],
  ["steer", "previous prompt"],
  ["steer", "removed item"],
  ["steer", "edited prompt"],
  ["steer", "removed item in a windowed transcript"],
  ["steer", "previous prompt in a windowed transcript"],
] as const)(
  "settles a queue %s saved before restart when the live queue shows the %s",
  async (intent, outcome) => {
    const { main, ledger, renderer } = await start();
    await renderer.mirror.applyIncomingDraftDocument(
      mirroredDraft({
        draftId: "mirrored-queue-edit",
        kind: "chat-composer",
        chatId: address.chatId,
        content: editedContent,
      }),
    );
    const { draftId } = renderer.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected the edited draft");
    await main.flush();
    const removedInline =
      outcome === "removed item that originally had an inline image";
    const unchangedText =
      outcome === "same text after a settings-only edit" ||
      outcome === "same text in a different queue item";
    const queueBeforeEdit = (): ChatQueueState => {
      let original: JsonContent = unchangedText
        ? editedContent
        : MESSAGE_CONTENT;
      if (removedInline) {
        original = {
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Original queued text" },
                {
                  type: "imageAttachment",
                  attrs: { mimeType: "image/png", b64content: "AA==" },
                },
              ],
            },
          ],
        };
      }
      const originalQueue = queueWithPrompt(original);
      return outcome === "same text after a settings-only edit"
        ? {
            ...originalQueue,
            items: originalQueue.items.map((item) =>
              item.kind === "prompt"
                ? {
                    ...item,
                    settings: { ...item.settings, reasoningEffort: "medium" },
                  }
                : item,
            ),
          }
        : originalQueue;
    };
    const actionId = submitTrackedQueueEdit(
      renderer,
      queueBeforeEdit(),
      intent,
    );
    await main.flush();
    expect(
      JSON.parse(
        await readFile(join(main.directory, "landing-sends.json"), "utf8"),
      ),
    ).toMatchObject({
      body: { chatSends: [{ drafts: [{ draftId, target }] }] },
    });
    await ledger.close();
    await main.quit();

    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const reader = await openRendererBeforeSnapshot(
      restarted,
      reopened,
      "edit-after-restart",
      null,
    );
    const resumedTakes = reader.port.readDesktopChatDraftTakes(
      target.accountId,
    );
    expect(resumedTakes).toMatchObject([
      {
        actionId,
        queueEdit: true,
        returned: false,
        resumed: true,
      },
    ]);
    if (removedInline || unchangedText)
      expect(resumedTakes?.[0]?.queueEditProof).toEqual({
        messageId: "queued-message",
      });
    const beforeDeadline = outcome === "previous prompt before the deadline";
    const deadline = reopened.clock.now() + HELD_LANDING_SEND_DEADLINE_MS;
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    cleanup.push(() => vi.useRealTimers());
    vi.setSystemTime(beforeDeadline ? deadline - 1 : deadline);
    const callbacks = reader.session.callbacks();
    callbacks.onQueueChanged({
      ...base,
      kind: "queueChanged",
      queue: { status: "idle", items: [] },
    });
    expect(
      reader.port.readDesktopChatDraftTakes(target.accountId),
    ).toHaveLength(1);

    const showWindowedEvidence = (): void => {
      callbacks.onConnectionStatus("open", null, null, null);
      callbacks.onWindowedSnapshot(
        windowedProofSnapshot({
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [unrelatedTailMessage],
          queue:
            outcome === "previous prompt in a windowed transcript"
              ? queueWithPrompt(MESSAGE_CONTENT)
              : { status: "idle", items: [] },
        }),
      );
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);
      if (outcome === "previous prompt in a windowed transcript") {
        const queue = queueWithPrompt(MESSAGE_CONTENT);
        const prompt = queue.items[0];
        if (prompt.kind !== "prompt")
          throw new Error("expected the queued prompt");
        callbacks.onQueueChanged({
          ...base,
          kind: "queueChanged",
          queue: {
            ...queue,
            items: [
              prompt,
              {
                ...prompt,
                queueItemId: "other-queued-item",
                messageId: "other-queued-message",
              },
            ],
          },
        });
      }
      callbacks.onSkeletonChunk({
        ...base,
        kind: "skeletonChunk",
        chunk: {
          epoch: 1,
          fromOrdinal: 0,
          isFinal: true,
          entries: [
            {
              rowId: unrelatedTailMessage.messageId,
              createdAt: unrelatedTailMessage.timestamp,
              role: "user",
              byteLength: 64,
              bodyDigest: "1",
            },
          ],
        },
      });
    };
    const showLegacyEvidence = (): void => {
      const recorded = outcome === "a differing transcript message";
      const queue: ChatQueueState =
        outcome === "removed item" || removedInline || recorded
          ? { status: "idle", items: [] }
          : queueWithPrompt(
              outcome === "edited prompt" || unchangedText
                ? editedContent
                : MESSAGE_CONTENT,
            );
      reader.chat.emitLegacySnapshot(
        recorded
          ? {
              ...callbacks,
              onSnapshot(frame) {
                callbacks.onSnapshot({
                  ...frame,
                  snapshot: {
                    ...frame.snapshot,
                    chat: {
                      ...frame.snapshot.chat,
                      messages: [
                        {
                          ...unrelatedTailMessage,
                          messageId: "queued-message",
                        },
                      ],
                    },
                  },
                });
              },
            }
          : callbacks,
        identity,
        {
          pendingFallback: undefined,
          pendingReturn: undefined,
          queue:
            outcome === "same text in a different queue item"
              ? {
                  ...queue,
                  items: queue.items.map((item) => ({
                    ...item,
                    queueItemId: "unrelated-item",
                    messageId: "unrelated-message",
                  })),
                }
              : queue,
        },
      );
    };
    if (
      outcome === "removed item in a windowed transcript" ||
      outcome === "previous prompt in a windowed transcript"
    ) {
      showWindowedEvidence();
    } else {
      showLegacyEvidence();
    }
    if (beforeDeadline) {
      expect(
        reader.port.readDesktopChatDraftTakes(target.accountId),
      ).toHaveLength(1);
      expect(
        reader.composer.readComposerDraftSnapshot(address).draftId,
      ).toBeNull();
      expect(reopened.view().deliveries).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
    }
    await restarted.flush();
    reopened.clock.advance(1_000);
    expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
    expect(reopened.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    const replacement = reader.composer.readComposerDraftSnapshot(address);
    if (
      outcome === "edited prompt" ||
      outcome === "same text after a settings-only edit"
    )
      expect(replacement.draftId).toBeNull();
    else {
      expect(replacement.content).toEqual(editedContent);
      expect(replacement.draftId).not.toBe(draftId);
    }
    expect(reader.session.sent).toEqual([]);
    if (outcome === "previous prompt") {
      expect(
        JSON.parse(
          await readFile(
            join(restarted.directory, "landing-sends.json"),
            "utf8",
          ),
        ),
      ).toMatchObject({ body: { chatSends: [] } });
      const opened = await openRenderer(
        restarted,
        reopened,
        "opened-after-queue-return",
      );
      expect(opened.composer.readComposerDraftSnapshot(address)).toMatchObject({
        draftId: replacement.draftId,
        content: editedContent,
      });
      expect(
        Object.values(opened.composer.useComposerDraftStore.getState().drafts),
      ).toHaveLength(1);
    }
  },
);

it("returns a refused sandbox fallback to its chat composer and owes the original modal row's delete", async () => {
  const { main, ledger, renderer } = await start();
  const { draftId, messageId, clientActionId } = await dispatchSandboxFallback(
    main,
    renderer,
  );
  renderer.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    clientActionId,
    reason: "try again",
    code: "SEND_REFUSED",
    backgroundStopTaskIds: [],
    token: null,
  });
  await main.flush();
  ledger.clock.advance(1_000);
  expect(renderer.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: target },
  ]);
  expect(
    await readFile(join(main.directory, "landing-sends.json"), "utf8"),
  ).not.toContain(messageId);
});

it("saves a sandbox opening as a draft when its source modal is closed", async () => {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
    staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
  });
  try {
    const renderer = await openRendererBeforeSnapshot(
      main,
      ledger,
      "sandbox-opening",
      sends,
    );
    const { markMintedUndeliveredSend } =
      await import("@/lib/persist/undelivered-sends-port");
    const draft = await seedMirroredModalDraft(renderer, "sandbox-modal");
    await main.flush();
    const sandboxSendId = crypto.randomUUID();
    const draftDeliveries = [{ ...draft, sandboxSendId }];
    expect(
      renderer.port.reserveDesktopSandboxDraft(
        sandboxSendId,
        address.epicId,
        target.accountId,
        draftDeliveries,
      ),
    ).toBe(true);
    const { persistKey, STORE_KEYS } = await import("@/lib/persist");
    const { recordMapStorageKey } = await import("@/lib/persist/keys");
    const mailboxKey = recordMapStorageKey(
      persistKey(STORE_KEYS.pendingSandboxSend),
      sandboxSendId,
    );
    markMintedUndeliveredSend(mailboxKey);
    const { usePendingSandboxSendStore } =
      await import("@/stores/sandboxes/pending-sandbox-send-store");
    usePendingSandboxSendStore.getState().add(
      pendingSend({
        id: sandboxSendId,
        userId: target.accountId,
        epicId: address.epicId,
        request: { kind: "chat", parentId: null, placement: null },
        draftDeliveries,
      }),
    );
    await main.flush();
    expect(JSON.parse(sends.read(mailboxKey) ?? "null")).toMatchObject({
      id: sandboxSendId,
      content: MESSAGE_CONTENT,
    });

    const { window } = await openRecoveryDrafts(ledger, "sandbox-opening");
    renderer.port.installDesktopLandingSends(window.landingSends);
    const { returnPendingSandboxSend, pendingSandboxRecoveryDraftId } =
      await import("@/lib/sandboxes/pending-sandbox-send");
    const { holdPendingSandboxSendOwnership } =
      await import("@/lib/sandboxes/pending-sandbox-send-ownership");
    cleanup.push(installFifoTakeLocks().restore);
    const owner = holdPendingSandboxSendOwnership(sandboxSendId);
    cleanup.push(owner.release);
    expect(await owner.ready).toBe(true);
    const recoveryId = pendingSandboxRecoveryDraftId(sandboxSendId);
    expect(returnPendingSandboxSend(sandboxSendId)).toEqual({
      kind: "landing-draft",
      draftId: recoveryId,
    });
    const modal = await import("@/stores/epics/new-conversation-modal-store");
    await vi.waitFor(async () => {
      await ledger.disk.flush();
      await main.flush();
      expect(window.firstSnapshot().landingDrafts).toMatchObject([
        { id: recoveryId, closed: true, content: MESSAGE_CONTENT },
      ]);
      expect(ledger.view().deliveries).toMatchObject([
        { draftId: draft.draftId, deleteTarget: target },
      ]);
      expect(sends.read(mailboxKey)).toBe("null");
      expect(
        modal.useNewConversationModalStore.getState().draftPatchesByEpicId[
          address.epicId
        ]?.content,
      ).toBeUndefined();
    });
  } finally {
    await sends.close();
  }
});

it("keeps a bound sandbox take and mailbox until the composer batch is durable", async () => {
  const { main, ledger } = await start();
  const sends = await UndeliveredSendsTestMain.attach({
    service: main.service,
    folder: main.directory,
    clock: ledger.clock,
    fs: new FaultyLandingSendsFs(),
    staleTombstonesKept: UNDELIVERED_SENDS_STALE_TOMBSTONES_KEPT,
  });
  const renderer = await openRendererBeforeSnapshot(
    main,
    ledger,
    "sandbox",
    sends,
  );
  renderer.chat.emitLegacySnapshot(renderer.session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  const { draftId, sandboxSendId } = await dispatchSandboxFallback(
    main,
    renderer,
  );
  const { markMintedUndeliveredSend } =
    await import("@/lib/persist/undelivered-sends-port");
  const { usePendingSandboxSendStore } =
    await import("@/stores/sandboxes/pending-sandbox-send-store");
  const { persistKey, STORE_KEYS } = await import("@/lib/persist");
  const { recordMapStorageKey } = await import("@/lib/persist/keys");
  const mailboxKey = recordMapStorageKey(
    persistKey(STORE_KEYS.pendingSandboxSend),
    sandboxSendId,
  );
  markMintedUndeliveredSend(mailboxKey);
  usePendingSandboxSendStore.getState().add(
    pendingSend({
      id: sandboxSendId,
      userId: target.accountId,
      epicId: address.epicId,
      request: { kind: "message", chatId: address.chatId },
    }),
  );
  await main.flush();

  expect(sends.read(mailboxKey)).not.toBeNull();
  const reachedSave = vi.spyOn(main.service, "awaitDurable");
  const { returnPendingSandboxMessage } =
    await import("@/lib/sandboxes/pending-sandbox-send");
  const originalLocks = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", {
    configurable: true,
    value: {
      request: (
        _name: string,
        _options: LockOptions,
        run: () => Promise<void>,
      ) => run(),
    },
  });
  const returning = returnPendingSandboxMessage(sandboxSendId, false, true);
  try {
    await vi.waitFor(() => expect(reachedSave).toHaveBeenCalled(), {
      timeout: 1_000,
    });
    expect(ledger.view().deliveries).toEqual([]);
    expect(
      await readFile(join(main.directory, "landing-sends.json"), "utf8"),
    ).toContain(sandboxSendId);
    expect(
      await readFile(join(main.directory, "undelivered-sends.json"), "utf8"),
    ).toContain(sandboxSendId);

    await main.flush();
    expect(await returning).toMatchObject({
      kind: "chat",
      chatId: address.chatId,
    });
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    expect(usePendingSandboxSendStore.getState().sends).not.toHaveProperty(
      sandboxSendId,
    );
    const replacement = renderer.composer.readComposerDraftSnapshot(address);
    expect(replacement.content).toEqual(MESSAGE_CONTENT);
    const reread = await openRenderer(main, ledger, "sandbox-return-reader");
    expect(reread.composer.readComposerDraftSnapshot(address)).toMatchObject({
      content: MESSAGE_CONTENT,
      draftId: replacement.draftId,
    });
  } finally {
    await main.flush();
    await returning;
    await sends.close();
    if (originalLocks === undefined) Reflect.deleteProperty(navigator, "locks");
    else Object.defineProperty(navigator, "locks", originalLocks);
  }
});

it("shows a pending task-chat take once after restart and durably hands it back on refusal", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const original = renderer.composer.readComposerDraftSnapshot(address);
  const messageId = dispatchCaptured(renderer);
  const frame = renderer.session.sent.find((action) => action.kind === "send");
  if (frame === undefined) throw new Error("expected the original Send");
  await main.flush();
  await ledger.close();
  await main.quit();

  const restarted = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    nodeDesktopStateFs,
  );
  harness.preferences = restarted;
  const reopened = await LandingSendsTestMain.attach(
    restarted.service,
    restarted.directory,
    new ManualSendsClock(),
  );
  harness.retirements = reopened;
  alignRendererLaunchTime(reopened.clock);
  const reader = await openRenderer(restarted, reopened, "after-restart");
  const { store } = reader.session.handle;
  expect(
    store
      .getState()
      .pendingUserMessages.map((row) => [row.messageId, row.content]),
  ).toEqual([[messageId, MESSAGE_CONTENT]]);
  expect(reader.session.sent).toEqual([]);
  reader.session.callbacks().onActionAck({
    ...base,
    kind: "actionAck",
    action: "send",
    status: "rejected",
    reason: "try again",
    code: "SEND_REFUSED",
    clientActionId: frame.clientActionId,
    token: null,
    backgroundStopTaskIds: [],
  });
  await restarted.flush();
  reopened.clock.advance(1_000);
  expect(store.getState().pendingUserMessages).toEqual([]);
  expect(reader.composer.readComposerDraftSnapshot(address)).toMatchObject({
    content: MESSAGE_CONTENT,
  });
  expect(reader.composer.readComposerDraftSnapshot(address).draftId).not.toBe(
    original.draftId,
  );
  expect(reopened.view().deliveries).toMatchObject([
    { draftId: original.draftId, deleteTarget: target },
  ]);
  expect(reader.port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
});

async function dispatchTaskChatForReturn(
  main: DesktopStateTestMain,
  renderer: Renderer,
  attachment: "browser annotation" | "image" | null,
): Promise<{ draftId: string; messageId: string; clientActionId: string }> {
  const { composer, session } = renderer;
  const content: JsonContent =
    attachment === "image"
      ? {
          ...MESSAGE_CONTENT,
          content: [
            ...(MESSAGE_CONTENT.content ?? []),
            {
              type: "imageAttachment",
              attrs: {
                id: "recovery-image",
                hash: "a".repeat(64),
                fileName: "recovery.png",
                mimeType: "image/png",
                size: 68,
              },
            },
          ],
        }
      : MESSAGE_CONTENT;
  composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, content, null);
  if (attachment === "browser annotation") {
    const { payload } = createStubBrowserAnnotationPayloadFor({
      annotationId: "recovered-browser-annotation",
      tabId: "browser-tab",
      sessionId: "browser-session",
      comment: "Check the marked region",
    });
    composer.useComposerDraftStore.getState().addBrowserAnnotation(address, {
      ...payload,
      kind: "browser-annotation",
      source: {
        kind: "browser",
        tabId: payload.tabId,
        sessionId: payload.sessionId,
        origin: payload.origin,
        pageUrl: payload.pageUrl,
        pageTitle: payload.pageTitle,
      },
      imageHash: "a".repeat(64),
      imageFileName: "annotation.png",
    });
  }
  const { draftId, browserAnnotations } =
    composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the originating chat draft");
  await main.flush();
  const sent = session.handle.store.getState().sendMessage({
    content,
    sender: { type: "user", userId: target.accountId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content,
      browserAnnotations,
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
  });
  if (sent === null) throw new Error("expected the original Send");
  return {
    draftId,
    messageId: sent.messageId,
    clientActionId: sent.clientActionId,
  };
}

it.each([
  ["task chat", "before refusal", null],
  ["annotated task chat", "before refusal", "browser annotation"],
  ["task chat with a refused image import", "before refusal", "image"],
  ["task chat", "while the return write is held", null],
  ["sandbox fallback", "while the return write is held", null],
] as const)(
  "saves a displaced %s return across restart when the slot is occupied %s",
  async (source, order, attachment) => {
    const { main, ledger, renderer } = await start();
    const { session, composer, port } = renderer;
    const { draftId, messageId, clientActionId } =
      source === "sandbox fallback"
        ? await dispatchSandboxFallback(main, renderer)
        : await dispatchTaskChatForReturn(main, renderer, attachment);
    const refuse = (): void => {
      port.returnDesktopDraftTake({ ...target, ...address }, messageId, {
        clientActionId,
        fromChat: true,
      });
    };
    const occupySlot = async (): Promise<void> => {
      composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, editedContent, null);
      composer.recordComposerAuthoredEdit(address);
      await main.flush();
    };
    if (order === "before refusal") await occupySlot();

    const window = ledger.openWindow("recovery");
    port.installDesktopLandingSends(window.landingSends);
    const landing = await import("@/stores/home/landing-draft-store");
    const { createDesktopPerWindowProjectionBridge } =
      await import("@/lib/windows/per-window-projection-debounce");
    const projection = createDesktopPerWindowProjectionBridge({
      update: window.updateWindowState,
    });
    landing.setLandingDraftDesktopProjectionBridge(projection);
    landing.applyLandingDraftDesktopProjection(window.firstSnapshot());
    window.onSnapshot(landing.applyLandingDraftDesktopProjection);
    cleanup.push(() => projection.dispose());

    if (attachment === "image") {
      const imageImport = await import("@/lib/composer/landing-image-import");
      const refusedImport = vi
        .spyOn(imageImport, "importImagesIntoLanding")
        .mockResolvedValue(null);
      cleanup.push(() => {
        refusedImport.mockRestore();
      });
    }
    const { startHeldChatDraftTakes } =
      await import("@/lib/epics/held-chat-draft-takes");
    const stop = startHeldChatDraftTakes({ clientFor: () => null });
    cleanup.push(stop);
    if (order === "while the return write is held") {
      const write = vi.spyOn(ledger.fs, "writeFile").mockImplementation(() => {
        throw new Error("temporary Send ledger write fault");
      });
      try {
        refuse();
        await occupySlot();
        expect(port.readDesktopChatDraftTakes(target.accountId)).toMatchObject([
          { actionId: clientActionId, returned: false },
        ]);
      } finally {
        write.mockRestore();
      }
      ledger.clock.advance(1_000);
    } else {
      refuse();
    }

    const recoveryId = chatRecoveryDraftId(clientActionId);
    const expectRecoveryNotice = (drafts: unknown): void => {
      const serialized = JSON.stringify(drafts);
      expect(serialized).toContain("fix the login bug");
      if (attachment === "browser annotation")
        expect(serialized).toContain(
          "A browser annotation was not saved with it.",
        );
      if (attachment === "image") {
        expect(serialized).not.toContain("imageAttachment");
        expect(serialized).toContain("An image was not saved with it");
      }
    };
    await vi.waitFor(async () => {
      await ledger.disk.flush();
      await main.flush();
      expect(window.firstSnapshot().landingDrafts).toMatchObject([
        { id: recoveryId, closed: true },
      ]);
      expectRecoveryNotice(window.firstSnapshot().landingDrafts);
      expect(port.readDesktopChatDraftTakes(target.accountId)).toEqual([]);
      expect(ledger.view().deliveries).toMatchObject([
        { draftId, deleteTarget: target },
      ]);
    });
    expect(composer.readComposerDraftSnapshot(address).content).toEqual(
      editedContent,
    );
    stop();
    session.handle.dispose();
    await ledger.close();
    await main.quit();

    const restarted = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = restarted;
    const reopened = await LandingSendsTestMain.attach(
      restarted.service,
      restarted.directory,
      new ManualSendsClock(),
    );
    harness.retirements = reopened;
    const saved = reopened.openWindow("recovery").firstSnapshot().landingDrafts;
    expect(saved).toMatchObject([{ id: recoveryId, closed: true }]);
    expectRecoveryNotice(saved);
  },
);

it("restores a refused chat draft while the already loaded ledger is unreadable", async () => {
  const { main, ledger, renderer } = await start();
  renderer.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, MESSAGE_CONTENT, null);
  await main.flush();
  const messageId = dispatchCaptured(renderer);
  await main.flush();
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("temporarily unreadable landing sends");
  });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    renderer.port.settleDesktopChatDraftSend(
      { ...target, ...address },
      messageId,
      false,
    );
  } finally {
    read.mockRestore();
  }
  ledger.store.load();
  await main.flush();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(reopened.composer.readComposerDraftSnapshot(address).content).toEqual(
    MESSAGE_CONTENT,
  );
});

async function clearWithUnreadSendLedger(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  requestId: string,
): Promise<void> {
  const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
    throw new Error("temporarily unreadable landing sends");
  });
  try {
    ledger.store.load();
    expect(ledger.store.retirementReady()).toBe(false);
    const before = main.service.publishedClearRevision();
    const cleared = await main.service.clear({ requestId });
    expect(cleared.revision).toBeGreaterThan(before);
  } finally {
    read.mockRestore();
  }
}

async function reopenSuccessorObserver(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  unreadLedger: boolean,
  snapshot: "mounted" | "before-snapshot",
) {
  await ledger.close();
  let activeMain = main;
  if (unreadLedger) {
    await main.quit();
    activeMain = await DesktopStateTestMain.createIn(
      main.directory,
      new DesktopStateTestAuthSession(),
      nodeDesktopStateFs,
    );
    harness.preferences = activeMain;
  }
  const active = await LandingSendsTestMain.attach(
    activeMain.service,
    activeMain.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  if (unreadLedger) {
    await clearWithUnreadSendLedger(activeMain, active, "second-clear");
    active.store.load();
    await activeMain.service.clear({ requestId: "clear-after-recovery" });
  }
  alignRendererLaunchTime(active.clock);
  return {
    activeMain,
    active,
    observer:
      snapshot === "mounted"
        ? await openRenderer(activeMain, active, "after-restart")
        : await openRendererBeforeSnapshot(
            activeMain,
            active,
            "after-restart",
            null,
          ),
  };
}

async function reopenWithUnreadOwner(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
) {
  await ledger.close();
  await main.quit();
  const draftFile = join(main.directory, "composer-drafts-by-task.json");
  let readable = false;
  const activeMain = await DesktopStateTestMain.createIn(
    main.directory,
    new DesktopStateTestAuthSession(),
    {
      ...nodeDesktopStateFs,
      readFile: (path) => {
        if (path !== draftFile || readable)
          return nodeDesktopStateFs.readFile(path);
        return Promise.reject(
          Object.assign(new Error("cannot read draft row"), { code: "EACCES" }),
        );
      },
    },
  );
  harness.preferences = activeMain;
  const active = await LandingSendsTestMain.attach(
    activeMain.service,
    activeMain.directory,
    new ManualSendsClock(),
  );
  harness.retirements = active;
  expect(active.store.retirementReady()).toBe(true);
  const before = activeMain.service.publishedClearRevision();
  const cleared = await activeMain.service.clear({
    requestId: "clear-while-unread",
  });
  readable = true;
  expect(cleared.revision).toBeGreaterThan(before);
  alignRendererLaunchTime(active.clock);
  return {
    activeMain,
    active,
    observer: await openRenderer(activeMain, active, "after-owner-recovery"),
  };
}

it.each([
  "retires the successor after restart",
  "replays delivery after a failed ledger write",
  "keeps a third unsent edit",
  "keeps a saved owner across Clear and restart",
  "preserves the saved owner through an unread preferences file",
  "keeps a saved owner across repeated Clears with an unread send ledger",
  "keeps the dispatch route while the owner ACK is delayed across Clear",
])(
  "when a second send confirms after the original version, %s",
  async (outcome) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected shared draft");
    await main.flush();

    const firstId = dispatchCaptured(first);
    await main.flush();
    const second = await openRenderer(main, ledger, "w2");
    second.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    second.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    const before = await openRenderer(main, ledger, "w3");
    const successor = readSuccessor(before, draftId);
    const owner = "successor-owner";
    const lateAck =
      outcome ===
      "keeps the dispatch route while the owner ACK is delayed across Clear";
    const releaseAck = lateAck
      ? await beginSuccessorUpsert(before, successor.draftId, owner, undefined)
      : null;
    if (!lateAck)
      before.composer.composerDraftRememberSynced(
        successor.draftId,
        1,
        successor.generation,
        owner,
      );
    await main.flush();
    const secondSend = before.session.handle.store.getState().sendMessage({
      content: editedContent,
      sender: { type: "user", userId: target.accountId },
      settings: PICKED_SETTINGS,
      attachments: [],
      deliveryPolicy: "auto",
      restore: {
        content: editedContent,
        browserAnnotations: [],
        ...before.mirror.captureComposerDraftDeliveries(address, target.hostId),
      },
    });
    if (secondSend === null) throw new Error("expected second send");
    const confirm = (window: Renderer, messageId: string, revision: number) =>
      window.session.callbacks().onMessageDeliveryChanged({
        ...base,
        kind: "messageDeliveryChanged",
        delivery: {
          messageId,
          revision,
          state: {
            phase: "started",
            turnId: "turn",
            assistantMessageId: "assistant-message",
          },
          worktreeIntent: null,
        },
      });
    if (outcome === "replays delivery after a failed ledger write") {
      ledger.fs.failNext = "write";
    }
    confirm(first, firstId, 1);
    const unsent = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "third edit" }] },
      ],
    };
    if (outcome === "keeps a third unsent edit") {
      const third = await openRenderer(main, ledger, "third-edit");
      third.composer.useComposerDraftStore
        .getState()
        .replaceDraft(address, unsent, null);
      third.composer.recordComposerAuthoredEdit(address);
    }
    await main.flush();
    let active = ledger;
    let observer = second;
    const unreadLedger =
      outcome ===
      "keeps a saved owner across repeated Clears with an unread send ledger";
    const savedOwnerClears = [
      "keeps a saved owner across Clear and restart",
      "keeps a saved owner across repeated Clears with an unread send ledger",
    ];
    let activeMain = main;
    if (savedOwnerClears.includes(outcome) || lateAck) {
      if (unreadLedger)
        await clearWithUnreadSendLedger(main, ledger, "sibling-clear");
      else await main.service.clear({ requestId: "sibling-clear" });
      expect(main.service.mirroredDraftOwner(successor.draftId)).toBeNull();
    }
    if (
      [...savedOwnerClears, "retires the successor after restart"].includes(
        outcome,
      )
    ) {
      ({ activeMain, active, observer } = await reopenSuccessorObserver(
        main,
        ledger,
        unreadLedger,
        "mounted",
      ));
    }
    if (
      outcome === "preserves the saved owner through an unread preferences file"
    ) {
      ({ activeMain, active, observer } = await reopenWithUnreadOwner(
        main,
        ledger,
      ));
    }
    confirm(observer, secondSend.messageId, 2);
    await releaseAck?.();
    expect(
      observer.session.handle.store.getState().messageDelivery?.messageId,
    ).toBe(secondSend.messageId);
    await activeMain.flush();
    expect(active.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
      {
        draftId: successor.draftId,
        deleteTarget: { ...target, hostId: owner },
      },
    ]);
    const after = await openRenderer(activeMain, active, "w4");
    const reopened = after.composer.readComposerDraftSnapshot(address);
    if (outcome === "keeps a third unsent edit") {
      expect(reopened.content).toEqual(unsent);
      expect(reopened.draftId).not.toBe(successor.draftId);
    } else {
      expect(reopened.draftId).toBeNull();
    }
  },
);

function queueWithPrompt(content: JsonContent): ChatQueueState {
  return {
    status: "idle",
    items: [
      {
        kind: "prompt",
        queueItemId: "q1",
        messageId: "queued-message",
        message: {
          kind: "user",
          content,
          browserAnnotations: [],
        },
        sender: { type: "user", userId: target.accountId },
        settings: PICKED_SETTINGS,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "pending",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function submitTrackedQueueEdit(
  renderer: Renderer,
  queue: ChatQueueState,
  intent: "save" | "steer",
): string {
  renderer.session
    .callbacks()
    .onQueueChanged({ ...base, kind: "queueChanged", queue });
  const editId = renderer.session.handle.store.getState().submitQueueEdit({
    queueItemId: "q1",
    editSessionId: "edit-1",
    content: editedContent,
    restore: {
      content: editedContent,
      browserAnnotations: [],
      ...renderer.mirror.captureComposerDraftDeliveries(address, target.hostId),
    },
    settings: PICKED_SETTINGS,
    intent,
    steerRestartConfirmed: false,
    steerInitiatorId: "tile-1",
  });
  if (editId === null)
    throw new Error("expected the real queue edit to dispatch");
  return editId;
}

it.each(["Clear with an unacknowledged upsert", "unread send ledger"])(
  "routes a confirmed queue edit to its successor owner after %s",
  async (fault) => {
    const { main, ledger, renderer: first } = await start();
    first.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, MESSAGE_CONTENT, null);
    const { draftId } = first.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a draft");
    await main.flush();
    const firstId = dispatchCaptured(first);
    await main.flush();
    const second = await openRenderer(main, ledger, "w2");
    second.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    second.composer.recordComposerAuthoredEdit(address);
    await main.flush();
    const third = await openRenderer(main, ledger, "w3");
    const successor = readSuccessor(third, draftId);
    const owner = "successor-owner";
    const releaseAck = await beginSuccessorUpsert(
      third,
      successor.draftId,
      owner,
      undefined,
    );
    const queue = queueWithPrompt(MESSAGE_CONTENT);
    const editId = submitTrackedQueueEdit(third, queue, "save");
    third.session
      .callbacks()
      .onQueueChanged({ ...base, kind: "queueChanged", queue });
    expect(ledger.view().deliveries).toEqual([]);
    first.session.callbacks().onMessageDeliveryChanged({
      ...base,
      kind: "messageDeliveryChanged",
      delivery: {
        messageId: firstId,
        revision: 1,
        state: {
          phase: "started",
          turnId: "turn",
          assistantMessageId: "assistant-message",
        },
        worktreeIntent: null,
      },
    });
    const acceptEdit = () =>
      third.session.callbacks().onActionAck({
        ...base,
        kind: "actionAck",
        clientActionId: editId,
        action: "queueEdit",
        status: "accepted",
        reason: null,
        code: null,
        backgroundStopTaskIds: [],
        token: null,
      });
    if (fault === "unread send ledger") {
      await releaseAck();
      await main.flush();
      const read = vi.spyOn(ledger.fs, "readFile").mockImplementation(() => {
        throw new Error("temporarily unreadable landing sends");
      });
      try {
        ledger.store.load();
        expect(ledger.store.retirementReady()).toBe(false);
        acceptEdit();
      } finally {
        read.mockRestore();
      }
      ledger.store.load();
      ledger.clock.advance(1_000);
    } else {
      await main.service.clear({ requestId: "clear-before-edit-ack" });
      acceptEdit();
      await releaseAck();
    }
    await main.flush();
    expect(ledger.store.retiredState(successor.draftId)).toBe("retired");
    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
      {
        draftId: successor.draftId,
        deleteTarget: { ...target, hostId: owner },
      },
    ]);
  },
);

function reconnectWithQueue(renderer: Renderer, queue: ChatQueueState): void {
  const callbacks = renderer.session.callbacks();
  callbacks.onConnectionStatus("closed", null, null, null);
  renderer.chat.emitLegacySnapshot(
    {
      ...callbacks,
      onSnapshot(frame) {
        callbacks.onSnapshot({
          ...frame,
          snapshot: { ...frame.snapshot, queue },
        });
      },
    },
    identity,
    { pendingFallback: undefined, pendingReturn: undefined },
  );
}

it.each([
  "reconnect snapshot",
  "replacement snapshot",
  "accepted transcript message",
  "late queue update with unread ledger",
  "replacement snapshot after a failed association write",
  "replacement snapshot with an unread send ledger",
])(
  "retires an accepted queue edit without its action acknowledgement using %s",
  async (path) => {
    const { main, ledger, renderer: sender } = await start();
    sender.composer.useComposerDraftStore
      .getState()
      .replaceDraft(address, editedContent, null);
    const { draftId } = sender.composer.readComposerDraftSnapshot(address);
    if (draftId === null) throw new Error("expected a draft");
    await main.flush();
    const original = queueWithPrompt(MESSAGE_CONTENT);
    const unreadRecovery =
      path === "replacement snapshot with an unread send ledger";
    if (path === "replacement snapshot after a failed association write")
      ledger.fs.failNext = "write";
    submitTrackedQueueEdit(sender, original, "save");
    sender.session
      .callbacks()
      .onQueueChanged({ ...base, kind: "queueChanged", queue: original });
    expect(ledger.view().deliveries).toEqual([]);
    sender.composer.detachComposerDraftAfterDispatch(address);
    if (path === "replacement snapshot after a failed association write")
      ledger.clock.advance(1_000);

    let observer = sender;
    let active = ledger;
    const edited = queueWithPrompt(editedContent);
    const readFile = ledger.fs.readFile.bind(ledger.fs);
    const holdRecovery = unreadRecovery
      ? vi
          .spyOn(FaultyLandingSendsFs.prototype, "readFile")
          .mockImplementation((path) => {
            if (path.endsWith("/landing-sends.json"))
              throw Object.assign(new Error("unreadable send ledger"), {
                code: "EACCES",
              });
            return readFile(path);
          })
      : null;
    if (path !== "reconnect snapshot") {
      // Losing the renderer can leave main with the only copy of this association.
      ledger.closeWindow("w1");
      main.closeWindow("w1");
      ({ active, observer } = await reopenSuccessorObserver(
        main,
        ledger,
        false,
        "before-snapshot",
      ));
      observer.session.callbacks().onConnectionStatus("open", null, null, null);
      expect(active.store.retiredState(draftId)).toBe(
        unreadRecovery ? "unknown" : "retired",
      );
    }

    if (path === "late queue update with unread ledger") {
      const read = vi.spyOn(active.fs, "readFile").mockImplementation(() => {
        throw new Error("temporarily unreadable landing sends");
      });
      try {
        active.store.load();
        observer.session
          .callbacks()
          .onQueueChanged({ ...base, kind: "queueChanged", queue: edited });
        expect(active.view().deliveries).toMatchObject([{ draftId }]);
      } finally {
        read.mockRestore();
      }
      active.store.load();
    } else if (path === "accepted transcript message") {
      observer.session.callbacks().onMessageAccepted({
        ...base,
        kind: "messageAccepted",
        message: {
          role: "user",
          messageId: "queued-message",
          sender: { type: "user", userId: target.accountId },
          message: {
            kind: "user",
            content: editedContent,
            browserAnnotations: [],
          },
          timestamp: 2,
          sessionAnchor: null,
        },
      });
    } else {
      reconnectWithQueue(observer, edited);
    }
    if (holdRecovery !== null) {
      holdRecovery.mockRestore();
      active.clock.advance(1_000);
    }

    const state = observer.session.handle.store.getState();
    const observed =
      path === "accepted transcript message"
        ? state.messages[0]
        : state.queue.items[0];
    expect(observed).toMatchObject({ message: { content: editedContent } });
    expect(observer.session.handle.store.getState().queueEditRecords).toEqual(
      {},
    );
    expect(
      observer.session.handle.store.getState().failedSendRestoration,
    ).toBeNull();
    expect(active.store.retiredState(draftId)).toBe("retired");
    expect(active.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
    await main.flush();
    const reopened = await openRenderer(main, active, "w3");
    expect(
      reopened.composer.readComposerDraftSnapshot(address).draftId,
    ).toBeNull();
  },
);

function windowedProofSnapshot(input: {
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly queue: ChatQueueState;
  readonly tailMessages: readonly Message[];
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  const derived: ChatTranscriptDerived = {
    latestAssistantUsage: null,
    pinnedTodo: null,
    pinnedTaskTodoItems: [],
    latestForkableAssistantMessageId: null,
    restorableSetupInterruption: null,
    interviewAnswerability: [],
    latestAssistantAuthFailureTurnKey: null,
    setupCardWindows: [],
  };
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: identity.epicId,
    chatId: identity.chatId,
    snapshot: {
      chat: {
        id: identity.chatId,
        parentId: null,
        userId: identity.userId,
        hostId: identity.hostId,
        title: "Viewport hydration",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        lastDeliveredRolesDigest: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: identity.userId, canAct: true },
      queue: input.queue,
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: 1,
      rowCount: input.rowCount,
      indexRevision: null,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        messages: [...input.tailMessages],
        events: [],
      },
      derived,
    },
  };
}

async function startWindowedQueueEdit() {
  const { main, ledger, renderer: sender } = await start();
  sender.composer.useComposerDraftStore
    .getState()
    .replaceDraft(address, editedContent, null);
  const { draftId } = sender.composer.readComposerDraftSnapshot(address);
  if (draftId === null) throw new Error("expected the edit draft");
  await main.flush();
  submitTrackedQueueEdit(sender, queueWithPrompt(MESSAGE_CONTENT), "save");
  sender.composer.detachComposerDraftAfterDispatch(address);

  const callbacks = sender.session.callbacks();
  callbacks.onConnectionStatus("closed", null, null, null);
  callbacks.onConnectionStatus("open", null, null, null);
  return { main, ledger, sender, draftId, callbacks };
}

const unrelatedTailMessage: Message = {
  role: "user",
  messageId: "unrelated-later-message",
  sender: { type: "user", userId: target.accountId },
  message: { kind: "user", content: MESSAGE_CONTENT, browserAnnotations: [] },
  timestamp: 3,
  sessionAnchor: null,
};

it("retires a queue edit proved by a windowed snapshot before its transcript tail arrives", async () => {
  const { main, ledger, sender, draftId, callbacks } =
    await startWindowedQueueEdit();
  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 40,
      tailFromOrdinal: 40,
      tailMessages: [],
      queue: queueWithPrompt(editedContent),
    }),
  );
  expect(sender.session.handle.store.getState().transcriptWindow.rowCount).toBe(
    40,
  );
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: target },
  ]);

  callbacks.onWindowedSnapshot(
    windowedProofSnapshot({
      rowCount: 41,
      tailFromOrdinal: 40,
      queue: { status: "idle", items: [] },
      tailMessages: [unrelatedTailMessage],
    }),
  );
  expect(sender.session.handle.store.getState().transcriptWindow.rowCount).toBe(
    41,
  );
  await main.flush();
  const reopened = await openRenderer(main, ledger, "w2");
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});

it("keeps the queue edit pending when only a rejected windowed snapshot shows the edit", async () => {
  const { main, ledger, sender, draftId, callbacks } =
    await startWindowedQueueEdit();
  const original = windowedProofSnapshot({
    rowCount: 1,
    tailFromOrdinal: 0,
    tailMessages: [unrelatedTailMessage],
    queue: queueWithPrompt(MESSAGE_CONTENT),
  });
  callbacks.onWindowedSnapshot(original);
  expect(sender.session.handle.store.getState().transcriptWindow.epoch).toBe(1);
  callbacks.onWindowedSnapshot({
    ...original,
    snapshot: {
      ...original.snapshot,
      transcriptEpoch: 0,
      indexRevision: 1,
      queue: queueWithPrompt(editedContent),
    },
  });
  expect(sender.session.handle.store.getState().transcriptWindow.epoch).toBe(1);
  expect(ledger.view().deliveries).toEqual([]);
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  const reopened = await openRenderer(main, ledger, "w2");
  expect(
    reopened.composer.readComposerDraftSnapshot(address).draftId,
  ).toBeNull();
});
