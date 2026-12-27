import "./chat-tile-evicted-send-stubs";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  act,
  fireEvent,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type {
  ChatQueueState,
  ChatSubscribeServerFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { useInitialChatHandoffDriver } from "@/hooks/chats/use-initial-chat-handoff-driver";
import { plainRestoreTarget } from "@/hooks/chats/test-support/plain-restore-target";
import { NO_FILES } from "@/lib/composer/message-files";
import { advanceLegendListTime } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  installFakeWebLocks,
  nextFakeWebLocksClient,
} from "@/lib/persist/test-support/fake-web-locks";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";
import { createLegacyChatSessionHarness } from "@/stores/chats/__tests__/chat-session-test-support";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import {
  openSentDraft,
  selectSentDraftQueue,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { queueOpeningFollowUp } from "../renderers/chat-tile-opening";
import { installDeliveryFixture } from "./chat-tile-reconnect-delivery-support";
import {
  ADMITTED_SAVED_CREATOR_ACCESS,
  CHAT_ADDRESS,
  FIRST_TEXT,
  SECOND_TEXT,
  TEAM_CREATOR_CHAT_SOURCE,
  hostChatSettings,
  mountOnItsHost,
  openStreamWith,
  putInComposer,
  openStream,
  sendFramesOf,
  snapshotMessages,
  streams,
  textInContent,
  textOnlyDraftOf,
} from "./chat-tile-evicted-send-support";
import {
  HOST_ID,
  MOCK_HOST_BINDING,
  SAVED_CREATOR_USER_ID,
  TEAM_ENVIRONMENT_OWNER_ID,
} from "./chat-tile-evicted-send-mock-state";

type Snapshot = Extract<ChatSubscribeServerFrame, { kind: "snapshot" }>["snapshot"];
type PendingApproval = Snapshot["pendingApprovals"][number];
const approval: PendingApproval = {
  kind: "tool",
  approvalId: "approval-before-opening-follow-up",
  toolName: "edit",
  description: "Apply change",
  input: null,
  planId: null,
  actions: [],
  requestedAt: 2,
  reason: null,
  reviewing: null,
};

// The handoff driver checks the request sender through the runtime directly.
vi.mock("@/lib/host/runtime", async (original) => ({
  ...(await original<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => binding,
}));
vi.mock("@/hooks/auth/use-verified-session", async (original) => ({
  ...(await original<typeof import("@/hooks/auth/use-verified-session")>()),
  useSignInLifetimeWhile: (active: boolean) =>
    active ? SAVED_CREATOR_USER_ID : null,
}));
const binding = {
  ...MOCK_HOST_BINDING,
  auth: {
    ...MOCK_HOST_BINDING.auth,
    chosenSignIn: () => ({ userId: SAVED_CREATOR_USER_ID }),
    signInCurrent: () => true,
  },
};
installDeliveryFixture();
afterEach(() => useInitialChatHandoffStore.getState().resetForTests());

const chat = {
  ...CHAT_ADDRESS,
  userId: SAVED_CREATOR_USER_ID,
  hostId: HOST_ID,
};
const sender = { type: "user" as const, userId: chat.userId };
const first = textOnlyDraftOf("Start a new bot");

function pausedQueue(): ChatQueueState {
  return {
    status: "paused",
    pausedReason: "user",
    items: [
      {
        kind: "prompt",
        queueItemId: "held",
        messageId: "paused-prompt",
        message: {
          kind: "user",
          content: textOnlyDraftOf("Older paused prompt"),
          browserAnnotations: [],
        },
        sender,
        settings: hostChatSettings.current,
        accountContext: { type: "PERSONAL" },
        sentFromHostId: null,
        delivery: "next_turn",
        status: "paused",
        targetTurnId: null,
        steerRequest: null,
        fallbackReason: null,
        createdAt: 1,
        updatedAt: 1,
      },
    ],
  };
}

function enter(text: string, editor: HTMLElement) {
  act(() =>
    useComposerDraftStore
      .getState()
      .replaceDraft(CHAT_ADDRESS, textOnlyDraftOf(text), null),
  );
  fireEvent.keyDown(editor, { key: "Enter" });
}

async function startWithFollowUp(
  queue: ChatQueueState,
  setup: "ordinary" | "connected" | "other window",
) {
  const locks = installFakeWebLocks();
  onTestFinished(() => {
    locks.releaseAll();
    locks.restore();
  });
  const settings = hostChatSettings.current;
  const messageId = "first-bot-message";
  openSentDraft({
    ...chat,
    draftId: "new-bot",
    content: first,
    browserAnnotations: [],
    settings,
    worktreeIntent: null,
    messageId,
    clientActionId: "first-action",
    createdAt: 1,
  });
  const text = textOnlyDraftOf(FIRST_TEXT);
  const content = text;
  expect(
    await queueOpeningFollowUp(
      chat,
      {
        content,
        files: NO_FILES,
        contentText: FIRST_TEXT,
        attachments: [],
        settings,
        deliveryPolicy: "after_turn",
        restore: { content, browserAnnotations: [] },
        restartConfirmed: false,
      },
      false,
    ),
  ).toBe(true);
  await mountOnItsHost(
    ADMITTED_SAVED_CREATOR_ACCESS,
    TEAM_CREATOR_CHAT_SOURCE,
  );
  const stream = streams[0];
  snapshotMessages.push({
    role: "user",
    messageId,
    sender,
    message: { kind: "user", content: first, browserAnnotations: [] },
    timestamp: 2,
    sessionAnchor: null,
  });
  const open = (
    current: ChatQueueState,
    pendingApprovals: readonly PendingApproval[],
  ) =>
    openStreamWith(
      stream,
      {
        queue: current,
        pendingApprovals: [...pendingApprovals],
        messageDelivery: {
          messageId,
          revision: 2,
          worktreeIntent: null,
          state: { phase: "started", turnId: "t", assistantMessageId: "a" },
        },
      },
      ADMITTED_SAVED_CREATOR_ACCESS,
      TEAM_ENVIRONMENT_OWNER_ID,
    );
  act(() => {
    open(queue, []);
    if (setup !== "connected")
      stream.callbacks.onConnectionStatus("reconnecting", null, null, null);
  });
  if (setup === "ordinary") {
    putInComposer(SECOND_TEXT);
    fireEvent.keyDown(screen.getByTestId("composer-editor"), {
      key: "Enter",
    });
  }
  return {
    stream,
    grant: () => open(queue, []),
    open,
    frames: () =>
      sendFramesOf(stream).map((frame) => textInContent(frame.content)),
  };
}

async function dispatchInOtherWindow() {
  nextFakeWebLocksClient();
  const other = createLegacyChatSessionHarness({
    ...chat,
    snapshotHostId: HOST_ID,
  });
  onTestFinished(() => other.handle.dispose());
  const stream = { callbacks: other.callbacks(), sent: other.sent };
  openStream(
    stream,
    ADMITTED_SAVED_CREATOR_ACCESS,
    undefined,
    TEAM_ENVIRONMENT_OWNER_ID,
  );
  const options = {
    handle: other.handle,
    nodeId: chat.chatId,
    draftTarget: plainRestoreTarget(chat.epicId, chat.chatId),
    scope: chat,
    profileUserId: chat.userId,
    getDraftBlobBridgeSupported: () => false,
    supplyFiles: supplyWithNoComputer,
    isQueueEditOpen: () => false,
  };
  renderHook(() => useInitialChatHandoffDriver(options));
  await waitFor(() => expect(sendFramesOf(stream)).toHaveLength(1));
  expect(textInContent(sendFramesOf(stream)[0].content)).toBe(FIRST_TEXT);
  await waitFor(() =>
    expect(
      selectSentDraftQueue(
        useInitialChatHandoffStore.getState(),
        chat,
        chat.chatId,
      ),
    ).toBeNull(),
  );
  nextFakeWebLocksClient();
  return stream;
}

it("sends a later Enter after an unacknowledged opening follow-up expires", async () => {
  const { stream, frames } = await startWithFollowUp(
    pausedQueue(),
    "connected",
  );
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT]));
  const earlier = sendFramesOf(stream)[0];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  enter(SECOND_TEXT, screen.getByTestId("composer-editor"));
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT]));
  expect(sendFramesOf(stream).map((frame) => frame.messageId)).toEqual([
    earlier.messageId,
    expect.any(String),
  ]);
});

