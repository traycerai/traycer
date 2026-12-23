// Load the shared boundary mocks before importing the components under test.
import {
  SEEDED,
  SEND_ID,
  SANDBOX_HOST,
  SANDBOX_ID,
  TASK_PIN_HOST,
  CODEX_READY,
  mocks,
  answerHost,
  seed,
  mount,
  waitForCreateChats,
  createChatCalls,
  reloadPendingSandboxStores,
  settleAsyncWork,
} from "./pending-sandbox-send-fixture";
import { QueryClient } from "@tanstack/react-query";
import { screen, waitFor } from "@testing-library/react";
import { expect, it, onTestFinished, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ChatDraftTakeProjection } from "@traycer-clients/shared/landing-send-operations";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { startHeldChatDraftTakes } from "@/lib/epics/held-chat-draft-takes";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { recordMapStoragePrefix } from "@/lib/persist/keys";
import { LandingSendsTestMain } from "@/lib/persist/__tests__/landing-sends-test-main";
import * as landingSendsPort from "@/lib/persist/landing-sends-port";
import {
  installDesktopLandingSends,
  readDesktopChatDraftTakes,
  type DesktopDraftDelivery,
} from "@/lib/persist/landing-sends-port";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { handPendingSandboxSend } from "@/lib/sandboxes/pending-sandbox-send";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import {
  useInitialChatHandoffStore,
  type InitialChatHandoff,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  newChatDraftTakeSource,
  useNewConversationModalStore,
} from "@/stores/epics/new-conversation-modal-store";
import {
  pendingSendSurfaceKey,
  usePendingSandboxSendStore,
} from "@/stores/sandboxes/pending-sandbox-send-store";

const USER_ID = "user-1";

/**
 * The message's source draft. Once the host takes the create, its delivered
 * receipt is settled with main.
 */
const DRAFT_DELIVERIES: readonly DesktopDraftDelivery[] = [
  {
    draftId: "draft-1",
    target: { hostId: TASK_PIN_HOST, accountId: USER_ID },
  },
];

function sentRequest(): CreateChatMutationInput {
  const request = createChatCalls().at(0)?.input;
  if (request === undefined) throw new Error("expected the sandbox create");
  return request;
}

function handoffFor(chatId: string): InitialChatHandoff | undefined {
  return Object.values(useInitialChatHandoffStore.getState().handoffs).find(
    (handoff) => handoff.chatId === chatId,
  );
}

/** Rehydrates the chat handoffs from Local Storage the way a new window does. */
async function reloadHandoffs(): Promise<void> {
  const prefix = recordMapStoragePrefix(
    persistKey(STORE_KEYS.initialChatHandoff),
  );
  const saved = Object.keys(localStorage)
    .filter((key) => key.startsWith(prefix))
    .map((key) => [key, localStorage.getItem(key)] as const);
  useInitialChatHandoffStore.setState({ handoffs: {} });
  for (const [key, value] of saved) {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  }
  await useInitialChatHandoffStore.persist.rehydrate();
}

/** A delivered message offers no Retry, no send-again and no doubt. */
function expectDeliveredLine(): void {
  expect(screen.queryByTestId("pending-sandbox-dispatch-retry")).toBeNull();
  expect(screen.queryByTestId("sandbox-refusal-send-again")).toBeNull();
  expect(screen.queryByText(/Couldn't confirm/)).toBeNull();
}

function expectRowDelivered(sendId: string, chatId: string): void {
  expect(usePendingSandboxSendStore.getState().sends[sendId]).toMatchObject({
    dispatch: null,
    delivery: { chatId, hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID },
  });
}

/** The draft takes main still holds open for the chat's opening. */
function owedTakes(chatId: string): ChatDraftTakeProjection[] | null {
  return (
    readDesktopChatDraftTakes(USER_ID)?.filter(
      (take) => take.scope.chatId === chatId,
    ) ?? null
  );
}

/**
 * The sandbox host's replica of the chat, holding its opening message, read
 * through a real host client.
 */
function sandboxReplica(chatId: string, messageId: string) {
  const read = vi.fn(() => ({
    outcome: {
      status: "ok" as const,
      chat: {
        chatId,
        userId: USER_ID,
        hostId: SANDBOX_HOST,
        title: "",
        createdAt: 1,
        updatedAt: 1,
      },
      messages: [{ role: "user", messageId }],
      events: [],
    },
  }));
  recordNegotiatedHostManifest(SANDBOX_HOST, {
    "epic.createChat": { major: 1, minor: 2 },
    "epic.chatReplicaRead": { major: 1, minor: 0 },
  });
  const host = new HostClient({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(new QueryClient()),
    findHostById: () => ({ ...mockLocalHostEntry, hostId: SANDBOX_HOST }),
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => crypto.randomUUID(),
      handlers: { "epic.chatReplicaRead": read },
    }),
  });
  onTestFinished(() => host.dispose());
  host.setRequestContext(
    createRequestContextFixture({
      identity: { userId: USER_ID, username: USER_ID, providerHandle: null },
      origin: "renderer",
    }),
  );
  const client = host.createRequester({
    ...mockLocalHostEntry,
    hostId: SANDBOX_HOST,
  });
  return { read, client };
}

