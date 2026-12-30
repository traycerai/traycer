import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useRouter,
} from "@tanstack/react-router";
import { KeybindingProvider } from "@/providers/keybinding-provider";
import { TabGroupView } from "@/components/epic-canvas/canvas/tab-group-view";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { seedActiveEpicTabInTabsStore } from "@/stores/tabs/test-support/tabs-store-fixtures";
import { QueryClientProvider } from "@tanstack/react-query";
import { LazyMotion, domMax } from "motion/react";
import { DndContext } from "@dnd-kit/core";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  BRANCH_COMPUTER_METHODS,
  manifestOf,
} from "@/lib/bots-in-tasks/test-support/negotiated-methods";
import { createRendererContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { CloudChatSummaryV17 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import type { EarlyMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import { CommandPaletteRouterContext } from "@/components/command-palette/command-palette-context";
import { PaneOpener } from "@/components/epic-canvas/canvas/pane-opener";
import { TabStrip } from "@/components/epic-canvas/canvas/tab-strip";
import { NotificationConsumptionContext } from "@/components/notifications/notification-consumption-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  hostRpcRegistry,
  HostRuntimeProvider,
  useHostBinding,
} from "@/lib/host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { KeybindingRouter } from "@/lib/keybindings/dispatch";
import {
  EpicSessionContext,
  EpicSessionPresentationContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { __setAgentActivityStateForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { makeBlankTileRef } from "@/stores/epics/canvas/tile-schema/blank-tile";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  createFixtureMessengerFactory,
  mountFixturePage,
  openFixtureSessionAtHost,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";
import { createPageQueryClient } from "./page-query-client";

/**
 * THE PANE OPENER'S CATEGORIZED GRID, in real Chrome, in either theme.
 *
 * The production `PaneOpener` (under the production `TabStrip` when
 * `chrome=split`) inside the task canvas's own ground scope, so the theme
 * tokens resolve as they do in a task. The task holds bots and threads, local
 * and from the cloud list, each in the states the opener draws: a working bot,
 * a teammate's bot, threads of an archived bot and of no bot.
 *
 * Query: `theme=dark|light`, `chrome=split|phone|lone` (`phone` marks the
 * wrapper as the phone shell's touch scope, with no tab strip), and
 * `recovery=1|0` (whether the host negotiated deleted-artifact recovery, which
 * adds the Deleted artifacts cell).
 *
 * `longhost=1` lists the other computer under a 49-character name, for the
 * narrow-pane badge check; the screenshots leave it out.
 *
 * `window.__paneOpenerGridProbe` reports the tiles the opener opened and the
 * new-conversation request it raised, puts the pane back to a blank tab,
 * mounts a second, inactive opener beside the first, resolves the delayed
 * publication redirect, appends local threads under an existing bot, and
 * renames a bot in the live chat projection.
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
  readonly resolvePublicationRedirect: () => void;
  readonly addLocalThreads: (
    botId: string,
    count: number,
    titlePrefix: string,
  ) => void;
  readonly renameBot: (botId: string, title: string) => void;
}

declare global {
  interface Window {
    __releaseOpenerHandoff: () => void;
    __paneOpenerGridProbe?: PaneOpenerGridProbe;
  }
}

const params = new URLSearchParams(window.location.search);
const HANDOFF = params.get("handoff");
const THEME = params.get("theme") === "light" ? "light" : "dark";
const CHROME_PARAM = params.get("chrome");
const CHROME: Chrome =
  CHROME_PARAM === "split" || CHROME_PARAM === "phone" ? CHROME_PARAM : "lone";
const RECOVERY = params.get("recovery") !== "0";
const LONG_HOST = params.get("longhost") === "1";
const DELAYED_FORK = params.get("delayedfork") === "1";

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
const OTHER_HOST_ID = "other-host";
const VIEWER_ID = "viewer-1";
const TEAMMATE_ID = "teammate-1";
const NOW = Date.now();
const LONG_HOST_LABEL = "Very Long Engineering Workstation Name Production";

// The cloud chat list is asked only for a signed-in viewer.
useAuthStore.setState({
  status: "signed-in",
  contextMetadata: { userId: VIEWER_ID, username: VIEWER_ID },
});

recordNegotiatedHostManifest(HOST_ID, {
  ...manifestOf(BRANCH_COMPUTER_METHODS, {
    "epic.listCloudChats": { major: 1, minor: 3 },
    ...(DELAYED_FORK
      ? { "epic.listChatPublicationTargets": { major: 1, minor: 0 } }
      : {}),
  }),
  ...(RECOVERY
    ? {
        "epic.deletedArtifacts.list": { major: 2, minor: 0 },
        "epic.deletedArtifacts.read": { major: 2, minor: 0 },
        "epic.deletedArtifacts.revive": { major: 2, minor: 0 },
      }
    : {}),
});

const LOCAL_HOST: LocalHostSnapshot = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:1/rpc",
  version: "0.0.0-fixture",
  pid: 1,
  systemHostName: "fixture",
  displayName: "fixture",
  availability: "available",
};

function chat(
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
    ...patch,
  };
}

const CHATS: ReadonlyArray<ChatProjection> = [
  // Bots: two with chosen looks, one working, one archived.
  chat("bot-release", "Release helper", 90_000, {
    chatKind: "bot",
    appearance: { mark: { kind: "mascot", shape: "owl" }, color: "teal" },
  }),
  chat("bot-docs", "Docs writer", 80_000, { chatKind: "bot" }),
  chat("bot-triage", "Issue triage", 70_000, {
    chatKind: "bot",
    appearance: { mark: { kind: "mascot", shape: "fox" }, color: "amber" },
  }),
  chat("bot-retired", "Retired helper", 95_000, {
    chatKind: "bot",
    archivedAt: NOW - 1_000,
  }),
  // Threads: under bots, on another computer, of an archived bot, of no bot,
  // and archived.
  chat("thread-notes", "Changelog notes", 60_000, {
    chatKind: "thread",
    threadOf: "bot-release",
  }),
  chat("thread-rollout", "Staging rollout", 50_000, {
    chatKind: "thread",
    threadOf: "bot-docs",
    hostId: OTHER_HOST_ID,
  }),
  chat("thread-retro", "Quarter retro", 45_000, {
    chatKind: "thread",
    threadOf: "bot-retired",
  }),
  chat("thread-loose", "Loose thread", 40_000, {
    chatKind: "thread",
    threadOf: "bot-missing",
  }),
  chat("thread-closed", "Closed thread", 55_000, {
    chatKind: "thread",
    threadOf: "bot-release",
    archivedAt: NOW - 2_000,
  }),
];

function cloudRow(
  chatId: string,
  title: string,
  extra: Partial<CloudChatSummaryV17>,
): CloudChatSummaryV17 {
  return {
    identity: { taskId: EPIC_ID, chatId, ownerUserId: TEAMMATE_ID },
    ownerHostId: "teammate-host",
    createdAt: NOW - 120_000,
    visibility: "task",
    title,
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: NOW - 90_000,
    headSha256: null,
    publishedAt: NOW - 90_000,
    throughRecordSeq: null,
    isOwnedByViewer: false,
    publicId: null,
    ...extra,
  };
}

/** What the task's cloud list adds: a teammate's chats and the viewer's own from elsewhere. */
const CLOUD_ROWS: ReadonlyArray<CloudChatSummaryV17> = [
  cloudRow("cloud-roadmap", "Roadmap helper", { chatKind: "bot" }),
  cloudRow("cloud-question", "Which quarter first?", {
    chatKind: "thread",
    threadOf: "cloud-roadmap",
  }),
  cloudRow("cloud-laptop-bot", "Laptop bot", {
    chatKind: "bot",
    isOwnedByViewer: true,
    ownerHostId: OTHER_HOST_ID,
    identity: {
      taskId: EPIC_ID,
      chatId: "cloud-laptop-bot",
      ownerUserId: VIEWER_ID,
    },
  }),
  ...(DELAYED_FORK
    ? [
        cloudRow("bot-release", "Zyzzbot", {
          chatKind: "bot",
          isOwnedByViewer: true,
          ownerHostId: OTHER_HOST_ID,
          identity: {
            taskId: EPIC_ID,
            chatId: "bot-release",
            ownerUserId: VIEWER_ID,
          },
        }),
        cloudRow("bot-fork-clone", "Release helper", {
          chatKind: "bot",
          isOwnedByViewer: true,
          ownerHostId: HOST_ID,
          identity: {
            taskId: EPIC_ID,
            chatId: "bot-fork-clone",
            ownerUserId: VIEWER_ID,
          },
        }),
        cloudRow("post-1", "Incumbent", {
          chatKind: "thread",
          threadOf: "bot-release",
          isOwnedByViewer: true,
          ownerHostId: OTHER_HOST_ID,
          identity: {
            taskId: EPIC_ID,
            chatId: "post-1",
            ownerUserId: VIEWER_ID,
          },
        }),
      ]
    : []),
];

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
    userId: null,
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
  ...(DELAYED_FORK
    ? {
        chatRecordListAuthoritative: true,
        chatPublicationRedirectRevisionSupported: false,
      }
    : {}),
});
__setAgentActivityStateForTests(
  {
    [EPIC_ID]: {
      working: ["bot-docs"],
      turn: ["bot-docs"],
    },
  },
  "local",
  "connected",
);

function seedPane(): void {
  const tile =
    HANDOFF === null
      ? makeBlankTileRef()
      : {
          type: "chat" as const,
          id: "bot-docs",
          name: "Docs writer",
          hostId: HOST_ID,
          instanceId: "initial-chat",
        };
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
          tabInstanceIds: [tile.instanceId],
          activeTabId: tile.instanceId,
          previewTabId: null,
          activationHistory: [tile.instanceId],
        },
        tilesByInstanceId: { [tile.instanceId]: tile },
        sizesByGroupId: {},
      },
    },
  });
}
seedPane();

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

