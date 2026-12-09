import { afterEach, beforeEach, expect, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement, Fragment, type ReactNode } from "react";
import * as Y from "yjs";
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import {
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { settleProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { markTargetAnswer } from "@traycer/protocol/host-transport/remote/rpc-types";
import { type LocalHistoryReadResponse } from "@traycer/protocol/host/epic/local-history";
import {
  type BatchDeleteResponse,
  type ListTaskLight,
  type ListTasksResponse,
  updateEpicRequestSchema,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  type HistorySearchState,
  parseHistorySearch,
} from "@/lib/history-search";
import { Route as EpicsIndexRoute } from "@/routes/epics/index";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useAuthStore, type AuthState } from "@/stores/auth/auth-store";
import { HostRuntimeContext } from "@/lib/host/runtime";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AuthService } from "@/lib/auth/auth-service";
import { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useCloudEpicTasksPagesStore } from "@/stores/epics/cloud-epic-tasks-pages-store";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { type LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { __resetCloudEpicTasksClientsForTests } from "@/lib/cloud-epic-tasks-query/client-registry";
import { queryClient as appQueryClient } from "@/lib/query-client";
import { type HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { type EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import { registerEditableEpicSession } from "@/stores/epics/open-epic/test-support/editable-epic-session-fixture";
import {
  type WorktreeCleanupOutcome,
  type WorktreeCleanupRequest,
} from "@/lib/epics/run-worktree-cleanup";
import { type DurableStreamTransport } from "@/lib/host/durable-stream-transport";
import { EpicsListPanel } from "@/components/epics/epics-list-panel";
import { useHistoryTitleRename } from "@/components/epics/history-title-rename";
import { type HistoryItem } from "@/components/home/data/home-page.data";
import { TooltipProvider } from "@/components/ui/tooltip";
import { type BatchDeleteEpicVariables } from "@/hooks/epic/use-epic-batch-delete-mutation";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetHistoryContributionsForTests } from "@/lib/history-composition/history-local-contribution";
import {
  type ComputerLocalHomeHistoryRow,
  type PagePosition,
  completeLocalHistoryRead,
  computerDeleteOutcomes,
  computerLocalDeleteSuccess,
  computerLocalHomeRow,
  computerWorktreeEntryAt16,
  computerWorktreePageAt17,
  directHistoryGrant,
  organizationHistoryGrant,
  poolEnvironmentOwnedTaskAt19,
  poolDeleteOutcomes,
  poolListedTaskAt16,
  poolOwnerRefusal,
  settledPoolPageAt16,
  taskContextsAt14,
} from "@/lib/history-composition/test-support/history-wire-fixtures";
import { type SnapshotMetaEpic } from "@traycer/protocol/host/epic/snapshot-meta";

vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => {
    throw new Error("unexpected worktree cleanup in History routing test");
  },
}));

const historyViewportState = vi.hoisted(() => ({ isMobile: false }));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>();
  return {
    ...actual,
    useIsMobileViewport: () => historyViewportState.isMobile,
  };
});

const runWorktreeCleanupMock = vi.hoisted(() =>
  vi.fn<
    (
      openStreamTransport: (hostId: string) => DurableStreamTransport,
      request: WorktreeCleanupRequest,
    ) => Promise<WorktreeCleanupOutcome>
  >(),
);

vi.mock("@/lib/epics/run-worktree-cleanup", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/epics/run-worktree-cleanup")
  >()),
  runWorktreeCleanup: runWorktreeCleanupMock,
}));

const USER_ID = "history-peer-user";
const TEAM_HOST_ID = "history-team-computer";
const PERSONAL_HOST_ID = "history-personal-computer";
const emptyLocalHistory = completeLocalHistoryRead([], [], []);
const OWNER_DELETE_REFUSAL = poolOwnerRefusal;

const personalHost: HostDirectoryEntry = {
  ...remoteEntry(PERSONAL_HOST_ID, null),
  version: "99.0.0",
  owner: { kind: "user", id: USER_ID },
};
const teamHost: HostDirectoryEntry = {
  ...personalHost,
  hostId: TEAM_HOST_ID,
  owner: { kind: "team", id: "team-1", name: "Team" },
};

