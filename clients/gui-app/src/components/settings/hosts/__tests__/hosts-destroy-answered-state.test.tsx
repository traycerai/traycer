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
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
  type RemoteHostFetchOutcome,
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
import { answeredDestroyState } from "@/hooks/sandboxes/record-answered-destroy-state";
import {
  sandboxListReadSequence,
  useSandboxList,
} from "@/hooks/sandboxes/use-sandbox-list-query";
import { registerHostPickerDirectory } from "@/hooks/host/use-host-picker-list";
import { createFakeSandboxBinding } from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { HostDirectoryService } from "@/lib/host";
import { HostRuntimeTestProvider } from "@/lib/host/__tests__/host-runtime-test-provider";
import { authQueryKeys, sandboxQueryKeys, uiQueryKeys } from "@/lib/query-keys";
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
  UserSandboxCost,
} from "@traycer/protocol/host/sandbox-control";
import { installListLayout } from "./hosts-list-layout";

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
const HEADINGS = ["Awake", "Suspended", "Offline"] as const;

const sources = vi.hoisted<{ binding: object | null }>(() => ({
  binding: null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostBinding: () => sources.binding,
}));

type ListOk = Extract<SandboxListFetchResult, { kind: "ok" }>;

interface EnvHostList {
  readonly hosts: readonly EnvironmentHostRecordV13[];
}

interface DestroyAnswer {
  readonly kind: "ok";
  readonly settled: boolean;
  readonly sandbox: SandboxSummary;
}

/** One call held until the test answers it. */
interface Gate<T> {
  /** Resolves once the call is out. */
  readonly sent: Promise<void>;
  readonly send: () => Promise<T>;
  readonly answer: (value: T) => void;
}

function gate<T>(): Gate<T> {
  const sent = Promise.withResolvers<void>();
  const response = Promise.withResolvers<T>();
  return {
    sent: sent.promise,
    send: () => {
      sent.resolve();
      return response.promise;
    },
    answer: response.resolve,
  };
}

/**
 * Calls answered in the order they are made: a queued hold keeps its call
 * out until the test answers it, a queued pass and an empty queue answer at
 * once with the server's current value.
 */
class Reads<T> {
  private readonly queue: Array<Gate<T> | null> = [];
  private readonly holds: Gate<T>[] = [];
  private readonly current: () => T;

  constructor(current: () => T) {
    this.current = current;
  }

  pass(): void {
    this.queue.push(null);
  }

  hold(): Gate<T> {
    const next = gate<T>();
    this.queue.push(next);
    this.holds.push(next);
    return next;
  }

  call(): Promise<T> {
    const next = this.queue.shift();
    if (next === undefined || next === null) {
      return Promise.resolve(this.current());
    }
    return next.send();
  }

  /** Answers every hold so no test leaves a call pending for the next. */
  drain(): void {
    this.queue.length = 0;
    for (const held of this.holds.splice(0)) held.answer(this.current());
  }
}

interface Harness {
  readonly client: QueryClient;
  readonly directory: HostDirectoryService;
  readonly listKey: readonly unknown[];
  readonly registryKey: readonly unknown[];
  readonly pickerKey: readonly unknown[];
  readonly lists: Reads<ListOk>;
  readonly registry: Reads<HostListResponse>;
  readonly destroys: Reads<DestroyAnswer>;
  readonly directoryReads: Reads<RemoteHostFetchOutcome>;
}

type Mode = "single" | "batch" | "offline";

let sandboxActions: {
  readonly destroy: () => Promise<boolean>;
  readonly batch: (
    request: SandboxDestroyBatchRequest,
  ) => Promise<readonly SandboxBatchResult[]>;
} | null = null;
let restoreListLayout: (() => void) | null = null;
let page: Harness | null = null;
const startedDirectories: HostDirectoryService[] = [];

function emptyEnvList(): Promise<EnvHostList> {
  return Promise.resolve({ hosts: [] });
}

const envHostQuery = queryOptions({
  queryKey: ENV_HOST_KEY,
  queryFn: emptyEnvList,
  enabled: false,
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
        ownOnly={false}
        listSegment="sandboxes"
        reveal={null}
        onQueryChange={() => undefined}
        onOwnOnlyChange={() => undefined}
        onSelectListSegment={() => undefined}
        onSelectHost={() => undefined}
        onExpandSuspended={() => undefined}
        onShowMoreOffline={() => undefined}
        onShowLocalOffline={() => undefined}
        onFoldGroup={() => undefined}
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
    ownOnly: false,
    listSegment: "sandboxes",
    suspendedExpanded: false,
    offlineShown: 10,
    localOfflineShown: false,
  });
}

