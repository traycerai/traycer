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
} from "./pending-sandbox-send-fixture";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished } from "vitest";
import type { CreateChatResponseV12 } from "@traycer/protocol/host/epic/unary-schemas";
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
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { createMessageSessionHarness } from "./message-session-harness";

it("takes the modal draft at sandbox handoff and owes no delete until the fallback is delivered", async () => {
  const ledger = await LandingSendsTestMain.start(null);
  onTestFinished(() => ledger.remove());
  installDesktopLandingSends(ledger.openWindow("renderer").landingSends);
  const userId = "user-1";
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
  renderHook(() =>
    useInitialChatHandoffDriver({
      handle: session.handle,
      nodeId: chatId,
      scope,
      profileUserId: userId,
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
  act(() => session.rejectSend(first.clientActionId, "Retry the message"));
  const address = { epicId, chatId };
  await waitFor(() =>
    expect(readComposerDraftSnapshot(address).content).toEqual(MESSAGE_CONTENT),
  );
  expect(ledger.view().deliveries).toEqual([]);

  const sent = session.handle.store.getState().sendMessage({
    content: MESSAGE_CONTENT,
    sender: { type: "user", userId },
    settings: PICKED_SETTINGS,
    attachments: [],
    deliveryPolicy: "auto",
    restore: {
      content: MESSAGE_CONTENT,
      browserAnnotations: [],
      ...captureComposerDraftDeliveries(address, SANDBOX_HOST),
    },
  });
  if (sent === null) throw new Error("expected a retry");
  act(() => session.startDelivery(sent.messageId));
  expect(ledger.view().deliveries).toContainEqual(
    expect.objectContaining({
      draftId,
      deleteTarget: { hostId: TASK_PIN_HOST, accountId: userId },
    }),
  );
});
