import { afterEach, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DesktopStateTestMain } from "./desktop-state-test-bridge";
import { launchDesktopDraftWindow } from "./desktop-draft-window";
import { LandingSendsTestMain } from "./landing-sends-test-main";
import { ManualSendsClock } from "./undelivered-sends-test-main";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";

const identity = {
  epicId: "task",
  chatId: "chat",
  hostId: "host-a",
  snapshotHostId: "host-a",
  userId: "account-a",
};
const address = { epicId: identity.epicId, chatId: identity.chatId };
const base = { hasBinaryPayload: false as const, ...address };
const target = { hostId: identity.hostId, accountId: identity.userId };
let preferences: DesktopStateTestMain | null = null;
let retirements: LandingSendsTestMain | null = null;
const cleanup: Array<() => void> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  await retirements?.close();
  await preferences?.close();
  retirements = null;
  preferences = null;
});

async function openRenderer(
  main: DesktopStateTestMain,
  ledger: LandingSendsTestMain,
  windowId: string,
) {
  await launchDesktopDraftWindow(main, windowId, null);
  const port = await import("@/lib/persist/landing-sends-port");
  port.installDesktopLandingSends(ledger.openWindow(windowId).landingSends);
  const { useAuthStore } = await import("@/stores/auth/auth-store");
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: target.accountId, username: "tester" },
    profile: {
      userId: target.accountId,
      userName: "tester",
      email: "tester@example.test",
    },
  });
  const chat =
    await import("@/stores/chats/__tests__/chat-session-test-support");
  const session = chat.createLegacyChatSessionHarness(identity);
  cleanup.push(() => session.handle.dispose());
  chat.emitLegacySnapshot(session.callbacks(), identity, {
    pendingFallback: undefined,
    pendingReturn: undefined,
  });
  return {
    session,
    chat,
    port,
    composer: await import("@/stores/composer/composer-draft-store"),
    interview: await import("@/stores/composer/interview-draft-store"),
    mirror: await import("@/lib/drafts/draft-mirror-coordinator"),
  };
}

async function start() {
  window.localStorage.clear();
  const main = await DesktopStateTestMain.create();
  preferences = main;
  const ledger = await LandingSendsTestMain.attach(
    main.service,
    main.directory,
    new ManualSendsClock(),
  );
  retirements = ledger;
  return { main, ledger, renderer: await openRenderer(main, ledger, "w1") };
}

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
    if (path === "retry after host refusal") {
      const firstSend = dispatch();
      const drafts = composer.useComposerDraftStore.getState();
      drafts.clearDraft(address);
      drafts.fenceAndDetachSubmittedDraft(address, draftId, null);
      acknowledge(firstSend.clientActionId, "rejected");
      expect(ledger.store.retiredState(draftId)).toBe("live");
      const restored = session.handle.store.getState().failedSendRestoration;
      if (restored === null)
        throw new Error("expected the refused prompt back");
      drafts.replaceDraft(address, restored.content, null);
      composer.restoreComposerDraftIdentity(
        address,
        restored,
        target.accountId,
      );
      expect(composer.readComposerDraftSnapshot(address).draftId).toBe(draftId);
    }
    const delivered = dispatch();
    acknowledge(delivered.clientActionId, "accepted");
    expect(ledger.store.retiredState(draftId)).toBe("live");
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

    expect(ledger.view().deliveries).toMatchObject([
      { draftId, deleteTarget: target },
    ]);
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
