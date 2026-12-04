/**
 * The faked host and the helpers shared by the Memory act's test files: the
 * real tour over a `MockHostMessenger` with a recorded negotiated manifest.
 * The `vi.mock` calls stay in each test file, which hoists its own.
 */
import { expect, vi, type MockInstance } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

import type { ReactNode } from "react";
import {
  MutationCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { LazyMotion, MotionGlobalConfig, domMax } from "motion/react";
import {
  MockRunnerHost,
  MockTraycerCli,
} from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type {
  HostListFetchResult,
  RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxListFetchResult } from "@traycer-clients/shared/host-client/sandbox-control";
import type { EnvironmentDirectoryResult } from "@traycer-clients/shared/host-client/environment-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { AuthIdentityValidationResult } from "@traycer-clients/shared/auth/auth-validation-types";
import type { AuthenticatedUser } from "@traycer/protocol/auth";
import type { IHostStreamClient } from "@traycer-clients/shared/host-transport/host-stream-client";
import type { IStreamSession } from "@traycer/protocol/host-transport/stream-session";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import { epicGetChatRunSettingsV41 } from "@traycer/protocol/host/epic/contracts";
import { environmentStatusResponseSchemaV13 } from "@traycer/protocol/host/environment-schemas";
import {
  providerState,
  type ProviderSpec,
} from "@/components/onboarding/__tests__/onboarding-memory-act-provider-state";
import { abandonedSaveError } from "@/lib/environment/__tests__/settings-save-failure-fixtures";
import { DirectoryProbe } from "@/components/onboarding/__tests__/onboarding-memory-act-directory-probe";
import { TourSlot } from "@/components/onboarding/__tests__/onboarding-memory-act-tour-slot";
import { SettingsPanelSlot } from "@/components/onboarding/__tests__/onboarding-memory-act-settings-panel";
import { RequestContext } from "@/components/onboarding/__tests__/onboarding-memory-act-request-context";
import { OnboardingMemoryActAuthServiceProbe } from "@/components/onboarding/__tests__/onboarding-memory-act-auth-service-probe";
import { AGENT_MEMORIES } from "@/components/settings/panels/agent-memories.definitions";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { AuthService } from "@/lib/auth/auth-service";
import {
  HostRuntimeProvider,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { StreamRuntimeContext } from "@/lib/host/stream-runtime-context";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { WindowsBridgeContext } from "@/providers/windows-bridge-context";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";

export const HOST_ID = "memory-act-host";
const otherHost = remoteEntry("memory-act-other-host", null);
/** A second machine, which the host picker offers as a remote host. */
export const OTHER_HOST = {
  ...otherHost,
  version: "2.0.0",
  remoteStatus: { ...otherHost.remoteStatus, appVersion: "2.0.0" },
};
export const ENVIRONMENT_ID = "env-personal";

type SetAnswer = "applied" | "saved" | "queued" | "fail";
interface Receipt {
  readonly uploadId: string;
  readonly environmentId: string;
  /** The configuration revision the edit was saved as. */
  readonly revision: number;
}
interface Deferred {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

interface MutationCapture {
  readonly mutationKey: ReadonlyArray<unknown> | undefined;
  readonly variables: unknown;
}

interface HeldAgentMemoriesMutation {
  readonly gate: Deferred;
  readonly started: Deferred;
  capture: MutationCapture | null;
}

/** What the faked host holds and answers. Reset for every test. */
interface World {
  memoriesOn: boolean;
  /** A write the configuration saved that this host has not received: its revision. */
  undelivered: number | null;
  /**
   * After this many `providers.setNativeMemory` calls, the next
   * `config.agentMemories.get` answers as it stands and the host is then
   * rebound to another configuration where Traycer memories are off.
   */
  rebindAfterNativeWrites: number | null;
  /** What overtakes that read: the host rebinds, or the setting is turned off. */
  overtakenBy: "rebind" | "overturn";
  /** Holds `providers.list` open until resolved. */
  providersGate: Deferred | null;
  /** `providers.list` fails. */
  providersFail: boolean;
  /** Holds `config.agentMemories.get` open until resolved. */
  getGate: Deferred | null;
  nativeWrites: number;
  /** The revision this host has read the configuration at; `get` answers it. */
  revision: number;
  /** The configuration the host serves; a rebound host answers with another. */
  environmentId: string;
  providers: ProviderSpec[];
  /** Answers to `config.agentMemories.set` in order; the last one repeats. */
  setAnswers: SetAnswer[];
  /** Per harness id: how many more `providers.setNativeMemory` calls fail. */
  nativeFailures: Map<string, number>;
  nativeFailureKind: "refused" | "abandoned";
  /**
   * A landed `providers.setNativeMemory` changes what the next
   * `providers.list` says. Off by default: the list then stays as it was
   * first read, which is what an act holding an old list sees.
   */
  applyNativeWrites: boolean;
  accepted: Receipt[];
  refused: string[];
  /** Holds `config.agentMemories.set` open until resolved. */
  setGate: Deferred | null;
  /** Holds `providers.setNativeMemory` open until resolved. */
  nativeGate: Deferred | null;
  /** Holds `epic.getChatRunSettings`, the read behind Open task, until resolved. */
  chatSettingsGate: Deferred | null;
  sessionImport: boolean;
  /** Hosts besides the tour's own that the host picker offers. */
  otherHosts: RemoteHostDirectoryEntry[];
  /** Whose settings the host runs, as its `environment.status` answers. */
  principal: { kind: "personal" } | { kind: "team"; teamName: string };
}

export function defaultProviders(): ProviderSpec[] {
  return [
    {
      providerId: "claude-code",
      enabled: true,
      supported: true,
      nativeMemory: true,
    },
    { providerId: "codex", enabled: true, supported: true, nativeMemory: true },
  ];
}

function freshWorld(): World {
  return {
    memoriesOn: false,
    undelivered: null,
    rebindAfterNativeWrites: null,
    overtakenBy: "rebind",
    getGate: null,
    providersGate: null,
    providersFail: false,
    nativeWrites: 0,
    revision: 4,
    environmentId: ENVIRONMENT_ID,
    providers: defaultProviders(),
    setAnswers: ["applied"],
    nativeFailures: new Map(),
    nativeFailureKind: "refused",
    applyNativeWrites: false,
    chatSettingsGate: null,
    accepted: [],
    refused: [],
    setGate: null,
    nativeGate: null,
    sessionImport: true,
    otherHosts: [],
    principal: { kind: "personal" },
  };
}

export const world = freshWorld();
const messengers: MockHostMessenger<HostRpcRegistry>[] = [];
let authService: AuthService | null = null;
let heldAgentMemoriesMutation: HeldAgentMemoriesMutation | null = null;

export function deferred(): Deferred {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export function holdAgentMemoriesSetMutation(): {
  readonly started: Promise<void>;
  readonly capture: () => MutationCapture | null;
  readonly release: () => void;
} {
  if (heldAgentMemoriesMutation !== null) {
    throw new Error("an agent-memory mutation is already held");
  }
  const held: HeldAgentMemoriesMutation = {
    gate: deferred(),
    started: deferred(),
    capture: null,
  };
  heldAgentMemoriesMutation = held;
  return {
    started: held.started.promise,
    capture: () => held.capture,
    release: () => {
      held.gate.resolve();
      if (heldAgentMemoriesMutation === held) heldAgentMemoriesMutation = null;
    },
  };
}

export function fixtureAuthService(): AuthService {
  if (authService === null) {
    throw new Error("the Memory act host runtime has not mounted");
  }
  return authService;
}

function hostFailure(method: string): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "refused",
    requestId: "memory-act",
    method,
    fatalDetails: null,
  });
}

function statusAnswer() {
  return environmentStatusResponseSchemaV13.parse({
    principal: world.principal,
    reachability: "connected",
    bindingGeneration: 1,
    desiredRevision: 1,
    receivedRevision: 1,
    appliedRevision: 1,
    receiptAgeMs: 0,
    items: [],
    pendingUploads: world.refused.map((uploadId) => ({
      uploadId,
      kind: "agent_memory",
      key: "memory",
      os: "any",
      queuedAt: 1,
      receipt: "refused",
      code: null,
    })),
    setup: null,
    remoteAccess: "off",
    acceptedUploads: world.accepted.map((receipt) => ({
      uploadId: receipt.uploadId,
      kind: "agent_memory",
      key: "memory",
      os: "any",
      environmentId: receipt.environmentId,
      revision: receipt.revision,
      acceptedAt: 1,
    })),
  });
}

let setCalls = 0;
const messengerFactory: MessengerFactory<HostRpcRegistry> = ({ registry }) => {
  const messenger = new MockHostMessenger<HostRpcRegistry>({
    registry,
    requestId: () => `memory-act-${String(messengers.length)}`,
    handlers: {
      "host.status": () => ({
        ready: true,
        hostVersion: "2.0.0",
        protocolVersion: { major: 1, minor: 2 },
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        busyBreakdown: null,
        updateOperation: null,
        updateTransaction: null,
        storeFormats: null,
        install: null,
        processMemory: null,
        crossHostMessaging: null,
        sessions: null,
        updatesExternallyManaged: null,
        previousExit: null,
      }),
      "providers.list": async () => {
        if (world.providersGate !== null) await world.providersGate.promise;
        if (world.providersFail) throw hostFailure("providers.list");
        return {
          providers: world.providers.map(providerState),
          native: null,
        };
      },
      "config.agentMemories.get": async () => {
        // The answer is taken when the call arrives; a held gate delays only
        // its delivery, so a late answer can be an old one.
        const answer = {
          enabled: world.memoriesOn,
          revision: world.revision,
          environmentId: world.environmentId,
        };
        if (world.getGate !== null) await world.getGate.promise;
        if (
          world.rebindAfterNativeWrites !== null &&
          world.nativeWrites >= world.rebindAfterNativeWrites
        ) {
          world.rebindAfterNativeWrites = null;
          if (world.overtakenBy === "rebind") {
            world.environmentId = "env-rebound";
            world.memoriesOn = false;
          } else overturnWrite();
        }
        return answer;
      },
      "config.agentMemories.set": async (request) => {
        const answer =
          world.setAnswers[Math.min(setCalls, world.setAnswers.length - 1)];
        setCalls += 1;
        if (world.setGate !== null) await world.setGate.promise;
        if (answer === "fail") throw hostFailure("config.agentMemories.set");
        if (answer === "queued")
          return {
            enabled: world.memoriesOn,
            state: "queued" as const,
            revision: null,
            environmentId: world.environmentId,
            uploadId: "upload-1",
          };
        if (answer === "saved") {
          world.undelivered = world.revision + 1;
          return {
            enabled: world.memoriesOn,
            state: "saved" as const,
            revision: world.undelivered,
            environmentId: world.environmentId,
            uploadId: null,
          };
        }
        world.memoriesOn = request.enabled;
        world.revision += 1;
        return {
          enabled: request.enabled,
          state: "applied" as const,
          revision: world.revision,
          environmentId: world.environmentId,
          uploadId: null,
        };
      },
      "providers.setNativeMemory": async (request) => {
        world.nativeWrites += 1;
        if (world.nativeGate !== null) await world.nativeGate.promise;
        const failures = world.nativeFailures.get(request.harnessId) ?? 0;
        if (failures > 0) {
          world.nativeFailures.set(request.harnessId, failures - 1);
          throw world.nativeFailureKind === "abandoned"
            ? abandonedSaveError("providers.setNativeMemory")
            : hostFailure("providers.setNativeMemory");
        }
        if (world.applyNativeWrites) {
          const providerId =
            request.harnessId === "claude" ? "claude-code" : request.harnessId;
          world.providers = world.providers.map((provider) =>
            provider.providerId === providerId
              ? { ...provider, nativeMemory: request.nativeMemory }
              : provider,
          );
        }
        return { nativeMemory: request.nativeMemory };
      },
      "epic.getChatRunSettings": async () => {
        if (world.chatSettingsGate !== null)
          await world.chatSettingsGate.promise;
        return epicGetChatRunSettingsV41.responseSchema.parse({
          settings: {
            harnessId: "claude",
            model: "claude-sonnet-4-20250514",
            permissionMode: "supervised",
            reasoningEffort: "high",
            serviceTier: null,
            agentMode: "epic",
            profileId: null,
          },
        });
      },
      "environment.status": () => statusAnswer(),
    },
  });
  messengers.push(messenger);
  return messenger;
};

/**
 * The configuration takes a held edit: its receipt names the revision it was
 * saved as. This host has not received that revision yet, so it still reads
 * what it did before until `deliverAcceptedWrites`.
 */
export function acceptHeldWrite(uploadId: string, environmentId: string): void {
  world.accepted.push({
    uploadId,
    environmentId,
    revision: world.revision + 1,
  });
}

/** The host receives every revision the configuration has taken, and reads Traycer memories as on. */
export function deliverAcceptedWrites(): void {
  for (const receipt of world.accepted)
    if (receipt.environmentId === world.environmentId) {
      world.revision = Math.max(world.revision, receipt.revision);
      world.memoriesOn = true;
    }
}

/** The host receives the revision a `saved` answer named, and reads Traycer memories as on. */
export function deliverSavedWrite(): void {
  if (world.undelivered === null) return;
  world.revision = world.undelivered;
  world.memoriesOn = true;
  world.undelivered = null;
}

/** A later revision turns Traycer memories off, and this host reads it. */
export function overturnWrite(): void {
  world.revision += 1;
  world.memoriesOn = false;
}

/** Every recorded call of one method, in the order the host received them. */
export function paramsOf(method: string): unknown[] {
  return hostCalls()
    .filter((call) => call.method === method)
    .map((call) => call.params);
}
export function hostCalls(): { method: string; params: unknown }[] {
  return messengers
    .flatMap((messenger) => messenger.calls)
    .filter((call) => call.method !== "host.status");
}
/** The recorded calls one host's address received, in order. */
export function callsTo(hostId: string): { method: string; params: unknown }[] {
  return messengers
    .flatMap((messenger) => messenger.calls)
    .filter((call) => call.authority.endpoint.hostId === hostId)
    .filter((call) => call.method !== "host.status");
}

export function methodsInOrder(): string[] {
  return hostCalls().map((call) => call.method);
}

const localHost = {
  hostId: HOST_ID,
  websocketUrl: "ws://127.0.0.1:9/rpc",
  version: "2.0.0",
  pid: 4547,
  systemHostName: "tanveer-mbp",
  displayName: "MacBook Pro",
  availability: "available",
} as const;

const silentSession: IStreamSession = {
  sendClientFrame: () => undefined,
  onServerFrame: () => undefined,
  onStatusChange: () => undefined,
  getNegotiatedSchemaVersion: () => null,
  hasSentOpenRequest: () => false,
  requestReconnect: () => undefined,
  close: () => undefined,
};

function streamBinding() {
  const client: IHostStreamClient<HostStreamRpcRegistry> = {
    subscribe: () => silentSession,
    subscribeWithParamsProvider: () => silentSession,
    close: () => undefined,
    isClosed: () => false,
    isReady: () => true,
    notifyBearerRotated: () => undefined,
    notifyCloudVerdictChanged: () => undefined,
    reconnectAll: () => undefined,
    getMethodSupport: () =>
      world.sessionImport ? "unknown" : ("unsupported" as const),
    subscribeMethodSupport: () => () => undefined,
    getMethodSchemaVersion: () => null,
    subscribeAvailabilityRecovered: () => () => undefined,
    getClosedReason: () => null,
    onClosed: () => () => undefined,
    instanceId: "memory-act-stream",
  };
  return { wsStreamClient: client, hostId: HOST_ID, retain: null };
}

const SIGNED_IN_AT = new Date("2026-01-01T00:00:00.000Z");
const SIGNED_IN_USER: AuthenticatedUser = {
  user: {
    id: "memory-act-user",
    name: "Person",
    providerId: "provider-1",
    providerHandle: "person",
    providerType: "GITHUB",
    email: "person@example.test",
    avatarUrl: null,
    activatedAt: SIGNED_IN_AT,
    createdAt: SIGNED_IN_AT,
    updatedAt: SIGNED_IN_AT,
    lastSeenAt: SIGNED_IN_AT,
    privacyMode: false,
    isLearningEnabled: false,
  },
  userSubscription: {
    id: "sub-1",
    userID: "memory-act-user",
    orgID: null,
    teamID: null,
    customerId: "cust-1",
    createdAt: SIGNED_IN_AT,
    updatedAt: SIGNED_IN_AT,
    subscriptionExpiry: null,
    trialEndsAt: null,
    subscriptionStatus: "FREE",
    hasPaymentMethod: null,
    isInTrial: false,
    rechargeRateSeconds: 0,
  },
  payAsYouGoUsage: { allowPayAsYouGo: false },
  teamSubscriptions: [],
  environments: { personal: null, teams: [] },
  actingAs: null,
};

let queryClient = new QueryClient();
let hostDirectory: HostDirectoryService | null = null;
const captureDirectory = (directory: HostDirectoryService | null): void => {
  hostDirectory = directory;
};

let mountSettings: ((hostId: string | null) => void) | null = null;
const captureSettingsMount = (
  mount: ((hostId: string | null) => void) | null,
): void => {
  mountSettings = mount;
};

/** Opens Settings → Memories, the real panel, on a host. */
export function openSettings(hostId: string): void {
  act(() => mountSettings?.(hostId));
}

export function closeSettings(): void {
  act(() => mountSettings?.(null));
}

/** What the panel's switch shows. */
export async function settingsSwitchOn(): Promise<boolean> {
  const toggle = await screen.findByRole("switch", {
    name: AGENT_MEMORIES.definitions.traycerMemories.label,
  });
  return toggle.getAttribute("aria-checked") === "true";
}

/** Gets sent to a host so far. */
export function getsSentTo(hostId: string): number {
  return callsTo(hostId).filter(
    (call) => call.method === "config.agentMemories.get",
  ).length;
}

/** Settings' entry for the host holds an answer: the act is meant never to fill it. */
function settingsEntryFilled(hostId: string): boolean {
  return queryClient
    .getQueryCache()
    .getAll()
    .some((entry) => {
      const key = JSON.stringify(entry.queryKey);
      return (
        key.includes("config.agentMemories.get") &&
        key.includes(hostId) &&
        !key.includes("onboarding-agent-memories") &&
        entry.state.data !== undefined
      );
    });
}

/**
 * Settings opened after the act: the host now reads Traycer memories on, and
 * the panel (the real one, under the app's minute of freshness) must send its
 * own `get` and show that, not anything the act saw.
 */
export async function expectSettingsIsCurrent(hostId: string): Promise<void> {
  expect(settingsEntryFilled(hostId)).toBe(false);
  world.memoriesOn = true;
  world.revision += 1;
  const before = getsSentTo(hostId);
  openSettings(hostId);
  await waitFor(async () => expect(await settingsSwitchOn()).toBe(true));
  expect(getsSentTo(hostId)).toBeGreaterThan(before);
}

/** The window's host directory reads the host list again, from `world.otherHosts`. */
export async function refreshHostDirectory(): Promise<void> {
  await hostDirectory?.refresh();
}

/** What the page's own invalidation does when a provider is toggled on the Providers act. */
export function invalidateAllQueries(): Promise<void> {
  return queryClient.invalidateQueries();
}

function signInWindow(runnerHost: MockRunnerHost): void {
  runnerHost.tokenStoreEntries.set("traycer.token", {
    token: "t1",
    refreshToken: "t2",
    savedAt: new Date().toISOString(),
    user: {
      id: SIGNED_IN_USER.user.id,
      email: "person@example.test",
      name: "Person",
    },
  });
  Object.assign(runnerHost, {
    validateAuthTokenIdentity: (): Promise<AuthIdentityValidationResult> =>
      Promise.resolve({ kind: "valid", user: SIGNED_IN_USER }),
  });
}

/**
 * The cloud reads a signed-in window starts here, the tour's host picker's
 * and Settings' team label's: an account with no registered hosts, no
 * sandboxes and no listed environments.
 */
function answerCloudReads(runnerHost: MockRunnerHost): void {
  Object.assign(runnerHost, {
    listRegisteredHosts: (): Promise<HostListFetchResult> =>
      Promise.resolve({ kind: "ok", response: { hosts: [] } }),
    listSandboxes: (): Promise<SandboxListFetchResult> =>
      Promise.resolve({ kind: "ok", response: { sandboxes: [] } }),
    listEnvironments: (): Promise<EnvironmentDirectoryResult> =>
      Promise.resolve({ kind: "ok", list: { environments: [] } }),
  });
}

/** Renders `ui` inside the faked host's real providers. */
export function renderInHost(ui: ReactNode): void {
  queryClient = new QueryClient({
    mutationCache: new MutationCache({
      onMutate: async (variables, mutation) => {
        const held = heldAgentMemoriesMutation;
        if (
          held === null ||
          mutation.options.mutationKey?.[0] !== "config.agentMemories.set"
        ) {
          return;
        }
        held.capture = {
          mutationKey: mutation.options.mutationKey,
          variables,
        };
        held.started.resolve();
        await held.gate.promise;
      },
    }),
    // The app's minute of freshness: a reader that reuses a fresh entry is seen.
    defaultOptions: {
      queries: { retry: false, staleTime: 60_000, gcTime: 300_000 },
      mutations: { retry: false },
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "http://127.0.0.1:9/sign-in",
    authnBaseUrl: "http://127.0.0.1:9",
    localHost,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: new MockTraycerCli(),
  });
  signInWindow(runnerHost);
  answerCloudReads(runnerHost);
  for (const other of world.otherHosts)
    recordNegotiatedHostManifest(other.hostId, FULL_MANIFEST);
  const streams = streamBinding();
  const rootRoute = createRootRoute({
    component: () => (
      <QueryClientProvider client={queryClient}>
        <RunnerHostProvider runnerHost={runnerHost}>
          <HostRuntimeProvider
            registry={hostRpcRegistry}
            messengerFactory={messengerFactory}
            invalidator={null}
            requestId={null}
            remoteFetcher={() =>
              Promise.resolve({ kind: "hosts", entries: world.otherHosts })
            }
            fallback={<div data-testid="memory-act-fallback" />}
          >
            <OnboardingMemoryActAuthServiceProbe
              onAuthService={(service) => {
                authService = service;
              }}
            />
            <WindowsBridgeContext.Provider
              value={{ bridge: null, hasHydrated: true }}
            >
              <StreamRuntimeContext.Provider value={streams}>
                <TooltipProvider>
                  <DirectoryProbe onDirectory={captureDirectory}>
                    <RequestContext>
                      <LazyMotion features={domMax}>{ui}</LazyMotion>
                      <SettingsPanelSlot onMount={captureSettingsMount} />
                    </RequestContext>
                  </DirectoryProbe>
                </TooltipProvider>
              </StreamRuntimeContext.Provider>
            </WindowsBridgeContext.Provider>
          </HostRuntimeProvider>
        </RunnerHostProvider>
      </QueryClientProvider>
    ),
  });
  const indexRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([indexRoute]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
}

const FULL_MANIFEST = {
  "providers.list": { major: 10, minor: 8 },
  "providers.setNativeMemory": { major: 1, minor: 0 },
  "environment.status": { major: 1, minor: 2 },
  "config.agentMemories.get": { major: 1, minor: 0 },
  "config.agentMemories.set": { major: 1, minor: 0 },
  "epic.getChatRunSettings": { major: 4, minor: 1 },
} as const;

export function currentStepId(): string | null {
  return screen.getByTestId("onboarding-step").getAttribute("data-step-id");
}

export async function clickAdvance(): Promise<void> {
  fireEvent.click(await screen.findByTestId("onboarding-advance"));
}

const tourSlot: { leave: (() => void) | null } = { leave: null };

/** The tour unmounts, as when the route changes; the host provider stays. */
export function leaveTour(): void {
  const leave = tourSlot.leave;
  if (leave === null) throw new Error("no tour is mounted");
  act(leave);
}

/** The tour past its welcome, on the first act. */
export async function enterTour(): Promise<void> {
  renderInHost(
    <TourSlot
      onMount={(leave) => {
        tourSlot.leave = leave;
      }}
    />,
  );
  const skipWelcome = await screen.findByTestId("onboarding-welcome-skip");
  // The hand-off is a pair of timeouts; only those run on the fake clock.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(skipWelcome);
    void act(() => vi.advanceTimersByTime(320));
  } finally {
    vi.useRealTimers();
  }
  await waitFor(() =>
    expect(screen.queryByTestId("onboarding-welcome-skip")).toBeNull(),
  );
  // The tour starts itself over when it mounts, so a position set before it
  // is up would be undone.
  await screen.findByTestId("onboarding-step", {});
}

/** The Memory act, reached by the store's own re-seat. */
export async function openMemoryAct(): Promise<void> {
  await enterTour();
  act(() => useOnboardingStore.getState().reseat(2));
  await screen.findByTestId("onboarding-memory-stage");
}

/** The Memory act, reached the way a person does: Continue through Providers. */
export async function walkToMemoryAct(): Promise<void> {
  await enterTour();
  await clickAdvance();
  await expectOnStep("providers");
  await clickAdvance();
  await screen.findByTestId("onboarding-memory-stage");
}

export async function chooseTraycer(): Promise<void> {
  fireEvent.click(await screen.findByTestId("onboarding-memory-use"));
  await screen.findByTestId("onboarding-memory-traycer");
}

export function switchOf(testId: string): HTMLElement {
  return within(screen.getByTestId(testId)).getByRole("switch");
}
export async function providerSwitch(providerId: string): Promise<HTMLElement> {
  await screen.findByTestId(`onboarding-memory-provider-${providerId}`);
  return switchOf(`onboarding-memory-provider-${providerId}`);
}
export function isOn(element: HTMLElement): boolean {
  return element.getAttribute("aria-checked") === "true";
}

export async function expectOnStep(stepId: string): Promise<void> {
  await waitFor(() => expect(currentStepId()).toBe(stepId));
}
/** Every write the page sent has been answered and its caller has resumed. */
export async function writesAnswered(): Promise<void> {
  await waitFor(() => expect(queryClient.isMutating()).toBe(0));
  await act(() => Promise.resolve());
}
/** Every read the page started has been answered; a held write may still be open. */
export async function readsAnswered(): Promise<void> {
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
}
/** Every read and write the page started has been answered. */
export async function settled(): Promise<void> {
  await waitFor(() => {
    expect(queryClient.isFetching()).toBe(0);
    expect(queryClient.isMutating()).toBe(0);
  });
}

const skipAnimationsBefore = MotionGlobalConfig.skipAnimations;

/**
 * Refuse network requests outside the fixture and fail the test that sent them.
 */
const unansweredRequests: string[] = [];
let fetchGuard: MockInstance<typeof fetch> | null = null;

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.href : input.url;
}

const scrollToDescriptor = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "scrollTo",
);

