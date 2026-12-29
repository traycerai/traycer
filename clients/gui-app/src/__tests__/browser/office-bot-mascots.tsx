import { useState, type ReactNode } from "react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommGraphNotice } from "@/components/epic-canvas/comm-graph/comm-graph-notice";
import { CommGraphOfficeCanvas } from "@/components/epic-canvas/comm-graph/office/comm-graph-office-canvas";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  commGraphForeignEndAmong,
  type CommGraphAgentNode,
} from "@/lib/comm-graph/comm-graph-model";
import {
  commGraphMessageOf,
  heldFeedOf,
} from "@/lib/comm-graph/__tests__/held-feed-fixture";
import { OfficeScene } from "@/lib/comm-graph/office/office-scene";
import { OFFICE_VIEWS } from "@/lib/comm-graph/office/views/office-view";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  chatMascot,
  drawMascotMark,
  type MascotMarkDrawing,
} from "@/lib/task-bots/mascot-mark";
import { ThemeProvider } from "@/providers/theme-provider";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSession,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

declare global {
  interface Window {
    __updateOfficeBotAppearance?: (
      chatId: string,
      appearance: ChatAppearance,
    ) => void;
    __officeBotBodyColor?: (chatId: string) => string | null;
    __officeBotMascotLayers?: (
      chatId: string,
    ) => MascotMarkDrawing["layers"] | null;
  }
}

const EPIC_ID = "office-bot-mascots-epic";
const HOST_ID = "office-bot-mascots-host";
const VIEW_TAB_ID = "office-bot-mascots-tab";

const BOT_BLUE_ID = "bot-blue";
const BOT_PINK_ID = "bot-pink";
const BOT_AMBER_ID = "bot-amber";
const THREAD_ID = "thread-1";
const WORKER_ID = "worker-1";

const BLUE_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#6aa7f5",
  eyewear: "glasses",
  accessory: "sprout",
};

const PINK_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "ghost" },
  color: "#ee7fb6",
  eyewear: "none",
  accessory: "halo",
};

const AMBER_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "blob" },
  color: "#e3ad55",
  eyewear: "visor",
  accessory: "flag",
};

const META: EarlyMetaEpic = {
  epicLight: {
    id: EPIC_ID,
    title: "Office Mascots Task",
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

const SESSION: OpenedStoreForTest = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  context: META,
});
handleHostIds.set(SESSION, HOST_ID);

const CHATS = [
  chatProjection(BOT_BLUE_ID, {
    title: "Blue Cat Bot",
    hostId: HOST_ID,
    userId: null,
    chatKind: "bot",
    appearance: BLUE_LOOK,
    createdAt: 1,
    updatedAt: 1,
  }),
  chatProjection(BOT_PINK_ID, {
    title: "Pink Ghost Bot",
    hostId: HOST_ID,
    userId: null,
    chatKind: "bot",
    appearance: PINK_LOOK,
    createdAt: 2,
    updatedAt: 2,
  }),
  chatProjection(BOT_AMBER_ID, {
    title: "Amber Blob Bot",
    hostId: HOST_ID,
    userId: null,
    chatKind: "bot",
    appearance: AMBER_LOOK,
    createdAt: 3,
    updatedAt: 3,
  }),
  chatProjection(THREAD_ID, {
    title: "Design thread",
    hostId: HOST_ID,
    userId: null,
    chatKind: "thread",
    threadOf: BOT_BLUE_ID,
    parentId: BOT_BLUE_ID,
    createdAt: 4,
    updatedAt: 4,
  }),
  chatProjection(WORKER_ID, {
    title: "Test worker",
    hostId: HOST_ID,
    userId: null,
    chatKind: "agent",
    parentId: BOT_BLUE_ID,
    createdAt: 5,
    updatedAt: 5,
  }),
];

SESSION.store.setState({
  hostTransportStatus: "open",
  snapshotLoaded: true,
  chats: {
    allIds: CHATS.map((chat) => chat.id),
    byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
  },
});

