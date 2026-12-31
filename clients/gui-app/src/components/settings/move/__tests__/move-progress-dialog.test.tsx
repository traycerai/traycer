import { scopedPersistKey } from "@/lib/persist/keys";
import { beginMove, useMoveActivities } from "@/stores/settings/move-activity";
import * as hostRead from "@/hooks/environment/use-environment-host-read-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  emptyHostDirectory,
  type EmptyHostDirectory,
} from "@/lib/host/__tests__/empty-host-directory-fixture";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
  useQueryClient,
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
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type {
  EnvironmentStatusResponseV14,
  SetupAttempt,
} from "@traycer/protocol/host/environment-schemas";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentHostBinding,
  EnvironmentHostReadResponseV11,
} from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { fakeEnvironmentCloud } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { RetryableTransportError } from "@traycer-clients/shared/host-transport/host-messenger";
import { createFakeRunnerHost } from "../../../../../__tests__/create-fake-runner-host";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { DONE_CLOSE_DELAY_MS } from "@/components/settings/move/done-close-delay";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { MoveProgressLine } from "@/components/settings/move/move-progress-line";
import { hostSettingsCardState } from "@/components/settings/panels/host-overview-settings-card-model";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  environmentStatusPollLanes,
  itemStatusFixture,
  pendingUploadFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { onePlanMoveKeys } from "@/lib/query-keys/one-plan-move-keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  clearHostDoorState,
  noteHostDoorState,
} from "@/stores/host/host-door-state-store";
import { useHostsPageStore } from "@/stores/settings/hosts-page-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useOnePlanMoveStore } from "@/stores/settings/one-plan-move-store";
import {
  type PendingMove,
  hasActiveMoveForHost,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";

const OTHER_HOST_ID = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const HOST_ID = "8f0c2a4e-5b1d-4c3e-9a7f-1e2d3c4b5a60";
const ENVIRONMENT_ID = "env-personal";
const ATTEMPT_ID = "a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3";
const ACCEPTANCE_ID = "c3d4e5f6-0718-4a29-8b3c-4d5e6f708192";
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
    otherClient: HostClient<HostRpcRegistry> | null;
    binding: {
      auth: unknown;
      directory: EmptyHostDirectory;
    } | null;
  } => ({
    client: null,
    otherClient: null,
    binding: null,
  }),
);
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string) =>
    hostId === OTHER_HOST_ID ? fixtureMock.otherClient : fixtureMock.client,
}));
vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => fixtureMock.binding,
    useHostClient: () => fixtureMock.client,
  };
});
vi.mock("@/hooks/host/use-host-client-for", () => ({
  useHostClientFor: (entry: unknown) =>
    entry === null ? null : fixtureMock.client,
}));
// The account's computers as the host model lists them: the Move's computer,
// the window's active one, reachable until a test says otherwise. A change
// reaches the dialog the way a host-list change does, through a subscription.
const hostsMock = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const hosts = {
    connectable: true,
    /** The account still lists the computer. */
    listed: true,
    /** The account's host list shows it offline, while it keeps a route. */
    listedOffline: false,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setConnectable: (connectable: boolean) => {
      hosts.connectable = connectable;
      for (const listener of listeners) listener();
    },
    setListed: (listed: boolean) => {
      hosts.listed = listed;
      for (const listener of listeners) listener();
    },
    setListedOffline: (listedOffline: boolean) => {
      hosts.listedOffline = listedOffline;
      for (const listener of listeners) listener();
    },
  };
  return hosts;
});
vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () => {
      const connectable = useSyncExternalStore(
        hostsMock.subscribe,
        () => hostsMock.connectable,
      );
      const listed = useSyncExternalStore(
        hostsMock.subscribe,
        () => hostsMock.listed,
      );
      const listedOffline = useSyncExternalStore(
        hostsMock.subscribe,
        () => hostsMock.listedOffline,
      );
      return useMemo(
        () =>
          hostOptionsFixture({
            hosts: listed
              ? [
                  hostScopeOptionFixture({
                    hostId: HOST_ID,
                    name: "Old laptop",
                    connectable,
                    isLocalMachine: false,
                    ...(listedOffline
                      ? {
                          health: {
                            state: "offline",
                            label: "Offline",
                            detail: null,
                            tone: "idle",
                          },
                        }
                      : {}),
                  }),
                ]
              : [],
          }),
        [connectable, listed, listedOffline],
      );
    },
  };
});
// The Details drawer has its own suite; the dialog only needs its button and
// the subject Export diagnostics opens it for, or none: a build with no pool
// has no binding answer.
interface DetailsSubjectFixture {
  readonly environmentId: string;
  readonly kind: "host_settings";
  readonly key: string;
}
const BOUND_SUBJECT: DetailsSubjectFixture = {
  environmentId: "env-personal",
  kind: "host_settings",
  key: "details-subject",
};
const detailsMock = vi.hoisted(
  (): { subject: DetailsSubjectFixture | null } => ({ subject: null }),
);
vi.mock(
  "@/components/settings/details/use-host-settings-details-subject",
  () => ({ useHostSettingsDetailsSubject: () => detailsMock.subject }),
);
vi.mock("@/components/settings/details/settings-details-button", () => ({
  SettingsDetailsButton: () => <button type="button">Details</button>,
  SettingsDetailsDialog: (props: {
    readonly open: boolean;
    readonly initialTab: string;
  }) =>
    props.open ? (
      <div data-testid="details-dialog" data-tab={props.initialTab} />
    ) : null,
}));
// Whether this build reads host bindings from the pool: the no-binding export
// stands in only where it does not.
const poolMock = vi.hoisted((): { readsPool: boolean; answerer?: string } => ({
  readsPool: false,
}));
vi.mock(
  "@/hooks/environment/use-host-environment-bindings-query",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/hooks/environment/use-host-environment-bindings-query")
      >();
    return {
      ...actual,
      readsHostBindingsFromPool: () => poolMock.readsPool,
      hostEnvironmentBindingQueryKey: (hostId: string, viewerUserId: string) =>
        poolMock.readsPool
          ? hostQueryKeys.environmentBindingForViewer(
              poolMock.answerer ?? hostId,
              hostId,
              viewerUserId,
            )
          : actual.hostEnvironmentBindingQueryKey(hostId, viewerUserId),
    };
  },
);
// The file a no-binding export saves, observed where it leaves the app.
const saveMock = vi.hoisted(() => ({
  saveBlobToDisk:
    vi.fn<
      (blob: Blob, suggestedName: string, fileSave: unknown) => Promise<null>
    >(),
}));
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  saveBlobToDisk: saveMock.saveBlobToDisk,
}));

const LOCAL_PLANES = {
  records: "local",
  broker: "local",
  room: "local",
} as const;
const MOVE_ATTEMPT = {
  attemptId: ATTEMPT_ID,
  acceptanceId: ACCEPTANCE_ID,
  target: { kind: "personal" },
} as const;

/** The computer's status while its accepted move runs: `applied` of `total` items done. */
function movingStatus(
  applied: number,
  total: number,
): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    planes: LOCAL_PLANES,
    setup: { stage: "moving_settings", state: "running" },
    move: { ...MOVE_ATTEMPT, state: "running" },
    items: Array.from({ length: total }, (_, index) =>
      itemStatusFixture({
        kind: "variable",
        key: `ITEM_${String(index)}`,
        status: index < applied ? "applied" : "pending",
      }),
    ),
  });
}

/** A move that stopped with one of three items applied. */
function stoppedStatus(
  state: "stalled" | "failed",
): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    planes: LOCAL_PLANES,
    setup: { stage: "moving_settings", state },
    move: { ...MOVE_ATTEMPT, state: "retry", cause: "unavailable" },
    items: [
      itemStatusFixture({ kind: "variable", key: "A", status: "applied" }),
      itemStatusFixture({ kind: "variable", key: "B", status: "pending" }),
      itemStatusFixture({ kind: "variable", key: "C", status: "pending" }),
    ],
  });
}

/** The finished move on a connected computer: no Local row left, the accepted move on record, one reported item per entry of `itemStatuses`. */
function movedStatusOf(
  itemStatuses: readonly ("applied" | "pending")[],
): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    consent: { acceptedAt: Date.UTC(2026, 9, 20, 12), planHash: "hash-1" },
    setup: { stage: "done", state: "done" },
    move: { ...MOVE_ATTEMPT, state: "done" },
    reachability: "connected",
    items: itemStatuses.map((status, index) =>
      itemStatusFixture({
        kind: "variable",
        key: `ITEM_${String(index)}`,
        status,
      }),
    ),
  });
}

/** `applied` of `total` item statuses, applied ones first. */
function itemStatusesOf(
  applied: number,
  total: number,
): readonly ("applied" | "pending")[] {
  return Array.from({ length: total }, (_, index) =>
    index < applied ? "applied" : "pending",
  );
}

/** The finished move with every reported item applied and one upload still pending. */
function movedStatusWithPendingUpload(): EnvironmentStatusResponseV14 {
  return {
    ...movedStatusOf(itemStatusesOf(3, 3)),
    pendingUploads: [
      pendingUploadFixture({ kind: "variable", key: "PENDING" }),
    ],
  };
}

/** The finished move with all three items applied. */
function movedStatus(): EnvironmentStatusResponseV14 {
  return movedStatusOf(["applied", "applied", "applied"]);
}

/**
 * A committed one-plan move that still owes `rows` stage operations: Personal's
 * three items are applied, and the host keeps the move at `moving_settings`.
 */
function owedStatus(
  state: "running" | "stalled",
  rows: readonly string[],
): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    setup: { stage: "moving_settings", state },
    items: itemStatusesOf(3, 3).map((status, index) =>
      itemStatusFixture({
        kind: "variable",
        key: `ITEM_${String(index)}`,
        status,
      }),
    ),
    pendingUploads: rows.map((key) =>
      pendingUploadFixture({ kind: "model_provider_key", key }),
    ),
  });
}

/**
 * What the host answers once a one-plan move into Personal has finished: bound
 * to Personal on Personal's planes, with no accepted-move marker (`consent`
 * stays null) and no setup left. Personal's three items are applied.
 */
function followedStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    items: itemStatusesOf(3, 3).map((status, index) =>
      itemStatusFixture({
        kind: "variable",
        key: `ITEM_${String(index)}`,
        status,
      }),
    ),
  });
}

/** A computer at rest on its own settings, the status the Overview card reads as `local`. */
function localStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({ planes: LOCAL_PLANES });
}

const DEFAULT_PERSONAL_BINDING: EnvironmentHostReadResponseV11 = {
  hostId: HOST_ID,
  environment: {
    environmentId: ENVIRONMENT_ID,
    ownerKind: "user",
    ownerId: "user-me",
    roomId: "room-personal",
    label: "Personal",
  },
  explicit: false,
  canUnbind: false,
  enrolledByUserId: null,
  sharingGeneration: 5,
};

/** What the computer answers `environment.status` with; a test changes it to move the computer along. */
interface StatusFeed {
  answer: EnvironmentStatusResponseV14;
  attempts: readonly SetupAttempt[];
  /** While set, a status request waits on it before the computer answers. */
  hold: Promise<void> | null;
  binding: EnvironmentHostReadResponseV11;
  /** Pool binding answer (no sharingGeneration field) when readsPool is enabled. */
  poolBinding: EnvironmentHostBinding | null;
  /** While set, a binding request waits on it before the computer answers. */
  bindingHold: Promise<void> | null;
}

type Verdict = "committed" | "closed";
type VerdictAnswer = Verdict | Promise<Verdict>;
const verdicts = new Map<
  string,
  { move: PendingMove["move"]; verdict: VerdictAnswer }
>();

function watchMove({
  verdict,
  ...pending
}: PendingMove & { readonly verdict: VerdictAnswer }): void {
  const { move } = pending;
  verdicts.set(
    `/api/v3/hosts/${move.hostId}/move-acceptances/${move.acceptanceId}`,
    { move, verdict },
  );
  useSettingsEnvironmentPickStore.getState().waitForMove(pending);
}

interface Harness {
  readonly verdictPaths: readonly string[];
  readonly feed: StatusFeed;
  readonly queryClient: QueryClient;
  /** How many times the dialog has asked the computer for its status. */
  readonly statusReads: () => number;
  /** The fake clock's time at each status request, in order. */
  readonly statusReadTimes: () => readonly number[];
  /** The params of every request the dialog sent for `method`. */
  readonly requests: (method: string) => readonly unknown[];
  /** Every method the dialog asked the computer, in order. */
  readonly methods: () => readonly string[];
}

/** The dialog over a computer that answers `answer`, closed until {@link openDialog}. */
function mount(answer: EnvironmentStatusResponseV14): Harness {
  return mountOn(
    answer,
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    }),
  );
}

function mountOn(
  answer: EnvironmentStatusResponseV14,
  queryClient: QueryClient,
): Harness {
  return mountOnWithExtra(answer, queryClient, null);
}

function mountWithExtra(
  answer: EnvironmentStatusResponseV14,
  extraChild: ReactNode,
): Harness {
  return mountOnWithExtra(
    answer,
    new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false },
      },
    }),
    extraChild,
  );
}