it("releases a parked message after approval clears for an unacknowledged opening follow-up", async () => {
  const { open, stream, frames } = await startWithFollowUp(
    pausedQueue(),
    "ordinary",
  );
  await screen.findByText("Sends when reconnected");
  open(pausedQueue(), [approval]);
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT]));
  const first = sendFramesOf(stream)[0];
  await advanceLegendListTime(30_000);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() =>
    expect(
      stream.sent.some((frame) => frame.kind === "approvalDecision"),
    ).toBe(true),
  );
  const approvalFrame = stream.sent.find(
    (frame) => frame.kind === "approvalDecision",
  );
  if (!approvalFrame) throw new Error("expected an approval decision frame");
  act(() => {
    stream.callbacks.onActionAck({
      ...CHAT_ADDRESS,
      kind: "actionAck",
      hasBinaryPayload: false,
      clientActionId: approvalFrame.clientActionId,
      action: "approvalDecision",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    stream.callbacks.onApprovalResolved({
      ...CHAT_ADDRESS,
      kind: "approvalResolved",
      hasBinaryPayload: false,
      approvalId: approval.approvalId,
      decision: { approved: true },
      resolvedAt: 3,
    });
  });
  await waitFor(() => expect(frames()).toEqual([FIRST_TEXT, SECOND_TEXT]));
  expect(sendFramesOf(stream).map((frame) => frame.messageId)).toEqual([
    first.messageId,
    expect.any(String),
  ]);
});

