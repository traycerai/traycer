import {
  Suspense,
  use,
  useEffect,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { chatRow } from "@/components/task-bots/chat-rows";
import { revealChatInTaskPanel } from "@/components/task-bots/task-panel/task-panel-reveal";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  createNotificationIndicatorsStore,
  NotificationIndicatorsContext,
} from "@/components/notifications/notification-indicator-context";
import {
  selectCloudNotificationIndicatorProjection,
  type CloudIndicatorRow,
} from "@/stores/notifications/notification-indicator-state";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
  ROW_QUERY_HANDLERS,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

const EPIC_ID = "task-panel-bots-resize-epic";
const HOST_ID = "task-panel-bots-resize-host";
const TAB_ID = "task-panel-bots-resize-tab";
const ARCHIVED_BOT_IDS = Array.from(
  { length: 90 },
  (_, index) => `task-panel-resize-archived-${String(index).padStart(3, "0")}`,
);
const NOW = Date.now();
const LIVE = new URLSearchParams(window.location.search).get("live") === "1";
const LIVE_BOT_IDS = Array.from(
  { length: 120 },
  (_, index) => `task-panel-resize-live-${String(index).padStart(3, "0")}`,
);
const LIVE_TARGET = LIVE_BOT_IDS[40];
const indicators = createNotificationIndicatorsStore({ epics: {}, chats: {} });

interface ResizeFailureProbe {
  setFailed: (failed: boolean) => void;
  renderedFailed: boolean | null;
}

declare global {
  interface Window {
    __botsResizeSuspense?: { suspend: () => void; resume: () => void };
    __botsResizeFailure?: ResizeFailureProbe;
    __botsResizeReveal?: (chatId: string) => void;
  }
}

const SUSPENDED = new Promise<never>(() => {});

function SuspendList(props: { readonly active: boolean }): null {
  if (props.active) use(SUSPENDED);
  return null;
}

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function archivedTitle(index: number): string {
  const number = String(index).padStart(3, "0");
  if (index === 40 || index === 60 || index === 89)
    return `Archived helper ${number} with a naturally wrapping title ${"for the weekly release notes ".repeat(5)}`;
  return `Archived helper ${number}`;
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
SESSION.store.setState({
  chats: {
    allIds: LIVE ? LIVE_BOT_IDS : ARCHIVED_BOT_IDS,
    byId: Object.fromEntries(
      (LIVE ? LIVE_BOT_IDS : ARCHIVED_BOT_IDS).map((id, index) => [
        id,
        chatProjection(id, {
          title: LIVE
            ? `Bot ${String(index).padStart(3, "0")}`
            : archivedTitle(index),
          chatKind: "bot",
          hostId: HOST_ID,
          userId: "task-panel-resize-owner",
          createdAt: NOW - 120_000 + index,
          updatedAt: NOW - 60_000 + index,
          archivedAt: LIVE ? null : NOW - 30_000,
        }),
      ]),
    ),
  },
});
useLeftPanelStore
  .getState()
  .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-bots-resize",
  extra: ROW_QUERY_HANDLERS,
});

function setLiveFailure(failed: boolean): void {
  const id = `agent.stopped:${LIVE_TARGET}:${String(NOW)}`;
  const row: CloudIndicatorRow = {
    entryId: `${HOST_ID}:${id}`,
    originHostId: HOST_ID,
    entry: {
      id,
      updatedAt: NOW,
      readAt: failed ? null : NOW + 1,
      kind: "agent.stopped",
      sourceRef: null,
      severity: "failure",
      outcome: "errored",
      epicId: EPIC_ID,
      chatId: LIVE_TARGET,
      payload: {
        kind: "chat",
        epicId: EPIC_ID,
        chatId: LIVE_TARGET,
        agentName: "Builder",
        taskTitle: "Task",
        outcome: "errored",
      },
    },
  };
  const projection = selectCloudNotificationIndicatorProjection(
    { [row.entryId]: row },
    [EPIC_ID],
    LIVE_BOT_IDS,
  );
  indicators.setState(
    { ...projection.aggregate, byOriginHostId: projection.byOriginHostId },
    true,
  );
}

const liveProbe: ResizeFailureProbe = {
  setFailed: setLiveFailure,
  renderedFailed: null,
};

function LiveBots(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  useLayoutEffect(() => {
    liveProbe.renderedFailed =
      bots.find((bot) => bot.chat.id === LIVE_TARGET)?.state.ownFailed ?? null;
  }, [bots]);
  return (
    <TaskPanelBotsTab
      epicId={EPIC_ID}
      tabId={TAB_ID}
      sessionHostId={HOST_ID}
      bots={bots}
      frontBotId={null}
    />
  );
}

export function TaskPanelBotsResizeFixture(): ReactNode {
  const [suspended, setSuspended] = useState(false);
  useEffect(() => {
    window.__botsResizeSuspense = {
      suspend: () => setSuspended(true),
      resume: () => setSuspended(false),
    };
    if (LIVE) window.__botsResizeFailure = liveProbe;
    window.__botsResizeReveal = (chatId) => {
      const chat = chatRow(SESSION.store.getState().chats.byId, chatId);
      revealChatInTaskPanel(SESSION, TAB_ID, {
        kind: "chat",
        id: chatId,
        hostId: chat?.hostId ?? SESSION.hostId,
        userId: chat?.userId ?? null,
        published: false,
      });
    };
    return () => {
      delete window.__botsResizeSuspense;
      delete window.__botsResizeFailure;
      delete window.__botsResizeReveal;
    };
  }, []);
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <NotificationIndicatorsContext value={indicators}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <TeammateTaskBotsContext value={[]}>
              <EpicViewTabContext value={TAB_ID}>
                <main className="bg-canvas p-4 text-canvas-foreground">
                  <div
                    data-testid="task-panel-bots-scrollport"
                    className="min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
                    style={{ height: 460, overflowY: "auto", width: 320 }}
                  >
                    <Suspense
                      fallback={<div data-testid="suspended-bots">Loading</div>}
                    >
                      <SuspendList active={suspended} />
                      {LIVE ? (
                        <LiveBots />
                      ) : (
                        <TaskPanelBotsTab
                          epicId={EPIC_ID}
                          tabId={TAB_ID}
                          sessionHostId={HOST_ID}
                          bots={[]}
                          frontBotId={null}
                        />
                      )}
                    </Suspense>
                  </div>
                </main>
              </EpicViewTabContext>
            </TeammateTaskBotsContext>
          </SnapshotLoadingProvider>
        </NotificationIndicatorsContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TaskPanelBotsResizeFixture />);
