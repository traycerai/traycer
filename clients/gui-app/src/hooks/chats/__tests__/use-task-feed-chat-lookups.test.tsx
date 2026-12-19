import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  useTaskLookups,
  useTaskSurfaceLookups,
} from "@/hooks/chats/use-task-chat-lookups";
import { liveAgentIdsSnapshot } from "@/lib/epic-selectors";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
import {
  __getChatSessionRegistryForTests,
  disposeAllChatSessions,
} from "@/lib/registries/chat-session-registry";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeOpenableNodeRef } from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import {
  useHostNotificationsStore,
  type HostNotificationFeedEntry,
} from "@/stores/notifications/host-notifications-store";
import { NotificationFeedModeContext } from "@/lib/notifications/notification-feed-mode-context";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { cloudRow } from "@/components/layout/tabs/side-strip/__tests__/strip-sections-fixture";
import {
  allAbsent,
  createLookupHost,
  LOOKUP_VIEWER,
  lookupRow,
  openLookupSession,
  signInLookupViewer,
  type LookupHost,
  type LookupReply,
} from "@/lib/chats/__tests__/chat-lookup-fixture";

const EPIC_ID = "epic-lookups";
const OTHER_EPIC_ID = "epic-elsewhere";
const TAB_ID = "tab-feed-lookups";

let session: OpenedStoreForTest;
let host: LookupHost;

function wrapper({ children }: { readonly children: ReactNode }) {
  return (
    <QueryClientProvider client={host.queryClient}>
      <EpicSessionHostClientContext.Provider value={host.transport.client}>
        <EpicSessionContext.Provider value={session}>
          {children}
        </EpicSessionContext.Provider>
      </EpicSessionHostClientContext.Provider>
    </QueryClientProvider>
  );
}

function cloudWrapper({ children }: { readonly children: ReactNode }) {
  return wrapper({
    children: (
      <NotificationFeedModeContext.Provider value="cloud">
        {children}
      </NotificationFeedModeContext.Provider>
    ),
  });
}

function mountLookups() {
  return renderHook(
    () => {
      useTaskSurfaceLookups(TAB_ID);
      useTaskLookups(session.store);
    },
    { wrapper },
  );
}

/** Answers each id with an archived row of the viewer's. */
function serveArchived(): void {
  host.answer = (ids): LookupReply => ({
    kind: "rows",
    chats: ids.map((id) => lookupRow(id, { archived: true, archivedAt: 5 })),
    absent: [],
    notChat: [],
  });
}

/** The agent activity names, in each task, its agents that are working. */
function setWorking(byEpic: Readonly<Record<string, readonly string[]>>) {
  act(() => {
    __setAgentActivityStateForTests(
      Object.fromEntries(
        Object.entries(byEpic).map(([epicId, working]) => [
          epicId,
          { working: [...working], turn: [] },
        ]),
      ),
      "local",
      null,
    );
  });
}

/** A warm chat session of `chatId` in `epicId`, as a mounted tile holds one. */
function warmChat(epicId: string, chatId: string): void {
  act(() => {
    __getChatSessionRegistryForTests().acquire(
      { epicId, chatId, hostId: "host-a", scopeKey: "feed-lookups" },
      () =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: "host-a",
          epicId,
          chatId,
          userId: null,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        }),
    );
  });
}

/** An approval prompt `chatId` of `epicId` raised, still unanswered. */
function promptEntry(
  id: string,
  epicId: string,
  chatId: string,
  readAt: number | null,
): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt,
    kind: "approval.requested",
    sourceRef: id,
    severity: "needs_action",
    outcome: null,
    resolvedAt: null,
    epicId,
    chatId,
    payload: {
      kind: "approval",
      epicId,
      chatId,
      chatTitle: "A chat",
      taskTitle: "A task",
      approvalId: id,
    },
  };
}

/** A chat's stopped notification, with no prompt in it. */
function stoppedEntry(
  id: string,
  epicId: string,
  chatId: string,
  readAt: number | null,
): HostNotificationFeedEntry {
  return {
    id,
    updatedAt: 10,
    readAt,
    kind: "agent.stopped",
    sourceRef: id,
    severity: "info",
    outcome: "completed",
    epicId,
    chatId,
    payload: {
      kind: "chat",
      epicId,
      chatId,
      agentName: "An agent",
      taskTitle: "A task",
      outcome: "completed",
    },
  };
}