it("holds a later send across an opening follow-up sent by its own session store", async () => {
  const { frames, open, stream } = await startWithFollowUp(
    pausedQueue(),
    "other window",
  );
  const earlier = await dispatchInOtherWindow();
  enter(SECOND_TEXT, screen.getByTestId("composer-editor"));
  await screen.findByText("Sends when reconnected");
  open(pausedQueue(), [approval]);
  expect(frames()).toEqual([]);
  await advanceLegendListTime(30_000);
  fireEvent.click(screen.getByRole("button", { name: "Approve" }));
  await waitFor(() =>
    expect(
      stream.sent.some((frame) => frame.kind === "approvalDecision"),
    ).toBe(true),
  );
  const approvalFrame = stream.sent.find(
    (frame) => frame.kind === "approvalDecision",
  );
  if (!approvalFrame) throw new Error("expected an approval decision frame");
  act(() => {
    stream.callbacks.onActionAck({
      ...CHAT_ADDRESS,
      kind: "actionAck",
      hasBinaryPayload: false,
      clientActionId: approvalFrame.clientActionId,
      action: "approvalDecision",
      status: "accepted",
      reason: null,
      code: null,
      backgroundStopTaskIds: [],
      token: null,
    });
    stream.callbacks.onApprovalResolved({
      ...CHAT_ADDRESS,
      kind: "approvalResolved",
      hasBinaryPayload: false,
      approvalId: approval.approvalId,
      decision: { approved: true },
      resolvedAt: 3,
    });
  });
  const sent = sendFramesOf(earlier)[0];
  expect(textInContent(sent.content)).toBe(FIRST_TEXT);
  expect(sendFramesOf(earlier)).toHaveLength(1);
  await waitFor(() => expect(frames()).toEqual([SECOND_TEXT]));
  expect(sendFramesOf(stream).map((frame) => frame.messageId)).toHaveLength(1);
  expect(sendFramesOf(earlier)).toEqual([sent]);
  expect(screen.getByText("Start a new bot")).toBeTruthy();
});