function localProcessSnapshot(hostId: string | null): LocalHostSnapshot | null {
  if (hostId === null) return null;
  return {
    hostId,
    websocketUrl: "ws://127.0.0.1:4917/rpc",
    version: "99.0.0",
    pid: 4242,
    systemHostName: "history-test-machine",
    displayName: "History test machine",
    availability: "available",
  };
}

async function mountServingPeer(
  peer:
    | { readonly kind: "pool" }
    | { readonly kind: "computer"; readonly hostId: string },
  additionalComputers: ReadonlyArray<string>,
  localHostId: string | null,
) {
  const readyComputers = peer.kind === "computer" ? [peer.hostId] : [];
  const computers = new Set([...readyComputers, ...additionalComputers]);
  const authority = mountTestSelectionAuthority({
    hosts: Array.from(computers, (hostId) => ({
      hostId,
      kind: hostId === localHostId ? ("local" as const) : ("remote" as const),
      route: hostId === localHostId ? "direct" : "relay",
      teamOwned: hostId === TEAM_HOST_ID,
    })),
    localHostId,
    readyComputers,
    savedPick:
      peer.kind === "computer" && peer.hostId !== localHostId
        ? peer.hostId
        : null,
  });
  if (peer.kind === "computer") {
    authority.connectComputer(peer.hostId);
    expect(await authority.activate(peer.hostId)).toEqual({ ok: true });
  }
  const expected =
    peer.kind === "pool"
      ? { kind: "pool" as const }
      : { kind: "computer" as const, hostId: peer.hostId };
  expect(authority.snapshot().servingPeer).toEqual(expected);
  return authority;
}

function makeWrapper(
  queryClient: QueryClient,
  binding: HostRuntimeBinding<typeof hostRpcRegistry>,
): ({ children }: { readonly children: ReactNode }) => ReactNode {
  return ({ children }) =>
    createElement(
      HostRuntimeContext.Provider,
      { value: binding },
      createElement(QueryClientProvider, { client: queryClient }, children),
    );
}

class HistoryRunnerHost extends MockRunnerHost {
  override readonly poolBaseUrl = poolEntry.websocketUrl ?? "";
}

const bindings: Array<HostRuntimeBinding<typeof hostRpcRegistry>> = [];

async function makeBinding(
  queryClient: QueryClient,
  messenger: MockHostMessenger<HostRpcRegistry>,
  localHostId: string | null,
  remoteHostsSnapshot: (() => ReadonlyArray<HostDirectoryEntry>) | undefined,
): Promise<HostRuntimeBinding<typeof hostRpcRegistry>> {
  const snapshot = remoteHostsSnapshot ?? (() => [teamHost, personalHost]);
  const knownHosts = snapshot();
  const localHost =
    knownHosts.find((entry) => entry.hostId === localHostId) ?? null;
  const remoteHosts = knownHosts.filter(
    (entry) => entry.hostId !== localHostId,
  );
  const runnerHost = new HistoryRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://authn.traycer.invalid",
    localHost: localProcessSnapshot(localHost?.hostId ?? null),
    hosts: remoteHosts,
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: localHost !== null,
    traycerCli: undefined,
  });
  const auth = new AuthService({ runnerHost });
  const directory = new HostDirectoryService({
    runnerHost,
    remoteFetcher: () =>
      Promise.resolve({ kind: "hosts", entries: snapshot() }),
    onRegistryPollTick: null,
    authContextId: null,
    credentialGeneration: null,
    localHostIdSeeder: null,
  });
  await directory.start();
  await directory.refresh();
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    onHostTokenRenewal: () => {},
    registry: hostRpcRegistry,
    messenger,
    singleAttemptMessenger: null,
    requestContextProvider: auth.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    connectionRegistry: null,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => useSelectionAuthorityStore.getState().effectiveHostId,
    servingDecision: () =>
      readHostServingDecision((hostId) => directory.findById(hostId)),
  });
  runtime.start();
  runtime.hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-token",
      identity: {
        userId: USER_ID,
        username: "History user",
        providerHandle: "history-user",
      },
    }),
  );
  const binding: HostRuntimeBinding<typeof hostRpcRegistry> = {
    runtime,
    hostClient: runtime.hostClient,
    directory,
    auth,
    hostId: null,
  };
  bindings.push(binding);
  return binding;
}

