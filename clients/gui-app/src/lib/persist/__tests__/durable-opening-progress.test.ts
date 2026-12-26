import {
  USER,
  HANDOFFS,
  openWindow,
  openDriverSession,
  handoffFor,
  recordKey,
  stored,
  start,
} from "./durable-undelivered-sends.fixture";

/// <reference types="node" />
import { createElement, type ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatMessageDeliveryState } from "@traycer/protocol/host/agent/gui/message-delivery";
import {
  createEpicRequestSchemaV15,
  type CreateEpicResponseV17,
  type EpicCreateIntentStep,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { UndeliveredSendsTestMain } from "@/lib/persist/__tests__/undelivered-sends-test-main";
import { UNDELIVERED_SEND_TOMBSTONE } from "@traycer-clients/shared/undelivered-sends-operations";
import { nodeUndeliveredSendsFs } from "../../../../../desktop/src/electron-main/desktop-state/undelivered-sends-store";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => ({
    hostClient: { getRequestContextUserId: () => USER },
  }),
}));

const EPIC = "epic-progress";
const HOST = "host-a";
const SCOPE = { hostId: HOST, userId: USER, epicId: EPIC };
const RECORD_ID = `${USER}\x1f${EPIC}`;
const RECORD = recordKey(HANDOFFS, RECORD_ID);
const HANDOFF = handoffFor(EPIC, "progress");
const REQUEST = createEpicRequestSchemaV15.parse({
  epic: {
    id: EPIC,
    title: "Task",
    initialUserPrompt: "fix the login bug",
    ticketCount: 0,
    specCount: 0,
    storyCount: 0,
    reviewCount: 0,
    status: "todo",
    createdAt: 1,
    updatedAt: 1,
    createdBy: USER,
    version: "2.0.0",
  },
  repoIdentifiers: [],
  workspaces: [],
  chat: {
    chatId: HANDOFF.chatId,
    parentId: null,
    hostId: HOST,
    title: "New chat",
    worktreeIntent: null,
    initialMessage: {
      messageId: HANDOFF.messageId,
      clientActionId: HANDOFF.clientActionId,
      content: HANDOFF.content,
      sender: { type: "user", userId: USER },
      settings: HANDOFF.settings,
      accountContext: { type: "PERSONAL" },
    },
  },
});
const TASK = {
  epic: {
    light: REQUEST.epic,
    permission: null,
    repos: [],
    workspaces: [],
    roomInfo: null,
  },
};
const COMMITTED: EpicCreateIntentStep = {
  kind: "chat-committed",
  chatKind: "bot",
  task: TASK,
  permissionState: "verified",
  retry: null,
};
const DELIVERED: EpicCreateIntentStep = {
  kind: "delivered",
  chatKind: "bot",
  turnId: "turn-1",
  assistantMessageId: "assistant-1",
  task: TASK,
};
const STOPPED: EpicCreateIntentStep = {
  kind: "stopped",
  chatKind: "bot",
  reason: "user-stopped",
  message: "Stopped",
  draftRecovery: null,
};

function answer(
  revision: number,
  step: EpicCreateIntentStep,
): CreateEpicResponseV17 {
  return {
    roomInfo: null,
    intent: {
      intentId: "intent-1",
      epicId: EPIC,
      chatId: HANDOFF.chatId,
      messageId: HANDOFF.messageId,
      revision,
      step,
    },
  };
}

/** Sends a new task whose create has no answer yet. */
function sendNewTask(
  handoffs: typeof import("@/stores/epics/initial-chat-handoff-store"),
) {
  expect(
    handoffs.registerInitialChatHandoff({
      ...HANDOFF,
      opensNewTask: true,
      opening: {
        draftId: "draft-1",
        request: REQUEST,
        intent: null,
        committed: false,
      },
    }),
  ).toBe(true);
  const record = (revision: number, step: EpicCreateIntentStep): boolean =>
    handoffs.useInitialChatHandoffStore
      .getState()
      .recordOpeningAnswer(
        SCOPE,
        HANDOFF.clientActionId,
        answer(revision, step),
      );
  return { handoffs, record };
}

async function unansweredOpening(main: UndeliveredSendsTestMain) {
  const { handoffs } = await openWindow(main, "w1");
  return sendNewTask(handoffs);
}

