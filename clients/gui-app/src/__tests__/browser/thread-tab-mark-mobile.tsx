import type { ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import * as Y from "yjs";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { MobileFrontTabInHeader } from "@/components/epic-canvas/mobile/mobile-front-tab-header";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useTabsStore } from "@/stores/tabs/store";
import { getChatSessionRegistry } from "@/lib/registries/chat-session-registry";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { recordChatGreeting } from "@/stores/task-bots/chat-greeting-store";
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
 * THE THREAD MARK ON A PHONE'S TABS, in real Chrome at phone width.
 *
 * The real `MobileFrontTabInHeader` (named by the real `MobileTileLabel`, in
 * a header that hosts its two slots, as the phone's header does), whose name
 * opens the real open-tabs menu, over a task whose canvas holds one tile of
 * each kind of thread tab:
 *
 * - `thread-live`: a stated thread of a live bot;
 * - `thread-archived`: a stated thread, archived;
 * - `thread-orphan`: a stated thread whose bot is gone;
 * - `thread-legacy`: no stated kind, with a `threadOf`;
 * - `thread-published`: the viewer's own thread, open as its published copy;
 *
 * and the bot itself (`bot`), which keeps its mascot. The task's session holds
 * the same chats. `window.__threadMarkProbe.showFront(id)` puts a tile in
 * front. `?newbot=1` adds one more bot, `new-bot`, that is unused: the
 * viewer's own bot this device added, its session loaded with nothing in it,
 * so "Add a bot" reuses its tab rather than opening another. `?form=row`
 * names the front tile in the tile bar's own row (`MobileCurrentTileBar`, as
 * a narrow window with a menu bar and the second of two panes draw it)
 * instead of in the header.
 */

interface ThreadMarkProbe {
  readonly ready: true;
  /** The instance ids of the tiles open in the task's canvas, in order. */
  readonly openTileIds: () => ReadonlyArray<string>;
  readonly showFront: (tileId: string) => void;
}

declare global {
  interface Window {
    __threadMarkProbe?: ThreadMarkProbe;
  }
}

const EPIC_ID = "thread-mark-epic";
const HOST_ID = "thread-mark-host";
const OWNER_ID = "thread-mark-owner";
const TAB_ID = "thread-mark-tab";
const PANE_ID = "thread-mark-pane";
const NOW = Date.now();

function chat(
  id: string,
  title: string,
  overrides: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: NOW - 60_000,
    updatedAt: NOW - 60_000,
    userId: OWNER_ID,
    ownedByViewer: true,
    hostId: HOST_ID,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    ...overrides,
  };
}

const NEW_BOT = new URLSearchParams(window.location.search).has("newbot");
const NEW_BOT_ID = "new-bot";

const CHATS: ReadonlyArray<ChatProjection> = [
  chat("bot", "Builder", { chatKind: "bot" }),
  chat("thread-live", "Live thread", { chatKind: "thread", threadOf: "bot" }),
  chat("thread-archived", "Archived thread", {
    chatKind: "thread",
    threadOf: "bot",
    archivedAt: NOW - 1_000,
  }),
  chat("thread-orphan", "Orphan thread", {
    chatKind: "thread",
    threadOf: "bot-gone",
  }),
  chat("thread-legacy", "Legacy thread", { threadOf: "bot" }),
  chat("thread-published", "Published thread", {
    chatKind: "thread",
    threadOf: "bot",
  }),
  // An archived chat that states no kind, kept by a team computer: a
  // conversation by that alone, which the open-tabs menu lists beside the
  // task's tabs wearing its mascot.
  chat("bot-legacy", "Legacy bot", {
    archivedAt: NOW - 1_000,
    userId: "env_team",
    hostId: "host-team",
  }),
  ...(NEW_BOT ? [chat(NEW_BOT_ID, "New bot", { chatKind: "bot" })] : []),
];

function chatTile(id: string, name: string): EpicCanvasTileRef {
  return {
    id,
    instanceId: id,
    type: "chat",
    name,
    hostId: id === "bot-legacy" ? "host-team" : HOST_ID,
  };
}

const PUBLISHED: EpicCanvasTileRef = {
  ...makePublishedChatTileRef({
    taskId: EPIC_ID,
    chatId: "thread-published",
    ownerUserId: OWNER_ID,
    ownerHostId: HOST_ID,
    name: "Published thread",
    hostId: HOST_ID,
  }),
  instanceId: "thread-published-copy",
};

