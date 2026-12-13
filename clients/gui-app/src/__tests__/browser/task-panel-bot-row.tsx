import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  closeBotSettings,
  useBotSettingsDialogStore,
} from "@/components/task-bots/bot-settings-dialog-store";
import type {
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TaskPanelDrawerContext } from "@/components/task-bots/task-panel/task-panel-drawer-context";
import { BotSettingsDialogMount } from "@/components/task-bots/bot-settings-dialog";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskPanelThreadsTab } from "@/components/task-bots/task-panel/task-panel-threads-tab";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  fixtureTreeSlice,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK PANEL'S BOT ROW, in real Chrome with real mouse and keyboard input.
 *
 * The real `TaskPanelBotsTab` in a phone-width column over five bots, one
 * idle, one working with three agents, one whose last turn failed, and two
 * the task's chat migration names, one still working that could not be checked
 * and one set aside, with the Threads tab over them below, on a host that
 * negotiated
 * `epic.createChat` at the version that shows each row's New thread. The
 * stores a click lands in are the product's own: the task's canvas (a bot
 * opened is a chat tile of its id), the bot settings dialog store and the
 * working-agents-open store.
 *
 * `?drawer=1` draws the tabs as the phone's drawer does
 * (`TaskPanelDrawerContext` set, inside `data-mobile-shell-touch-scope`).
 *
 * `window.__botRowProbe` reads those stores back, `reset` puts them back to
 * the seeded state, and `clickedControls` lists the button each click landed
 * on, so a negative claim can wait for the click to have been delivered.
 */

interface BotRowProbe {
  readonly ready: true;
  /** The chat ids of the bots open as tiles in the task's canvas. */
  readonly openedBotIds: () => ReadonlyArray<string>;
  /** The chat ids of every chat open as a tile in the task's canvas. */
  readonly openedChatIds: () => ReadonlyArray<string>;
  /** The bot whose settings dialog is open, or `null`. */
  readonly settingsOpenFor: () => string | null;
  /** Whether the bot's list of workers, which its workers chip opens, is marked open. */
  readonly agentsOpenFor: (chatId: string) => boolean;
  /** The accessible name of the button each click landed on, oldest first. */
  readonly clickedControls: () => ReadonlyArray<string>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __botRowProbe?: BotRowProbe;
  }
}

const EPIC_ID = "bot-row-epic";
const HOST_ID = "bot-row-host";
const VIEW_TAB_ID = "bot-row-tab";
const IDLE_BOT_ID = "bot-row-idle";
const WORKING_BOT_ID = "bot-row-working";
const FAILED_BOT_ID = "bot-row-failed";
const UNCHECKED_BOT_ID = "bot-row-unchecked";
const SET_ASIDE_BOT_ID = "bot-row-set-aside";
const UNCHECKED_THREAD_ID = "bot-row-thread-unchecked";
const SET_ASIDE_THREAD_ID = "bot-row-thread-set-aside";
const OWNER_ID = "bot-row-owner";
const NOW = Date.now();
/** The signed-in person: a thread row is under Mine only for the person who started it. */
const VIEWER_ID = "bot-row-viewer";
useAuthStore.setState({
  profile: {
    userId: VIEWER_ID,
    userName: "Person",
    email: "person@example.com",
  },
});

/** A bot as its host labels it: it states `bot`, so it is open to a person. */
function botRow(id: string, title: string): TaskChatRow {
  return { ...threadRow(id, title, null), chatKind: "bot" };
}

function threadRow(
  id: string,
  title: string,
  threadOf: string | null,
): TaskChatRow {
  return {
    id,
    title,
    parentId: threadOf,
    threadOf,
    chatKind: null,
    appearance: undefined,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: null,
    starterUserId: threadOf === null ? null : VIEWER_ID,
    pendingMove: false,
  };
}

const BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: botRow(IDLE_BOT_ID, "Release helper"),
    state: { kind: "idle" },
    threads: [],
    archivedThreadIds: [],
  },
  {
    chat: botRow(WORKING_BOT_ID, "Build runner"),
    state: { kind: "working", agents: 3 },
    threads: [],
    archivedThreadIds: [],
  },
  {
    chat: botRow(FAILED_BOT_ID, "Deploy checker"),
    state: { kind: "failed" },
    threads: [],
    archivedThreadIds: [],
  },
  {
    chat: botRow(UNCHECKED_BOT_ID, "Report writer"),
    state: { kind: "working", agents: 1 },
    threads: [
      {
        chat: threadRow(UNCHECKED_THREAD_ID, "Old question", UNCHECKED_BOT_ID),
        botId: UNCHECKED_BOT_ID,
        working: false,
        needsYou: false,
      },
    ],
    archivedThreadIds: [],
  },
  {
    chat: botRow(SET_ASIDE_BOT_ID, "Old helper"),
    state: { kind: "idle" },
    threads: [
      {
        chat: threadRow(
          SET_ASIDE_THREAD_ID,
          "Older question",
          SET_ASIDE_BOT_ID,
        ),
        botId: SET_ASIDE_BOT_ID,
        working: false,
        needsYou: false,
      },
    ],
    archivedThreadIds: [],
  },
];