/** A window whose new task's create was answered, and saved as committed. */
async function committedOpening(main: UndeliveredSendsTestMain) {
  const opening = await unansweredOpening(main);
  expect(opening.record(2, COMMITTED)).toBe(true);
  return opening;
}

/** The chat's own view, as its tile mounts it. */
async function openChat(deliveryState: ChatMessageDeliveryState) {
  const driver = await import("@/hooks/chats/use-initial-chat-handoff-driver");
  const restoreTarget =
    await import("@/hooks/chats/test-support/plain-restore-target");
  const epicRegistry = await import("@/lib/registries/epic-session-registry");
  const laneFixture =
    await import("@/stores/epics/open-epic/test-support/lane-session-fixture");
  const openEpicTest =
    await import("@/stores/epics/open-epic/test-support/open-store-for-test");
  const sent: ChatSubscribeClientFrame[] = [];
  const handle = await openDriverSession({
    epicId: EPIC,
    chatId: HANDOFF.chatId,
    hostId: HOST,
    sent,
    deliveryMessageId: HANDOFF.messageId,
    deliveryState,
  });
  const epic = openEpicTest.openStoreForTestAtHost(
    {
      epicId: EPIC,
      userId: USER,
      factories: laneFixture.silentLaneFactories(),
      writeCommand: null,
    },
    HOST,
  );
  const draftTarget = restoreTarget.plainRestoreTarget(EPIC, HANDOFF.chatId);
  const getDraftBlobBridgeSupported = (): boolean => false;
  const isQueueEditOpen = (): boolean => false;
  const view = renderHook(
    () =>
      driver.useInitialChatHandoffDriver({
        handle,
        nodeId: HANDOFF.chatId,
        draftTarget,
        scope: SCOPE,
        profileUserId: USER,
        supplyFiles: supplyWithNoComputer,
        getDraftBlobBridgeSupported,
        isQueueEditOpen,
      }),
    {
      wrapper: (props: { readonly children: ReactNode }) =>
        createElement(
          epicRegistry.EpicSessionContext,
          { value: epic },
          props.children,
        ),
    },
  );
  onTestFinished(() => {
    view.unmount();
    handle.dispose();
    epic.dispose();
  });
  return { sent, epic, close: view.unmount };
}

