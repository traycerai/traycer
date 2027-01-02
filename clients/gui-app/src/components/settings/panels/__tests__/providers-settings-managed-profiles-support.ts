import {
  type StartLoginVariables,
  type StartLoginOptions,
  type AwaitLoginVariables,
  type AwaitLoginOptions,
  type SubmitLoginCodeRequest,
  type SubmitLoginCodeVariables,
  type SubmitLoginCodeOptions,
  type RenameProfileVariables,
  type MutationSuccessOptions,
  type RemoveProfileVariables,
  type RecolorProfileVariables,
  providerMocks,
  hostScopeMocks,
  providerState,
  profile,
} from "./providers-settings-panel-fixture";
import {
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";

export function submitLoginCodeRequestMatches(
  actual: SubmitLoginCodeRequest,
  expected: SubmitLoginCodeRequest,
): boolean {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index]) &&
    actual.providerId === expected.providerId &&
    actual.profileId === expected.profileId &&
    actual.code === expected.code
  );
}

export function firstStartLoginCall(): readonly [
  StartLoginVariables,
  StartLoginOptions,
] {
  const call = providerMocks.startLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected start login call.");
  return call;
}

export function firstAwaitLoginCall(): readonly [
  AwaitLoginVariables,
  AwaitLoginOptions,
] {
  const call = providerMocks.awaitLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected await login call.");
  return call;
}

export function useLocalHostRequester(): void {
  const { client } = buildEnvironmentClient({ hostId: "local", handlers: {} });
  providerMocks.liveClient = client;
  hostScopeMocks.client = { getActiveHostId: () => "local" };
  recordNegotiatedHostManifest("local", {
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 4 },
  });
}

export function firstSubmitLoginCodeCall(): readonly [
  SubmitLoginCodeVariables,
  SubmitLoginCodeOptions,
] {
  const call = providerMocks.submitLoginCodeMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected submit login code call.");
  return call;
}

/** An oauth-only codex with the ambient row plus one managed "Work" profile,
 *  so a test can hand it a different `managed-1` before and after a sign-in
 *  and drive the reauth panel's changed-account branch. */
export function codexWithManaged(managed: ProviderProfile): ProviderCliState {
  return {
    ...providerState({
      providerId: "codex",
      selected: { kind: "bundled" },
      candidates: [
        {
          kind: "bundled",
          path: "/opt/traycer/bin/codex",
          version: "1.0.0",
          available: true,
          versionPending: false,
        },
      ],
      envOverrides: [],
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: "ambient@example.test",
          tier: null,
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
        managed,
      ],
    }),
    loginCapability: {
      oauthArgs: ["auth", "login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
  };
}

/** `managed-1` as a given account. The pre-sign-in address is the signed-OUT
 *  row (that is the state the row is in when its "Sign in" button shows); any
 *  other address is the authenticated result of a sign-in. */
export function workProfileSignedInAs(email: string): ProviderProfile {
  return profile({
    profileId: "managed-1",
    kind: "managed",
    label: "Work",
    email,
    tier: "Pro",
    authStatus:
      email === "work@example.test" ? "unauthenticated" : "authenticated",
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  });
}

/**
 * An `awaitLogin` response for the ambient row taken while the host's auth
 * probe is still in flight: the login runner evicts the ambient auth-cache
 * entry when the login child closes, so the row can read non-definitive with
 * `authPending` set even though the sign-in landed. The flow must treat this
 * as unsettled, never as a failed sign-in.
 */
export function pendingAmbientAwaitResponse(): unknown {
  return {
    codeRejected: false,
    signInRecordingEnded: null,
    existingProfileId: null,
    state: {
      authPending: true,
      auth: {
        status: "unknown",
        badgeText: null,
        label: null,
        detail: null,
      },
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: null,
          tier: null,
          authStatus: "unknown",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    },
  };
}

export function firstRenameProfileCall(): readonly [
  RenameProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.renameProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected rename profile call.");
  return call;
}

export function firstRecolorProfileCall(): readonly [
  RecolorProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.recolorProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected recolor profile call.");
  return call;
}

export function firstRemoveProfileCall(): readonly [
  RemoveProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.removeProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected remove profile call.");
  return call;
}
