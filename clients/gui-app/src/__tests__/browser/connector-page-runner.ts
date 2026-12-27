import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { credentialsIdentityFromAuthenticatedUser } from "@traycer-clients/shared/auth/auth-validation";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type {
  EnvironmentTransport,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import type { HostListFetchResult } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createFakeEnvironmentCloudTransport } from "../../../__tests__/create-fake-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

const FIXTURE_AT = new Date("2024-01-01T00:00:00Z");
const USER = createAuthenticatedUserFixture({
  teamSubscriptions: [
    {
      id: "sub-team-a",
      userID: null,
      orgID: "team-a",
      teamID: "team-a",
      customerId: "cus-team-a",
      createdAt: FIXTURE_AT,
      updatedAt: FIXTURE_AT,
      subscriptionExpiry: null,
      trialEndsAt: null,
      subscriptionStatus: "PRO",
      hasPaymentMethod: true,
      isInTrial: false,
      rechargeRateSeconds: 3600,
      totalPlanCredits: 0,
      hasActiveBundle: false,
      bundleSummary: {
        bundleTotal: 0,
        bundleConsumed: 0,
        bundleRemaining: 0,
      },
      team: {
        id: "team-a",
        slug: "handle-a",
        avatarUrl: null,
        privacyMode: false,
        createdAt: FIXTURE_AT,
        updatedAt: FIXTURE_AT,
      },
    },
  ],
});

function base64url(value: object): string {
  return btoa(JSON.stringify(value))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** A session token that names a family, as a real one does. Nothing checks its signature. */
const TOKEN = [
  base64url({ alg: "RS256", typ: "JWT" }),
  base64url({ familyId: "fixture-family", iat: 1 }),
  "signature",
].join(".");

type AnswerRequest = (
  request: EnvironmentTransportRequest,
) => EnvironmentTransportAnswer | null | Promise<EnvironmentTransportAnswer>;

/** A signed-in runner whose servers are the page's own answers. */
export class ConnectorPageRunner extends MockRunnerHost {
  override readonly environmentTransport: EnvironmentTransport;
  private readonly answerBots: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult>;
  private readonly environments: readonly EnvironmentDescriptorV11[];

  constructor(options: {
    /** The person's environments, as the app's own list names them. */
    readonly localHost: LocalHostSnapshot | null;
    readonly environments: readonly EnvironmentDescriptorV11[];
    readonly onRequest: AnswerRequest;
    readonly answerBots: (
      request: BotConnectorSettingsRequest,
    ) => Promise<BotConnectorSettingsResult>;
  }) {
    super({
      signInUrl: "http://127.0.0.1:9/sign-in",
      authnBaseUrl: "http://127.0.0.1:9",
      localHost: options.localHost,
      hosts: [],
      workspaceFolderPickerPaths: undefined,
      hasLocalHost: undefined,
      traycerCli: undefined,
    });
    this.environmentTransport = createFakeEnvironmentCloudTransport({
      environments: () => [],
      onRequest: options.onRequest,
    });
    this.answerBots = options.answerBots;
    this.environments = options.environments;
  }

  override botConnectorSettings(
    _bearerToken: string,
    request: BotConnectorSettingsRequest,
  ): Promise<BotConnectorSettingsResult> {
    return this.answerBots(request);
  }

  override listEnvironments(
    _token: string,
  ): Promise<EnvironmentDirectoryResult> {
    return Promise.resolve({
      kind: "ok",
      list: { environments: [...this.environments] },
    });
  }

  override listRegisteredHosts(
    _bearerToken: string,
  ): Promise<HostListFetchResult> {
    return Promise.resolve({ kind: "ok", response: { hosts: [] } });
  }

  override validateAuthTokenIdentity(
    _token: string,
  ): Promise<AuthIdentityValidationResult> {
    return Promise.resolve({ kind: "valid", user: USER });
  }

  signInFixture(): Promise<unknown> {
    const signedIn = this.tokenStore.signIn(
      { token: TOKEN, refreshToken: "fixture-refresh" },
      credentialsIdentityFromAuthenticatedUser(USER),
    );
    useAuthStore.getState().setSignedIn(
      {
        userId: USER.user.id,
        userName: "Fixture",
        email: "fixture@example.invalid",
      },
      { userId: USER.user.id, username: "Fixture" },
      [{ teamId: "team-a", slug: "handle-a", avatarUrl: null }],
    );
    return signedIn;
  }
}
