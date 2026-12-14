import { useSyncExternalStore } from "react";
import * as Y from "yjs";
import { QueryClient } from "@tanstack/react-query";
import { DndContext } from "@dnd-kit/core";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

/**
 * THE PANE OPENER'S CATEGORIZED GRID, in real Chrome, in either theme.
 *
 * The production `PaneOpener` (under the production `TabStrip` when
 * `chrome=split`) inside the task canvas's own ground scope, so the theme
 * tokens resolve as they do in a task. The task holds three workers: one idle,
 * one mid-turn with a nested worker working in the background, and one
 * archived.
 *
 * Query: `theme=dark|light`, `chrome=split|phone|lone` (`phone` marks the
 * wrapper as the phone shell's touch scope, with no tab strip), and
 * `recovery=1|0` (whether the host negotiated deleted-artifact recovery, which
 * adds the Deleted artifacts cell).
 *
 * `window.__paneOpenerGridProbe` reports the tiles the opener opened and the
 * new-conversation request it raised, puts the pane back to a blank tab, and
 * mounts a second, inactive opener beside the first.
 * Driven by `browser-tests/pane-opener-grid.spec.ts`.
 */

type Chrome = "split" | "phone" | "lone";

interface OpenedTile {
  readonly type: string;
  readonly id: string;
  readonly name: string;
}

interface PaneOpenerGridProbe {
  readonly ready: true;
  readonly epicId: string;
  readonly paneId: string;
  readonly tiles: () => ReadonlyArray<OpenedTile>;
  readonly modalRequest: () => {
    readonly epicId: string;
    readonly paneId: string | null;
    readonly parentId: string | null;
    readonly hostId: string | null;
  } | null;
  readonly reset: () => void;
  readonly mountSecondInactivePane: () => void;
}

declare global {
  interface Window {
    __paneOpenerGridProbe?: PaneOpenerGridProbe;
  }
}

const params = new URLSearchParams(window.location.search);
const THEME = params.get("theme") === "light" ? "light" : "dark";
const CHROME_PARAM = params.get("chrome");
const CHROME: Chrome =
  CHROME_PARAM === "split" || CHROME_PARAM === "phone" ? CHROME_PARAM : "lone";
const RECOVERY = params.get("recovery") !== "0";

useSettingsStore.getState().setTheme(THEME);
// The app's own root font size (`ThemeProvider`), which every rem in the
// opener's layout resolves against.
window.document.documentElement.style.fontSize = `${String(useSettingsStore.getState().uiFontSize)}px`;

const EPIC_ID = "pane-opener-grid-epic";
const VIEW_TAB_ID = "pane-opener-grid-view-tab";
const GROUP_ID = "pane-opener-grid-group";
const SECOND_TAB_ID = "pane-opener-grid-second-tab";
const SECOND_GROUP_ID = "pane-opener-grid-second-group";
const HOST_ID = "fixture-host";
const NOW = Date.now();

// Recovery needs all three methods at major 2.
if (RECOVERY) {
  recordNegotiatedHostManifest(HOST_ID, {
    "epic.deletedArtifacts.list": { major: 2, minor: 0 },
    "epic.deletedArtifacts.read": { major: 2, minor: 0 },
    "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
  });
}

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  version: "0.0.0-fixture",
  pid: 1,
  systemHostName: "fixture",
  displayName: "fixture",
  availability: "available",
};

function worker(
  id: string,
  title: string,
  age: number,
  patch: Partial<ChatProjection>,
): ChatProjection {
  return {
    id,
    title,
    parentId: null,
    createdAt: NOW - age,
    updatedAt: NOW - age,
    userId: null,
    ownedByViewer: true,
    hostId: HOST_ID,
    pendingMove: false,
    isTitleEditedByUser: false,
    docResident: false,
    archivedAt: null,
    settings: null,
    chatKind: "agent",
    ...patch,
  };
}

const CHATS: ReadonlyArray<ChatProjection> = [
  worker("worker-idle", "Idle worker", 30_000, {}),
  worker("worker-running", "Running worker", 29_000, {}),
  worker("worker-background", "Background worker", 28_000, {
    parentId: "worker-running",
  }),
  worker("worker-done", "Finished worker", 27_000, {
    archivedAt: NOW - 3_000,
  }),
];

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