function testRow(state: HostSandboxState): SandboxSummary {
  return sandboxSummaryFixture({
    hostId: HOST,
    displayName: "test-box",
    environmentId: PERSONAL_ENVIRONMENT_ID,
    state,
  });
}

function listed(state: HostSandboxState): ListOk {
  return { kind: "ok", response: { sandboxes: [testRow(state)] } };
}

function emptyList(): ListOk {
  return { kind: "ok", response: { sandboxes: [] } };
}

function registryItem(
  hostId: string,
  name: string,
  state: HostSandboxState,
): HostListItem {
  return {
    hostId,
    displayName: name,
    kind: "sandbox",
    platform: "linux",
    publicKey: `key-${hostId}`,
    createdAt: "2026-10-28T00:00:00Z",
    updatePolicy: "manual",
    sandboxState: state,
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

it("keeps a withheld neighbor through a sandbox answer", async () => {
  const { ScopedRegisteredHosts } =
    await import("@/lib/host/scoped-registered-hosts");
  const { recordAnsweredDestroyState } =
    await import("@/hooks/sandboxes/record-answered-destroy-state");
  const client = new QueryClient();
  const key = [...authQueryKeys.registeredHostsAll(), "scoped"];
  const response = registryWith("awake");
  let hidden = true;
  const scoped = new ScopedRegisteredHosts(response, {
    lookup(id) {
      const row = response.hosts.find((host) => host.hostId === id);
      if (!row || (id === OTHER && hidden))
        return { kind: "withheld", reason: "unknown" };
      return {
        kind: "present",
        row,
        observedAt: 1,
        access: () => true,
        status: () => "current",
      };
    },
  });
  client.setQueryData(key, scoped);
  try {
    expect(scoped.hosts.map((row) => row.hostId)).toEqual([HOST]);
    recordAnsweredDestroyState(client, null, testRow("destroying"), () => true);
    const next =
      client.getQueryData<InstanceType<typeof ScopedRegisteredHosts>>(key);
    hidden = false;
    expect(next?.hosts.map((row) => [row.hostId, row.sandboxState])).toEqual([
      [HOST, "destroying"],
      [OTHER, "awake"],
    ]);
  } finally {
    client.clear();
  }
});

function registryWith(state: HostSandboxState): HostListResponse {
  return {
    hosts: [
      registryItem(HOST, "test-box", state),
      registryItem(OTHER, "other-box", "awake"),
    ],
  };
}

function directoryEntry(state: HostSandboxState): RemoteHostDirectoryEntry {
  const entry = sandboxHostEntry(HOST, null);
  if (entry.sandbox === null) {
    throw new Error("the sandbox directory fixture has no sandbox block");
  }
  return { ...entry, sandbox: { ...entry.sandbox, state } };
}

function directoryHosts(state: HostSandboxState): RemoteHostFetchOutcome {
  return { kind: "hosts", entries: [directoryEntry(state)] };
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

function destroyAnswer(state: "destroyed" | "destroying"): DestroyAnswer {
  return {
    kind: "ok",
    settled: state === "destroyed",
    sandbox: testRow(state),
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

/** The real directory, reading through `reads` as the viewer below. */
async function startDirectory(
  reads: Reads<RemoteHostFetchOutcome>,
  identity: () => string,
): Promise<HostDirectoryService> {
  const directory = new HostDirectoryService({
    runnerHost: runner(),
    remoteFetcher: () => reads.call(),
    onRegistryPollTick: null,
    authContextId: identity,
    credentialGeneration: () => 1,
    localHostIdSeeder: () => Promise.resolve(null),
  });
  startedDirectories.push(directory);
  await directory.start();
  return directory;
}

/**
 * Mounts the list with every source at `before`, the state the sandbox was in
 * before the destroy: the list, the registry's mirror, the directory and the
 * environment record. A read left unheld answers with that state too.
 */
async function mountHarness(before: HostSandboxState): Promise<Harness> {
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: VIEWER, username: "Viewer" },
  });
  const fake = createFakeSandboxBinding();
  const lists = new Reads<ListOk>(() => listed(before));
  const registry = new Reads<HostListResponse>(() => registryWith(before));
  const destroys = new Reads<DestroyAnswer>(() => destroyAnswer("destroyed"));
  const directoryReads = new Reads<RemoteHostFetchOutcome>(() =>
    directoryHosts(before),
  );
  const directory = await startDirectory(directoryReads, () => VIEWER);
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
      fetchRegisteredHosts: () => registry.call(),
      getSandboxCosts: () => Promise.resolve({ kind: "ok" as const, costs }),
    },
    directory,
  };
  sources.binding = binding;
  binding.auth.listSandboxes.mockImplementation(() => lists.call());
  binding.auth.destroySandbox.mockImplementation(() => destroys.call());
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0, staleTime: Infinity },
    },
  });
  client.setQueryData(ENV_HOST_KEY, { hosts: [sandboxRecord(before)] });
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
    listKey: sandboxQueryKeys.list(binding.auth, VIEWER),
    registryKey: authQueryKeys.registeredHosts(binding.auth, VIEWER),
    pickerKey: uiQueryKeys.hostPicker(registerHostPickerDirectory(directory)),
    lists,
    registry,
    destroys,
    directoryReads,
  };
}

