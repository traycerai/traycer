import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TaskPanelAgentsTab } from "@/components/task-bots/task-panel/task-panel-agents-tab";
import { useOpenTaskBots } from "@/components/task-bots/task-panel/use-task-bots";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE TASK PANEL'S AGENTS TAB WITH ITS FILTER ROW, in real Chrome.
 *
 * The real `TaskPanelAgentsTab` over a task of three bots with 6, 2 and 30
 * agents, the last nested to depth 6 and with long names, and some agents
 * working (the agent-activity store is seeded as a host's state frame leaves
 * it). The column is the panel's width (20rem) on a wide viewport and the
 * viewport's width on a phone. `window.__agentsFilterReady` is set once the
 * tab is mounted.
 */

declare global {
  interface Window {
    __agentsFilterReady?: true;
  }
}

const EPIC_ID = "agents-filter-epic";
const HOST_ID = "agents-filter-host";
const OWNER_ID = "agents-filter-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-agents-filter",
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

function chat(
  id: string,
  title: string,
  overrides: Parameters<typeof chatProjection>[1],
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: OWNER_ID,
    createdAt: NOW - 120_000,
    updatedAt: NOW - 60_000,
    ...overrides,
  });
}

/** A bot's agents, each with its depth under the bot; a depth is at most one deeper than the agent before. */
type AgentSpec = readonly [title: string, depth: number];

const PACKAGING: ReadonlyArray<AgentSpec> = [
  ["Version bump check", 0],
  ["Package manifest review", 0],
  ["Changelog draft", 0],
  ["Install smoke run", 1],
  ["Archive upload dry run", 0],
  ["Checksum comparison", 0],
];

const READING: ReadonlyArray<AgentSpec> = [
  ["Broken link scan", 0],
  ["Example snippet check", 0],
];

const CLEANUP: ReadonlyArray<AgentSpec> = [
  ["Stale branch survey", 0],
  ["Unused import sweep", 1],
  ["Dead export scan", 2],
  ["Duplicate helper merge", 3],
  ["Naming consistency pass", 4],
  ["Comment tidy-up", 5],
  [
    "Depth six agent whose descriptive title is far too long for a single line of the panel",
    6,
  ],
  ["Config key audit", 1],
  ["Fixture trim", 0],
  ...Array.from({ length: 21 }, (_, index): AgentSpec => {
    const cycle = [0, 1, 2, 1, 0, 1];
    return [`Housekeeping task ${String(index + 1)}`, cycle[index % 6]];
  }),
];

/** Chat records for `specs`, each parented on the nearest shallower one before it. */
function agentChats(
  prefix: string,
  botId: string,
  specs: ReadonlyArray<AgentSpec>,
) {
  const parentAt: string[] = [];
  return specs.map(([title, depth], index) => {
    const id = `${prefix}-agent-${String(index)}`;
    parentAt[depth] = id;
    return chat(id, title, {
      chatKind: "agent",
      parentId: depth === 0 ? botId : parentAt[depth - 1],
      createdAt: NOW - 100_000 + index * 1000,
    });
  });
}

const CHATS = [
  chat("pkg-bot", "Packaging helper", {
    chatKind: "bot",
    createdAt: NOW - 900_000,
  }),
  chat("docs-bot", "Reading list bot", {
    chatKind: "bot",
    createdAt: NOW - 800_000,
  }),
  chat(
    "cleanup-bot",
    "Repository cleanup bot with a deliberately long display name",
    { chatKind: "bot", createdAt: NOW - 700_000 },
  ),
  ...agentChats("pkg", "pkg-bot", PACKAGING),
  ...agentChats("docs", "docs-bot", READING),
  ...agentChats("cleanup", "cleanup-bot", CLEANUP),
];

// Working: one of the packaging bot's, a cleanup agent under two idle ones,
// and a housekeeping one.
const WORKING = new Set(["pkg-agent-2", "cleanup-agent-2", "cleanup-agent-12"]);

useAgentActivityStore.setState((state) => {
  const next = new Map(state.byHost);
  next.set(HOST_ID, {
    servedBy: null,
    connectionStatus: "open",
    cloudSyncStatus: null,
    byEpic: new Map([
      [EPIC_ID, { working: WORKING, turn: WORKING, doing: new Map() }],
    ]),
    stateFrameSeenThisEpoch: true,
    settled: true,
  });
  return { byHost: next };
});

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");

function Tab(): ReactNode {
  const bots = useOpenTaskBots(EPIC_ID);
  return (
    <TaskPanelAgentsTab
      epicId={EPIC_ID}
      tabId={VIEW_TAB_ID}
      sessionHostId={HOST_ID}
      bots={bots}
    />
  );
}

export function AgentsFilterFixture(): ReactNode {
  useEffect(() => {
    window.__agentsFilterReady = true;
    return () => {
      window.__agentsFilterReady = undefined;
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
          <div className="bg-canvas p-2 text-canvas-foreground">
            <div
              className="w-full max-w-80 bg-background py-1"
              data-testid="agents-tab-column"
            >
              <Tab />
            </div>
          </div>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <AgentsFilterFixture />);
