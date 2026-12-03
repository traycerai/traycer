/**
 * Typed fakes for CLI task placement and sandbox tests. No live cloud,
 * credentials, or transport.
 */
import type { TraycerTeamSubscription } from "@traycer/protocol/auth";
import type { HostListItem } from "@traycer/protocol/host/host-status";
import type { EnvironmentCloud } from "../../../../shared/environment/environment-cloud";
import {
  AUTHENTICATED_USER_FIXTURE_ID,
  createAuthenticatedUserFixture,
} from "../../../../shared/test-fixtures/authenticated-user";
import type { TaskCloud } from "../task-placement";

const FIXTURE_AT = new Date("2024-01-01T00:00:00Z");

export const TASK_CLOUD_EMAIL = "ada@example.test";

/** Selection that is offered on sandboxes and skips the Traycer models read. */
export const SANDBOX_SELECTION = {
  harnessId: "codex",
  model: "some-model",
};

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
    () => true,
    async (_refused, _signal, _stillNeeded) => "not-own",
    () => undefined,
  );
}

export function taskCloudWithState(
  email: string | null,
  bearer: TaskCloud["bearer"],
  synchronize: TaskCloud["synchronize"],
  accountPresent: TaskCloud["accountPresent"],
  refreshSignIn: TaskCloud["refreshSignIn"],
  bindLease: TaskCloud["bindLease"],
): TaskCloud {
  const user = createAuthenticatedUserFixture({});
  return {
    authnBaseUrl: "https://authn.test",
    user: {
      ...user,
      user: { ...user.user, email },
      teamSubscriptions: [acmeTeamSubscription()],
    },
    environment: unusedEnvironmentCloud(),
    bearer,
    bearerState: () => ({ kind: "valid", token: bearer() }),
    synchronize,
    accountPresent,
    accountStable: () => true,
    bindLease,
    refreshSignIn,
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
    publicKey: `pk-${hostId}`,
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
