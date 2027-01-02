import { staticKeyHex } from "../../../../shared/test-fixtures/pq-public-keys";
/**
 * Typed fakes for CLI task placement and sandbox tests. No live cloud,
 * credentials, or transport.
 */
import { vi } from "vitest";
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import type {
  SandboxCatalogue,
  SandboxSummary,
} from "@traycer/protocol/host/sandbox-control";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { EnvironmentCloud } from "../../../../shared/environment/environment-cloud";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "../../../../shared/test-fixtures/authenticated-user";
import type { Output } from "../../runner/output";
import {
  checkedTaskBearer,
  type TaskCloud,
  type TaskHost,
  type TaskDirectory,
} from "../task-placement";

const FIXTURE_AT = new Date("2024-01-01T00:00:00Z");

export const TASK_CLOUD_EMAIL = "ada@example.test";

/** Selection that is offered on sandboxes and skips the Traycer models read. */
export const SANDBOX_SELECTION = {
  harnessId: "codex",
  model: "some-model",
};

export function sandboxCatalogue(): SandboxCatalogue {
  return {
    offeredAgents: [SANDBOX_SELECTION.harnessId],
    providers: [
      {
        provider: "firecracker",
        os: ["linux"],
        createBudgetMs: 480_000,
        shape: {
          cpuMin: 1,
          cpuMax: 16,
          cpuStep: 1,
          memoryPerCpuMinMb: 1024,
          memoryPerCpuMaxMb: 8192,
          memoryMinMb: 1024,
          memoryMaxMb: 65536,
          memoryStepMb: 1024,
          diskMinMb: 10240,
          diskStepMb: 1024,
          diskMaxMb: 102400,
          diskDefaultMb: 20480,
        },
        shapes: null,
        suspendFidelity: "memory",
        stoppedStorage: "snapshot",
        wakeClass: "resume",
        dockerInGuest: true,
        creatable: true,
        notCreatableReason: null,
        regions: [
          {
            id: "us-east",
            label: "US East",
            pricing: null,
            fromPriceMcPerHour: { awakeMc: 80, suspendedMc: 4, stoppedMc: 2 },
          },
        ],
      },
    ],
  };
}

export function recordingOutput(): Output {
  return {
    progress: vi.fn(),
    human: vi.fn(),
    humanRequired: vi.fn(),
    emitResult: vi.fn(),
    emitError: vi.fn(),
  };
}

export function unusedEnvironmentCloud(): EnvironmentCloud {
  return {
    authnBaseUrl: "https://authn.test",
    bearer: { kind: "cloud", getBearerToken: () => "tok" },
    transport: async () => ({ status: 503, text: null }),
    onOriginSignIn: () => true,
  };
}

export function acmeTeamSubscription(): TraycerTeamSubscription {
  return {
    id: "team-sub-acme",
    userID: AUTHENTICATED_USER_FIXTURE_ID,
    orgID: null,
    teamID: "team-acme",
    customerId: "cus_acme",
    createdAt: FIXTURE_AT,
    updatedAt: FIXTURE_AT,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "PRO",
    hasPaymentMethod: true,
    isInTrial: false,
    bundleSummary: { bundleTotal: 0, bundleConsumed: 0, bundleRemaining: 0 },
    totalPlanCredits: 0,
    rechargeRateSeconds: 3600,
    hasActiveBundle: false,
    team: {
      id: "team-acme",
      slug: "acme",
      avatarUrl: null,
      privacyMode: false,
      createdAt: FIXTURE_AT,
      updatedAt: FIXTURE_AT,
    },
  };
}

export function taskCloud(email: string | null): TaskCloud {
  return taskCloudWithState(
    email,
    () => "tok",
    async () => "valid",
    () => undefined,
    undefined,
  );
}

export function taskCloudWithState(
  email: string | null,
  bearer: TaskCloud["bearer"],
  synchronize: TaskCloud["synchronize"],
  bindLease: TaskCloud["bindLease"],
  sendTask: TaskCloud["sendTask"] | undefined,
): TaskCloud {
  const user = createAuthenticatedUserFixture({});
  const cloud: TaskCloud = {
    authority: {
      signal: new AbortController().signal,
      userId: user.user.id,
      coverage: "coherent",
      canAccess: () => true,
    },
    authnBaseUrl: "https://authn.test",
    user: {
      ...user,
      user: { ...user.user, email },
      teamSubscriptions: [acmeTeamSubscription()],
    },
    environment: unusedEnvironmentCloud(),
    sendTask:
      sendTask ??
      (async (request) =>
        request.send(request.bearer ?? (await checkedTaskBearer(cloud)))),
    bearer,
    synchronize,
    bindLease,
  };
  return cloud;
}

export function taskHost(
  hostId: string,
  displayName: string | null,
  extra: Partial<HostListItem>,
): TaskHost {
  return {
    kind: "present",
    row: hostRow(hostId, displayName, extra),
    observedAt: 0,
    status: () => "current",
    access: () => true,
  };
}

export function taskDirectory(hosts: readonly TaskHost[]): TaskDirectory {
  return {
    lookup: (id) =>
      hosts.find((host) => host.row.hostId === id) ?? { kind: "absent" },
    names: hosts.map(({ row }) => [row.hostId, row.displayName]),
  };
}

export function hostRow(
  hostId: string,
  displayName: string | null,
  extra: Partial<HostListItem>,
): HostListItem {
  return {
    hostId,
    displayName,
    platform: "linux-x64",
    kind: "personal",
    owner: { kind: "user", id: AUTHENTICATED_USER_FIXTURE_ID },
    publicKey: staticKeyHex(hostId),
    pqPublicKey: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    status: {
      connectivity: extra.status?.connectivity ?? "connectable",
      viewerReachability: "unknown",
      clientCloud: "ok",
      updateState: "current",
      appVersion: "1.5.0",
      lastSeenAt: "2026-01-01T00:00:00.000Z",
    },
    updatePolicy: "manual",
    ...extra,
  };
}

export function summary(overrides: Partial<SandboxSummary>): SandboxSummary {
  return {
    id: "sbx_1",
    hostId: "host-sbx-1",
    kind: "agent",
    provider: "firecracker",
    region: "us-east",
    os: "linux",
    cpus: 2,
    memoryMb: 4096,
    diskMb: 20480,
    displayName: "build-box",
    state: "awake",
    frozen: false,
    updating: false,
    failureCode: null,
    idleMinutes: null,
    burst: false,
    createdByHostId: null,
    createdByAgentId: null,
    createdAt: 1_791_000_000_000,
    lastTransitionAt: 1_791_000_010_000,
    lastActivityAt: null,
    destroyedAt: null,
    frozenAt: null,
    guestConfigured: null,
    guestConfigFailureReason: null,
    phase: null,
    routes: null,
    priceMcPerHour: { awakeMc: 120, suspendedMc: 4, stoppedMc: 2 },
    environmentId: null,
    createdBy: null,
    wakePayer: null,
    keptBy: null,
    restingSince: null,
    destroyAfterRestingMinutes: null,
    destroyAt: null,
    createdByTaskId: null,
    createdByAgentName: null,
    createdByTaskTitle: null,
    keptAt: null,
    operation: null,
    regionLabel: null,
    withdrawalEndsAt: null,
    ...overrides,
  };
}