type HistoryPermission = NonNullable<
  NonNullable<ListTaskLight["epic"]>["permission"]
>;

function serverHistoryTaskLight(
  id: string,
  teamId: string | null,
  permission: HistoryPermission,
): ListTaskLight {
  if (teamId !== null && permission.organizationId !== teamId) {
    throw new Error("A team list row needs its matching organization grant");
  }
  return poolListedTaskAt16({
    id,
    title: id,
    grant: permission,
    pinned: false,
    updatedAt: 1,
  });
}

function directOwnerPermission(): HistoryPermission {
  return directHistoryGrant("owner", USER_ID);
}

function teamEditorPermission(): HistoryPermission {
  return organizationHistoryGrant("editor", "team-1", USER_ID);
}

function localHistoryTaskLight(
  id: string,
  recentAt: number,
): ComputerLocalHomeHistoryRow {
  return computerLocalHomeRow({
    id,
    title: id,
    recentAt,
    pinned: false,
    userId: USER_ID,
    createdAt: 1,
    updatedAt: 1,
  });
}

function historyRenameMessenger(
  requestId: string,
  poolRows: ReadonlyArray<ListTaskLight>,
  localRows: ReadonlyArray<ComputerLocalHomeHistoryRow>,
  updateTitleHandler:
    | (() => { updated: true } | Promise<{ updated: true }>)
    | undefined,
): MockHostMessenger<HostRpcRegistry> {
  return new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => requestId,
    handlers: {
      "epic.listTasks": () =>
        settledPoolHistoryPage(poolRows, false, undefined),
      "epic.localHistory.read": () =>
        completeLocalHistoryRead(localRows, [], []),
      "epic.updateTitle": updateTitleHandler ?? (() => ({ updated: true })),
    },
  });
}

function stageHistoryRenameMethods(hostIds: ReadonlyArray<string>): void {
  for (const hostId of hostIds) {
    recordNegotiatedHostManifest(hostId, {
      "epic.listTasks": { major: 1, minor: 6 },
      "epic.localHistory.read": { major: 1, minor: 0 },
      "epic.updateTitle": { major: 1, minor: 0 },
    });
  }
}

async function holdHistoryTaskTitle(epicId: string, hostId: string) {
  const writes: EpicWriteCommandIntent[] = [];
  const { handle } = registerEditableEpicSession({
    epicId,
    title: "Task title",
    userId: USER_ID,
    hostId,
    writes,
    deferWriteCompletion: true,
  });
  const intent = {
    kind: "update-epic-title",
    title: "In-flight task title",
    updatedAt: 2,
  } satisfies EpicWriteCommandIntent;
  const submission = handle.store.getState().submitWriteCommand(intent);
  if (submission === "busy") throw new Error("Expected an idle task title");
  expect(await submission).not.toBeNull();
  await waitFor(() => {
    const state = handle.store.getState();
    expect(state.writeCommands).toMatchObject([{ state: "pending", intent }]);
    expect(state.occupiedWriteFields["epic-title"]).toBe(true);
    expect(writes).toEqual([intent]);
  });
  return { handle, intent, writes };
}

function titleUpdateCalls(messenger: MockHostMessenger<HostRpcRegistry>) {
  return messenger.calls
    .filter((call) => call.method === "epic.updateTitle")
    .map((call) => ({
      hostId: call.authority.endpoint.hostId,
      epicDelta: updateEpicRequestSchema.parse(call.params).epicDelta,
    }));
}

