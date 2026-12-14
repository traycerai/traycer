import { useEffect, type ReactNode } from "react";
import { QueryClient } from "@tanstack/react-query";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { EpicStreamCallbacks } from "@traycer-clients/shared/host-transport/epic-stream-client";
import type { SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";
import type {
  EpicArtifactKind,
  TicketStatus,
} from "@traycer/protocol/common/registry";
import * as Y from "yjs";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { BrowserSessionsProvider } from "@/components/epic-canvas/renderers/browser-sessions-provider";
import { BrowserCatalogContext } from "@/components/epic-canvas/renderers/browser-catalog-context";
import {
  BrowserSessionsContext,
  type BrowserSessionsState,
} from "@/components/epic-canvas/renderers/browser-sessions-context";
import { RootDndProvider } from "@/components/epic-canvas/dnd/root-dnd-provider";
import { EpicSidebarColumn } from "@/components/epic-canvas/sidebar/epic-sidebar-column";
import { useArtifactReadStateStore } from "@/stores/epics/artifact-read-state-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  getOpenEpicRegistry,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { FixtureProviders } from "./chat-tree-fixture-providers";
import {
  createFixtureMessengerFactory,
  createFixtureRunnerHost,
  createFixtureSessionHostClient,
  mountFixturePage,
} from "./chat-tree-fixture-session";
import "@/lib/theme-applier";
import "@/index.css";

interface ArtifactsIndentProbe {
  readonly ready: true;
  readonly removeLastChild: () => void;
  readonly addChild: () => void;
  readonly setPendingRootCreate: (name: string | null) => void;
}

declare global {
  interface Window {
    __artifactsIndentProbe?: ArtifactsIndentProbe;
  }
}

interface FixtureArtifactSeed {
  readonly id: string;
  readonly kind: EpicArtifactKind;
  readonly title: string;
  readonly parentId: string | null;
  readonly ageMs: number;
  readonly status: TicketStatus | null;
  readonly unread: boolean;
}

const QUERY = new URLSearchParams(window.location.search);
const MODE = QUERY.get("mode") === "nested" ? "nested" : "flat";
const THEME = QUERY.get("theme");
if (THEME === "light" || THEME === "dark") {
  useSettingsStore.getState().setTheme(THEME);
}

const EPIC_ID = "artifacts-indent-epic";
const HOST_ID = "artifacts-indent-host";
const OWNER_ID = "artifacts-indent-owner";
const NOW = 1_770_000_000_000;

const FIRST_PARENT_ID = "art-release-plan";
const CHILD_ARTIFACT_ID = "art-rollback-steps";

const BASE_ARTIFACTS: ReadonlyArray<FixtureArtifactSeed> = [
  {
    id: FIRST_PARENT_ID,
    kind: "spec",
    title: "Release plan",
    parentId: null,
    ageMs: 60_000,
    status: null,
    unread: true,
  },
  {
    id: "art-auth-flow",
    kind: "spec",
    title: "Authentication flow",
    parentId: null,
    ageMs: 120_000,
    status: null,
    unread: false,
  },
  {
    id: "art-api-contract",
    kind: "ticket",
    title: "API contract updates",
    parentId: null,
    ageMs: 180_000,
    status: 1,
    unread: true,
  },
  {
    id: "art-migration-guide",
    kind: "spec",
    title: "Migration guide",
    parentId: null,
    ageMs: 240_000,
    status: null,
    unread: false,
  },
  {
    id: "art-qa-checklist",
    kind: "ticket",
    title: "QA checklist",
    parentId: null,
    ageMs: 300_000,
    status: 0,
    unread: false,
  },
  {
    id: "art-rollout-notes",
    kind: "story",
    title: "Rollout notes",
    parentId: null,
    ageMs: 360_000,
    status: 2,
    unread: true,
  },
];

const CHILD_ARTIFACT: FixtureArtifactSeed = {
  id: CHILD_ARTIFACT_ID,
  kind: "ticket",
  title: "Rollback steps",
  parentId: FIRST_PARENT_ID,
  ageMs: 30_000,
  status: 0,
  unread: true,
};

const INITIAL_ARTIFACTS: ReadonlyArray<FixtureArtifactSeed> =
  MODE === "nested" ? [...BASE_ARTIFACTS, CHILD_ARTIFACT] : BASE_ARTIFACTS;

const CHATS = [
  chatProjection("bot-planner", {
    title: "Release planner",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 180_000,
    updatedAt: NOW - 60_000,
  }),
  chatProjection("bot-reviewer", {
    title: "Review helper",
    hostId: HOST_ID,
    userId: OWNER_ID,
    chatKind: "bot",
    createdAt: NOW - 120_000,
    updatedAt: NOW - 30_000,
  }),
];

const CHATS_SLICE = {
  allIds: CHATS.map((chat) => chat.id),
  byId: Object.fromEntries(CHATS.map((chat) => [chat.id, chat])),
};

function encodeBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function makeMeta(): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: EPIC_ID,
      title: "Release work",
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

function makeArtifactMap(seed: FixtureArtifactSeed): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", seed.id);
  entry.set("kind", seed.kind);
  entry.set("title", seed.title);
  entry.set("parentId", seed.parentId);
  entry.set("createdAt", NOW - seed.ageMs);
  entry.set("updatedAt", NOW - seed.ageMs);
  if (seed.status !== null) {
    entry.set("status", seed.status);
  }
  return entry;
}