useSettingsStore.getState().setTheme("dark");

window.__updateOfficeBotAppearance = (
  chatId: string,
  appearance: ChatAppearance,
): void => {
  SESSION.store.setState((state) => {
    if (!Object.hasOwn(state.chats.byId, chatId)) return state;
    const existing = state.chats.byId[chatId];
    return {
      chats: {
        allIds: state.chats.allIds,
        byId: {
          ...state.chats.byId,
          [chatId]: { ...existing, appearance },
        },
      },
    };
  });
};

window.__officeBotBodyColor = (chatId: string): string | null => {
  const { byId } = SESSION.store.getState().chats;
  if (!Object.hasOwn(byId, chatId)) return null;
  const chat = byId[chatId];
  return chatMascot(chatId, chat.appearance ?? null).ramp.tones[2];
};

window.__officeBotMascotLayers = (
  chatId: string,
): MascotMarkDrawing["layers"] | null => {
  const { byId } = SESSION.store.getState().chats;
  if (!Object.hasOwn(byId, chatId)) return null;
  const chat = byId[chatId];
  return drawMascotMark(chatMascot(chatId, chat.appearance ?? null), 14, {
    expression: "idle",
    beat: 0,
  }).layers;
};

const AGENTS: ReadonlyArray<CommGraphAgentNode> = [
  {
    id: BOT_BLUE_ID,
    kind: "chat",
    name: "Blue Cat Bot",
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  },
  {
    id: BOT_PINK_ID,
    kind: "chat",
    name: "Pink Ghost Bot",
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 2,
  },
  {
    id: BOT_AMBER_ID,
    kind: "chat",
    name: "Amber Blob Bot",
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 3,
  },
  {
    id: THREAD_ID,
    kind: "chat",
    name: "Design thread",
    hostId: HOST_ID,
    parentId: BOT_BLUE_ID,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 4,
  },
  {
    id: WORKER_ID,
    kind: "chat",
    name: "Test worker",
    hostId: HOST_ID,
    parentId: BOT_BLUE_ID,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 5,
  },
];

const AGENT_IDS: ReadonlySet<string> = new Set(AGENTS.map((agent) => agent.id));

const FOREIGN_END_OF = commGraphForeignEndAmong(AGENT_IDS);
const HELD = heldFeedOf({});

const OFFICE_VIEW: CommGraphTileViewState = {
  x: 0,
  y: 0,
  zoom: 1,
  mode: "office",
  officeView: "floor",
  officeAutoView: null,
  officeAutoGeneration: null,
  officeCameraView: null,
  officeCamera: null,
};

const queryClient = createPageQueryClient();

const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 4343,
    systemHostName: "office-bot-mascots-fixture",
    displayName: "office-bot-mascots-fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "office-bot-mascots",
  extra: {},
});

const noop = (): void => undefined;

