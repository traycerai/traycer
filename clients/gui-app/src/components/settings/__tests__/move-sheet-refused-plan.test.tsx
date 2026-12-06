import {
  emptyHostDirectory,
  type EmptyHostDirectory,
} from "@/lib/host/__tests__/empty-host-directory-fixture";
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
} from "@tanstack/react-query";
import { createAppQueryClient } from "@/lib/query-client";
import {
  advanceLegendListTime,
  installLegendListTestClock,
} from "@/components/chat/__tests__/legend-list-test-environment";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  waitForElementToBeRemoved,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { RpcErrorCode } from "@traycer/protocol/framework/index";
import type { EnvironmentStatusResponseV13 } from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  EnvironmentMovePlanResponseV20,
  EnvironmentMoveStageResponse,
  EnvironmentMoveStartRequest,
} from "@traycer/protocol/host/environment/move-contracts";
import { TEAM_TRANSFER_DISCLOSURE_VERSION } from "@traycer/protocol/host/environment/team-transfer-disclosure";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostOwnershipResult } from "@traycer-clients/shared/host-client/host-ownership";
import type {
  AuthEra,
  RequestContextListener,
  RequestContextProvider,
} from "@traycer-clients/shared/auth/request-context-provider";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { fakeEnvironmentCloud } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import type { HostsRunningConfiguration } from "@/components/settings/environment/hosts-running-configuration-model";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";
import { MoveSheet } from "@/components/settings/move-sheet";
import { MOVE_DISCLOSURE_VERSION } from "@/components/settings/move-sheet-model";
import { TeamGiveDialog } from "@/components/settings/panels/team-give-dialog";
import {
  GIVE_DISCLOSURE_HASH,
  GIVE_PLAN,
  GIVE_TEAM_ID,
  giveMoveStatus,
} from "@/components/settings/panels/__tests__/team-give-test-support";
import { TEAM_TRANSFER_NOT_CONFIRMED } from "@/components/settings/panels/team-give-copy";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { authQueryKeys } from "@/lib/query-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";

const HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
const ENVIRONMENT_ID = "env-personal";
const ATTEMPT_ID = "a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3";
const ACCEPTANCE_ID = "c3d4e5f6-0718-4a29-8b3c-4d5e6f708192";
const MANIFEST_HASH = "c".repeat(64);
const PERSONAL_TARGET = { kind: "personal" } as const;
const TEAM_TARGET = {
  kind: "team",
  environmentId: "env-team",
  teamId: GIVE_TEAM_ID,
} as const;
const PERSONAL_DIRECTORY: EnvironmentDirectoryResult = {
  kind: "ok",
  list: {
    environments: [
      {
        environmentId: ENVIRONMENT_ID,
        ownerKind: "user",
        ownerId: "user-me",
        roomId: "room-personal",
        label: "Personal",
      },
    ],
  },
};

const fixtureMock = vi.hoisted(
  (): {
    client: HostClient<HostRpcRegistry> | null;
    binding: {
      auth: unknown;
      directory: EmptyHostDirectory;
    } | null;
  } => ({
    client: null,
    binding: null,
  }),
);
// The Move dialog reads the computer through Settings' host model: the account
// lists it, reachable.
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const options = hostOptionsFixture({
    hosts: [
      hostScopeOptionFixture({
        hostId: "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60",
        name: "Old laptop",
      }),
    ],
    activeHostId: "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60",
  });
  return { useHostOptions: () => options };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: unknown) =>
    entry === null ? null : fixtureMock.client,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => fixtureMock.client,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => fixtureMock.binding,
    useHostClient: () => fixtureMock.client,
  };
});
vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: (): HostsRunningConfiguration => ({
      hosts: [],
      state: "ready",
      thisComputerUnread: false,
      hiddenRunning: false,
      readFailed: false,
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

function planOf(
  planHash: string,
  moves: readonly string[],
): EnvironmentMovePlanResponseV20 {
  return {
    planHash,
    planRevision: 1,
    hostVersion: "1.5.0",
    disclosureVersion: MOVE_DISCLOSURE_VERSION,
    rows: {
      moves: moves.map((key) => ({
        kind: "variable",
        key,
        os: null,
        label: key,
        detail: null,
      })),
      staysOnThisComputer: [],
      alreadyInPersonal: [],
      differsMasked: [],
    },
    guideDiffers: false,
    personalHoldsSecrets: false,
  };
}

const STALE_PLAN = planOf("hash-stale", ["STALE_ONE", "STALE_TWO"]);
const FRESH_PLAN = planOf("hash-fresh", [
  "FRESH_ONE",
  "FRESH_TWO",
  "FRESH_THREE",
]);

function planRefusal(code: RpcErrorCode, message: string): HostRpcError {
  return new HostRpcError({
    code,
    message,
    requestId: "plan-refused",
    method: "environment.move.plan",
    fatalDetails: null,
  });
}

const NOT_AWAITING = planRefusal(
  "E_MOVE_NOT_AWAITING",
  "No move is waiting for you to accept it.",
);

function stoppedStatus(): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    setup: { stage: "moving_settings", state: "failed" },
    move: {
      state: "retry",
      cause: "unavailable",
      attemptId: ATTEMPT_ID,
      acceptanceId: ACCEPTANCE_ID,
      target: PERSONAL_TARGET,
    },
  });
}

function registeringStatus(): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    setup: { stage: "registering", state: "running" },
  });
}