function seedDoc(items: ReadonlyArray<FixtureArtifactSeed>): Uint8Array {
  const donor = new Y.Doc();
  const epic = donor.getMap<unknown>("epic");
  const artifacts = new Y.Map<unknown>();
  epic.set("artifacts", artifacts);
  for (const item of items) {
    artifacts.set(item.id, makeArtifactMap(item));
  }
  return Y.encodeStateAsUpdate(donor);
}

function artifactsMap(doc: Y.Doc): Y.Map<unknown> {
  const epic = doc.getMap<unknown>("epic");
  const existing = epic.get("artifacts");
  if (existing instanceof Y.Map) return existing;
  const created = new Y.Map<unknown>();
  epic.set("artifacts", created);
  return created;
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});
const runnerHost = createFixtureRunnerHost();
recordNegotiatedHostManifest(HOST_ID, {
  "epic.createChat": { major: 1, minor: 6 },
});

const SESSION_HOST_CLIENT = createFixtureSessionHostClient({
  queryClient,
  requestId: () => "artifacts-indent-session",
  bearerToken: "tok-1",
  handlers: {},
});

const messengerFactory = createFixtureMessengerFactory({
  requestIdPrefix: "artifacts-indent",
  extra: {},
});

const capturedCallbacks: { value: EpicStreamCallbacks | null } = {
  value: null,
};
const streamClientFactory: EpicStreamClientFactory = (_id, callbacks) => {
  capturedCallbacks.value = callbacks;
  return {
    applyUpdate: () => undefined,
    awareness: () => undefined,
    applyArtifactRoomUpdate: () => undefined,
    artifactRoomAwareness: () => undefined,
    retryMigration: () => undefined,
    close: () => undefined,
  };
};

const SESSION = openStoreForTestAtHost(
  {
    epicId: EPIC_ID,
    userId: null,
    factories: { streamClientFactory, laneSelection: null },
    writeCommand: (_commandId, intent) => {
      if (intent.kind === "reparent-artifact") {
        SESSION.doc.transact(() => {
          const entry = artifactsMap(SESSION.doc).get(intent.artifactId);
          if (entry instanceof Y.Map) {
            entry.set("parentId", intent.parentId);
          }
        });
        ensureBotsSeeded();
      }
      return Promise.resolve({ hostId: HOST_ID });
    },
  },
  HOST_ID,
);

function ensureBotsSeeded(): void {
  if (SESSION.store.getState().chats.allIds.length === 0) {
    SESSION.store.setState({ chats: CHATS_SLICE });
  }
}

if (capturedCallbacks.value === null) {
  throw new Error("stream client factory not invoked");
}
capturedCallbacks.value.onSnapshot(makeMeta(), seedDoc(INITIAL_ARTIFACTS));
ensureBotsSeeded();
getOpenEpicRegistry().acquire(EPIC_ID, () => SESSION);
handleHostIds.set(SESSION, HOST_ID);

