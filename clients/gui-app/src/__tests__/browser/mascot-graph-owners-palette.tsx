import { useEffect, useRef, type ReactNode } from "react";
import { QueryClient, queryOptions, useQuery } from "@tanstack/react-query";
import { ReactFlowProvider, type NodeProps } from "@xyflow/react";
import * as Y from "yjs";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import type { ChatAppearance } from "@traycer/protocol/host/epic/chat-appearance";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import {
  CommandPaletteShell,
  RootView,
  type PaletteRootListProps,
} from "@/components/command-palette/command-palette-shell";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import {
  COMM_GRAPH_AGENT_NODE_TYPE,
  CommGraphAgentNodeView,
  type CommGraphAgentFlowNode,
  type CommGraphLocalAgentNodeData,
  type CommGraphPeerTaskNodeData,
} from "@/components/epic-canvas/comm-graph/comm-graph-agent-node";
import { CommGraphAgentDetailPanel } from "@/components/epic-canvas/comm-graph/comm-graph-agent-detail-panel";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { SwitcherBrowsersList } from "@/components/epic-canvas/mobile/switcher-browsers-list";
import {
  PrOwnerBadges,
  PrOwnerLabel,
} from "@/components/epic-canvas/pr/pr-owner-label";
import { BrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { AgentHoverTooltip } from "@/components/epic-canvas/sidebar/agent-hover-tooltip";
import { BrowsersPanelBody } from "@/components/epic-canvas/sidebar/epic-browser-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { SidebarProvider } from "@/components/ui/sidebar";
import { useHostBinding } from "@/lib/host";
import type { CommandContext, CommandItem } from "@/lib/commands/types";
import type { CommGraphAgentNode } from "@/lib/comm-graph/comm-graph-model";
import { authQueryKeys } from "@/lib/query-keys";
import {
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import {
  sessionInfo,
  tabInfo,
} from "@/lib/browser-view/sessions/__tests__/browser-session-test-kit";
import { useCommandPaletteStore } from "@/stores/command-palette/command-palette-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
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

/**
 * THE MARKS ON THE GRAPH, PR OWNERS, BROWSER DRIVERS AND THE PALETTE, in real
 * Chrome.
 *
 * By default one dark-theme gallery of the real components, a section per
 * surface (`[data-surface]`) and one `[data-item]` per node, chip, row or
 * trigger inside it, over one open task:
 *
 * - `n28-graph-node`: a graph node of a bot, a thread and a worker, and the
 *   peer-task stand-in (`stub`);
 * - `n29-graph-detail`: the agent detail panel's header of each;
 * - `n31-hover`: the hover triggers of each, whose portalled card the spec
 *   opens, as the plain label (`label-*`) and as the owner card (`card-*`);
 * - `n26-pr-owners`: the PR owner label of each, the chips of the three, the
 *   chips with an overflow list (`overflow`) and an unopenable chip;
 * - `n27-browser-drivers`: the browsers panel (`desktop`) and the phone's
 *   switcher list (`mobile`) over one set of browser tabs, each driven by a
 *   bot, a thread, a worker, two chats, or a chat the task does not place.
 *
 * With `?mode=palette` the real command palette is open instead, its "Bots"
 * group listing two bots of the open task: a Radix dialog portals, so it has
 * its own page.
 */

const EPIC_ID = "mascot-graph-epic";
const HOST_ID = "mascot-graph-host";
const VIEW_TAB_ID = "mascot-graph-tab";

const BOT_ID = "gp-bot";
const THREAD_ID = "gp-thread";
const WORKER_ID = "gp-worker";
const EXTRA_WORKER_ID = "gp-extra-worker";
const SECOND_WORKER_ID = "gp-second-worker";
const LEGACY_BOT_ID = "gp-legacy-bot";
const STRANGER_ID = "gp-stranger";
const PLANNER_ID = "gp-planner";

const OWN_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#e5484d",
};
const PLANNER_LOOK: ChatAppearance = {
  mark: { kind: "mascot", shape: "cat" },
  color: "#3e63dd",
};

const params = new URLSearchParams(window.location.search);
const PALETTE = params.get("mode") === "palette";

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

const META: SnapshotMetaEpic = {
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

const SESSION: OpenedStoreForTest = openFixtureSession({
  epicId: EPIC_ID,
  userId: null,
  meta: META,
  seedDoc: Y.encodeStateAsUpdate(new Y.Doc()),
});
handleHostIds.set(SESSION, HOST_ID);

function chatOf(
  id: string,
  title: string,
  kind: "bot" | "thread" | "agent",
  overrides: Parameters<typeof chatProjection>[1],
) {
  return chatProjection(id, {
    title,
    hostId: HOST_ID,
    userId: null,
    chatKind: kind,
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  });
}

const CHATS = [
  chatOf(BOT_ID, "Release helper", "bot", { appearance: OWN_LOOK }),
  chatOf(THREAD_ID, "Changelog thread", "thread", { threadOf: BOT_ID }),
  chatOf(WORKER_ID, "Test fixer", "agent", { parentId: BOT_ID }),
  chatOf(EXTRA_WORKER_ID, "Lint fixer", "agent", { parentId: BOT_ID }),
  chatOf(SECOND_WORKER_ID, "Doc fixer", "agent", { parentId: BOT_ID }),
  chatOf(PLANNER_ID, "Planning helper", "bot", { appearance: PLANNER_LOOK }),
  // A record that predates the per-chat host: its PR chip cannot be opened.
  chatOf(LEGACY_BOT_ID, "Legacy helper", "bot", {
    appearance: OWN_LOOK,
    hostId: null,
  }),
  // The same id lives on another host: this host's surfaces draw no mark.
  chatOf(STRANGER_ID, "Moved helper", "bot", { hostId: "mascot-other-host" }),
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

function Surface(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section
      data-surface={props.name}
      className="flex w-full flex-col gap-1.5 rounded-lg border border-border p-3"
    >
      <h2 className="text-ui-xs tracking-wider text-muted-foreground uppercase">
        {props.name}
      </h2>
      {props.children}
    </section>
  );
}

function Item(props: {
  readonly name: string;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div data-item={props.name} className="flex w-full items-center text-ui-sm">
      {props.children}
    </div>
  );
}

// N28: the graph nodes.

function nodeData(agentId: string, name: string): CommGraphLocalAgentNodeData {
  return {
    variant: "agent",
    epicId: EPIC_ID,
    agentId,
    kind: "chat",
    name,
    archived: false,
    hostStatus: "live",
    activityTier: null,
    searchMatched: false,
    searchHighlightNonce: 0,
    pulsing: false,
    onSelect: () => undefined,
  };
}

const STUB_DATA: CommGraphPeerTaskNodeData = {
  variant: "peer-task",
  agentId: "gp-foreign-agent",
  peerEpicId: "gp-peer-epic-123456789",
  name: "Task gp-peer-e",
  searchMatched: false,
  searchHighlightNonce: 0,
  pulsing: false,
};

function GraphNode(props: {
  readonly data: CommGraphLocalAgentNodeData | CommGraphPeerTaskNodeData;
}): ReactNode {
  const { data } = props;
  const flowProps: NodeProps<CommGraphAgentFlowNode> = {
    id: data.agentId,
    data,
    type: COMM_GRAPH_AGENT_NODE_TYPE,
    dragging: false,
    zIndex: 0,
    selectable: false,
    deletable: false,
    selected: false,
    draggable: false,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
  };
  return (
    <div className="w-full max-w-64">
      <CommGraphAgentNodeView {...flowProps} />
    </div>
  );
}

// N29: the detail panel headers.

function detailAgent(id: string, name: string): CommGraphAgentNode {
  return {
    id,
    kind: "chat",
    name,
    hostId: HOST_ID,
    parentId: null,
    harnessId: null,
    model: null,
    archived: false,
    archivedAt: null,
    createdAt: 1,
  };
}

function DetailPanel(props: { readonly agent: CommGraphAgentNode }): ReactNode {
  const never = (): boolean => false;
  const nothing = (): void => undefined;
  return (
    <div className="flex h-24 w-full overflow-hidden rounded-md border border-border">
      <CommGraphAgentDetailPanel
        agent={props.agent}
        epicId={EPIC_ID}
        agentNames={new Map()}
        events={[]}
        initialHistoryCaughtUp
        canOpenAgentForEvent={never}
        canJump={never}
        onJump={nothing}
        canJumpToSender={never}
        onJumpToSender={nothing}
        canJumpToCreated={never}
        onJumpToCreated={nothing}
        onOpenAgentId={nothing}
        onOpenAgent={nothing}
        onClose={nothing}
      />
    </div>
  );
}

// N31: the hover triggers.

function HoverTrigger(props: {
  readonly name: string;
  readonly nodeId: string;
  readonly nodeName: string;
  readonly hostId: string | null;
}): ReactNode {
  return (
    <Item name={props.name}>
      <AgentHoverTooltip
        trigger={
          <button
            type="button"
            className="rounded-md border border-border px-2 py-1 text-ui-xs"
          >
            {props.nodeName}
          </button>
        }
        epicId={EPIC_ID}
        nodeId={props.nodeId}
        nodeName={props.nodeName}
        hostId={props.hostId}
        ownerHostUnreachable={false}
        ownerKind="chat"
        roleClaims={[]}
        extraContent={null}
        side="bottom"
      />
    </Item>
  );
}

// N26: the PR owners.

function owner(ownerId: string): PrOwnerRef {
  return { ownerId, ownerKind: "chat" };
}

function Badges(props: {
  readonly owners: readonly PrOwnerRef[];
  readonly fallbackHostId: string | null;
}): ReactNode {
  return (
    <PrOwnerBadges
      owners={props.owners}
      epicId={EPIC_ID}
      fallbackHostId={props.fallbackHostId}
      className={undefined}
    />
  );
}

// N27: the browser tabs, each driven by the chats named.

const TAB_DRIVERS: ReadonlyArray<readonly [string, string, readonly string[]]> =
  [
    ["bot", "Bot page", [BOT_ID]],
    ["thread", "Thread page", [THREAD_ID]],
    ["worker", "Worker page", [WORKER_ID]],
    ["multi", "Shared page", [BOT_ID, WORKER_ID]],
    ["stranger", "Moved page", [STRANGER_ID]],
  ];

const BROWSER_SESSION = sessionInfo({
  sessionId: "gp-session",
  hostId: HOST_ID,
  profile: "primary",
  lastActivityAt: 2,
  runtime: { kind: "headless", revision: 0 },
  tabs: TAB_DRIVERS.map(([name, title, chatIds]) =>
    tabInfo({
      tabId: `gp-tab-${name}`,
      url: `https://${name}.example.com/page`,
      title,
      status: "ready",
      drivenBy: chatIds.map((chatId) => ({
        chatId,
        agentRunId: null,
        requestId: `req-${name}-${chatId}`,
      })),
    }),
  ),
});

const BROWSER_SESSIONS: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: true,
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 0,
  items: [BROWSER_SESSION],
  viewports: {},
  setViewport: () => Promise.reject(new Error("not used")),
  reportViewport: () => undefined,
  errorMessage: null,
  retry: () => undefined,
  openTab: () => Promise.reject(new Error("not used")),
  prepareOpenTab: () => {
    throw new Error("not used");
  },
  closeTab: () => Promise.reject(new Error("not used")),
  attachTab: () => Promise.reject(new Error("not used")),
  moveTab: () => Promise.reject(new Error("not used")),
};

const BROWSER_CATALOG = {
  status: "ready" as const,
  scope: "cloud" as const,
  records: [
    {
      epicId: EPIC_ID,
      hostId: HOST_ID,
      sessionId: BROWSER_SESSION.sessionId,
      inventoryRevision: 1,
      lastActivityAt: 2,
      tabs: BROWSER_SESSION.tabs.map((tab) => ({
        tabId: tab.tabId,
        title: tab.title ?? "",
        url: tab.url,
      })),
    },
  ],
  refetch: () => undefined,
};

useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
useEpicCanvasStore.setState({
  tabsById: {
    [VIEW_TAB_ID]: { tabId: VIEW_TAB_ID, epicId: EPIC_ID, name: "Fixture" },
  },
  openTabOrder: [VIEW_TAB_ID],
});

/** Answers the account's registered-hosts read, so no picker waits on the network. */
function RegistrySeed(props: { readonly children: ReactNode }): ReactNode {
  const binding = useHostBinding();
  const registry = useQuery(
    queryOptions({
      queryKey:
        binding === null
          ? authQueryKeys.registeredHostsMissing()
          : authQueryKeys.registeredHosts(binding.auth, null),
      queryFn: () => Promise.resolve({ hosts: [] }),
      enabled: binding !== null,
      staleTime: Infinity,
    }),
  );
  return binding === null || !registry.isSuccess ? null : props.children;
}

function BrowserBlock(): ReactNode {
  return (
    <BrowserCatalogContext.Provider value={BROWSER_CATALOG}>
      <BrowserSessionsContext.Provider value={BROWSER_SESSIONS}>
        <RootDndProvider>
          <Item name="desktop">
            <div
              data-fixture-desktop-list
              className="flex h-72 w-full max-w-80 flex-col overflow-y-auto rounded-md border border-border bg-background"
            >
              <SidebarProvider defaultOpen className="min-h-0 w-full flex-col">
                <BrowsersPanelBody epicId={EPIC_ID} tabId={VIEW_TAB_ID} />
              </SidebarProvider>
            </div>
          </Item>
          <Item name="mobile">
            <div
              data-fixture-mobile-list
              className="flex h-96 w-full max-w-[360px] flex-col overflow-hidden rounded-md border border-border bg-background"
            >
              <SwitcherBrowsersList
                epicId={EPIC_ID}
                tabId={VIEW_TAB_ID}
                onClose={() => undefined}
              />
            </div>
          </Item>
        </RootDndProvider>
      </BrowserSessionsContext.Provider>
    </BrowserCatalogContext.Provider>
  );
}

function Gallery(): ReactNode {
  return (
    <div className="min-h-safe-dvh w-full bg-canvas p-4 text-canvas-foreground">
      <div className="flex w-full max-w-[720px] flex-col gap-3">
        <Surface name="n28-graph-node">
          <ReactFlowProvider>
            <Item name="bot">
              <GraphNode data={nodeData(BOT_ID, "Release helper")} />
            </Item>
            <Item name="thread">
              <GraphNode data={nodeData(THREAD_ID, "Changelog thread")} />
            </Item>
            <Item name="worker">
              <GraphNode data={nodeData(WORKER_ID, "Test fixer")} />
            </Item>
            <Item name="stub">
              <GraphNode data={STUB_DATA} />
            </Item>
          </ReactFlowProvider>
        </Surface>
        <Surface name="n29-graph-detail">
          <Item name="bot">
            <DetailPanel agent={detailAgent(BOT_ID, "Release helper")} />
          </Item>
          <Item name="thread">
            <DetailPanel agent={detailAgent(THREAD_ID, "Changelog thread")} />
          </Item>
          <Item name="worker">
            <DetailPanel agent={detailAgent(WORKER_ID, "Test fixer")} />
          </Item>
        </Surface>
        <Surface name="n31-hover">
          <HoverTrigger
            name="label-bot"
            nodeId={BOT_ID}
            nodeName="Release helper"
            hostId={null}
          />
          <HoverTrigger
            name="label-thread"
            nodeId={THREAD_ID}
            nodeName="Changelog thread"
            hostId={null}
          />
          <HoverTrigger
            name="label-worker"
            nodeId={WORKER_ID}
            nodeName="Test fixer"
            hostId={null}
          />
          <HoverTrigger
            name="card-bot"
            nodeId={BOT_ID}
            nodeName="Release helper"
            hostId={HOST_ID}
          />
          <HoverTrigger
            name="card-thread"
            nodeId={THREAD_ID}
            nodeName="Changelog thread"
            hostId={HOST_ID}
          />
          <HoverTrigger
            name="card-worker"
            nodeId={WORKER_ID}
            nodeName="Test fixer"
            hostId={HOST_ID}
          />
        </Surface>
        <Surface name="n26-pr-owners">
          <Item name="label-bot">
            <PrOwnerLabel owner={owner(BOT_ID)} className={undefined} />
          </Item>
          <Item name="label-thread">
            <PrOwnerLabel owner={owner(THREAD_ID)} className={undefined} />
          </Item>
          <Item name="label-worker">
            <PrOwnerLabel owner={owner(WORKER_ID)} className={undefined} />
          </Item>
          <Item name="chips">
            <Badges
              owners={[owner(BOT_ID), owner(THREAD_ID), owner(WORKER_ID)]}
              fallbackHostId={null}
            />
          </Item>
          <Item name="overflow">
            <Badges
              owners={[
                owner(BOT_ID),
                owner(THREAD_ID),
                owner(WORKER_ID),
                owner(EXTRA_WORKER_ID),
                owner(SECOND_WORKER_ID),
              ]}
              fallbackHostId={null}
            />
          </Item>
          <Item name="unopenable">
            <Badges owners={[owner(LEGACY_BOT_ID)]} fallbackHostId={null} />
          </Item>
        </Surface>
        <Surface name="n27-browser-drivers">
          <BrowserBlock />
        </Surface>
      </div>
    </div>
  );
}

// The palette: the open task's two bots under "Bots".

const PALETTE_CTX: CommandContext = {
  pathname: "/",
  router: {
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
  },
  activeTabId: null,
  activeEpicId: EPIC_ID,
  focusedComposerKind: null,
  targetGroupId: null,
};

function botItem(
  chatId: string,
  label: string,
  appearance: ChatAppearance | null,
): CommandItem {
  return {
    id: `bot:${EPIC_ID}:${chatId}`,
    label,
    description: null,
    keywords: [],
    group: "bots",
    scope: "bots",
    shortcut: null,
    actionId: null,
    run: () => undefined,
    subpage: null,
    botMark: { chatId, appearance },
  };
}

function BotsRootList(props: PaletteRootListProps): ReactNode {
  return (
    <RootView
      {...props}
      items={[
        botItem(BOT_ID, "Release helper", OWN_LOOK),
        botItem(PLANNER_ID, "Planning helper", PLANNER_LOOK),
      ]}
      loading={false}
    />
  );
}

function PaletteOpener(): ReactNode {
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    useCommandPaletteStore.setState({
      open: true,
      query: "",
      recentIds: [],
      pinnedIds: [],
    });
  }, []);
  return <CommandPaletteShell ctx={PALETTE_CTX} RootList={BotsRootList} />;
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = new MockRunnerHost({
  signInUrl: "http://127.0.0.1:9/sign-in",
  authnBaseUrl: "http://127.0.0.1:9",
  localHost: {
    hostId: HOST_ID,
    websocketUrl: "ws://127.0.0.1:9/rpc",
    version: "2.0.0",
    pid: 4343,
    systemHostName: "mascot-graph-fixture",
    displayName: "mascot-graph-fixture",
    availability: "available",
  },
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
});
const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "mascot-graph-owners-palette",
  extra: {},
});

export function MascotGraphOwnersPaletteFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <RegistrySeed>
        <EpicSessionContext value={SESSION}>
          <SnapshotLoadingProvider
            value={{ snapshotLoaded: true, snapshotFetchError: null }}
          >
            <EpicViewTabContext value={VIEW_TAB_ID}>
              <TabHostContext value={HOST_ID}>
                {PALETTE ? <PaletteOpener /> : <Gallery />}
              </TabHostContext>
            </EpicViewTabContext>
          </SnapshotLoadingProvider>
        </EpicSessionContext>
      </RegistrySeed>
    </FixtureProviders>
  );
}

mountFixturePage(() => <MascotGraphOwnersPaletteFixture />);