const TILES: ReadonlyArray<EpicCanvasTileRef> = [
  chatTile("bot", "Builder"),
  chatTile("thread-live", "Live thread"),
  chatTile("thread-archived", "Archived thread"),
  chatTile("thread-orphan", "Orphan thread"),
  chatTile("thread-legacy", "Legacy thread"),
  chatTile("bot-legacy", "Legacy bot"),
  PUBLISHED,
  ...(NEW_BOT ? [chatTile(NEW_BOT_ID, "New bot")] : []),
];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "thread-tab-mark-mobile",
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
  userId: OWNER_ID,
  meta: makeMeta(),
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);
SESSION.store.setState({
  chats: {
    allIds: CHATS.map((entry) => entry.id),
    byId: Object.fromEntries(CHATS.map((entry) => [entry.id, entry])),
  },
});

const tabRef = { kind: "epic" as const, id: TAB_ID };
useTabsStore.setState({
  items: [{ kind: "tab", id: "thread-mark-item", ref: tabRef }],
  activeItemId: "thread-mark-item",
  stripOrder: [tabRef],
});

function seedCanvas(frontInstanceId: string): void {
  useEpicCanvasStore.setState({
    tabsById: { [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Task" } },
    activeTabId: TAB_ID,
    canvasByTabId: {
      [TAB_ID]: {
        root: {
          kind: "pane",
          id: PANE_ID,
          tabInstanceIds: TILES.map((tile) => tile.instanceId),
          activeTabId: frontInstanceId,
          previewTabId: null,
          activationHistory: [frontInstanceId],
        },
        activePaneId: PANE_ID,
        tilesByInstanceId: Object.fromEntries(
          TILES.map((tile) => [tile.instanceId, tile]),
        ),
        sizesByGroupId: {},
      },
    },
  });
}
seedCanvas(NEW_BOT ? NEW_BOT_ID : "thread-live");

if (NEW_BOT) {
  recordChatGreeting({
    chatId: NEW_BOT_ID,
    taskId: EPIC_ID,
    script: "bot",
    at: Date.now(),
    opensInTabId: TAB_ID,
  });
  // The session the bot's open tab would hold, loaded and empty.
  getChatSessionRegistry()
    .acquire(
      {
        epicId: EPIC_ID,
        chatId: NEW_BOT_ID,
        hostId: HOST_ID,
        scopeKey: "thread-mark-new-bot",
      },
      (epicId, chatId) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: HOST_ID,
          epicId,
          chatId,
          userId: OWNER_ID,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: () => undefined,
            requestResnapshot: () => undefined,
            close: () => undefined,
          }),
        }),
    )
    .store.setState({ snapshotLoaded: true });
}

window.__threadMarkProbe = {
  ready: true,
  openTileIds: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (canvas === undefined)
      throw new Error("the task's canvas is not seeded");
    return Object.keys(canvas.tilesByInstanceId);
  },
  showFront: (tileId) => {
    const tile = TILES.find(
      (candidate) => candidate.id === tileId || candidate.instanceId === tileId,
    );
    if (tile === undefined) throw new Error(`no tile ${tileId}`);
    seedCanvas(tile.instanceId);
  },
};

/** The phone's header: it only hosts the front tab's two slots. */
function PhoneHeader(): ReactNode {
  const setFrontTabSlot = useMobileHeaderStore(
    (state) => state.setFrontTabSlot,
  );
  const setTaskActionsSlot = useMobileHeaderStore(
    (state) => state.setTaskActionsSlot,
  );
  return (
    <header
      data-testid="phone-header"
      className="flex h-12 shrink-0 items-center gap-1 border-b border-border bg-shell-ground px-2"
    >
      <div ref={setFrontTabSlot} className="flex min-w-0 flex-1" />
      <div
        ref={setTaskActionsSlot}
        data-testid="phone-header-actions"
        className="flex shrink-0 items-center"
      />
    </header>
  );
}

const ROW_FORM =
  new URLSearchParams(window.location.search).get("form") === "row";

/** The tile in front, named in the header the way the phone's bar names it. */
function FrontTab(): ReactNode {
  const { tiles, currentInstanceId } = useMobileEpicTiles(TAB_ID);
  const front = tiles.find((tile) => tile.instanceId === currentInstanceId);
  if (front === undefined) return null;
  if (ROW_FORM) {
    return (
      <MobileCurrentTileBar
        epicId={EPIC_ID}
        tabId={TAB_ID}
        tile={front.ref}
        inHeader={false}
        onSwitch={null}
        trailing={null}
      />
    );
  }
  return (
    <MobileTileLabel epicId={EPIC_ID} tile={front.ref}>
      {(label) => (
        <MobileFrontTabInHeader
          epicId={EPIC_ID}
          tabId={TAB_ID}
          tile={front.ref}
          icon={label.icon}
          title={label.title}
          terminalControl={label.terminalControl}
          terminalHostClient={label.terminalHostClient}
        />
      )}
    </MobileTileLabel>
  );
}

export function ThreadMarkFixture(): ReactNode {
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
          <div className="flex h-dvh flex-col bg-canvas text-canvas-foreground">
            <PhoneHeader />
            <FrontTab />
          </div>
        </SnapshotLoadingProvider>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ThreadMarkFixture />);