function setNotifications(entries: readonly HostNotificationFeedEntry[]): void {
  act(() => {
    useHostNotificationsStore.getState().applySnapshot({
      attention: { entries: [...entries], nextCursor: null },
      recent: { entries: [...entries], nextCursor: null },
      summary: { unreadCount: entries.length, attentionCount: 0 },
    });
  });
}

/** A chat tile of the tab: a read the feeds do not decide, which shows when the pump has run. */
function openControlTile(chatId: string): void {
  act(() => {
    useEpicCanvasStore.getState().openTileInTab(
      TAB_ID,
      makeOpenableNodeRef({
        id: chatId,
        instanceId: `inst-${chatId}`,
        type: "chat",
        name: "A tile",
        hostId: "host-1",
      }),
    );
  });
}

function heldIds(): readonly string[] {
  return [...session.store.getState().chats.allIds].sort();
}

beforeEach(() => {
  signInLookupViewer(LOOKUP_VIEWER);
  session = openLookupSession();
  session.store.setState({ chatRecordListAuthoritative: true });
  host = createLookupHost(13, LOOKUP_VIEWER);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useEpicCanvasStore.getState().openEpicTabWithId(TAB_ID, EPIC_ID, "Task");
  __resetAgentActivityStoreForTests();
  useAppLocalNotificationsStore.getState().resetForTests();
});

afterEach(() => {
  cleanup();
  disposeAllChatSessions();
  __resetAgentActivityStoreForTests();
  useAppLocalNotificationsStore.getState().resetForTests();
  useCloudNotificationsStore.getState().reset();
  setNotifications([]);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  session.dispose();
  host.queryClient.clear();
  resetNegotiatedManifests();
  useAuthStore.getState().setSignedOut();
});

describe("the chats a task's feeds name", () => {
  it("reads an archived agent the activity names once, and counts it among the task's live agents once held", async () => {
    serveArchived();
    setWorking({ [EPIC_ID]: ["x"] });

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["x"]);
    });
    expect(host.requests).toEqual([["x"]]);
    expect(liveAgentIdsSnapshot(session)?.has("x")).toBe(true);
  });

  it("reads a chat with a warm session in this window, and none of another task's", async () => {
    serveArchived();
    warmChat(EPIC_ID, "warm-chat");
    warmChat(OTHER_EPIC_ID, "other-warm-chat");

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["warm-chat"]);
    });
    expect(host.requests).toEqual([["warm-chat"]]);
  });

  it("reads the chat of an unanswered prompt, read or not, and of an unread notification", async () => {
    serveArchived();
    setNotifications([
      promptEntry("prompt-1", EPIC_ID, "w", 5),
      stoppedEntry("stopped-y", EPIC_ID, "y", null),
    ]);

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["w", "y"]);
    });
    expect(host.requests).toEqual([["w", "y"]]);
  });

  it("reads nothing for a read notification that asks nothing, a terminal's notification, or another task's", async () => {
    serveArchived();
    setNotifications([
      stoppedEntry("stopped-z", EPIC_ID, "z", 5),
      stoppedEntry("stopped-o", OTHER_EPIC_ID, "o", null),
      stoppedEntry("stopped-control", EPIC_ID, "control", null),
    ]);
    act(() => {
      useAppLocalNotificationsStore.getState().activateIdentity("user-a");
      useAppLocalNotificationsStore.getState().upsert({
        id: "terminal.closed:terminal-instance",
        updatedAt: 10,
        readAt: null,
        kind: "terminal.closed",
        sourceRef: "terminal-instance",
        payload: {
          kind: "terminal",
          epicId: EPIC_ID,
          terminalId: "terminal-tile-1",
          tabId: "view-tab-1",
          paneId: "pane-1",
          tileInstanceId: "terminal-instance",
        },
        message: "A terminal closed",
        detail: null,
      });
    });

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["control"]);
    });
    expect(host.requests).toEqual([["control"]]);
  });

  it("reads an id once when the activity, a warm session, a notification and a second tab name it", async () => {
    serveArchived();
    setWorking({ [EPIC_ID]: ["x"] });
    warmChat(EPIC_ID, "x");
    setNotifications([stoppedEntry("stopped-x", EPIC_ID, "x", null)]);
    useEpicCanvasStore
      .getState()
      .openEpicTabWithId("tab-second", EPIC_ID, "Task");

    mountLookups();
    renderHook(() => useTaskLookups(session.store), { wrapper });

    await waitFor(() => {
      expect(heldIds()).toEqual(["x"]);
    });
    expect(host.requests).toEqual([["x"]]);
  });
});