describe("a new task's progress after its saved commit, on the desktop", () => {
  it("waits only behind a saved commit: the create's own answer is saved with the chat already open", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { record } = await unansweredOpening(main);
    await openChat({ phase: "pending" });
    act(() => {
      expect(record(2, COMMITTED)).toBe(true);
    });
    expect(stored(main, HANDOFFS, RECORD_ID)?.opening).toEqual({
      draftId: "draft-1",
      request: REQUEST,
      intent: { intentId: "intent-1", revision: 2, kind: "chat-committed" },
      committed: true,
    });
  });

  it("stays out of storage while the chat is open, which then ends the record", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { handoffs, record } = await committedOpening(main);
    const store = handoffs.useInitialChatHandoffStore;
    const saved = main.read(RECORD);
    const chat = await openChat({ phase: "pending" });

    act(() => {
      expect(record(3, COMMITTED)).toBe(true);
      expect(record(4, DELIVERED)).toBe(true);
    });
    expect(store.getState().handoffs[RECORD_ID].opening?.intent).toEqual({
      intentId: "intent-1",
      revision: 4,
      kind: "delivered",
    });
    expect(main.read(RECORD)).toBe(saved);

    act(() => {
      expect(
        handoffs.registerInitialChatHandoff(handoffFor("epic-other", "other")),
      ).toBe(true);
    });
    expect(main.read(RECORD)).toBe(saved);

    act(() => {
      chat.epic.store.setState({ snapshotLoaded: true });
    });
    await waitFor(() =>
      expect(store.getState().handoffs).not.toHaveProperty([RECORD_ID]),
    );
    expect(main.read(RECORD)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(chat.sent).toEqual([]);
  });

  it("is saved when the chat's last view closes with the record still there", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { record } = await committedOpening(main);
    const saved = main.read(RECORD);
    const first = await openChat({ phase: "pending" });
    const second = await openChat({ phase: "pending" });
    act(() => {
      expect(record(3, DELIVERED)).toBe(true);
    });

    first.close();
    expect(main.read(RECORD)).toBe(saved);
    second.close();
    expect(stored(main, HANDOFFS, RECORD_ID)?.opening).toEqual({
      draftId: "draft-1",
      request: REQUEST,
      intent: { intentId: "intent-1", revision: 3, kind: "delivered" },
      committed: true,
    });
  });

  it("is saved at once while the chat is not open", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { record } = await committedOpening(main);
    expect(record(3, DELIVERED)).toBe(true);
    expect(stored(main, HANDOFFS, RECORD_ID)).toMatchObject({
      opening: { intent: { revision: 3, kind: "delivered" } },
    });
  });

  it("gives way to an end, which is saved while the chat is open", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { record } = await committedOpening(main);
    await openChat({ phase: "pending" });
    act(() => {
      expect(record(3, COMMITTED)).toBe(true);
      expect(record(4, STOPPED)).toBe(true);
    });
    expect(stored(main, HANDOFFS, RECORD_ID)?.opening).toEqual({
      draftId: "draft-1",
      request: REQUEST,
      intent: { intentId: "intent-1", revision: 4, kind: "stopped" },
      committed: true,
    });
  });

  it("ends the record without another send when the app stops before the chat did", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { record } = await committedOpening(main);
    await openChat({ phase: "pending" });
    act(() => {
      expect(record(3, DELIVERED)).toBe(true);
    });
    await main.close();

    const restarted = await start(main.directory, nodeUndeliveredSendsFs);
    const { handoffs } = await openWindow(restarted, "w1");
    const store = handoffs.useInitialChatHandoffStore;
    expect(store.getState().handoffs[RECORD_ID].opening?.intent).toEqual({
      intentId: "intent-1",
      revision: 2,
      kind: "chat-committed",
    });
    const chat = await openChat({
      phase: "started",
      turnId: "turn-1",
      assistantMessageId: "assistant-1",
    });
    act(() => {
      chat.epic.store.setState({ snapshotLoaded: true });
    });
    await waitFor(() =>
      expect(store.getState().handoffs).not.toHaveProperty([RECORD_ID]),
    );
    expect(restarted.read(RECORD)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(chat.sent).toEqual([]);
  });

  it("ends in both windows when only one of them has the chat open", async () => {
    const main = await start(null, nodeUndeliveredSendsFs);
    const { handoffs, record } = await committedOpening(main);
    const store = handoffs.useInitialChatHandoffStore;
    onTestFinished(handoffs.trackChatView(SCOPE, HANDOFF.chatId));
    const other = await openWindow(main, "w2");
    const otherStore = other.handoffs.useInitialChatHandoffStore;
    expect(record(3, DELIVERED)).toBe(true);
    expect(
      otherStore
        .getState()
        .recordOpeningAnswer(
          SCOPE,
          HANDOFF.clientActionId,
          answer(3, DELIVERED),
        ),
    ).toBe(true);

    expect(store.getState().consume(SCOPE)).toBe(true);
    expect(main.read(RECORD)).toBe(UNDELIVERED_SEND_TOMBSTONE);
    expect(store.getState().handoffs).not.toHaveProperty([RECORD_ID]);
    expect(otherStore.getState().handoffs).not.toHaveProperty([RECORD_ID]);
  });
});

describe("a new task's progress after its saved commit, in the browser", () => {
  it("is saved at once with the chat open, so the held record stays the stored one", async () => {
    localStorage.clear();
    vi.resetModules();
    const { handoffs, record } = sendNewTask(
      await import("@/stores/epics/initial-chat-handoff-store"),
    );
    expect(record(2, COMMITTED)).toBe(true);
    onTestFinished(handoffs.trackChatView(SCOPE, HANDOFF.chatId));

    expect(record(3, DELIVERED)).toBe(true);

    expect(JSON.parse(localStorage.getItem(RECORD) ?? "null")).toMatchObject({
      opening: { intent: { revision: 3, kind: "delivered" } },
    });
    const held =
      handoffs.useInitialChatHandoffStore.getState().handoffs[RECORD_ID];
    expect(handoffs.refreshInitialHandoff(SCOPE, false)).toBe(held);
  });
});
