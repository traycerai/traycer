import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import { CourierWorkingLine } from "@/components/courier/courier-working-line";
import { EMPTY_EPIC_AGENT_ACTIVITY } from "@/lib/agent-activity";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  setWorkingAgentsOpen,
  useWorkingAgentsOpen,
} from "@/stores/task-bots/working-agents-open-store";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import "@/components/layout/shell/mobile-shell-touch-targets.css";

/**
 * A PRESS ON AN AGENT IN A BOT'S "WORKING WITH N AGENTS" LIST, in real Chrome.
 *
 * The real `CourierWorkingLine` over a task whose canvas holds the bot's chat
 * in a bots pane, its list open with one agent. A press on the agent's name
 * opens the agent's chat as its tab in the side pane and leaves the bot's view
 * alone. Under the line the page draws what a person would see change: each
 * pane's role and tabs (the front one marked) and the bot's view. With
 * `?phone=1` it also draws the phone's front tab.
 */
const EPIC_ID = "working-line-open-epic";
const HOST_ID = "working-line-open-host";
const OWNER_ID = "working-line-open-owner";

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "courier-working-line-open",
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

const BOT_ID = "working-line-bot";
const AGENT_ID = "working-line-agent";
const DOING = "Running the integration suite";

SESSION.store.setState({
  chats: {
    allIds: [BOT_ID, AGENT_ID],
    byId: {
      [BOT_ID]: chatProjection(BOT_ID, {
        title: "Release helper",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "bot",
        // Made after this device first ran this build: the conversation shows.
        createdAt: Date.now() + 86_400_000,
      }),
      [AGENT_ID]: chatProjection(AGENT_ID, {
        title: "Integration tests",
        hostId: HOST_ID,
        userId: OWNER_ID,
        chatKind: "agent",
        parentId: BOT_ID,
      }),
    },
  },
});
useAgentActivityStore.setState({
  byHost: new Map([
    [
      HOST_ID,
      {
        servedBy: "local",
        connectionStatus: "open",
        cloudSyncStatus: null,
        byEpic: new Map([
          [
            EPIC_ID,
            {
              ...EMPTY_EPIC_AGENT_ACTIVITY,
              working: new Set([AGENT_ID]),
              doing: new Map([[AGENT_ID, DOING]]),
            },
          ],
        ]),
        stateFrameSeenThisEpoch: true,
        settled: true,
      },
    ],
  ]),
});
setWorkingAgentsOpen(BOT_ID, true);

const TAB_ID = useEpicCanvasStore.getState().openEpicTab(EPIC_ID, "Task");
useEpicCanvasStore.getState().openBotsPaneTileInTab(TAB_ID, {
  id: BOT_ID,
  instanceId: "working-line-bot-tile",
  type: "chat",
  name: "Release helper",
  hostId: HOST_ID,
});

const PHONE = new URLSearchParams(window.location.search).get("phone") === "1";

interface PaneReading {
  readonly role: string;
  readonly tabs: ReadonlyArray<{
    readonly chatId: string;
    readonly name: string;
    readonly front: boolean;
  }>;
}

declare global {
  interface Window {
    __workingLineOpenProbe?: {
      readonly panes: () => ReadonlyArray<PaneReading>;
    };
  }
}

function readPanes(): ReadonlyArray<PaneReading> {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
  if (canvas === undefined || canvas.root === null) return [];
  return collectPanes(canvas.root).map((pane) => ({
    role: pane.role ?? "none",
    tabs: pane.tabInstanceIds.flatMap((instanceId) => {
      const ref = canvas.tilesByInstanceId[instanceId];
      return ref === undefined || ref.type !== "chat"
        ? []
        : [
            {
              chatId: ref.id,
              name: ref.name,
              front: pane.activeTabId === instanceId,
            },
          ];
    }),
  }));
}
window.__workingLineOpenProbe = { panes: readPanes };

/** The canvas as plain text: each pane's role and tabs, the front one starred. */
function CanvasReadout(): ReactNode {
  const canvas = useEpicCanvasStore((state) => state.canvasByTabId[TAB_ID]);
  const panes = canvas === undefined ? [] : readPanes();
  return (
    <div data-testid="canvas-readout" className="mt-4 space-y-1 text-sm">
      {panes.map((pane) => (
        <div key={pane.role} data-testid="pane" data-role={pane.role}>
          <strong>{pane.role}</strong>:{" "}
          {pane.tabs.map((tab) => (
            <span
              key={tab.chatId}
              data-testid="pane-tab"
              data-chat-id={tab.chatId}
              data-front={tab.front}
              className="mr-2"
            >
              {tab.front ? `[${tab.name}]` : tab.name}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

function BotView(): ReactNode {
  const detailed = useCourierDetailedView(BOT_ID);
  const open = useWorkingAgentsOpen(BOT_ID);
  return (
    <div className="mt-2 text-sm">
      <div data-testid="bot-view">
        {detailed ? "Detailed view" : "Bots view"}
      </div>
      <div data-testid="list-state">{open ? "list open" : "list closed"}</div>
    </div>
  );
}

function PhoneFront(): ReactNode {
  const { tiles, currentInstanceId } = useMobileEpicTiles(TAB_ID);
  const front = tiles.find((tile) => tile.instanceId === currentInstanceId);
  return (
    <div data-testid="phone-front" className="mt-2 text-sm">
      {front !== undefined && front.ref.type === "chat"
        ? `Front tab: ${front.ref.name}`
        : "Front tab: none"}
    </div>
  );
}

export function WorkingLineOpenFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <TabHostContext value={HOST_ID}>
          <div className="flex h-safe-dvh w-full flex-col justify-end bg-background p-4 text-foreground">
            <CourierWorkingLine
              epicId={EPIC_ID}
              chatId={BOT_ID}
              agents={[
                {
                  id: AGENT_ID,
                  title: "Integration tests",
                  activity: "turn",
                  hostId: HOST_ID,
                },
              ]}
            />
            <CanvasReadout />
            <BotView />
            {PHONE ? <PhoneFront /> : null}
          </div>
        </TabHostContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <WorkingLineOpenFixture />);
