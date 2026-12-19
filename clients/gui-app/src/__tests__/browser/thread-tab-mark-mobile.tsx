import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { MobileCurrentTileBar } from "@/components/epic-canvas/mobile/mobile-current-tile-bar";
import { MobileFrontTabInHeader } from "@/components/epic-canvas/mobile/mobile-front-tab-header";
import { MobileTileLabel } from "@/components/epic-canvas/mobile/mobile-tile-label";
import { selectMobileTile } from "@/components/epic-canvas/mobile/mobile-tile-selection";
import { useMobileEpicTiles } from "@/components/epic-canvas/mobile/use-mobile-epic-tiles";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { makePublishedChatTileRef } from "@/stores/epics/canvas/tile-schema/published-chat-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useHostBinding } from "@/lib/host";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { useCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { useMobileHeaderStore } from "@/stores/layout/mobile-header-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useComposerDraftStore } from "@/stores/composer/composer-draft-store";
import { readChatDraft } from "@/stores/task-bots/chat-draft-store";
import { useTabsStore } from "@/stores/tabs/store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSessionAtHost,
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
 * front; `?front=<tile id>` starts with that tile in front instead.
 * "Add a bot" opens a draft tab and sends nothing to the host: the probe counts
 * the `epic.createChat` requests the host was sent and names the draft tabs.
 * `?form=row` names the front tile in the tile bar's own row
 * (`MobileCurrentTileBar`, as a narrow window with a menu bar and the second of
 * two panes draw it) instead of in the header.
 */

interface ThreadMarkProbe {
  readonly ready: true;
  /** The instance ids of the tiles open in the task's canvas, in order. */
  readonly openTileIds: () => ReadonlyArray<string>;
  /** How many `epic.createChat` requests the host was sent. */
  readonly createChatCount: () => number;
  /** The names of the draft tabs open in the task's canvas. */
  readonly draftTabNames: () => ReadonlyArray<string>;
  readonly frontTileId: () => string | null;
  readonly editFrontDraft: (text: string) => Promise<void>;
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

const FRONT = new URLSearchParams(window.location.search).get("front");

const NEW_HISTORY = { version: 1, state: "new" } as const;

const CHATS: ReadonlyArray<ChatProjection> = [
  chat("bot", "Builder", { chatKind: "bot", oldHistory: NEW_HISTORY }),
  chat("thread-live", "Live thread", {
    chatKind: "thread",
    threadOf: "bot",
    oldHistory: NEW_HISTORY,
  }),
  chat("thread-archived", "Archived thread", {
    chatKind: "thread",
    threadOf: "bot",
    archivedAt: NOW - 1_000,
    oldHistory: NEW_HISTORY,
  }),
  chat("thread-orphan", "Orphan thread", {
    chatKind: "thread",
    threadOf: "bot-gone",
    oldHistory: NEW_HISTORY,
  }),
  chat("thread-legacy", "Legacy thread", { threadOf: "bot" }),
  chat("thread-published", "Published thread", {
    chatKind: "thread",
    threadOf: "bot",
    oldHistory: NEW_HISTORY,
  }),
  // An archived chat that states no kind, kept by a team computer: a
  // conversation by that alone, which the open-tabs menu lists beside the
  // task's tabs wearing its mascot.
  chat("bot-legacy", "Legacy bot", {
    archivedAt: NOW - 1_000,
    userId: "env_team",
    hostId: "host-team",
  }),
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
];

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
// The task's computer is a known host, so a request aimed at it reaches the
// messenger's handlers below.
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "0.0.0-fixture",
    pid: 1,
    systemHostName: "fixture",
    displayName: "This computer",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: true,
  traycerCli: undefined,
});
const createChatRequests: string[] = [];
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "thread-tab-mark-mobile",
  extra: {
    "worktree.listBindingsForEpic": () => ({ rows: [], folderlessCwd: null }),
    "epic.createChat": (request) => {
      createChatRequests.push(request.chatId);
      return { chatId: request.chatId };
    },
  },
});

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

const SESSION = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: OWNER_ID,
    context: makeMeta(),
  },
  HOST_ID,
);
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
    openTabOrder: [TAB_ID],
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
seedCanvas(FRONT ?? "thread-live");
useAuthStore
  .getState()
  .setSignedIn(
    { userId: OWNER_ID, userName: OWNER_ID, email: `${OWNER_ID}@test.dev` },
    { userId: OWNER_ID, username: OWNER_ID },
    [],
  );

window.__threadMarkProbe = {
  ready: true,
  createChatCount: () => createChatRequests.length,
  draftTabNames: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (canvas === undefined)
      throw new Error("the task's canvas is not seeded");
    return collectPanes(canvas.root).flatMap((pane) =>
      pane.tabInstanceIds.flatMap((instanceId) => {
        const ref = canvas.tilesByInstanceId[instanceId];
        return ref?.type === "chat-draft" ? [ref.name] : [];
      }),
    );
  },
  openTileIds: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    if (canvas === undefined)
      throw new Error("the task's canvas is not seeded");
    return Object.keys(canvas.tilesByInstanceId);
  },
  frontTileId: () => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    return canvas === undefined
      ? null
      : (selectMobileTile(canvas)?.ref.instanceId ?? null);
  },
  editFrontDraft: async (text) => {
    const canvas = useEpicCanvasStore.getState().canvasByTabId[TAB_ID];
    const tile = canvas === undefined ? null : selectMobileTile(canvas);
    if (tile?.ref.type !== "chat-draft") throw new Error("no draft in front");
    const draft = await readChatDraft(OWNER_ID, tile.ref.id);
    if (draft === undefined) throw new Error("the draft was not saved");
    useComposerDraftStore.getState().replaceDraft(
      { epicId: draft.epicId, chatId: draft.chatId },
      {
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "text", text }] }],
      },
      null,
    );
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

/** The Detailed view state of the thread and of its bot, as the app reads it. */
function DetailedViewReadout(): ReactNode {
  const thread = useCourierDetailedView("thread-live");
  const bot = useCourierDetailedView("bot");
  return (
    <div
      hidden
      data-testid="detailed-view-readout"
      data-thread={String(thread)}
      data-bot={String(bot)}
    />
  );
}

/** Gives the host client the signed-in request context its requests need. */
function RequestContext(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  useEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "fixture" }),
    );
  }, [binding]);
  return props.children;
}

export function ThreadMarkFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <RequestContext>
        <EpicSessionContext value={SESSION}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <div className="flex h-dvh flex-col bg-canvas text-canvas-foreground">
              <PhoneHeader />
              <FrontTab />
              <DetailedViewReadout />
            </div>
          </SnapshotLoadingProvider>
        </EpicSessionContext>
      </RequestContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ThreadMarkFixture />);
