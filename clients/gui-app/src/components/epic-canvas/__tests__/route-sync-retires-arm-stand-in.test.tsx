import { keylessDirectoryPq } from "@traycer-clients/shared/test-fixtures/remote-host-identity";
/**
 * A member creates a chat on a TEAM host. The create files a stand-in in the
 * open-epic store's chat table keyed by the CREATOR's user id; the chat the
 * host then publishes is environment-owned and reaches the renderer only
 * through the environment arm, as a `CloudChatSummary` whose owner is the
 * environment id. These tests drive the REAL open-epic store with
 * `useEpicRouteSynchronization` and the click path (`useEpicAgentOpenRef`) on
 * top of it, and fake only the pool stream at its hook boundary.
 */
import { createElement, type ReactNode } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import type { CompatibleChatRecordSummary } from "@traycer/protocol/host/epic/chat-records";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { poolEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { RemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import {
  type EpicRouteFocusIntent,
  useEpicRouteSynchronization,
} from "@/components/epic-canvas/hooks/use-epic-route-synchronization";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { selectUnfoldedCloudChats } from "@/lib/chats/unified-chat-list";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  answeringWorkspaceContext,
  createLaneSessionDriver,
  emptyWorkspaceContext,
  laneTask,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const EPIC_ID = "epic-arm-stand-in";
const TAB_ID = "tab-arm-stand-in";
const CREATOR = "user-a";
const ENV = "env_team";
const TEAM_HOST = "host-team";
const OTHER_HOST = "host-other";
const SESSION_HOST = "host-session";
const CHAT_ID = "chat-created";

const harness = vi.hoisted(() => ({
  armChats: [] as CloudChatSummary[],
  ownerReachability: "reachable" as "reachable" | "unreachable",
  /** The host list of a build with a pool; `null` in a build without one. */
  poolBuildHosts: null as ReadonlyArray<HostDirectoryEntry> | null,
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
  useRouter: () => ({
    history: {},
    state: { location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}` } },
  }),
}));

vi.mock("@/lib/persistent-history", () => ({
  getHistoryController: () => null,
}));

vi.mock("@/lib/canvas/tile-open/open-tile", () => ({
  MANUAL_TILE_OPEN: { createTab: true, pipOrigin: "manual" },
  commitWithoutNavigation: (
    _epicId: string,
    _tabId: string,
    prepare: () => unknown,
  ) => prepare(),
  openTileReportingPlacement: () => ({
    target: null,
    placement: { kind: "not-placed" },
  }),
}));

vi.mock("@/stores/epics/canvas/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/stores/epics/canvas/store")>();
  const canvasStore = {
    renameTab: () => undefined,
    applyNestedRouteFocus: () => true,
    closeCanvasTab: () => undefined,
    retireSeededOpenerPane: () => undefined,
    closedTilePayloadsByTabId: {},
    selfDeletedArtifactIds: new Set<string>(),
    unmarkArtifactSelfDeleted: vi.fn(),
    pendingCreateArtifactIds: new Set<string>(),
    canvasByTabId: {},
  };
  const emptyCanvas = {
    root: null,
    activePaneId: null,
    tilesByInstanceId: {},
    sizesByGroupId: {},
  };
  return {
    ...actual,
    useActiveEpicArtifactId: () => null,
    useEpicCanvas: () => emptyCanvas,
    useEpicCanvasStore: Object.assign(
      <T,>(selector: (store: typeof canvasStore) => T): T =>
        selector(canvasStore),
      { getState: () => canvasStore },
    ),
    useEpicTab: () => null,
  };
});

vi.mock("@/components/epic-canvas/hooks/use-canvas-host-id", () => ({
  useCanvasHostId: () => SESSION_HOST,
}));

vi.mock("@/hooks/epic/use-epic-session-host-client", () => ({
  useEpicSessionHostClient: () => null,
}));

vi.mock("@/hooks/epic/use-epic-session-host-id", () => ({
  useEpicSessionHostId: () => SESSION_HOST,
}));

vi.mock("@/lib/epic-auto-open", () => ({
  resolveAutoOpenTarget: () => null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
  useHostBinding: () =>
    harness.poolBuildHosts === null
      ? null
      : {
          directory: {
            findById: (hostId: string) =>
              harness.poolBuildHosts?.find((host) => host.hostId === hostId) ??
              null,
            onChange: () => ({ dispose: () => undefined }),
            hasConcludedDiscovery: () => true,
            awaitsFirstListing: () => false,
            hasFailedDiscovery: () => false,
          },
        },
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-rpc-routing",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@traycer-clients/shared/host-client/host-rpc-routing")
      >();
    return {
      ...actual,
      readProcessHostRpcTierPlan: () =>
        harness.poolBuildHosts === null
          ? actual.NO_POOL_HOST_RPC_TIER_PLAN
          : actual.createHostRpcTierPlan(poolEntry),
    };
  },
);

vi.mock("@/hooks/agent/use-host-reachability", () => ({
  useHostReachability: () => ({ status: harness.ownerReachability }),
}));

vi.mock("@/hooks/chats/use-host-refuses-epic-store", () => ({
  useHostRefusesEpicStore: () => false,
}));

// A SETTLED, successful, empty cloud list: the sweep waits for an answer.
vi.mock("@/hooks/chats/use-cloud-chat-queries", () => ({
  useCloudChatList: () => ({
    data: { chats: [] },
    isEnabled: true,
    isSuccess: true,
    isError: false,
    isPending: false,
    isFetching: false,
    error: null,
  }),
  useCloudChatHasCloudAuthorization: () => true,
  useCloudChatViewerId: () => "",
  isCloudChatListSettled: () => true,
  cloudChatListAuthorizesRecordSweep: () => true,
}));

// The external pool stream, faked at its hook boundary.
vi.mock("@/hooks/environment/use-environment-arms", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/environment/use-environment-arms")
  >()),
  useEnvironmentArmChatState: () => ({
    chats: harness.armChats,
    settled: true,
  }),
}));

function newSession(): OpenedStoreForTest {
  const lanes = createLaneSessionDriver({
    onLanesOpened: null,
    unaries: answeringWorkspaceContext(
      emptyWorkspaceContext({
        epicId: EPIC_ID,
        title: "Epic",
        permissionRole: "editor",
      }),
    ),
  });
  const handle = openStoreForTest({
    epicId: EPIC_ID,
    userId: CREATOR,
    factories: lanes.factories,
    writeCommand: null,
  });
  lanes.serve(laneTask({ title: "Epic", permissionRole: "editor" }));
  return handle;
}

function signedInAs(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: userId, email: `${userId}@example.com` },
      { userId, username: userId },
      [],
    );
}

function armRow(
  overrides: Partial<
    Pick<
      CloudChatSummary,
      "ownerHostId" | "headSha256" | "publishedAt" | "throughRecordSeq"
    >
  >,
): CloudChatSummary {
  return {
    identity: { taskId: EPIC_ID, chatId: CHAT_ID, ownerUserId: ENV },
    ownerHostId: TEAM_HOST,
    createdAt: 1,
    visibility: "task",
    title: "Served",
    isTitleEditedByUser: false,
    parentChatId: null,
    isArchived: false,
    runSettingsSummary: null,
    metadataUpdatedAt: 2,
    headSha256: "a".repeat(64),
    publishedAt: 3,
    throughRecordSeq: 1,
    isOwnedByViewer: false,
    ...overrides,
  };
}

const INTENT: EpicRouteFocusIntent = {
  epicId: EPIC_ID,
  tabId: TAB_ID,
  focusedAt: undefined,
  focusArtifactId: undefined,
  focusAgentPublicId: undefined,
  focusThreadId: undefined,
  focusPaneId: undefined,
  focusTileInstanceId: undefined,
};

function fileStandIn(handle: OpenedStoreForTest): void {
  handle.store.getState().beginPendingChatCreation({
    chatId: CHAT_ID,
    hostId: TEAM_HOST,
    parentChatId: null,
    title: "",
    ownerUserId: CREATOR,
  });
}

function beginStandIn(handle: OpenedStoreForTest): void {
  fileStandIn(handle);
  expect(handle.store.getState().chats.byId[CHAT_ID].userId).toBe(CREATOR);
}

function mountRouteSync(handle: OpenedStoreForTest) {
  const queryClient = createAppQueryClient();
  const wrapper = (props: { readonly children: ReactNode }): ReactNode =>
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: handle },
        props.children,
      ),
    );
  return renderHook(
    (intent: EpicRouteFocusIntent) => {
      useEpicRouteSynchronization(intent);
      const openRef = useEpicAgentOpenRef({
        epicId: EPIC_ID,
        nodeId: CHAT_ID,
        name: "Created chat",
      });
      return () => openRef().node;
    },
    { initialProps: INTENT, wrapper },
  );
}

/** What the arm serves for a chat whose host has not published a head yet. */
const NOT_PUBLISHED = {
  headSha256: null,
  publishedAt: null,
  throughRecordSeq: null,
} as const;

const SIBLING_ID = "chat-sibling";

/** A published arm row for a second chat, on the team host. */
function publishedSiblingRow(): CloudChatSummary {
  return {
    ...armRow({ ownerHostId: TEAM_HOST }),
    identity: { taskId: EPIC_ID, chatId: SIBLING_ID, ownerUserId: ENV },
  };
}

function fileSiblingStandIn(handle: OpenedStoreForTest): void {
  handle.store.getState().beginPendingChatCreation({
    chatId: SIBLING_ID,
    hostId: TEAM_HOST,
    parentChatId: null,
    title: "",
    ownerUserId: CREATOR,
  });
}

function siblingIsRetired(handle: OpenedStoreForTest): boolean {
  const chats = handle.store.getState().chats;
  return (
    !Object.hasOwn(chats.byId, SIBLING_ID) ||
    chats.byId[SIBLING_ID].userId !== CREATOR
  );
}

function standInSurvives(handle: OpenedStoreForTest): boolean {
  return !standInIsGone(handle);
}

function standInIsGone(handle: OpenedStoreForTest): boolean {
  const chats = handle.store.getState().chats;
  return (
    !Object.hasOwn(chats.byId, CHAT_ID) ||
    chats.byId[CHAT_ID].userId !== CREATOR
  );
}

/** Lets the route-sync effects run to quiescence before a "stays" claim. */
async function settle(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 50);
  });
}

let handle: OpenedStoreForTest;

beforeEach(() => {
  harness.armChats = [];
  harness.ownerReachability = "reachable";
  harness.poolBuildHosts = null;
  signedInAs(CREATOR);
  handle = newSession();
});

afterEach(() => {
  cleanup();
  handle.dispose();
  resetHostConnectionRegistryForTest();
  useAuthStore.getState().setSignedOut();
});

describe("route sync and the environment arm's copy of a just-created chat", () => {
  it("opens a projected environment-owned record live on its sleeping team sandbox with the owner key", () => {
    const sandbox: RemoteHostDirectoryEntry = {
      ...keylessDirectoryPq,
      hostId: TEAM_HOST,
      label: "Team sandbox",
      kind: "remote",
      websocketUrl: null,
      version: null,
      transportDialability: "not-dialable",
      owner: null,
      publicKey: "team-key",
      relayFuseGrace: false,
      remoteStatus: {
        connectivity: "offline",
        viewerReachability: "ok",
        clientCloud: "ok",
        updateState: "current",
        appVersion: null,
        lastSeenAt: null,
      },
      sandbox: {
        state: "suspended",
        frozen: false,
        profile: null,
        ownerTeamName: "Platform",
        ownerTeamId: "team-1",
      },
    };
    harness.poolBuildHosts = [sandbox];
    installHostConnectionRegistrySource({
      directory: {
        findById: (hostId) => (hostId === TEAM_HOST ? sandbox : null),
        onDirectoryChanged: () => ({ dispose: () => undefined }),
      },
      leases: null,
    });
    const environmentRow: CompatibleChatRecordSummary = {
      chatId: CHAT_ID,
      ownerUserId: ENV,
      originHostId: TEAM_HOST,
      title: "Environment chat",
      isTitleEditedByUser: false,
      parentChatId: null,
      createdAt: 1,
      updatedAt: 2,
      archived: false,
      archivedAt: null,
      runSettingsSummary: null,
      revision: 4,
      visibility: "private",
      origin: "own",
      docResident: false,
      evicted: false,
      pendingMove: false,
      ownerEpoch: 0,
      head: { headSha256: "a".repeat(64), throughRecordSeq: 1, publishedAt: 2 },
    };
    handle.store.getState().applyChatRecords([environmentRow], null);

    const view = mountRouteSync(handle);
    expect(view.result.current()).toMatchObject({
      type: "chat",
      id: CHAT_ID,
      hostId: TEAM_HOST,
      ownerUserId: ENV,
    });
  });

  it("retires the creator-keyed stand-in once the environment arm serves the same chat on the same host", async () => {
    beginStandIn(handle);
    harness.armChats = [armRow({ ownerHostId: TEAM_HOST })];

    mountRouteSync(handle);

    await waitFor(() => {
      expect(standInIsGone(handle)).toBe(true);
    });
  });

  it("the click no longer resolves to the creator-keyed copy", async () => {
    harness.ownerReachability = "unreachable";
    beginStandIn(handle);
    const row = armRow({ ownerHostId: TEAM_HOST });
    harness.armChats = [row];

    const view = mountRouteSync(handle);

    await waitFor(() => {
      view.rerender(INTENT);
      expect(view.result.current()).not.toMatchObject({
        type: "published-chat",
        ownerUserId: CREATOR,
      });
    });

    // The row the person clicks in the sidebar is the arm's, owned by the
    // environment, and it is not folded away behind a local entry.
    const unfolded = selectUnfoldedCloudChats({
      chats: harness.armChats,
      localChatIds: handle.store.getState().chats.allIds,
      publicationChatIdByChatId: new Map(),
    });
    expect(unfolded.map((chat) => chat.identity.ownerUserId)).toEqual([ENV]);
  });

  it("before first publication the stand-in stays and the click stays live", async () => {
    beginStandIn(handle);

    const view = mountRouteSync(handle);
    await settle();

    expect(handle.store.getState().chats.byId[CHAT_ID].userId).toBe(CREATOR);
    expect(view.result.current()).toMatchObject({
      type: "chat",
      id: CHAT_ID,
      hostId: TEAM_HOST,
    });
  });

  it("a metadata-only arm row (no published head) does not retire the stand-in", async () => {
    beginStandIn(handle);
    fileSiblingStandIn(handle);
    harness.armChats = [
      armRow({ ownerHostId: TEAM_HOST, ...NOT_PUBLISHED }),
      publishedSiblingRow(),
    ];

    mountRouteSync(handle);

    // The published sibling retiring proves the effect ran over this arm.
    await waitFor(() => {
      expect(siblingIsRetired(handle)).toBe(true);
    });
    expect(standInSurvives(handle)).toBe(true);
  });

  it("the first published head retires it", async () => {
    beginStandIn(handle);
    fileSiblingStandIn(handle);
    harness.armChats = [
      armRow({ ownerHostId: TEAM_HOST, ...NOT_PUBLISHED }),
      publishedSiblingRow(),
    ];
    const view = mountRouteSync(handle);
    await waitFor(() => {
      expect(siblingIsRetired(handle)).toBe(true);
    });
    expect(standInSurvives(handle)).toBe(true);

    harness.armChats = [
      armRow({ ownerHostId: TEAM_HOST }),
      publishedSiblingRow(),
    ];
    view.rerender(INTENT);

    await waitFor(() => {
      expect(standInIsGone(handle)).toBe(true);
    });
  });

  it("an arm row for the same chat on a DIFFERENT host does not retire the stand-in", async () => {
    beginStandIn(handle);
    // A sibling chat the arm DOES serve on its own host: its retirement proves
    // the effect has run over this arm before the other chat is read.
    handle.store.getState().beginPendingChatCreation({
      chatId: "chat-sibling",
      hostId: TEAM_HOST,
      parentChatId: null,
      title: "",
      ownerUserId: CREATOR,
    });
    harness.armChats = [
      armRow({ ownerHostId: OTHER_HOST }),
      {
        ...armRow({ ownerHostId: TEAM_HOST }),
        identity: { taskId: EPIC_ID, chatId: "chat-sibling", ownerUserId: ENV },
      },
    ];

    mountRouteSync(handle);

    await waitFor(() => {
      const chats = handle.store.getState().chats;
      expect(
        !Object.hasOwn(chats.byId, "chat-sibling") ||
          chats.byId["chat-sibling"].userId !== CREATOR,
      ).toBe(true);
    });
    expect(handle.store.getState().chats.byId[CHAT_ID].userId).toBe(CREATOR);
    expect(handle.store.getState().chats.byId[CHAT_ID].hostId).toBe(TEAM_HOST);
  });

  it("retires the stand-in when the arm row arrives after the hook mounted", async () => {
    beginStandIn(handle);
    const view = mountRouteSync(handle);
    await settle();
    expect(handle.store.getState().chats.byId[CHAT_ID].userId).toBe(CREATOR);

    harness.armChats = [armRow({ ownerHostId: TEAM_HOST })];
    view.rerender(INTENT);

    await waitFor(() => {
      expect(standInIsGone(handle)).toBe(true);
    });
  });

  it("retires a stand-in begun after the arm row is already present", async () => {
    harness.armChats = [armRow({ ownerHostId: TEAM_HOST })];
    mountRouteSync(handle);
    await settle();

    fileStandIn(handle);

    await waitFor(() => {
      expect(standInIsGone(handle)).toBe(true);
    });
  });
});
