/* oxlint-disable react/only-export-components -- Test harness exports helpers alongside its JSX fixtures. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import {
  Profiler,
  useState,
  type ProfilerOnRenderCallback,
  type ReactNode,
} from "react";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { Toaster, toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostEntryFixture } from "@/lib/environment/__tests__/environment-test-support";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import {
  hostRpcSchedulingPolicy,
  stampHostRpcMethod,
} from "@/lib/host-rpc-policy/host-method-policy-table";

import { StopSharingSession } from "@/components/settings/move/stop-sharing-session";
import { AddProviderProfileDialog } from "@/components/settings/panels/add-provider-profile-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  EnvironmentMovePersonalProfile,
  EnvironmentMoveStopPreviewResponseV13,
  EnvironmentMoveStopResponseV11,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  buildConnectionManifest,
  SERVES_EVERY_INSTALLED_MAJOR,
} from "@traycer/protocol/framework/capability-manifest";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";
import type {
  HostRequestOptions,
  IHostMessenger,
  RequiredHostMethodVersion,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HostMethodVersionUnsatisfiedError } from "@traycer-clients/shared/host-transport/host-messenger";
import { NO_TRANSPORT_EVIDENCE } from "@traycer-clients/shared/host-selection/transport-evidence";
import { MutableBearerLease } from "@traycer-clients/shared/auth/bearer-source";
import { TEST_CLIENT_IDENTITY } from "@traycer-clients/shared/test-fixtures/client-identity";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { RemoteHostMessenger } from "@traycer-clients/shared/host-transport/remote/remote-host-messenger";
import { RemoteSession } from "@traycer-clients/shared/host-transport/remote/remote-session";
import {
  emptyStreamRegistry,
  FakeRelayHost,
} from "@traycer-clients/shared/host-transport/remote/__tests__/fake-relay-host";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  pinProfile,
  providerState,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import type {
  ProviderLoginProfileOutcome,
  ProviderLoginTarget,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";

import { useProvidersListForClient } from "@/hooks/providers/use-providers-list-query";
import type { AuthService } from "@/lib/auth/auth-service";
import { unavailableSignInRequestAuthService } from "@/lib/auth/__tests__/provider-sign-in-request-test-support";
import { environmentMutationKeys, hostQueryKeys } from "@/lib/query-keys";

let authServiceForTest: AuthService | null = null;

export function currentAuthService(): AuthService {
  if (authServiceForTest === null) {
    throw new Error("sign-in request AuthService was not set up");
  }
  return authServiceForTest;
}

export const HOST_ID = "leave-remote-test-host";
type HostMethod = keyof HostRpcRegistry & string;
type HostVersion = { readonly major: number; readonly minor: number };
export const FOLDER = (
  profileId: string,
  label: string,
  signIn: EnvironmentMovePersonalProfile["signIn"],
): EnvironmentMovePersonalProfile => folder("codex", profileId, label, signIn);

export const folder = (
  providerId: EnvironmentMovePersonalProfile["providerId"],
  profileId: string,
  label: string,
  signIn: EnvironmentMovePersonalProfile["signIn"],
): EnvironmentMovePersonalProfile => ({
  providerId,
  profileId,
  label,
  signIn,
  shared: false,
});

export const SHARED_FOLDER = (
  profileId: string,
  label: string,
): EnvironmentMovePersonalProfile => ({
  ...FOLDER(profileId, label, "offered"),
  shared: true,
});

export const GUIDANCE =
  "Sign in to each account you want to keep using on this computer, or skip it.";
export const SKIPPED_SHARED = "Skipped. Not kept on this computer.";
export const CUT_GUIDANCE_SENTENCE = "A skipped account keeps working until";

export function guidanceParagraphs(): string[] {
  return Array.from(
    screen.getByTestId("personal-leave-accounts").querySelectorAll("p"),
  )
    .map((paragraph) => paragraph.textContent)
    .filter((text) => text.startsWith("Sign in to each account"));
}

export function stopRequests(harness: RemoteHarness): unknown[] {
  return harness.relay.unaryRequests
    .filter((request) => request.method === "environment.move.stop")
    .map((request) => request.params);
}

type ProvidersList = ResponseOfMethod<HostRpcRegistry, "providers.list">;
type StartLogin = ResponseOfMethod<HostRpcRegistry, "providers.startLogin">;
export type AwaitLogin = ResponseOfMethod<
  HostRpcRegistry,
  "providers.awaitLogin"
>;
export type HostResponse = {
  readonly result: unknown;
  readonly error: {
    readonly code: string;
    readonly message: string;
    readonly holders: unknown;
  } | null;
};

type CapturedHostRequest = {
  readonly method: HostMethod;
  readonly params: unknown;
  readonly requiredHostMethodVersion: RequiredHostMethodVersion | null;
};

export interface RemoteHarness {
  readonly client: HostClient<HostRpcRegistry>;
  readonly queryClient: QueryClient;
  readonly relay: FakeRelayHost;
  readonly session: RemoteSession<HostRpcRegistry, typeof emptyStreamRegistry>;
  readonly capturedFloorRequirements: (RequiredHostMethodVersion | null)[];
  readonly capturedFloorErrors: unknown[];
  readonly capturedFloorCalls: {
    readonly method: HostMethod;
    readonly params: unknown;
  }[];
  readonly observedHostRequests: CapturedHostRequest[];
  armFloorDowngrade(method: HostMethod, version: HostVersion): void;
  close(): void;
}

const harnesses: RemoteHarness[] = [];
export const extraQueryClients: QueryClient[] = [];

beforeEach(() => {
  authServiceForTest = unavailableSignInRequestAuthService();
});

afterEach(() => {
  cleanup();
  for (const harness of harnesses.splice(0)) harness.close();
  for (const queryClient of extraQueryClients.splice(0)) queryClient.clear();
  authServiceForTest?.dispose();
  authServiceForTest = null;
  toast.dismiss();
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetNegotiatedManifests();
});

function fullHostManifest(): Record<string, { major: number; minor: number }> {
  const manifest = buildConnectionManifest(
    hostRpcRegistry,
    SERVES_EVERY_INSTALLED_MAJOR,
  );
  return Object.fromEntries(
    Object.entries(manifest).map(([method, version]) => [
      method,
      { major: version.major, minor: version.minor },
    ]),
  );
}

const releasedFloorMethods = new Set(RELEASED_FLOOR_METHOD_NAMES);

function advertiseFullHostManifest(relay: FakeRelayHost): void {
  const manifest = fullHostManifest();
  relay.floorRpcManifest = Object.fromEntries(
    Object.entries(manifest).filter(([method]) =>
      releasedFloorMethods.has(method),
    ),
  );
  relay.optionalRpcManifest = Object.fromEntries(
    Object.entries(manifest).filter(
      ([method]) => !releasedFloorMethods.has(method),
    ),
  );
}

export function setAdvertisedMethodVersion(
  relay: FakeRelayHost,
  method: string,
  version: { readonly major: number; readonly minor: number },
): void {
  if (releasedFloorMethods.has(method)) {
    relay.floorRpcManifest = { ...relay.floorRpcManifest, [method]: version };
  } else {
    relay.optionalRpcManifest = {
      ...relay.optionalRpcManifest,
      [method]: version,
    };
  }
}

export function makeHarness(
  answer: (request: {
    readonly method: string;
    readonly params: unknown;
  }) => HostResponse,
): RemoteHarness {
  const relay = new FakeRelayHost();
  advertiseFullHostManifest(relay);
  relay.unaryResponseFor = answer;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const lease = new MutableBearerLease("test-bearer", "test-user");
  let nextRequestId = 0;
  const session = new RemoteSession({
    hostId: HOST_ID,
    showsNobodySignedIn: false,
    attachBaseUrl: "wss://relay.test/attach",
    hostStaticPublicKey: relay.hostStaticPublicKey,
    grantProvider: () =>
      Promise.resolve({
        kind: "ok" as const,
        grant: { grant: "test-grant", expiresInSeconds: 300 },
      }),
    releasedSignOn: null,
    hostToken: () => {
      try {
        return lease.getBearerToken();
      } catch {
        return null;
      }
    },
    auth: null,
    door: null,
    clock: null,
    rpcRegistry: hostRpcRegistry,
    streamRegistry: emptyStreamRegistry,
    webSocketFactory: relay.factory,
    requestId: () => `leave-${String((nextRequestId += 1))}`,
    evidence: NO_TRANSPORT_EVIDENCE,
    clientIdentity: TEST_CLIENT_IDENTITY,
    livenessProbe: null,
  });
  const remoteMessenger = new RemoteHostMessenger<
    HostRpcRegistry,
    typeof emptyStreamRegistry
  >(session);
  let armedFloorDowngrade: {
    readonly method: HostMethod;
    readonly version: HostVersion;
  } | null = null;
  const capturedFloorRequirements: (RequiredHostMethodVersion | null)[] = [];
  const capturedFloorErrors: unknown[] = [];
  const capturedFloorCalls: {
    readonly method: HostMethod;
    readonly params: unknown;
  }[] = [];
  const observedHostRequests: CapturedHostRequest[] = [];
  const applyFloorDowngrade = (
    method: HostMethod,
    params: unknown,
    options: HostRequestOptions,
  ): boolean => {
    const downgrade = armedFloorDowngrade;
    if (downgrade === null || downgrade.method !== method) return false;
    armedFloorDowngrade = null;
    capturedFloorRequirements.push(options.requiredHostMethodVersion);
    capturedFloorCalls.push({ method, params });
    setAdvertisedMethodVersion(relay, method, downgrade.version);
    relay.dropCurrentConnection();
    return true;
  };
  const messenger: IHostMessenger<HostRpcRegistry> = {
    async request<Method extends HostMethod>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
      observedHostRequests.push({
        method,
        params,
        requiredHostMethodVersion: options.requiredHostMethodVersion,
      });
      const downgraded = applyFloorDowngrade(method, params, options);
      if (downgraded) {
        await vi.waitFor(() => {
          expect(relay.openBearers).toHaveLength(2);
          expect(session.isReady()).toBe(true);
        });
      }
      try {
        return await remoteMessenger.request(method, params, options);
      } catch (error: unknown) {
        if (downgraded) capturedFloorErrors.push(error);
        throw error;
      }
    },
    async requestWithResponseTimeout<Method extends HostMethod>(
      method: Method,
      params: RequestOfMethod<HostRpcRegistry, Method>,
      responseTimeoutMs: number,
      options: HostRequestOptions,
    ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
      observedHostRequests.push({
        method,
        params,
        requiredHostMethodVersion: options.requiredHostMethodVersion,
      });
      const downgraded = applyFloorDowngrade(method, params, options);
      if (downgraded) {
        await vi.waitFor(() => {
          expect(relay.openBearers).toHaveLength(2);
          expect(session.isReady()).toBe(true);
        });
      }
      try {
        return await remoteMessenger.requestWithResponseTimeout(
          method,
          params,
          responseTimeoutMs,
          options,
        );
      } catch (error: unknown) {
        if (downgraded) capturedFloorErrors.push(error);
        throw error;
      }
    },
  };
  const entry: HostDirectoryEntry = {
    ...hostEntryFixture(HOST_ID),
    kind: "remote",
    websocketUrl: "wss://relay.test/attach",
  };
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    findHostById: (hostId) => (hostId === HOST_ID ? entry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test-bearer",
    }),
  );
  const client = spine.createRequester(entry);
  const harness: RemoteHarness = {
    client,
    queryClient,
    relay,
    session,
    capturedFloorRequirements,
    capturedFloorErrors,
    capturedFloorCalls,
    observedHostRequests,
    armFloorDowngrade(method, version) {
      armedFloorDowngrade = { method, version };
    },
    close: () => {
      session.close();
      queryClient.clear();
    },
  };
  harnesses.push(harness);
  return harness;
}

export function successful(result: unknown): HostResponse {
  return { result, error: null };
}

export function failed(code: string, message: string): HostResponse {
  return { result: null, error: { code, message, holders: undefined } };
}

export function preview(
  profiles: readonly EnvironmentMovePersonalProfile[] | null | undefined,
): EnvironmentMoveStopPreviewResponseV13 {
  const base = { managed: [], needsChoice: [] };
  return profiles === undefined
    ? base
    : { ...base, personalProfiles: profiles === null ? null : [...profiles] };
}

export function providerList(
  profiles: readonly ProviderProfile[],
): ProvidersList {
  const state = providerState({
    providerId: "codex",
    authStatus: "unauthenticated",
    profiles,
  });
  return {
    providers: [
      {
        ...state,
        cliBinaryResolved: true,
        candidates: [
          {
            kind: "bundled",
            path: "/usr/bin/codex",
            version: "1.0.0",
            available: true,
            versionPending: false,
          },
        ],
      },
    ],
    native: null,
    removedProfiles: [],
  };
}

export function cacheProvidersList(
  harness: RemoteHarness,
  profiles: readonly ProviderProfile[],
): void {
  const providerListKey = hostQueryKeys.method<
    HostRpcRegistry,
    "providers.list"
  >(HOST_ID, "providers.list", { native: null });
  harness.queryClient.setQueryDefaults(
    hostQueryKeys.methodScope(HOST_ID, "providers.list"),
    { meta: stampHostRpcMethod(undefined, "providers.list") },
  );
  harness.queryClient.setQueryData(providerListKey, providerList(profiles));
}

export function providerProfile(
  profileId: string,
  label: string,
  aliases: readonly string[],
): ProviderProfile {
  return pinProfile({
    profileId,
    label,
    kind: "managed",
    enabled: true,
    authStatus: "authenticated",
    aliases,
    personNotice: null,
    terminalOnThisComputer: false,
    otherNames: [],
  });
}

export function stopped(): EnvironmentMoveStopResponseV11 {
  return { outcome: "stopped", profileResults: null };
}

export function started(
  profileId: string,
  targetRefusal: NonNullable<StartLogin["targetRefusal"]> | null,
): StartLogin {
  return {
    url: null,
    started: true,
    profileId,
    userCode: null,
    failure: null,
    pending: null,
    pack: null,
    targetRefusal,
  };
}

export function loginAnswer(
  profileOutcome: ProviderLoginProfileOutcome | null,
): AwaitLogin {
  return {
    state: null,
    existingProfileId: null,
    codeRejected: false,
    refusal: null,
    installation: null,
    profileOutcome,
  };
}

export function staged(profileId: string): AwaitLogin {
  return loginAnswer({ kind: "staged-for-leave", profileId });
}

function PersonalListConsumer(props: {
  readonly client: HostClient<HostRpcRegistry>;
}): ReactNode {
  const list = useProvidersListForClient(props.client, {
    enabled: true,
    subscribed: true,
  });
  const names = list.data?.providers
    .flatMap((provider) => provider.profiles.map((profile) => profile.label))
    .join(", ");
  return <p data-testid="providers-list-consumer">{names ?? "Loading"}</p>;
}

function SessionView(props: {
  readonly client: HostClient<HostRpcRegistry>;
  readonly showListAfterStop: boolean;
  readonly showToaster: boolean;
}): ReactNode {
  const [open, setOpen] = useState(true);
  let afterStop: ReactNode = null;
  if (!open) {
    afterStop = props.showListAfterStop ? (
      <PersonalListConsumer client={props.client} />
    ) : (
      <p data-testid="stop-complete">stop complete</p>
    );
  }
  return (
    <>
      <StopSharingSession
        client={props.client}
        hostId={HOST_ID}
        hostName="This computer"
        open={open}
        onOpenChange={setOpen}
      />
      {afterStop}
      {props.showToaster ? <Toaster /> : null}
    </>
  );
}

export async function renderSession(
  client: HostClient<HostRpcRegistry>,
  options: {
    readonly showListAfterStop: boolean;
    readonly showToaster: boolean;
  },
  onRender: ProfilerOnRenderCallback | null,
): Promise<void> {
  const harness = harnesses.find((harness) => harness.client === client);
  if (harness === undefined) throw new Error("expected a test query client");
  harness.session.start();
  await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
  mountSession(client, harness.queryClient, options, onRender);
}

export async function renderTwoSessions(client: HostClient<HostRpcRegistry>): Promise<void> {
  const harness = harnesses.find((entry) => entry.client === client);
  if (harness === undefined) throw new Error("expected a test query client");
  harness.session.start();
  await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
  render(
    <QueryClientProvider client={harness.queryClient}>
      <>
        <div data-testid="first-sheet"><SessionView client={client} showListAfterStop={false} showToaster={false} /></div>
        <div data-testid="second-sheet"><SessionView client={client} showListAfterStop={false} showToaster={false} /></div>
        <Toaster />
      </>
    </QueryClientProvider>,
  );
}

export interface LeaveSheetCommit {
  readonly mutationStatus: string | null;
  readonly confirmDisabled: boolean;
  readonly loading: boolean;
  readonly staleProfileVisible: boolean;
}

export function recordLeaveSheetCommits(
  queryClient: QueryClient,
  commits: LeaveSheetCommit[],
): ProfilerOnRenderCallback {
  return () => {
    const stopMutation = queryClient
      .getMutationCache()
      .getAll()
      .find(
        (mutation) =>
          mutation.options.mutationKey?.[0] ===
          environmentMutationKeys.moveStop()[0],
      );
    const confirm = screen.queryByTestId("stop-sharing-confirm");
    commits.push({
      mutationStatus: stopMutation?.state.status ?? null,
      confirmDisabled: confirm === null || confirm.hasAttribute("disabled"),
      loading: screen.queryByTestId("stop-sharing-preview-loading") !== null,
      staleProfileVisible:
        screen.queryByTestId("personal-leave-codex-folder-one") !== null,
    });
  };
}

export async function redialAtAdvertisedFloor(
  harness: RemoteHarness,
  method: HostMethod,
  version: HostVersion,
): Promise<void> {
  setAdvertisedMethodVersion(harness.relay, method, version);
  harness.relay.dropCurrentConnection();
  await vi.waitFor(() => expect(harness.relay.openBearers).toHaveLength(2));
  await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
}

export function mountSession(
  client: HostClient<HostRpcRegistry>,
  queryClient: QueryClient,
  options: {
    readonly showListAfterStop: boolean;
    readonly showToaster: boolean;
  },
  onRender: ProfilerOnRenderCallback | null,
): void {
  const sessionView = (
    <SessionView
      client={client}
      showListAfterStop={options.showListAfterStop}
      showToaster={options.showToaster}
    />
  );
  render(
    <QueryClientProvider client={queryClient}>
      {onRender === null ? (
        sessionView
      ) : (
        <Profiler id="leave-session" onRender={onRender}>
          {sessionView}
        </Profiler>
      )}
    </QueryClientProvider>,
  );
}

export function mountLeaveTargetAddDialog(
  harness: RemoteHarness,
  profileId: string,
): void {
  const state = providerState({
    providerId: "codex",
    authStatus: "unauthenticated",
    profiles: [],
  });
  const target: ProviderLoginTarget = { kind: "leave-to-local", profileId };
  render(
    <QueryClientProvider client={harness.queryClient}>
      <TooltipProvider>
        <AddProviderProfileDialog
          state={state}
          client={harness.client}
          isLocalHost
          open
          target={target}
          targetResult={(result) => (
            <output data-testid="leave-target-result">
              {result.kind === "target-outcome"
                ? (result.profileOutcome?.kind ?? "null-outcome")
                : result.kind}
            </output>
          )}
          onOpenChange={() => undefined}
          onFailedAttempt={() => undefined}
          onProfileCreated={() => undefined}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

export function requestCount(relay: FakeRelayHost, method: string): number {
  return relay.unaryRequests.filter((request) => request.method === method)
    .length;
}

export async function expectFloorRefusalAfterReconnect(
  harness: RemoteHarness,
  requirement: RequiredHostMethodVersion,
): Promise<void> {
  await vi.waitFor(() => expect(harness.capturedFloorErrors).toHaveLength(1));
  await vi.waitFor(() => expect(harness.session.isReady()).toBe(true));
  expect(harness.capturedFloorErrors[0]).toBeInstanceOf(
    HostMethodVersionUnsatisfiedError,
  );
  expect(harness.relay.openBearers).toHaveLength(2);
  expect(harness.capturedFloorRequirements).toEqual([requirement]);
  expect(harness.relay.errors).toEqual([]);
}