const queryClient = createPageQueryClient();
const runnerHost = new MockRunnerHost({
  signInUrl: "https://auth.traycer.invalid/sign-in",
  authnBaseUrl: "http://127.0.0.1:1",
  localHost: LOCAL_HOST,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const LONG_HOST_ENTRY: HostDirectoryEntry = {
  hostId: OTHER_HOST_ID,
  label: LONG_HOST_LABEL,
  kind: "remote",
  websocketUrl: "ws://127.0.0.1:9/other",
  version: "2.0.0",
  transportDialability: "dialable",
};
// Must keep one identity across renders: a new fetcher rebuilds the host runtime.
const fixtureRemoteFetcher: RemoteHostFetcher = () =>
  Promise.resolve({
    kind: "hosts",
    entries: LONG_HOST ? [LONG_HOST_ENTRY] : [],
  });
const PUBLICATION_REDIRECT_RESPONSE = {
  redirected: [{ chatId: "bot-release", publicationChatId: "bot-fork-clone" }],
};
let publicationRedirectResolved = false;
const pendingPublicationRedirects: (() => void)[] = [];

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "pane-opener-grid",
  extra: {
    "epic.listCloudChats": () => Promise.resolve({ chats: [...CLOUD_ROWS] }),
    ...(DELAYED_FORK
      ? {
          "epic.listChatPublicationTargets": () => {
            if (publicationRedirectResolved) {
              return Promise.resolve(PUBLICATION_REDIRECT_RESPONSE);
            }
            return new Promise((resolve) => {
              pendingPublicationRedirects.push(() => {
                resolve(PUBLICATION_REDIRECT_RESPONSE);
              });
            });
          },
        }
      : {}),
  },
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
    seedPane();
  },
  mountSecondInactivePane: () => {
    secondPane.mounted = true;
    for (const listener of secondPane.listeners) listener();
  },
  resolvePublicationRedirect: () => {
    publicationRedirectResolved = true;
    while (pendingPublicationRedirects.length > 0) {
      const release = pendingPublicationRedirects.shift();
      release?.();
    }
  },
  addLocalThreads: (botId: string, count: number, titlePrefix: string) => {
    const width = String(Math.max(count - 1, 0)).length;
    SESSION.store.setState((state) => {
      const nextIds = [...state.chats.allIds];
      const nextById = { ...state.chats.byId };
      for (let index = 0; index < count; index += 1) {
        const suffix = String(index).padStart(width, "0");
        const id = `local-thread-${botId}-${suffix}`;
        const title = count === 1 ? titlePrefix : `${titlePrefix} ${suffix}`;
        nextIds.push(id);
        nextById[id] = chat(id, title, 1_000 + index, {
          chatKind: "thread",
          threadOf: botId,
        });
      }
      return {
        chats: {
          allIds: nextIds,
          byId: nextById,
        },
      };
    });
  },
  renameBot: (botId: string, title: string) => {
    SESSION.store.setState((state) => {
      if (!Object.hasOwn(state.chats.byId, botId)) return state;
      const existing = state.chats.byId[botId];
      return {
        chats: {
          ...state.chats,
          byId: {
            ...state.chats.byId,
            [botId]: { ...existing, title },
          },
        },
      };
    });
  },
};

