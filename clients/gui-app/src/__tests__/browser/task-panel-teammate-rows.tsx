import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import type {
  TaskBotSummary,
  TaskChatRow,
} from "@/components/task-bots/task-panel/task-bots-model";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import { TaskPanelThreadsTab } from "@/components/task-bots/task-panel/task-panel-threads-tab";
import { teammateTaskBots } from "@/components/task-bots/task-panel/teammate-task-chats";
import { TeammateTaskBotsContext } from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  CHAT_ARCHIVE_VISIBILITY,
  useLeftPanelStore,
} from "@/stores/epics/left-panel-store";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A TEAMMATE'S BOT AND THREAD IN THE TASK PANEL, in real Chrome.
 *
 * The real `TaskPanelBotsTab` and `TaskPanelThreadsTab` in a phone-width
 * column, over one bot of the viewer's own and the rows a task's
 * `epic.listCloudChats` answer holds for a teammate: a bot and a thread of it,
 * each stating its kind. The teammate list is the product's own model
 * (`teammateTaskBots`) over those rows, given to the tabs by the context the
 * panel gives them.
 *
 * `window.__teammateRowsProbe` only says the page is ready.
 */

interface TeammateRowsProbe {
  readonly ready: true;
}

declare global {
  interface Window {
    __teammateRowsProbe?: TeammateRowsProbe;
  }
}

const EPIC_ID = "teammate-rows-epic";
const HOST_ID = "teammate-rows-host";
const VIEW_TAB_ID = "teammate-rows-tab";
const OWN_BOT_ID = "teammate-rows-own-bot";
const THEIR_BOT_ID = "teammate-rows-their-bot";
const THEIR_THREAD_ID = "teammate-rows-their-thread";
const OWN_ARCHIVED_THREAD_ID = "teammate-rows-archived-thread";
const NOW = Date.now();

function ownBotRow(): TaskChatRow {
  return {
    id: OWN_BOT_ID,
    title: "Release helper",
    parentId: null,
    threadOf: null,
    chatKind: null,
    appearance: undefined,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    archivedAt: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    userId: null,
    starterUserId: null,
    pendingMove: false,
  };
}

const BOTS: ReadonlyArray<TaskBotSummary> = [
  {
    chat: ownBotRow(),
    state: {
      activity: "idle",
      needsYou: null,
      failed: false,
      ownFailed: false,
      activeWorkers: 0,
    },
    threads: [],
    archivedThreadIds: [OWN_ARCHIVED_THREAD_ID],
    failedHostIds: [],
    archivedThreads: [
      {
        ...ownBotRow(),
        id: OWN_ARCHIVED_THREAD_ID,
        title: "Archived thread",
        chatKind: "thread",
        threadOf: OWN_BOT_ID,
        archivedAt: NOW - 30_000,
      },
    ],
  },
];

useLeftPanelStore
  .getState()
  .setChatArchiveVisibility(EPIC_ID, CHAT_ARCHIVE_VISIBILITY.All);

function theirRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "teammate-user" },
    ownerHostId: "teammate-host",
    createdAt: NOW - 120_000,
    visibility: "task",
    title: null,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: NOW - 90_000,
    headSha256: null,
    publishedAt: null,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    ...extra,
  };
}

/** What the task's `epic.listCloudChats` answers for a teammate's bot and its thread. */
const CLOUD_ROWS: ReadonlyArray<CloudChatSummaryV13> = [
  theirRow(THEIR_BOT_ID, { title: "Roadmap helper", chatKind: "bot" }),
  theirRow(THEIR_THREAD_ID, {
    title: "Which quarter first?",
    chatKind: "thread",
    threadOf: THEIR_BOT_ID,
  }),
];
const TEAMMATES = teammateTaskBots(CLOUD_ROWS, {
  statesKinds: true,
  artifactIds: [],
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-teammate-rows",
  extra: {},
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
const ownBot = chatProjection(OWN_BOT_ID, {
  title: "Release helper",
  chatKind: "bot",
  hostId: HOST_ID,
});
const ownArchivedThread = chatProjection(OWN_ARCHIVED_THREAD_ID, {
  title: "Archived thread",
  chatKind: "thread",
  threadOf: OWN_BOT_ID,
  hostId: HOST_ID,
  archivedAt: NOW - 30_000,
});
SESSION.store.setState({
  chats: {
    allIds: [ownBot.id, ownArchivedThread.id],
    byId: { [ownBot.id]: ownBot, [ownArchivedThread.id]: ownArchivedThread },
  },
});

window.__teammateRowsProbe = { ready: true };

export function TeammateRowsFixture(): ReactNode {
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
          <TeammateTaskBotsContext value={TEAMMATES}>
            <div className="h-dvh bg-canvas p-4 text-canvas-foreground">
              <div className="h-96 w-80 overflow-y-auto">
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
          </TeammateTaskBotsContext>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TeammateRowsFixture />);