/** What the computer can read once a Retry has run the stopped move again. */
const RESUMED_STATUSES: readonly [string, EnvironmentStatusResponseV13][] = [
  [
    "running",
    environmentStatusFixture({
      setup: { stage: "moving_settings", state: "running" },
      move: {
        state: "running",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    }),
  ],
  [
    "applying",
    environmentStatusFixture({
      setup: { stage: "applying", state: "running" },
      move: {
        state: "running",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    }),
  ],
  [
    "already done",
    environmentStatusFixture({
      setup: { stage: "done", state: "done" },
      move: {
        state: "done",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    }),
  ],
];

function awaitingConsentStatus(): EnvironmentStatusResponseV13 {
  return environmentStatusFixture({
    setup: { stage: "moving_settings", state: "awaiting_consent" },
  });
}

/** What the computer answers; a test moves it along between reads. */
interface Computer {
  plan: EnvironmentMovePlanResponseV20;
  /** While set, every plan read is refused with it. */
  planFailure: Error | null;
  status: EnvironmentStatusResponseV13;
  /** Whether the computer's handshake lists `environment.setup.retry`. */
  servesRetry: boolean;
}

type OwnershipReader = (
  hostId: string,
  era: AuthEra,
) => Promise<HostOwnershipResult>;

interface Harness {
  readonly computer: Computer;
  readonly queryClient: QueryClient;
  readonly firstPlanAnswer: Promise<void>;
  readonly auth: object;
  readonly setOwnershipReader: (reader: OwnershipReader) => void;
  readonly ownershipReads: () => number;
  readonly waitForOwnershipReads: (count: number) => Promise<void>;
  readonly rotateBearer: () => void;
  readonly planReads: () => number;
  readonly retries: () => number;
  readonly statusReads: () => number;
  readonly stages: () => number;
  /** Holds the next status read unanswered until the returned function is called. */
  readonly holdNextStatusRead: () => () => void;
  /** Refuses the next `count` status reads; the one after them answers as usual. */
  readonly failNextStatusReads: (count: number) => void;
  /**
   * Holds the next plan read unanswered until the returned function is
   * called; the computer then answers with whatever it holds at that moment.
   */
  readonly holdNextPlanRead: () => () => void;
  readonly starts: EnvironmentMoveStartRequest[];
  readonly client: HostClient<HostRpcRegistry>;
}

function mountComputer(computer: Computer, queryClient: QueryClient): Harness {
  const starts: EnvironmentMoveStartRequest[] = [];
  const firstPlanAnswer = Promise.withResolvers<void>();
  let answeredFirstPlan = false;
  let retries = 0;
  let heldStatusRead: Promise<void> | null = null;
  let statusReadFailures = 0;
  let heldPlanRead: Promise<void> | null = null;
  let answered: EnvironmentMovePlanResponseV20 | null = null;
  const answerPlan = (): EnvironmentMovePlanResponseV20 => {
    try {
      if (computer.planFailure !== null) throw computer.planFailure;
      answered = computer.plan;
      return computer.plan;
    } finally {
      if (!answeredFirstPlan) {
        answeredFirstPlan = true;
        firstPlanAnswer.resolve();
      }
    }
  };
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.move.plan": () => {
        const held = heldPlanRead;
        heldPlanRead = null;
        return held === null ? answerPlan() : held.then(answerPlan);
      },
      "environment.status": () => {
        if (statusReadFailures > 0) {
          statusReadFailures -= 1;
          throw new Error("The status read was refused.");
        }
        const asked = computer.status;
        const held = heldStatusRead;
        heldStatusRead = null;
        return held === null ? asked : held.then(() => asked);
      },
      "environment.setup.retry": () => {
        retries += 1;
        return { attemptId: "retry-attempt" };
      },
      "environment.move.stage": (request) => {
        if (answered === null)
          throw new Error("The plan must be read before staging.");
        const { target } = request;
        const commonEvidence = {
          attemptId: ATTEMPT_ID,
          planHash: answered.planHash,
          planRevision: answered.planRevision,
          hostVersion: answered.hostVersion,
          itemCount: answered.rows.moves.length,
          keyChoices: request.keyChoices,
          sourceHostId: HOST_ID,
          sharingGeneration: 1,
        };
        if (target.kind === "team")
          return {
            evidence: {
              ...commonEvidence,
              targetKind: "team",
              environmentId: target.environmentId,
              teamId: target.teamId,
              disclosureVersion: TEAM_TRANSFER_DISCLOSURE_VERSION,
            },
            authorization: { disclosureHash: GIVE_DISCLOSURE_HASH },
          } satisfies EnvironmentMoveStageResponse;
        return {
          evidence: {
            ...commonEvidence,
            targetKind: "personal",
            environmentId: target.environmentId,
            disclosureVersion: answered.disclosureVersion,
          },
          authorization: { manifestHash: MANIFEST_HASH },
        } satisfies EnvironmentMoveStageResponse;
      },
      "environment.move.start": (request) => {
        starts.push(request);
        return {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
        };
      },
    },
  });
  const authn = fakeEnvironmentCloud((request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`))
      return { status: 200, body: { hosts: [{ purgePending: false }] } };
    if (path.endsWith("/move-acceptances"))
      return { status: 201, body: { acceptanceId: ACCEPTANCE_ID } };
    throw new Error(
      `Unexpected environment request: ${request.method} ${path}`,
    );
  });
  let authEra: AuthEra = {
    identity: "user-me",
    credentialGeneration: 1,
  };
  const changes = new Set<RequestContextListener>();
  const bearerRotations = new Set<(bearerChanged: boolean) => void>();
  const sessionVerifications = new Set<(nextEra: AuthEra) => void>();
  const requestContextProvider: Pick<
    RequestContextProvider,
    "onChange" | "onBearerRotated" | "onSessionVerified"
  > = {
    onChange: (listener) => {
      changes.add(listener);
      return () => changes.delete(listener);
    },
    onBearerRotated: (listener) => {
      bearerRotations.add(listener);
      return () => bearerRotations.delete(listener);
    },
    onSessionVerified: (listener) => {
      sessionVerifications.add(listener);
      return () => sessionVerifications.delete(listener);
    },
  };
  let ownershipReader: OwnershipReader = () =>
    Promise.resolve({ kind: "unauthorized" });
  let ownershipReadCount = 0;
  const ownershipReadWaiters = new Map<number, () => void>();
  const auth = {
    environmentCloud: () => authn.cloud,
    listEnvironments: () => Promise.resolve(PERSONAL_DIRECTORY),
    currentAuthEra: () => authEra,
    getRequestContextProvider: () => requestContextProvider,
    readHostOwnership: (hostId: string, era: AuthEra) => {
      ownershipReadCount += 1;
      ownershipReadWaiters.get(ownershipReadCount)?.();
      ownershipReadWaiters.delete(ownershipReadCount);
      return ownershipReader(hostId, era);
    },
  };
  fixtureMock.client = client;
  fixtureMock.binding = {
    auth,
    directory: emptyHostDirectory(),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user" },
    shareableTeams: [],
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.move.plan": { major: 2, minor: 0 },
    "environment.move.stage": { major: 1, minor: 0 },
    "environment.move.start": { major: 1, minor: 0 },
    "environment.status": { major: 1, minor: 3 },
    ...(computer.servesRetry
      ? { "environment.setup.retry": { major: 1, minor: 0 } }
      : {}),
  });
  return {
    computer,
    client,
    queryClient,
    firstPlanAnswer: firstPlanAnswer.promise,
    auth,
    setOwnershipReader: (reader) => {
      ownershipReader = reader;
    },
    ownershipReads: () => ownershipReadCount,
    waitForOwnershipReads: (count) => {
      if (ownershipReadCount >= count) return Promise.resolve();
      return new Promise((resolve) => {
        ownershipReadWaiters.set(count, resolve);
      });
    },
    rotateBearer: () => {
      authEra = {
        ...authEra,
        credentialGeneration: authEra.credentialGeneration + 1,
      };
      for (const listener of [...bearerRotations]) listener(true);
    },
    planReads: () =>
      messenger.calls.filter((call) => call.method === "environment.move.plan")
        .length,
    retries: () => retries,
    statusReads: () =>
      messenger.calls.filter((call) => call.method === "environment.status")
        .length,
    holdNextStatusRead: () => {
      const held = Promise.withResolvers<void>();
      heldStatusRead = held.promise;
      return () => held.resolve();
    },
    failNextStatusReads: (count) => {
      statusReadFailures = count;
    },
    holdNextPlanRead: () => {
      const held = Promise.withResolvers<void>();
      heldPlanRead = held.promise;
      return () => held.resolve();
    },
    stages: () =>
      messenger.calls.filter((call) => call.method === "environment.move.stage")
        .length,
    starts,
  };
}

/** A cache that drops an entry once nothing reads it: a closed sheet keeps no answer. */
function shortLivedQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
}

function mountSheet(computer: Computer): Harness {
  return mountSheetOn(computer, shortLivedQueryClient());
}

function mountSheetOn(computer: Computer, queryClient: QueryClient): Harness {
  const harness = mountComputer(computer, queryClient);
  render(
    <QueryClientProvider client={harness.queryClient}>
      <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
        <MoveSheet />
        <MoveProgressDialog />
      </RunnerHostProvider>
    </QueryClientProvider>,
  );
  openMoveSheet();
  return harness;
}

function openMoveSheet(): void {
  act(() => {
    useMoveSheetStore
      .getState()
      .openSheet({ hostId: HOST_ID, hostName: "Old laptop" });
  });
}

function closeMoveSheet(): void {
  act(() => {
    useMoveSheetStore.getState().closeSheet();
  });
}

const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-team",
  ownerKind: "organization",
  ownerId: GIVE_TEAM_ID,
  roomId: "room-team",
  label: "Acme",
  effectiveRole: "admin",
  kind: "team",
  hostCount: 1,
  providerHandle: "handle-a",
};

function mountGiveDialog(
  computer: Computer,
  onClose: (() => void) | undefined,
): Harness {
  const harness = mountComputer(computer, shortLivedQueryClient());
  renderGiveDialog(harness, onClose, undefined);
  return harness;
}

function renderGiveDialog(
  harness: Harness,
  onClose: (() => void) | undefined,
  onGiveMet: ((attemptId: string) => void) | undefined,
): void {
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TeamGiveDialog
        client={harness.client}
        hostId={HOST_ID}
        hostName="Old laptop"
        currentEnvironmentId={null}
        team={TEAM}
        onClose={onClose ?? (() => undefined)}
        onSent={() => () => undefined}
        onGiven={() => undefined}
        giveUnderWay={null}
        openedUnfinished={false}
        onGiveMet={onGiveMet ?? (() => undefined)}
      />
    </QueryClientProvider>,
  );
}

/** Lets a pending read land and render. */
async function settle(): Promise<void> {
  await advanceLegendListTime(50);
}

/** The next poll of `environment.status` (every 5 s at rest), and its render. */
async function deliverNextStatusRead(): Promise<void> {
  await advanceLegendListTime(5_000);
  await advanceLegendListTime(1);
}

/** The plan is read again, as the app does when a cached read goes stale. */
async function rereadPlan(harness: Harness): Promise<void> {
  await act(async () => {
    await harness.queryClient.invalidateQueries({
      predicate: (query) => query.queryKey.includes("environment.move.plan"),
    });
  });
  await settle();
}

function acceptButton(): HTMLElement {
  return screen.getByTestId("move-sheet-accept");
}

function acceptIsDisabled(): boolean {
  return acceptButton().hasAttribute("disabled");
}

function summaryText(): string | null {
  return screen.queryByTestId("move-sheet-moves-summary")?.textContent ?? null;
}

function planIsDrawn(): boolean {
  return (
    screen.queryByTestId("move-sheet-moves-summary") !== null ||
    screen.queryByTestId("move-sheet-nothing-to-move") !== null ||
    screen.queryByTestId("move-sheet-details") !== null
  );
}

beforeEach(() => {
  installLegendListTestClock();
  focusManager.setFocused(true);
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
});

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  resetNegotiatedManifests();
  fixtureMock.client = null;
  fixtureMock.binding = null;
  useAuthStore.getState().setSignedOut();
});

describe("<MoveSheet /> after a refused plan read", () => {
  it("shows the refusal when status cannot be read", async () => {
    const harness = mountComputer(
      {
        plan: STALE_PLAN,
        planFailure: NOT_AWAITING,
        status: awaitingConsentStatus(),
        servesRetry: true,
      },
      shortLivedQueryClient(),
    );
    harness.failNextStatusReads(2);
    render(
      <QueryClientProvider client={harness.queryClient}>
        <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
          <MoveSheet />
          <MoveProgressDialog />
        </RunnerHostProvider>
      </QueryClientProvider>,
    );
    openMoveSheet();
    await settle();
    expect(screen.getByText(NOT_AWAITING.message)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText(/has no move waiting to start/)).toBeNull();
  });

  it("shows nothing moved for an ended attempt", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    expect(summaryText()).toBe("2 variables");
    expect(acceptIsDisabled()).toBe(false);

    harness.computer.status = environmentStatusFixture({
      move: {
        state: "needs_person",
        reason: "consumed",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    });
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);

    expect(screen.getByTestId("move-sheet-not-awaiting").textContent).toContain(
      "Old laptop has no move waiting to start, so nothing moved.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(planIsDrawn()).toBe(false);
    expect(acceptIsDisabled()).toBe(true);
  });

  it("closes when a refused plan finds a running give", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: NOT_AWAITING,
      status: environmentStatusFixture({
        planes: { records: "local", broker: "local", room: "local" },
        setup: { stage: "moving_settings", state: "running" },
        move: {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
          target: TEAM_TARGET,
        },
      }),
      servesRetry: true,
    });

    await settle();
    await harness.firstPlanAnswer;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });

    expect(useMoveSheetStore.getState().target).toBeNull();
    expect(harness.statusReads()).toBeGreaterThan(0);
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
    expect(screen.queryByTestId("move-sheet-not-awaiting")).toBeNull();
    expect(screen.queryByText("Moving Old laptop to Personal")).toBeNull();
    expect(harness.starts).toEqual([]);
  });

  it("closes on an unnamed running attempt", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: NOT_AWAITING,
      status: environmentStatusFixture({
        setup: { stage: "moving_settings", state: "running" },
        move: {
          state: "running",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
          target: null,
        },
      }),
      servesRetry: true,
    });

    await settle();
    await harness.firstPlanAnswer;
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });

    expect(useMoveSheetStore.getState().target).toBeNull();
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
    expect(screen.queryByTestId("move-sheet-not-awaiting")).toBeNull();
    expect(screen.queryByText("Moving Old laptop to Personal")).toBeNull();
    expect(harness.starts).toEqual([]);
  });

  it("closes when the computer has become a team's", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    const statusReadsBeforeGive = harness.statusReads();

    harness.computer.status = environmentStatusFixture({
      principal: { kind: "team", teamName: "Acme" },
      setup: { stage: "done", state: "done" },
      move: {
        state: "done",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: TEAM_TARGET,
      },
    });
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await waitFor(() =>
      expect(harness.statusReads()).toBeGreaterThan(statusReadsBeforeGive),
    );

    expect(useMoveSheetStore.getState().target).toBeNull();
    expect(useMoveProgressDialogStore.getState().target).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
    expect(screen.queryByTestId("move-sheet-not-awaiting")).toBeNull();
    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();
    expect(harness.starts).toEqual([]);
  });

  it("hands a sheet opened before another computer's completed move to progress when its plan is refused", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    const statusReadsBeforeRefusal = harness.statusReads();

    harness.computer.status = environmentStatusFixture({
      setup: { stage: "done", state: "done" },
      consent: { acceptedAt: 1, planHash: "finished-plan" },
      move: {
        state: "done",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    });
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await waitFor(() =>
      expect(harness.statusReads()).toBeGreaterThan(statusReadsBeforeRefusal),
    );
    await settle();

    await waitFor(() =>
      expect(useMoveProgressDialogStore.getState().target).toEqual({
        hostId: HOST_ID,
        hostName: "Old laptop",
      }),
    );
    const dialog = screen.getByTestId("move-progress-dialog");
    expect(useMoveSheetStore.getState().target).toBeNull();
    await act(async () => {
      await harness.queryClient.invalidateQueries({
        predicate: (query) => query.queryKey.includes("environment.status"),
      });
    });
    expect(within(dialog).getByText("Old laptop is on Personal")).toBeTruthy();
    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();
    expect(harness.starts).toEqual([]);
  });

  it.each([
    [
      "a generic host refusal",
      planRefusal("RPC_ERROR", "The computer took too long to answer."),
    ],
    ["a transport failure", new Error("The connection closed.")],
  ])(
    "draws no plan and holds Move to Personal when the re-read fails with %s",
    async (_name, failure) => {
      const harness = mountSheet({
        plan: STALE_PLAN,
        planFailure: null,
        status: awaitingConsentStatus(),
        servesRetry: true,
      });
      await settle();
      expect(summaryText()).toBe("2 variables");

      harness.computer.planFailure = failure;
      await rereadPlan(harness);

      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
      expect(planIsDrawn()).toBe(false);
      expect(acceptIsDisabled()).toBe(true);
    },
  );

  it("runs the stopped move again on Retry, then draws and accepts the fresh plan", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforeRetry = harness.planReads();
    expect(planIsDrawn()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(1);
    expect(harness.planReads()).toBe(readsBeforeRetry);
    expect(planIsDrawn()).toBe(false);
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
    expect(acceptIsDisabled()).toBe(true);

    harness.computer.planFailure = null;
    harness.computer.plan = FRESH_PLAN;
    harness.computer.status = awaitingConsentStatus();
    await deliverNextStatusRead();
    await settle();

    expect(summaryText()).toBe("3 variables");
    expect(acceptIsDisabled()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("FRESH_ONE")).toBeTruthy();
    expect(screen.queryByText("STALE_ONE")).toBeNull();

    fireEvent.click(acceptButton());
    await settle();

    expect(harness.starts).toEqual([
      {
        attemptId: ATTEMPT_ID,
        planHash: FRESH_PLAN.planHash,
        acceptanceId: ACCEPTANCE_ID,
      },
    ]);
  });

  it.each(RESUMED_STATUSES)(
    "hands over to the move's progress when the re-run resumes without asking and the status reads %s",
    async (_name, resumedStatus) => {
      const harness = mountSheet({
        plan: STALE_PLAN,
        planFailure: null,
        status: awaitingConsentStatus(),
        servesRetry: true,
      });
      await settle();
      harness.computer.status = stoppedStatus();
      harness.computer.planFailure = NOT_AWAITING;
      await rereadPlan(harness);
      await deliverNextStatusRead();
      const readsBeforeRetry = harness.planReads();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(harness.retries()).toBe(1);
      expect(useMoveSheetStore.getState().target).not.toBeNull();

      harness.computer.status = registeringStatus();
      await deliverNextStatusRead();
      expect(useMoveSheetStore.getState().target).not.toBeNull();
      expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog")).toBeNull();

      harness.computer.status = resumedStatus;
      await deliverNextStatusRead();
      const dialog = await screen.findByTestId("move-progress-dialog");

      expect(useMoveSheetStore.getState().target).toBeNull();
      expect(useMoveProgressDialogStore.getState().target).toEqual({
        hostId: HOST_ID,
        hostName: "Old laptop",
      });
      expect(
        within(dialog).getByText("Moving Old laptop to Personal"),
      ).toBeTruthy();
      expect(screen.queryByTestId("move-sheet-accept")).toBeNull();
      expect(harness.planReads()).toBe(readsBeforeRetry);
      expect(harness.stages()).toBe(0);
      expect(harness.starts).toEqual([]);
    },
  );

  it("comes back to the refused line and its Retry when the re-run stops again before asking", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const releaseStatusRead = harness.holdNextStatusRead();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.retries()).toBe(1);
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();

    releaseStatusRead();
    await settle();

    expect(
      screen.getByText("Moving stopped: it couldn't finish. 0 items left."),
    ).toBeTruthy();
    expect(screen.queryByTestId("move-sheet-loading")).toBeNull();
    expect(planIsDrawn()).toBe(false);
    expect(acceptIsDisabled()).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(2);
  });

  it.each(["failed", "stalled"])(
    "re-runs again when the re-run stopped in registering as %s",
    async (state) => {
      const harness = mountSheet({
        plan: STALE_PLAN,
        planFailure: null,
        status: awaitingConsentStatus(),
        servesRetry: true,
      });
      await settle();
      harness.computer.status = stoppedStatus();
      harness.computer.planFailure = NOT_AWAITING;
      await rereadPlan(harness);
      await deliverNextStatusRead();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(harness.retries()).toBe(1);

      harness.computer.status = environmentStatusFixture({
        setup: { stage: "registering", state },
      });
      await deliverNextStatusRead();
      const stoppedLine =
        state === "stalled"
          ? "Moving stopped: it timed out. 0 items left."
          : "Moving stopped: it couldn't finish. 0 items left.";
      expect(screen.getByText(stoppedLine)).toBeTruthy();
      const readsBeforeSecondRetry = harness.planReads();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();

      expect(harness.retries()).toBe(2);
      expect(harness.planReads()).toBe(readsBeforeSecondRetry);
    },
  );

  it("asks the fresh plan when the re-run passes registering and waits for the person again", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforeRetry = harness.planReads();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.retries()).toBe(1);

    harness.computer.status = registeringStatus();
    await deliverNextStatusRead();

    expect(useMoveSheetStore.getState().target).not.toBeNull();
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
    expect(harness.planReads()).toBe(readsBeforeRetry);
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();

    harness.computer.planFailure = null;
    harness.computer.plan = FRESH_PLAN;
    harness.computer.status = environmentStatusFixture({
      setup: { stage: "moving_settings", state: "awaiting_consent" },
      move: {
        state: "needs_person",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        reason: "acceptance_missing",
        target: PERSONAL_TARGET,
      },
    });
    await deliverNextStatusRead();
    await settle();

    expect(summaryText()).toBe("3 variables");
    expect(acceptIsDisabled()).toBe(false);
    expect(harness.planReads()).toBe(readsBeforeRetry + 1);
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();
  });

  it("hides the plan it drew for the re-run's consent wait once a later status leaves that wait", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    harness.computer.planFailure = null;
    harness.computer.plan = FRESH_PLAN;
    harness.computer.status = awaitingConsentStatus();
    await deliverNextStatusRead();
    await settle();
    expect(summaryText()).toBe("3 variables");
    expect(acceptIsDisabled()).toBe(false);

    harness.computer.status = registeringStatus();
    await deliverNextStatusRead();

    expect(planIsDrawn()).toBe(false);
    expect(acceptIsDisabled()).toBe(true);
  });

  it("waits through a resumed consent that still carries the stopped attempt, then hands over", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforeRetry = harness.planReads();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.retries()).toBe(1);

    harness.computer.status = environmentStatusFixture({
      setup: { stage: "moving_settings", state: "awaiting_consent" },
      move: {
        state: "retry",
        cause: "unavailable",
        attemptId: ATTEMPT_ID,
        acceptanceId: ACCEPTANCE_ID,
        target: PERSONAL_TARGET,
      },
    });
    await deliverNextStatusRead();

    expect(harness.planReads()).toBe(readsBeforeRetry);
    expect(acceptIsDisabled()).toBe(true);
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();

    harness.computer.status = RESUMED_STATUSES[0][1];
    await deliverNextStatusRead();
    await screen.findByTestId("move-progress-dialog");

    expect(useMoveSheetStore.getState().target).toBeNull();
  });

  it("does not flash the old refusal from a status read sent before the retry", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.status = stoppedStatus();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforePoll = harness.statusReads();
    const releaseStatusRead = harness.holdNextStatusRead();
    await deliverNextStatusRead();
    expect(harness.statusReads()).toBe(readsBeforePoll + 1);
    harness.computer.status = registeringStatus();
    const releaseReplacement = harness.holdNextStatusRead();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.retries()).toBe(1);
    expect(harness.statusReads()).toBe(readsBeforePoll + 2);
    releaseStatusRead();
    await settle();

    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();

    releaseReplacement();
    await settle();

    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
  });

  it("keeps the plan refetch on a host without environment.setup.retry", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: stoppedStatus(),
      servesRetry: false,
    });
    await settle();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforeRetry = harness.planReads();
    expect(
      screen.getByText("Moving stopped: it couldn't finish. 0 items left."),
    ).toBeTruthy();

    harness.computer.planFailure = null;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(0);
    expect(harness.planReads()).toBe(readsBeforeRetry + 1);
    expect(summaryText()).toBe("2 variables");
    expect(acceptIsDisabled()).toBe(false);
    expect(harness.stages()).toBe(0);
  });

  it("only reads the plan again on Retry when the move is waiting for the person", async () => {
    const harness = mountSheet({
      plan: STALE_PLAN,
      planFailure: null,
      status: awaitingConsentStatus(),
      servesRetry: true,
    });
    await settle();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    await deliverNextStatusRead();
    const readsBeforeRetry = harness.planReads();
    expect(screen.getByTestId("move-sheet-not-awaiting").textContent).toContain(
      "Old laptop has no move waiting to start, so nothing moved.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    harness.computer.planFailure = null;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(0);
    expect(harness.planReads()).toBe(readsBeforeRetry + 1);
    expect(summaryText()).toBe("2 variables");
    expect(acceptIsDisabled()).toBe(false);
  });
});

describe("<TeamGiveDialog /> after a refused plan read", () => {
  it("holds Confirm at this computer when the re-read is refused", async () => {
    const harness = mountGiveDialog(
      {
        plan: GIVE_PLAN,
        planFailure: null,
        status: awaitingConsentStatus(),
        servesRetry: true,
      },
      undefined,
    );
    await settle();
    const confirm = (): HTMLElement =>
      screen.getByRole("button", { name: "Confirm at this computer" });
    expect(confirm().hasAttribute("disabled")).toBe(false);

    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);

    expect(screen.getByText(NOT_AWAITING.message)).toBeTruthy();
    expect(confirm().hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

    const readsBeforeRetry = harness.planReads();
    harness.computer.planFailure = null;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.planReads()).toBe(readsBeforeRetry + 1);
    expect(confirm().hasAttribute("disabled")).toBe(false);
  });

  it.each(["running", "retry"] as const)(
    "keeps the give dialog running while a move is %s, then closes when it ends",
    async (moveState) => {
      const onClose = vi.fn();
      const runningStatus =
        moveState === "retry"
          ? environmentStatusFixture({
              setup: { stage: "registering", state: "running" },
              move: {
                state: "retry",
                cause: "unavailable",
                attemptId: ATTEMPT_ID,
                acceptanceId: ACCEPTANCE_ID,
                target: PERSONAL_TARGET,
              },
            })
          : environmentStatusFixture({
              move: {
                state: "running",
                attemptId: ATTEMPT_ID,
                acceptanceId: ACCEPTANCE_ID,
                target: PERSONAL_TARGET,
              },
            });
      const harness = mountGiveDialog(
        {
          plan: GIVE_PLAN,
          planFailure: NOT_AWAITING,
          status: runningStatus,
          servesRetry: true,
        },
        onClose,
      );

      expect(
        await screen.findByTestId("team-computer-transfer-progress"),
      ).toBeTruthy();
      expect(
        screen
          .getByRole("button", { name: "Confirm at this computer" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen.getByRole("button", { name: "Cancel" }).hasAttribute("disabled"),
      ).toBe(false);
      expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(harness.starts).toEqual([]);

      harness.computer.status = environmentStatusFixture({
        setup: { stage: "done", state: "done" },
        consent: { acceptedAt: 1, planHash: GIVE_PLAN.planHash },
        move: {
          state: "done",
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
          target: PERSONAL_TARGET,
        },
      });
      const readsBeforeFinished = harness.statusReads();
      await act(async () => {
        await harness.queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes("environment.status"),
        });
      });
      await waitFor(() =>
        expect(harness.statusReads()).toBeGreaterThan(readsBeforeFinished),
      );

      expect(onClose).toHaveBeenCalledOnce();
      expect(harness.starts).toEqual([]);
    },
  );

  it("reports a same-team give found after a refused plan", async () => {
    const onGiveMet = vi.fn();
    const harness = mountComputer(
      {
        plan: GIVE_PLAN,
        planFailure: NOT_AWAITING,
        status: environmentStatusFixture({
          move: {
            state: "running",
            attemptId: ATTEMPT_ID,
            acceptanceId: ACCEPTANCE_ID,
            target: TEAM_TARGET,
          },
        }),
        servesRetry: true,
      },
      shortLivedQueryClient(),
    );
    renderGiveDialog(harness, undefined, onGiveMet);
    await waitFor(() => expect(onGiveMet).toHaveBeenCalledWith(ATTEMPT_ID));
    expect(harness.starts).toEqual([]);
  });

  it("shows the plan refusal and Retry when the busy computer's status cannot be read", async () => {
    const harness = mountComputer(
      {
        plan: GIVE_PLAN,
        planFailure: NOT_AWAITING,
        status: environmentStatusFixture({
          move: {
            state: "running",
            attemptId: ATTEMPT_ID,
            acceptanceId: ACCEPTANCE_ID,
            target: PERSONAL_TARGET,
          },
        }),
        servesRetry: true,
      },
      shortLivedQueryClient(),
    );
    harness.failNextStatusReads(1);
    renderGiveDialog(harness, undefined, undefined);

    expect(await screen.findByText(NOT_AWAITING.message)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    await waitFor(() => expect(harness.statusReads()).toBeGreaterThan(0));
    expect(screen.queryByTestId("team-computer-transfer-progress")).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "Confirm at this computer" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(harness.starts).toEqual([]);
  });

  it("keeps a confirmed read when a sign-in move lands before its effect cleanup", async () => {
    const recovery = Promise.withResolvers<HostOwnershipResult>();
    const harness = mountGiveDialog(
      {
        plan: GIVE_PLAN,
        planFailure: null,
        status: giveMoveStatus("done", ATTEMPT_ID, TEAM_TARGET),
        servesRetry: true,
      },
      undefined,
    );
    let readNumber = 0;
    harness.setOwnershipReader(() => {
      readNumber += 1;
      if (readNumber === 1) return Promise.resolve({ kind: "unauthorized" });
      if (readNumber === 2) return recovery.promise;
      return Promise.resolve({ kind: "unauthorized" });
    });
    await settle();

    expect(
      screen
        .getByRole("button", { name: "Confirm at this computer" })
        .hasAttribute("disabled"),
    ).toBe(false);
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm at this computer" }),
    );
    await settle();
    expect(harness.stages()).toBe(1);
    expect(harness.starts).toHaveLength(1);
    await harness.waitForOwnershipReads(1);
    expect(await screen.findByText(TEAM_TRANSFER_NOT_CONFIRMED)).toBeTruthy();
    harness.rotateBearer();
    await harness.waitForOwnershipReads(2);

    const queryKey = authQueryKeys.hostOwnershipAfterMove(
      harness.auth,
      "user-me",
      HOST_ID,
      ATTEMPT_ID,
    );
    const query = harness.queryClient.getQueryCache().find({
      queryKey,
      exact: true,
    });
    if (query === undefined) throw new Error("Ownership read is not cached");
    let movedAfterConfirmation = false;
    const unsubscribe = harness.queryClient
      .getQueryCache()
      .subscribe((event) => {
        if (
          event.type === "updated" &&
          event.query.queryHash === query.queryHash &&
          event.action.type === "success" &&
          event.query.state.data === "confirmed"
        ) {
          movedAfterConfirmation = true;
          harness.rotateBearer();
        }
      });
    await act(async () => {
      recovery.resolve({
        kind: "ok",
        host: {
          hostId: HOST_ID,
          owner: { kind: "team", id: GIVE_TEAM_ID, name: "Acme" },
          kind: "personal",
          remoteAccess: false,
          sharingGeneration: null,
          environmentId: null,
        },
      });
      await recovery.promise;
    });
    unsubscribe();

    expect(movedAfterConfirmation).toBe(true);
    await waitForElementToBeRemoved(() =>
      screen.queryByText(TEAM_TRANSFER_NOT_CONFIRMED),
    );
    expect(harness.ownershipReads()).toBe(2);
    expect(harness.queryClient.getQueryData(queryKey)).toBe("confirmed");
  });
});

describe("<TeamGiveDialog /> reopened over an earlier opening's answer", () => {
  it("holds Confirm at this computer on a reopen until this opening's read answers", async () => {
    const harness = mountComputer(
      {
        plan: GIVE_PLAN,
        planFailure: null,
        status: awaitingConsentStatus(),
        servesRetry: true,
      },
      createAppQueryClient(),
    );
    renderGiveDialog(harness, undefined, undefined);
    await settle();
    const confirm = (): HTMLElement =>
      screen.getByRole("button", { name: "Confirm at this computer" });
    expect(confirm().hasAttribute("disabled")).toBe(false);
    cleanup();

    const answer = harness.holdNextPlanRead();
    renderGiveDialog(harness, undefined, undefined);
    await settle();

    expect(confirm().hasAttribute("disabled")).toBe(true);

    answer();
    await settle();

    expect(confirm().hasAttribute("disabled")).toBe(false);
  });
});

describe("<MoveSheet /> reopened over an earlier opening's answer", () => {
  /**
   * The app's own cache, which keeps a closed sheet's answers for minutes and
   * calls an answer fresh for a minute. Only its retry is switched off: a
   * retried refusal waits out a backoff the fake clock does not run here.
   */
  function mountWithAppCache(computer: Computer): Harness {
    const queryClient = createAppQueryClient();
    queryClient.setDefaultOptions({
      ...queryClient.getDefaultOptions(),
      queries: { ...queryClient.getDefaultOptions().queries, retry: false },
    });
    return mountSheetOn(computer, queryClient);
  }

  const awaitingComputer = (): Computer => ({
    plan: STALE_PLAN,
    planFailure: null,
    status: awaitingConsentStatus(),
    servesRetry: true,
  });

  it("offers no plan and holds Move to Personal until this opening's read answers, then accepts the fresh plan", async () => {
    const harness = mountWithAppCache(awaitingComputer());
    await settle();
    expect(summaryText()).toBe("2 variables");
    closeMoveSheet();
    await settle();

    harness.computer.plan = FRESH_PLAN;
    const answer = harness.holdNextPlanRead();
    openMoveSheet();
    await settle();

    expect(harness.planReads()).toBe(2);
    expect(planIsDrawn()).toBe(false);
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Leave on this computer only" }),
    ).toBeNull();
    expect(acceptIsDisabled()).toBe(true);

    answer();
    await settle();

    expect(summaryText()).toBe("3 variables");
    expect(acceptIsDisabled()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Details" }));
    expect(screen.getByText("FRESH_ONE")).toBeTruthy();
    expect(screen.queryByText("STALE_ONE")).toBeNull();
    expect(
      screen.getAllByRole("button", { name: "Leave on this computer only" })
        .length,
    ).toBeGreaterThan(0);

    fireEvent.click(acceptButton());
    await settle();

    expect(harness.starts).toEqual([
      {
        attemptId: ATTEMPT_ID,
        planHash: FRESH_PLAN.planHash,
        acceptanceId: ACCEPTANCE_ID,
      },
    ]);
  });

  it("shows no refusal line or Retry from the last opening until this opening's read answers", async () => {
    const harness = mountWithAppCache(awaitingComputer());
    await settle();
    harness.computer.planFailure = NOT_AWAITING;
    await rereadPlan(harness);
    expect(screen.getByTestId("move-sheet-not-awaiting").textContent).toContain(
      "Old laptop has no move waiting to start, so nothing moved.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    closeMoveSheet();
    await settle();

    const answer = harness.holdNextPlanRead();
    openMoveSheet();
    await settle();

    expect(screen.queryByText(NOT_AWAITING.message)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(acceptIsDisabled()).toBe(true);

    answer();
    await settle();

    expect(screen.getByTestId("move-sheet-not-awaiting").textContent).toContain(
      "Old laptop has no move waiting to start, so nothing moved.",
    );
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("runs the stopped move again from Retry only once this opening's status has answered stopped", async () => {
    const harness = mountWithAppCache({
      plan: STALE_PLAN,
      planFailure: NOT_AWAITING,
      status: stoppedStatus(),
      servesRetry: true,
    });
    await settle();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    closeMoveSheet();
    await settle();

    const answerStatus = harness.holdNextStatusRead();
    const readsBeforeReopen = harness.planReads();
    openMoveSheet();
    await settle();
    expect(screen.getByTestId("move-sheet-loading")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

    answerStatus();
    await settle();
    expect(
      screen.getByText("Moving stopped: it couldn't finish. 0 items left."),
    ).toBeTruthy();
    const readsAfterReopen = harness.planReads();
    expect(readsAfterReopen).toBe(readsBeforeReopen + 1);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(1);
    expect(harness.planReads()).toBe(readsAfterReopen);
  });

  it("does not run the stopped move again from Retry while this opening's status read has failed", async () => {
    const harness = mountWithAppCache({
      plan: STALE_PLAN,
      planFailure: NOT_AWAITING,
      status: stoppedStatus(),
      servesRetry: true,
    });
    await settle();
    closeMoveSheet();
    await settle();

    harness.failNextStatusReads(2);
    openMoveSheet();
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(0);

    await deliverNextStatusRead();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();

    expect(harness.retries()).toBe(1);
  });
});
