import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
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
SESSION.store.setState({
  chats: {
    allIds: ARCHIVED_BOT_IDS,
    byId: Object.fromEntries(
      ARCHIVED_BOT_IDS.map((id, index) => [
        id,
        chatProjection(id, {
          title:
            index === 40 || index === 60 || index === 89
              ? `Archived helper ${String(index).padStart(3, "0")} with a naturally wrapping title ${"for the weekly release notes ".repeat(5)}`
              : `Archived helper ${String(index).padStart(3, "0")}`,
          chatKind: "bot",
          hostId: HOST_ID,
          userId: "task-panel-resize-owner",
          createdAt: NOW - 120_000 + index,
          updatedAt: NOW - 60_000 + index,
          archivedAt: NOW - 30_000,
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

export function TaskPanelBotsResizeFixture(): ReactNode {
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
            <main className="bg-canvas p-4 text-canvas-foreground">
              <div
                data-testid="task-panel-bots-scrollport"
                className="min-h-0 overflow-y-auto px-2 pt-1.5 pb-2"
                style={{ height: 460, overflowY: "auto", width: 320 }}
              >
                <TaskPanelBotsTab
                  epicId={EPIC_ID}
                  tabId={TAB_ID}
                  sessionHostId={HOST_ID}
                  bots={[]}
                  frontBotId={null}
                />
              </div>
            </main>
          </TeammateTaskBotsContext>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TaskPanelBotsResizeFixture />);
