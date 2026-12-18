import { useEffect, useState, type ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import {
  isSandboxFrozenInEffect,
  type SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
  type RemoteHostFetcher,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { SandboxRemoveOfflineDialog } from "@/components/hosts/sandbox-confirm-dialogs";
import { HostsListPane } from "@/components/settings/hosts/hosts-list";
import {
  buildHostsListPresentation,
  buildHostsPageRows,
  type HostsListPresentation,
} from "@/components/settings/hosts/hosts-page-model";
import { useSandboxDestroy } from "@/hooks/sandboxes/use-sandbox-destroy-mutation";
import {
  useSandboxDestroyBatch,
  type SandboxBatchResult,
  type SandboxDestroyBatchRequest,
} from "@/hooks/sandboxes/use-sandbox-destroy-batch-mutation";
import { clearAnsweredDestroyStates } from "@/hooks/sandboxes/record-answered-destroy-state";
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { HostDirectoryService } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEndedSandboxHostsStore } from "@/stores/sandboxes/ended-sandbox-hosts-store";
import type {
  HostListItem,
  HostListResponse,
  HostSandboxState,
} from "@traycer/protocol/host/host-status";
import type { EnvironmentHostRecordV13 } from "@traycer/protocol/host/environment/contracts";
import type {
  SandboxListResponse,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { UserSandboxCost } from "@traycer/protocol/host/sandbox-control";

const HOST = "sandbox-host";
const OTHER = "other-sandbox";
const VIEWER = "viewer";
const PERSONAL_ENVIRONMENT_ID = "env-personal";
const ROW_ID = `hosts-list-row-${HOST}`;
const ENV_HOST_KEY = [
  "host",
  "environment.host.list",
  { environmentId: PERSONAL_ENVIRONMENT_ID },
] as const;
const DESTROY_TARGET = {
  id: "sbx_1",
  hostId: HOST,
  displayName: "test-box",
};

const sources = vi.hoisted<{ binding: object | null }>(() => ({
  binding: null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));

interface EnvHostList {
  readonly hosts: readonly EnvironmentHostRecordV13[];
}

interface HeldList {
  readonly started: Promise<void>;
  readonly send: () => Promise<Extract<SandboxListFetchResult, { kind: "ok" }>>;
  readonly answer: (
    value: Extract<SandboxListFetchResult, { kind: "ok" }>,
  ) => void;
}

interface DestroyAnswer {
  readonly kind: "ok";
  readonly settled: true;
  readonly sandbox: SandboxSummary;
}

interface HeldDestroy {
  readonly started: Promise<void>;
  readonly send: () => Promise<DestroyAnswer>;
  readonly answer: (value: DestroyAnswer) => void;
}

interface PageHarness {
  readonly client: QueryClient;
  readonly directory: DirectoryDouble;
  readonly listKey: readonly unknown[];
  readonly registryKey: readonly unknown[];
  readonly release: () => void;
  armReads: (preReads: number) => void;
  refetchPicker: () => Promise<void>;
  /** The post-success sandbox-list refetch, once `listSandboxes` is entered. */
  listRead: () => Promise<void>;
  answerListEmpty: () => void;
  releaseDirectory: () => void;
  settleList: () => Promise<void>;
  /**
   * Resolves once `destroySandbox` is entered and its response is still held.
   * The mutation reaches that call only after `onMutate` yields, so this is
   * waited outside the `act` that started the press.
   */
  destroyStarted: () => Promise<void>;
  answerDestroy: () => void;
  /** Resolves the held registry refetch with the hosts table's old mirror. */
  answerRegistry: (state: HostSandboxState) => void;
  settleRegistry: () => Promise<void>;
}

let sandboxActions: {
  readonly destroy: () => Promise<boolean>;
  readonly batch: (
    request: SandboxDestroyBatchRequest,
  ) => Promise<readonly SandboxBatchResult[]>;
} | null = null;
let listedState: HostSandboxState = "awake";
let restoreListLayout: (() => void) | null = null;
let page: PageHarness | null = null;
const startedDirectories: HostDirectoryService[] = [];

function emptyEnvList(): Promise<EnvHostList> {
  return Promise.resolve({ hosts: [] });
}

const envHostQuery = queryOptions({
  queryKey: ENV_HOST_KEY,
  queryFn: emptyEnvList,
  enabled: false,
});

const hostPickerQuery = queryOptions({
  queryKey: ["host-picker"],
  queryFn: () => Promise.resolve([]),
});

/** The Hosts list the real scope hooks and the real destroy hooks paint. */
export function DestroyAnsweredList(): ReactNode {
  const options = useHostOptions();
  const sandboxList = useSandboxList();
  const env = useQuery(envHostQuery);
  const destroy = useSandboxDestroy(DESTROY_TARGET);
  const batch = useSandboxDestroyBatch();
  const [removeOpen, setRemoveOpen] = useState(false);
  useEffect(() => {
    sandboxActions = {
      destroy: () => destroy.mutateAsync(),
      batch: (request) => batch.mutateAsync(request),
    };
  }, [destroy, batch]);
  const presentation = presentationOf(
    options.hosts,
    sandboxList.data,
    env.data,
  );
  return (
    <>
      <HostsListPane
        presentation={presentation}
        selectedHostId={null}
        query=""
        differs={false}
        listSegment="sandboxes"
        canEdit
        reveal={null}
        onQueryChange={() => undefined}
        onToggleDiffers={() => undefined}
        onClearHostFilter={() => undefined}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={() => undefined}
        onOpenRemoveOffline={() => setRemoveOpen(true)}
      />
      <SandboxRemoveOfflineDialog
        targets={presentation.removableOfflineSandboxes}
        open={removeOpen}
        onOpenChange={setRemoveOpen}
      />
    </>
  );
}

function presentationOf(
  scopeHosts: readonly HostScopeOption[],
  list: SandboxListResponse | null | undefined,
  env: EnvHostList | undefined,
): HostsListPresentation {
  const rows = buildHostsPageRows({
    isTeamEnvironment: false,
    envRecords: env?.hosts ?? [],
    fallbackMembers: [],
    stillLocalRows: [],
    scopeHosts,
    listedSandboxes: list?.sandboxes ?? null,
    summaryByHostId: null,
  });
  return buildHostsListPresentation({
    envName: "Personal",
    envHosts: rows.envHosts,
    stillLocalHosts: [],
    query: "",
    differs: false,
    hostFilter: null,
    hostFilterLabel: null,
    stickHostId: null,
    summaryByHostId: null,
    listSegment: "sandboxes",
    suspendedExpanded: false,
    offlineShown: 10,
    localOfflineShown: false,
  });
}

class DirectoryDouble {
  entries: HostDirectoryEntry[];
  armed = false;
  waiters: Array<(entries: readonly HostDirectoryEntry[]) => void> = [];
  private readonly listeners = new Set<() => void>();
  private readonly readGate = Promise.withResolvers<void>();

  constructor(entry: HostDirectoryEntry) {
    this.entries = [entry];
  }

  snapshot(): readonly HostDirectoryEntry[] {
    return this.entries;
  }

  noteAnsweredSandboxState(hostId: string, state: HostSandboxState): void {
    this.entries = this.entries.map((entry) => noteEntry(entry, hostId, state));
    for (const listener of this.listeners) listener();
  }

  list(): Promise<readonly HostDirectoryEntry[]> {
    if (!this.armed) return Promise.resolve(this.snapshot());
    this.readGate.resolve();
    return new Promise((resolve) => {
      this.waiters.push(resolve);
    });
  }

  release(): void {
    const entries = this.snapshot();
    const waiting = this.waiters.splice(0);
    this.armed = false;
    for (const resolve of waiting) resolve(entries);
  }

  refresh(): void {
    return undefined;
  }

  findById(hostId: string): HostDirectoryEntry | null {
    return this.entries.find((entry) => entry.hostId === hostId) ?? null;
  }

  getLocalHostId(): string | null {
    return null;
  }

  getLocalEntry(): null {
    return null;
  }

  onChange(listener: () => void): { readonly dispose: () => void } {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  isRefreshing(): boolean {
    return false;
  }

  onRefreshStateChange(): { readonly dispose: () => void } {
    return { dispose: () => undefined };
  }

  /** Resolves when an armed `list()` is actually in flight. */
  readStarted(): Promise<void> {
    return this.readGate.promise;
  }
}

function noteEntry(
  entry: HostDirectoryEntry,
  hostId: string,
  state: HostSandboxState,
): HostDirectoryEntry {
  if (
    !isRemoteHostDirectoryEntry(entry) ||
    entry.hostId !== hostId ||
    entry.sandbox === null ||
    entry.sandbox.state === state
  ) {
    return entry;
  }
  const sandbox = entry.sandbox;
  const next: RemoteHostDirectoryEntry = {
    ...entry,
    sandbox: {
      state,
      frozen: isSandboxFrozenInEffect(state, sandbox.frozen),
      profile: sandbox.profile,
      ownerTeamName: sandbox.ownerTeamName,
      ownerTeamId: sandbox.ownerTeamId,
    },
  };
  return next;
}

function testRow(state: HostSandboxState): SandboxSummary {
  return sandboxSummaryFixture({
    hostId: HOST,
    displayName: "test-box",
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state,
  });
}

function listed(
  state: HostSandboxState,
): Extract<SandboxListFetchResult, { kind: "ok" }> {
  return { kind: "ok", response: { sandboxes: [testRow(state)] } };
}

function emptyList(): Extract<SandboxListFetchResult, { kind: "ok" }> {
  return { kind: "ok", response: { sandboxes: [] } };
}

function registryItem(hostId: string, name: string): HostListItem {
  return {
    hostId,
    displayName: name,
    kind: "sandbox",
    platform: "linux",
    publicKey: `key-${hostId}`,
    createdAt: "2026-10-28T00:00:00Z",
    updatePolicy: "manual",
    sandboxState: "awake",
    sandboxFrozen: false,
    status: {
      connectivity: "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.0.0",
      lastSeenAt: "2026-10-28T00:00:00Z",
    },
  };
}

function awakeRegistry(): HostListResponse {
  return registryWith("awake");
}

function registryWith(state: HostSandboxState): HostListResponse {
  const host = registryItem(HOST, "test-box");
  return {
    hosts: [{ ...host, sandboxState: state }, registryItem(OTHER, "other-box")],
  };
}

function sandboxRecord(state: HostSandboxState): EnvironmentHostRecordV13 {
  return {
    hostId: HOST,
    hostLabel: "test-box",
    hostPlatform: "linux",
    enrolledByUserId: VIEWER,
    kind: "sandbox",
    boundAt: 1,
    reachable: true,
    lastReportedAt: 1,
    applied: [],
    hasLocalRow: false,
    appVersion: "1.0.0",
    latestAvailableVersion: null,
    sandboxState: state,
    updatesExternallyManaged: false,
    overrideCount: 0,
  };
}

function holdList(): HeldList {
  const requested = Promise.withResolvers<void>();
  const response =
    Promise.withResolvers<Extract<SandboxListFetchResult, { kind: "ok" }>>();
  return {
    started: requested.promise,
    send: () => {
      requested.resolve();
      return response.promise;
    },
    answer: response.resolve,
  };
}

function destroyedAnswer(): DestroyAnswer {
  return {
    kind: "ok",
    settled: true,
    sandbox: testRow("destroyed"),
  };
}

function holdDestroy(): HeldDestroy {
  const requested = Promise.withResolvers<void>();
  const response = Promise.withResolvers<DestroyAnswer>();
  return {
    started: requested.promise,
    send: () => {
      requested.resolve();
      return response.promise;
    },
    answer: response.resolve,
  };
}

function runner(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://auth.traycer.invalid/sign-in",
    authnBaseUrl: "https://auth.traycer.invalid",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: false,
    traycerCli: null,
    hostManagement: null,
  });
}

function mountHarness(state: HostSandboxState): PageHarness {
  listedState = state;
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  const fake = createFakeSandboxBinding();
  const directory = new DirectoryDouble(sandboxHostEntry(HOST, null));
  const pendingRegistry: Array<(value: HostListResponse) => void> = [];
  let holdRegistry = false;
  let preReads = 0;
  let seenReads = 0;
  let listHold: HeldList | null = null;
  let destroyHold: HeldDestroy | null = null;
  const fetchRegisteredHosts = vi.fn<
    (era: AuthEra) => Promise<HostListResponse | null>
  >(() => {
    if (!holdRegistry) return Promise.resolve(awakeRegistry());
    return new Promise((resolve) => {
      pendingRegistry.push(resolve);
    });
  });
  const costs: UserSandboxCost = {
    sandboxes: [],
    awakeBurnMillicreditsPerHour: 0,
    todayYoursMillicredits: 0,
    todayByEnvironment: [],
  };
  const binding = {
    ...fake,
    auth: {
      ...fake.auth,
      currentAuthEra: (): AuthEra => ({
        identity: VIEWER,
        credentialGeneration: 1,
      }),
      fetchRegisteredHosts,
      getSandboxCosts: () => Promise.resolve({ kind: "ok" as const, costs }),
    },
    directory,
  };
  sources.binding = binding;
  binding.auth.listSandboxes.mockImplementation(() => {
    if (listHold === null) return Promise.resolve(listed(listedState));
    seenReads += 1;
    if (seenReads <= preReads) return Promise.resolve(listed(listedState));
    return listHold.send();
  });
  binding.auth.destroySandbox.mockImplementation(() => {
    if (destroyHold === null) return Promise.resolve(destroyedAnswer());
    return destroyHold.send();
  });
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Infinity },
    },
  });
  client.setQueryData(ENV_HOST_KEY, { hosts: [sandboxRecord("awake")] });
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  render(
    <HostRuntimeTestProvider>
      <QueryClientProvider client={client}>
        <RunnerHostContext value={runner()}>
          <DestroyAnsweredList />
        </RunnerHostContext>
      </QueryClientProvider>
    </HostRuntimeTestProvider>,
  );
  return {
    client,
    directory,
    listKey,
    registryKey,
    release: () => {
      holdRegistry = false;
      for (const resolve of pendingRegistry.splice(0)) resolve(awakeRegistry());
      listHold?.answer(emptyList());
      directory.release();
      client.clear();
    },
    armReads: (reads: number) => {
      holdRegistry = true;
      directory.armed = true;
      preReads = reads;
      seenReads = 0;
      listHold = holdList();
      destroyHold = holdDestroy();
    },
    refetchPicker: () =>
      client.refetchQueries({ queryKey: hostPickerQuery.queryKey }),
    listRead: () => {
      if (listHold === null) {
        throw new Error("the list hold is not armed");
      }
      return listHold.started;
    },
    answerListEmpty: () => {
      listHold?.answer(emptyList());
    },
    releaseDirectory: () => {
      directory.release();
    },
    settleList: () => settleQuery(client, listKey),
    destroyStarted: () => {
      if (destroyHold === null) {
        throw new Error("the destroy did not start");
      }
      return destroyHold.started;
    },
    answerDestroy: () => {
      if (destroyHold === null) {
        throw new Error("the destroy did not start");
      }
      destroyHold.answer(destroyedAnswer());
    },
    answerRegistry: (state: HostSandboxState) => {
      const waiting = pendingRegistry.splice(0);
      if (waiting.length === 0) {
        throw new Error("the stale hosts read did not land");
      }
      const mirror = registryWith(state);
      for (const resolve of waiting) resolve(mirror);
    },
    settleRegistry: () => settleQuery(client, registryKey),
  };
}

