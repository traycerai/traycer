import { createRequestContext } from "@traycer/protocol/auth/request-context";
import type { AuthState } from "@/stores/auth/auth-store";
import { sampleEnvironments } from "../../../../live/sample/hosts";
import { sampleProfile, sampleUserId } from "../../../../live/sample/records";

type Setters = {
  readonly [
    K in keyof AuthState as AuthState[K] extends (...args: never[]) => void
      ? K
      : never
  ]: () => void;
};

const fixed = () => undefined;
const setters: Setters = {
  setSignInStorageLow: fixed,
  setCloudVerdictLoss: fixed,
  noteHostRefusedHeldBearer: fixed,
  setSigningIn: fixed,
  setSignedIn: fixed,
  setSubscriptionStatus: fixed,
  setUnverifiedSession: fixed,
  setSignedOut: fixed,
  setCommittedSignOutDisplay: fixed,
  noteNamedRetirement: fixed,
  setInteractiveAttemptFailed: fixed,
  noteNoStoredCredentials: fixed,
  setSignedOutUnclassified: fixed,
};

/** The sample's person, as the reference's sign-in store holds one. */
export function sampleAuth() {
  return {
    ...setters,
    status: "signed-in" as const,
    signedOutCause: null,
    profile: sampleProfile,
    contextMetadata: { userId: sampleUserId, username: sampleProfile.userName },
    shareableTeams: sampleEnvironments.flatMap(
      ({ kind, ownerId, providerHandle }) =>
        kind === "team" && providerHandle !== null
          ? [{ teamId: ownerId, slug: providerHandle, avatarUrl: null }]
          : [],
    ),
    subscriptionStatus: "PRO" as const,
  };
}

/** A sign-in no server knows. Its token opens nothing. */
export function sampleContext() {
  return createRequestContext({
    identity: {
      userId: sampleUserId,
      username: sampleProfile.userName,
      providerHandle: "sample",
    },
    bearerToken: "sample",
    origin: "renderer",
    connectionId: undefined,
    operationId: undefined,
    externalAbortSignal: undefined,
    cloudAuthorized: true,
  });
}
