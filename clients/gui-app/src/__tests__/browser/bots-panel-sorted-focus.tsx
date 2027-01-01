import { useEffect, type ReactNode } from "react";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import type { SortMode } from "@/lib/epic-sort";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
  ROW_QUERY_HANDLERS,
} from "./chat-tree-fixture-session";
import { createPageQueryClient } from "./page-query-client";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "bots-panel-sorted-focus-epic";
const HOST_ID = "bots-panel-sorted-focus-host";
const TAB_ID = "bots-panel-sorted-focus-tab";
const NOW = Date.now();
const MINUTE = 60_000;

interface SortedFocusProbe {
  readonly setOrdering: (ordering: SortMode) => void;
  readonly setShowWorkers: (show: boolean) => void;
  /** The chat is active now, so it leads its siblings by Last updated. */
  readonly touch: (chatId: string) => void;
  /** Its last activity, in the minutes that part one bot from the next. */
  readonly setMinutesAgo: (chatId: string, minutes: number) => void;
  readonly rename: (chatId: string, title: string) => void;
}

declare global {
  interface Window {
    __sortedFocusProbe?: SortedFocusProbe;
  }
}

function numbered(index: number): string {
  return String(index).padStart(2, "0");
}

/** Older and later in the alphabet as `index` grows, so both sorts agree. */
function chat(
  id: string,
  title: string,
  index: number,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    createdAt: NOW - (index + 60) * MINUTE,
    updatedAt: NOW - (index + 1) * MINUTE,
    ...overrides,
  });
}

/** 40 bots; bot 12, in the middle of a scrolled list, has threads and workers. */
const CHATS: ReadonlyArray<ChatProjection> = [
  ...Array.from({ length: 40 }, (_, index) =>
    chat(`bot-${numbered(index)}`, `Bot ${numbered(index)}`, index, {
      chatKind: "bot",
    }),
  ),
  ...Array.from({ length: 6 }, (_, index) =>
    chat(`thread-${numbered(index)}`, `Thread ${numbered(index)}`, index, {
      chatKind: "thread",
      parentId: "bot-12",
      threadOf: "bot-12",
    }),
  ),
  ...Array.from({ length: 2 }, (_, index) =>
    chat(`worker-${numbered(index)}`, `Worker ${numbered(index)}`, index, {
      chatKind: "agent",
      parentId: "bot-12",
    }),
  ),
];

function makeMeta(): EarlyMetaEpic {
  return {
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
  };
}

const SESSION = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: makeMeta(),
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: CHATS.map(({ id }) => id),
    byId: Object.fromEntries(CHATS.map((record) => [record.id, record])),
  },
});

function change(chatId: string, changed: Partial<ChatProjection>): void {
  SESSION.store.setState(({ chats }) => ({
    chats: {
      ...chats,
      byId: { ...chats.byId, [chatId]: { ...chats.byId[chatId], ...changed } },
    },
  }));
}

useTaskPanelStore.getState().setThreadFilter(TAB_ID, "all");

const probe: SortedFocusProbe = {
  setOrdering: (ordering) =>
    useLeftPanelStore.getState().setBotsOrdering(EPIC_ID, ordering),
  setShowWorkers: (show) =>
    useTaskPanelStore.getState().setShowWorkers(TAB_ID, show),
  touch: (chatId) => change(chatId, { updatedAt: Date.now() }),
  setMinutesAgo: (chatId, minutes) =>
    change(chatId, { updatedAt: NOW - minutes * MINUTE }),
  rename: (chatId, title) => change(chatId, { title }),
};

const queryClient = createPageQueryClient();
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "bots-panel-sorted-focus",
  extra: ROW_QUERY_HANDLERS,
});

function Bots(): ReactNode {
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB_ID}
      sessionHostId={HOST_ID}
      bots={useOpenTaskBots(EPIC_ID)}
      frontBotId={null}
    />
  );
}

export function SortedFocusFixture(): ReactNode {
  useEffect(() => {
    window.__sortedFocusProbe = probe;
    return () => {
      delete window.__sortedFocusProbe;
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
          <TeammateTaskBotsContext value={[]}>
            <EpicViewTabContext value={TAB_ID}>
              <main className="bg-canvas p-4 text-canvas-foreground">
                <div
                  data-testid="bots-scrollport"
                  className="w-full max-w-80 overflow-y-auto px-2 pt-1.5 pb-2"
                  style={{ height: 460 }}
                >
                  <Bots />
                </div>
              </main>
            </EpicViewTabContext>
          </TeammateTaskBotsContext>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <SortedFocusFixture />);