function settleQuery(
  client: QueryClient,
  queryKey: readonly unknown[],
): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      if (client.getQueryState(queryKey)?.fetchStatus === "fetching") return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = client.getQueryCache().subscribe(finish);
    finish();
  });
}

function paintState(mode: "single" | "batch" | "offline"): HostSandboxState {
  if (mode === "batch") return "suspended";
  if (mode === "offline") return "stopped";
  return "awake";
}

async function paint(
  mode: "single" | "batch" | "offline",
): Promise<PageHarness> {
  const harness = mountHarness(paintState(mode));
  page = harness;
  await screen.findByTestId(ROW_ID);
  await waitFor(() => {
    const registry = harness.client.getQueryData<HostListResponse>(
      harness.registryKey,
    );
    expect(
      registry?.hosts.find((host) => host.hostId === HOST)?.sandboxState,
    ).toBe("awake");
    const list = harness.client.getQueryData<SandboxListResponse>(
      harness.listKey,
    );
    expect(list?.sandboxes.some((row) => row.hostId === HOST)).toBe(true);
    // The list's word is what the headings must already show. An environment
    // record paints the row under Awake before that read lands.
    if (mode === "single") {
      expect(headingCount("Awake")).toBe("· 1");
    } else if (mode === "batch") {
      expect(headingCount("Suspended")).toBe("· 1");
      expect(headingCount("Awake")).toBe("· 0");
    } else {
      expect(headingCount("Offline")).toBe("· 1");
      expect(screen.getByTestId("hosts-remove-offline-sandboxes")).toBeTruthy();
    }
  });
  return harness;
}

