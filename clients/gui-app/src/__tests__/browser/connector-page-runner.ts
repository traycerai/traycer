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
import type { EnvironmentListResponse } from "@traycer/protocol/host/environment/contracts";
import type {
  BotConnectorSettingsRequest,
  BotConnectorSettingsResult,
} from "@traycer-clients/shared/host-client/bot-connector-settings";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createFakeEnvironmentCloudTransport } from "../../../__tests__/create-fake-runner-host";
import { useAuthStore } from "@/stores/auth/auth-store";

const USER = createAuthenticatedUserFixture(undefined);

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
  private readonly environments: EnvironmentListResponse["environments"];
  private readonly answerBots: (
    request: BotConnectorSettingsRequest,
  ) => Promise<BotConnectorSettingsResult>;

  constructor(options: {
    /** The person's environments, as the app's own list names them. */
    readonly environments: EnvironmentListResponse["environments"];
    readonly localHost: LocalHostSnapshot | null;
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
      list: { environments: this.environments },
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
      [],
    );
    return signedIn;
  }
}