const clickedControls: string[] = [];
document.addEventListener(
  "click",
  (event) => {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest("button");
    if (control === null) return;
    clickedControls.push(
      control.getAttribute("aria-label") ?? control.textContent,
    );
  },
  { capture: true },
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-bot-row",
  extra: {
    "host.status": () => ({
      ready: true,
      hostVersion: "2.0.0",
      protocolVersion: { major: 1, minor: 2 },
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
      busyBreakdown: null,
      updateOperation: null,
      updateTransaction: null,
      storeFormats: null,
      install: null,
      processMemory: null,
      crossHostMessaging: null,
      sessions: null,
      updatesExternallyManaged: null,
      previousExit: null,
      recordsHub: false,
    }),
  },
});

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Task",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "u",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: encodeBase64(Y.encodeStateVector(new Y.Doc())),
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

function labelledBot(id: string): ChatProjection {
  return chatProjection(id, {
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
  });
}

// Two of the bots, and the set-aside bot's two older threads (no stated
// kind), carry a reason while the task's chats are updated: the status lane's
// result names them unchecked or set aside, on this host.
SESSION.store.setState({
  chats: {
    allIds: [
      IDLE_BOT_ID,
      WORKING_BOT_ID,
      FAILED_BOT_ID,
      UNCHECKED_BOT_ID,
      SET_ASIDE_BOT_ID,
      UNCHECKED_THREAD_ID,
      SET_ASIDE_THREAD_ID,
    ],
    byId: {
      [IDLE_BOT_ID]: labelledBot(IDLE_BOT_ID),
      [WORKING_BOT_ID]: labelledBot(WORKING_BOT_ID),
      [FAILED_BOT_ID]: labelledBot(FAILED_BOT_ID),
      [UNCHECKED_BOT_ID]: chatProjection(UNCHECKED_BOT_ID, {
        hostId: HOST_ID,
        userId: OWNER_ID,
      }),
      [SET_ASIDE_BOT_ID]: chatProjection(SET_ASIDE_BOT_ID, {
        hostId: HOST_ID,
        userId: OWNER_ID,
      }),
      [UNCHECKED_THREAD_ID]: chatProjection(UNCHECKED_THREAD_ID, {
        hostId: HOST_ID,
        userId: OWNER_ID,
        parentId: UNCHECKED_BOT_ID,
        threadOf: UNCHECKED_BOT_ID,
      }),
      [SET_ASIDE_THREAD_ID]: chatProjection(SET_ASIDE_THREAD_ID, {
        hostId: HOST_ID,
        userId: OWNER_ID,
        parentId: SET_ASIDE_BOT_ID,
        threadOf: SET_ASIDE_BOT_ID,
      }),
    },
  },
  chatMigration: {
    generation: "bot-row-generation",
    seq: 1,
    result: {
      runId: 1,
      quiet: false,
      outcome: "done",
      reason: null,
      kindlessAreUpdating: false,
      exemptChatIds: [],
      uncheckedChatIds: [
        { ownerUserId: OWNER_ID, chatId: UNCHECKED_BOT_ID },
        { ownerUserId: OWNER_ID, chatId: UNCHECKED_THREAD_ID },
      ],
      setAsideChatIds: [
        { ownerUserId: OWNER_ID, chatId: SET_ASIDE_BOT_ID },
        { ownerUserId: OWNER_ID, chatId: SET_ASIDE_THREAD_ID },
      ],
      counts: { labelled: 3, unchecked: 1, setAside: 1, waiting: 0 },
    },
    lastFinished: null,
  },
});
useDesktopDialogStore.setState({ reportIssueAvailable: true });

/**
 * `?settings-dialog` also mounts the bot settings dialog the gear opens, on a
 * host that supports the writes it makes and the Memory methods a bot no
 * longer uses.
 */
const WITH_SETTINGS_DIALOG = new URLSearchParams(window.location.search).has(
  "settings-dialog",
);

const SETTINGS_THREAD_ID = "bot-row-idle-thread";
const SETTINGS_WORKER_ID = "bot-row-idle-worker";