function headingCount(title: string): string | null {
  const heading = screen.queryByText(title);
  return heading?.nextElementSibling?.textContent ?? null;
}

function assertNeverUnderAwake(): void {
  if (screen.queryByTestId(ROW_ID) !== null) {
    throw new Error("the destroyed sandbox is back under Awake");
  }
  const awake = headingCount("Awake");
  if (awake !== null && awake !== "· 0") {
    throw new Error("Awake still counts the destroyed sandbox");
  }
}

/**
 * Start the mutation and end `act` before anything waits on it. Awaiting the
 * mutation inside the `act` that starts it never settles: the query scheduler
 * is a microtask, and `act` will not flush one while its callback is waiting.
 */
function beginMutation<T>(run: () => Promise<T>): Promise<T> {
  const started: Promise<T>[] = [];
  act(() => {
    started.push(run());
  });
  const pending = started.at(0);
  if (pending === undefined) {
    throw new Error("the destroy did not start");
  }
  return pending;
}

/** Commit the render the mutation already wrote. Does not wait for a read. */
async function flushRender(): Promise<void> {
  await Promise.resolve();
  act(() => undefined);
}

async function answerHeldDestroy<T>(
  harness: PageHarness,
  pending: Promise<T>,
): Promise<T> {
  await harness.destroyStarted();
  harness.answerDestroy();
  return pending;
}

