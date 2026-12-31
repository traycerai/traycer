import {
  harness,
  alignRendererLaunchTime,
  openRenderer,
  start,
  editedContent,
} from "./mirrored-draft-delivery.fixture";
import { expect, it } from "vitest";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import {
  address,
  base,
  dispatchCaptured,
  identity,
  target,
} from "./mirrored-draft-delivery-test-support";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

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
  expect(savedLandingSends(main.directory)).toContain(draftId);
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
        content: sendable(MESSAGE_CONTENT),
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