async function beginDesktopHistoryRename(title: string): Promise<HTMLElement> {
  const row = (await screen.findAllByTestId("epics-list-row")).find((element) =>
    element.textContent.includes(title),
  );
  if (row === undefined) throw new Error(`missing History row for ${title}`);
  const card = within(row).getByTestId("epics-list-row-card");
  fireEvent.contextMenu(card);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename" }));
  const input = await screen.findByRole("textbox", {
    name: `Rename ${title}`,
  });
  return input;
}

function commitHistoryRename(input: HTMLElement, nextTitle: string): void {
  fireEvent.change(input, { target: { value: nextTitle } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function HistoryTitleRenameProbe(props: { readonly item: HistoryItem }) {
  const rename = useHistoryTitleRename(props.item, true);
  return createElement(
    Fragment,
    null,
    createElement(
      "button",
      { type: "button", onClick: rename.startEditing },
      "Rename title",
    ),
    rename.isEditing
      ? createElement("input", {
          "aria-label": "Rename title",
          ...rename.inputProps,
        })
      : null,
  );
}

function fireTouchPointer(
  card: Element,
  event: "pointerDown" | "pointerMove" | "pointerUp",
  clientX: number,
): void {
  const pointer = {
    pointerId: 7,
    pointerType: "touch",
    isPrimary: true,
    clientX,
    clientY: 100,
  };
  if (event === "pointerDown") fireEvent.pointerDown(card, pointer);
  else if (event === "pointerMove") fireEvent.pointerMove(card, pointer);
  else fireEvent.pointerUp(card, pointer);
}

async function renamePhoneHistoryRow(title: string, nextTitle: string) {
  const row = (await screen.findAllByTestId("epics-list-row")).find((element) =>
    element.textContent.includes(title),
  );
  if (row === undefined) throw new Error(`missing History row for ${title}`);
  const card = within(row).getByTestId("epics-list-row-card");
  fireTouchPointer(card, "pointerDown", 300);
  fireTouchPointer(card, "pointerMove", 220);
  fireTouchPointer(card, "pointerUp", 220);
  fireEvent.click(within(row).getByRole("button", { name: `Rename ${title}` }));
  const input = await within(row).findByRole("textbox", {
    name: `Rename ${title}`,
  });
  commitHistoryRename(input, nextTitle);
}

function settledPoolHistoryPage(
  tasks: readonly ListTaskLight[],
  hasMore: false,
  nextCursor: undefined,
): ListTasksResponse;
function settledPoolHistoryPage(
  tasks: readonly ListTaskLight[],
  hasMore: true,
  nextCursor: string,
): ListTasksResponse;
function settledPoolHistoryPage(
  tasks: readonly ListTaskLight[],
  hasMore: boolean,
  nextCursor: string | undefined,
): ListTasksResponse {
  let position: PagePosition;
  if (hasMore) {
    if (nextCursor === undefined) {
      throw new Error("A pool page with more results needs a cursor.");
    }
    position = { hasMore: true, nextCursor };
  } else {
    if (nextCursor !== undefined) {
      throw new Error("A final pool page cannot carry a cursor.");
    }
    position = { hasMore: false, nextCursor: undefined };
  }
  return settledPoolPageAt16(tasks, position, USER_ID);
}

function renderHistoryPanel(
  queryClient: QueryClient,
  binding: HostRuntimeBinding<typeof hostRpcRegistry>,
): void {
  renderHistoryPanelWithSearch(queryClient, binding, parseHistorySearch({}));
}

function renderHistoryPanelWithSearch(
  queryClient: QueryClient,
  binding: HostRuntimeBinding<typeof hostRpcRegistry>,
  routeSearch: HistorySearchState,
): void {
  const rootRoute = createRootRoute({ component: () => createElement(Outlet) });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () =>
      createElement(EpicsListPanel, {
        scope: "all",
        onScopeChange: () => {},
        variant: "page",
        className: undefined,
        onSelectEpic: null,
        onOpenItem: null,
        routeSearch,
        historyNowMs: null,
        autoFocusSearch: false,
      }),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    createElement(
      HostRuntimeContext.Provider,
      { value: binding },
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          TooltipProvider,
          null,
          createElement(RouterProvider, { router }),
        ),
      ),
    ),
  );
}