async function openRace(
  harness: PageHarness,
  mode: "single" | "batch",
): Promise<{ readonly picker: Promise<void> }> {
  harness.armReads(mode === "batch" ? 1 : 0);
  if (mode === "single") {
    const pending = beginMutation(() => actions().destroy());
    const destroyed = await answerHeldDestroy(harness, pending);
    await flushRender();
    expect(destroyed).toBe(true);
  } else {
    const pending = beginMutation(() =>
      actions().batch({
        startedBy: VIEWER,
        targets: [
          {
            sandboxId: DESTROY_TARGET.id,
            hostId: DESTROY_TARGET.hostId,
            name: DESTROY_TARGET.displayName,
          },
        ],
      }),
    );
    const results = await answerHeldDestroy(harness, pending);
    await flushRender();
    expect(results[0]?.outcome.kind).toBe("destroyed");
  }
  assertNeverUnderAwake();
  // Returning the refetch promise from this async function would await it.
  // That read stays pending until answerDirectory releases the directory.
  return { picker: harness.refetchPicker() };
}

function actions(): NonNullable<typeof sandboxActions> {
  if (sandboxActions === null) {
    throw new Error("Sandbox actions have not mounted");
  }
  return sandboxActions;
}

async function answerOmittingList(harness: PageHarness): Promise<void> {
  await harness.listRead();
  harness.answerListEmpty();
  await harness.settleList();
  await flushRender();
  const list = harness.client.getQueryData<SandboxListResponse>(
    harness.listKey,
  );
  if ((list?.sandboxes.length ?? 0) !== 0) {
    throw new Error("the omitting list read did not land");
  }
}

