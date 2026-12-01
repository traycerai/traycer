import "../../../__tests__/test-browser-apis";
import { act, cleanup, render } from "@testing-library/react";
import { useEffect, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentProposalsResponse } from "@traycer/protocol/host/environment/settings-proposals";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  canonicalSettingValue,
  type SettingsSaveMapping,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import {
  buildEnvironmentClient,
  hostEntryFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { AuthService } from "@/lib/auth/auth-service";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { HostRuntimeContext } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import type {
  SettingsSaveContext,
  SettingsSaveCoordinator,
} from "@/lib/environment/settings-save-coordinator";
import { settingsSaveMemoryKey } from "@/lib/persist";
import { SettingsSaveCoordinatorProvider } from "@/providers/settings-save-coordinator-provider";
import { useSettingsSaveCoordinator } from "@/providers/settings-save-coordinator-context";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsSaveMemoryStore } from "@/stores/settings/settings-save-memory-store";
import {
  createReviewServiceFixture,
  type ReviewServiceHold,
  type ReviewServiceFixture,
} from "@/lib/environment/__tests__/review-service-fixture";
import { recordsGone } from "@/lib/environment/__tests__/settings-save-test-support";
import { QueryClient } from "@tanstack/react-query";

const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const SHARING_GENERATION = 3;
const EMPTY_PROPOSALS: EnvironmentProposalsResponse = { proposals: [] };
const START_MS = 1_000_000;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
/** A computer the reopened window never opens: no local socket, no remote session. */
const SAVED_ON_HOST_ID = "host-elsewhere";

const VARIABLE_VALUE = { value: "https://api.example" };
const VARIABLE_PUT: SettingsSaveMapping = {
  kind: "proposal",
  edit: {
    kind: "variable",
    key: "API_URL",
    os: "linux",
    operation: "put",
    value: VARIABLE_VALUE,
    canonicalValue: canonicalSettingValue(VARIABLE_VALUE),
  },
};

function contextFor(accountId: string): SettingsSaveContext {
  return {
    accountId,
    environmentId: ENVIRONMENT_ID,
    hostId: HOST_ID,
    sharingGeneration: SHARING_GENERATION,
    expectedLiveRevision: 7,
  };
}

function reviewHold(
  overrides: Partial<ReviewServiceHold> | undefined,
): ReviewServiceHold {
  return {
    heldId: "held-own",
    revision: 4,
    kind: "variable",
    key: "API_URL",
    os: "linux",
    hostId: HOST_ID,
    sharingGeneration: SHARING_GENERATION,
    op: "put",
    value: VARIABLE_VALUE,
    ...(overrides ?? {}),
  };
}

/** The service as the signed-in person reaches it: the binding's sign-in follows the session. */
function signedInServiceCloud(service: ReviewServiceFixture): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.example/",
    bearer: { kind: "cloud", getBearerToken: () => "bearer-signed-in" },
    onOriginSignIn: () => true,
    transport: (request) =>
      service
        .cloudFor(useAuthStore.getState().contextMetadata?.userId ?? "")
        .transport(request),
  };
}

function proposedReceipt(): EnvironmentProposalsResponse {
  return {
    proposals: [
      {
        proposal: {
          proposalId: "proposal-a",
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          sharingGeneration: SHARING_GENERATION,
          kind: "variable",
          key: "API_URL",
          os: "linux",
          operation: "put",
          state: "proposed",
        },
        localOverride: false,
        deliveredRevision: null,
      },
    ],
  };
}

