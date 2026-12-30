/**
 * The rig of the `start-thread*.test.ts` suites: a fresh module graph of the
 * app with one task open on one host, a fresh fake IndexedDB for the chat
 * drafts, and the helpers that read the draft tabs a press opens.
 */
import "fake-indexeddb/auto";
import { hostRowsRef, mockChatDraftStoreCreate } from "./start-thread-stubs";
import { IDBFactory } from "fake-indexeddb";
import { afterEach, beforeEach, vi } from "vitest";
import { cleanup } from "@testing-library/react";
import type {
  ChatRecordSummaryV110,
  ChatRecordWatermark,
  CompatibleChatRecordSummary,
} from "@traycer/protocol/host/epic/chat-records";
import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import type { ChatDraftTileRef } from "@/stores/epics/canvas/types";
import type {
  SideConversation,
  ThreadFork,
} from "@/lib/bots-in-tasks/start-thread";
import {
  BASE_COMPUTER_METHODS,
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";

export const TASK_ID = "task-start-thread";
export const BOT_ID = "bot-start-thread";
export const THREAD_ID = "thread-start-thread";
export const OWNER_ID = "viewer-start-thread";
/** A computer other than the one the task's session is served by. */
export const OTHER_HOST_ID = "other-host";

export function chatRow(
  chatId: string,
  overrides: Partial<
    ChatRecordSummaryV110 & { readonly ownerEpoch: ChatRecordWatermark }
  >,
  hostId: string,
): ChatRecordSummaryV110 & { readonly ownerEpoch: ChatRecordWatermark } {
  return {
    chatId,
    ownerUserId: OWNER_ID,
    originHostId: hostId,
    title: "",
    isTitleEditedByUser: false,
    parentChatId: null,
    createdAt: 1,
    updatedAt: 2,
    archived: false,
    archivedAt: null,
    runSettingsSummary: "claude",
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    pendingMove: false,
    publicId: null,
    chatKind: "bot",
    ownerEpoch: 0,
    ...overrides,
  };
}

/** A draft tab as the canvas holds it, and the pane it sits in. */
export interface DraftTab {
  readonly ref: ChatDraftTileRef;
  readonly pane: "bots" | "other";
}

export interface App {
  readonly tabId: string;
  /** The open task's session, for a hook that reads it from context. */
  readonly epic: OpenEpicStoreHandle;
  /** The host's id for the task's own computer. */
  readonly taskHostId: string;
  /** The task's own computer shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOnTaskHost: () => void;
  /** `hostId` shakes hands as a Traycer that labels no chats. */
  readonly runOlderTraycerOn: (hostId: string) => void;
  /** `hostId` shakes hands with `epic.createChat` at `1.minor`. */
  readonly negotiateCreateChat: (hostId: string, minor: number) => void;
  /** The task's status lane names the bot as one that could not be checked. */
  readonly nameBotUnchecked: () => void;
  readonly createTaskBot: () => void;
  readonly startFreshThread: () => void;
  /** The person branches a thread from the bot's message with `text`. */
  readonly startThreadFrom: (messageId: string, text: string) => void;
  /** The person forks a sibling thread of the bot. */
  readonly startForkedThread: (fork: ThreadFork) => void;
  /** Where a `/btw` asked in `chatId`, shown on `hostId`, goes. */
  readonly sideConversationOf: (
    chatId: string,
    hostId: string,
  ) => SideConversation;
  /** The same for a chat whose own session names the team `env_team`. */
  readonly teamSideConversationOf: (
    chatId: string,
    hostId: string,
  ) => SideConversation;
  /** The same for a chat whose own session has named no owner yet. */
  readonly loadingSideConversationOf: (
    chatId: string,
    hostId: string,
  ) => SideConversation;
  /**
   * The account's hosts and the computer that serves, as the rule reads them.
   * `ready` hosts have a live lease; the others have none.
   */
  readonly listHosts: (
    hosts: ReadonlyArray<HostScopeOption>,
    serving: string | null,
    ready: ReadonlyArray<string>,
  ) => Promise<void>;
  readonly putRows: (
    rows: ReadonlyArray<
      (hostId: string) => ChatRecordSummaryV110 | CompatibleChatRecordSummary
    >,
  ) => void;
  /** The app shows a chat it just made, before the task's list has it. */
  readonly standIn: (chatId: string, threadOf: string | null) => void;
  /** Every chat the task's store shows. */
  readonly taskChatIds: () => string[];
  /** Every draft tab in the task's canvas, in the order the panes hold them. */
  readonly draftTabs: () => DraftTab[];
  /** The instance id of the tab the task's focused pane shows. */
  readonly focusedInstanceId: () => string | null;
  /** Whether any tab of the task's canvas is a chat. */
  readonly hasChatTab: () => boolean;
  /** The stored draft a tab's id names, or `undefined` once it is gone. */
  readonly storedDraft: (id: string) => Promise<ChatDraft | undefined>;
  /** Waits until the task's canvas holds `count` draft tabs. */
  readonly draftTabsOpen: (count: number) => Promise<DraftTab[]>;
  readonly dispose: () => void;
}

async function bootApp(): Promise<App> {
  vi.resetModules();
  globalThis.indexedDB = new IDBFactory();
  mockChatDraftStoreCreate();
  // Alone first: its imports reach back into the stores below, and a
  // concurrent first load of that cycle never settles.
  const startThread = await import("@/lib/bots-in-tasks/start-thread");
  const [
    manifests,
    { useEpicCanvasStore },
    { collectPanes, findPaneByRole },
    epicRegistry,
    { newEmptyEpicSession },
    { useAuthStore },
    { readChatDraft },
  ] = await Promise.all([
    import("@traycer-clients/shared/host-transport/negotiated-manifest-registry"),
    import("@/stores/epics/canvas/store"),
    import("@/stores/epics/canvas/tile-tree"),
    import("@/lib/registries/epic-session-registry"),
    import("@/stores/epics/open-epic/test-support/empty-epic-session"),
    import("@/stores/auth/auth-store"),
    import("@/stores/task-bots/chat-draft-store"),
  ]);

  const hostId = "test-host";
  for (const negotiatedHostId of [hostId, OTHER_HOST_ID]) {
    manifests.recordNegotiatedHostManifest(negotiatedHostId, {
      "epic.createChat": { major: 1, minor: 8, supportedMajors: [1] },
      "epic.setChatArchived": { major: 1, minor: 1, supportedMajors: [1] },
    });
  }
  useAuthStore
    .getState()
    .setSignedIn(
      { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
      { userId: OWNER_ID, username: OWNER_ID },
      [],
    );

  const epic = newEmptyEpicSession(TASK_ID, hostId).handle;
  const canvas = useEpicCanvasStore.getState();
  const tabId =
    canvas.resolveTabIdForEpic(TASK_ID) ?? canvas.openEpicTab(TASK_ID, "Task");

  const older = (olderHostId: string): void => {
    manifests.recordNegotiatedHostManifest(
      olderHostId,
      manifestOf(BASE_COMPUTER_METHODS, {
        "epic.createChat": { major: 1, minor: 6 },
      }),
    );
  };
  const listHosts = async (
    hosts: ReadonlyArray<HostScopeOption>,
    serving: string | null,
    ready: ReadonlyArray<string>,
  ): Promise<void> => {
    hostRowsRef.value = hosts;
    const { mountTestSelectionAuthority } =
      await import("@/lib/host/test-support/selection-authority-fixture");
    // The serving computer is the first one listed that has a live session.
    const listed = [
      ...hosts.filter(({ hostId }) => hostId === serving),
      ...hosts.filter(({ hostId }) => hostId !== serving),
    ];
    const first = ready.find((id) => id === serving) ?? ready[0];
    const authority = mountTestSelectionAuthority({
      accountId: OWNER_ID,
      hosts: listed.map(({ hostId }): HostFleetEntry => ({
        hostId,
        kind: "remote",
        teamOwned: false,
        route: "relay",
      })),
      readyComputers: ready.length === 0 ? [] : [first],
    });
    // The first session serves; later ones join without taking over.
    for (const id of ready) if (id !== first) authority.connectComputer(id);
  };
  // The task's own computer is listed, ready and serving unless a case says otherwise.
  await listHosts(
    [hostScopeOptionFixture({ hostId, isLocalMachine: false })],
    hostId,
    [hostId],
  );
  const draftTabs = (): DraftTab[] => {
    const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    if (tabCanvas === undefined) return [];
    const botsPane = findPaneByRole(tabCanvas.root, "bots");
    return collectPanes(tabCanvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const ref = tabCanvas.tilesByInstanceId[instanceId];
        return ref !== undefined && ref.type === "chat-draft"
          ? [
              {
                ref,
                pane:
                  pane.id === botsPane?.id
                    ? ("bots" as const)
                    : ("other" as const),
              },
            ]
          : [];
      }),
    );
  };

  return {
    tabId,
    epic,
    taskHostId: hostId,
    runOlderTraycerOnTaskHost: () => {
      older(hostId);
    },
    runOlderTraycerOn: older,
    negotiateCreateChat: (negotiatedHostId, minor) => {
      manifests.recordNegotiatedHostManifest(
        negotiatedHostId,
        manifestOf(BRANCH_COMPUTER_METHODS, {
          "epic.createChat": { major: 1, minor },
        }),
      );
    },
    nameBotUnchecked: () => {
      epic.store.setState({
        chatMigration: {
          generation: "generation-1",
          seq: 1,
          result: {
            runId: 1,
            quiet: false,
            outcome: "done",
            reason: null,
            kindlessAreUpdating: false,
            chatCreateReadiness: "ready",
            uncheckedChatIds: [
              { ownerUserId: OWNER_ID, chatId: BOT_ID, reason: "no-evidence" },
            ],
            setAsideChatIds: [],
            counts: { labelled: 0, unchecked: 1, setAside: 0, waiting: 0 },
          },
          lastFinished: null,
        },
      });
    },
    createTaskBot: () => {
      startThread.createTaskBot(TASK_ID);
    },
    startFreshThread: () => {
      startThread.startFreshThread(TASK_ID, BOT_ID);
    },
    startThreadFrom: (messageId, text) => {
      startThread.createBotThread(TASK_ID, BOT_ID, {
        messageId,
        at: 1_000,
        text,
        from: "bot",
      });
    },
    startForkedThread: (fork) => {
      startThread.createForkedBotThread(TASK_ID, BOT_ID, {
        fork,
        startMessage: null,
      });
    },
    sideConversationOf: (chatId, chatHostId) =>
      startThread.sideConversationOf(TASK_ID, chatId, chatHostId, OWNER_ID),
    teamSideConversationOf: (chatId, chatHostId) =>
      startThread.sideConversationOf(TASK_ID, chatId, chatHostId, "env_team"),
    loadingSideConversationOf: (chatId, chatHostId) =>
      startThread.sideConversationOf(TASK_ID, chatId, chatHostId, null),
    listHosts,
    putRows: (rows) => {
      const state = epic.store.getState();
      state.applyChatRecords(
        rows.map((row) => ({ ownerEpoch: 0, ...row(hostId) })),
        state.peekChatIngestSeq(),
      );
    },
    standIn: (chatId, threadOf) => {
      epic.store.getState().beginPendingChatCreation({
        chatId,
        hostId,
        parentChatId: threadOf,
        title: "",
        ownerUserId: OWNER_ID,
        thread:
          threadOf === null
            ? undefined
            : { botChatId: threadOf, anchorMessageId: null, anchorAt: null },
      });
    },
    taskChatIds: () => epic.store.getState().chats.allIds.slice(),
    draftTabs,
    focusedInstanceId: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      if (tabCanvas === undefined || tabCanvas.root === null) return null;
      const pane = collectPanes(tabCanvas.root).find(
        (candidate) => candidate.id === tabCanvas.activePaneId,
      );
      return pane?.activeTabId ?? null;
    },
    hasChatTab: () => {
      const tabCanvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
      return (
        tabCanvas !== undefined &&
        Object.values(tabCanvas.tilesByInstanceId).some(
          (ref) => ref?.type === "chat",
        )
      );
    },
    storedDraft: (id) => readChatDraft(OWNER_ID, id),
    draftTabsOpen: (count) => {
      const current = draftTabs();
      if (current.length === count) return Promise.resolve(current);
      return new Promise<DraftTab[]>((resolve) => {
        const unsubscribe = useEpicCanvasStore.subscribe(() => {
          const updated = draftTabs();
          if (updated.length !== count) return;
          unsubscribe();
          resolve(updated);
        });
      });
    },
    dispose: () => {
      epicRegistry.__getOpenEpicRegistryForTests().disposeAll();
      manifests.resetNegotiatedManifests();
      hostRowsRef.value = [];
    },
  };
}

const booted: App[] = [];

export async function boot(): Promise<App> {
  const app = await bootApp();
  booted.push(app);
  return app;
}

/** Each booted app taken down after its case. */
export function installStartThreadLifecycle(): void {
  beforeEach(() => {
    vi.useRealTimers();
  });

  afterEach(() => {
    cleanup();
    for (const app of booted.splice(0)) app.dispose();
    localStorage.clear();
  });
}