async function answerDirectory(
  harness: PageHarness,
  picker: Promise<void>,
): Promise<void> {
  await harness.directory.readStarted();
  harness.releaseDirectory();
  await picker;
  await flushRender();
}

function assertAnsweredRecords(harness: PageHarness): void {
  const entry = harness.directory
    .snapshot()
    .find((item) => item.hostId === HOST);
  if (
    entry === undefined ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.sandbox === null
  ) {
    throw new Error("the directory has no sandbox row for the destroyed host");
  }
  expect(entry.sandbox.state).toBe("destroyed");
  const registry = harness.client.getQueryData<HostListResponse>(
    harness.registryKey,
  );
  expect(
    registry?.hosts.find((host) => host.hostId === HOST)?.sandboxState,
  ).toBe("destroyed");
  expect(
    registry?.hosts.find((host) => host.hostId === OTHER)?.sandboxState,
  ).toBe("awake");
  const env = harness.client.getQueryData<EnvHostList>(ENV_HOST_KEY);
  expect(env?.hosts.find((host) => host.hostId === HOST)?.sandboxState).toBe(
    "destroyed",
  );
}

async function runRace(
  mode: "single" | "batch",
  order: "list-first" | "directory-first",
): Promise<void> {
  const harness = await paint(mode);
  const { picker } = await openRace(harness, mode);
  if (order === "list-first") {
    await answerOmittingList(harness);
    assertNeverUnderAwake();
    await answerDirectory(harness, picker);
  } else {
    await answerDirectory(harness, picker);
    assertNeverUnderAwake();
    await answerOmittingList(harness);
  }
  assertNeverUnderAwake();
  assertAnsweredRecords(harness);
}

