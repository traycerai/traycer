import { useEffect, type ReactNode } from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthEra } from "@traycer-clients/shared/auth/request-context-provider";
import { isSandboxFrozenInEffect } from "@traycer-clients/shared/host-client/sandbox-control";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { RemoteHostFetcher } from "@traycer-clients/shared/host-client/remote-fetcher";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { sandboxHostEntry } from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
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
import { useSandboxList } from "@/hooks/sandboxes/use-sandbox-list-query";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { HostDirectoryService } from "@/lib/host";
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
  SandboxListFetchResult,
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
  readonly send: () => Promise<
    Extract<SandboxListFetchResult, { kind: "ok" }>
  >;
  readonly answer: (
    value: Extract<SandboxListFetchResult, { kind: "ok" }>,
  ) => void;
}

interface PageHarness {
  readonly client: QueryClient;
  readonly directory: DirectoryDouble;
  readonly listKey: readonly unknown[];
  readonly registryKey: readonly unknown[];
  readonly release: () => void;
  armReads: (preReads: number) => void;
  refetchPicker: () => Promise<void>;
  answerListEmpty: () => void;
  releaseDirectory: () => void;
  settleList: () => Promise<void>;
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

/** The Hosts list the real scope hooks and the real destroy hooks paint. */
export function DestroyAnsweredList(): ReactNode {
  const options = useHostOptions();
  const sandboxList = useSandboxList();
  const env = useQuery<EnvHostList>({
    queryKey: ENV_HOST_KEY,
    queryFn: emptyEnvList,
    enabled: false,
  });
  const destroy = useSandboxDestroy(DESTROY_TARGET);
  const batch = useSandboxDestroyBatch();
  useEffect(() => {
    sandboxActions = {
      destroy: () => destroy.mutateAsync(),
      batch: (request) => batch.mutateAsync(request),
    };
  }, [destroy, batch]);
  return (
    <HostsListPane
      presentation={presentationOf(options.hosts, sandboxList.data, env.data)}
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
      onOpenRemoveOffline={() => undefined}
    />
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

  constructor(entry: HostDirectoryEntry) {
    this.entries = [entry];
  }

  snapshot(): readonly HostDirectoryEntry[] {
    return this.entries;
  }

  noteAnsweredSandboxState(hostId: string, state: HostSandboxState): void {
    this.entries = this.entries.map((entry) =>
      noteEntry(entry, hostId, state),
    );
    for (const listener of this.listeners) listener();
  }

  list(): Promise<readonly HostDirectoryEntry[]> {
    if (!this.armed) return Promise.resolve(this.snapshot());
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
  return {
    ...entry,
    sandbox: {
      ...entry.sandbox,
      state,
      frozen: isSandboxFrozenInEffect(state, entry.sandbox.frozen),
    },
  };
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
  return {
    hosts: [registryItem(HOST, "test-box"), registryItem(OTHER, "other-box")],
  };
}

function sandboxRecord(): EnvironmentHostRecordV13 {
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
    sandboxState: "awake",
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
  const fetchRegisteredHosts = vi.fn<(era: AuthEra) => Promise<HostListResponse | null>>(
    () => {
      if (!holdRegistry) return Promise.resolve(awakeRegistry());
      return new Promise((resolve) => {
        pendingRegistry.push(resolve);
      });
    },
  );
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
  binding.auth.destroySandbox.mockImplementation(() =>
    Promise.resolve({
      kind: "ok",
      settled: true,
      sandbox: testRow("destroyed"),
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0, staleTime: Infinity } },
  });
  client.setQueryData(ENV_HOST_KEY, { hosts: [sandboxRecord()] });
  const listKey = sandboxQueryKeys.list(binding.auth, VIEWER);
  const registryKey = authQueryKeys.registeredHosts(binding.auth, VIEWER);
  render(
    <QueryClientProvider client={client}>
      <RunnerHostContext value={runner()}>
        <DestroyAnsweredList />
      </RunnerHostContext>
    </QueryClientProvider>,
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
    },
    refetchPicker: () => client.refetchQueries({ queryKey: ["host-picker"] }),
    answerListEmpty: () => {
      listHold?.answer(emptyList());
    },
    releaseDirectory: () => {
      directory.release();
    },
    settleList: () => settleQuery(client, listKey),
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

async function paint(mode: "single" | "batch"): Promise<PageHarness> {
  const harness = mountHarness(mode === "batch" ? "suspended" : "awake");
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
    } else {
      expect(headingCount("Suspended")).toBe("· 1");
      expect(headingCount("Awake")).toBe("· 0");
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
 * Start `run` inside `act`, then wait for it only after that `act` has
 * returned. Awaiting the mutation in the same `act` that starts it never
 * settles: the query scheduler is a microtask, and `act` will not flush one
 * while its own callback is waiting for it.
 */
async function finishAct<T>(run: () => Promise<T>): Promise<T> {
  const completion = Promise.withResolvers<T>();
  await act(async () => {
    void run().then(completion.resolve, completion.reject);
    await Promise.resolve();
  });
  const result = await completion.promise;
  await act(async () => {
    await Promise.resolve();
  });
  return result;
}

async function openRace(
  harness: PageHarness,
  mode: "single" | "batch",
): Promise<Promise<void>> {
  harness.armReads(mode === "batch" ? 1 : 0);
  if (mode === "single") {
    expect(await finishAct(() => actions().destroy())).toBe(true);
  } else {
    const results = await finishAct(() =>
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
    expect(results[0]?.outcome.kind).toBe("destroyed");
  }
  assertNeverUnderAwake();
  await waitFor(() => {
    expect(
      harness.directory.waiters.length + listReadsStarted(harness),
    ).toBeGreaterThan(0);
  });
  const picker = harness.refetchPicker();
  await waitFor(() => {
    expect(harness.directory.waiters.length).toBeGreaterThan(0);
  });
  return picker;
}

function listReadsStarted(harness: PageHarness): number {
  const state = harness.client.getQueryState(harness.listKey);
  return state?.fetchStatus === "fetching" ? 1 : 0;
}

function actions(): NonNullable<typeof sandboxActions> {
  if (sandboxActions === null) {
    throw new Error("Sandbox actions have not mounted");
  }
  return sandboxActions;
}

async function answerOmittingList(harness: PageHarness): Promise<void> {
  harness.answerListEmpty();
  await harness.settleList();
  await act(async () => {
    await Promise.resolve();
  });
  await waitFor(() => {
    const list = harness.client.getQueryData<SandboxListResponse>(
      harness.listKey,
    );
    expect(list?.sandboxes ?? []).toEqual([]);
  });
}

async function answerDirectory(
  harness: PageHarness,
  picker: Promise<void>,
): Promise<void> {
  harness.releaseDirectory();
  await picker;
  await act(async () => {
    await Promise.resolve();
  });
}

function assertAnsweredRecords(harness: PageHarness): void {
  const entry = harness.directory
    .snapshot()
    .find((item) => item.hostId === HOST);
  expect(
    entry !== undefined &&
      isRemoteHostDirectoryEntry(entry) &&
      entry.sandbox !== null &&
      entry.sandbox.state,
  ).toBe("destroyed");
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
  const picker = await openRace(harness, mode);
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