// Seed read state with only the read artifacts so the unread artifacts display
// their info-colored ArtifactUnreadMarker bar.
useArtifactReadStateStore.getState().seedEpicArtifacts(
  EPIC_ID,
  INITIAL_ARTIFACTS.filter((item) => !item.unread).map((item) => ({
    id: item.id,
    updatedAt: NOW - item.ageMs,
  })),
);

const BROWSER_SESSIONS: BrowserSessionsState = {
  hostId: HOST_ID,
  lifecycle: "live",
  inventoryReady: false,
  canMaterializeElectron: false,
  remoteDesktopAcceptance: null,
  remoteDesktopPlacementPending: false,
  reopenTabHere: null,
  openTabOnWindow: () => Promise.reject(new Error("not used")),
  prepareOpenTabOnWindow: () => {
    throw new Error("not used");
  },
  connectionGeneration: 0,
  items: [],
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
  records: [],
  refetch: () => undefined,
};

const VIEW_TAB_ID = useEpicCanvasStore
  .getState()
  .openEpicTab(EPIC_ID, "Release work");
useTabsStore.getState().ensurePresent({ kind: "epic", id: VIEW_TAB_ID });
useLeftPanelStore.getState().setActivePanelIdAndExpand(VIEW_TAB_ID, "bots");
if (MODE === "nested") {
  useEpicSidebarExpansionStore
    .getState()
    .expand(VIEW_TAB_ID, "artifacts", FIRST_PARENT_ID);
}

export function Column(): ReactNode {
  useEffect(() => {
    window.__artifactsIndentProbe = {
      ready: true,
      removeLastChild: () => {
        SESSION.doc.transact(() => {
          const artifacts = artifactsMap(SESSION.doc);
          const nestedIds: string[] = [];
          artifacts.forEach((value, key) => {
            if (value instanceof Y.Map && value.get("parentId") !== null) {
              nestedIds.push(key);
            }
          });
          for (const id of nestedIds) {
            artifacts.delete(id);
          }
        });
        ensureBotsSeeded();
      },
      addChild: () => {
        SESSION.doc.transact(() => {
          artifactsMap(SESSION.doc).set(
            CHILD_ARTIFACT_ID,
            makeArtifactMap(CHILD_ARTIFACT),
          );
        });
        ensureBotsSeeded();
        useEpicSidebarExpansionStore
          .getState()
          .expand(VIEW_TAB_ID, "artifacts", FIRST_PARENT_ID);
      },
      setPendingRootCreate: (name) => {
        if (name === null) {
          useLeftPanelStore
            .getState()
            .clearLocalRootCreatePending(EPIC_ID, "artifacts");
        } else {
          useLeftPanelStore
            .getState()
            .setLocalRootCreatePending(EPIC_ID, "artifacts", name);
        }
      },
    };
    return () => {
      window.__artifactsIndentProbe = undefined;
    };
  }, []);

  return (
    <div className="flex h-safe-dvh w-full bg-canvas text-canvas-foreground">
      <RootDndProvider>
        <EpicSidebarColumn epicId={EPIC_ID} tabId={VIEW_TAB_ID} side="left" />
        <main data-testid="artifacts-indent-main" className="min-w-0 flex-1" />
      </RootDndProvider>
    </div>
  );
}

export function ArtifactsListIndentFixture(): ReactNode {
  return (
    <FixtureProviders
      queryClient={queryClient}
      runnerHost={runnerHost}
      messengerFactory={messengerFactory}
    >
      <EpicSessionContext value={SESSION}>
        <EpicSessionHostClientContext value={SESSION_HOST_CLIENT}>
          <EpicViewTabContext value={VIEW_TAB_ID}>
            <TabHostContext value={HOST_ID}>
              <BrowserSessionsProvider epicId={EPIC_ID}>
                <BrowserCatalogContext.Provider value={BROWSER_CATALOG}>
                  <BrowserSessionsContext.Provider value={BROWSER_SESSIONS}>
                    <Column />
                  </BrowserSessionsContext.Provider>
                </BrowserCatalogContext.Provider>
              </BrowserSessionsProvider>
            </TabHostContext>
          </EpicViewTabContext>
        </EpicSessionHostClientContext>
      </EpicSessionContext>
    </FixtureProviders>
  );
}

mountFixturePage(() => <ArtifactsListIndentFixture />);