function assertLeftTheOfflineList(): void {
  if (screen.queryByTestId(ROW_ID) !== null) {
    throw new Error("the destroyed sandbox is back under Offline");
  }
  const offline = headingCount("Offline");
  if (offline !== null && offline !== "· 0") {
    throw new Error("the destroyed sandbox is back under Offline");
  }
  if (screen.queryByTestId("hosts-remove-offline-sandboxes") !== null) {
    throw new Error("the destroyed sandbox is back under Offline");
  }
  if (screen.queryByTestId("hosts-segment-sandboxes") !== null) {
    throw new Error("the destroyed sandbox is back under Offline");
  }
}

function batchSettled(client: QueryClient): Promise<void> {
  return new Promise((resolve, reject) => {
    const unsubscribe = client.getMutationCache().subscribe((event) => {
      if (event.type !== "updated") return;
      const status = event.mutation.state.status;
      if (status === "success" && Array.isArray(event.mutation.state.data)) {
        unsubscribe();
        resolve();
        return;
      }
      if (status === "error") {
        unsubscribe();
        reject(new Error("the destroy failed"));
      }
    });
  });
}

async function runStaleMirror(): Promise<void> {
  const harness = await paint("offline");
  act(() => {
    fireEvent.click(screen.getByTestId("hosts-remove-offline-sandboxes"));
  });
  await act(async () => {
    await Promise.resolve();
  });
  const confirm = screen.getByTestId("confirm-action");
  if (!(confirm instanceof HTMLButtonElement) || confirm.disabled) {
    throw new Error("the remove dialog is not ready");
  }
  harness.armReads(1);
  const settled = batchSettled(harness.client);
  act(() => {
    fireEvent.click(confirm);
  });
  await harness.destroyStarted();
  harness.answerDestroy();
  await settled;
  await flushRender();
  assertLeftTheOfflineList();
  await answerOmittingList(harness);
  harness.answerRegistry("stopped");
  await harness.settleRegistry();
  await harness.client.fetchQuery({
    queryKey: ENV_HOST_KEY,
    queryFn: () => Promise.resolve({ hosts: [sandboxRecord("stopped")] }),
  });
  await flushRender();
  const registry = harness.client.getQueryData<HostListResponse>(
    harness.registryKey,
  );
  if (
    registry?.hosts.find((host) => host.hostId === HOST)?.sandboxState !==
    "stopped"
  ) {
    throw new Error("the stale hosts read did not land");
  }
  assertLeftTheOfflineList();
}

