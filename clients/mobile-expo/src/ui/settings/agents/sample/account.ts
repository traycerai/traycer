import type { RequestContextProvider } from "@traycer-clients/shared/auth/request-context-provider";
import type { AuthService } from "@/lib/auth/auth-service";
import { sampleUserId } from "../../../../live/sample/records";
import { authService } from "../../../auth/session";
import { sampleCloudUrl, sampleTransport } from "./cloud";
import { sampleAuth, sampleContext } from "./person";
import { sampleRecords } from "./records";

const context = sampleContext();
const era = { identity: sampleUserId, credentialGeneration: 0 };
const chosen = {
  identityGeneration: 0,
  accountGeneration: 0,
  sessionFamily: null,
  userId: sampleUserId,
};
const never = { dispose: () => undefined };
const unheard = () => () => undefined;

/** One sign-in that never moves, so none of its listeners is ever told. */
const contexts: RequestContextProvider = {
  current: () => context,
  getCredentialGeneration: () => era.credentialGeneration,
  onChange: unheard,
  onBearerRotated: unheard,
  onSessionVerified: unheard,
  onCloudVerdictChanged: unheard,
  onBearerRenewalDelayed: unheard,
};

const answers: Partial<AuthService> = {
  startWithMainSession: () => Promise.resolve(),
  dispose: () => undefined,
  getRequestContextProvider: () => contexts,
  getStatus: () => "signed-in",
  currentAuthEra: () => era,
  getCredentialGeneration: () => era.credentialGeneration,
  getIdentityGeneration: () => chosen.identityGeneration,
  getAccountGeneration: () => chosen.accountGeneration,
  isIdentityCurrent: (generation) => generation === chosen.identityGeneration,
  isProjectingVerdictFor: () => false,
  chosenSignIn: () => chosen,
  signInCurrent: (held) => held.userId === sampleUserId,
  currentSubscriptionStatus: () => "PRO",
  getCurrentSessionSnapshot: () => {
    const { profile, contextMetadata } = sampleAuth();
    return {
      status: "signed-in",
      token: null,
      profile,
      contextMetadata,
      signedOutCause: null,
    };
  },
  onSessionSnapshotChange: () => never,
  onCloudAuthorizationRevoked: () => never,
  onChange: () => never,
  onErrorChange: () => never,
  environmentCloud: () => ({
    authnBaseUrl: sampleCloudUrl,
    bearer: { kind: "cloud", getBearerToken: () => "sample" },
    transport: sampleTransport,
    onOriginSignIn: () => true,
  }),
  fetchRegisteredHosts: async () => ({
    hosts: [...sampleRecords().world.hosts],
  }),
  listEnvironments: async () => ({
    kind: "ok",
    list: { environments: [...sampleRecords().world.environments] },
  }),
  listEnvironmentInvitations: async () => ({ invitations: [] }),
  listSandboxes: async () => ({
    kind: "network-error",
    detail: "The sample has no list of sandboxes.",
  }),
  async readProfileRecords(environmentId) {
    const held = sampleRecords().environments.get(environmentId);
    if (held === undefined) return { kind: "failed" };
    return {
      kind: "ok",
      list: {
        profileSyncEnabled: true,
        providers: Object.entries(held.accounts).map(
          ([providerId, profiles]) => ({ providerId, profiles }),
        ),
        removedProfiles: [],
        providerKeys: [],
        accountAliases: [],
      },
    };
  },
};

/**
 * The sample's sign-in service. It never reads the app's own: whatever the
 * sample has no answer for is refused here, before anything is sent.
 */
export const sampleAuthService: AuthService = new Proxy(authService, {
  get(_, name) {
    const answer: unknown = Reflect.get(answers, name);
    if (answer !== undefined || typeof name === "symbol" || name === "then")
      return answer;
    return () => {
      throw new Error("The sample has no account to ask.");
    };
  },
});