const CONTEXT_CLOUD_ROW_ID = "context-cloud-home-row";
const CONTEXT_LOCAL_ROW_ID = "context-local-home-row";
const CONTEXT_HISTORY_BRANCH = "feature/history-peer-evidence";
const MIXED_HISTORY_IDS = [
  "personal-cloud-row",
  "team-shared-cloud-row",
  "computer-local-row",
] as const;
const LOST_DELETE_REPLY =
  "No reply came back from the Traycer host, so this may or may not have gone through.";
const mixedDeleteCases = [
  {
    name: "retains a successful computer delete beside the pool refusal",
    failingPeerIds: [],
    summary: "Deleted 2 of 3; 1 failed.",
    unsupportedComputer: false,
    unknownCount: 0,
    description: OWNER_DELETE_REFUSAL("team-shared-cloud-row"),
    expectedResults: [
      { taskId: "personal-cloud-row", success: true, home: "cloud" },
      {
        taskId: "team-shared-cloud-row",
        success: false,
        home: "cloud",
        errorMessage: OWNER_DELETE_REFUSAL("team-shared-cloud-row"),
      },
      { taskId: "computer-local-row", success: true, home: "local" },
    ],
  },
  {
    name: "reports an unknown computer delete beside the pool refusal",
    failingPeerIds: [TEAM_HOST_ID],
    summary: "Deleted 1 of 2; 1 failed.",
    unsupportedComputer: false,
    unknownCount: 1,
    description: OWNER_DELETE_REFUSAL("team-shared-cloud-row"),
    expectedResults: [
      { taskId: "personal-cloud-row", success: true, home: "cloud" },
      {
        taskId: "team-shared-cloud-row",
        success: false,
        home: "cloud",
        errorMessage: OWNER_DELETE_REFUSAL("team-shared-cloud-row"),
      },
    ],
  },
  {
    name: "counts an unsupported computer delete as a definitive refusal",
    failingPeerIds: [TEAM_HOST_ID],
    summary: "Deleted 1 of 3; 2 failed.",
    unsupportedComputer: true,
    unknownCount: 0,
    description: `${OWNER_DELETE_REFUSAL("team-shared-cloud-row")} · ${HOST_UNSUPPORTED_MESSAGE}`,
    expectedResults: [
      { taskId: "personal-cloud-row", success: true, home: "cloud" },
      {
        taskId: "team-shared-cloud-row",
        success: false,
        home: "cloud",
        errorMessage: OWNER_DELETE_REFUSAL("team-shared-cloud-row"),
      },
      {
        taskId: "computer-local-row",
        success: false,
        errorMessage: HOST_UNSUPPORTED_MESSAGE,
      },
    ],
  },
] as const;

function receivedUnsupportedMethodError(
  requestId: string,
  method: string,
): HostRpcError {
  const error = new HostRpcError({
    code: "E_HOST_UNSUPPORTED",
    requestId,
    method,
    message: `Method '${method}' is not served by this host`,
    fatalDetails: null,
  });
  markTargetAnswer(error);
  return error;
}

function targetedTitleWriteError(
  requestId: string,
  code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN" | "E_WRITE_NOT_STARTED",
): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    {
      code,
      message:
        code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
          ? "The pool could not confirm whether the title was saved."
          : "The pool refused the title write before starting it.",
    },
    requestId,
    "epic.updateTitle",
  );
  markTargetAnswer(error);
  return error;
}

function targetedPinWriteError(
  requestId: string,
  code: "E_IDEMPOTENCY_OUTCOME_UNKNOWN" | "E_WRITE_NOT_STARTED",
): HostRpcError {
  const error = HostRpcError.fromWireEnvelope(
    {
      code,
      message:
        code === "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
          ? "The pool could not confirm whether the pin was saved."
          : "The pool refused the pin write before starting it.",
    },
    requestId,
    "epic.setPinned",
  );
  markTargetAnswer(error);
  return error;
}