function paneHeight(element: Element): number {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll"
    ? 640
    : 36;
}

function restoreProperty(
  target: object,
  key: "getBoundingClientRect" | "offsetHeight" | "clientHeight",
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

function installListLayout(): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousOffset = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  const previousClient = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Element): DOMRect {
      return new DOMRect(0, 0, 280, paneHeight(this));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousOffset);
    restoreProperty(HTMLElement.prototype, "clientHeight", previousClient);
  };
}

describe("a destroy answer keeps the host list and the directory on one state", () => {
  beforeEach(() => {
    notifyManager.setScheduler(queueMicrotask);
    restoreListLayout = installListLayout();
  });

  afterEach(() => {
    cleanup();
    page?.release();
    page = null;
    sources.binding = null;
    sandboxActions = null;
    for (const directory of startedDirectories.splice(0)) directory.dispose();
    notifyManager.setScheduler(defaultScheduler);
    restoreListLayout?.();
    restoreListLayout = null;
    useAuthStore.setState(useAuthStore.getInitialState(), true);
    useEndedSandboxHostsStore.setState({ byHostId: {} });
    clearAnsweredDestroyStates();
  });

  it("drops the row at once when the omitting list read lands before the directory read", async () => {
    await runRace("single", "list-first");
  });

  it("drops the row at once when the directory read lands before the omitting list read", async () => {
    await runRace("single", "directory-first");
  });

  it("drops a batch row at once when the omitting list read lands first", async () => {
    await runRace("batch", "list-first");
  });

  it("drops a batch row at once when the directory read lands first", async () => {
    await runRace("batch", "directory-first");
  });

  it("drops a batch-dialog row when a later hosts read still says stopped", async () => {
    await runStaleMirror();
  });

  it("a later directory refresh replaces the noted destroy answer", async () => {
    const host = runner();
    const remoteFetcher: RemoteHostFetcher = () =>
      Promise.resolve({
        kind: "hosts",
        entries: [sandboxHostEntry(HOST, null)],
      });
    const directory = new HostDirectoryService({
      runnerHost: host,
      remoteFetcher,
      onRegistryPollTick: null,
      authContextId: null,
      credentialGeneration: null,
      localHostIdSeeder: () => Promise.resolve(null),
    });
    startedDirectories.push(directory);
    await directory.start();
    expect(sandboxStateOf(directory)).toBe("awake");
    directory.noteAnsweredSandboxState(HOST, "destroyed");
    expect(sandboxStateOf(directory)).toBe("destroyed");
    await directory.refresh();
    expect(sandboxStateOf(directory)).toBe("awake");
  });
});

function sandboxStateOf(directory: HostDirectoryService): string | null {
  const entry = directory.snapshot().find((item) => item.hostId === HOST);
  if (
    entry === undefined ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.sandbox === null
  ) {
    return null;
  }
  return entry.sandbox.state;
}