const OPENING_PREVIEW = new URLSearchParams(window.location.search).has(
  "opening",
);
if (OPENING_PREVIEW) {
  const frameOffice = Reflect.getOwnPropertyDescriptor(
    OfficeScene.prototype,
    "frame",
  )?.value;
  if (frameOffice === undefined)
    throw new Error("expected the Office frame method");
  OfficeScene.prototype.frame = function (this: OfficeScene, lod, view) {
    const frame = frameOffice.call(this, lod, view);
    const canvas = document.querySelector<HTMLElement>(
      '[data-testid="comm-graph-office-canvas"] canvas',
    );
    if (canvas !== null) {
      const visible = frame.hitRegions.some(({ sprite, rect }) => {
        if (sprite === undefined) return false;
        const x = rect.x + rect.width / 2;
        const y = rect.y + rect.height / 2;
        return (
          x > view.x &&
          x < view.x + view.width &&
          y > view.y &&
          y < view.y + view.height
        );
      });
      canvas.dataset.visiblePerson = String(visible);
    }
    return frame;
  };
}
const PREVIEW_LIST = Array.from(
  { length: 16 },
  (_, index): CommGraphAgentNode => ({
    id: `preview-bot-${index + 1}`,
    kind: "chat",
    name: `Bot ${index + 1}`,
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: index + 1,
  }),
);
const PREVIEW_WORKERS: ReadonlyArray<CommGraphAgentNode> = Array.from(
  { length: 120 },
  (_, index) => ({
    id: `preview-worker-${index + 1}`,
    kind: "chat",
    name: `Worker ${index + 1}`,
    hostId: HOST_ID,
    parentId: PREVIEW_LIST[index % PREVIEW_LIST.length].id,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: index + 1,
  }),
);
const PREVIEW_POPULATION = [...PREVIEW_LIST, ...PREVIEW_WORKERS];
const PREVIEW_EVENTS = PREVIEW_WORKERS.map((agent, index) =>
  commGraphMessageOf({
    id: index + 1,
    hostId: HOST_ID,
    senderAgentId: agent.id,
    receiverAgentId: PREVIEW_LIST[index % PREVIEW_LIST.length].id,
  }),
);
const PREVIEW_LOADING = heldFeedOf({ opened: false, state: "loading" });
const PREVIEW_READY = heldFeedOf({ events: PREVIEW_EVENTS });

export function OfficeBotMascotsFixture(): ReactNode {
  const [arrived, setArrived] = useState(false);
  const previewAgents = arrived ? PREVIEW_POPULATION : PREVIEW_LIST;
  const agents = OPENING_PREVIEW ? previewAgents : AGENTS;
  const agentIds = OPENING_PREVIEW
    ? new Set(agents.map(({ id }) => id))
    : AGENT_IDS;
  const previewHeld = arrived ? PREVIEW_READY : PREVIEW_LOADING;
  const held = OPENING_PREVIEW ? previewHeld : HELD;
  const rows = held.events;
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <ThemeProvider>
        <EpicSessionContext value={SESSION}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <EpicViewTabContext value={VIEW_TAB_ID}>
              <TabHostContext value={HOST_ID}>
                <div className="flex h-full w-full items-center justify-center bg-background p-4">
                  {OPENING_PREVIEW ? (
                    <button
                      type="button"
                      className="absolute top-0 right-0"
                      onClick={() => setArrived(true)}
                    >
                      Deliver messages
                    </button>
                  ) : null}
                  <div className="relative h-[760px] w-[1160px] overflow-hidden rounded-lg border border-border">
                    <CommGraphOfficeCanvas
                      epicId={EPIC_ID}
                      tileInstanceId="office-bot-mascots-tile"
                      agents={agents}
                      epicAgents={agents}
                      placedEvents={rows}
                      asOfEvents={rows}
                      agentIds={agentIds}
                      position={null}
                      events={rows}
                      foreignEndOf={
                        OPENING_PREVIEW
                          ? commGraphForeignEndAmong(agentIds)
                          : FOREIGN_END_OF
                      }
                      held={held}
                      hosts={[]}
                      initialHistoryCaughtUp={held.opened}
                      playing={false}
                      pulse={null}
                      pulseKey={null}
                      modeToggle={null}
                      notice={
                        OPENING_PREVIEW ? (
                          <CommGraphNotice epicId={EPIC_ID} held={held} />
                        ) : null
                      }
                      view={OFFICE_VIEW}
                      officeView={OFFICE_VIEWS.floor}
                      ready
                      onRegisterFlush={noop}
                      viewPicker={null}
                      onCameraChange={noop}
                      canJump={() => false}
                      onJump={noop}
                      canJumpToSender={() => false}
                      onJumpToSender={noop}
                      canJumpToCreated={() => false}
                      onJumpToCreated={noop}
                      openerOf={() => null}
                    />
                  </div>
                </div>
              </TabHostContext>
            </EpicViewTabContext>
          </SnapshotLoadingProvider>
        </EpicSessionContext>
      </ThemeProvider>
    </FixtureProviders>
  );
}

mountFixturePage(() => <OfficeBotMascotsFixture />);