function artifactTreeSnapshotMeta(epicId: string): SnapshotMetaEpic {
  return {
    schemaVersion: "1.0",
    epicLight: {
      id: epicId,
      title: "Artifact projection fixture",
      initialUserPrompt: "",
      ticketCount: 0,
      specCount: 0,
      storyCount: 0,
      reviewCount: 0,
      status: "open",
      createdAt: 0,
      updatedAt: 0,
      createdBy: "user",
      version: "1",
    },
    permissionRole: "editor",
    repos: [],
    workspaces: [],
    repoMapping: [],
    workspaceFolders: [],
    unresolvedRepos: [],
    hostStateVectorBase64: "AA==",
  };
}

function artifactTreeEntry(
  id: string,
  kind: string,
  title: string,
  parentId: string | null,
): Y.Map<unknown> {
  const entry = new Y.Map<unknown>();
  entry.set("id", id);
  entry.set("kind", kind);
  entry.set("title", title);
  entry.set("parentId", parentId);
  entry.set("createdAt", 1);
  entry.set("updatedAt", 1);
  entry.set("folderName", id);
  entry.set("createdManually", true);
  if (kind === "canvas") {
    entry.set("head", {
      files: {
        "index.html": {
          sha256: "a".repeat(64),
          byteLength: 1,
          mediaType: "text/html",
          status: "published",
        },
      },
      capturedAt: 1,
    });
  }
  return entry;
}

function mixedHistoryMessenger(
  requestId: string,
  failingPeerIds: ReadonlyArray<string>,
  unsupportedComputer: boolean,
  poolWireCode:
    | "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
    | "E_WRITE_NOT_STARTED"
    | undefined,
): MockHostMessenger<HostRpcRegistry> {
  return new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => requestId,
    handlers: {
      "epic.listTasks": (): ListTasksResponse =>
        settledPoolHistoryPage(
          [
            serverHistoryTaskLight(
              "personal-cloud-row",
              null,
              directOwnerPermission(),
            ),
            poolEnvironmentOwnedTaskAt19({
              id: "team-shared-cloud-row",
              title: "team-shared-cloud-row",
              grant: teamEditorPermission(),
              pinned: false,
              updatedAt: 1,
              createdBy: "environment-task-creator",
              ownerEnvironmentId: "environment-1",
            }),
          ],
          false,
          undefined,
        ),
      "epic.localHistory.read": () =>
        completeLocalHistoryRead(
          [localHistoryTaskLight("computer-local-row", 10)],
          [],
          [],
        ),
      "worktree.listAllForHost": () => computerWorktreePageAt17([]),
      "epic.batchDelete": ({ ids }) => {
        if (ids.includes("computer-local-row") && unsupportedComputer) {
          throw receivedUnsupportedMethodError(requestId, "epic.batchDelete");
        }
        if (
          ids.some((id) => id !== "computer-local-row") &&
          poolWireCode !== undefined
        ) {
          const error = HostRpcError.fromWireEnvelope(
            {
              code: poolWireCode,
              message:
                poolWireCode === "E_IDEMPOTENCY_OUTCOME_UNKNOWN"
                  ? "The pool could not confirm the delete outcome."
                  : "The pool refused the delete before starting it.",
            },
            requestId,
            "epic.batchDelete",
          );
          markTargetAnswer(error);
          throw error;
        }
        if (
          ids.includes("computer-local-row") &&
          failingPeerIds.includes(TEAM_HOST_ID)
        )
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            requestId,
            method: "epic.batchDelete",
            message:
              "WebSocket closed before next frame (code=1006, reason='')",
            fatalDetails: null,
          });
        if (
          ids.some((id) => id !== "computer-local-row") &&
          failingPeerIds.includes(POOL_HOST_ID)
        )
          throw new HostTransportFailureError({
            code: "RPC_ERROR",
            requestId,
            method: "epic.batchDelete",
            message: "Remote session dropped before the response arrived",
            fatalDetails: null,
          });
        if (ids.includes("computer-local-row")) {
          return computerLocalDeleteSuccess(ids);
        }
        return poolDeleteOutcomes(
          ids.filter((taskId) => taskId !== "computer-local-row"),
          ids.filter((taskId) => taskId === "team-shared-cloud-row"),
        );
      },
    },
  });
}

