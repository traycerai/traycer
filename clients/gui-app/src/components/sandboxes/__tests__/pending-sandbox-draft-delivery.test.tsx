import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { stampDraftKey } from "@traycer-clients/shared/draft-entry-operations";
import { parseMirroredDraftRow } from "@traycer-clients/shared/landing-send-operations";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  SEEDED,
  SANDBOX_HOST,
  SANDBOX_ID,
  TASK_PIN_HOST,
  CODEX_READY,
  deferred,
  mocks,
  answerHost,
  mount,
  waitForCreateChats,
  createChatCalls,
  installImmediateExclusiveLocks,
  answerSandboxRows,
  PERSONAL_ENVIRONMENT_ID,
  openTask,
  OCCUPIED_NEW_CHAT_CONTENT,
} from "./pending-sandbox-send-fixture";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { toast } from "sonner";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";
import {
  DesktopStateTestAuthSession,
  DesktopStateTestMain,
} from "@/lib/persist/__tests__/desktop-state-test-bridge";
import { ManualSendsClock } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { openDesktopPreferences } from "@/lib/persist/preference-storage";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import { installDesktopLandingSends } from "@/lib/persist/landing-sends-port";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useAccountContextStore } from "@/stores/auth/account-context-store";
import {
  newChatDraftTakeSource,
  readNewConversationAnnotations,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  readStagedSandbox,
  useStagedSandboxStore,
} from "@/stores/composer/staged-sandbox-store";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  recordSandboxStateSend,
  useStoppedSandboxSendReceiptStore,
} from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";
import {
  afterSandboxReturn,
  handPendingSandboxSend,
  type ReturnedPendingSandboxSend,
  returnPendingSandboxSend,
} from "@/lib/sandboxes/pending-sandbox-send";
import { holdPendingSandboxSendOwnership } from "@/lib/sandboxes/pending-sandbox-send-ownership";
import { bindNewChatDraftHost } from "@/lib/drafts/draft-mirror-coordinator";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { createMessageSessionHarness } from "./message-session-harness";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import { savedLandingSends } from "../../../../../desktop/src/electron-main/desktop-state/__tests__/saved-landing-sends";

