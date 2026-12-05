const clientMock = vi.hoisted(
  (): { current: HostClient<HostRpcRegistry> | null } => ({ current: null }),
);
export { clientMock };
let authServiceForTest: AuthService | null = null;

function currentAuthService(): AuthService {
  if (authServiceForTest === null) {
    throw new Error("sign-in request AuthService was not set up");
  }
  return authServiceForTest;
}

vi.mock("@/lib/host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: currentAuthService,
  };
});
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...actual,
    useHostClient: () => clientMock.current,
    useAuthService: currentAuthService,
  };
});
vi.mock("@/lib/providers/provider-ambient-auth", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/lib/providers/provider-ambient-auth")
    >();
  return { ...actual, AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS: 20 };
});
vi.mock("@/lib/links/open-link", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/links/open-link")>();
  return { ...actual, useOpenLink: () => () => Promise.resolve() };
});

import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { AuthService } from "@/lib/auth/auth-service";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  ProviderLoginProfileOutcome,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { ProviderMutationCliStateV21 } from "@traycer/protocol/host/provider-schemas";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  render,
} from "@testing-library/react";
import { afterEach, beforeEach, vi } from "vitest";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { ProfileEditDialog } from "@/components/settings/panels/provider-profile-edit-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys";
import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import { useProviderProfileAddFlowStore } from "@/stores/settings/provider-profile-add-flow-store";
import { signInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import {
  installSignInRequestFetchHarness,
  SIGN_IN_REQUEST_FIXTURE,
  type SignInRequestFetchHarness,
} from "@traycer-clients/shared/test-fixtures/provider-sign-in-request-test-support";

export const HOST_ID = "host-sign-in-again";
export const PROFILE_ID = "work";
export const PROFILE_LABEL = "Work";
export const SIGN_IN_AGAIN = "Sign in again";
export const SIGN_IN_TO_LABEL = `Sign in to ${PROFILE_LABEL}`;
export const DIFFERENT_ACCOUNT = `That sign-in is a different account. ${PROFILE_LABEL} was not changed.`;
export const UNPROVEN =
  "This sign-in can't be matched to the account this profile uses.";
export const NOT_CHANGED = `${PROFILE_LABEL} was not changed.`;
export const DUPLICATE_REASON = `${PROFILE_LABEL} already uses this account and organization. Sign in again and choose a different organization.`;
export const DID_NOT_FINISH = "Sign-in did not finish. Try again.";
export const ADD_AS_NEW = "Add as a new profile";
export const SWITCH_ACCOUNT = "Switch account";
export const BROWSER_WAIT = "Approve sign-in in your browser";

type Offers = true | false | "absent";
type ListResponse = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type StartResponse = ResponseOfMethod<HostRpcRegistry, "providers.startLogin">;
type AwaitResponse = ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">;

export interface RecordedCall {
  readonly method: string;
  readonly params: unknown;
}

function ProvidersListObserver({
  client,
}: {
  readonly client: HostClient<HostRpcRegistry>;
}) {
  useProvidersListForClient(client, { enabled: true, subscribed: true });
  return null;
}

let activeSignInFetch: SignInRequestFetchHarness | null = null;

beforeEach(() => {
  activeSignInFetch = installSignInRequestFetchHarness();
  authServiceForTest = signInRequestAuthService(activeSignInFetch.client);
});

let releaseHeldAwait: ((value: AwaitResponse) => void) | null = null;

export const REAUTH_DEFAULTS = {
  echoedSignedIn: false,
  ownership: false,
  awaitAnswers: [],
  listFailuresAfterAwait: 0,
  listAfterAwait: undefined,
} satisfies {
  readonly echoedSignedIn: boolean;
  readonly ownership: boolean;
  readonly awaitAnswers: readonly (AwaitResponse | Promise<AwaitResponse>)[];
  /** How many `providers.list` reads after the first await throw. */
  readonly listFailuresAfterAwait: number;
  /** The list every read after the first await answers with; the rows before it when absent. */
  readonly listAfterAwait: ListResponse | undefined;
};

afterEach(() => {
  releaseHeldAwait?.(nothingChanged(null));
  releaseHeldAwait = null;
  cleanup();
  activeSignInFetch?.restore();
  activeSignInFetch = null;
  authServiceForTest?.dispose();
  authServiceForTest = null;
  clientMock.current = null;
  useProviderProfileAddFlowStore.getState().close();
  resetNegotiatedManifests();
  vi.restoreAllMocks();
});

export function workProfile(): ProviderProfile {
  return { ...profile(PROFILE_ID, "managed"), label: PROFILE_LABEL };
}

export function listBody(offers: Offers): ListResponse {
  const body: ListResponse = {
    providers: [provider("claude-code", [workProfile()])],
    native: null,
  };
  if (offers === "absent") return body;
  return {
    ...body,
    offersSignIns: offers,
    ...(offers
      ? { profileRecordsEnvironmentId: SIGN_IN_REQUEST_FIXTURE.environmentId }
      : {}),
  };
}

function startedBody(): StartResponse {
  return {
    url: "https://example.test/sign-in",
    started: true,
    profileId: PROFILE_ID,
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    targetRefusal: null,
  };
}

export function nothingChanged(
  outcome: ProviderLoginProfileOutcome | null,
): AwaitResponse {
  return {
    state: null,
    existingProfileId: null,
    codeRejected: false,
    refusal: null,
    installation: null,
    profileOutcome: outcome,
    ...(outcome?.kind === "signed-in" || outcome?.kind === "already-signed-in"
      ? { profileOutcomeEnvironmentId: SIGN_IN_REQUEST_FIXTURE.environmentId }
      : {}),
  };
}

export function asksToRecordSignIn(): AwaitResponse {
  return {
    ...nothingChanged(null),
    signInRequest: SIGN_IN_REQUEST_FIXTURE,
  };
}

function signedInAwait(
  outcome: ProviderLoginProfileOutcome | null,
): AwaitResponse {
  const row = workProfile();
  const state: ProviderMutationCliStateV21 = {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [row],
  };
  return {
    ...nothingChanged(outcome),
    state,
    existingProfileId: PROFILE_ID,
  };
}

export function methodCount(calls: readonly RecordedCall[], method: string): number {
  return calls.filter((call) => call.method === method).length;
}

export function renderReauth(input: {
  readonly offers: Offers;
  readonly outcome: ProviderLoginProfileOutcome | null;
  readonly holdAwait: boolean;
  readonly echoedSignedIn: boolean;
  readonly ownership: boolean;
  readonly awaitAnswers: readonly (AwaitResponse | Promise<AwaitResponse>)[];
  readonly listFailuresAfterAwait: number;
  readonly listAfterAwait: ListResponse | undefined;
}) {
  let awaitStarted = false;
  let listsAfterAwait = 0;
  const calls: RecordedCall[] = [];
  let awaitAnswerIndex = 0;
  const { client, messenger } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "providers.list": (params) => {
        calls.push({ method: "providers.list", params });
        if (!awaitStarted) return listBody(input.offers);
        listsAfterAwait += 1;
        if (listsAfterAwait <= input.listFailuresAfterAwait) {
          throw new Error("providers.list failed");
        }
        return input.listAfterAwait ?? listBody(input.offers);
      },
      "providers.startLogin": (params) => {
        calls.push({ method: "providers.startLogin", params });
        return startedBody();
      },
      "providers.awaitLogin": (params) => {
        calls.push({ method: "providers.awaitLogin", params });
        awaitStarted = true;
        if (awaitAnswerIndex < input.awaitAnswers.length) {
          const scriptedAnswer = input.awaitAnswers[awaitAnswerIndex];
          awaitAnswerIndex += 1;
          return scriptedAnswer;
        }
        awaitAnswerIndex += 1;
        if (input.holdAwait) {
          return new Promise((resolve) => {
            releaseHeldAwait = resolve;
          });
        }
        return input.echoedSignedIn
          ? signedInAwait(input.outcome)
          : nothingChanged(input.outcome);
      },
      "providers.cancelLogin": (params) => {
        calls.push({ method: "providers.cancelLogin", params });
        return { cancelled: true };
      },
    },
  });
  clientMock.current = client;
  if (input.ownership) {
    recordNegotiatedHostManifest(HOST_ID, {
      "providers.startLogin": { major: 1, minor: 4 },
      "providers.cancelLogin": { major: 1, minor: 2 },
    });
  } else {
    recordNegotiatedHostManifest(HOST_ID, {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
      "providers.cancelLogin": { major: 1, minor: 2 },
    });
  }
  const signInFetch = activeSignInFetch;
  if (signInFetch === null)
    throw new Error("sign-in request fetch harness is missing");
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  queryClient.setQueryData(
    hostQueryKeys.method<HostRpcRegistry, "providers.list">(
      HOST_ID,
      "providers.list",
      { native: null },
    ),
    listBody(input.offers),
  );
  const onOpenChange = vi.fn<(open: boolean) => void>();
  const selected = vi.fn<(profileId: string | null) => void>();
  const row = workProfile();
  const element = (open: boolean) => (
    <QueryClientProvider client={queryClient}>
      <ProvidersListObserver client={client} />
      <TooltipProvider>
        <ProfileEditDialog
          state={provider("claude-code", [row])}
          profile={row}
          profiles={[row]}
          canOauth
          oauthUnavailableHint={null}
          startInReauth
          isLocalHost
          open={open}
          onOpenChange={onOpenChange}
          remainingProfilesAfterRemoval={[]}
          onSelectedProfileIdChange={selected}
          profileEnablementAvailable
          profileEnablementPending={() => false}
          onSetProfileEnabled={() => undefined}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(element(true));
  return {
    onOpenChange,
    selected,
    calls,
    messenger,
    listsAfterAwait: () => listsAfterAwait,
    cancelCount: () => methodCount(calls, "providers.cancelLogin"),
    signInFetch,
    closeDialog: () => {
      view.rerender(element(false));
    },
  };
}