function setAccount(userId: string): void {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

/** The cloud a settled hold would be applied through; no test here gets that far. */
const CLOUD: EnvironmentCloud = {
  authnBaseUrl: "https://authn.test/",
  bearer: { kind: "cloud", getBearerToken: () => "test-token" },
  onOriginSignIn: () => true,
  transport: () => Promise.reject(new Error("no hold is applied here")),
};

interface BindingHarness {
  readonly binding: HostRuntimeBinding<HostRpcRegistry>;
  /** The memory each `environment.proposals` read found installed. */
  readonly proposalReads: string[];
  /** The directory row of this window's own host, in place of the notified path. */
  readonly hosts: Map<string, HostDirectoryEntry>;
  readonly dispose: () => void;
}

/**
 * A binding whose local host answers `environment.proposals` with
 * `proposalResponse`, and whose sign-in reaches authn through `cloud`. A binding that
 * starts `connected: false` has a row without an address, so the reconcile
 * effect sees no connection until the row is put back without a notification.
 */
function makeBindingHarness(
  connected: boolean,
  cloud: EnvironmentCloud,
  proposalResponse: EnvironmentProposalsResponse,
): BindingHarness {
  const proposalReads: string[] = [];
  const { client, hosts } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.proposals": () => {
        proposalReads.push(
          useSettingsSaveMemoryStore.persist.getOptions().name ?? "",
        );
        return proposalResponse;
      },
    },
  });
  if (!connected) {
    hosts.set(HOST_ID, { ...hostEntryFixture(HOST_ID), websocketUrl: null });
  }
  const queryClient = new QueryClient();
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test/sign-in",
    authnBaseUrl: "https://authn.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const authService = new AuthService({ runnerHost });
  const auth = Object.assign(authService, { environmentCloud: () => cloud });
  const directoryService = createAuthBoundHostDirectory({
    auth: authService,
    runnerHost,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(HOST_ID),
    onRegistryPollTick: null,
  });
  const directory = Object.assign(directoryService, {
    getLocalHostId: () => HOST_ID,
  });
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "provider-test-unused",
      handlers: {},
    }),
    singleAttemptMessenger: null,
    requestContextProvider: authService.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => HOST_ID,
    connectionRegistry: null,
    onHostTokenRenewal: () => undefined,
  });
  return {
    binding: {
      runtime,
      hostClient: client,
      directory,
      auth,
      hostId: HOST_ID,
    },
    proposalReads,
    hosts,
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      authService.dispose();
      queryClient.clear();
    },
  };
}

const harnesses: BindingHarness[] = [];

function bindingHarness(
  connected: boolean,
  cloud: EnvironmentCloud,
  proposalResponse: EnvironmentProposalsResponse,
): BindingHarness {
  const harness = makeBindingHarness(connected, cloud, proposalResponse);
  harnesses.push(harness);
  return harness;
}

/** What a test reads of the provider's coordinator, the way a hook's scope holds it. */
interface CoordinatorProbe {
  readonly capture: (coordinator: SettingsSaveCoordinator | null) => void;
  readonly held: () => SettingsSaveCoordinator;
}

function coordinatorProbe(): CoordinatorProbe {
  let current: SettingsSaveCoordinator | null = null;
  return {
    capture: (coordinator) => {
      current = coordinator;
    },
    held: () => {
      if (current === null) throw new Error("No coordinator in context");
      return current;
    },
  };
}

function Probe(props: { readonly probe: CoordinatorProbe }): ReactNode {
  const coordinator = useSettingsSaveCoordinator();
  const { probe } = props;
  useEffect(() => {
    probe.capture(coordinator);
  }, [coordinator, probe]);
  return null;
}

function tree(
  binding: HostRuntimeBinding<HostRpcRegistry>,
  probe: CoordinatorProbe,
): ReactNode {
  return (
    <HostRuntimeContext.Provider value={binding}>
      <SettingsSaveCoordinatorProvider>
        <Probe probe={probe} />
      </SettingsSaveCoordinatorProvider>
    </HostRuntimeContext.Provider>
  );
}

async function rememberSave(
  coordinator: SettingsSaveCoordinator,
  accountId: string,
) {
  const beginning = await coordinator.begin(
    VARIABLE_PUT,
    contextFor(accountId),
    () => undefined,
  );
  if (beginning.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${beginning.kind}`);
  }
  return beginning.ticket;
}

/** The bridge retargets the memory as the account changes; its rehydrate settles on the clock. */
async function memoryOf(accountId: string): Promise<void> {
  expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
    settingsSaveMemoryKey(accountId),
  );
  await vi.advanceTimersByTimeAsync(0);
}

/** The service while unreachable, with only the saving person allowed to change the environment. */
function serviceDown(): ReviewServiceFixture {
  const service = createReviewServiceFixture(ENVIRONMENT_ID);
  service.mayChange.add(ACCOUNT_A);
  service.reachable = false;
  return service;
}

/**
 * A window of the saving person makes the save while the service is down;
 * its computer is read (`connected`) with `proposals`, or not at all.
 */
async function saveWhileServiceDown(
  service: ReviewServiceFixture,
  connected: boolean,
  proposals: EnvironmentProposalsResponse,
): Promise<{
  readonly probe: CoordinatorProbe;
  readonly applied: Mock<() => void>;
}> {
  const probe = coordinatorProbe();
  const harness = bindingHarness(
    connected,
    signedInServiceCloud(service),
    proposals,
  );
  render(tree(harness.binding, probe));
  await memoryOf(ACCOUNT_A);
  const applied = vi.fn<() => void>();
  const saved = await probe.held().begin(
    VARIABLE_PUT,
    { ...contextFor(ACCOUNT_A), expectedLiveRevision: null },
    applied,
  );
  if (saved.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${saved.kind}`);
  }
  await probe.held().settle(saved.ticket, true);
  return { probe, applied };
}