function mountOnWithExtra(
  answer: EnvironmentStatusResponseV14,
  queryClient: QueryClient,
  extraChild: ReactNode,
): Harness {
  const feed: StatusFeed = {
    answer,
    attempts: [],
    hold: null,
    binding: DEFAULT_PERSONAL_BINDING,
    poolBinding: null,
    bindingHold: null,
  };
  const statusReadTimes: number[] = [];
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.status": () => {
        statusReadTimes.push(Date.now());
        return feed.hold === null
          ? feed.answer
          : feed.hold.then(() => feed.answer);
      },
      "environment.host.read": () =>
        feed.bindingHold === null
          ? feed.binding
          : feed.bindingHold.then(() => feed.binding),
      "environment.binding.read": () => {
        const { sharingGeneration: _omitted, ...fallback } = feed.binding;
        const response: EnvironmentHostBinding = feed.poolBinding ?? fallback;
        return feed.bindingHold === null
          ? response
          : feed.bindingHold.then(() => response);
      },
      "environment.setup.retry": () => ({ attemptId: "retry-1" }),
      "environment.setup.attempts": () => ({ attempts: [...feed.attempts] }),
    },
  });
  const verdictPaths: string[] = [];
  const authn = fakeEnvironmentCloud(async (request) => {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path.includes("/move-acceptances/")) {
      verdictPaths.push(path);
      const receipt = verdicts.get(path);
      if (receipt === undefined)
        throw new Error(`Unexpected verdict request: ${path}`);
      const { move } = receipt;
      const committed = (await receipt.verdict) === "committed";
      return {
        status: 200,
        body: committed
          ? {
              state: "consumed",
              acceptanceId: move.acceptanceId,
              result: {
                targetKind: "one_plan",
                commit: {
                  acceptanceId: move.acceptanceId,
                  direction: move.direction,
                  sharingGeneration: move.commitGeneration,
                  environmentId: move.targetEnvironmentId,
                  targetEnvironmentId: move.targetEnvironmentId,
                },
              },
            }
          : { state: "closed", acceptanceId: move.acceptanceId },
      };
    }
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`))
      return { status: 200, body: { hosts: [{ purgePending: false }] } };
    throw new Error(
      `Unexpected environment request: ${request.method} ${path}`,
    );
  });
  fixtureMock.client = client;
  fixtureMock.binding = {
    auth: {
      environmentCloud: () => authn.cloud,
      listEnvironments: () => Promise.resolve(PERSONAL_DIRECTORY),
    },
    directory: emptyHostDirectory(),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user" },
    shareableTeams: [],
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 4 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.setup.retry": { major: 1, minor: 0 },
    "environment.setup.attempts": { major: 1, minor: 0 },
  });
  render(
    <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
      <QueryClientProvider client={queryClient}>
        <MoveProgressDialog />
        {extraChild}
      </QueryClientProvider>
    </RunnerHostProvider>,
  );
  return {
    feed,
    verdictPaths,
    queryClient,
    statusReads: () =>
      messenger.calls.filter((call) => call.method === "environment.status")
        .length,
    statusReadTimes: () => statusReadTimes,
    requests: (method) =>
      messenger.calls
        .filter((call) => call.method === method)
        .map((call) => call.params),
    methods: () => messenger.calls.map((call) => call.method),
  };
}

function openDialog(): void {
  act(() => {
    useMoveProgressDialogStore
      .getState()
      .openDialog({ hostId: HOST_ID, hostName: "Old laptop" });
  });
}

async function advance(ms: number): Promise<void> {
  await advanceLegendListTime(ms);
}

/** Advances in 100 ms steps, so each read settles before the next tick. */
async function advanceInSteps(ms: number): Promise<void> {
  for (let elapsed = 0; elapsed < ms; elapsed += 100) {
    await advance(100);
  }
}

/**
 * The next status read: the move's poll lane asks again within 500 ms to 2 s,
 * and a settled read reaches the render through the query notifier's
 * zero-delay timer, which the fake clock runs a millisecond later.
 */
async function deliverNextStatusRead(): Promise<void> {
  await advance(environmentStatusPollLanes().moveRunning.maxDelayMs);
  await advance(1);
}

/**
 * The next status read of a computer whose move is not running (stopped, or
 * at rest): the steady lane asks every 5 s.
 */
async function deliverSteadyStatusRead(): Promise<void> {
  await advance(environmentStatusPollLanes().steady.initialDelayMs);
  await advance(1);
}

/** Opens the dialog the way the one-plan review does once the move is committed. */
function openOnePlan(input: {
  readonly planId: string;
  readonly movedCount: number;
  readonly destinationLabel: string;
  readonly destinationKind: "local" | "personal" | "team";
  readonly targetEnvironmentId?: string | null;
  readonly commitGeneration?: number;
  readonly commitKnown?: boolean;
  readonly verdict?: VerdictAnswer;
  readonly onLocal?: () => void;
}): void {
  act(() => {
    const { onLocal, verdict, ...target } = input;
    const acceptanceId =
      input.planId === "old"
        ? "11111111-1111-4111-8111-111111111111"
        : ACCEPTANCE_ID;
    const named = {
      hostId: HOST_ID,
      hostName: "Old laptop",
      ...target,
      acceptanceId,
    };
    if (input.commitGeneration !== undefined) {
      const picks = useSettingsEnvironmentPickStore.getState();
      const move = {
        hostId: HOST_ID,
        hostName: named.hostName,
        acceptanceId,
        direction: (
          {
            team: "team_to_team",
            local: "personal_to_local",
            personal: "team_to_personal",
          } as const
        )[input.destinationKind],
        sourceEnvironmentId:
          input.destinationKind === "local" ? ENVIRONMENT_ID : "env-a",
        targetEnvironmentId:
          input.destinationKind === "local"
            ? null
            : (input.targetEnvironmentId ?? ENVIRONMENT_ID),
        destinationKind: input.destinationKind,
        commitGeneration: input.commitGeneration,
      };
      const pending = {
        userId: "user-me",
        act: picks.startMove(HOST_ID),
        onLocal,
      };
      if (input.commitKnown !== false) {
        const live = { ...move, attemptId: ATTEMPT_ID };
        beginMove({
          ...live,
          userId: pending.userId,
          committed: true,
          stopped: false,
          lastAnswer: Date.now(),
        });
        picks.waitForMove({ ...pending, move: live, committed: true });
        useMoveProgressDialogStore
          .getState()
          .openDialog({ ...named, attemptId: ATTEMPT_ID });
        return;
      }
      watchMove({ ...pending, move, verdict: verdict ?? "committed" });
    }
    useMoveProgressDialogStore.getState().openDialog(named);
  });
}

/**
 * The computer after the commit but before the follow, as the host reports
 * it: the follow is the last owed step, so setup stays at `moving_settings`
 * while the computer is unbound on its own planes and no row is owed.
 */
function unfollowedStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    planes: LOCAL_PLANES,
    principal: null,
    bindingGeneration: null,
    setup: { stage: "moving_settings", state: "running" },
  });
}

/** A team computer with `setup` as the host reports it. */
function teamStatus(
  teamName: string,
  setup: EnvironmentStatusResponseV14["setup"],
): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: { kind: "team", teamName },
    setup,
  });
}

/** Lets the dialog's pending status read land and render. */
async function settle(): Promise<void> {
  await advance(50);
}

/** One retry attempt that stopped, as the computer serves it. */
const STOPPED_ATTEMPT: SetupAttempt = {
  attemptId: "retry-1",
  scriptHash: "hash-of-the-script",
  itemRevision: 1,
  trigger: "retry",
  startedAt: 1_000,
  endedAt: 2_000,
  exitStatus: 1,
  stageReached: "applying",
  result: "failed",
};

const ANY_EXPORT_TIME: unknown = expect.any(Number);

/** What the export holds for {@link stoppedStatus}("failed") and {@link STOPPED_ATTEMPT}. */
const EXPECTED_DIAGNOSTICS = {
  version: 1,
  exportedAt: ANY_EXPORT_TIME,
  setup: { stage: "moving_settings", state: "failed" },
  stopReason: "it couldn't finish",
  items: { applied: 1, total: 3 },
  pendingUploads: 0,
  attempts: [
    {
      attemptId: "retry-1",
      trigger: "retry",
      itemRevision: 1,
      startedAt: 1_000,
      endedAt: 2_000,
      exitStatus: 1,
      stageReached: "applying",
      result: "failed",
    },
  ],
};

/** The one file the export saved: its name and its text. */
async function savedDiagnostics(): Promise<{
  readonly name: string;
  readonly text: string;
}> {
  await waitFor(() => expect(saveMock.saveBlobToDisk).toHaveBeenCalledOnce());
  const call = saveMock.saveBlobToDisk.mock.calls.at(0);
  if (call === undefined) throw new Error("nothing was saved");
  return { name: call[1], text: await call[0].text() };
}

function closeDialog(): void {
  act(() => {
    useMoveProgressDialogStore.getState().closeDialog();
  });
}

function dialogIsGone(): boolean {
  return (
    screen.queryByTestId("move-progress-dialog") === null &&
    useMoveProgressDialogStore.getState().target === null
  );
}

beforeEach(() => {
  installLegendListTestClock();
  focusManager.setFocused(true);
  useMoveProgressDialogStore.setState({ target: null });
  detailsMock.subject = BOUND_SUBJECT;
  poolMock.readsPool = false;
  hostsMock.connectable = true;
  hostsMock.listed = true;
  hostsMock.listedOffline = false;
  saveMock.saveBlobToDisk.mockReset();
  saveMock.saveBlobToDisk.mockResolvedValue(null);
});

afterEach(() => {
  focusManager.setFocused(undefined);
  cleanup();
  resetNegotiatedManifests();
  fixtureMock.client = null;
  fixtureMock.otherClient = null;
  verdicts.clear();
  fixtureMock.binding = null;
  clearHostDoorState(HOST_ID);
  useAuthStore.getState().setSignedOut();
  useSettingsEnvironmentPickStore.setState({ pick: null, pendingMoves: [] });
  useOnePlanMoveStore.setState({
    keptLocalHostIds: new Set(),
    keptLocalByAccount: {},
  });
  useHostsPageStore.getState().reset();
});

function RevokeBindingBeforePassiveEffect({
  shouldRevoke,
}: {
  readonly shouldRevoke: () => boolean;
}): ReactNode {
  const queryClient = useQueryClient();
  const [seenSuccess, setSeenSuccess] = useState(0);
  useEffect(() => {
    const bindingKey = hostEnvironmentBindingQueryKey(HOST_ID, "user-me");
    const hash = queryClient.defaultQueryOptions({
      queryKey: bindingKey,
    }).queryHash;
    return queryClient.getQueryCache().subscribe((event) => {
      if (
        event.query.queryHash === hash &&
        event.type === "updated" &&
        event.action.type === "success" &&
        !event.action.manual
      ) {
        setSeenSuccess((count) => count + 1);
      }
    });
  }, [queryClient]);
  useLayoutEffect(() => {
    if (seenSuccess === 0 || !shouldRevoke()) return;
    void queryClient.invalidateQueries({
      queryKey: hostEnvironmentBindingQueryKey(HOST_ID, "user-me"),
      refetchType: "none",
    });
  }, [seenSuccess, queryClient, shouldRevoke]);
  return null;
}

it("shows the reported count without inferring a destination from the principal", () => {
  const status = movingStatus(1, 3);
  const progress = hostSettingsCardState(status);
  if (progress.kind !== "moving") throw new Error("Expected a running move");
  const { client } = buildEnvironmentClient({ hostId: HOST_ID, handlers: {} });
  render(
    <MoveProgressLine
      client={client}
      hostId={HOST_ID}
      hostName="Old laptop"
      status={status}
      progress={progress}
    />,
  );

  expect(
    screen.getByText("Moving settings · 1 of 3 items applied"),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
});

describe("<MoveProgressDialog />", () => {
  function teamBinding(
    environmentId: string,
    label: string,
    sharingGeneration: number | null,
  ): EnvironmentHostReadResponseV11 {
    return {
      hostId: HOST_ID,
      environment: {
        environmentId,
        ownerKind: "organization",
        ownerId: `team-${environmentId}`,
        roomId: `room-${environmentId}`,
        label,
      },
      explicit: true,
      canUnbind: false,
      enrolledByUserId: "user-me",
      sharingGeneration,
    };
  }

  const acceptedMove = {
    hostId: HOST_ID,
    hostName: "Atlas",
    direction: "team_to_personal",
    sourceEnvironmentId: "env-a",
    destinationKind: "personal",
    targetEnvironmentId: ENVIRONMENT_ID,
    commitGeneration: 5,
    acceptanceId: ACCEPTANCE_ID,
    attemptId: ATTEMPT_ID,
  } as const;

  it.each(["running", "stalled"] as const)(
    "keeps a sibling watching from storage alone across silence and a %s reply",
    async (state) => {
      const key = scopedPersistKey(
        "moving",
        "user-me",
        encodeURIComponent(HOST_ID),
      );
      window.localStorage.setItem(
        key,
        JSON.stringify({
          ...acceptedMove,
          userId: "user-me",
          committed: true,
          stopped: false,
          lastAnswer: Date.now(),
        }),
      );
      const harness = mount({ ...localStatus(), sharingGeneration: 4 });
      await settle();
      await advance(60_000);
      expect(useMoveActivities.getState().get(ATTEMPT_ID)?.silent).toBe(true);
      expect(useSettingsEnvironmentPickStore.getState().pendingMoves).toEqual(
        [],
      );
      harness.feed.answer = {
        ...(state === "running" ? movingStatus(1, 3) : stoppedStatus(state)),
        sharingGeneration: 5,
      };
      await deliverSteadyStatusRead();
      expect(useMoveActivities.getState().get(ATTEMPT_ID)).toMatchObject({
        silent: false,
        stopped: state === "stalled",
      });
      harness.feed.answer = {
        ...movedStatusOf(["applied"]),
        principal: { kind: "personal" },
        sharingGeneration: 5,
      };
      await deliverSteadyStatusRead();
      await settle();
      expect(window.localStorage.getItem(key)).not.toBeNull();
      expect(useMoveActivities.getState().has(ATTEMPT_ID)).toBe(false);
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
      expect(dialogIsGone()).toBe(true);
    },
  );

  function pressMove(): number {
    return pressTo("personal");
  }

  function pressTo(destination: "personal" | "local"): number {
    const move =
      destination === "personal"
        ? acceptedMove
        : {
            ...acceptedMove,
            destinationKind: destination,
            direction: "personal_to_local" as const,
            sourceEnvironmentId: ENVIRONMENT_ID,
            targetEnvironmentId: null,
          };
    const start = Date.now();
    act(() => {
      beginMove({
        ...move,
        userId: "user-me",
        committed: true,
        stopped: false,
        lastAnswer: start,
      });
      const picks = useSettingsEnvironmentPickStore.getState();
      picks.waitForMove({
        move,
        userId: "user-me",
        act: picks.startMove(HOST_ID),
        committed: true,
      });
      useMoveProgressDialogStore.getState().openDialog({
        ...move,
        movedCount: 3,
        commitKnown: false,
        planId: "p",
      });
    });
    return start;
  }

  it("releases the hold immediately on revoked access without announcing completion", async () => {
    mount({ ...movingStatus(0, 1), sharingGeneration: 4 });
    pressMove();
    await settle();
    act(() => {
      noteHostDoorState({
        hostId: HOST_ID,
        kind: "membership-removed",
        detail: { code: "UNAUTHORIZED", doorReason: "membership_removed" },
      });
    });
    expect(useMoveActivities.getState().has(ATTEMPT_ID)).toBe(false);
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(0);
    expect(dialogIsGone()).toBe(true);
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });

  it("drops the hold when a later placement contradicts the destination", async () => {
    mount(
      environmentStatusFixture({
        principal: { kind: "team", teamName: "Other" },
        sharingGeneration: 6,
        setup: { stage: "done", state: "done" },
        moveDestination: null,
      }),
    );
    pressMove();
    await settle();
    expect(useMoveActivities.getState().has(ATTEMPT_ID)).toBe(false);
    expect(dialogIsGone()).toBe(true);
    expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
  });

  it("shows a matching stopped move immediately and keeps retry available", async () => {
    const harness = mount({
      ...stoppedStatus("stalled"),
      sharingGeneration: 5,
    });
    pressMove();
    await settle();
    expect(useMoveActivities.getState().get(ATTEMPT_ID)?.stopped).toBe(true);
    expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    const last = useMoveActivities.getState().get(ATTEMPT_ID)?.lastAnswer;
    if (last === undefined) throw new Error("move disappeared");
    harness.feed.hold = new Promise<void>(() => undefined);
    act(() => {
      hostsMock.setConnectable(false);
    });
    await advance(last + 59_999 - Date.now());
    expect(screen.queryByTestId("move-progress-dialog-cant-reach")).toBeNull();
    await advance(1);
    expect(screen.getByTestId("move-progress-dialog-cant-reach")).toBeTruthy();
  });

  it("finishes a stuck applying stage only on the exact committed destination with its settings applied", async () => {
    const applied = environmentStatusFixture({
      sharingGeneration: 5,
      desiredRevision: 4,
      receivedRevision: 4,
      appliedRevision: 4,
      setup: { stage: "applying", state: "running" },
    });
    const harness = mount({ ...applied, sharingGeneration: 4 });
    pressMove();
    await settle();
    expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    harness.feed.answer = { ...applied, sharingGeneration: null };
    await deliverSteadyStatusRead();
    expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    harness.feed.answer = { ...applied, appliedRevision: 3 };
    await deliverSteadyStatusRead();
    expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    harness.feed.answer = applied;
    await deliverSteadyStatusRead();
    await settle();
    expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
    expect(useMoveActivities.getState().has(ATTEMPT_ID)).toBe(false);
  });

  it.each(["failed", "applied"] as const)(
    "reports actual results when applying ends with a %s item",
    async (status) => {
      const first = itemStatusFixture({
        kind: "variable",
        key: "A",
        status,
        code: status === "failed" ? "native_write_failed" : "ok",
      });
      const pending = itemStatusFixture({
        kind: "variable",
        key: "B",
        status: "pending",
      });
      const third = itemStatusFixture({ kind: "variable", key: "C" });
      const answer = environmentStatusFixture({
        sharingGeneration: 5,
        desiredRevision: 4,
        receivedRevision: 4,
        appliedRevision: 4,
        setup: { stage: "applying", state: "running" },
        items: [first, pending, third],
      });
      const harness = mount(answer);
      pressMove();
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      harness.feed.answer = {
        ...answer,
        items: [first, { ...pending, status: "applied" }, third],
      };
      await deliverSteadyStatusRead();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(useMoveActivities.getState().has(ATTEMPT_ID)).toBe(false);
      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe(
        status === "failed" ? "2 of 3 items applied" : "3 of 3 items applied",
      );
      if (status === "failed")
        expect(
          screen.getByText(/A.*the setting couldn't be written/),
        ).toBeTruthy();
    },
  );

  it.each([
    ["failed", 5, "LOG_LEVEL couldn't be removed: permission denied."],
    ["pending", 5, "1 item still being removed from this computer."],
    ["failed", null, "LOG_LEVEL couldn't be removed: permission denied."],
    ["pending", null, "1 item still being removed from this computer."],
    ["failed", 6, null],
  ] as const)(
    "shows the %s Local removal only for this stop (generation %s)",
    async (status, sharingGeneration, line) => {
      mount({
        ...localStatus(),
        sharingGeneration,
        stoppedAt: Date.UTC(2026, 9, 1),
        items: [
          itemStatusFixture({
            kind: "variable",
            key: "LOG_LEVEL",
            status,
            code: "permission_denied",
          }),
        ],
      });
      pressTo("local");
      await settle();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(
        screen.queryByTestId("move-progress-dialog-done-count"),
      ).toBeNull();
      if (line === null) expect(screen.queryByText(/LOG_LEVEL/)).toBeNull();
      else expect(screen.getByText(line)).toBeTruthy();
    },
  );

  it("names an unsupported GitHub connector on Personal without its internal key", async () => {
    const serverName = "gh_0123456789ab";
    mount(
      environmentStatusFixture({
        sharingGeneration: 5,
        items: [
          itemStatusFixture({
            kind: "mcp_server",
            key: serverName,
            status: "unsupported",
          }),
        ],
      }),
    );
    pressMove();
    await settle();
    expect(screen.getByText("GitHub · Update needed")).toBeTruthy();
    expect(screen.queryByText(new RegExp(serverName))).toBeNull();
  });

  it("keeps answering destination setup alive until it fails and offers setup recovery", async () => {
    const applying = environmentStatusFixture({
      appliedRevision: null,
      principal: { kind: "personal" },
      sharingGeneration: 5,
      move: null,
      moveDestination: null,
      setup: { stage: "applying", state: "running" },
    });
    const harness = mount(applying);
    pressMove();
    await settle();
    for (let i = 0; i < 13; i++) await deliverSteadyStatusRead();
    expect(screen.queryByTestId("move-progress-dialog-cant-reach")).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    harness.feed.answer = {
      ...applying,
      setup: { stage: "applying", state: "failed" },
    };
    await deliverSteadyStatusRead();
    expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.requests("environment.setup.retry")).toEqual([{}]);
  });

  it("recovers a stalled acceptance after silence and lets Retry resume it", async () => {
    const harness = mount({ ...localStatus(), sharingGeneration: 4 });
    pressMove();
    await settle();
    await advance(60_000);
    expect(screen.getByTestId("move-progress-dialog-cant-reach")).toBeTruthy();
    harness.feed.answer = { ...stoppedStatus("stalled"), sharingGeneration: 5 };
    await deliverSteadyStatusRead();
    expect(screen.queryByTestId("move-progress-dialog-cant-reach")).toBeNull();
    expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(harness.requests("environment.setup.retry")).toEqual([{}]);
    harness.feed.answer = { ...movingStatus(1, 3), sharingGeneration: 5 };
    await deliverSteadyStatusRead();
    expect(screen.queryByTestId("move-progress-dialog-stopped")).toBeNull();
    expect(screen.queryByTestId("move-progress-dialog-cant-reach")).toBeNull();
    expect(useMoveActivities.getState().get(ATTEMPT_ID)?.stopped).toBe(false);
  });

  it("renews on identical progress and gives up holding on old healthy answers while still watching", async () => {
    const harness = mount({
      ...movingStatus(1, 3),
      sharingGeneration: 4,
      moveDestination: { kind: "personal" },
    });
    const start = pressMove();
    await settle();
    await deliverNextStatusRead();
    const last = useMoveActivities.getState().get(ATTEMPT_ID)?.lastAnswer;
    if (last === undefined) throw new Error("move disappeared");
    expect(last).toBeGreaterThan(start);
    harness.feed.answer = environmentStatusFixture({
      principal: { kind: "team", teamName: "Alpha" },
      sharingGeneration: 4,
      moveDestination: null,
    });
    await deliverNextStatusRead();
    await advance(last + 59_999 - Date.now());
    expect(screen.queryByTestId("move-progress-dialog-cant-reach")).toBeNull();
    await advance(1);
    expect(
      screen.getByTestId("move-progress-dialog-cant-reach").textContent,
    ).toContain("Atlas");
    expect(
      useSettingsEnvironmentPickStore.getState().pendingMoves,
    ).toHaveLength(1);
    expect(
      hasActiveMoveForHost(
        useSettingsEnvironmentPickStore.getState(),
        HOST_ID,
        "user-me",
      ),
    ).toBe(false);
    harness.feed.answer = {
      ...movedStatusOf(["applied"]),
      principal: { kind: "personal" },
      sharingGeneration: 5,
    };
    await act(async () => {
      await harness.queryClient.refetchQueries({
        queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
          HOST_ID,
          "environment.status",
          {},
        ),
      });
    });
    await settle();
    expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "personal",
    });
  });

  it("shows the moving view without a count and with an unmeasured bar while the computer has no item to report", async () => {
    mount(movingStatus(0, 0));
    openDialog();

    // Before the computer's status arrives, the accept was taken.
    expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
    expect(
      screen.getByTestId("move-progress-dialog-progress").textContent,
    ).toBe("Moving this computer's settings to Personal");
    expect(screen.getByTestId("update-progress-indeterminate")).toBeTruthy();
    expect(screen.queryByText(/keeps its own settings/)).toBeNull();

    await settle();

    // Details renders only once a status is in: the read landed.
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(
      screen.getByTestId("move-progress-dialog-progress").textContent,
    ).toBe("Moving this computer's settings to Personal");
    expect(screen.getByTestId("update-progress-indeterminate")).toBeTruthy();
    expect(
      screen.getByText(
        "This computer keeps its own settings until the move finishes.",
      ),
    ).toBeTruthy();
  });

  it("shows an unmeasured bar and never counts the items in words, as the computer applies more", async () => {
    const harness = mount(movingStatus(1, 3));
    openDialog();
    await settle();

    expect(
      screen.getByTestId("move-progress-dialog-progress").textContent,
    ).toBe("Moving this computer's settings to Personal");
    expect(screen.queryByText(/items applied/)).toBeNull();
    expect(screen.getByTestId("update-progress-indeterminate")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();

    harness.feed.answer = movingStatus(3, 3);
    await deliverNextStatusRead();

    expect(screen.queryByText(/items applied/)).toBeNull();
    expect(screen.getByTestId("update-progress-indeterminate")).toBeTruthy();
  });

  it("says nothing of items while the move runs, after the switch lists Personal's items", async () => {
    const harness = mount(movingStatus(1, 3));
    openDialog();
    await settle();

    harness.feed.answer = movingStatus(23, 45);
    await deliverNextStatusRead();

    expect(
      screen.getByTestId("move-progress-dialog-progress").textContent,
    ).toBe("Moving this computer's settings to Personal");
    expect(screen.queryByText(/items applied/)).toBeNull();
  });

  it("closes on Close while the move runs and asks the computer nothing about the move", async () => {
    const harness = mount(movingStatus(1, 3));
    openDialog();
    await settle();

    fireEvent.click(screen.getByTestId("move-progress-dialog-close"));
    await advance(10_000);

    expect(dialogIsGone()).toBe(true);
    expect(
      harness
        .methods()
        .filter((method) => /^environment\.(move|setup)\./.test(method)),
    ).toEqual([]);
  });

  it("closes once the computer, seen moving, reads as on its own settings again, without asking it anything about the move", async () => {
    const harness = mount(movingStatus(1, 3));
    openDialog();
    await settle();
    expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

    harness.feed.answer = localStatus();
    await deliverNextStatusRead();

    expect(dialogIsGone()).toBe(true);
    expect(
      harness
        .methods()
        .filter((method) => /^environment\.(move|setup)\./.test(method)),
    ).toEqual([]);
  });

  it("keeps the moving view on a computer that reads as on its own settings before any move has been seen", async () => {
    mount(localStatus());
    openDialog();
    await settle();
    await advance(10_000);

    expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
    expect(
      screen.getByTestId("move-progress-dialog-progress").textContent,
    ).toBe("Moving this computer's settings to Personal");
    expect(screen.getByRole("button", { name: "Details" })).toBeTruthy();
  });

  it("keeps running and stalled Team transfers neutral while the destination is owed", async () => {
    const harness = mount({
      ...teamStatus("Alpha", { stage: "moving_settings", state: "running" }),
      planes: LOCAL_PLANES,
      sharingGeneration: 4,
      moveDestination: { kind: "team", teamName: "Beta" },
    });
    openOnePlan({
      planId: "team-to-team-pending",
      movedCount: 2,
      destinationLabel: "Beta",
      destinationKind: "team",
      targetEnvironmentId: "env-team-b",
      commitGeneration: 5,
    });
    await settle();

    expect(screen.getByText("Moving Old laptop to Beta")).toBeTruthy();
    expect(screen.queryByText(/keeps its own settings/)).toBeNull();

    harness.feed.answer = {
      ...harness.feed.answer,
      setup: { stage: "moving_settings", state: "stalled" },
    };
    await deliverNextStatusRead();
    expect(screen.getByText("Retry applies nothing twice.")).toBeTruthy();
  });

  describe("when the move finishes", () => {
    it("turns to the done view, with Done, and no count while Personal lists more items than are applied", async () => {
      const harness = mount(movingStatus(2, 3));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      harness.feed.answer = movedStatusOf(itemStatusesOf(23, 45));
      await deliverNextStatusRead();

      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
      expect(screen.queryByText(/items applied/)).toBeNull();
      expect(
        screen.getByRole("progressbar").getAttribute("aria-valuenow"),
      ).toBe("100");
      expect(
        screen.getByText(
          "It uses Personal's settings from now. This closes by itself.",
        ),
      ).toBeTruthy();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
    });

    it("counts every item at once when all of them are applied at the first read", async () => {
      mount(movedStatusOf(itemStatusesOf(45, 45)));
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe("45 of 45 items applied");
    });

    it("uses the accepted move count instead of pre-existing Personal status items", async () => {
      const status = movedStatusOf(itemStatusesOf(9, 9));
      mount({
        ...status,
        move: { ...MOVE_ATTEMPT, state: "done", movedItemCount: 2 },
      });
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe("2 of 2 items applied");
    });

    it.each([
      ["a computer with no items", movedStatusOf([])],
      ["an upload still pending", movedStatusWithPendingUpload()],
    ] as const)("shows no count for %s", async (_name, status) => {
      mount(status);
      openDialog();
      await settle();

      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
      expect(screen.queryByText(/items applied/)).toBeNull();
    });

    it("reads again at about half a second and shows the count once every item is applied, then reads no more", async () => {
      const harness = mount(movedStatusOf(itemStatusesOf(23, 45)));
      openDialog();
      await settle();
      expect(screen.queryByText(/items applied/)).toBeNull();

      harness.feed.answer = movedStatusOf(itemStatusesOf(45, 45));
      const before = harness.statusReads();
      await advance(400);
      expect(harness.statusReads()).toBe(before);
      expect(screen.queryByText(/items applied/)).toBeNull();

      await advance(200);
      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe("45 of 45 items applied");

      const shown = harness.statusReads();
      await advance(2_000);
      expect(harness.statusReads()).toBe(shown);
    });

    it("never has two status reads in flight: it waits for an unanswered one", async () => {
      const harness = mount(movedStatusOf(itemStatusesOf(23, 45)));
      openDialog();
      await settle();

      let release: () => void = () => undefined;
      harness.feed.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      const before = harness.statusReads();
      await advance(600);
      expect(harness.statusReads()).toBe(before + 1);

      await advance(2_000);
      expect(harness.statusReads()).toBe(before + 1);

      harness.feed.hold = null;
      release();
      await advance(600);
      expect(harness.statusReads()).toBeGreaterThan(before + 1);
    });

    it("reads seven more times while the count stays short, the last at three and a half seconds, and none after it closes", async () => {
      const harness = mount(movedStatusOf(itemStatusesOf(23, 45)));
      openDialog();
      await settle();
      const before = harness.statusReads();

      await advanceInSteps(3_400);
      expect(dialogIsGone()).toBe(false);
      expect(harness.statusReads()).toBe(before + 6);

      await advanceInSteps(200);
      expect(dialogIsGone()).toBe(false);
      expect(harness.statusReads()).toBe(before + 7);

      await advanceInSteps(600);
      expect(dialogIsGone()).toBe(true);
      expect(harness.statusReads()).toBe(before + 7);

      await advance(10_000);
      expect(harness.statusReads()).toBe(before + 7);
    });

    it("starts no read later than three and a half seconds after the finish when the count line hides again", async () => {
      const harness = mount(movedStatusOf(itemStatusesOf(23, 45)));
      openDialog();
      await settle();

      // The line shows at 1.5 s, which stops the re-reads.
      await advanceInSteps(1_200);
      harness.feed.answer = movedStatusOf(itemStatusesOf(45, 45));
      await advanceInSteps(750);
      expect(
        screen.getByTestId("move-progress-dialog-done-count"),
      ).toBeTruthy();

      // A read of the computer's own at 3.25 s hides it, so the re-reads
      // start again at 3.75 s, off their grid and before the close.
      await advanceInSteps(1_250);
      harness.feed.answer = movedStatusOf(itemStatusesOf(23, 45));
      void harness.queryClient.invalidateQueries();
      await advanceInSteps(100);
      expect(screen.queryByText(/items applied/)).toBeNull();
      await advanceInSteps(500);

      expect(dialogIsGone()).toBe(false);
      const [finishedAt, ...later] = harness.statusReadTimes();
      expect(Math.max(...later) - finishedAt).toBeLessThanOrEqual(3_500);
    });

    it("reads no more once the view has closed itself", async () => {
      const harness = mount(movedStatusOf(itemStatusesOf(23, 45)));
      openDialog();
      await settle();
      expect(harness.statusReads()).toBeGreaterThan(0);

      await advance(4_200);
      expect(dialogIsGone()).toBe(true);
      const atClose = harness.statusReads();

      await advance(10_000);
      expect(harness.statusReads()).toBe(atClose);
    });

    it.each([
      ["with the count line", movedStatusOf(itemStatusesOf(45, 45))],
      ["without it", movedStatusOf(itemStatusesOf(23, 45))],
    ] as const)(
      "closes itself after four seconds %s",
      async (_name, status) => {
        mount(status);
        openDialog();
        await settle();
        expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();

        await advance(3_800);
        expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();

        await advance(400);
        expect(dialogIsGone()).toBe(true);
      },
    );

    it.each([
      [
        "Done",
        () => fireEvent.click(screen.getByTestId("move-progress-dialog-done")),
      ],
      [
        "Escape",
        () =>
          fireEvent.keyDown(screen.getByTestId("move-progress-dialog"), {
            key: "Escape",
          }),
      ],
    ] as const)(
      "closes at once on %s, and leaves nothing behind that closes a later dialog",
      async (_name, closeEarly) => {
        const harness = mount(movedStatus());
        openDialog();
        await settle();
        await advance(1_000);

        closeEarly();
        expect(dialogIsGone()).toBe(true);

        // The same computer's next move opens the dialog again, running.
        harness.feed.answer = movingStatus(0, 3);
        openDialog();
        await advance(environmentStatusPollLanes().steady.initialDelayMs);

        expect(
          screen.getByTestId("move-progress-dialog-progress"),
        ).toBeTruthy();
      },
    );
  });

  describe("when the move stops", () => {
    it.each([
      ["stalled", "Moving stopped: it timed out. 2 items left."],
      ["failed", "Moving stopped: it couldn't finish. 2 items left."],
    ] as const)(
      "stays open with the stopped words, Retry and Export diagnostics when it %s",
      async (state, line) => {
        const harness = mount(movingStatus(1, 3));
        openDialog();
        await settle();

        harness.feed.answer = stoppedStatus(state);
        await deliverNextStatusRead();
        await advance(10_000);

        expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
        expect(
          screen.getByTestId("move-progress-dialog-stopped").textContent,
        ).toBe(line);
        expect(
          screen.getByText(
            "This computer is still on its own settings. Retry applies nothing twice.",
          ),
        ).toBeTruthy();
        const dialog = screen.getByTestId("move-progress-dialog");
        expect(
          within(dialog).getByRole("button", { name: "Export diagnostics" }),
        ).toBeTruthy();
        expect(
          within(dialog).getByRole("button", { name: "Close" }),
        ).toBeTruthy();
        expect(
          within(dialog)
            .getByRole("button", { name: "Retry" })
            .getAttribute("data-variant"),
        ).toBe("default");
        expect(
          within(dialog).queryByRole("button", { name: "Details" }),
        ).toBeNull();
        expect(
          screen.queryByTestId("move-progress-dialog-progress"),
        ).toBeNull();
      },
    );

    it("sends environment.setup.retry once from Retry and stays open", async () => {
      const harness = mount(stoppedStatus("stalled"));
      openDialog();
      await settle();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();

      expect(harness.requests("environment.setup.retry")).toEqual([{}]);
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    });

    it("closes on Close without retrying", async () => {
      const harness = mount(stoppedStatus("failed"));
      openDialog();
      await settle();

      fireEvent.click(screen.getByTestId("move-progress-dialog-close"));
      await advance(10_000);

      expect(dialogIsGone()).toBe(true);
      expect(harness.requests("environment.setup.retry")).toEqual([]);
    });
  });

  describe("a committed one-plan move that still owes steps", () => {
    it("shows the moving words with the count of what is applied, then the stopped words with the rows left, and is done only when the rows clear", async () => {
      const harness = mount(owedStatus("running", ["a:x", "b:y"]));
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-progress").textContent,
      ).toBe(
        "Moving this computer's settings to Personal · 3 of 5 items applied",
      );
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = owedStatus("stalled", ["a:x", "b:y"]);
      await deliverNextStatusRead();
      expect(
        screen.getByTestId("move-progress-dialog-stopped").textContent,
      ).toBe("Moving stopped: it timed out. 2 items left.");
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = owedStatus("stalled", ["b:y"]);
      await deliverSteadyStatusRead();
      expect(
        screen.getByTestId("move-progress-dialog-stopped").textContent,
      ).toBe("Moving stopped: it timed out. 1 item left.");

      harness.feed.answer = followedStatus();
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
    });

    it("reaches Done when a lost answer on Local to Personal is followed by the host's status after the follow", async () => {
      const harness = mount(localStatus());
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      harness.feed.answer = followedStatus();
      await deliverSteadyStatusRead();

      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe("3 of 3 items applied");
    });

    it("says Done with the number of moves the review promised, not the host's item count", async () => {
      const harness = mount(localStatus());
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-six",
          movedCount: 6,
        });
      });
      await settle();

      harness.feed.answer = {
        ...followedStatus(),
        items: followedStatus().items.slice(0, 1),
      };
      await deliverSteadyStatusRead();

      expect(
        screen.getByTestId("move-progress-dialog-done-count").textContent,
      ).toBe("6 of 6 items applied");
    });

    it("says Done with no count when the review promised no move", async () => {
      const harness = mount(localStatus());
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-none",
          movedCount: 0,
        });
      });
      await settle();

      harness.feed.answer = followedStatus();
      await deliverSteadyStatusRead();

      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
      expect(
        screen.queryByTestId("move-progress-dialog-done-count"),
      ).toBeNull();
    });

    it("stays on Moving, and reaches Done, while the follow is the only step owed and the computer is still unbound", async () => {
      const harness = mount(owedStatus("running", ["a:x"]));
      openOnePlan({
        planId: "plan-owed",
        movedCount: 3,
        destinationLabel: "Personal",
        destinationKind: "personal",
      });
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      harness.feed.answer = unfollowedStatus();
      await deliverNextStatusRead();
      expect(dialogIsGone()).toBe(false);
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = followedStatus();
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
    });

    it("stays on Moving, and reaches Done, while the first start still applies after the follow", async () => {
      const harness = mount(owedStatus("running", ["a:x"]));
      openOnePlan({
        planId: "plan-owed",
        movedCount: 3,
        destinationLabel: "Personal",
        destinationKind: "personal",
      });
      await settle();

      harness.feed.answer = {
        ...followedStatus(),
        setup: { stage: "applying", state: "running" },
      };
      await deliverNextStatusRead();
      expect(dialogIsGone()).toBe(false);
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();
      expect(screen.queryByText(/keeps its own settings/)).toBeNull();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = followedStatus();
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
    });

    it("is Done on a team computer only once its setup is settled", async () => {
      const harness = mount(
        teamStatus("Acme", { stage: "applying", state: "running" }),
      );
      openOnePlan({
        planId: "plan-team",
        movedCount: 3,
        destinationLabel: "Acme",
        destinationKind: "team",
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = teamStatus("Acme", null);
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();
    });

    it("names the computer's real destination in the moving line, and shows none for Local", async () => {
      mount(movingStatus(1, 3));
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-team",
          destinationLabel: "Acme",
          destinationKind: "team",
        });
      });
      await settle();
      expect(
        screen.getByTestId("move-progress-dialog-progress").textContent,
      ).toBe("Moving this computer's settings to Acme");

      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-local",
          destinationLabel: "Local",
          destinationKind: "local",
        });
      });
      await settle();
      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
    });

    it("counts each staged row the host sends as its own row, and an accepted one as applied", async () => {
      mount(
        environmentStatusFixture({
          setup: { stage: "moving_settings", state: "running" },
          items: itemStatusesOf(3, 3).map((status, index) =>
            itemStatusFixture({
              kind: "variable",
              key: `VAR_${String(index)}`,
              status,
            }),
          ),
          // The host's own row kinds and keys (`stageUploadItem`): none is an
          // item kind, and the host leaves out a provider account's row once
          // its secret is listed as an item.
          pendingUploads: [
            pendingUploadFixture({
              kind: "model_provider_key",
              key: "opencode:openai",
              receipt: "accepted",
            }),
            pendingUploadFixture({
              kind: "model_provider_key",
              key: "opencode:groq",
            }),
            pendingUploadFixture({
              kind: "environment_skill",
              key: "skill-0",
            }),
          ],
        }),
      );
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-progress").textContent,
      ).toBe(
        "Moving this computer's settings to Personal · 4 of 6 items applied",
      );
    });

    it("shows no count of items left when none is owed", async () => {
      mount(
        environmentStatusFixture({
          setup: { stage: "moving_settings", state: "stalled" },
          items: itemStatusesOf(3, 3).map((status, index) =>
            itemStatusFixture({
              kind: "variable",
              key: `ITEM_${String(index)}`,
              status,
            }),
          ),
        }),
      );
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-stopped").textContent,
      ).toBe("Moving stopped: it timed out.");
    });

    it("cuts 'still on its own settings' once the computer follows Personal, and Retry resumes the move", async () => {
      const harness = mount(owedStatus("stalled", ["a:x"]));
      openDialog();
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-stopped").textContent,
      ).toBe("Moving stopped: it timed out. 1 item left.");
      expect(screen.getByText("Retry applies nothing twice.")).toBeTruthy();
      expect(screen.queryByText(/still on its own settings/)).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await settle();
      expect(harness.requests("environment.setup.retry")).toEqual([{}]);
      harness.feed.answer = owedStatus("running", ["a:x"]);
      await deliverSteadyStatusRead();

      expect(harness.requests("environment.setup.retry")).toEqual([{}]);
      expect(screen.queryByTestId("move-progress-dialog-stopped")).toBeNull();
      expect(
        screen.getByTestId("move-progress-dialog-progress").textContent,
      ).toBe(
        "Moving this computer's settings to Personal · 3 of 4 items applied",
      );
    });

    it.each([
      ["personal", true],
      ["local", false],
    ] as const)(
      "to %s, the sentence that the computer keeps its own settings is shown: %s",
      async (destinationKind, shown) => {
        mount(movingStatus(1, 3));
        act(() => {
          useMoveProgressDialogStore.getState().openDialog({
            hostId: HOST_ID,
            hostName: "Old laptop",
            planId: `plan-${destinationKind}`,
            destinationLabel:
              destinationKind === "local" ? "Local" : "Personal",
            destinationKind,
          });
        });
        await settle();

        expect(
          screen.queryByText(
            "This computer keeps its own settings until the move finishes.",
          ) !== null,
        ).toBe(shown);
      },
    );
  });

  describe("a stopped move to Local", () => {
    it("says only that Retry applies nothing twice, whether or not the computer has left", async () => {
      mount(owedStatus("stalled", ["a:x"]));
      openOnePlan({
        planId: "plan-local",
        movedCount: 3,
        destinationLabel: "Local",
        destinationKind: "local",
      });
      await settle();

      expect(
        screen.getByTestId("move-progress-dialog-stopped").textContent,
      ).toBe("Moving stopped: it timed out. 1 item left.");
      expect(screen.getByText("Retry applies nothing twice.")).toBeTruthy();
      expect(screen.queryByText(/still on its own settings/)).toBeNull();
    });
  });

  describe("Export diagnostics on a computer with no binding", () => {
    beforeEach(() => {
      detailsMock.subject = null;
    });

    it("saves the move's own diagnostics file with exactly the allowed keys", async () => {
      const harness = mount(stoppedStatus("failed"));
      harness.feed.attempts = [STOPPED_ATTEMPT];
      openDialog();
      await settle();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );
      const saved = await savedDiagnostics();

      expect(saved.name).toBe("traycer-move-diagnostics.json");
      expect(JSON.parse(saved.text)).toEqual(EXPECTED_DIAGNOSTICS);
      expect(screen.queryByTestId("details-dialog")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    });

    it("leaves the attempts out as null on a computer that does not serve them", async () => {
      mount(stoppedStatus("failed"));
      recordNegotiatedHostManifest(HOST_ID, {
        "environment.status": { major: 1, minor: 4 },
        "environment.host.read": { major: 1, minor: 1 },
        "environment.setup.retry": { major: 1, minor: 0 },
      });
      openDialog();
      await settle();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );
      const saved = await savedDiagnostics();

      expect(JSON.parse(saved.text)).toEqual({
        ...EXPECTED_DIAGNOSTICS,
        attempts: null,
      });
    });

    it("says why when the file could not be saved, stays open, and clears the line on a save that works", async () => {
      saveMock.saveBlobToDisk.mockRejectedValueOnce(new Error("disk full"));
      mount(stoppedStatus("failed"));
      openDialog();
      await settle();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );

      expect((await screen.findByRole("alert")).textContent).toBe("disk full");
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );
      await waitFor(() =>
        expect(saveMock.saveBlobToDisk).toHaveBeenCalledTimes(2),
      );

      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
    });

    it("carries nothing a served status or attempt holds beyond the allowed keys", async () => {
      const served = {
        ...stoppedStatus("failed"),
        token: "SECRET-STATUS-TOKEN",
        items: [
          {
            ...itemStatusFixture({
              kind: "variable",
              key: "OPENAI_API_KEY",
              status: "applied",
            }),
            apiKey: "SECRET-ITEM-KEY",
          },
          itemStatusFixture({ kind: "variable", key: "B", status: "pending" }),
          itemStatusFixture({ kind: "variable", key: "C", status: "pending" }),
        ],
      };
      const attempt = {
        ...STOPPED_ATTEMPT,
        apiKey: "SECRET-ATTEMPT-KEY",
        token: "SECRET-ATTEMPT-TOKEN",
      };
      const harness = mount(served);
      harness.feed.attempts = [attempt];
      openDialog();
      await settle();

      fireEvent.click(
        screen.getByRole("button", { name: "Export diagnostics" }),
      );
      const saved = await savedDiagnostics();

      expect(saved.text).not.toContain("SECRET");
      expect(saved.text).not.toContain("OPENAI_API_KEY");
      expect(saved.text).not.toContain("hash-of-the-script");
      expect(JSON.parse(saved.text)).toEqual(EXPECTED_DIAGNOSTICS);
    });
  });

  describe("when the computer stops answering", () => {
    it("says it cannot reach the computer instead of moving, and shows the move again once it answers", async () => {
      const harness = mount(movingStatus(1, 3));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      harness.feed.hold = new Promise<void>(() => undefined);
      act(() => {
        hostsMock.setConnectable(false);
      });
      await advance(10_000);

      expect(
        screen.getByTestId("host-scope-unreachable").textContent,
      ).toContain("Can't reach Old laptop from here");
      expect(
        screen.getByRole("dialog", {
          name: "Can't reach Old laptop from here",
        }),
      ).toBeTruthy();
      expect(screen.queryByText("Moving Old laptop to Personal")).toBeNull();
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
      expect(screen.queryByTestId("update-progress-indeterminate")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-close")).toBeTruthy();

      harness.feed.hold = null;
      act(() => {
        hostsMock.setConnectable(true);
      });
      await advance(10_000);

      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();
    });

    it("says it cannot reach the computer after a read the connection lost, and the move again once it answers", async () => {
      const harness = mount(movingStatus(1, 3));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      harness.feed.hold = Promise.reject(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-away",
          method: "environment.status",
          fatalDetails: null,
        }),
      );
      harness.feed.hold.catch(() => undefined);
      await deliverNextStatusRead();
      await settle();

      expect(screen.getByTestId("host-scope-unreachable")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();

      harness.feed.hold = null;
      // A failed read is asked again on the status error lane.
      await advance(environmentStatusPollLanes().error.initialDelayMs);
      await settle();

      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();
    });
  });

  describe("when a committed one-plan move's computer drops its connection", () => {
    function openCommittedToLocal(): void {
      openOnePlan({
        planId: "plan-team-to-local",
        movedCount: 3,
        destinationLabel: "Local",
        destinationKind: "local",
      });
    }

    it("keeps the move's view with the can't-reach line, not the notice, while the computer is unreachable, and says it is done once it answers on its own settings", async () => {
      const harness = mount(movingStatus(1, 3));
      openCommittedToLocal();
      await settle();
      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();

      let answer: () => void = () => undefined;
      harness.feed.hold = new Promise<void>((resolve) => {
        answer = resolve;
      });
      act(() => {
        hostsMock.setConnectable(false);
      });
      await deliverNextStatusRead();

      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      expect(
        screen.getByTestId("move-progress-dialog-cant-reach").textContent,
      ).toBe("Can't reach Old laptop from here");

      harness.feed.hold = null;
      harness.feed.answer = localStatus();
      act(() => {
        hostsMock.setConnectable(true);
      });
      answer();
      await settle();

      expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
      expect(
        screen.queryByTestId("move-progress-dialog-cant-reach"),
      ).toBeNull();
    });

    it("keeps the move's view with the can't-reach line after a read the connection lost", async () => {
      const harness = mount(movingStatus(1, 3));
      openCommittedToLocal();
      await settle();

      harness.feed.hold = Promise.reject(
        new RetryableTransportError({
          replaySafetyFromKey: false,
          code: "RPC_ERROR",
          message: "The relay did not answer.",
          requestId: "req-away",
          method: "environment.status",
          fatalDetails: null,
        }),
      );
      harness.feed.hold.catch(() => undefined);
      await deliverNextStatusRead();
      await settle();

      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      expect(
        screen.getByTestId("move-progress-dialog-cant-reach").textContent,
      ).toBe("Can't reach Old laptop from here");
    });

    it("shows the can't-reach line beside a stopped move too", async () => {
      const harness = mount(stoppedStatus("failed"));
      openCommittedToLocal();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();

      harness.feed.hold = new Promise<void>(() => undefined);
      act(() => {
        hostsMock.setConnectable(false);
      });
      await deliverNextStatusRead();

      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      expect(
        screen.getByTestId("move-progress-dialog-cant-reach").textContent,
      ).toBe("Can't reach Old laptop from here");
    });

    it("shows the notice, whatever the connection does, once the computer refuses this app", async () => {
      const harness = mount(movingStatus(1, 3));
      openCommittedToLocal();
      await settle();

      harness.feed.hold = new Promise<void>(() => undefined);
      act(() => {
        hostsMock.setConnectable(false);
        noteHostDoorState({
          hostId: HOST_ID,
          kind: "nobody-signed-in",
          detail: { code: "UNAUTHORIZED", doorReason: "not_provisioned" },
        });
      });
      await deliverNextStatusRead();

      expect(screen.getByTestId("host-scope-unreachable")).toBeTruthy();
      expect(screen.queryByText("Moving Old laptop to Local")).toBeNull();
      expect(
        screen.queryByTestId("move-progress-dialog-cant-reach"),
      ).toBeNull();
    });
  });

  it("says it cannot reach a computer the account lists offline while it keeps a route", async () => {
    const harness = mount(movingStatus(1, 3));
    openDialog();
    await settle();

    harness.feed.hold = new Promise<void>(() => undefined);
    act(() => {
      hostsMock.setListedOffline(true);
    });
    await deliverNextStatusRead();

    expect(screen.getByTestId("host-scope-unreachable")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
  });

  describe("when the computer leaves the account", () => {
    it("says the computer is no longer registered instead of moving", async () => {
      mount(movingStatus(1, 3));
      openDialog();
      await settle();

      act(() => {
        hostsMock.setListed(false);
      });

      expect(screen.getByTestId("host-scope-vanished").textContent).toContain(
        "It was removed from your account",
      );
      expect(
        screen.getByRole("dialog", {
          name: "The host is no longer registered",
        }),
      ).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
    });

    it("keeps the done view of a move that finished", async () => {
      mount(movedStatus());
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();

      // The named client goes with the account's row.
      fixtureMock.client = null;
      act(() => {
        hostsMock.setListed(false);
      });

      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(screen.queryByTestId("host-scope-vanished")).toBeNull();
    });
  });

  describe("when the person signs out on the moving computer", () => {
    /** The computer's door after the sign-out there: it refuses this app until someone signs in. */
    function signOutOnTheComputer(): void {
      act(() => {
        noteHostDoorState({
          hostId: HOST_ID,
          kind: "nobody-signed-in",
          detail: { code: "UNAUTHORIZED", doorReason: "not_provisioned" },
        });
      });
    }

    it("says it cannot reach the computer, with Try again, instead of moving, and shows the finished move once it answers", async () => {
      const harness = mount(movingStatus(1, 3));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();

      let answer: () => void = () => undefined;
      harness.feed.hold = new Promise<void>((resolve) => {
        answer = resolve;
      });
      signOutOnTheComputer();
      await deliverNextStatusRead();

      expect(
        screen.getByTestId("host-scope-unreachable").textContent,
      ).toContain("Can't reach Old laptop from here");
      expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-progress")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-close")).toBeTruthy();

      act(() => {
        clearHostDoorState(HOST_ID);
      });
      harness.feed.answer = movedStatus();
      answer();
      await settle();

      expect(screen.queryByTestId("host-scope-unreachable")).toBeNull();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
    });

    it("does not say the move stopped, or offer its Retry, once the computer refuses this app", async () => {
      const harness = mount(stoppedStatus("failed"));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();

      harness.feed.hold = new Promise<void>(() => undefined);
      signOutOnTheComputer();
      await deliverNextStatusRead();

      expect(screen.getByTestId("host-scope-unreachable")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-stopped")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    });
  });

  describe("reopened over the status an earlier opening cached", () => {
    /** The app's own cache, which keeps a closed dialog's status for minutes and calls it fresh for a minute. */
    function mountWithAppCache(cached: EnvironmentStatusResponseV14): Harness {
      return mountOn(cached, createAppQueryClient());
    }

    it("shows the moving view, not the stopped view or Retry, until a status answers after the reopen", async () => {
      const harness = mountWithAppCache(stoppedStatus("failed"));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      closeDialog();
      await settle();

      let release = (): void => undefined;
      harness.feed.hold = new Promise((resolve) => {
        release = resolve;
      });
      openDialog();
      await advance(10_000);

      expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-stopped")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

      release();
      await settle();

      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    });

    it("keeps the moving view when this opening's first status read fails, until a later read answers", async () => {
      const harness = mountWithAppCache(stoppedStatus("failed"));
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      closeDialog();
      await settle();

      let refuse = (): void => undefined;
      harness.feed.hold = new Promise<void>((_resolve, reject) => {
        refuse = () => reject(new Error("status read refused"));
      });
      openDialog();
      await advance(10_000);
      refuse();
      await settle();

      expect(screen.queryByTestId("move-progress-dialog-stopped")).toBeNull();
      expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();

      harness.feed.hold = null;
      await advance(environmentStatusPollLanes().steady.initialDelayMs);

      expect(screen.getByTestId("move-progress-dialog-stopped")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    });

    it("shows neither the done view nor closes itself until a status answers after the reopen", async () => {
      const harness = mountWithAppCache(movedStatus());
      openDialog();
      await settle();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      closeDialog();
      await settle();

      let release = (): void => undefined;
      harness.feed.answer = movingStatus(1, 3);
      harness.feed.hold = new Promise((resolve) => {
        release = resolve;
      });
      openDialog();
      await advance(10_000);

      expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(false);

      release();
      await settle();

      expect(screen.getByTestId("move-progress-dialog-progress")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    });
  });

  it("shows no Export diagnostics on a pool build with no binding answer", async () => {
    detailsMock.subject = null;
    poolMock.readsPool = true;
    mount(stoppedStatus("failed"));
    openDialog();
    await settle();

    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Export diagnostics" }),
    ).toBeNull();
    expect(saveMock.saveBlobToDisk).not.toHaveBeenCalled();
  });

  it("opens the Details drawer at Export, and saves no file, on a bound computer", async () => {
    mount(stoppedStatus("failed"));
    openDialog();
    await settle();

    fireEvent.click(screen.getByRole("button", { name: "Export diagnostics" }));
    await settle();

    expect(screen.getByTestId("details-dialog").dataset.tab).toBe("export");
    expect(saveMock.saveBlobToDisk).not.toHaveBeenCalled();
  });

  describe("a move whose execute reply was lost", () => {
    /** The computer at rest where the move left it, one generation below the commit's. */
    function atRest(
      principal: EnvironmentStatusResponseV14["principal"],
      sharingGeneration: number | null,
    ): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal,
        setup: { stage: "done", state: "done" },
        sharingGeneration,
        moveDestination: null,
      });
    }

    it("matches each pending host and acceptance while a committed host still reports Personal", async () => {
      const source = atRest({ kind: "personal" }, 4);
      const harness = mount(source);
      fixtureMock.otherClient = buildEnvironmentClient({
        hostId: OTHER_HOST_ID,
        handlers: { "environment.status": () => source },
      }).client;
      recordNegotiatedHostManifest(OTHER_HOST_ID, {
        "environment.status": { major: 1, minor: 4 },
      });
      const otherAcceptance = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const picks = useSettingsEnvironmentPickStore.getState();
      act(() => {
        for (const [hostId, acceptanceId, verdict] of [
          [HOST_ID, ACCEPTANCE_ID, "committed"],
          [OTHER_HOST_ID, otherAcceptance, "closed"],
        ] as const) {
          watchMove({
            verdict,
            userId: "user-me",
            act: picks.startMove(hostId),
            move: {
              hostId,
              hostName: hostId === HOST_ID ? "Old laptop" : "Studio",
              acceptanceId,
              direction: "personal_to_local",
              sourceEnvironmentId: ENVIRONMENT_ID,
              commitGeneration: 5,
              destinationKind: "local",
              targetEnvironmentId: null,
            },
          });
        }
      });
      await waitFor(() =>
        expect(
          useSettingsEnvironmentPickStore
            .getState()
            .pendingMoves.map(({ move }) => move.acceptanceId),
        ).toEqual([ACCEPTANCE_ID]),
      );
      expect(harness.verdictPaths.toSorted()).toEqual([
        `/api/v3/hosts/${HOST_ID}/move-acceptances/${ACCEPTANCE_ID}`,
        `/api/v3/hosts/${OTHER_HOST_ID}/move-acceptances/${otherAcceptance}`,
      ]);
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.size).toBe(0);

      harness.feed.answer = localStatus();
      await deliverSteadyStatusRead();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect([...useOnePlanMoveStore.getState().keptLocalHostIds]).toEqual([
        HOST_ID,
      ]);
    });

    it.each([false, true])(
      "keeps the original Personal pick and prior Keep local (%s) after a negative verdict",
      async (kept) => {
        mount(atRest({ kind: "personal" }, 4));
        const onLocal = vi.fn();
        act(() => {
          useSettingsEnvironmentPickStore
            .getState()
            .setPick({ kind: "personal" });
          if (kept) useOnePlanMoveStore.getState().keepLocal(HOST_ID);
        });
        openOnePlan({
          planId: "unanswered",
          verdict: "closed",
          movedCount: 2,
          destinationLabel: "Local",
          destinationKind: "local",
          commitGeneration: 5,
          commitKnown: false,
          onLocal,
        });
        await settle();
        expect(dialogIsGone()).toBe(true);
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID),
        ).toBe(kept);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "personal",
        });
        expect(onLocal).not.toHaveBeenCalled();
      },
    );

    it("records Keep local and hands off notes once on positive Local evidence after progress closes", async () => {
      const harness = mount(atRest({ kind: "personal" }, null));
      const onLocal = vi.fn();
      openOnePlan({
        planId: "pending-local",
        movedCount: 2,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 5,
        commitKnown: false,
        onLocal,
      });
      await settle();
      closeDialog();
      await settle();
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID)).toBe(
        false,
      );
      expect(onLocal).not.toHaveBeenCalled();
      harness.feed.answer = environmentStatusFixture({
        planes: LOCAL_PLANES,
        principal: null,
        sharingGeneration: null,
        moveDestination: null,
        setup: null,
      });
      await deliverSteadyStatusRead();
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID)).toBe(
        true,
      );
      expect(onLocal).toHaveBeenCalledTimes(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: HOST_ID,
        hostName: "Old laptop",
      });
      expect(dialogIsGone()).toBe(true);
    });

    it("a later pick and an older same-host answer cannot redirect a newer move", async () => {
      const harness = mount(atRest({ kind: "team", teamName: "Alpha" }, null));
      const picks = useSettingsEnvironmentPickStore.getState();
      const oldNote = vi.fn();
      const onLocal = vi.fn();
      openOnePlan({
        planId: "old",
        movedCount: 1,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 5,
        commitKnown: false,
        onLocal: oldNote,
      });
      await settle();
      const old = useSettingsEnvironmentPickStore.getState().pendingMoves.at(0);
      if (old === undefined) throw new Error("expected the first pending move");
      openOnePlan({
        planId: "new",
        movedCount: 1,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 5,
        commitKnown: false,
        onLocal,
      });
      const chosen = { kind: "team", environmentId: "other" } as const;
      act(() => {
        picks.waitForMove(old);
        picks.setPick(chosen);
      });
      await settle();
      expect(
        useSettingsEnvironmentPickStore
          .getState()
          .pendingMoves.map(({ move }) => move.acceptanceId),
      ).toEqual([ACCEPTANCE_ID]);
      harness.feed.answer = environmentStatusFixture({
        planes: LOCAL_PLANES,
        principal: null,
        setup: null,
      });
      await deliverSteadyStatusRead();
      expect(onLocal).toHaveBeenCalledTimes(1);
      expect(oldNote).not.toHaveBeenCalled();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(chosen);
    });

    it.each([false, true])(
      "discards only this host's first pre-execute answer (later committed %s)",
      async (committed) => {
        // Closure needs no host answer. A commit still needs a fresh one.
        const source = atRest({ kind: "team", teamName: "A" }, 4);
        const harness = mount(
          committed ? atRest({ kind: "personal" }, 5) : source,
        );
        const { queryClient } = harness;
        const key = (id: string) =>
          hostQueryKeys.method<HostRpcRegistry, "environment.status">(
            id,
            "environment.status",
            {},
          );
        let releaseOld = (): void => undefined;
        const old = new Promise<void>((resolve) => {
          releaseOld = resolve;
        });
        let releaseFresh = (): void => undefined;
        harness.feed.hold = new Promise<void>((resolve) => {
          releaseFresh = resolve;
        });
        const cancelled: string[] = [];
        const start = (id: string) =>
          queryClient.prefetchQuery({
            queryKey: key(id),
            queryFn: async ({ signal }) => {
              signal.addEventListener("abort", () => cancelled.push(id));
              await old;
              return source;
            },
          });
        const first = start(HOST_ID);
        const other = start("another-computer");
        expect(queryClient.getQueryState(key(HOST_ID))?.fetchStatus).toBe(
          "fetching",
        );
        expect(queryClient.getQueryData(key(HOST_ID))).toBeUndefined();
        refreshComputerPlacementReads(queryClient, HOST_ID);
        expect(cancelled).toEqual([HOST_ID]);
        openOnePlan({
          planId: "reconnected",
          verdict: committed ? "committed" : "closed",
          movedCount: 1,
          destinationLabel: "Personal",
          destinationKind: "personal",
          commitGeneration: 5,
          commitKnown: false,
        });
        try {
          releaseOld();
          await Promise.all([first, other]);
          await settle();
          expect(cancelled).toEqual([HOST_ID]);
          expect(dialogIsGone()).toBe(!committed);
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(committed ? 1 : 0);
        } finally {
          releaseFresh();
        }
        await settle();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(dialogIsGone()).toBe(!committed);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          committed ? { kind: "personal" } : null,
        );
      },
    );

    it.each(["closed", "committed"] as const)(
      "waits for a late %s verdict while the host is moving and requires placement only for a commit",
      async (verdict) => {
        const receipt = Promise.withResolvers<Verdict>();
        const harness = mount(
          environmentStatusFixture({
            principal: { kind: "team", teamName: "Alpha" },
            setup: { stage: "moving_settings", state: "running" },
            sharingGeneration: 4,
            moveDestination: { kind: "personal" },
          }),
        );
        openOnePlan({
          planId: "plan-landing",
          movedCount: 0,
          destinationLabel: "Personal",
          destinationKind: "personal",
          commitGeneration: 5,
          commitKnown: false,
          verdict: receipt.promise,
        });
        try {
          await waitFor(() => expect(harness.verdictPaths).toHaveLength(1));
          expect(
            screen.getByText("Moving Old laptop to Personal"),
          ).toBeTruthy();
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(1);
        } finally {
          receipt.resolve(verdict);
        }
        await settle();
        if (verdict === "closed") {
          expect(dialogIsGone()).toBe(true);
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(0);
          expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
          expect(useHostsPageStore.getState().reveal).toBeNull();
          return;
        }

        // A committed receipt cannot finish a move that still owes work.
        expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
        harness.feed.answer = { ...harness.feed.answer, moveDestination: null };
        await deliverNextStatusRead();
        expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();

        harness.feed.answer = atRest({ kind: "personal" }, 5);
        await deliverNextStatusRead();
        expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "personal",
        });
      },
    );

    it("never reads a move the host said the cloud committed as never committed", async () => {
      const harness = mount(atRest({ kind: "team", teamName: "Alpha" }, 4));
      openOnePlan({
        planId: "plan-owed",
        movedCount: 2,
        destinationLabel: "Personal",
        destinationKind: "personal",
        commitGeneration: 5,
        commitKnown: true,
      });
      await settle();

      expect(dialogIsGone()).toBe(false);
      harness.feed.answer = unfollowedStatus();
      await deliverSteadyStatusRead();
      harness.feed.answer = {
        ...localStatus(),
        sharingGeneration: 6,
        moveDestination: { kind: "local" },
      };
      await deliverNextStatusRead();
      expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
      expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
    });

    it.each(["closed", "committed"] as const)(
      "reads a %s receipt on a settled team with no generation without assuming arrival",
      async (verdict) => {
        const harness = mount(
          atRest({ kind: "team", teamName: "Alpha" }, null),
        );
        openOnePlan({
          planId: "plan-no-generation",
          movedCount: 2,
          destinationLabel: "Personal",
          destinationKind: "personal",
          commitGeneration: 5,
          commitKnown: false,
          verdict,
        });

        if (verdict === "closed") {
          await waitFor(() => expect(dialogIsGone()).toBe(true));
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(0);
        } else {
          const key = onePlanMoveKeys.verdict(
            "user-me",
            HOST_ID,
            ACCEPTANCE_ID,
          );
          await waitFor(() =>
            expect(harness.queryClient.getQueryData(key)).toMatchObject({
              kind: "committed",
            }),
          );
          await advance(DONE_CLOSE_DELAY_MS + 1);
          expect(dialogIsGone()).toBe(false);
          expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
          expect(
            useSettingsEnvironmentPickStore.getState().pendingMoves,
          ).toHaveLength(1);
        }
        expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
        expect(useHostsPageStore.getState().reveal).toBeNull();
      },
    );
  });

  describe("a committed move is done once the computer reads the commit's sharing generation", () => {
    function teamAt(
      teamName: string,
      sharingGeneration: number | null,
    ): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal: { kind: "team", teamName },
        setup: { stage: "done", state: "done" },
        sharingGeneration,
      });
    }

    /**
     * The computer before it reads the commit's generation, as the host
     * answers a move that may still land: moving, from the commit's ask until
     * a status answer says where the computer is.
     */
    function teamLanding(teamName: string): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal: { kind: "team", teamName },
        setup: { stage: "moving_settings", state: "running" },
        sharingGeneration: 4,
      });
    }

    it("waits for the generation on a team → team move to a team of the same name, then is done", async () => {
      // The old team and the new one are both named Acme: the name cannot tell.
      const harness = mount(teamLanding("Acme"));
      harness.feed.binding = teamBinding(ENVIRONMENT_ID, "Acme", 5);
      openOnePlan({
        planId: "plan-team-to-team",
        movedCount: 2,
        destinationLabel: "Acme",
        destinationKind: "team",
        commitGeneration: 5,
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(screen.getByText("Moving Old laptop to Acme")).toBeTruthy();

      harness.feed.answer = teamAt("Acme", 4);
      await deliverNextStatusRead();
      expect(screen.getByText("Moving Old laptop to Acme")).toBeTruthy();

      harness.feed.answer = teamAt("Acme", 5);
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();
    });

    it("is done on the generation whatever the destination's label reads", async () => {
      const harness = mount(teamLanding("Acme"));
      harness.feed.binding = teamBinding(ENVIRONMENT_ID, "Acme (renamed)", 6);
      openOnePlan({
        planId: "plan-renamed",
        movedCount: 2,
        destinationLabel: "Acme",
        destinationKind: "team",
        commitGeneration: 5,
      });
      await settle();

      harness.feed.answer = teamAt("Acme (renamed)", 6);
      await deliverNextStatusRead();
      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();
    });

    it("is done on Local once the computer is on its own planes, whatever generation it reports", async () => {
      // After team → Local the host forgets the team's generation until it
      // enrols again, which it may never do with nobody signed in on it.
      const localAt = (sharingGeneration: number | null) =>
        environmentStatusFixture({
          planes: LOCAL_PLANES,
          setup: { stage: "done", state: "done" },
          sharingGeneration,
        });
      const harness = mount(
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
          setup: { stage: "moving_settings", state: "running" },
          sharingGeneration: 4,
          moveDestination: { kind: "local" },
        }),
      );
      openOnePlan({
        planId: "plan-team-to-local",
        movedCount: 2,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 5,
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = localAt(null);
      await deliverNextStatusRead();
      expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
    });

    it("waits past a stale Local status until the host drops its previous generation", async () => {
      const harness = mount(
        environmentStatusFixture({
          planes: LOCAL_PLANES,
          setup: { stage: "done", state: "done" },
          sharingGeneration: 0,
        }),
      );
      openOnePlan({
        planId: "plan-team-to-local-stale",
        movedCount: 2,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 5,
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      harness.feed.answer = { ...harness.feed.answer, sharingGeneration: null };
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
    });

    it("is never done on a null generation for a Personal or team destination, and is done once the new generation reads", async () => {
      // After a team return the host holds no generation until a status read
      // answers again: null is not yet, whatever else the status shows.
      const harness = mount(
        environmentStatusFixture({
          principal: { kind: "personal" },
          setup: { stage: "done", state: "done" },
          sharingGeneration: null,
        }),
      );
      openOnePlan({
        planId: "plan-team-to-personal",
        movedCount: 2,
        destinationLabel: "Personal",
        destinationKind: "personal",
        commitGeneration: 5,
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = environmentStatusFixture({
        principal: { kind: "personal" },
        setup: { stage: "done", state: "done" },
        sharingGeneration: 5,
      });
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
    });

    it.each([
      {
        destinationKind: "personal",
        destinationLabel: "Personal",
        placement: localStatus(),
      },
      {
        destinationKind: "local",
        destinationLabel: "Local",
        placement: environmentStatusFixture({}),
      },
    ] as const)(
      "retires a known $destinationKind move when the first answer is settled elsewhere at a later generation",
      async ({ destinationKind, destinationLabel, placement }) => {
        mount({ ...placement, sharingGeneration: 6 });
        openOnePlan({
          planId: "plan-superseded",
          movedCount: 2,
          destinationLabel,
          destinationKind,
          commitGeneration: 5,
          commitKnown: true,
        });

        await settle();
        expect(dialogIsGone()).toBe(true);
        expect(useSettingsEnvironmentPickStore.getState().pick).toBeNull();
        expect(useHostsPageStore.getState().reveal).toBeNull();
      },
    );

    it("waits past the source placement and a later generation that still owes a step", async () => {
      const harness = mount(
        environmentStatusFixture({
          principal: { kind: "personal" },
          setup: { stage: "done", state: "done" },
          sharingGeneration: 4,
        }),
      );
      harness.feed.binding = teamBinding(ENVIRONMENT_ID, "Acme", 6);
      openOnePlan({
        planId: "plan-moved-on",
        movedCount: 2,
        destinationLabel: "Acme",
        destinationKind: "team",
        commitGeneration: 5,
      });
      await settle();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        setup: { stage: "done", state: "done" },
        sharingGeneration: 6,
        moveDestination: { kind: "personal" },
      });
      await deliverSteadyStatusRead();
      // The status still names a move owed to somewhere.
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        setup: { stage: "done", state: "done" },
        sharingGeneration: 6,
      });
      await deliverSteadyStatusRead();
      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();
    });
  });

  describe("one-plan move destination wording and planId keying", () => {
    it("renders destination-aware wording for a team move and finishes when the host reports that team", async () => {
      const harness = mount(movingStatus(0, 0));
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-team-1",
          destinationLabel: "Acme",
          destinationKind: "team",
        });
      });

      expect(screen.getByText("Moving Old laptop to Acme")).toBeTruthy();
      await settle();

      harness.feed.answer = environmentStatusFixture({
        principal: { kind: "team", teamName: "Acme" },
        planes: { records: "moved", broker: "moved", room: "moved" },
        setup: { stage: "done", state: "done" },
      });
      await deliverNextStatusRead();

      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();
      expect(
        screen.getByText(
          "It uses Acme's settings from now. This closes by itself.",
        ),
      ).toBeTruthy();
    });

    it("renders destination-aware wording for a local move and finishes on local status", async () => {
      const harness = mount(movingStatus(0, 0));
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-local-1",
          destinationLabel: "Local",
          destinationKind: "local",
        });
      });

      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      await settle();

      harness.feed.answer = localStatus();
      await deliverNextStatusRead();

      expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
      expect(
        screen.getByText(
          "It uses its own settings from now. This closes by itself.",
        ),
      ).toBeTruthy();
    });

    it("keys the dialog body by planId so a new one-plan lost-outcome handoff resets prior finish state", async () => {
      const harness = mount(
        environmentStatusFixture({
          principal: { kind: "team", teamName: "Acme" },
          planes: { records: "moved", broker: "moved", room: "moved" },
          setup: { stage: "done", state: "done" },
        }),
      );
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-1",
          destinationLabel: "Acme",
          destinationKind: "team",
        });
      });
      await settle();
      expect(screen.getByText("Old laptop is on Acme")).toBeTruthy();

      let release = (): void => undefined;
      harness.feed.answer = movedStatus();
      harness.feed.hold = new Promise<void>((resolve) => {
        release = resolve;
      });
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-2",
          destinationLabel: "Personal",
          destinationKind: "personal",
        });
      });

      expect(screen.getByText("Moving Old laptop to Personal")).toBeTruthy();
      expect(screen.queryByText("Old laptop is on Acme")).toBeNull();
      expect(screen.queryByText("Old laptop is on Personal")).toBeNull();

      release();
      await settle();
      expect(screen.getByText("Old laptop is on Personal")).toBeTruthy();
    });
  });

  describe("a known team commit followed by a later team generation", () => {
    function owedTeamStatus(
      teamName: string,
      sharingGeneration: number,
    ): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal: { kind: "team", teamName },
        setup: { stage: "moving_settings", state: "running" },
        sharingGeneration,
        moveDestination: { kind: "team", teamName },
      });
    }

    function settledTeamStatus(
      teamName: string,
      sharingGeneration: number,
    ): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal: { kind: "team", teamName },
        setup: { stage: "done", state: "done" },
        sharingGeneration,
        moveDestination: null,
      });
    }

    it("retires a known team move only once a later Personal placement settles", async () => {
      const personal = environmentStatusFixture({ sharingGeneration: 6 });
      const harness = mount({
        ...personal,
        setup: { stage: "applying", state: "running" },
      });
      openOnePlan({
        planId: "plan-displaced-by-personal",
        movedCount: 2,
        destinationLabel: "Beta",
        destinationKind: "team",
        targetEnvironmentId: "env-team-b",
        commitGeneration: 5,
        commitKnown: true,
      });
      const pick = { kind: "personal" } as const;
      act(() => useSettingsEnvironmentPickStore.getState().setPick(pick));
      await settle();
      expect(screen.getByText("Moving Old laptop to Beta")).toBeTruthy();

      harness.feed.answer = {
        ...personal,
        moveDestination: { kind: "personal" },
      };
      await deliverSteadyStatusRead();
      expect(screen.getByText("Moving Old laptop to Beta")).toBeTruthy();

      harness.feed.answer = personal;
      await deliverSteadyStatusRead();
      expect(dialogIsGone()).toBe(true);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(pick);
      expect(useHostsPageStore.getState().reveal).toBeNull();
    });

    it("never latches Done, starts a close timer, or navigates to B when owed B is followed directly by settled C at a higher generation, and retires on C's confirmed binding", async () => {
      const harness = mount(owedTeamStatus("Beta", 5));
      let releaseBinding = (): void => undefined;
      harness.feed.binding = teamBinding("env-team-c", "Charlie", 6);
      harness.feed.bindingHold = new Promise<void>((resolve) => {
        releaseBinding = resolve;
      });
      openOnePlan({
        planId: "plan-known-owed-b",
        movedCount: 2,
        destinationLabel: "Beta",
        destinationKind: "team",
        targetEnvironmentId: "env-team-b",
        commitGeneration: 5,
        commitKnown: true,
      });
      const newerPick = { kind: "team", environmentId: "env-team-c" } as const;
      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick(newerPick);
        useHostsPageStore.getState().reset();
      });
      await settle();
      expect(screen.getByText("Moving Old laptop to Beta")).toBeTruthy();

      harness.feed.answer = settledTeamStatus("Charlie", 6);
      await deliverNextStatusRead();

      // While the binding is unresolved, keep waiting: no false Done and no close timer.
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(screen.queryByText("Old laptop is on Beta")).toBeNull();
      expect(dialogIsGone()).toBe(false);
      await advance(DONE_CLOSE_DELAY_MS + 100);
      expect(dialogIsGone()).toBe(false);
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      releaseBinding();
      await settle();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(true);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        newerPick,
      );
      expect(useHostsPageStore.getState().reveal).toBeNull();
    });

    it("ignores a stale B binding (pre-cached and lagging generation) before retiring on a fresh C binding", async () => {
      const harness = mount(owedTeamStatus("Beta", 5));
      const staleBinding = teamBinding("env-team-b", "Beta", 5);
      harness.queryClient.setQueryData(
        hostQueryKeys.method<HostRpcRegistry, "environment.host.read">(
          HOST_ID,
          "environment.host.read",
          {},
        ),
        staleBinding,
      );
      harness.feed.binding = staleBinding;
      openOnePlan({
        planId: "plan-stale-b-then-c",
        movedCount: 2,
        destinationLabel: "Beta",
        destinationKind: "team",
        targetEnvironmentId: "env-team-b",
        commitGeneration: 5,
        commitKnown: true,
      });
      const newerPick = { kind: "team", environmentId: "env-team-c" } as const;
      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick(newerPick);
        useHostsPageStore.getState().reset();
      });
      await settle();

      // Even if team C shares the same display name, generation 6 requires a fresh generation-6 binding.
      harness.feed.answer = settledTeamStatus("Beta", 6);
      await deliverNextStatusRead();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(false);

      harness.feed.binding = teamBinding("env-team-c", "Beta", 6);
      await deliverNextStatusRead();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(true);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        newerPick,
      );
      expect(useHostsPageStore.getState().reveal).toBeNull();
    });

    it.each(["env-team-b", "env-team-c"])(
      "ignores a later binding for %s revoked before the known move settles",
      async (environmentId) => {
        const shouldRevoke = vi.fn(() => true);
        const harness = mountWithExtra(
          settledTeamStatus("Beta", 6),
          <RevokeBindingBeforePassiveEffect shouldRevoke={shouldRevoke} />,
        );
        harness.feed.binding = teamBinding(environmentId, "Beta", 6);
        openOnePlan({
          planId: "plan-revoked-binding",
          movedCount: 2,
          destinationLabel: "Beta",
          destinationKind: "team",
          targetEnvironmentId: "env-team-b",
          commitGeneration: 5,
          commitKnown: true,
        });
        await waitFor(() => expect(shouldRevoke).toHaveBeenCalled());
        await advance(DONE_CLOSE_DELAY_MS + 1);
        expect(screen.getByText("Moving Old laptop to Beta")).toBeTruthy();

        shouldRevoke.mockReturnValue(false);
        harness.feed.binding = teamBinding("env-team-b", "Beta", 6);
        await act(async () => {
          await harness.queryClient.refetchQueries({
            queryKey: hostEnvironmentBindingQueryKey(HOST_ID, "user-me"),
          });
        });
        expect(await screen.findByText("Old laptop is on Beta")).toBeTruthy();
      },
    );

    it("waits for a fresh matching B binding at a higher generation and then latches Done", async () => {
      const harness = mount(owedTeamStatus("Beta", 5));
      let releaseBinding = (): void => undefined;
      harness.feed.binding = teamBinding("env-team-b", "Beta", 6);
      harness.feed.bindingHold = new Promise<void>((resolve) => {
        releaseBinding = resolve;
      });
      openOnePlan({
        planId: "plan-fresh-b",
        movedCount: 2,
        destinationLabel: "Beta",
        destinationKind: "team",
        targetEnvironmentId: "env-team-b",
        commitGeneration: 5,
        commitKnown: true,
      });
      await settle();

      harness.feed.answer = settledTeamStatus("Beta", 6);
      await deliverNextStatusRead();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(false);

      releaseBinding();
      await settle();

      expect(screen.getByText("Old laptop is on Beta")).toBeTruthy();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      await advance(DONE_CLOSE_DELAY_MS + 50);
      expect(dialogIsGone()).toBe(true);
    });
  });

  describe("team → Local settling on un-migrated Local awaiting_consent (G10)", () => {
    const FORMER_TEAM_PICK = {
      kind: "team",
      environmentId: "env-fx-night-1",
    } as const;

    function awaitingConsentLocalStatus(input: {
      readonly sharingGeneration: number | null;
      readonly principal: EnvironmentStatusResponseV14["principal"];
      readonly moveDestination: EnvironmentStatusResponseV14["moveDestination"];
    }): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        planes: LOCAL_PLANES,
        principal: input.principal,
        sharingGeneration: input.sharingGeneration,
        moveDestination: input.moveDestination,
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      });
    }

    function openLostTeamToLocal(input: {
      readonly commitGeneration: number;
      readonly withProgressDialog: boolean;
      readonly verdict?: Verdict;
      readonly onLocal: (() => void) | undefined;
    }): void {
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.setPick(FORMER_TEAM_PICK);
        useHostsPageStore.getState().reset();
        const moveAct = picks.startMove(HOST_ID);
        watchMove({
          verdict: input.verdict ?? "committed",
          userId: "user-me",
          act: moveAct,
          onLocal: input.onLocal,
          move: {
            hostId: HOST_ID,
            hostName: "Old laptop",
            acceptanceId: ACCEPTANCE_ID,
            direction: "team_to_local",
            sourceEnvironmentId: FORMER_TEAM_PICK.environmentId,
            commitGeneration: input.commitGeneration,
            destinationKind: "local",
            targetEnvironmentId: null,
          },
        });
        if (input.withProgressDialog) {
          useMoveProgressDialogStore.getState().openDialog({
            hostId: HOST_ID,
            hostName: "Old laptop",
            planId: "plan-g10-team-to-local",
            acceptanceId: ACCEPTANCE_ID,
            movedCount: 0,
            destinationLabel: "Local",
            destinationKind: "local",
            targetEnvironmentId: null,
            commitGeneration: input.commitGeneration,
            commitKnown: false,
          });
        }
      });
    }

    it("latches Done and auto-closes on a known team → Local commit once the host settles at awaiting_consent with no owed destination", async () => {
      const harness = mount(
        environmentStatusFixture({
          principal: { kind: "team", teamName: "fx-night-1" },
          setup: { stage: "moving_settings", state: "running" },
          sharingGeneration: 8,
          moveDestination: { kind: "local" },
        }),
      );
      openOnePlan({
        planId: "plan-known-team-to-local",
        movedCount: 0,
        destinationLabel: "Local",
        destinationKind: "local",
        commitGeneration: 9,
        commitKnown: true,
      });
      await settle();
      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();

      harness.feed.answer = awaitingConsentLocalStatus({
        sharingGeneration: 9,
        principal: { kind: "personal" },
        moveDestination: null,
      });
      await deliverNextStatusRead();

      expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
      expect(
        screen.getByText(
          "It uses its own settings from now. This closes by itself.",
        ),
      ).toBeTruthy();
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      await advance(DONE_CLOSE_DELAY_MS + 50);
      expect(dialogIsGone()).toBe(true);
    });

    it.each([9, null])(
      "resolves a lost team → Local move when the restarted host settles at awaiting_consent (sharingGeneration=%s), marking Done, recording keepLocal, and switching pick from the former team to Local",
      async (settledGeneration) => {
        const harness = mount(
          environmentStatusFixture({
            principal: { kind: "team", teamName: "fx-night-1" },
            setup: { stage: "moving_settings", state: "running" },
            sharingGeneration: 8,
            moveDestination: { kind: "local" },
          }),
        );
        const onLocal = vi.fn();
        openLostTeamToLocal({
          commitGeneration: 9,
          withProgressDialog: true,
          onLocal,
        });
        await settle();
        expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          FORMER_TEAM_PICK,
        );
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID),
        ).toBe(false);

        harness.feed.answer = awaitingConsentLocalStatus({
          sharingGeneration: settledGeneration,
          principal: settledGeneration === null ? null : { kind: "personal" },
          moveDestination: null,
        });
        await deliverNextStatusRead();

        expect(screen.getByText("Old laptop is on Local")).toBeTruthy();
        expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID),
        ).toBe(true);
        expect(onLocal).toHaveBeenCalledTimes(1);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "local",
          hostId: HOST_ID,
          hostName: "Old laptop",
        });
        expect(useHostsPageStore.getState().reveal?.hostId).toBe(HOST_ID);
        await advance(DONE_CLOSE_DELAY_MS + 50);
        expect(dialogIsGone()).toBe(true);
      },
    );

    it("recovers a pending team → Local move with the dialog closed once the host answers awaiting_consent on Local", async () => {
      mount(
        awaitingConsentLocalStatus({
          sharingGeneration: 9,
          principal: { kind: "personal" },
          moveDestination: null,
        }),
      );
      openLostTeamToLocal({
        commitGeneration: 9,
        withProgressDialog: false,
        onLocal: undefined,
      });
      await settle();
      await settle();

      expect(dialogIsGone()).toBe(true);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID)).toBe(
        true,
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: HOST_ID,
        hostName: "Old laptop",
      });
      expect(useHostsPageStore.getState().reveal?.hostId).toBe(HOST_ID);
    });

    it("never settles while moveDestination is non-null or setup.state is running, stalled, or failed", async () => {
      const harness = mount(
        awaitingConsentLocalStatus({
          sharingGeneration: 9,
          principal: { kind: "personal" },
          moveDestination: { kind: "local" },
        }),
      );
      const onLocal = vi.fn();
      openLostTeamToLocal({
        commitGeneration: 9,
        withProgressDialog: true,
        onLocal,
      });
      await settle();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(1);
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID)).toBe(
        false,
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        FORMER_TEAM_PICK,
      );

      for (const activeSetup of [
        { stage: "registering", state: "running" },
        { stage: "moving_settings", state: "running" },
        { stage: "moving_settings", state: "stalled" },
        { stage: "moving_settings", state: "failed" },
        { stage: "done", state: "running" },
        { stage: "done", state: "stalled" },
        { stage: "done", state: "failed" },
      ] as const) {
        harness.feed.answer = environmentStatusFixture({
          planes: LOCAL_PLANES,
          principal: { kind: "personal" },
          sharingGeneration: 9,
          moveDestination: null,
          setup: activeSetup,
        });
        await deliverSteadyStatusRead();
        expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(1);
        expect(
          useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID),
        ).toBe(false);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          FORMER_TEAM_PICK,
        );
      }
      expect(onLocal).not.toHaveBeenCalled();
    });

    it("never settles an uncommitted dialog on awaiting_consent while moveDestination is non-null", async () => {
      mount(
        awaitingConsentLocalStatus({
          sharingGeneration: null,
          principal: { kind: "personal" },
          moveDestination: { kind: "local" },
        }),
      );
      act(() => {
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-local-owed-no-gen",
          destinationLabel: "Local",
          destinationKind: "local",
        });
      });
      await settle();

      expect(screen.getByText("Moving Old laptop to Local")).toBeTruthy();
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
    });

    it("never falsely marks a move to Personal as Done when a signed-in computer rests on Local planes at awaiting_consent", async () => {
      mount(
        awaitingConsentLocalStatus({
          sharingGeneration: 9,
          principal: { kind: "personal" },
          moveDestination: null,
        }),
      );
      openOnePlan({
        planId: "plan-personal-over-local-awaiting-consent",
        movedCount: 2,
        destinationLabel: "Personal",
        destinationKind: "personal",
        commitGeneration: 9,
        commitKnown: true,
      });
      await settle();

      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(screen.queryByText("Old laptop is on Personal")).toBeNull();
    });

    it("retires a closed lost Local move without navigating or recording keepLocal when a stopped Local host reports null sharingGeneration at awaiting_consent", async () => {
      mount(
        environmentStatusFixture({
          planes: {
            records: "stopped",
            broker: "stopped",
            room: "stopped",
          },
          principal: null,
          sharingGeneration: null,
          moveDestination: null,
          setup: { stage: "moving_settings", state: "awaiting_consent" },
        }),
      );
      const onLocal = vi.fn();
      openLostTeamToLocal({
        verdict: "closed",
        commitGeneration: 9,
        withProgressDialog: true,
        onLocal,
      });
      await settle();

      expect(dialogIsGone()).toBe(true);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useOnePlanMoveStore.getState().keptLocalHostIds.has(HOST_ID)).toBe(
        false,
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        FORMER_TEAM_PICK,
      );
      expect(onLocal).not.toHaveBeenCalled();
    });
  });

  describe("lost reply placement confirmation checks binding sharingGeneration", () => {
    function settledTeam(
      teamName: string,
      sharingGeneration: number,
    ): EnvironmentStatusResponseV14 {
      return environmentStatusFixture({
        principal: { kind: "team", teamName },
        setup: { stage: "done", state: "done" },
        sharingGeneration,
        moveDestination: null,
      });
    }

    function openLostTeamB(initialPick: {
      readonly kind: "team";
      readonly environmentId: string;
    }): void {
      act(() => {
        const picks = useSettingsEnvironmentPickStore.getState();
        picks.setPick(initialPick);
        useHostsPageStore.getState().reset();
        const actNumber = picks.startMove(HOST_ID);
        watchMove({
          verdict: "committed",
          userId: "user-me",
          act: actNumber,
          move: {
            hostId: HOST_ID,
            hostName: "Old laptop",
            acceptanceId: ACCEPTANCE_ID,
            direction: "team_to_team",
            sourceEnvironmentId: "env-team-a",
            targetEnvironmentId: "env-team-b",
            commitGeneration: 5,
            destinationKind: "team",
          },
        });
        useMoveProgressDialogStore.getState().openDialog({
          hostId: HOST_ID,
          hostName: "Old laptop",
          planId: "plan-lost-b5",
          acceptanceId: ACCEPTANCE_ID,
          movedCount: 2,
          destinationLabel: "Beta",
          destinationKind: "team",
          targetEnvironmentId: "env-team-b",
          commitGeneration: 5,
          commitKnown: false,
        });
      });
    }

    it("waits on stale B5 binding for settled status 6 without showing Done or following, retries, and retires only on C6", async () => {
      const sourcePick = {
        kind: "team",
        environmentId: "env-team-a",
      } as const;
      const harness = mount(settledTeam("Charlie", 6));
      harness.feed.binding = teamBinding("env-team-b", "Beta", 5);
      openLostTeamB(sourcePick);
      await settle();

      // Stale B5 does not confirm generation 6: stay pending, no Done, no follow.
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(false);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        sourcePick,
      );
      expect(useHostsPageStore.getState().reveal).toBeNull();
      const readsBeforeRetry = harness.requests("environment.host.read").length;
      expect(readsBeforeRetry).toBeGreaterThanOrEqual(1);

      // Update binding to C6; the idle mismatch retry re-reads and retires.
      harness.feed.binding = teamBinding("env-team-c", "Charlie", 6);
      await advance(2_100);

      expect(harness.requests("environment.host.read").length).toBeGreaterThan(
        readsBeforeRetry,
      );
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(true);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        sourcePick,
      );
      expect(useHostsPageStore.getState().reveal).toBeNull();
    });

    it("waits on stale source A4 binding for settled status 5, retries, and finishes once on matching B5", async () => {
      const sourcePick = {
        kind: "team",
        environmentId: "env-team-a",
      } as const;
      const harness = mount(settledTeam("Beta", 5));
      harness.feed.binding = teamBinding("env-team-a", "Alpha", 4);
      openLostTeamB(sourcePick);
      await settle();

      // Stale source A4 must not retire a move that landed at generation 5.
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(dialogIsGone()).toBe(false);
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        sourcePick,
      );

      harness.feed.binding = teamBinding("env-team-b", "Beta", 5);
      await advance(2_100);

      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(screen.getByText("Old laptop is on Beta")).toBeTruthy();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-team-b",
      });
      expect(useHostsPageStore.getState().reveal?.hostId).toBe(HOST_ID);
    });

    it.for(["during the read", "before confirmation"])(
      "confirms a move when another computer answers %s",
      async (timing, { onTestFinished }) => {
        poolMock.readsPool = true;
        poolMock.answerer = "first";
        const notifications = new Set<() => void>();
        const peers: string[] = [];
        const held = Promise.withResolvers<EnvironmentHostBinding>();
        const second = Promise.withResolvers<EnvironmentHostBinding>();
        const switchPeer = () => {
          poolMock.answerer = "second";
          for (const notify of notifications) notify();
        };
        const destination = teamBinding("env-team-b", "Beta", 5);

        // Keep the requester, account and target fixed. Only the serving peer
        // in the query key changes during the outstanding read.
        function usePlacement(): hostRead.EnvironmentHostRead {
          const peer = useSyncExternalStore(
            (notify) => {
              notifications.add(notify);
              return () => {
                notifications.delete(notify);
              };
            },
            () => poolMock.answerer ?? HOST_ID,
          );
          const queryKey = hostQueryKeys.environmentBindingForViewer(
            peer,
            HOST_ID,
            "user-me",
          );
          const client = useQueryClient();
          const query = useQuery(
            queryOptions<EnvironmentHostBinding, HostRpcError>({
              queryKey,
              queryFn: () => {
                peers.push(peer);
                return peer === "first" ? held.promise : second.promise;
              },
            }),
          );
          return {
            kind: "binding",
            query: Object.assign({}, query, {
              computerNeeded: false,
              entryHash: client.defaultQueryOptions({ queryKey }).queryHash,
            }),
          };
        }

        const placement = vi
          .spyOn(hostRead, "useEnvironmentHostReadQuery")
          .mockImplementation(usePlacement);
        onTestFinished(() => {
          placement.mockRestore();
          delete poolMock.answerer;
          held.resolve(destination);
          second.resolve(destination);
        });
        mountWithExtra(
          settledTeam("Beta", 5),
          timing === "before confirmation" ? (
            <RevokeBindingBeforePassiveEffect
              shouldRevoke={() => {
                // Change the route in layout without invalidating the old answer.
                if (poolMock.answerer === "first") switchPeer();
                return false;
              }}
            />
          ) : null,
        );
        openLostTeamB({ kind: "team", environmentId: "env-team-a" });
        await settle();
        expect(peers).toContain("first");
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(1);
        if (timing === "during the read") act(switchPeer);
        else held.resolve(destination);
        await settle();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(1);
        expect(peers).toContain("second");
        second.resolve(destination);
        await settle();
        expect(
          useSettingsEnvironmentPickStore.getState().pendingMoves,
        ).toHaveLength(0);
        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
          kind: "team",
          environmentId: "env-team-b",
        });
      },
    );

    it("keeps missing-generation compatibility for older host reads (null) and pool binding.read (omitted field)", async () => {
      // 1) Older host read returning sharingGeneration: null.
      const sourcePick = {
        kind: "team",
        environmentId: "env-team-a",
      } as const;
      const nullHarness = mount(settledTeam("Beta", 5));
      nullHarness.feed.binding = teamBinding("env-team-b", "Beta", null);
      openLostTeamB(sourcePick);
      await settle();

      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-team-b",
      });

      cleanup();
      useSettingsEnvironmentPickStore.setState({
        pick: null,
        pendingMoves: [],
        moveActs: new Map(),
      });
      useMoveProgressDialogStore.setState({ target: null });
      useHostsPageStore.getState().reset();

      // 2) Pool binding.read whose payload omits sharingGeneration.
      poolMock.readsPool = true;
      const poolHarness = mount(settledTeam("Beta", 5));
      poolHarness.feed.poolBinding = {
        hostId: HOST_ID,
        environment: {
          environmentId: "env-team-b",
          ownerKind: "organization",
          ownerId: "team-env-team-b",
          roomId: "room-env-team-b",
          label: "Beta",
        },
        explicit: true,
        canUnbind: false,
        enrolledByUserId: "user-me",
      };
      openLostTeamB(sourcePick);
      await settle();

      const poolReads = poolHarness.requests("environment.binding.read");
      expect(poolReads.length).toBeGreaterThanOrEqual(1);
      expect(poolReads[0]).toEqual({ hostId: HOST_ID });
      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-team-b",
      });
    });

    it("ignores a binding verdict revoked between render and passive effect, then resolves on the subsequent current answer", async () => {
      const sourcePick = {
        kind: "team",
        environmentId: "env-team-a",
      } as const;
      const shouldRevoke = vi.fn(() => true);
      const bindingKey = hostEnvironmentBindingQueryKey(HOST_ID, "user-me");
      const harness = mountWithExtra(
        settledTeam("Beta", 5),
        <RevokeBindingBeforePassiveEffect shouldRevoke={shouldRevoke} />,
      );
      // First accepted answer is mismatched C5; layout effect revokes it before ConfirmPlacement's passive effect runs.
      harness.feed.binding = teamBinding("env-team-c", "Charlie", 5);
      openLostTeamB(sourcePick);
      await settle();

      expect(shouldRevoke).toHaveBeenCalled();
      // Because the mismatched verdict was revoked before passive effect, it must NOT retire the pending move.
      expect(dialogIsGone()).toBe(false);
      expect(screen.queryByTestId("move-progress-dialog-done")).toBeNull();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(1);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        sourcePick,
      );

      // Stop revoking and deliver a subsequent current answer (matching B5); ConfirmPlacement resolves cleanly.
      shouldRevoke.mockReturnValue(false);
      harness.feed.binding = teamBinding("env-team-b", "Beta", 5);
      await act(async () => {
        await harness.queryClient.refetchQueries({ queryKey: bindingKey });
      });
      await settle();

      expect(screen.getByTestId("move-progress-dialog-done")).toBeTruthy();
      expect(screen.getByText("Old laptop is on Beta")).toBeTruthy();
      expect(
        useSettingsEnvironmentPickStore.getState().pendingMoves,
      ).toHaveLength(0);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-team-b",
      });
    });
  });
});