/** Replaces the negotiated manifest the host answered the handshake with. */
export function negotiateManifest(
  manifest: Parameters<typeof recordNegotiatedHostManifest>[1],
): void {
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST_ID, manifest);
}

/** Every test file's beforeEach: a fresh host, manifest, store and scroll stub. */
export function resetMemoryActFixture(): void {
  heldAgentMemoriesMutation?.gate.resolve();
  heldAgentMemoriesMutation = null;
  authService = null;
  mountSettings = null;
  tourSlot.leave = null;
  // Motion keeps its frame loop at module level for the whole worker; a file
  // that ran before this one on a fake clock can leave it stalled, and the
  // tour's step changes then never finish. Without animations they do not
  // need it.
  MotionGlobalConfig.skipAnimations = true;
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
  Object.assign(world, freshWorld());
  setCalls = 0;
  messengers.length = 0;
  resetNegotiatedManifests();
  recordNegotiatedHostManifest(HOST_ID, FULL_MANIFEST);
  useOnboardingStore.setState({ completedAt: null, step: 0 });
  unansweredRequests.length = 0;
  fetchGuard = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) => {
      const url = requestUrl(input);
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (
        url === "http://127.0.0.1:9/api/v3/auth/sign-out" &&
        method === "POST"
      ) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      unansweredRequests.push(url);
      return Promise.reject(
        new TypeError("the Memory act fixture answers no network request"),
      );
    });
}

/** Every test file's afterEach. */
export function cleanupMemoryActFixture(): void {
  heldAgentMemoriesMutation?.gate.resolve();
  heldAgentMemoriesMutation = null;
  authService = null;
  MotionGlobalConfig.skipAnimations = skipAnimationsBefore;
  cleanup();
  if (scrollToDescriptor === undefined)
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  else
    Object.defineProperty(
      HTMLElement.prototype,
      "scrollTo",
      scrollToDescriptor,
    );
  resetNegotiatedManifests();
  useOnboardingStore.setState({ completedAt: null, step: 0 });
  fetchGuard?.mockRestore();
  fetchGuard = null;
  expect(unansweredRequests, "requests the fixture did not answer").toEqual([]);
}