// The dialog's Delete bot reads the task's tree: every bot is a root chat, and
// the idle bot has a thread with a worker under it for the confirm to count.
if (WITH_SETTINGS_DIALOG) {
  const titles = new Map<string, string>([
    ...BOTS.map((bot) => [bot.chat.id, bot.chat.title] as const),
    [SETTINGS_THREAD_ID, "Changelog thread"],
    [SETTINGS_WORKER_ID, "Notes worker"],
  ]);
  const entry = (id: string, parentId: string | null) => ({
    id,
    parentId,
    title: titles.get(id) ?? id,
    type: "chat" as const,
    createdAt: NOW,
    updatedAt: NOW,
  });
  SESSION.store.setState((state) => ({
    chats: {
      allIds: [...state.chats.allIds, SETTINGS_THREAD_ID, SETTINGS_WORKER_ID],
      byId: {
        ...state.chats.byId,
        [SETTINGS_THREAD_ID]: chatProjection(SETTINGS_THREAD_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: IDLE_BOT_ID,
          threadOf: IDLE_BOT_ID,
          chatKind: "thread",
        }),
        [SETTINGS_WORKER_ID]: chatProjection(SETTINGS_WORKER_ID, {
          hostId: HOST_ID,
          userId: OWNER_ID,
          parentId: SETTINGS_THREAD_ID,
        }),
      },
    },
    tree: fixtureTreeSlice([
      ...BOTS.map((bot) => entry(bot.chat.id, null)),
      entry(SETTINGS_THREAD_ID, IDLE_BOT_ID),
      entry(SETTINGS_WORKER_ID, SETTINGS_THREAD_ID),
    ]),
    chatRecordListAuthoritative: true,
  }));
}

/** The bot's fresh-thread plus shows from `epic.createChat` 1.6 on. */
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
  ...(WITH_SETTINGS_DIALOG
    ? {
        "epic.setChatMemory": { major: 1, minor: 0 },
        "epic.getChatMemory": { major: 1, minor: 0 },
        "epic.setChatAppearance": { major: 1, minor: 0 },
        "epic.renameChat": { major: 1, minor: 1 },
      }
    : {}),
});
useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
const seededCanvas = useEpicCanvasStore.getState();

const DRAWER =
  new URLSearchParams(window.location.search).get("drawer") === "1";

const BOT_IDS: ReadonlySet<string> = new Set(BOTS.map((bot) => bot.chat.id));

function openedChatIds(): ReadonlyArray<string> {
  const ids: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const ref of Object.values(canvas.tilesByInstanceId)) {
      if (ref !== undefined && ref.type === "chat") ids.push(ref.id);
    }
  }
  return ids;
}

/** A thread the plus opens is a chat tile too, so only the bots' ids count. */
function openedBotIds(): ReadonlyArray<string> {
  return openedChatIds().filter((id) => BOT_IDS.has(id));
}

let agentsOpen: Readonly<Record<string, boolean>> = {};

/** Mirrors the working-agents-open store through its own hook. */
export function AgentsOpenMirror(props: {
  readonly chatId: string;
}): ReactNode {
  const open = useWorkingAgentsOpen(props.chatId);
  useEffect(() => {
    agentsOpen = { ...agentsOpen, [props.chatId]: open };
  }, [open, props.chatId]);
  return null;
}

function buildProbe(): BotRowProbe {
  return {
    ready: true,
    openedBotIds,
    openedChatIds,
    settingsOpenFor: () =>
      useBotSettingsDialogStore.getState().target?.botChatId ?? null,
    agentsOpenFor: (chatId) => agentsOpen[chatId],
    clickedControls: () => [...clickedControls],
    reset: () => {
      useEpicCanvasStore.setState(seededCanvas, true);
      closeBotSettings();
      for (const bot of BOTS) setWorkingAgentsOpen(bot.chat.id, false);
      clickedControls.length = 0;
    },
  };
}

export function BotRowFixture(): ReactNode {
  useEffect(() => {
    window.__botRowProbe = buildProbe();
    return () => {
      window.__botRowProbe = undefined;
    };
  }, []);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <SnapshotLoadingProvider
          value={{ snapshotLoaded: true, snapshotFetchError: null }}
        >
          <TaskPanelDrawerContext value={DRAWER ? () => undefined : null}>
            <div
              className="h-dvh bg-canvas p-4 text-canvas-foreground"
              data-mobile-shell-touch-scope={DRAWER ? "" : undefined}
            >
              <div className="w-80">
                <TaskPanelBotsTab
                  epicId={EPIC_ID}
                  tabId={VIEW_TAB_ID}
                  sessionHostId={HOST_ID}
                  bots={BOTS}
                  frontBotId={null}
                />
              </div>
              <div className="mt-4 w-80">
                <TaskPanelThreadsTab
                  epicId={EPIC_ID}
                  tabId={VIEW_TAB_ID}
                  bots={BOTS}
                />
              </div>
            </div>
          </TaskPanelDrawerContext>
          {WITH_SETTINGS_DIALOG ? (
            <EpicViewTabContext value={VIEW_TAB_ID}>
              <BotSettingsDialogMount epicId={EPIC_ID} />
            </EpicViewTabContext>
          ) : null}
          {BOTS.map((bot) => (
            <AgentsOpenMirror key={bot.chat.id} chatId={bot.chat.id} />
          ))}
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <BotRowFixture />);