function contextHistoryMessenger(
  requestId: string,
  contextState: { cloudRowIsLocalHome: boolean },
  includePoolListedCloudRow: boolean,
): MockHostMessenger<HostRpcRegistry> {
  let requestIndex = 0;
  return new MockHostMessenger({
    registry: hostRpcRegistry,
    requestId: () => `${requestId}-${++requestIndex}`,
    handlers: {
      "epic.listTasks": (): ListTasksResponse =>
        settledPoolHistoryPage(
          includePoolListedCloudRow
            ? [
                serverHistoryTaskLight(
                  CONTEXT_CLOUD_ROW_ID,
                  null,
                  directOwnerPermission(),
                ),
              ]
            : [],
          false,
          undefined,
        ),
      "epic.localHistory.read": (): LocalHistoryReadResponse =>
        emptyLocalHistory,
      "worktree.listAllForHost": () =>
        computerWorktreePageAt17([
          computerWorktreeEntryAt16(
            CONTEXT_CLOUD_ROW_ID,
            CONTEXT_HISTORY_BRANCH,
          ),
          computerWorktreeEntryAt16(
            CONTEXT_LOCAL_ROW_ID,
            CONTEXT_HISTORY_BRANCH,
          ),
        ]),
      "epic.getTaskContexts": ({ taskIds }) => {
        const scenarios = taskIds.map((taskId) => {
          if (taskId === CONTEXT_LOCAL_ROW_ID) {
            return {
              kind: "local-home-found" as const,
              taskId,
              title: taskId,
              userId: USER_ID,
              recentAt: 10,
              pinned: false,
            };
          }
          if (taskId === CONTEXT_CLOUD_ROW_ID) {
            return contextState.cloudRowIsLocalHome
              ? {
                  kind: "local-home-found" as const,
                  taskId,
                  title: taskId,
                  userId: USER_ID,
                  recentAt: 10,
                  pinned: false,
                }
              : {
                  kind: "cloud-found" as const,
                  taskId,
                  title: taskId,
                  grant: organizationHistoryGrant("owner", "team-1", USER_ID),
                  recentAt: 10,
                  pinned: false,
                };
          }
          return { kind: "indeterminate" as const, taskId };
        });
        return taskContextsAt14(taskIds, scenarios);
      },
      "epic.batchDelete": ({ ids }) =>
        computerDeleteOutcomes(
          ids,
          contextState.cloudRowIsLocalHome
            ? [CONTEXT_CLOUD_ROW_ID, CONTEXT_LOCAL_ROW_ID]
            : [CONTEXT_LOCAL_ROW_ID],
        ),
    },
  });
}

async function expectTeamContextLookups(
  messenger: MockHostMessenger<HostRpcRegistry>,
): Promise<void> {
  await waitFor(() => {
    for (const method of ["worktree.listAllForHost", "epic.getTaskContexts"]) {
      expect(
        messenger.calls
          .filter((call) => call.method === method)
          .map((call) => call.authority.endpoint.hostId),
      ).toContain(TEAM_HOST_ID);
    }
  });
}

async function waitForDeleteConfirmationReady(): Promise<void> {
  await waitFor(() => {
    expect(
      screen.getByTestId("delete-tasks-confirm").getAttribute("disabled"),
    ).toBeNull();
  });
}

async function expectHistorySearchQuery(query: string): Promise<void> {
  const searchBox = await screen.findByRole("searchbox", {
    name: "Search tasks and messages",
  });
  if (!(searchBox instanceof HTMLInputElement))
    throw new Error("History search control is not an input");
  expect(searchBox.value).toBe(query);
}