/**
 * The session's bearer, which the app's auth provider hands the host runtime;
 * without it the cloud chat list is never dispatched.
 */
export function RequestContext() {
  const binding = useHostBinding();
  useLayoutEffect(() => {
    binding?.hostClient.setRequestContext(
      createRendererContextFixture({ bearerToken: "pane-opener-grid-token" }),
    );
  }, [binding]);
  return null;
}

export function Pane() {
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

// Keep the task session mounted. Only the successor's presentation is
// controlled by the test. The real pane owns the opener and its inert state.
export function HandoffPanes() {
  const taskRouter = useRouter();
  const [kind, setKind] = useState<"ready" | "establishing">(
    HANDOFF === "establishing" ? "establishing" : "ready",
  );
  const root = useEpicCanvasStore(
    (state) => state.canvasByTabId[VIEW_TAB_ID]?.root,
  );
  useLayoutEffect(() => {
    window.__releaseOpenerHandoff = () => setKind("ready");
  }, []);
  return (
    <KeybindingProvider router={taskRouter}>
      <EpicSessionPresentationContext.Provider
        value={{
          kind,
          targetHostId: OTHER_HOST_ID,
          originalHostId: HOST_ID,
          retry: () => undefined,
          openOnOriginalHost: () => undefined,
        }}
      >
        <input data-testid="focus-control" aria-label="Other input" />
        <div
          data-testid="handoff-surface"
          data-session={kind}
          className="task-ground-scope canvas-token-scope flex h-full w-full"
        >
          {collectPanes(root ?? null).map((pane) => (
            <div key={pane.id} className="min-w-0 flex-1">
              <TabGroupView epicId={EPIC_ID} tabId={VIEW_TAB_ID} pane={pane} />
            </div>
          ))}
        </div>
      </EpicSessionPresentationContext.Provider>
    </KeybindingProvider>
  );
}

const FixturePage = () => (
  <QueryClientProvider client={queryClient}>
    <RunnerHostProvider runnerHost={runnerHost}>
      <HostRuntimeProvider
        registry={hostRpcRegistry}
        messengerFactory={messengerFactory}
        invalidator={null}
        requestId={null}
        remoteFetcher={fixtureRemoteFetcher}
        fallback={<div data-fixture-runtime-fallback />}
      >
        <LazyMotion features={domMax}>
          <TooltipProvider>
            <NotificationConsumptionContext.Provider value={() => undefined}>
              <EpicSessionContext.Provider value={SESSION}>
                <CommandPaletteRouterContext.Provider value={router}>
                  <DndContext>
                    <RequestContext />
                    {HANDOFF === null ? <Pane /> : <HandoffPanes />}
                  </DndContext>
                </CommandPaletteRouterContext.Provider>
              </EpicSessionContext.Provider>
            </NotificationConsumptionContext.Provider>
          </TooltipProvider>
        </LazyMotion>
      </HostRuntimeProvider>
    </RunnerHostProvider>
  </QueryClientProvider>
);

if (HANDOFF === null) {
  mountFixturePage(FixturePage);
} else {
  seedActiveEpicTabInTabsStore(VIEW_TAB_ID);
  useEpicCanvasStore.setState({ activeTabId: VIEW_TAB_ID });
  const root = createRootRoute({ component: FixturePage });
  const task = createRoute({
    getParentRoute: () => root,
    path: "/epics/$epicId/$tabId",
    component: () => null,
  });
  const taskRouter = createRouter({
    routeTree: root.addChildren([task]),
    history: createMemoryHistory({
      initialEntries: [`/epics/${EPIC_ID}/${VIEW_TAB_ID}`],
    }),
  });
  const container = document.getElementById("root");
  if (container === null) throw new Error("Missing pane opener root");
  createRoot(container).render(<RouterProvider router={taskRouter} />);
}