it("keeps the modal take through sandbox creation and owes deletion after the fallback is returned", async () => {
  const ledger = await LandingSendsTestMain.start(null);
  onTestFinished(() => ledger.remove());
  installDesktopLandingSends(ledger.openWindow("renderer").landingSends);
  const userId = "user-1";
  // The handoff driver sends on the window's host client, as its owner.
  mocks.hostClient = { getRequestContextUserId: () => userId };
  const task = "epic-1";
  const surface = "new-agent-test";
  const modal = useNewConversationModalStore.getState();
  modal.setContent(task, MESSAGE_CONTENT);
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[task];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the modal draft");
  const { draftId } = patch;
  const source = newChatDraftTakeSource(task, patch);
  if (source === undefined) throw new Error("expected desktop draft custody");
  const stages = useStagedSandboxStore.getState();
  stages.stage(surface, SEEDED.target);
  const sendId = handPendingSandboxSend({
    fromSurfaceKey: surface,
    epicId: task,
    request: { kind: "chat", parentId: null, placement: null },
    content: MESSAGE_CONTENT,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed: true,
    now: Date.now(),
    draftDeliveries: [
      { draftId, source, target: { hostId: TASK_PIN_HOST, accountId: userId } },
    ],
  });
  if (sendId === null) throw new Error("expected a durable handoff");
  expect(ledger.store.retiredState(draftId)).toBe("retired");
  expect(ledger.view().deliveries).toEqual([]);
  const staged = pendingSendSurfaceKey(sendId);
  stages.begin(staged, false, Date.now(), false);
  stages.report(staged, {
    ownerId: null,
    phase: "handoff",
    step: "delivering",
    stepAt: Date.now(),
    createdSandboxId: SANDBOX_ID,
    createdHostId: SANDBOX_HOST,
  });
  const create = deferred<CreateChatResponseV12>();
  mocks.createChatDeferred = create.promise;
  answerHost(SANDBOX_HOST, CODEX_READY);
  ledger.fs.failNext = "write";
  mount();

  await waitForCreateChats(1);
  act(() => ledger.clock.advance(1_000));
  const request = createChatCalls().at(0)?.input;
  if (request === undefined) throw new Error("expected sandbox create");
  const { epicId, chatId } = request;
  const accountContext = useAccountContextStore.getState().accountContext;
  onTestFinished(() => {
    useAccountContextStore.setState({ accountContext });
  });
  expect(request.initialMessage?.accountContext).toEqual(accountContext);
  useAccountContextStore.setState({
    accountContext: { type: "TEAM", teamId: "selected-after-create" },
  });
  await act(async () => {
    create.resolve({ chatId, initialTurnStarted: false });
    await create.promise;
  });
  await waitFor(() => {
    expect(
      usePendingSandboxSendStore.getState().sends[sendId]?.delivery,
    ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
  });
  expect(ledger.view().deliveries).toEqual([]);

  const scope = { hostId: SANDBOX_HOST, userId, epicId };
  const session = createMessageSessionHarness({
    ...scope,
    chatId,
    settings: PICKED_SETTINGS,
  });
  onTestFinished(() => session.handle.dispose());
  session.openAsOwner();
  const handoffs = useInitialChatHandoffStore.getState();
  expect(handoffs.markChatCreated(scope, chatId)).toBe(true);
  expect(handoffs.markWaitingChat(scope)).toBe(true);
  const draftTarget = plainRestoreTarget(epicId, chatId);
  renderHook(() =>
    useInitialChatHandoffDriver({
      handle: session.handle,
      nodeId: chatId,
      draftTarget,
      scope,
      profileUserId: userId,
      supplyFiles: supplyWithNoComputer,
      getDraftBlobBridgeSupported: () => true,
      isQueueEditOpen: () => false,
    }),
  );
  await waitFor(() =>
    expect(session.sent.some(({ kind }) => kind === "send")).toBe(true),
  );
  const first = session.sent.find(({ kind }) => kind === "send");
  if (first?.kind !== "send") throw new Error("expected fallback send");
  expect(first.accountContext).toEqual(accountContext);
  await act(async () => {
    session.rejectSend(first.clientActionId, "Retry the message", null);
    await ledger.service.flush();
    ledger.clock.advance(1_000);
  });
  expect(
    await readFile(
      join(ledger.directory, "composer-drafts-by-task.json"),
      "utf8",
    ),
  ).toContain("fix the login bug");
  expect(ledger.view().deliveries).toMatchObject([
    { draftId, deleteTarget: { hostId: TASK_PIN_HOST, accountId: userId } },
  ]);
  expect(savedLandingSends(ledger.directory)).not.toContain(
    first.clientActionId,
  );
});

it("rolls a modal's staged-sandbox send back when main refuses its draft after the send is published", async () => {
  const ledger = await LandingSendsTestMain.start(null);
  onTestFinished(() => ledger.remove());
  installDesktopLandingSends(ledger.openWindow("renderer").landingSends);
  // Main has not learned the account the modal's draft belongs to, so it
  // refuses to track the draft once the send's record is already published.
  ledger.store.bindDraftAccountSession(new DesktopStateTestAuthSession());
  const userId = "user-1";
  const task = "epic-1";
  const surface = "new-agent-test";
  useNewConversationModalStore.getState().setContent(task, MESSAGE_CONTENT);
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId[task];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the modal draft");
  const source = newChatDraftTakeSource(task, patch);
  if (source === undefined) throw new Error("expected desktop draft custody");
  useStagedSandboxStore.getState().stage(surface, SEEDED.target);
  const stage = useStagedSandboxStore.getState().bySurface[surface];
  const errorToast = vi.spyOn(toast, "error");
  onTestFinished(() => errorToast.mockRestore());

  const sendId = handPendingSandboxSend({
    fromSurfaceKey: surface,
    epicId: task,
    request: { kind: "chat", parentId: null, placement: null },
    content: MESSAGE_CONTENT,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed: true,
    now: Date.now(),
    draftDeliveries: [
      {
        draftId: patch.draftId,
        source,
        target: { hostId: TASK_PIN_HOST, accountId: userId },
      },
    ],
  });

  // The modal keeps its draft, so nothing of the send may stay to be driven.
  expect(sendId).toBeNull();
  expect(usePendingSandboxSendStore.getState().sends).toEqual({});
  expect(useStagedSandboxStore.getState().bySurface).toEqual({
    [surface]: stage,
  });
  expect(errorToast.mock.calls).toEqual([
    ["Your message couldn't be saved. Try again."],
  ]);
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();
  await act(() => ledger.service.flush());
  expect(mocks.createSandbox).not.toHaveBeenCalled();
  expect(createChatCalls()).toEqual([]);
});

it.each(["awaiting projection", "projected", "replaced"] as const)(
  "opens only the returned capture when desktop main admits a different draft id and the editor is %s",
  async (editor) => {
    openTask(true, ["chat-1"]);
    onTestFinished(installImmediateExclusiveLocks());
    // One main process: the window's drafts and its sends are on its disk.
    const main = await DesktopStateTestMain.create();
    await openDesktopPreferences(main.openWindow("renderer"));
    const ledger = await LandingSendsTestMain.attach(
      main.service,
      main.directory,
      new ManualSendsClock(),
    );
    onTestFinished(async () => {
      await ledger.remove();
      await main.close();
    });
    installDesktopLandingSends(ledger.openWindow("renderer").landingSends);
    const userId = "user-1";
    const task = "epic-1";
    const surface = "new-agent-test";
    const capture: BrowserAnnotationRecord = {
      kind: "browser-annotation",
      annotationId: "held-return-capture",
      source: {
        kind: "canvas",
        artifactId: "board-1",
        artifactTitle: "Board",
        boardPath: "board.html",
        canvasPage: null,
      },
      capturedAt: 1,
      comment: "Check this element",
      counts: { elements: 0, regions: 1, strokes: 0 },
      elements: [],
      imageFileName: "crop.png",
      imageHash: "a".repeat(64),
      droppedElementCount: 0,
    };
    bindNewChatDraftHost(task, TASK_PIN_HOST);
    useNewConversationModalStore.getState().setContent(task, MESSAGE_CONTENT);
    const patch =
      useNewConversationModalStore.getState().draftPatchesByEpicId[task];
    if (patch === undefined || patch.draftId === null)
      throw new Error("expected the modal draft");
    const source = newChatDraftTakeSource(task, patch);
    if (source === undefined) throw new Error("expected desktop draft custody");
    useStagedSandboxStore.getState().stage(surface, SEEDED.target);
    const sendId = handPendingSandboxSend({
      fromSurfaceKey: surface,
      epicId: task,
      request: {
        kind: "chat",
        parentId: null,
        placement: null,
        browserAnnotations: [capture],
      },
      content: MESSAGE_CONTENT,
      text: "fix the login bug",
      settings: PICKED_SETTINGS,
      epicConfirmed: true,
      now: Date.now(),
      draftDeliveries: [
        {
          draftId: patch.draftId,
          source,
          target: { hostId: TASK_PIN_HOST, accountId: userId },
        },
      ],
    });
    if (sendId === null) throw new Error("expected a durable handoff");
    // The modal empties itself once the pending send holds its message.
    useNewConversationModalStore.getState().clearDraft(task, null);
    await main.flush();
    // Its sandbox is up and the send is waiting on the host's agents.
    const stages = useStagedSandboxStore.getState();
    const staged = pendingSendSurfaceKey(sendId);
    stages.begin(staged, false, Date.now(), false);
    stages.report(staged, {
      ownerId: null,
      phase: "handoff",
      step: "delivering",
      stepAt: Date.now(),
      createdSandboxId: SANDBOX_ID,
      createdHostId: SANDBOX_HOST,
    });
    // Main has not yet learned the account these drafts belong to.
    const session = new DesktopStateTestAuthSession();
    ledger.store.bindDraftAccountSession(session);
    mount();
    const owner = holdPendingSandboxSendOwnership(sendId);
    onTestFinished(owner.release);
    expect(await owner.ready).toBe(true);

    const send = usePendingSandboxSendStore.getState().sends[sendId];
    const stage = readStagedSandbox(staged);
    if (stage === null) throw new Error("Expected a staged send");
    const record = vi.fn((result: ReturnedPendingSandboxSend) =>
      recordSandboxStateSend(send, stage, result, "rested"),
    );
    await act(async () => {
      const waiting = returnPendingSandboxSend(sendId);
      expect(waiting).toEqual({ kind: "none" });
      afterSandboxReturn(sendId, waiting, record);
      await ledger.service.flush();
    });
    expect(
      usePendingSandboxSendStore.getState().sends[sendId]?.returnRequested,
    ).toBeDefined();
    expect(readNewConversationAnnotations(task)).toEqual([]);

    expect(record).not.toHaveBeenCalled();

    answerSandboxRows(
      [
        sandboxSummaryFixture({
          id: SANDBOX_ID,
          hostId: SANDBOX_HOST,
          state: "suspended",
          environmentId: PERSONAL_ENVIRONMENT_ID,
          guestConfigured: true,
          phase: "ready",
        }),
      ],
      Date.now(),
    );
    const saving = vi.spyOn(main.service, "awaitDurable");
    // Nothing but main's own notice follows: no retry, no second return.
    act(() => {
      session.set({
        status: "signed-in",
        token: "test-token",
        profile: { userId, userName: "U", email: "u@example.com" },
        credentialVersion: 0,
      });
    });
    // The restored draft is being saved, on main's manual clock.
    await waitFor(() => expect(saving).toHaveBeenCalled());
    await act(() => main.flush());

    await waitFor(() =>
      expect(
        usePendingSandboxSendStore.getState().sends[sendId],
      ).toBeUndefined(),
    );
    expect(readNewConversationAnnotations(task)).toEqual([capture]);
    const modal = useNewConversationModalStore;
    const submitted = modal.getState().draftPatchesByEpicId[task];
    if (!submitted?.draftId) throw new Error("Expected a returned draft");
    const file = JSON.parse(
      await readFile(
        join(main.directory, "new-conversation-drafts.json"),
        "utf8",
      ),
    ) as { body: { state: { draftPatchesByEpicId: Record<string, string> } } };
    const saved = parseMirroredDraftRow(
      file.body.state.draftPatchesByEpicId[stampDraftKey(userId, task)],
    );
    if (
      typeof saved?.draftId !== "string" ||
      typeof saved.draftEditId !== "string"
    )
      throw new Error("Expected the admitted edit");
    const { draftId, draftEditId } = saved;
    expect(submitted.draftId).not.toBe(draftId);
    expect(record).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: "task", epicId: task, draftId }),
    );
    const receipts = useStoppedSandboxSendReceiptStore;
    expect(receipts.getState().receipts[sendId]).toMatchObject({
      kind: "rested",
      returned: { kind: "task", draftId },
    });
    const open = () =>
      within(screen.getByTestId("sandbox-stopped-line")).getByRole("button", {
        name: "Open draft",
      });
    if (editor === "projected") {
      expect(open()).toBeTruthy();
      // Deliver the identity main saved after the receipt is already visible.
      await act(() =>
        modal.setState({
          draftPatchesByEpicId: {
            [task]: { ...submitted, draftId, draftEditId },
          },
        }),
      );
    }
    if (editor === "replaced") {
      onTestFinished(
        receipts.subscribe((next, prior) => {
          if (
            Object.hasOwn(prior.receipts, sendId) &&
            !Object.hasOwn(next.receipts, sendId)
          ) {
            modal.getState().clearDraft(task, null);
            modal.getState().setContent(task, OCCUPIED_NEW_CHAT_CONTENT);
          }
        }),
      );
    }
    fireEvent.click(open());
    const request = useNewConversationModalOpenStore.getState().request;
    if (editor === "replaced") {
      expect(request).toBeNull();
      expect(modal.getState().draftPatchesByEpicId[task]?.content).toEqual(
        OCCUPIED_NEW_CHAT_CONTENT,
      );
    } else {
      expect(request).toMatchObject({ epicId: task, tabId: "tab-1" });
    }
  },
);