function invokeHistoryLoader(
  queryClient: QueryClient,
  client: HostClient<typeof hostRpcRegistry>,
  hostId: string,
): void {
  const loader = EpicsIndexRoute.options.loader as (args: {
    readonly context: {
      readonly getHostClient: () => HostClient<typeof hostRpcRegistry>;
      readonly getAuthSnapshot: () => AuthState;
      readonly queryClient: QueryClient;
    };
    readonly deps: { readonly historySearch: HistorySearchState };
  }) => unknown;
  loader({
    context: {
      getHostClient: () => client.createRequesterForHostId(hostId),
      getAuthSnapshot: () => useAuthStore.getState(),
      queryClient,
    },
    deps: { historySearch: parseHistorySearch({}) },
  });
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolvePromise: ((value: T) => void) | undefined;
  const promise = new Promise<T>((resolve) => {
    resolvePromise = resolve;
  });
  if (resolvePromise === undefined) throw new Error("promise resolver missing");
  return { promise, resolve: resolvePromise };
}

function findBatchDeleteMutation(queryClient: QueryClient) {
  return queryClient
    .getMutationCache()
    .find<BatchDeleteResponse, HostRpcError, BatchDeleteEpicVariables>({
      mutationKey: ["epic.batchDelete"],
    });
}

beforeEach(() => {
  historyViewportState.isMobile = false;
  runWorktreeCleanupMock
    .mockReset()
    .mockResolvedValue({ removed: [], failed: [], uncertain: [] });
  onlineManager.setOnline(true);
  settleProcessHostRpcTierPlan(poolEntry);
  appQueryClient.clear();
  resetNegotiatedManifests();
  __resetHistoryContributionsForTests();
  useCloudEpicTasksPagesStore.setState({
    pagesByIdentity: {},
    generationByIdentity: {},
    identitiesWithDisplacedRowsPage: new Set(),
    deletedEpicIdsByScope: {},
  });
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedIn(
    {
      userId: USER_ID,
      userName: "History user",
      email: "history@example.com",
    },
    { userId: USER_ID, username: "history-user" },
    [],
  );
});

afterEach(() => {
  cleanup();
  historyViewportState.isMobile = false;
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
  __getOpenEpicRegistryForTests().disposeAll();
  for (const binding of bindings.splice(0)) {
    binding.runtime.dispose();
    binding.directory.dispose();
    binding.auth.dispose();
  }
  useSelectionAuthorityStore.getState().reset();
  useAuthStore.getState().setSignedOut();
  resetNegotiatedManifests();
  __resetCloudEpicTasksClientsForTests();
  appQueryClient.clear();
});

export {
  historyViewportState,
  USER_ID,
  TEAM_HOST_ID,
  PERSONAL_HOST_ID,
  mountServingPeer,
  makeBinding,
  serverHistoryTaskLight,
  directOwnerPermission,
  localHistoryTaskLight,
  historyRenameMessenger,
  stageHistoryRenameMethods,
  holdHistoryTaskTitle,
  titleUpdateCalls,
  beginDesktopHistoryRename,
  commitHistoryRename,
  HistoryTitleRenameProbe,
  renamePhoneHistoryRow,
  renderHistoryPanel,
  targetedTitleWriteError,
  emptyLocalHistory,
  makeWrapper,
  settledPoolHistoryPage,
  renderHistoryPanelWithSearch,
  CONTEXT_CLOUD_ROW_ID,
  CONTEXT_LOCAL_ROW_ID,
  CONTEXT_HISTORY_BRANCH,
  targetedPinWriteError,
  contextHistoryMessenger,
  expectTeamContextLookups,
  waitForDeleteConfirmationReady,
  expectHistorySearchQuery,
  invokeHistoryLoader,
  type Deferred,
  deferred,
  artifactTreeSnapshotMeta,
  artifactTreeEntry,
  personalHost,
  teamHost,
  MIXED_HISTORY_IDS,
  LOST_DELETE_REPLY,
  mixedDeleteCases,
  receivedUnsupportedMethodError,
  mixedHistoryMessenger,
  findBatchDeleteMutation,
  runWorktreeCleanupMock,
  OWNER_DELETE_REFUSAL,
  teamEditorPermission,
};