/** A hold that differs from the person's own save in one field. */
const HOLDS_THE_PERSON_DID_NOT_SAVE: ReadonlyArray<
  readonly [string, Partial<ReviewServiceHold>]
> = [
  ["another computer", { hostId: "host-other" }],
  ["another sharing generation", { sharingGeneration: SHARING_GENERATION + 1 }],
  ["no sharing generation", { sharingGeneration: null }],
  ["another value", { value: { value: "https://other.example" } }],
  ["another OS", { os: "macos" }],
  ["another key", { key: "OTHER_URL" }],
  ["another operation", { op: "delete", value: null }],
];

beforeEach(() => {
  window.localStorage.clear();
  useSettingsSaveMemoryStore.persist.setOptions({
    name: settingsSaveMemoryKey(null),
  });
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  setAccount(ACCOUNT_A);
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.proposals": { major: 1, minor: 0 },
  });
  vi.useFakeTimers({ now: START_MS });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  for (const harness of harnesses.splice(0)) harness.dispose();
  resetNegotiatedManifests();
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  window.localStorage.clear();
});

describe("SettingsSaveCoordinatorProvider", () => {
  it("applies a save in the window that stayed open through the outage", async () => {
    const service = serviceDown();
    const { applied } = await saveWhileServiceDown(
      service,
      false,
      EMPTY_PROPOSALS,
    );
    service.propose(reviewHold(undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await service.whenApplied(1);
    await recordsGone();

    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: "held-own" },
    ]);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("never applies a save once its person signed out and another signed in before the service returned", async () => {
    const service = serviceDown();
    service.mayChange.add(ACCOUNT_B);
    const { probe } = await saveWhileServiceDown(
      service,
      false,
      EMPTY_PROPOSALS,
    );
    act(() => useAuthStore.getState().setSignedOut());
    await recordsGone();
    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    service.propose(reviewHold(undefined));
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([reviewHold(undefined)]);
  });

  it("leaves the hold for Review once the person lost the right to change it, and does not try again", async () => {
    const service = serviceDown();
    await saveWhileServiceDown(service, false, EMPTY_PROPOSALS);
    service.mayChange.delete(ACCOUNT_A);
    service.propose(reviewHold(undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await recordsGone();

    expect(service.applyAttempts).toEqual([
      { userId: ACCOUNT_A, heldId: "held-own", status: 403 },
    ]);
    expect(service.holds()).toEqual([reviewHold(undefined)]);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(service.applyAttempts).toHaveLength(1);
  });

  it("leaves the hold for Review when the setting was changed elsewhere meanwhile", async () => {
    const service = serviceDown();
    await saveWhileServiceDown(service, false, EMPTY_PROPOSALS);
    const address = { kind: "variable", key: "API_URL", os: "linux" } as const;
    service.writeLive(address, { value: "https://other.example" });
    const changedElsewhere = service.live(address);
    service.propose(reviewHold(undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await recordsGone();

    expect(service.applyAttempts).toEqual([
      { userId: ACCOUNT_A, heldId: "held-own", status: 409 },
    ]);
    expect(service.holds()).toEqual([reviewHold(undefined)]);
    expect(service.live(address)).toEqual(changedElsewhere);
  });

  it.each(HOLDS_THE_PERSON_DID_NOT_SAVE)(
    "does not apply a hold with %s that the computer lists as this save's proposal",
    async (_field, mismatch) => {
      const service = serviceDown();
      const { probe } = await saveWhileServiceDown(
        service,
        true,
        proposedReceipt(),
      );
      service.propose(reviewHold(mismatch));
      service.reachable = true;
      await probe.held().reconcile(HOST_ID);

      expect(service.applyAttempts).toEqual([]);
      expect(service.holds()).toEqual([reviewHold(mismatch)]);
    },
  );

  it.each(HOLDS_THE_PERSON_DID_NOT_SAVE)(
    "does not apply a hold with %s while the computer cannot be read, and keeps the save",
    async (_field, mismatch) => {
      const service = serviceDown();
      const { probe } = await saveWhileServiceDown(
        service,
        false,
        EMPTY_PROPOSALS,
      );
      service.propose(reviewHold(mismatch));
      service.reachable = true;
      await probe.held().reconcile(HOST_ID);

      expect(service.applyAttempts).toEqual([]);
      expect(service.holds()).toEqual([reviewHold(mismatch)]);
      expect(
        Object.keys(useSettingsSaveMemoryStore.getState().records),
      ).toHaveLength(1);
    },
  );

  it("reads again as soon as the sign-in is confirmed, not at the next five-minute follow-up", async () => {
    const service = serviceDown();
    await saveWhileServiceDown(service, false, EMPTY_PROPOSALS);
    act(() =>
      useAuthStore.getState().setUnverifiedSession(
        {
          userId: ACCOUNT_A,
          userName: ACCOUNT_A,
          email: `${ACCOUNT_A}@example.test`,
        },
        { userId: ACCOUNT_A, username: ACCOUNT_A },
      ),
    );
    // The outage outlasts the follow-ups' growth: they now come five minutes
    // apart. Wait for one, so the next is five minutes away.
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    const before = service.requestCount();
    for (let waited = 0; waited < 5 * MINUTE; waited += SECOND) {
      if (service.requestCount() > before) break;
      await vi.advanceTimersByTimeAsync(SECOND);
    }
    const followedUp = service.requestCount();
    expect(followedUp).toBeGreaterThan(before);

    service.propose(reviewHold(undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(service.requestCount()).toBe(followedUp);

    const confirmedAt = Date.now();
    act(() => setAccount(ACCOUNT_A));
    await service.whenApplied(1);

    expect(Date.now() - confirmedAt).toBeLessThan(10 * SECOND);
    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: "held-own" },
    ]);
  });

  it("follows up a save, left unanswered, that began before a new binding through the new binding", async () => {
    const first = bindingHarness(false, CLOUD, EMPTY_PROPOSALS);
    const second = bindingHarness(false, CLOUD, EMPTY_PROPOSALS);
    const probe = coordinatorProbe();
    const view = render(tree(first.binding, probe));
    await memoryOf(ACCOUNT_A);
    const coordinator = probe.held();
    const ticket = await rememberSave(coordinator, ACCOUNT_A);

    view.rerender(tree(second.binding, probe));
    // The new binding's own read finds no connection; the row is then put back
    // without a notification, so only the follow-up the held coordinator arms
    // can read it.
    await vi.advanceTimersByTimeAsync(0);
    second.hosts.set(HOST_ID, hostEntryFixture(HOST_ID));
    await coordinator.settle(ticket, false);
    await vi.advanceTimersByTimeAsync(2 * SECOND);

    expect(second.proposalReads).toHaveLength(1);
    expect(first.proposalReads).toEqual([]);
  });

  it("reads a host again once the signed-in account changes to one with its own save on that host", async () => {
    const harness = bindingHarness(true, CLOUD, EMPTY_PROPOSALS);
    const probe = coordinatorProbe();
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const coordinator = probe.held();

    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    await rememberSave(coordinator, ACCOUNT_B);
    act(() => setAccount(ACCOUNT_A));
    await memoryOf(ACCOUNT_A);
    await rememberSave(coordinator, ACCOUNT_A);
    await vi.advanceTimersByTimeAsync(0);
    const readsBefore = harness.proposalReads.length;

    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    await vi.advanceTimersByTimeAsync(0);

    expect(harness.proposalReads.length).toBeGreaterThan(readsBefore);
    expect(harness.proposalReads.at(-1)).toBe(settingsSaveMemoryKey(ACCOUNT_B));
  });

  it("applies the person's own save once the service returns, in a window reopened after every window closed, that never opened the save's computer", async () => {
    const service = createReviewServiceFixture(ENVIRONMENT_ID);
    service.mayChange.add(ACCOUNT_A);
    service.reachable = false;
    const probe = coordinatorProbe();
    const saving = render(
      tree(
        bindingHarness(true, service.cloudFor(ACCOUNT_A), EMPTY_PROPOSALS).binding,
        probe,
      ),
    );
    await memoryOf(ACCOUNT_A);
    const saved = await probe.held().begin(
      VARIABLE_PUT,
      {
        ...contextFor(ACCOUNT_A),
        hostId: SAVED_ON_HOST_ID,
        expectedLiveRevision: null,
      },
      () => undefined,
    );
    if (saved.kind !== "remembered") throw new Error("Expected a remembered save");
    await probe.held().settle(saved.ticket, true);
    saving.unmount();

    const reopened = coordinatorProbe();
    render(
      tree(
        bindingHarness(true, service.cloudFor(ACCOUNT_A), EMPTY_PROPOSALS).binding,
        reopened,
      ),
    );
    await memoryOf(ACCOUNT_A);
    service.reachable = true;
    service.propose({
      heldId: "held-own",
      revision: 4,
      kind: "variable",
      key: "API_URL",
      os: "linux",
      hostId: SAVED_ON_HOST_ID,
      sharingGeneration: SHARING_GENERATION,
      op: "put",
      value: VARIABLE_VALUE,
    });
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await service.whenApplied(1);

    expect(service.applies).toEqual([{ userId: ACCOUNT_A, heldId: "held-own" }]);
    expect(service.holds()).toEqual([]);
  });
});
