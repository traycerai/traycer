/**
 * A just-sent task's opening preview belongs to the session controller: one
 * mark, one lifetime. It lives while its handoff does, and ends on the
 * handoff's consumption and when the last tab of the task closes. The task's
 * snapshot, and the first chat's record in it, do not end it. Real controller and registry over a real in-process
 * runtime; only the lane edge is controlled.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  closeTestEpicTab,
  defaultTestEpicSessionEnvironment,
  serveTestLaneEpicTask,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { PICKED_SETTINGS } from "@/lib/sandboxes/__tests__/pending-send-fixtures";
import { useChatTileOpening } from "@/components/epic-canvas/renderers/chat-tile-opening";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  registerInitialChatHandoff,
  selectNewTaskHandoff,
  selectOpeningHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const EPIC_ID = "epic-new-task-opening";
const TAB_ID = "tab-new-task-opening";
const CHAT_ID = "chat-new-task-opening";
const USER_ID = "user-new-task-opening";
const HOST_ID = "host-a";
const SCOPE = { hostId: HOST_ID, userId: USER_ID, epicId: EPIC_ID };
const CHAT = { ...SCOPE, chatId: CHAT_ID };

function opening() {
  return selectNewTaskHandoff(
    useInitialChatHandoffStore.getState(),
    EPIC_ID,
    USER_ID,
  );
}

/** The Send's own registration, which makes the record this window's opening. */
function sendFirstMessage(): void {
  useAuthStore.getState().setSignedIn(
    {
      userId: USER_ID,
      userName: "Opening User",
      email: "opening@example.invalid",
    },
    { userId: USER_ID, username: "Opening User" },
    [],
  );
  expect(
    registerInitialChatHandoff({
      hostId: HOST_ID,
      userId: USER_ID,
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      content: { type: "doc", content: [] },
      settings: PICKED_SETTINGS,
      worktreeIntent: null,
      placement: null,
      opensNewTask: true,
      messageId: "message-new-task-opening",
      clientActionId: "action-new-task-opening",
      createdAt: 1,
    }),
  ).toBe(true);
  expect(opening()?.chatId).toBe(CHAT_ID);
}

/** The task's tab is open and showing, and its session has a loaded snapshot. */
async function openLoadedSession(): Promise<void> {
  mountTestSelectionAuthority({
    hosts: [
      { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
    ],
    readyComputers: ["host-a"],
    pool: "disabled",
  });
  const sessions: LaneSessionDriver[] = [];
  installTestLaneEpicSessions(sessions);
  openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task");
  getEpicSessionController().attachSurface(EPIC_ID, TAB_ID);
  await waitFor(() => expect(sessions).toHaveLength(1));
  act(() => {
    serveTestLaneEpicTask(sessions[0]);
  });
  await waitFor(() =>
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull(),
  );
}

function putChatInSession(): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the session");
  act(() => {
    handle.store.setState({
      chats: {
        allIds: [CHAT_ID],
        byId: {
          [CHAT_ID]: chatProjection(CHAT_ID, { title: "Inspect project" }),
        },
      },
    });
  });
}

function withSession(): ({ children }: { children: ReactNode }) => ReactNode {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error("expected the session");
  return ({ children }) => (
    <EpicSessionContext value={handle}>{children}</EpicSessionContext>
  );
}

describe("a just-sent task's opening preview", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useInitialChatHandoffStore.getState().resetForTests();
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useInitialChatHandoffStore.getState().resetForTests();
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  });

  it("outlives a loaded snapshot, and one that holds the first chat, and ends when the handoff is consumed", async () => {
    sendFirstMessage();
    await openLoadedSession();
    const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
    if (handle === null) throw new Error("expected the session");
    expect(handle.store.getState().snapshotLoaded).toBe(true);
    expect(opening()?.chatId).toBe(CHAT_ID);

    putChatInSession();

    expect(opening()?.chatId).toBe(CHAT_ID);
    expect(
      selectOpeningHandoff(useInitialChatHandoffStore.getState(), CHAT)
        ?.messageId,
    ).toBe("message-new-task-opening");

    act(() => {
      useInitialChatHandoffStore.getState().consume(SCOPE);
    });

    expect(opening()).toBeNull();
    expect(
      selectOpeningHandoff(useInitialChatHandoffStore.getState(), CHAT),
    ).toBeNull();
  });

  it("keeps the chat drawing its first message after the task's snapshot holds the chat, until its records take over", async () => {
    sendFirstMessage();
    await openLoadedSession();
    putChatInSession();

    const view = renderHook(() => useChatTileOpening(CHAT, true));
    expect(view.result.current?.rows.message.messageId).toBe(
      "message-new-task-opening",
    );

    act(() => {
      useInitialChatHandoffStore.getState().consume(SCOPE);
    });

    expect(view.result.current).toBeNull();
  });

  it("lists the chat once, by its record, while its mark outlives the snapshot", async () => {
    sendFirstMessage();
    await openLoadedSession();
    const bots = renderHook(() => useOpenTaskBots(EPIC_ID), {
      wrapper: withSession(),
    });
    expect(bots.result.current.map((bot) => bot.opening)).toEqual([true]);

    putChatInSession();

    expect(opening()?.chatId).toBe(CHAT_ID);
    expect(
      bots.result.current.map((bot) => [bot.chat.id, bot.opening === true]),
    ).toEqual([[CHAT_ID, false]]);
  });

  it("ends when the last tab of the task closes, and a reopened task has none", async () => {
    sendFirstMessage();
    await openLoadedSession();
    expect(opening()?.chatId).toBe(CHAT_ID);

    act(() => {
      closeTestEpicTab(TAB_ID);
    });
    expect(opening()).toBeNull();

    act(() => {
      openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task");
    });
    expect(opening()).toBeNull();
  });
});
