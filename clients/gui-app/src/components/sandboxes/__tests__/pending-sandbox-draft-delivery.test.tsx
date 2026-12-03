import {
  SEEDED,
  SEND_ID,
  SANDBOX_HOST,
  SANDBOX_ID,
  TASK_PIN_HOST,
  CODEX_READY,
  seed,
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
import { usePendingSandboxSendStore } from "@/stores/sandboxes/pending-sandbox-send-store";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { captureComposerDraftDeliveries } from "@/lib/drafts/draft-mirror-coordinator";
import {
  MESSAGE_CONTENT,
  PICKED_SETTINGS,
} from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { createMessageSessionHarness } from "./message-session-harness";

it("keeps the modal draft through sandbox creation and a refused fallback, then retires it on delivery", async () => {
  const ledger = await LandingSendsTestMain.start(null);
  onTestFinished(() => ledger.remove());
  installDesktopLandingSends(ledger.openWindow("renderer").landingSends);
  const draftId = "new-agent-unsent";
  const userId = "user-1";
  seed({
    ...SEEDED,
    send: {
      draftDeliveries: [
        { draftId, target: { hostId: TASK_PIN_HOST, accountId: userId } },
      ],
    },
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
  await act(async () => {
    create.resolve({ chatId, initialTurnStarted: false });
    await create.promise;
  });
  await waitFor(() => {
    expect(
      usePendingSandboxSendStore.getState().sends[SEND_ID]?.delivery,
    ).toMatchObject({ hostId: SANDBOX_HOST, sandboxId: SANDBOX_ID });
  });
  expect(ledger.store.retiredState(draftId)).toBe("live");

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
  act(() => session.rejectSend(first.clientActionId, "Retry the message"));
  const address = { epicId, chatId };
  await waitFor(() =>
    expect(readComposerDraftSnapshot(address).content).toEqual(MESSAGE_CONTENT),
  );
  expect(ledger.store.retiredState(draftId)).toBe("live");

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
  expect(ledger.store.retiredState(draftId)).toBe("retired");
});
