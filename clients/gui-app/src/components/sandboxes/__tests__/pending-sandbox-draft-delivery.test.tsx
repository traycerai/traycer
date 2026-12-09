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
} from "./pending-sandbox-send-fixture";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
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
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { createMessageSessionHarness } from "./message-session-harness";

// The handoff driver sends on the window's host client, as its owner.
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostClient: { getRequestContextUserId: () => "user-1" },
  }),
}));

it("keeps the modal take through sandbox creation and owes deletion after the fallback is returned", async () => {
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
  await act(async () => {
    session.rejectSend(first.clientActionId, "Retry the message");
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
  expect(
    await readFile(join(ledger.directory, "landing-sends.json"), "utf8"),
  ).not.toContain(first.clientActionId);
});
