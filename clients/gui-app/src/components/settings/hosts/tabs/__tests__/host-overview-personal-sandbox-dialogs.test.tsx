import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  EnvironmentMovePlanResponseV20,
  EnvironmentMoveStageRequest,
  EnvironmentMoveStageResponse,
  EnvironmentMoveStartRequest,
} from "@traycer/protocol/host/environment/move-contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EmptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { emptyHostDirectory } from "@/lib/host/__tests__/empty-host-directory-fixture";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  itemStatusFixture,
  pendingUploadFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import {
  fakeEnvironmentCloud,
  type FakeEnvironmentCloud,
} from "@/components/settings/host-scope/__tests__/host-access-test-support";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import { HostOverviewMainTab } from "@/components/settings/hosts/tabs/host-overview-main-tab";
import { MoveSheet } from "@/components/settings/move-sheet";
import { MOVE_DISCLOSURE_VERSION } from "@/components/settings/move-sheet-model";
import { MoveProgressDialog } from "@/components/settings/move/move-progress-dialog";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../../../__tests__/create-fake-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useMoveProgressDialogStore } from "@/stores/settings/move-progress-dialog-store";
import { useMoveSheetStore } from "@/stores/settings/move-sheet-store";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";

const fixtureMock = vi.hoisted(
  (): {
    clients: Map<string, HostClient<HostRpcRegistry>>;
    activeHostId: string | null;
    binding: {
      readonly auth: {
        readonly environmentCloud: () => unknown;
        readonly listEnvironments: () => Promise<EnvironmentDirectoryResult>;
      };
      readonly directory: EmptyHostDirectory;
    } | null;
  } => ({ clients: new Map(), activeHostId: null, binding: null }),
);

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : (fixtureMock.clients.get(hostId) ?? null),
}));

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostBinding: () => fixtureMock.binding,
    useHostClient: () =>
      fixtureMock.activeHostId === null
        ? null
        : (fixtureMock.clients.get(fixtureMock.activeHostId) ?? null),
  };
});

vi.mock("@/components/settings/host-scope/use-host-options", async () => {
  const { hostOptionsFixture, hostScopeOptionFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  return {
    useHostOptions: () =>
      hostOptionsFixture({
        hosts: [
          hostScopeOptionFixture({
            hostId: HOST_A,
            name: "Sandbox A",
            kind: "sandbox",
          }),
        ],
      }),
  };
});

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      thisComputerUnread: false,
      readFailed: false,
      retry: () => undefined,
    }),
  }),
);

vi.mock("@/lib/notifications/notification-chime", () => ({
  DEFAULT_NOTIFICATION_CHIME_SOUND: "classic",
  DEFAULT_NOTIFICATION_CHIME_SOUNDS: {
    needs_action: "orbit",
    failure: "rift",
    done: "prism",
    info: "ember",
  },
  NOTIFICATION_CHIME_DESCRIPTIONS: {},
  NOTIFICATION_CHIME_EVENT_TYPES: ["needs_action", "failure", "done", "info"],
  NOTIFICATION_CHIME_LABELS: {},
  NOTIFICATION_CHIME_SOUNDS: [
    "classic",
    "prism",
    "ripple",
    "ember",
    "orbit",
    "rift",
    "coin",
    "bloop",
    "cuckoo",
    "ta-da",
    "beacon",
    "none",
  ],
  installNotificationChimeAudioWarmup: () => () => undefined,
  isNotificationChimeSound: () => true,
  isNotificationChimeSoundsByEvent: () => true,
  listenToNotificationChimes: () => () => undefined,
  notificationChimeEventTypeForSeverities: () => null,
  onNextAudioGesture: () => () => undefined,
  playNotificationChimeSound: () => undefined,
  prepareNotificationChimeAudio: () => undefined,
}));