const SESSION = openFixtureSessionAtHost(
  {
    epicId: EPIC_ID,
    userId: null,
    meta: makeMeta(),
    seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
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
__setAgentActivityStateForTests(
  {
    [EPIC_ID]: {
      working: ["worker-running", "worker-background"],
      turn: ["worker-running"],
    },
  },
  "local",
  "connected",
);

function seedBlankPane(): void {
  const blank = makeBlankTileRef();
  useEpicCanvasStore.setState({
    tabsById: {
      [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Task" },
    },
    canvasByTabId: {
      [VIEW_TAB_ID]: {
        activePaneId: GROUP_ID,
        root: {
          kind: "pane",
          id: GROUP_ID,
          tabInstanceIds: [blank.instanceId],
          activeTabId: blank.instanceId,
          previewTabId: null,
          activationHistory: [blank.instanceId],
        },
        tilesByInstanceId: { [blank.instanceId]: blank },
        sizesByGroupId: {},
      },
    },
  });
}
seedBlankPane();

const secondPane = {
  mounted: false,
  listeners: new Set<() => void>(),
};

function subscribeSecondPane(listener: () => void): () => void {
  secondPane.listeners.add(listener);
  return () => {
    secondPane.listeners.delete(listener);
  };
}

const router: KeybindingRouter = {
  getPathname: () => "/",
  navigateHome: () => undefined,
  navigateSettings: () => undefined,
  navigateToEpic: () => undefined,
  navigateToEpicTab: () => undefined,
  navigateToEpicList: () => undefined,
  navigateSettingsSection: () => undefined,
  navigateToTabIntent: () => undefined,
  goBack: () => undefined,
  goForward: () => undefined,
  isHistoryNavAvailable: () => false,
  canGoBack: () => false,
  canGoForward: () => false,
};

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "pane-opener-grid",
  extra: {},
});

window.__paneOpenerGridProbe = {
  ready: true,
  epicId: EPIC_ID,
  paneId: GROUP_ID,
  tiles: () =>
    Object.values(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB_ID]
        ?.tilesByInstanceId ?? {},
    ).flatMap((tile) =>
      tile === undefined || tile.type === "blank"
        ? []
        : [{ type: tile.type, id: tile.id, name: tile.name }],
    ),
  modalRequest: () => {
    const request = useNewConversationModalOpenStore.getState().request;
    if (request === null) return null;
    return {
      epicId: request.epicId,
      paneId:
        request.placement !== null && request.placement.kind === "tab"
          ? request.placement.paneId
          : null,
      parentId: request.parentId,
      hostId: request.hostId,
    };
  },
  reset: () => {
    useNewConversationModalOpenStore.getState().close();
    seedBlankPane();
  },
  mountSecondInactivePane: () => {
    secondPane.mounted = true;
    for (const listener of secondPane.listeners) listener();
  },
};

function Pane() {
  const secondMounted = useSyncExternalStore(
    subscribeSecondPane,
    () => secondPane.mounted,
  );
  const canvas = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID],
  );
  if (
    canvas === undefined ||
    canvas.root === null ||
    canvas.root.kind !== "pane"
  )
    return null;
  const pane = canvas.root;
  const tabs = pane.tabInstanceIds.flatMap((instanceId) => {
    const tile = canvas.tilesByInstanceId[instanceId];
    return tile === undefined ? [] : [tile];
  });
  const activeTab = tabs.find((tile) => tile.instanceId === pane.activeTabId);
  return (
    <div
      className="task-ground-scope canvas-token-scope flex h-full w-full flex-col bg-canvas text-foreground"
      data-mobile-shell-touch-scope={CHROME === "phone" ? "" : undefined}
    >
      {CHROME === "split" ? (
        <TabStrip
          epicId={EPIC_ID}
          tabId={VIEW_TAB_ID}
          groupId={GROUP_ID}
          tabs={tabs}
          activeTabId={pane.activeTabId}
          taskPane
          onSelectTab={() => undefined}
          onCloseTab={() => undefined}
          onPromotePreview={() => undefined}
          onSplit={() => undefined}
          onCloseGroup={() => undefined}
          onOpenBlankTab={() => undefined}
          canRenameTabs={false}
          menuHandlers={{
            onClose: () => undefined,
            onCloseOthers: () => undefined,
            onCloseRight: () => undefined,
            onCloseAll: () => undefined,
            onSplit: () => undefined,
            onRevealInSidebar: () => undefined,
            onRename: () => undefined,
          }}
        />
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 min-w-0 flex-1">
          {activeTab?.type === "blank" ? (
            <PaneOpener
              epicId={EPIC_ID}
              tabId={VIEW_TAB_ID}
              groupId={GROUP_ID}
              active
            />
          ) : null}
        </div>
        {secondMounted ? (
          <div className="min-h-0 min-w-0 flex-1">
            <PaneOpener
              epicId={EPIC_ID}
              tabId={SECOND_TAB_ID}
              groupId={SECOND_GROUP_ID}
              active={false}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

mountFixturePage(() => (
  <FixtureProviders
    queryClient={queryClient}
    runnerHost={runnerHost}
    messengerFactory={messengerFactory}
  >
    <NotificationConsumptionContext.Provider value={() => undefined}>
      <EpicSessionContext.Provider value={SESSION}>
        <CommandPaletteRouterContext.Provider value={router}>
          <DndContext>
            <Pane />
          </DndContext>
        </CommandPaletteRouterContext.Provider>
      </EpicSessionContext.Provider>
    </NotificationConsumptionContext.Provider>
  </FixtureProviders>
));