it("offers Retry when the host's create fails, and settles nothing for the draft", async () => {
  const settle = vi.spyOn(landingSendsPort, "settleDesktopChatDraftSend");
  onTestFinished(() => settle.mockRestore());
  seed({ ...SEEDED, send: { draftDeliveries: DRAFT_DELIVERIES } });
  mocks.createChatError = new Error("The reply was lost.");
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();

  await waitForCreateChats(1);
  await screen.findByTestId("pending-sandbox-dispatch-retry");
  expect(screen.getByTestId("pending-sandbox-dispatch").textContent).toContain(
    "Couldn't confirm the bot was created.",
  );
  expect(settle).not.toHaveBeenCalled();
  expect(usePendingSandboxSendStore.getState().sends[SEND_ID]).toMatchObject({
    delivery: null,
    dispatch: { status: "uncertain" },
  });
  expect(handoffFor(sentRequest().chatId)).toBeUndefined();
});

it("keeps a create the host accepted delivered when the chat's UI step throws after it", async () => {
  const markInitialTurnStarted = vi.fn(() => {
    throw new Error("handoff update failed");
  });
  const original = useInitialChatHandoffStore.getState().markInitialTurnStarted;
  useInitialChatHandoffStore.setState({ markInitialTurnStarted });
  onTestFinished(() => {
    useInitialChatHandoffStore.setState({
      markInitialTurnStarted: original,
    });
  });
  seed({ ...SEEDED, send: { draftDeliveries: DRAFT_DELIVERIES } });
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();

  await waitForCreateChats(1);
  await waitFor(() => {
    expect(markInitialTurnStarted).toHaveBeenCalledTimes(1);
  });
  await settleAsyncWork();
  const { chatId, initialMessage } = sentRequest();
  expect(createChatCalls()).toHaveLength(1);
  expectRowDelivered(SEND_ID, chatId);
  expectDeliveredLine();
  expect(handoffFor(chatId)).toMatchObject({
    messageId: initialMessage?.messageId,
    draftDeliveries: DRAFT_DELIVERIES,
  });
});