describe("a notification whose payload this build cannot read", () => {
  it("reads the chat an unread host notification names on its own entry", async () => {
    serveArchived();
    setNotifications([
      {
        ...stoppedEntry("stopped-x", EPIC_ID, "x", null),
        payload: {
          kind: "future_shape",
          epicId: EPIC_ID,
          chatId: "x",
          outcome: "errored",
        },
      },
    ]);

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["x"]);
    });
    expect(host.requests).toEqual([["x"]]);
  });

  it("reads the chat an unread cloud notification names on its own entry", async () => {
    serveArchived();
    const row = cloudRow({
      entryId: "x",
      at: 10,
      epicId: EPIC_ID,
      entry: { kind: "agent.stopped", failed: false },
    });
    act(() => {
      useCloudNotificationsStore.getState().applySnapshot({
        rows: [
          {
            ...row,
            entry: {
              ...row.entry,
              payload: {
                kind: "future_shape",
                epicId: EPIC_ID,
                chatId: "chat-x",
                outcome: "errored",
              },
            },
          },
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 0 },
        version: 1,
      });
    });

    renderHook(() => useTaskLookups(session.store), { wrapper: cloudWrapper });

    await waitFor(() => {
      expect(heldIds()).toEqual(["chat-x"]);
    });
    expect(host.requests).toEqual([["chat-x"]]);
  });
});

describe("a feed that names an id the task has settled", () => {
  it("does not read an id answered absent again, and keeps it out of the lists built from held chats", async () => {
    host.answer = allAbsent;
    setWorking({ [EPIC_ID]: ["x"] });
    mountLookups();
    await waitFor(() => {
      expect(session.store.getState().absentIds.has("x")).toBe(true);
    });

    setWorking({ [EPIC_ID]: ["x", "more"] });
    await waitFor(() => {
      expect(host.requests).toEqual([["x"], ["more"]]);
    });

    expect(heldIds()).toEqual([]);
    expect(liveAgentIdsSnapshot(session)?.has("x")).toBe(false);
  });

  it("sends nothing extra when the feed stops naming an id while its read is out", async () => {
    const release: Array<(reply: LookupReply) => void> = [];
    host.answer = () =>
      new Promise<LookupReply>((resolve) => {
        release.push(resolve);
      });
    setWorking({ [EPIC_ID]: ["x"] });
    mountLookups();
    await waitFor(() => {
      expect(release).toHaveLength(1);
    });

    setWorking({ [EPIC_ID]: [] });
    release[0](allAbsent(["x"]));

    await waitFor(() => {
      expect(session.store.getState().absentIds.has("x")).toBe(true);
    });
    expect(host.requests).toEqual([["x"]]);
  });
});

describe("the feed reads are fenced to the task and its list", () => {
  it("reads nothing for another task's activity", async () => {
    serveArchived();
    setWorking({ [OTHER_EPIC_ID]: ["o"], [EPIC_ID]: ["x"] });

    mountLookups();

    await waitFor(() => {
      expect(heldIds()).toEqual(["x"]);
    });
    expect(host.requests).toEqual([["x"]]);
  });

  it("reads nothing while every chat is listed, and reads the feeds once only unarchived chats are", async () => {
    serveArchived();
    session.store.setState({ chatListCoverage: "whole" });
    setWorking({ [EPIC_ID]: ["x"] });
    warmChat(EPIC_ID, "warm-chat");
    mountLookups();
    expect(host.requests).toEqual([]);

    act(() => {
      session.store.setState({ chatListCoverage: "unarchived" });
    });

    await waitFor(() => {
      expect(host.requests).toEqual([["warm-chat", "x"]]);
    });
  });

  it("reads nothing before the task's list has first answered, and reads once it has", async () => {
    serveArchived();
    session.store.setState({ chatRecordListAuthoritative: false });
    openControlTile("tile-chat");
    setWorking({ [EPIC_ID]: ["x"] });

    mountLookups();
    await waitFor(() => {
      expect(host.requests).toEqual([["tile-chat"]]);
    });
    act(() => {
      session.store.setState({ chatRecordListAuthoritative: true });
    });

    await waitFor(() => {
      expect(host.requests).toEqual([["tile-chat"], ["x"]]);
    });
  });
});
