import { validateAuthTokenIdentityAccessOnceAbortable } from "@traycer-clients/shared/auth/auth-validation";
import {
  claimCreditOfferViaHttp,
  listCreditOffersViaHttp,
  type ClaimCreditOfferFetchResult,
} from "@traycer-clients/shared/auth/credit-offers";
import {
  listUserSessionsViaHttp,
  requestStepUpChallengeViaHttp,
  revokeAllSessionsViaHttp,
  revokeUserSessionViaHttp,
  verifyStepUpChallengeViaHttp,
  type RevokeAllSessionsFetchResult,
  type RevokeUserSessionFetchResult,
  type StepUpChallengeFetchResult,
  type StepUpVerifyFetchResult,
} from "@traycer-clients/shared/auth/devices-sessions-fetcher";
import {
  fetchEnvironmentTransport,
  type EnvironmentCloud,
} from "@traycer-clients/shared/environment/environment-cloud";
import {
  SANDBOX_VERB_FETCH_TIMEOUT_MS,
  listSandboxesViaHttp,
  runSandboxVerbViaHttp,
  type SandboxLifecycleVerbFetchResult,
  type SandboxListFetchResult,
} from "@traycer-clients/shared/host-client/sandbox-control";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { UserSessionListItem } from "@traycer/protocol/auth/devices-sessions";
import type { CreditOffer } from "@traycer/protocol/auth/credit-offers";
import { environment } from "../auth/environment";
import { iapProxyToken, readIapKey } from "../../native/iap";

export class ServerUnavailableError extends Error {
  constructor() {
    super("This isn’t available in this build.");
    this.name = "ServerUnavailableError";
  }
}

/**
 * The signed-in account's calls to the account service. Every settings page
 * that reads or writes the account or a cloud environment goes through this
 * one object, so all of them end with the same sign-in.
 */
export interface AccountReads {
  readonly authnBaseUrl: string;
  /** The task and sandbox service, for the shared `*ViaHttp` calls. */
  readonly server: {
    readonly baseUrl: string;
    /**
     * The token a proxied deployment wants beside the person's sign-in, or null
     * where none is needed. Rejects with `ServerUnavailableError` in a build
     * that cannot mint one.
     */
    readonly proxyToken: () => Promise<string | null>;
  };
  /** The web app this account belongs to, for pages that open in a browser. */
  readonly platformUrl: string;
  /** The person's sign-in, or null once they have signed out. */
  readonly bearer: () => string | null;
  /** For the shared `@traycer-clients/shared/environment/*` calls. */
  readonly cloud: EnvironmentCloud;
  readonly signal: AbortSignal;
  readonly sessions: () => Promise<readonly UserSessionListItem[]>;
  readonly user: () => Promise<AuthenticatedUser>;
  readonly offers: () => Promise<readonly CreditOffer[]>;
  readonly claimOffer: (
    campaignId: string,
  ) => Promise<ClaimCreditOfferFetchResult>;
  /** `stepUpToken` is the short-lived one a verified email code returned. */
  readonly revokeSession: (
    familyId: string,
    stepUpToken: string | null,
  ) => Promise<RevokeUserSessionFetchResult>;
  readonly revokeAllSessions: (
    stepUpToken: string | null,
  ) => Promise<RevokeAllSessionsFetchResult>;
  readonly requestStepUp: () => Promise<StepUpChallengeFetchResult>;
  readonly verifyStepUp: (code: string) => Promise<StepUpVerifyFetchResult>;
  readonly sandboxes: () => Promise<SandboxListFetchResult>;
  /** `force` stops a sandbox that is in use, ending its work. */
  readonly stopSandbox: (
    sandboxId: string,
    force: boolean,
  ) => Promise<SandboxLifecycleVerbFetchResult>;
}

const signedOut = { kind: "unauthorized" } as const;

/** `getToken` is asked again for every request, since a sign-in is renewed. */
export function createAccountReads(
  authnBaseUrl: string,
  getToken: () => string | null,
  signal: AbortSignal,
): AccountReads {
  const server: AccountReads["server"] = {
    baseUrl: environment.serverBaseUrl,
    proxyToken: () =>
      readIapKey === null
        ? Promise.reject(new ServerUnavailableError())
        : iapProxyToken(),
  };
  const bearer = () => (signal.aborted ? null : getToken());
  /** One request on the current sign-in, refused unsent once it has ended. */
  async function withToken<Answer>(
    send: (token: string) => Promise<Answer>,
  ): Promise<Answer | typeof signedOut> {
    const token = bearer();
    return token === null ? signedOut : send(token);
  }
  return {
    authnBaseUrl,
    server,
    platformUrl: new URL(environment.signInUrl).origin,
    bearer,
    signal,
    cloud: {
      authnBaseUrl,
      bearer: { kind: "cloud", getBearerToken: bearer },
      transport: fetchEnvironmentTransport,
      onOriginSignIn: () => !signal.aborted,
    },
    async sessions() {
      const result = await withToken((token) =>
        listUserSessionsViaHttp(authnBaseUrl, token, signal),
      );
      if (result.kind !== "ok" || signal.aborted)
        throw new Error("Couldn't load sessions.");
      return result.response.sessions;
    },
    async user() {
      const result = await withToken((token) =>
        validateAuthTokenIdentityAccessOnceAbortable({
          authnBaseUrl,
          token,
          signal,
        }),
      );
      if (result.kind !== "valid" || signal.aborted)
        throw new Error("Couldn't load account.");
      return result.user;
    },
    async offers() {
      const result = await withToken((token) =>
        listCreditOffersViaHttp(authnBaseUrl, token, signal),
      );
      if (result.kind !== "ok" || signal.aborted)
        throw new Error("Couldn't load credit offers.");
      return result.offers;
    },
    claimOffer: (campaignId) =>
      withToken((token) =>
        claimCreditOfferViaHttp(authnBaseUrl, token, campaignId),
      ),
    revokeSession: (familyId, stepUpToken) =>
      withToken((token) =>
        revokeUserSessionViaHttp(authnBaseUrl, stepUpToken ?? token, familyId),
      ),
    revokeAllSessions: (stepUpToken) =>
      withToken((token) =>
        revokeAllSessionsViaHttp(authnBaseUrl, stepUpToken ?? token),
      ),
    requestStepUp: () =>
      withToken((token) => requestStepUpChallengeViaHttp(authnBaseUrl, token)),
    verifyStepUp: (code) =>
      withToken((token) =>
        verifyStepUpChallengeViaHttp(authnBaseUrl, token, code),
      ),
    async sandboxes() {
      const proxy = await server.proxyToken();
      return withToken((token) =>
        listSandboxesViaHttp(server.baseUrl, token, proxy),
      );
    },
    // The disk's save after a stop is recorded can take minutes, so the answer
    // comes once the stop is recorded.
    async stopSandbox(sandboxId, force) {
      const proxy = await server.proxyToken();
      return withToken((token) =>
        runSandboxVerbViaHttp(
          server.baseUrl,
          token,
          proxy,
          sandboxId,
          "stop",
          null,
          force ? 30_000 : SANDBOX_VERB_FETCH_TIMEOUT_MS,
          undefined,
          true,
          force,
        ),
      );
    },
  };
}