vi.mock("@/components/settings/host-scope/use-host-scope", async () => {
  const { hostScopeFixture } =
    await import("@/components/settings/host-scope/host-scope-fixture");
  const scope = hostScopeFixture({});
  return {
    WINDOW_HOST_SELECTION: {
      scopedHostId: null,
      setScopedHostId: () => undefined,
      defaultsToFirstHost: false,
    },
    useHostScope: () => scope,
    useHostScopeFor: () => scope,
    useNamedHostScope: () => scope,
    usePersonalHostScope: () => scope,
  };
});

vi.mock("@/components/hosts/sandbox-card", () => ({
  SandboxCostsPanel: () => null,
  SandboxInstallationGroup: () => null,
  SandboxSecretsPanel: () => null,
}));

vi.mock("@/components/settings/host-scope/host-danger-zone", () => ({
  HostDangerZone: () => null,
}));

const HOST_A = "host-personal-sandbox-a";
const HOST_B = "host-personal-sandbox-b";
const ENVIRONMENT_ID = "env-personal";
const ATTEMPT_ID = "a7b8c9d0-e1f2-4a3b-8c5d-6e7f8091a2b3";
const ACCEPTANCE_ID = "c3d4e5f6-0718-4a29-8b3c-4d5e6f708192";
const RETRY_ATTEMPT_ID = "d4e5f6a7-1829-4b3a-9c4d-5e6f708192a3";
const PLAN_HASH = "personal-plan-hash";
const MANIFEST_HASH = "d".repeat(64);
const PLAN: EnvironmentMovePlanResponseV20 = {
  planHash: PLAN_HASH,
  planRevision: 1,
  hostVersion: "1.5.0",
  disclosureVersion: MOVE_DISCLOSURE_VERSION,
  rows: {
    moves: [
      {
        kind: "variable",
        key: "EDITOR",
        os: null,
        label: "EDITOR",
        detail: null,
      },
    ],
    staysOnThisComputer: [],
    alreadyInPersonal: [],
    differsMasked: [],
  },
  guideDiffers: false,
  personalHoldsSecrets: false,
};
const METHOD_MANIFEST = {
  "environment.status": { major: 1, minor: 4 },
  "environment.move.plan": { major: 2, minor: 0 },
  "environment.move.stage": { major: 1, minor: 0 },
  "environment.move.start": { major: 1, minor: 0 },
  "environment.move.stopPreview": { major: 1, minor: 3 },
  "environment.move.stop": { major: 1, minor: 3 },
  "environment.setup.retry": { major: 1, minor: 3 },
};

interface Harness {
  readonly queryClient: QueryClient;
  readonly plans: number[];
  readonly stages: EnvironmentMoveStageRequest[];
  readonly starts: EnvironmentMoveStartRequest[];
  readonly retries: string[];
  readonly cloud: FakeEnvironmentCloud;
  setStatus(status: EnvironmentStatusResponseV14 | Error): void;
  setOnRetry(handler: (() => void) | null): void;
  rerender(hostId: string, hostName: string, canEdit: boolean): void;
}

function personalStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: { kind: "personal" },
    planes: { records: "moved", room: "moved", broker: "moved" },
    stoppedAt: null,
    move: null,
    setup: null,
  });
}

function rejoinStatus(): EnvironmentStatusResponseV14 {
  return environmentStatusFixture({
    principal: null,
    planes: { records: "stopped", room: "stopped", broker: "stopped" },
    stoppedAt: 1_800_000_000_000,
    move: null,
    setup: { stage: "moving_settings", state: "awaiting_consent" },
  });
}

function statusError(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "environment.status unavailable",
    requestId: "personal-sandbox-status-error",
    method: "environment.status",
    fatalDetails: null,
  });
}

