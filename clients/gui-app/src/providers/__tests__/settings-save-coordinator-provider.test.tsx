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
import type {
  EnvironmentProposal,
  EnvironmentProposalsResponse,
} from "@traycer/protocol/host/environment/settings-proposals";
import type { SettingsShownCopy } from "@traycer/protocol/host/environment/settings-shown-copy";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import {
  canonicalSettingValue,
  type SettingsSaveMapping,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { settingValueDigest } from "@traycer-clients/shared/environment/environment-review";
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
  type ReviewServiceProposal,
} from "@/lib/environment/__tests__/review-service-fixture";
import { recordsGone } from "@/lib/environment/__tests__/settings-save-test-support";
import { QueryClient } from "@tanstack/react-query";

const ACCOUNT_A = "account-a";
const ACCOUNT_B = "account-b";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const SHARING_GENERATION = 3;
function shownCopy(revision: number): NonNullable<SettingsShownCopy> {
  return {
    environmentId: ENVIRONMENT_ID,
    bindingGeneration: 1,
    sharingGeneration: SHARING_GENERATION,
    revision,
  };
}

const SHOWN_COPY_IDENTITY_CASES: readonly {
  readonly identityPart: string;
  readonly receiptCopy: NonNullable<SettingsShownCopy>;
}[] = [
  {
    identityPart: "environment",
    receiptCopy: { ...shownCopy(7), environmentId: "environment-other" },
  },
  {
    identityPart: "binding",
    receiptCopy: { ...shownCopy(7), bindingGeneration: 2 },
  },
  {
    identityPart: "sharing",
    receiptCopy: { ...shownCopy(7), sharingGeneration: 4 },
  },
];
const EMPTY_PROPOSALS: EnvironmentProposalsResponse = { proposals: [] };
const START_MS = 1_000_000;
const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const VARIABLE_VALUE = { value: "https://api.example" };
const LATER_VALUE = { value: "https://api-two.example" };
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

