import { type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { TaskPanelAgentsTab } from "@/components/task-bots/task-panel/task-panel-agents-tab";
import { TaskPanelBotsTab } from "@/components/task-bots/task-panel/task-panel-bots-tab";
import {
  TeammateTaskBotsContext,
  useTeammateTaskBots,
} from "@/components/task-bots/task-panel/use-teammate-task-bots";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  ROW_QUERY_HANDLERS,
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * A TASK WHOSE ONLY CHATS ARE A TEAMMATE'S, none of them labelled yet, in
 * real Chrome.
 *
 * The real Bots and Agents tabs of the task panel, with no bot of the
 * viewer's own, over the rows the task's `epic.listCloudChats` answers: one
 * top-level chat of a teammate whose computer states no kind for it, and 46
 * chats under it, 44 of them archived. The list is answered on a computer
 * that states kinds, and the teammate list is the product's own hook
 * (`useTeammateTaskBots`) over that answer.
 *
 * `window.__teammateUnlabelledProbe` only says the page is ready.
 */

interface TeammateUnlabelledProbe {
  readonly ready: true;
}

declare global {
  interface Window {
    __teammateUnlabelledProbe?: TeammateUnlabelledProbe;
  }
}

const EPIC_ID = "teammate-unlabelled-epic";
const HOST_ID = "teammate-unlabelled-host";
const VIEW_TAB_ID = "teammate-unlabelled-tab";
const TOP_ID = "teammate-unlabelled-top";
const CHILD_COUNT = 46;
const UNARCHIVED_CHILDREN = 2;
const VIEWER_ID = "viewer-1";
const NOW = Date.now();

// The cloud chat list is asked only for a signed-in viewer.
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
});

function theirRow(
  chatId: string,
  extra: Partial<CloudChatSummaryV13>,
): CloudChatSummaryV13 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: "teammate-user" },
    ownerHostId: "teammate-host",
    createdAt: NOW - 120_000,
    visibility: "task",
    title: chatId,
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

/** No row states a kind: the teammate's computer has not updated. */
const CLOUD_ROWS: ReadonlyArray<CloudChatSummaryV13> = [
  theirRow(TOP_ID, { title: "Planning chat", createdAt: NOW - 200_000 }),
  ...Array.from({ length: CHILD_COUNT }, (_, index) =>
    theirRow(`teammate-unlabelled-child-${String(index)}`, {
      title: `Child ${String(index)}`,
      parentChatId: TOP_ID,
      createdAt: NOW - 100_000 + index,
      isArchived: index >= UNARCHIVED_CHILDREN,
    }),
  ),
];

// The computer answers `epic.listCloudChats` at the minor that carries kinds.
recordNegotiatedHostManifest(
  HOST_ID,
  manifestOf(BRANCH_COMPUTER_METHODS, {
    "epic.listCloudChats": { major: 1, minor: 3 },
  }),
);

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "task-panel-teammate-unlabelled",
  bearerToken: "tok-1",
  handlers: {
    "epic.listCloudChats": () => Promise.resolve({ chats: [...CLOUD_ROWS] }),
    ...ROW_QUERY_HANDLERS,
  },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-teammate-unlabelled",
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

window.__teammateUnlabelledProbe = { ready: true };

/** The panel's two tabs, given the teammates as the panel gives them. */
function Tabs(): ReactNode {
  const teammates = useTeammateTaskBots(EPIC_ID);
  return (
    <TeammateTaskBotsContext value={teammates}>
      <div className="w-80">
        <TaskPanelBotsTab
          epicId={EPIC_ID}
          tabId={VIEW_TAB_ID}
          sessionHostId={HOST_ID}
          bots={[]}
          frontBotId={null}
        />
      </div>
      <div className="mt-4 w-80">
        <TaskPanelAgentsTab
          epicId={EPIC_ID}
          tabId={VIEW_TAB_ID}
          sessionHostId={HOST_ID}
          bots={[]}
        />
      </div>
    </TeammateTaskBotsContext>
  );
}

export function TeammateUnlabelledFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={HOST_CLIENT}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <div className="h-dvh overflow-auto bg-canvas p-4 text-canvas-foreground">
              <Tabs />
            </div>
          </SnapshotLoadingProvider>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <TeammateUnlabelledFixture />);