function mountHarness(): Harness {
  let status: EnvironmentStatusResponseV14 | Error = personalStatus();
  let onRetry: (() => void) | null = null;
  const plans: number[] = [];
  const stages: EnvironmentMoveStageRequest[] = [];
  const starts: EnvironmentMoveStartRequest[] = [];
  const retries: string[] = [];
  let latestPlan: EnvironmentMovePlanResponseV20 | null = null;
  const clients = new Map<string, HostClient<HostRpcRegistry>>();
  for (const hostId of [HOST_A, HOST_B]) {
    const fixture = buildEnvironmentClient({
      hostId,
      handlers: {
        "environment.status": () => {
          if (status instanceof Error) throw status;
          return status;
        },
        "environment.move.stopPreview": () => ({
          managed: [],
          needsChoice: [],
        }),
        "environment.move.plan": () => {
          plans.push(1);
          latestPlan = PLAN;
          return PLAN;
        },
        "environment.move.stage": (request) => {
          stages.push(request);
          if (latestPlan === null) throw new Error("Plan was not read");
          return {
            evidence: {
              attemptId: ATTEMPT_ID,
              planHash: latestPlan.planHash,
              planRevision: latestPlan.planRevision,
              hostVersion: latestPlan.hostVersion,
              itemCount: latestPlan.rows.moves.length,
              keyChoices: request.keyChoices,
              sourceHostId: hostId,
              sharingGeneration: 1,
              targetKind: "personal",
              environmentId: ENVIRONMENT_ID,
              disclosureVersion: latestPlan.disclosureVersion,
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
        "environment.setup.retry": () => {
          retries.push(hostId);
          onRetry?.();
          return { attemptId: RETRY_ATTEMPT_ID };
        },
      },
    });
    clients.set(hostId, fixture.client);
    fixtureMock.clients.set(hostId, fixture.client);
    recordNegotiatedHostManifest(hostId, METHOD_MANIFEST);
  }
  fixtureMock.activeHostId = HOST_A;
  const cloud = fakeEnvironmentCloud((request) => {
    const path = new URL(request.url).pathname;
    if (path.endsWith("/environments/me"))
      return { status: 200, body: { environmentId: ENVIRONMENT_ID } };
    if (path.endsWith("/move-acceptances"))
      return { status: 201, body: { acceptanceId: ACCEPTANCE_ID } };
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/hosts`))
      return { status: 200, body: { hosts: [{ purgePending: false }] } };
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/profile-records`))
      return { status: 404, body: {} };
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/items`))
      return { status: 200, body: { items: [] } };
    if (path.endsWith(`/environments/${ENVIRONMENT_ID}/secrets`))
      return { status: 200, body: { secrets: [], removed: [] } };
    throw new Error(`Unexpected cloud request: ${request.method} ${path}`);
  });
  fixtureMock.binding = {
    auth: {
      environmentCloud: () => cloud.cloud,
      listEnvironments: () =>
        Promise.resolve({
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
        }),
    },
    directory: emptyHostDirectory(),
  };
  useAuthStore.setState({
    status: "signed-in",
    contextMetadata: { userId: "user-me", username: "user" },
    shareableTeams: [],
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 0 },
      mutations: { retry: false },
    },
  });
  const makeUi = (hostId: string, hostName: string, canEdit: boolean) => {
    fixtureMock.activeHostId = hostId;
    const host = hostScopeOptionFixture({
      hostId,
      name: hostName,
      isLocalMachine: false,
      kind: "sandbox",
      item: {
        ...sandboxHostListItemFixture(hostId, "awake", false),
        owner: { kind: "user", id: "user-me" },
      },
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: sandboxSummaryFixture({
          hostId,
          kind: "agent",
          state: "awake",
        }),
        teamOwned: false,
        ownerKind: "user",
      },
    });
    const scope = hostScopeFixture({
      host,
      hostId,
      status: "ready",
      client: clients.get(hostId) ?? null,
    });
    return (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={createFakeRunnerHost({})}>
          <HostOverviewMainTab
            duplicateNameCount={1}
            scope={scope}
            hostId={hostId}
            hostName={hostName}
            hostHealthState="online"
            usable
            connecting={false}
            shownFromRow={false}
            hasPageContext
            canEdit={canEdit}
            environmentId={null}
            environmentName="Personal"
            isTeamEnvironment={false}
            isLocalSettingsHost={false}
            retryInventory={null}
            answerCard={null}
            updateRow={null}
            autoUpdate={null}
            versions={null}
            inFlight={false}
            versionFallback={null}
            sandbox={host.sandbox}
            inventoryBinding={null}
            about={null}
            installInfoDegrade={null}
            record={null}
            recordLoading={false}
            recordReadFailed={false}
            service={null}
            showPackageManagerHint={false}
          />
          <MoveSheet />
          <MoveProgressDialog />
        </RunnerHostProvider>
      </QueryClientProvider>
    );
  };
  const view = render(makeUi(HOST_A, "Sandbox A", true));
  return {
    queryClient,
    plans,
    stages,
    starts,
    retries,
    cloud,
    setStatus(nextStatus) {
      status = nextStatus;
    },
    setOnRetry(handler) {
      onRetry = handler;
    },
    rerender(hostId, hostName, canEdit) {
      view.rerender(makeUi(hostId, hostName, canEdit));
    },
  };
}

async function refreshStatus(harness: Harness): Promise<void> {
  await act(async () => {
    await harness.queryClient.invalidateQueries();
  });
}

async function openStopReview(): Promise<void> {
  fireEvent.click(await screen.findByTestId("overview-stop-sharing"));
  expect(await screen.findByTestId("stop-sharing-confirm")).toBeTruthy();
}

beforeEach(() => {
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
});

afterEach(() => {
  cleanup();
  fixtureMock.clients.clear();
  fixtureMock.activeHostId = null;
  fixtureMock.binding = null;
  resetNegotiatedManifests();
  useMoveSheetStore.setState({ target: null });
  useMoveProgressDialogStore.setState({ target: null });
  useAuthStore.getState().setSignedOut();
});

describe("personal sandbox dialog lifetime and authoritative status recovery", () => {
  it("keeps Stop review closed across stop → transient status error → stop", async () => {
    const harness = mountHarness();
    await openStopReview();

    harness.setStatus(statusError());
    await refreshStatus(harness);
    await waitFor(() => {
      expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();
      expect(screen.queryByTestId("overview-stop-sharing")).toBeNull();
    });

    harness.setStatus(personalStatus());
    await refreshStatus(harness);
    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
    expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();

    await openStopReview();
  });

  it("does not reopen Stop review or MoveSheet after eligibility changes, host switches, or permission recovery", async () => {
    const harness = mountHarness();
    await openStopReview();

    harness.setStatus(rejoinStatus());
    await refreshStatus(harness);
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();

    harness.setStatus(personalStatus());
    await refreshStatus(harness);
    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
    expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();

    await openStopReview();
    harness.rerender(HOST_B, "Sandbox B", true);
    await waitFor(() =>
      expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull(),
    );
    harness.rerender(HOST_A, "Sandbox A", true);
    await screen.findByTestId("overview-stop-sharing");
    expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();

    fireEvent.click(screen.getByTestId("overview-stop-sharing"));
    expect(await screen.findByTestId("stop-sharing-confirm")).toBeTruthy();
    harness.rerender(HOST_A, "Sandbox A", false);
    await waitFor(() =>
      expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull(),
    );
    harness.rerender(HOST_A, "Sandbox A", true);
    await screen.findByTestId("overview-stop-sharing");
    expect(screen.queryByTestId("stop-sharing-confirm")).toBeNull();

    harness.setStatus(rejoinStatus());
    await refreshStatus(harness);
    fireEvent.click(
      await screen.findByTestId("host-environment-move-personal"),
    );
    expect(await screen.findByTestId("move-sheet-accept")).toBeTruthy();

    harness.rerender(HOST_A, "Sandbox A", false);
    await waitFor(() =>
      expect(screen.queryByTestId("move-sheet-accept")).toBeNull(),
    );
    harness.rerender(HOST_A, "Sandbox A", true);
    await screen.findByTestId("host-environment-move-personal");
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();

    fireEvent.click(screen.getByTestId("host-environment-move-personal"));
    expect(await screen.findByTestId("move-sheet-accept")).toBeTruthy();
    harness.rerender(HOST_B, "Sandbox B", true);
    await waitFor(() =>
      expect(screen.queryByTestId("move-sheet-accept")).toBeNull(),
    );
    harness.rerender(HOST_A, "Sandbox A", true);
    await screen.findByTestId("host-environment-move-personal");
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();

    fireEvent.click(screen.getByTestId("host-environment-move-personal"));
    expect(await screen.findByTestId("move-sheet-accept")).toBeTruthy();
    harness.setStatus(personalStatus());
    await refreshStatus(harness);
    await screen.findByTestId("overview-stop-sharing");
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();
    harness.setStatus(rejoinStatus());
    await refreshStatus(harness);
    await screen.findByTestId("host-environment-move-personal");
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();
  });

  it("reviews and accepts Local to Personal consent through the real MoveSheet", async () => {
    const harness = mountHarness();
    await screen.findByTestId("overview-stop-sharing");
    harness.setStatus(rejoinStatus());
    await refreshStatus(harness);
    fireEvent.click(
      await screen.findByTestId("host-environment-move-personal"),
    );

    expect(
      (await screen.findByTestId("move-sheet-moves-summary")).textContent,
    ).toBe("1 variable");
    expect(harness.plans).toHaveLength(1);
    expect(
      screen.getByTestId("move-sheet-accept").hasAttribute("disabled"),
    ).toBe(false);

    harness.rerender(HOST_A, "Renamed sandbox", true);
    expect(screen.getByText("Move Sandbox A to Personal?")).toBeTruthy();
    expect(screen.getByTestId("move-sheet-accept")).toBeTruthy();
    harness.setStatus(statusError());
    await refreshStatus(harness);
    expect(screen.getByTestId("move-sheet-accept")).toBeTruthy();

    fireEvent.click(screen.getByTestId("move-sheet-accept"));
    expect(await screen.findByTestId("move-progress-dialog")).toBeTruthy();
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();
    expect(harness.stages).toEqual([
      {
        target: { kind: "personal", environmentId: ENVIRONMENT_ID },
        keyChoices: [],
        personal: { holdsSecrets: false, items: [] },
        savesExecutables: true,
      },
    ]);
    expect(harness.starts).toEqual([
      {
        attemptId: ATTEMPT_ID,
        planHash: PLAN_HASH,
        acceptanceId: ACCEPTANCE_ID,
      },
    ]);
    expect(
      harness.cloud.requests.filter((request) =>
        request.url.endsWith("/move-acceptances"),
      ),
    ).toMatchObject([
      {
        method: "POST",
        url: `https://authn.test/api/v3/hosts/${HOST_A}/move-acceptances`,
        body: {
          attemptId: ATTEMPT_ID,
          planHash: PLAN_HASH,
          manifestHash: MANIFEST_HASH,
        },
      },
    ]);

    harness.setStatus(rejoinStatus());
    await refreshStatus(harness);
    expect(screen.queryByTestId("move-sheet-accept")).toBeNull();
  });

  it("projects Local, moving, and stalled move states without Personal fallback and recovers after Progress dismissal", async () => {
    const harness = mountHarness();
    await screen.findByTestId("overview-stop-sharing");

    // Local cohort without stoppedAt and partial-plane Local cohort both render Local + Move to Personal…
    harness.setStatus(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: null,
        setup: { stage: "moving_settings", state: "awaiting_consent" },
      }),
    );
    await refreshStatus(harness);
    expect(
      (await screen.findByTestId("host-settings-source")).textContent,
    ).toContain("Local · settings stay on Sandbox A");
    expect(screen.getByTestId("host-environment-move-personal")).toBeTruthy();

    harness.setStatus(
      environmentStatusFixture({
        principal: { kind: "personal" },
        planes: { records: "stopped", room: "moved", broker: "moved" },
        stoppedAt: null,
        move: null,
        setup: null,
      }),
    );
    await refreshStatus(harness);
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Local · settings stay on Sandbox A",
    );
    expect(screen.getByTestId("host-environment-move-personal")).toBeTruthy();
    expect(screen.queryByTestId("overview-stop-sharing")).toBeNull();

    // Move running past accept with MoveProgressDialog dismissed renders progress + View progress reopen.
    harness.setStatus(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: {
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
          state: "running",
          target: { kind: "personal" },
        },
        setup: { stage: "moving_settings", state: "running" },
        items: [itemStatusFixture({ kind: "shell_variables", key: "EDITOR" })],
        pendingUploads: [
          pendingUploadFixture({ kind: "shell_variables", key: "PAGER" }),
        ],
      }),
    );
    await refreshStatus(harness);
    expect(
      (await screen.findByTestId("host-settings-card-progress")).textContent,
    ).toBe(
      "Moving this computer's settings to Personal · 1 of 2 items applied",
    );
    expect(screen.queryByTestId("host-environment-move-personal")).toBeNull();
    fireEvent.click(screen.getByTestId("host-environment-move-progress"));
    expect(await screen.findByTestId("move-progress-dialog")).toBeTruthy();
    expect(screen.queryByTestId("host-environment-move-progress")).toBeNull();

    act(() => {
      useMoveProgressDialogStore.getState().closeDialog();
    });
    expect(screen.queryByTestId("move-progress-dialog")).toBeNull();

    // Stalled move after Progress dismissal renders Moving stopped + Retry + View progress reopen.
    harness.setStatus(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: {
          attemptId: ATTEMPT_ID,
          acceptanceId: ACCEPTANCE_ID,
          state: "retry",
          cause: "upload_failed",
          target: { kind: "personal" },
        },
        setup: { stage: "moving_settings", state: "stalled" },
        items: [itemStatusFixture({ kind: "shell_variables", key: "EDITOR" })],
        pendingUploads: [
          pendingUploadFixture({ kind: "shell_variables", key: "PAGER" }),
        ],
      }),
    );
    harness.setOnRetry(() => {
      harness.setStatus(personalStatus());
    });
    await refreshStatus(harness);
    expect(
      (await screen.findByTestId("host-settings-card-move-stopped"))
        .textContent,
    ).toBe("Moving stopped: it timed out. 1 item left.");
    expect(
      within(screen.getByTestId("host-settings-source")).getByRole("button", {
        name: "Retry",
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByTestId("host-environment-move-progress"));
    const reopened = await screen.findByTestId("move-progress-dialog");
    expect(
      await within(reopened).findByText(
        "Moving stopped: it timed out. 1 item left.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(reopened).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.retries).toEqual([HOST_A]);
    });
    act(() => {
      useMoveProgressDialogStore.getState().closeDialog();
    });
    expect(await screen.findByTestId("overview-stop-sharing")).toBeTruthy();
  });

  it("exposes Retry for failed setup before consent and transitions to Move to Personal once awaiting consent", async () => {
    const harness = mountHarness();
    await screen.findByTestId("overview-stop-sharing");

    harness.setStatus(
      environmentStatusFixture({
        principal: null,
        planes: { records: "local", room: "local", broker: "local" },
        stoppedAt: null,
        move: null,
        setup: { stage: "registering", state: "failed" },
      }),
    );
    harness.setOnRetry(() => {
      harness.setStatus(rejoinStatus());
    });
    await refreshStatus(harness);

    const row = screen.getByTestId("host-settings-source");
    expect(
      (await within(row).findByTestId("host-settings-card-setup-stopped"))
        .textContent,
    ).toBe("Setup stopped while registering this host.");
    expect(screen.queryByTestId("overview-stop-sharing")).toBeNull();
    expect(screen.queryByTestId("host-environment-move-personal")).toBeNull();

    fireEvent.click(within(row).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(harness.retries).toEqual([HOST_A]);
    });
    expect(
      await screen.findByTestId("host-environment-move-personal"),
    ).toBeTruthy();
    expect(screen.getByTestId("host-settings-source").textContent).toContain(
      "Local · settings stay on Sandbox A",
    );
  });
});