const LATER_VARIABLE_PUT: SettingsSaveMapping = {
  kind: "proposal",
  edit: {
    kind: "variable",
    key: "API_URL",
    os: "linux",
    operation: "put",
    value: LATER_VALUE,
    canonicalValue: canonicalSettingValue(LATER_VALUE),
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

/** The computer's proposal of the person's own save, or one differing from it in `overrides`. */
function ownProposal(
  operationId: string,
  overrides: Partial<ReviewServiceProposal> | undefined,
): ReviewServiceProposal {
  return {
    operationId,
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
    onOriginSignIn: () => useAuthStore.getState().status === "signed-in",
    transport: (request) =>
      service
        .cloudFor(useAuthStore.getState().contextMetadata?.userId ?? "")
        .transport(request),
  };
}

function proposedReceipt(proposalId: string): EnvironmentProposalsResponse {
  return {
    proposals: [
      {
        proposal: {
          proposalId,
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
        copy: shownCopy(7),
      },
    ],
  };
}

function proposedReceiptWith(
  proposalId: string,
  copy: SettingsShownCopy,
  deliveredRevision: number | null,
  proposalOverrides: {
    readonly kind?: EnvironmentProposal["proposal"]["kind"];
    readonly key?: string;
    readonly os?: EnvironmentProposal["proposal"]["os"];
    readonly sharingGeneration?: number;
  },
): EnvironmentProposalsResponse {
  const listed = proposedReceipt(proposalId).proposals[0];
  return {
    proposals: [
      {
        ...listed,
        copy,
        deliveredRevision,
        proposal: { ...listed.proposal, ...proposalOverrides },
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
  readonly setProposals: (response: EnvironmentProposalsResponse) => void;
  readonly failProposalReads: (fail: boolean) => void;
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
  let currentProposals = proposalResponse;
  let failProposals = false;
  const { client, hosts } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.proposals": () => {
        proposalReads.push(
          useSettingsSaveMemoryStore.persist.getOptions().name ?? "",
        );
        if (failProposals)
          throw new Error("The proposal receipt is unreadable");
        return currentProposals;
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
    setProposals: (response) => {
      currentProposals = response;
    },
    failProposalReads: (fail) => {
      failProposals = fail;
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

/** The service while unreachable, with the saving person a member allowed to change the environment. */
function serviceDown(): ReviewServiceFixture {
  const service = createReviewServiceFixture(ENVIRONMENT_ID);
  service.members.add(ACCOUNT_A);
  service.mayChange.add(ACCOUNT_A);
  service.reachable = false;
  return service;
}

function proposeHold(
  service: ReviewServiceFixture,
  proposal: ReviewServiceProposal,
): ReviewServiceHold {
  const hold = service.propose(proposal);
  if (hold === null) throw new Error("Expected this proposal to create a hold");
  return hold;
}

/**
 * A window of the saving person makes the save while the sign-in service is
 * down; the local computer answers `proposals` only when `connected` is true.
 */
async function saveWhileServiceDown(
  service: ReviewServiceFixture,
  connected: boolean,
  proposals: EnvironmentProposalsResponse,
): Promise<{
  readonly probe: CoordinatorProbe;
  readonly applied: Mock<() => void>;
  readonly proposalId: string;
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
  const saved = await probe.held().beginUnread(
    VARIABLE_PUT,
    {
      accountId: ACCOUNT_A,
      environmentId: ENVIRONMENT_ID,
      hostId: HOST_ID,
      shownCopy: shownCopy(7),
      statedOs: "linux",
    },
    applied,
  );
  if (saved.kind !== "remembered") {
    throw new Error(`Expected a remembered save, got ${saved.kind}`);
  }
  harness.setProposals({
    proposals: proposals.proposals.map((listed) => ({
      ...listed,
      proposal: { ...listed.proposal, proposalId: saved.ticket.id },
    })),
  });
  await probe.held().reconcile(HOST_ID);
  return { probe, applied, proposalId: saved.ticket.id };
}

/** A hold that differs from the person's own save in one field. */
const HOLDS_THE_PERSON_DID_NOT_SAVE: ReadonlyArray<
  readonly [string, Partial<ReviewServiceProposal>]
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
    "environment.proposals": { major: 1, minor: 1 },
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
    const { applied, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await service.whenApplied(1);
    await recordsGone();

    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: hold.heldId },
    ]);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("applies the person's value when the stamped copy hides the live row", async () => {
    const service = serviceDown();
    const address = { kind: "variable", key: "API_URL", os: "linux" } as const;
    service.writeLive(address, { value: "row-not-shown-to-editor" });
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const applied = vi.fn<() => void>();
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "linux",
      },
      applied,
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the save to be remembered at intent");
    }
    const hiddenLive = service.live(address);
    if (hiddenLive === null) throw new Error("Expected the hidden live row");
    const hold = proposeHold(service, ownProposal(saved.ticket.id, undefined));
    harness.setProposals(
      proposedReceiptWith(
        saved.ticket.id,
        shownCopy(7),
        hiddenLive.revision,
        {},
      ),
    );
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([
      {
        userId: ACCOUNT_A,
        heldId: hold.heldId,
        status: 200,
        replayed: false,
      },
    ]);
    expect(service.applyProposals).toEqual([
      {
        proposalId: saved.ticket.id,
        hostId: HOST_ID,
        sharingGeneration: SHARING_GENERATION,
        kind: "variable",
        key: "API_URL",
        os: "linux",
        op: "put",
        valueDigest: await settingValueDigest(VARIABLE_VALUE),
      },
    ]);
    expect(service.live(address)?.value).toEqual(VARIABLE_VALUE);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it("leaves another device's deletion in Review after an offline save", async () => {
    const service = serviceDown();
    const address = { kind: "variable", key: "API_URL", os: "linux" } as const;
    service.writeLive(address, VARIABLE_VALUE);
    const beforeDelete = service.live(address);
    if (beforeDelete === null)
      throw new Error("The initial item was not written");
    service.deleteLive(address);

    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceiptWith(
        "receipt-placeholder",
        shownCopy(7),
        beforeDelete.revision,
        {},
      ),
    );
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([
      {
        userId: ACCOUNT_A,
        heldId: hold.heldId,
        status: 409,
        replayed: false,
      },
    ]);
    expect(service.live(address)).toBeNull();
    expect(service.holds()).toEqual([hold]);
  });

  it("keeps a save in Review when the receipt names a different shown copy", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceiptWith("receipt-placeholder", shownCopy(8), null, {}),
    );
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });

  it("leaves a per-OS save in Review when its receipt names another row", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "macos",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the save to be remembered at intent");
    }
    const hold = proposeHold(
      service,
      ownProposal(saved.ticket.id, { os: "linux" }),
    );
    harness.setProposals(
      proposedReceiptWith(saved.ticket.id, shownCopy(7), null, { os: "linux" }),
    );
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });

  it("applies an unstamped row choice of any when the hold is on any", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "any",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the save to be remembered at intent");
    }
    const hold = proposeHold(
      service,
      ownProposal(saved.ticket.id, { os: "any" }),
    );
    harness.setProposals(
      proposedReceiptWith(saved.ticket.id, shownCopy(7), null, { os: "any" }),
    );
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([
      {
        userId: ACCOUNT_A,
        heldId: hold.heldId,
        status: 200,
        replayed: false,
      },
    ]);
    expect(
      service.live({ kind: "variable", key: "API_URL", os: "any" })?.value,
    ).toEqual(VARIABLE_VALUE);
  });

  it.each(SHOWN_COPY_IDENTITY_CASES)(
    "leaves a save in Review when the receipt's $identityPart identity differs from the editor",
    async ({ receiptCopy }) => {
      const service = serviceDown();
      const probe = coordinatorProbe();
      const harness = bindingHarness(
        true,
        signedInServiceCloud(service),
        EMPTY_PROPOSALS,
      );
      render(tree(harness.binding, probe));
      await memoryOf(ACCOUNT_A);
      const saved = await probe.held().beginUnread(
        VARIABLE_PUT,
        {
          accountId: ACCOUNT_A,
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          shownCopy: shownCopy(7),
          statedOs: "linux",
        },
        vi.fn<() => void>(),
      );
      if (saved.kind !== "remembered") {
        throw new Error("Expected the save to be remembered at intent");
      }
      const hold = proposeHold(
        service,
        ownProposal(saved.ticket.id, undefined),
      );
      harness.setProposals(
        proposedReceiptWith(saved.ticket.id, receiptCopy, null, {}),
      );
      service.reachable = true;
      await probe.held().reconcile(HOST_ID);

      expect(service.applyAttempts).toEqual([]);
      expect(service.holds()).toEqual([hold]);
      expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
    },
  );

  it("leaves a save in Review when the matching stamp names another environment", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const copy = { ...shownCopy(7), environmentId: "environment-other" };
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: copy,
        statedOs: "linux",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the save to be remembered at intent");
    }
    const hold = proposeHold(service, ownProposal(saved.ticket.id, undefined));
    harness.setProposals(proposedReceiptWith(saved.ticket.id, copy, null, {}));
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });

  it("leaves a save in Review when the receipt generation differs from its stamp", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "linux",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the save to be remembered at intent");
    }
    const hold = proposeHold(
      service,
      ownProposal(saved.ticket.id, {
        sharingGeneration: SHARING_GENERATION + 1,
      }),
    );
    harness.setProposals(
      proposedReceiptWith(saved.ticket.id, shownCopy(7), null, {
        sharingGeneration: SHARING_GENERATION + 1,
      }),
    );
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });

  it("forgets setup saves when the receipt OS differs from the stated OS", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const value = { text: "make install" };
    const mapping: SettingsSaveMapping = {
      kind: "proposal",
      edit: {
        kind: "setup_script",
        key: "setup",
        os: "linux",
        operation: "put",
        value,
        canonicalValue: canonicalSettingValue(value),
      },
    };
    const saved = await probe.held().beginUnread(
      mapping,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "linux",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the setup save to be remembered at intent");
    }
    harness.setProposals(
      proposedReceiptWith(saved.ticket.id, shownCopy(7), null, {
        kind: "setup_script",
        key: "setup",
        os: "macos",
      }),
    );
    await probe.held().reconcile(HOST_ID);

    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
    expect(service.applyAttempts).toEqual([]);
  });

  it("does not replay a discarded save id and waits for the computer's new id", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    const oldHold = proposeHold(service, ownProposal(proposalId, undefined));
    expect(service.discard(ACCOUNT_A, oldHold.heldId)).toBe(true);
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);
    expect(service.propose(ownProposal(proposalId, undefined))).toBeNull();

    const next = await probe
      .held()
      .begin(
        VARIABLE_PUT,
        { ...contextFor(ACCOUNT_A), expectedLiveRevision: null },
        vi.fn<() => void>(),
      );
    if (next.kind !== "remembered") {
      throw new Error("Expected the next press to have a new proposal id");
    }
    const newHold = proposeHold(
      service,
      ownProposal(next.ticket.id, undefined),
    );
    expect(next.ticket.id).not.toBe(proposalId);
    expect(newHold.proposalIds).toEqual([next.ticket.id]);
    expect(service.applyAttempts).toEqual([]);
  });

  it("does not apply a hold with another proposal id even when its receipt is listed", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("proposal-a"),
    );
    const hold = proposeHold(
      service,
      ownProposal("6f1c1f0e-3a54-4c3e-9b1d-0d3c5a8f2a11", undefined),
    );
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(hold.proposalIds).not.toContain(proposalId);
    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
  });

  it("leaves an id-less service hold in Review", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("proposal-a"),
    );
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.includeProposalIds = false;
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
  });

  it("does not apply an older computer's proposal made under its own id", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const hostProposalId = "5a99bdbc-f56c-4e8b-8a7a-9f2992a3b541";
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      proposedReceipt(hostProposalId),
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const beginning = await probe
      .held()
      .begin(
        VARIABLE_PUT,
        { ...contextFor(ACCOUNT_A), expectedLiveRevision: null },
        vi.fn<() => void>(),
      );
    if (beginning.kind !== "remembered") {
      throw new Error("Expected the app save to have its own id");
    }
    const hold = proposeHold(service, ownProposal(hostProposalId, undefined));

    await probe.held().settle(beginning.ticket, true);
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(hostProposalId).not.toBe(beginning.ticket.id);
    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
  });

  it("applies after the receipts read fails once and succeeds on a later reconcile", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const harness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    render(tree(harness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const beginning = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "linux",
      },
      vi.fn<() => void>(),
    );
    if (beginning.kind !== "remembered") {
      throw new Error("Expected an unread save to be remembered at intent");
    }
    const hold = proposeHold(
      service,
      ownProposal(beginning.ticket.id, undefined),
    );
    harness.setProposals(proposedReceipt(beginning.ticket.id));
    harness.failProposalReads(true);
    await probe.held().reconcile(HOST_ID);
    expect(service.applyAttempts).toEqual([]);
    expect(useSettingsSaveMemoryStore.getState().records).toHaveProperty(
      beginning.ticket.id,
    );

    harness.failProposalReads(false);
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applyAttempts).toEqual([
      expect.objectContaining({ heldId: hold.heldId, status: 200 }),
    ]);
    expect(useSettingsSaveMemoryStore.getState().records).toEqual({});
  });

  it("never applies a save once its person signed out and another signed in before the service returned", async () => {
    const service = serviceDown();
    service.members.add(ACCOUNT_B);
    service.mayChange.add(ACCOUNT_B);
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      false,
      EMPTY_PROPOSALS,
    );
    act(() => useAuthStore.getState().setSignedOut());
    await recordsGone();
    act(() => setAccount(ACCOUNT_B));
    await memoryOf(ACCOUNT_B);
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);
    await vi.advanceTimersByTimeAsync(HOUR);

    expect(service.applyAttempts).toEqual([]);
    expect(service.holds()).toEqual([hold]);
  });

  it("leaves the hold for Review once the person lost the right to change it, and does not try again", async () => {
    const service = serviceDown();
    const { proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    // Still a member, so the review reads; no longer allowed to change it.
    service.mayChange.delete(ACCOUNT_A);
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await recordsGone();

    expect(service.applyAttempts).toEqual([
      {
        userId: ACCOUNT_A,
        heldId: hold.heldId,
        status: 403,
        replayed: false,
      },
    ]);
    expect(service.holds()).toEqual([hold]);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(service.applyAttempts).toHaveLength(1);
  });

  it("leaves the hold for Review when the setting was changed elsewhere meanwhile", async () => {
    const service = serviceDown();
    const { proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    const address = { kind: "variable", key: "API_URL", os: "linux" } as const;
    service.writeLive(address, { value: "https://other.example" });
    const changedElsewhere = service.live(address);
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await recordsGone();

    expect(service.applyAttempts).toEqual([
      {
        userId: ACCOUNT_A,
        heldId: hold.heldId,
        status: 409,
        replayed: false,
      },
    ]);
    expect(service.holds()).toEqual([hold]);
    expect(service.live(address)).toEqual(changedElsewhere);
  });

  it.each(HOLDS_THE_PERSON_DID_NOT_SAVE)(
    "does not apply a hold with %s that the computer lists as this save's proposal",
    async (_field, mismatch) => {
      const service = serviceDown();
      const { probe, proposalId } = await saveWhileServiceDown(
        service,
        true,
        proposedReceipt("proposal-a"),
      );
      const hold = proposeHold(service, ownProposal(proposalId, mismatch));
      service.reachable = true;
      await probe.held().reconcile(HOST_ID);

      expect(service.applyAttempts).toEqual([]);
      expect(service.holds()).toEqual([hold]);
    },
  );

  it.each(HOLDS_THE_PERSON_DID_NOT_SAVE)(
    "does not apply a hold with %s while the computer cannot be read, and keeps the save",
    async (_field, mismatch) => {
      const service = serviceDown();
      const { probe, proposalId } = await saveWhileServiceDown(
        service,
        false,
        EMPTY_PROPOSALS,
      );
      const hold = proposeHold(service, ownProposal(proposalId, mismatch));
      service.reachable = true;
      await probe.held().reconcile(HOST_ID);

      expect(service.applyAttempts).toEqual([]);
      expect(service.holds()).toEqual([hold]);
      expect(
        Object.keys(useSettingsSaveMemoryStore.getState().records),
      ).toHaveLength(1);
    },
  );

  it("waits for sign-in confirmation before applying the offline save", async () => {
    const service = serviceDown();
    const { proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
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
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    service.reachable = true;
    await vi.advanceTimersByTimeAsync(10 * SECOND);
    expect(service.applies).toEqual([]);

    const confirmedAt = Date.now();
    act(() => setAccount(ACCOUNT_A));
    await vi.advanceTimersByTimeAsync(2 * SECOND);
    await service.whenApplied(1);

    expect(Date.now() - confirmedAt).toBeLessThan(10 * SECOND);
    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: hold.heldId },
    ]);
  });

  it("applies the person's later save once the computer replaced the earlier one's hold", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    const later = await probe
      .held()
      .begin(
        LATER_VARIABLE_PUT,
        { ...contextFor(ACCOUNT_A), expectedLiveRevision: null },
        vi.fn<() => void>(),
      );
    if (later.kind !== "remembered") {
      throw new Error(`Expected a remembered save, got ${later.kind}`);
    }
    const earlier = proposeHold(service, ownProposal(proposalId, undefined));
    const replaced = proposeHold(
      service,
      ownProposal(later.ticket.id, { value: LATER_VALUE }),
    );
    expect(replaced.heldId).toBe(earlier.heldId);
    expect(replaced.revision).toBeGreaterThan(earlier.revision);
    service.reachable = true;
    await probe.held().reconcile(HOST_ID);

    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: replaced.heldId },
    ]);
    expect(service.live(replaced)?.value).toEqual(LATER_VALUE);
  });

  it("keeps a concurrent superseded Apply from changing the committed row", async () => {
    const service = serviceDown();
    const { probe, proposalId } = await saveWhileServiceDown(
      service,
      true,
      proposedReceipt("receipt-placeholder"),
    );
    const otherWindow = coordinatorProbe();
    render(
      tree(
        bindingHarness(false, signedInServiceCloud(service), EMPTY_PROPOSALS)
          .binding,
        otherWindow,
      ),
    );
    const hold = proposeHold(service, ownProposal(proposalId, undefined));
    const gate = Promise.withResolvers<void>();
    service.applyGate = gate.promise;
    service.reachable = true;
    const both = Promise.all([
      probe.held().reconcile(HOST_ID),
      otherWindow.held().reconcile(HOST_ID),
    ]);
    await service.whenApplyArrives(2);
    gate.resolve();
    await both;
    await recordsGone();

    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: hold.heldId },
    ]);
    expect(service.applyAttempts).toEqual([
      { userId: ACCOUNT_A, heldId: hold.heldId, status: 200, replayed: false },
      { userId: ACCOUNT_A, heldId: hold.heldId, status: 409, replayed: false },
    ]);
    expect(
      service.live({ kind: "variable", key: "API_URL", os: "linux" }),
    ).toMatchObject({ value: VARIABLE_VALUE });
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

  it("applies after the window closes just after the computer answers the save", async () => {
    const service = serviceDown();
    const probe = coordinatorProbe();
    const savingHarness = bindingHarness(
      true,
      signedInServiceCloud(service),
      EMPTY_PROPOSALS,
    );
    const saving = render(tree(savingHarness.binding, probe));
    await memoryOf(ACCOUNT_A);
    const saved = await probe.held().beginUnread(
      VARIABLE_PUT,
      {
        accountId: ACCOUNT_A,
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        shownCopy: shownCopy(7),
        statedOs: "linux",
      },
      vi.fn<() => void>(),
    );
    if (saved.kind !== "remembered") {
      throw new Error("Expected the offline save to be remembered at intent");
    }
    const hold = proposeHold(service, ownProposal(saved.ticket.id, undefined));
    savingHarness.setProposals(proposedReceipt(saved.ticket.id));
    await probe.held().settle(saved.ticket, true);
    expect(
      useSettingsSaveMemoryStore.getState().records[saved.ticket.id],
    ).toMatchObject({ receiptBase: null, expectedLiveRevision: null });
    saving.unmount();
    useSettingsSaveMemoryStore.persist.setOptions({
      name: settingsSaveMemoryKey(null),
    });
    useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });

    const reopened = coordinatorProbe();
    const reopenedHarness = bindingHarness(
      true,
      signedInServiceCloud(service),
      proposedReceipt(saved.ticket.id),
    );
    render(tree(reopenedHarness.binding, reopened));
    await memoryOf(ACCOUNT_A);
    service.reachable = true;
    await reopened.held().reconcile(HOST_ID);
    await service.whenApplied(1);
    await recordsGone();

    expect(service.applies).toEqual([
      { userId: ACCOUNT_A, heldId: hold.heldId },
    ]);
    expect(service.holds()).toEqual([]);
  });
});