// Installs main's landing sends in this window for the rest of the file.
it("retries an accepted create's receipt after reload when draft settlement throws and the first confirmation misses main", async () => {
  const ledger = await LandingSendsTestMain.start(null);
  onTestFinished(() => ledger.remove());
  const mainBridge = ledger.openWindow("renderer").landingSends;
  let receiptAttempts = 0;
  let returnRequested = false;
  installDesktopLandingSends({
    ...mainBridge,
    call(request) {
      if (request.kind === "refuse-chat-draft-send") returnRequested = true;
      if (request.kind === "confirm-chat-draft-sends") {
        receiptAttempts += 1;
        if (receiptAttempts === 1)
          throw new Error("synthetic confirmation IPC failure");
      }
      return mainBridge.call(request);
    },
  });
  useNewConversationModalStore.getState().setContent("epic-1", MESSAGE_CONTENT);
  const patch =
    useNewConversationModalStore.getState().draftPatchesByEpicId["epic-1"];
  if (patch === undefined || patch.draftId === null)
    throw new Error("expected the modal draft");
  const { draftId } = patch;
  const source = newChatDraftTakeSource("epic-1", patch);
  if (source === undefined) throw new Error("expected desktop draft custody");
  const surface = "new-agent-test";
  const stages = useStagedSandboxStore.getState();
  stages.stage(surface, SEEDED.target);
  const sendId = handPendingSandboxSend({
    fromSurfaceKey: surface,
    epicId: "epic-1",
    request: { kind: "chat", parentId: null, placement: null },
    content: MESSAGE_CONTENT,
    text: "fix the login bug",
    settings: PICKED_SETTINGS,
    epicConfirmed: true,
    now: Date.now(),
    draftDeliveries: [
      {
        draftId,
        source,
        target: { hostId: TASK_PIN_HOST, accountId: USER_ID },
      },
    ],
  });
  if (sendId === null) throw new Error("expected a durable handoff");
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
  const settle = vi
    .spyOn(landingSendsPort, "settleDesktopChatDraftSend")
    .mockImplementationOnce(() => {
      throw new Error("draft settlement failed");
    });
  onTestFinished(() => settle.mockRestore());
  answerHost(SANDBOX_HOST, CODEX_READY);
  mount();

  await waitForCreateChats(1);
  await waitFor(() => {
    expect(settle).toHaveBeenCalledTimes(1);
  });
  await settleAsyncWork();
  const { chatId, initialMessage } = sentRequest();
  if (initialMessage === undefined || initialMessage === null)
    throw new Error("expected the opening message");
  const { messageId } = initialMessage;
  expect(settle).toHaveBeenCalledWith(
    { hostId: SANDBOX_HOST, epicId: "epic-1", chatId, accountId: USER_ID },
    messageId,
    true,
  );
  expect(createChatCalls()).toHaveLength(1);
  expectRowDelivered(sendId, chatId);
  expectDeliveredLine();
  expect(owedTakes(chatId)).toMatchObject([
    { messageId, returned: false, initialCreate: false },
  ]);
  expect(
    ledger.view().deliveries.filter((entry) => entry.draftId === draftId),
  ).toEqual([]);

  await reloadPendingSandboxStores();
  await reloadHandoffs();
  expectRowDelivered(sendId, chatId);
  expect(handoffFor(chatId)).toMatchObject({
    status: "sending",
    messageId,
    clientActionId: initialMessage.clientActionId,
  });
  expect(owedTakes(chatId)).toHaveLength(1);

  const replica = sandboxReplica(chatId, messageId);
  // The first replica read fails; the take stays owed and is read again.
  replica.read.mockImplementationOnce(() => {
    throw new Error("synthetic replica read failure");
  });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  onTestFinished(
    startHeldChatDraftTakes({
      windowStartedAt: Date.now(),
      clientFor: (hostId) => (hostId === SANDBOX_HOST ? replica.client : null),
    }),
  );
  await waitFor(() => {
    expect(replica.read).toHaveBeenCalledTimes(1);
  });
  expect(owedTakes(chatId)).toHaveLength(1);
  expect(receiptAttempts).toBe(0);
  await vi.advanceTimersByTimeAsync(5_000);
  await waitFor(() => {
    expect(receiptAttempts).toBe(1);
  });
  expect(owedTakes(chatId)).toMatchObject([
    { messageId, returned: false, initialCreate: false },
  ]);
  expect(
    ledger.view().deliveries.filter((entry) => entry.draftId === draftId),
  ).toEqual([]);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(replica.read).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(5_000);
  await waitFor(() => {
    expect(
      ledger.view().deliveries.filter((entry) => entry.draftId === draftId),
    ).toMatchObject([
      {
        draftId,
        deleteTarget: { hostId: TASK_PIN_HOST, accountId: USER_ID },
      },
    ]);
  });
  expect(owedTakes(chatId)).toEqual([]);
  expect(replica.read).toHaveBeenCalledTimes(3);
  mount();
  await settleAsyncWork();
  expect(createChatCalls()).toHaveLength(1);
  expect(settle).toHaveBeenCalledTimes(1);
  expect(receiptAttempts).toBe(2);
  expect(returnRequested).toBe(false);
  expect(
    ledger.view().deliveries.filter((entry) => entry.draftId === draftId),
  ).toHaveLength(1);
  expectDeliveredLine();
});
