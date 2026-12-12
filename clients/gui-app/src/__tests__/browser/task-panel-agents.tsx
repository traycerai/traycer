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
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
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
 * THE TASK PANEL'S AGENTS TAB, in real Chrome with real mouse input.
 *
 * The real `TaskPanelAgentsTab` in a phone-width column over a task of two
 * bots: one with two agents, the second of them with an agent of its own, and
 * one with none (its heading is left out); and a removed bot whose agent sits
 * in the last group, "Workers". A press on a row opens the agent's chat as a
 * tab of the task's side pane; `window.__agentsTabProbe` reads the chat tiles
 * and their panes back and `reset` puts the canvas back to the seeded state.
 */

interface AgentsTabProbe {
  readonly ready: true;
  /** The agents' chat ids open as tiles in the task's canvas, in no particular order. */
  readonly openedChatIds: () => ReadonlyArray<string>;
  /** Each opened agent's chat id with the role of the pane holding its tile. */
  readonly openedPanes: () => ReadonlyArray<readonly [string, string]>;
  readonly reset: () => void;
}

declare global {
  interface Window {
    __agentsTabProbe?: AgentsTabProbe;
  }
}

const EPIC_ID = "agents-tab-epic";
const HOST_ID = "agents-tab-host";
const OWNER_ID = "agents-tab-owner";
const NOW = Date.now();

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "task-panel-agents",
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

const CHATS = [
  chat("agents-bot-release", "Release helper", { chatKind: "bot" }),
  chat("agents-bot-deploy", "Deploy checker", { chatKind: "bot" }),
  chat("agents-bot-retired", "Retired helper", {
    chatKind: "bot",
    archivedAt: NOW - 30_000,
  }),
  chat("agents-agent-orphan", "Orphan agent", {
    chatKind: "agent",
    parentId: "agents-bot-retired",
    createdAt: NOW - 70_000,
  }),
  chat("agents-agent-tests", "Test runner", {
    chatKind: "agent",
    parentId: "agents-bot-release",
    createdAt: NOW - 100_000,
  }),
  chat("agents-agent-changelog", "Changelog writer", {
    chatKind: "agent",
    parentId: "agents-bot-release",
    createdAt: NOW - 90_000,
  }),
  chat("agents-agent-notes", "Notes drafter", {
    chatKind: "agent",
    parentId: "agents-agent-changelog",
    createdAt: NOW - 80_000,
  }),
];

SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});

const VIEW_TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
// The task's canvas has no pane yet, as a task just opened: a press on an
// agent places its chat tile itself.
const seededCanvas = useEpicCanvasStore.getState();

function openedChatIds(): ReadonlyArray<string> {
  const ids: string[] = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined) continue;
    for (const ref of Object.values(canvas.tilesByInstanceId)) {
      if (
        ref !== undefined &&
        ref.type === "chat" &&
        ref.id.startsWith("agents-agent-")
      ) {
        ids.push(ref.id);
      }
    }
  }
  return ids;
}

function openedPanes(): ReadonlyArray<readonly [string, string]> {
  const panes: Array<readonly [string, string]> = [];
  for (const canvas of Object.values(
    useEpicCanvasStore.getState().canvasByTabId,
  )) {
    if (canvas === undefined || canvas.root === null) continue;
    for (const pane of collectPanes(canvas.root)) {
      for (const instanceId of pane.tabInstanceIds) {
        const ref = canvas.tilesByInstanceId[instanceId];
        if (
          ref !== undefined &&
          ref.type === "chat" &&
          ref.id.startsWith("agents-agent-")
        ) {
          panes.push([ref.id, pane.role ?? "none"]);
        }
      }
    }
  }
  return panes;
}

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

export function AgentsTabFixture(): ReactNode {
  useEffect(() => {
    window.__agentsTabProbe = {
      ready: true,
      openedChatIds,
      openedPanes,
      reset: () => {
        useEpicCanvasStore.setState(seededCanvas, true);
      },
    };
    return () => {
      window.__agentsTabProbe = undefined;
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
          <div className="h-dvh bg-canvas p-4 text-canvas-foreground">
            <div className="w-80" data-testid="agents-tab-column">
              <Tab />
            </div>
          </div>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <AgentsTabFixture />);