/** Resolves once the query holds an answer and no read of it is out. */
function answered(
  client: QueryClient,
  queryKey: readonly unknown[],
): Promise<void> {
  return new Promise((resolve) => {
    const finish = (): void => {
      const state = client.getQueryState(queryKey);
      if (state === undefined || state.data === undefined) return;
      if (state.fetchStatus === "fetching") return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = client.getQueryCache().subscribe(finish);
    finish();
  });
}

/** Lets the query answers already in the cache reach the screen. */
async function settle(
  client: QueryClient,
  ...keys: ReadonlyArray<readonly unknown[]>
): Promise<void> {
  await act(() => Promise.all(keys.map((key) => answered(client, key))));
}

function beforeState(mode: Mode): HostSandboxState {
  if (mode === "batch") return "suspended";
  if (mode === "offline") return "stopped";
  return "awake";
}

function headingCount(title: string): string | null {
  const heading = screen.queryByText(title, { selector: "span:not(.sr-only)" });
  return heading?.nextElementSibling?.textContent ?? null;
}

async function paint(mode: Mode): Promise<Harness> {
  const harness = await mountHarness(beforeState(mode));
  page = harness;
  await settle(
    harness.client,
    harness.registryKey,
    harness.listKey,
    harness.pickerKey,
  );
  if (mode === "single") {
    expect(headingCount("Awake")).toBe("· 1");
  } else if (mode === "batch") {
    expect(headingCount("Suspended")).toBe("· 1");
  } else {
    expect(headingCount("Offline")).toBe("· 1");
    expect(screen.getByTestId("hosts-remove-offline-sandboxes")).toBeTruthy();
  }
  return harness;
}

/** The destroyed sandbox is in no group, and no heading counts it. */
function assertRowGone(): void {
  if (screen.queryByTestId(ROW_ID) !== null) {
    throw new Error("the destroyed sandbox is back in the list");
  }
  for (const title of HEADINGS) {
    const count = headingCount(title);
    if (count !== null && count !== "· 0") {
      throw new Error(`the destroyed sandbox is back under ${title}`);
    }
  }
  if (screen.queryByTestId("hosts-remove-offline-sandboxes") !== null) {
    throw new Error("the destroyed sandbox is back under Offline");
  }
}

function actions(): NonNullable<typeof sandboxActions> {
  if (sandboxActions === null) {
    throw new Error("Sandbox actions have not mounted");
  }
  return sandboxActions;
}

/**
 * Presses destroy (one row, or the batch of that one row) and answers it.
 * The press's `act` ends before the answer is given: the destroy is sent only
 * after `onMutate` yields. Resolves with the mutation's own result, after its
 * `onSuccess` or `onSettled` has run.
 */
async function pressAndAnswer(
  harness: Harness,
  mode: "single" | "batch",
  answer: DestroyAnswer,
): Promise<boolean> {
  const held = harness.destroys.hold();
  const started: Array<Promise<boolean>> = [];
  act(() => {
    if (mode === "single") {
      started.push(actions().destroy());
      return;
    }
    started.push(
      actions()
        .batch({
          startedBy: VIEWER,
          targets: [
            {
              sandboxId: DESTROY_TARGET.id,
              hostId: DESTROY_TARGET.hostId,
              name: DESTROY_TARGET.displayName,
              guard: "idle",
            },
          ],
        })
        .then((results) => results[0]?.outcome.kind === "destroyed"),
    );
  });
  const pending = started.at(0);
  if (pending === undefined) throw new Error("the destroy did not start");
  await held.sent;
  held.answer(answer);
  return act(() => pending);
}

/** A list read sent now; resolves once its answer is in the cache. */
async function listRead(harness: Harness, answer: ListOk): Promise<void> {
  const held = harness.lists.hold();
  const read = harness.client.refetchQueries({
    queryKey: harness.listKey,
    exact: true,
  });
  await held.sent;
  held.answer(answer);
  await act(() => read);
}

function directoryState(directory: HostDirectoryService): string | null {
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

function registryState(harness: Harness): HostSandboxState | null {
  const registry = harness.client.getQueryData<HostListResponse>(
    harness.registryKey,
  );
  return (
    registry?.hosts.find((host) => host.hostId === HOST)?.sandboxState ?? null
  );
}

function assertDirectoryKeptAnswer(
  harness: Harness,
  state: HostSandboxState,
): void {
  if (directoryState(harness.directory) !== state) {
    throw new Error("the directory took the read sent before the answer");
  }
}

/** The answer is on every record the list falls back to, in its own turn. */
function assertAnsweredRecords(harness: Harness): void {
  expect(directoryState(harness.directory)).toBe("destroyed");
  expect(registryState(harness)).toBe("destroyed");
  const registry = harness.client.getQueryData<HostListResponse>(
    harness.registryKey,
  );
  expect(
    registry?.hosts.find((host) => host.hostId === OTHER)?.sandboxState,
  ).toBe("awake");
  const env = harness.client.getQueryData<EnvHostList>(ENV_HOST_KEY);
  expect(env?.hosts.find((host) => host.hostId === HOST)?.sandboxState).toBe(
    "destroyed",
  );
}

/**
 * A directory read and the answer race. The directory read is sent before
 * the destroy answers and still carries the sandbox's old state; the
 * mutation's own directory refresh joins it. The registry read the answer
 * starts returns the hosts table's lagging mirror.
 */
async function runRace(
  mode: "single" | "batch",
  order: "list-first" | "directory-first",
): Promise<void> {
  const harness = await paint(mode);
  const before = beforeState(mode);
  const staleDirectory = harness.directoryReads.hold();
  const directoryRefresh = harness.directory.refresh();
  await staleDirectory.sent;
  // The batch reads the list once before it sends any destroy.
  if (mode === "batch") harness.lists.pass();
  const omitting = harness.lists.hold();
  const staleRegistry = harness.registry.hold();
  expect(await pressAndAnswer(harness, mode, destroyAnswer("destroyed"))).toBe(
    true,
  );
  assertRowGone();
  assertAnsweredRecords(harness);
  const answerList = async (): Promise<void> => {
    await omitting.sent;
    omitting.answer(emptyList());
    await settle(harness.client, harness.listKey);
  };
  const answerDirectory = async (): Promise<void> => {
    staleDirectory.answer(directoryHosts(before));
    await act(() => directoryRefresh);
    await settle(harness.client, harness.pickerKey);
  };
  if (order === "list-first") {
    await answerList();
    assertRowGone();
    await answerDirectory();
  } else {
    await answerDirectory();
    assertRowGone();
    await answerList();
  }
  assertRowGone();
  await staleRegistry.sent;
  staleRegistry.answer(registryWith(before));
  await settle(harness.client, harness.registryKey);
  expect(registryState(harness)).toBe(before);
  assertRowGone();
  assertDirectoryKeptAnswer(harness, "destroyed");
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
  const confirm = screen.getByTestId("confirm-action");
  if (!(confirm instanceof HTMLButtonElement) || confirm.disabled) {
    throw new Error("the remove dialog is not ready");
  }
  harness.lists.pass();
  const omitting = harness.lists.hold();
  const staleRegistry = harness.registry.hold();
  const held = harness.destroys.hold();
  const settled = batchSettled(harness.client);
  act(() => {
    fireEvent.click(confirm);
  });
  await held.sent;
  held.answer(destroyAnswer("destroyed"));
  await act(() => settled);
  assertRowGone();
  await omitting.sent;
  omitting.answer(emptyList());
  await settle(harness.client, harness.listKey);
  await staleRegistry.sent;
  staleRegistry.answer(registryWith("stopped"));
  await settle(harness.client, harness.registryKey);
  await act(() =>
    harness.client.fetchQuery({
      queryKey: ENV_HOST_KEY,
      staleTime: 0,
      queryFn: () => Promise.resolve({ hosts: [sandboxRecord("stopped")] }),
    }),
  );
  expect(harness.client.getQueryData<EnvHostList>(ENV_HOST_KEY)).toMatchObject({
    hosts: [{ hostId: HOST, sandboxState: "stopped" }],
  });
  expect(registryState(harness)).toBe("stopped");
  assertRowGone();
}

/**
 * A 202: the destroy outlasted the server's deadline and answered
 * `destroying`. The mutation's own list read lists the host as destroying,
 * a later one omits it, the registry read the answer started returns the
 * old mirror, and a directory read sent before the answer lands after it.
 */
async function runDestroying(): Promise<void> {
  const harness = await paint("single");
  const staleDirectory = harness.directoryReads.hold();
  const directoryRefresh = harness.directory.refresh();
  await staleDirectory.sent;
  const destroyingList = harness.lists.hold();
  const staleRegistry = harness.registry.hold();
  expect(
    await pressAndAnswer(harness, "single", destroyAnswer("destroying")),
  ).toBe(false);
  assertRowGone();
  await destroyingList.sent;
  destroyingList.answer(listed("destroying"));
  await settle(harness.client, harness.listKey);
  assertRowGone();
  await staleRegistry.sent;
  staleRegistry.answer(registryWith("awake"));
  await settle(harness.client, harness.registryKey);
  staleDirectory.answer(directoryHosts("awake"));
  await act(() => directoryRefresh);
  await settle(harness.client, harness.pickerKey);
  assertRowGone();
  await listRead(harness, emptyList());
  expect(registryState(harness)).toBe("awake");
  assertRowGone();
  assertDirectoryKeptAnswer(harness, "destroying");
}

/**
 * A list read and a registry read sent before the answer, both listing the
 * sandbox as it was, land after it. Then the list omits the host and the
 * registry's mirror still lags.
 */
async function runPreAnswerReads(): Promise<void> {
  const harness = await paint("single");
  const earlyList = harness.lists.hold();
  const earlyListRead = harness.client.refetchQueries({
    queryKey: harness.listKey,
    exact: true,
  });
  await earlyList.sent;
  const earlyRegistry = harness.registry.hold();
  const earlyRegistryRead = harness.client.refetchQueries({
    queryKey: harness.registryKey,
    exact: true,
  });
  await earlyRegistry.sent;
  const omitting = harness.lists.hold();
  const staleRegistry = harness.registry.hold();
  expect(
    await pressAndAnswer(harness, "single", destroyAnswer("destroyed")),
  ).toBe(true);
  assertRowGone();
  earlyList.answer(listed("awake"));
  earlyRegistry.answer(registryWith("awake"));
  await act(() => Promise.all([earlyListRead, earlyRegistryRead]));
  assertRowGone();
  await omitting.sent;
  omitting.answer(emptyList());
  await settle(harness.client, harness.listKey);
  await staleRegistry.sent;
  staleRegistry.answer(registryWith("awake"));
  await settle(harness.client, harness.registryKey);
  expect(registryState(harness)).toBe("awake");
  assertRowGone();
}

/**
 * The answer stands through a list read that agrees with it and one that
 * omits the host. A list read sent after it that lists the host as failed
 * (the destroy did not finish) drops it, and the row is back under Offline.
 */
async function runRelease(): Promise<void> {
  const harness = await paint("single");
  const destroyingList = harness.lists.hold();
  expect(
    await pressAndAnswer(harness, "single", destroyAnswer("destroying")),
  ).toBe(false);
  await destroyingList.sent;
  destroyingList.answer(listed("destroying"));
  await settle(harness.client, harness.listKey);
  expect(answeredDestroyState(HOST)).toBe("destroying");
  await listRead(harness, emptyList());
  expect(answeredDestroyState(HOST)).toBe("destroying");
  assertRowGone();
  await listRead(harness, listed("failed"));
  expect(answeredDestroyState(HOST)).toBeNull();
  expect(screen.getByTestId(ROW_ID)).toBeTruthy();
  expect(headingCount("Offline")).toBe("· 1");
}

describe("a destroy answer keeps the host list and the directory on one state", () => {
  beforeEach(() => {
    notifyManager.setScheduler(queueMicrotask);
    restoreListLayout = installListLayout();
  });

  afterEach(() => {
    cleanup();
    if (page !== null) {
      for (const reads of [
        page.lists,
        page.registry,
        page.destroys,
        page.directoryReads,
      ]) {
        reads.drain();
      }
      page.client.clear();
    }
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

  it("drops the row at once when the omitting list read lands before the stale directory read", async () => {
    await runRace("single", "list-first");
  });

  it("drops the row at once when the stale directory read lands before the omitting list read", async () => {
    await runRace("single", "directory-first");
  });

  it("drops a batch row at once when the omitting list read lands first", async () => {
    await runRace("batch", "list-first");
  });

  it("drops a batch row at once when the stale directory read lands first", async () => {
    await runRace("batch", "directory-first");
  });

  it("drops a batch-dialog row when a later hosts read still says stopped", async () => {
    await runStaleMirror();
  });

  it("keeps a 202 destroying answer through a destroying list read, an omitting one and stale reads", async () => {
    await runDestroying();
  });

  it("a list read and a registry read sent before the answer do not bring the row back", async () => {
    await runPreAnswerReads();
  });

  it("the answer stands until a list read sent after it lists the host outside the destroy", async () => {
    await runRelease();
  });

  it("ignores a cancelled sandbox list response after a newer list omits the host", async () => {
    const harness = await paint("single");
    const early = harness.lists.hold();
    await pressAndAnswer(harness, "single", destroyAnswer("destroying"));
    await early.sent;
    await act(() =>
      harness.client.cancelQueries({ queryKey: harness.listKey, exact: true }),
    );
    await listRead(harness, emptyList());

    // The shared query has settled, but the original transport still answers.
    const stale = listed("awake");
    early.answer(stale);
    await waitFor(() => {
      expect(sandboxListReadSequence(stale.response)).not.toBeNull();
    });
    expect(answeredDestroyState(HOST)).toBe("destroying");
    assertRowGone();
  });

  it("drops the answered destroys when another account signs in", async () => {
    const harness = await paint("single");
    const omitting = harness.lists.hold();
    expect(
      await pressAndAnswer(harness, "single", destroyAnswer("destroyed")),
    ).toBe(true);
    await omitting.sent;
    omitting.answer(emptyList());
    await settle(harness.client, harness.listKey);
    expect(answeredDestroyState(HOST)).toBe("destroyed");
    act(() => {
      useAuthStore.setState({
        status: "signed-in",
        contextMetadata: { userId: "someone-else", username: "Someone" },
      });
    });
    expect(answeredDestroyState(HOST)).toBeNull();
  });

  it("drops the answered destroys on sign-out", async () => {
    const harness = await paint("single");
    const omitting = harness.lists.hold();
    expect(
      await pressAndAnswer(harness, "single", destroyAnswer("destroyed")),
    ).toBe(true);
    await omitting.sent;
    omitting.answer(emptyList());
    await settle(harness.client, harness.listKey);
    expect(answeredDestroyState(HOST)).toBe("destroyed");
    act(() => {
      useAuthStore.setState({ status: "signed-out", contextMetadata: null });
    });
    expect(answeredDestroyState(HOST)).toBeNull();
  });

  it("an answer whose row is in another state sets no mark", async () => {
    const harness = await paint("single");
    await pressAndAnswer(harness, "single", {
      kind: "ok",
      settled: false,
      sandbox: testRow("failed"),
    });
    expect(answeredDestroyState(HOST)).toBeNull();
    expect(screen.getByTestId(ROW_ID)).toBeTruthy();
  });

  it("a directory refresh sent before the note commits under it; one sent after replaces it", async () => {
    const reads = new Reads<RemoteHostFetchOutcome>(() =>
      directoryHosts("awake"),
    );
    const directory = await startDirectory(reads, () => VIEWER);
    const early = reads.hold();
    const earlyRefresh = directory.refresh();
    await early.sent;
    directory.noteAnsweredSandboxState(HOST, "destroyed");
    expect(directoryState(directory)).toBe("destroyed");
    early.answer(directoryHosts("awake"));
    await earlyRefresh;
    if (directoryState(directory) !== "destroyed") {
      throw new Error("the directory took the read sent before the answer");
    }
    await directory.refresh();
    expect(directoryState(directory)).toBe("awake");
  });

  it("a note over rows another identity committed changes nothing", async () => {
    let identity = VIEWER;
    const reads = new Reads<RemoteHostFetchOutcome>(() =>
      directoryHosts("awake"),
    );
    const directory = await startDirectory(reads, () => identity);
    identity = "someone-else";
    directory.noteAnsweredSandboxState(HOST, "destroyed");
    expect(directoryState(directory)).toBe("awake");
  });
});
