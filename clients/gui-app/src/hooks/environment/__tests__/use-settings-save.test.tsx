import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ResponseOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostRuntime } from "@traycer-clients/shared/host-client/host-runtime";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import type {
  EnvironmentCloud,
  EnvironmentTransportAnswer,
  EnvironmentTransportRequest,
} from "@traycer-clients/shared/environment/environment-cloud";
import type { AuthnItemRow } from "@traycer-clients/shared/environment/authn-environment-schemas";
import type { EnvironmentProposalsResponse } from "@traycer/protocol/host/environment/settings-proposals";
import type { SetupScript } from "@traycer/protocol/host/environment-schemas";
import type { ConfigShellGetResponseV11 } from "@traycer/protocol/host/config/index";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { defaultShellArgs } from "@traycer/protocol/config/shell-family";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import * as environmentReview from "@traycer-clients/shared/environment/environment-review";
import * as settingsSaveMapping from "@traycer/protocol/host/environment/settings-save-mapping";
import { useProvidersDeleteEnvOverride } from "@/hooks/providers/use-providers-delete-env-override-mutation";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersSetPackPolicy } from "@/hooks/providers/use-providers-set-pack-policy-mutation";
import { useProvidersUsePackVersion } from "@/hooks/providers/use-providers-use-pack-version-mutation";
import { useRenameProviderProfile } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { useRecolorProviderProfile } from "@/hooks/providers/use-recolor-provider-profile-mutation";
import { useRpcShellConfigController } from "@/components/settings/panels/shell/use-rpc-shell-config-controller";
import type { ShellConfigController } from "@/components/settings/panels/shell/shell-config-controller";
import {
  answeredByTheComputer,
  sendFollowedSave,
} from "@/lib/environment/settings-save-follow";
import {
  useSettingsSave,
  useSettingsItemExists,
} from "@/hooks/environment/use-settings-save";
import { captureSettingsSaveOrigin } from "@/lib/environment/settings-save-origin";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import { AuthService } from "@/lib/auth/auth-service";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
  hostEntryFixture,
  type EnvironmentClientFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { recordMapStorageKey } from "@/lib/persist/keys";
import { useAuthStore } from "@/stores/auth/auth-store";
import { ProfileEditDialog } from "@/components/settings/panels/provider-profile-edit-dialog";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { MachineSetupSettingsPanel } from "@/components/settings/panels/machine-setup-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

vi.mock("@/hooks/providers/use-remove-provider-profile-mutation", () => ({
  useRemoveProviderProfile: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/hooks/providers/use-sign-out-provider-profile-mutation", () => ({
  useSignOutProviderProfile: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
}));
vi.mock("@/hooks/providers/use-set-provider-profile-api-key-mutation", () => ({
  useSetProviderProfileApiKey: () => ({
    mutate: vi.fn(),
    isPending: false,
    error: null,
  }),
}));
vi.mock(
  "@/hooks/providers/use-clear-provider-profile-api-key-mutation",
  () => ({
    useClearProviderProfileApiKey: () => ({
      mutate: vi.fn(),
      isPending: false,
      error: null,
    }),
  }),
);
vi.mock("@/hooks/host/use-host-credential-refusal", () => ({
  useHostCredentialRefusal: () => null,
}));
const addressableHostMock = vi.hoisted((): { id: string } => ({
  id: "host-a",
}));
vi.mock("@/hooks/host/use-addressable-host-id", () => ({
  useAddressableHostId: () => addressableHostMock.id,
}));

const ACCOUNT_A = "account-a";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const SHARING_GENERATION = 4;
const PROVIDER_ID = "codex";
const ITEM_KEY = `${PROVIDER_ID}:CODEX_API_KEY`;
let authIdentityGeneration = 0;
type SetEnvOverrideResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.setEnvOverride"
>;
type DeleteEnvOverrideResponse = ResponseOfMethod<
  HostRpcRegistry,
  "providers.deleteEnvOverride"
>;

const MANAGED_PROFILE_KEY = `${harnessIdOfProvider("claude-code")}:p1`;

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function setAccount(userId: string): void {
  useAuthStore.setState({
    ...useAuthStore.getInitialState(),
    status: "signed-in",
    profile: { userId, userName: userId, email: `${userId}@example.test` },
    contextMetadata: { userId, username: userId },
  });
}

function row(
  os: AuthnItemRow["os"],
  value: string,
  revision: number,
): AuthnItemRow {
  return itemRow(
    { kind: "env_override", key: ITEM_KEY },
    os,
    { value },
    revision,
  );
}

function itemRow(
  identity: Pick<AuthnItemRow, "kind" | "key">,
  os: AuthnItemRow["os"],
  value: AuthnItemRow["value"],
  revision: number,
): AuthnItemRow {
  return {
    ...identity,
    os,
    value,
    revision,
    updatedAt: 1,
    writtenBy: { source: "user", hostId: null, hostName: null },
  };
}

function editableManagedProfile(enabled: boolean): ProviderProfile {
  return {
    profileId: "p1",
    enabled,
    kind: "managed",
    authType: "oauth",
    label: "Before",
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: { email: null, tier: null, accountUuid: null },
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
    environmentProfileId: "p1",
  };
}

function profileCliState(profile: ProviderProfile): ProviderCliState {
  return {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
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
    profiles: [profile],
  };
}

function providerMutationState(
  providerId: ProviderCliState["providerId"],
): ProviderCliState {
  return {
    ...profileCliState(editableManagedProfile(false)),
    providerId,
    profiles: [],
  };
}

interface MutableAuthnState {
  rows: readonly AuthnItemRow[];
  rowsByKind: Readonly<Record<string, readonly AuthnItemRow[]>>;
  hostListed: boolean;
  failHosts: boolean;
  failItems: boolean;
  readonly itemsStarted: Deferred<void>;
  itemsGate: Deferred<EnvironmentTransportAnswer> | null;
  ownSettings: boolean;
  failSave: boolean;
  localHostId: string | null;
  readonly shellConfig: ConfigShellGetResponseV11;
  proposals: EnvironmentProposalsResponse;
  itemReadGates: Deferred<EnvironmentTransportAnswer>[];
  setupScripts: SetupScript[];
  setupLocalOnly: boolean;
  originSignInChecks: number;
  itemReadResponsesReturned: number;
  /** The service's answer to an item put or delete; null answers it saved. */
  itemWriteAnswer: EnvironmentTransportAnswer | null;
  /** The computer's provider rows, as its `providers.list` answers them. */
  listedProviders: ProviderCliState[];
}

interface SavePayload {
  readonly method: string;
  readonly request: unknown;
}

interface SaveHarness {
  readonly client: EnvironmentClientFixture["client"];
  readonly queryClient: QueryClient;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
  readonly state: MutableAuthnState;
  readonly authnRequests: EnvironmentTransportRequest[];
  readonly hostRequests: string[];
  readonly hostEvents: string[];
  readonly saveRequests: string[];
  readonly savePayloads: SavePayload[];
  readonly cloud: EnvironmentCloud;
  readonly environmentCloud: () => EnvironmentCloud;
  readonly rotateBearerToken: () => void;
  /** Takes the host's address out of its row and tells the registry the row moved. */
  readonly disconnectHost: () => void;
  /** Puts the host's address back in its row and tells the registry the row moved. */
  readonly connectHost: () => void;
  readonly dispose: () => void;
}

function hostListAnswer(state: MutableAuthnState): EnvironmentTransportAnswer {
  if (state.failHosts) return { status: 503, text: "" };
  return {
    status: 200,
    text: JSON.stringify({
      hosts: state.hostListed
        ? [
            {
              hostId: HOST_ID,
              sharingGeneration: SHARING_GENERATION,
              hostPlatform: "darwin-arm64",
            },
          ]
        : [],
    }),
  };
}

async function itemListAnswer(
  request: EnvironmentTransportRequest,
  state: MutableAuthnState,
): Promise<EnvironmentTransportAnswer> {
  const kind = new URL(request.url).searchParams.get("kind");
  if (kind === "env_override") {
    state.itemsStarted.resolve(undefined);
    if (state.itemsGate !== null) return state.itemsGate.promise;
    if (state.failItems) return { status: 503, text: "" };
  }
  const readGate = state.itemReadGates.shift();
  if (readGate !== undefined) {
    const answer = await readGate.promise;
    state.itemReadResponsesReturned += 1;
    return answer;
  }
  const items =
    kind === "env_override" ? state.rows : (state.rowsByKind[kind ?? ""] ?? []);
  return { status: 200, text: JSON.stringify({ items }) };
}

function makeSaveHarness(overrides: {
  readonly rows?: readonly AuthnItemRow[];
  readonly hostListed?: boolean;
  readonly failHosts?: boolean;
  readonly failItems?: boolean;
  readonly itemsGate?: Deferred<EnvironmentTransportAnswer> | null;
  readonly ownSettings?: boolean;
  readonly rowsByKind?: Readonly<Record<string, readonly AuthnItemRow[]>>;
  readonly localHostId?: string | null;
  readonly proposals?: EnvironmentProposalsResponse;
  readonly shellConfig?: ConfigShellGetResponseV11;
  /** Who owns the host's environment: the person (Personal) or a team. */
  readonly ownerKind?: "user" | "organization";
}): SaveHarness {
  const listeners = new Set<() => void>();
  const state: MutableAuthnState = {
    rows: overrides.rows ?? [row("macos", "old-value", 3)],
    rowsByKind: overrides.rowsByKind ?? {},
    hostListed: overrides.hostListed ?? true,
    failHosts: overrides.failHosts ?? false,
    failItems: overrides.failItems ?? false,
    itemsStarted: deferred<void>(),
    itemsGate: overrides.itemsGate ?? null,
    ownSettings: overrides.ownSettings ?? false,
    failSave: false,
    localHostId: overrides.localHostId ?? null,
    shellConfig: overrides.shellConfig ?? {
      path: "/bin/zsh",
      args: ["-l"],
      synthesised: false,
      entries: [{ path: "/bin/bash", args: ["-x"] }],
    },
    proposals: overrides.proposals ?? { proposals: [] },
    itemReadGates: [],
    setupScripts: [],
    setupLocalOnly: false,
    originSignInChecks: 0,
    itemReadResponsesReturned: 0,
    itemWriteAnswer: null,
    listedProviders: [providerMutationState(PROVIDER_ID)],
  };
  const authnRequests: EnvironmentTransportRequest[] = [];
  const hostRequests: string[] = [];
  const hostEvents: string[] = [];
  const saveRequests: string[] = [];
  const savePayloads: SavePayload[] = [];
  const captureSave = (method: string, request: unknown): void => {
    hostRequests.push(method);
    hostEvents.push(`request:${method}`);
    saveRequests.push(method);
    savePayloads.push({ method, request });
  };
  let bearerToken = "test-token";
  const cloud: EnvironmentCloud = {
    authnBaseUrl: "https://authn.test/",
    bearer: { kind: "cloud", getBearerToken: () => bearerToken },
    onOriginSignIn: () => true,
    transport: async (request) => {
      authnRequests.push(request);
      if (request.url.includes("/hosts?include=binding")) {
        return hostListAnswer(state);
      }
      if (
        request.url.includes("/items/") &&
        (request.method === "PUT" || request.method === "DELETE")
      ) {
        hostEvents.push(`write:${request.method}`);
        if (state.itemWriteAnswer !== null) return state.itemWriteAnswer;
        return request.method === "PUT"
          ? {
              status: 200,
              text: JSON.stringify({
                item: null,
                replayed: false,
                revision: 4,
              }),
            }
          : { status: 204, text: "" };
      }
      if (request.url.includes("/items?kind=")) {
        return itemListAnswer(request, state);
      }
      throw new Error(`Unexpected authn route: ${request.method}`);
    },
  };
  const environmentCloud = (): EnvironmentCloud => {
    const cloudViewerId =
      useAuthStore.getState().contextMetadata?.userId ?? null;
    const cloudIdentityGeneration = authIdentityGeneration;
    return {
      ...cloud,
      onOriginSignIn: () => {
        state.originSignInChecks += 1;
        return (
          cloudViewerId !== null &&
          useAuthStore.getState().contextMetadata?.userId === cloudViewerId &&
          authIdentityGeneration === cloudIdentityGeneration
        );
      },
    };
  };

  const hostBinding: EnvironmentHostReadResponseV11 = {
    hostId: HOST_ID,
    // A team's by default: the cases that follow a save's hold read a host
    // that proposes it; a host running Personal takes its saves from the service.
    environment: {
      environmentId: ENVIRONMENT_ID,
      ownerKind: overrides.ownerKind ?? "organization",
      ownerId: ACCOUNT_A,
      roomId: "room-a",
      label: "Configuration",
    },
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: SHARING_GENERATION,
  };
  const { client, hosts } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.status": () => {
        hostRequests.push("environment.status");
        return environmentStatusFixture({
          principal: state.ownSettings ? null : { kind: "personal" },
        });
      },
      "environment.host.read": () => {
        hostRequests.push("environment.host.read");
        return hostBinding;
      },
      "environment.readNow": () => {
        hostEvents.push("request:environment.readNow");
        return { applied: true };
      },
      "providers.list": () => {
        hostEvents.push("request:providers.list");
        return { providers: state.listedProviders, native: null };
      },
      "environment.proposals": () => {
        hostRequests.push("environment.proposals");
        hostEvents.push("read:environment.proposals");
        return state.proposals;
      },
      "environment.setup.get": () => {
        hostRequests.push("environment.setup.get");
        return { scripts: state.setupScripts };
      },
      "environment.setup.put": (request) => {
        captureSave("environment.setup.put", request);
        hostEvents.push("answer:environment.setup.put");
        if (state.setupLocalOnly) return { outcome: "local_only" };
        return {
          outcome: "saved",
          revision: (request.expectedRevision ?? 0) + 1,
        };
      },
      "providers.setEnvOverride": (request) => {
        captureSave("providers.setEnvOverride", request);
        if (state.failSave) throw new Error("Test host write failed");
        hostEvents.push("answer:providers.setEnvOverride");
        return { state: providerMutationState(request.providerId) };
      },
      "providers.deleteEnvOverride": (request) => {
        captureSave("providers.deleteEnvOverride", request);
        return { state: providerMutationState(request.providerId) };
      },
      "config.shell.get": () => {
        hostRequests.push("config.shell.get");
        return state.shellConfig;
      },
      "config.shell.listDetected": () => {
        hostRequests.push("config.shell.listDetected");
        return { shells: [] };
      },
      "config.env.list": () => {
        hostRequests.push("config.env.list");
        return { entries: [] };
      },
      "config.env.set": (request) => {
        captureSave("config.env.set", request);
        hostEvents.push("answer:config.env.set");
        return { key: request.key, value: request.value };
      },
      "config.env.delete": (request) => {
        captureSave("config.env.delete", request);
        hostEvents.push("answer:config.env.delete");
        return { key: request.key, deleted: true };
      },
      "config.shell.set": (request) => {
        captureSave("config.shell.set", request);
        return { path: request.path, args: request.args };
      },
      "config.shell.add": (request) => {
        captureSave("config.shell.add", request);
        return { path: request.path, entries: [] };
      },
      "config.shell.remove": (request) => {
        captureSave("config.shell.remove", request);
        return { removed: true, path: request.path };
      },
      "config.shell.revertArgs": (request) => {
        captureSave("config.shell.revertArgs", request);
        return { path: request.path, reverted: true };
      },
      "providers.setPackPolicy": (request) => {
        captureSave("providers.setPackPolicy", request);
        return { autoDownload: request.autoDownload };
      },
      "providers.usePackVersion": (request) => {
        captureSave("providers.usePackVersion", request);
        return {
          result: { ok: true, pinnedVersion: request.version },
        };
      },
      "providers.setEnabled": (request) => {
        captureSave("providers.setEnabled", request);
        return { state: providerMutationState(request.providerId) };
      },
    },
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.readNow": { major: 1, minor: 0 },
    "providers.list": { major: 10, minor: 14 },
    "providers.setEnvOverride": { major: 2, minor: 2 },
    "providers.deleteEnvOverride": { major: 2, minor: 1 },
    "environment.proposals": { major: 1, minor: 0 },
    "environment.setup.get": { major: 1, minor: 0 },
    "environment.setup.put": { major: 1, minor: 0 },
    "config.shell.get": { major: 1, minor: 1 },
    "config.shell.listDetected": { major: 1, minor: 0 },
    "config.env.list": { major: 1, minor: 0 },
    "config.env.set": { major: 1, minor: 1 },
    "config.env.delete": { major: 1, minor: 0 },
    "config.shell.set": { major: 1, minor: 2 },
    "config.shell.add": { major: 1, minor: 2 },
    "config.shell.remove": { major: 1, minor: 2 },
    "config.shell.revertArgs": { major: 1, minor: 2 },
    "providers.setPackPolicy": { major: 1, minor: 1 },
    "providers.usePackVersion": { major: 1, minor: 2 },
    "providers.setEnabled": { major: 2, minor: 2 },
  });
  const setHostRow = (websocketUrl: string | null): void => {
    hosts.set(HOST_ID, { ...hostEntryFixture(HOST_ID), websocketUrl });
    for (const listener of listeners) listener();
  };
  installHostConnectionRegistrySource({
    directory: {
      findById: (hostId) => hosts.get(hostId) ?? null,
      onDirectoryChanged: (listener) => {
        listeners.add(listener);
        return { dispose: () => void listeners.delete(listener) };
      },
    },
    leases: null,
  });
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: 60_000 },
      mutations: { retry: false },
    },
  });
  const runnerHost = new MockRunnerHost({
    signInUrl: "https://auth.test/sign-in",
    authnBaseUrl: "https://authn.test",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
  const authService = new AuthService({ runnerHost });
  const auth = Object.assign(authService, {
    environmentCloud,
  });
  const directoryService = createAuthBoundHostDirectory({
    auth: authService,
    runnerHost,
    remoteFetcher: null,
    localHostIdSeeder: () => Promise.resolve(state.localHostId),
    onRegistryPollTick: null,
  });
  const directory = Object.assign(directoryService, {
    getLocalHostId: () => state.localHostId,
  });
  let requestSequence = 0;
  const runtime = new HostRuntime<HostRpcRegistry>({
    runnerHost,
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "settings-save-test-" + ++requestSequence,
      handlers: {},
    }),
    singleAttemptMessenger: null,
    requestContextProvider: authService.getRequestContextProvider(),
    directory,
    invalidator: createHostQueryInvalidator(queryClient),
    schedulingPolicy: hostRpcSchedulingPolicy,
    authorityRegistry: null,
    requestCoordinator: null,
    selectedHostId: () => state.localHostId,
    servingDecision: () => NO_SERVING_PEER_DECISION,
    connectionRegistry: null,
    onHostTokenRenewal: () => undefined,
  });
  const binding: HostRuntimeBinding<HostRpcRegistry> = {
    runtime,
    hostClient: client,
    directory,
    auth,
    hostId: HOST_ID,
  };
  const wrapper = (props: { readonly children: ReactNode }): ReactNode => (
    <QueryClientProvider client={queryClient}>
      <RunnerHostProvider runnerHost={runnerHost}>
        <HostRuntimeContext.Provider value={binding}>
          {props.children}
        </HostRuntimeContext.Provider>
      </RunnerHostProvider>
    </QueryClientProvider>
  );
  const harness: SaveHarness = {
    client,
    queryClient,
    wrapper,
    state,
    authnRequests,
    hostRequests,
    hostEvents,
    saveRequests,
    savePayloads,
    cloud,
    environmentCloud,
    rotateBearerToken: () => {
      bearerToken = "rotated-test-token";
    },
    disconnectHost: () => setHostRow(null),
    connectHost: () => setHostRow(hostEntryFixture(HOST_ID).websocketUrl),
    dispose: () => {
      runtime.dispose();
      directory.dispose();
      authService.dispose();
      queryClient.clear();
    },
  };
  activeHarnesses.push(harness);
  return harness;
}

interface ShellCallbacks {
  readonly onSuccess: () => void;
  readonly onError: (error: unknown) => void;
}

async function runShellCommand(
  invoke: (callbacks: ShellCallbacks) => void,
): Promise<void> {
  const finished = deferred<void>();
  await act(async () => {
    invoke({
      onSuccess: () => finished.resolve(undefined),
      onError: finished.reject,
    });
    await finished.promise;
  });
}

let typedValue: string | null = null;

function useEnvOverrideEditor() {
  return useProvidersSetEnvOverride(
    () => typedValue,
    () => undefined,
  );
}

function setTarget(value: string) {
  typedValue = value;
  return {
    providerId: PROVIDER_ID,
    key: "CODEX_API_KEY",
    executableWriteGrant: null,
  } as const;
}

type ShellSaveCallbacks = {
  readonly onSuccess: () => void;
  readonly onError: (error: unknown) => void;
};

function requestBody(request: EnvironmentTransportRequest): unknown {
  return typeof request.body === "string"
    ? JSON.parse(request.body)
    : request.body;
}

async function waitForPreparedReads(
  harness: SaveHarness,
  kind: string,
): Promise<void> {
  await waitFor(() => {
    expect(harness.hostRequests).toContain("environment.status");
    expect(harness.hostRequests).toContain("environment.host.read");
    expect(
      harness.authnRequests.some((request) =>
        request.url.includes("/hosts?include=binding"),
      ),
    ).toBe(true);
    expect(
      harness.authnRequests.some((request) =>
        request.url.includes(`/items?kind=${kind}`),
      ),
    ).toBe(true);
    expect(harness.queryClient.isFetching()).toBe(0);
  });
}

/** The item puts and deletes the service received, as method and body. */
function itemWrites(
  harness: SaveHarness,
): readonly { readonly method: string; readonly body: unknown }[] {
  return harness.authnRequests
    .filter(
      (request) =>
        request.url.includes("/items/") &&
        (request.method === "PUT" || request.method === "DELETE"),
    )
    .map((request) => ({ method: request.method, body: requestBody(request) }));
}

/** The writes, hand-overs and host requests of a save, in the order they happened. */
function saveOrder(harness: SaveHarness): readonly string[] {
  return harness.hostEvents.filter(
    (event) => event.startsWith("write:") || event.startsWith("request:"),
  );
}

const activeHarnesses: SaveHarness[] = [];

beforeEach(() => {
  authIdentityGeneration = 1;
  window.localStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  setAccount(ACCOUNT_A);
});

afterEach(() => {
  cleanup();
  for (const harness of activeHarnesses.splice(0)) harness.dispose();
  addressableHostMock.id = HOST_ID;
  vi.restoreAllMocks();
  resetNegotiatedManifests();
  resetHostConnectionRegistryForTest();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  window.localStorage.clear();
});

describe("on a computer not running Personal", () => {
  it("sends the save to the computer, and neither writes to the service nor follows it", async () => {
    const harness = makeSaveHarness({});
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    let answer: SetEnvOverrideResponse | null = null;
    await act(async () => {
      answer = await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(itemWrites(harness)).toEqual([]);
    expect(
      harness.authnRequests.filter((request) =>
        request.url.includes("/review"),
      ),
    ).toEqual([]);
    expect(answer).toMatchObject({ state: { providerId: PROVIDER_ID } });
  });
});

describe("on a computer running Personal", () => {
  it("writes a provider variable to the service, hands it to the computer, and sends the computer no save", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    let answer: SetEnvOverrideResponse | null = null;
    await act(async () => {
      answer = await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(itemWrites(harness)).toEqual([
      {
        method: "PUT",
        body: {
          key: ITEM_KEY,
          os: "macos",
          value: { value: "new-value" },
          revision: 3,
          upload: null,
        },
      },
    ]);
    expect(saveOrder(harness)).toEqual([
      "write:PUT",
      "request:environment.readNow",
      "request:providers.list",
    ]);
    expect(harness.saveRequests).toEqual([]);
    expect(answer).toMatchObject({ state: { providerId: PROVIDER_ID } });
  });

  it("refuses a save the service finds out of date as a stale save, and sends the computer nothing", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    harness.state.itemWriteAnswer = {
      status: 409,
      text: JSON.stringify({
        code: "revision_conflict",
        current: row("macos", "someone-else", 7),
      }),
    };
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    let failure: unknown = null;
    await act(async () => {
      await result.current
        .mutateAsync(setTarget("new-value"))
        .catch((error: unknown) => {
          failure = error;
        });
    });

    expect(failure).toBeInstanceOf(HostRpcError);
    expect(failure).toMatchObject({
      code: "ENVIRONMENT_WRITE_STALE",
      staleWrite: { changedBy: { kind: "dashboard" }, currentRevision: 7 },
    });
    expect(harness.saveRequests).toEqual([]);
  });

  it("writes the shell selection to the service, then has the computer save its own list", async () => {
    const harness = makeSaveHarness({
      ownerKind: "user",
      rowsByKind: {
        shell: [
          itemRow(
            { kind: "shell", key: "shell" },
            "macos",
            { path: "/bin/zsh", args: ["-l"] },
            3,
          ),
        ],
      },
    });
    const { result } = renderHook(
      () =>
        useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.config?.path).toBe("/bin/zsh"));

    await runShellCommand((callbacks) =>
      result.current.setShell({ path: "/bin/bash", args: null }, callbacks),
    );

    expect(itemWrites(harness)).toEqual([
      {
        method: "PUT",
        body: {
          key: "shell",
          os: "macos",
          value: { path: "/bin/bash", args: ["-x"] },
          revision: 3,
          upload: null,
        },
      },
    ]);
    expect(saveOrder(harness)).toEqual([
      "write:PUT",
      "request:environment.readNow",
      "request:config.shell.set",
    ]);
  });

  it("keeps a variable masked on this computer on the computer", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    typedValue = null;
    await act(async () => {
      await result.current.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
        executableWriteGrant: null,
      });
    });

    expect(itemWrites(harness)).toEqual([]);
    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
  });

  it("sends nothing for a value the service already holds", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    let answer: SetEnvOverrideResponse | null = null;
    await act(async () => {
      answer = await result.current.mutateAsync(setTarget("old-value"));
    });

    expect(itemWrites(harness)).toEqual([]);
    expect(harness.saveRequests).toEqual([]);
    expect(answer).toMatchObject({ state: { providerId: PROVIDER_ID } });
  });

  it("deletes a provider variable at the service at the revision read", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const { result } = renderHook(() => useProvidersDeleteEnvOverride(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
      });
    });

    expect(itemWrites(harness)).toEqual([
      {
        method: "DELETE",
        body: { key: ITEM_KEY, os: "macos", revision: 3, upload: null },
      },
    ]);
    expect(harness.saveRequests).toEqual([]);
  });

  it("keeps an account's rename on the computer, which alone knows the account's item", async () => {
    const harness = makeSaveHarness({
      ownerKind: "user",
      rowsByKind: {
        managed_profile: [
          itemRow(
            { kind: "managed_profile", key: MANAGED_PROFILE_KEY },
            null,
            { id: "p1", name: "Before", color: "#10b981", enabled: true },
            3,
          ),
        ],
      },
    });
    const { result } = renderHook(() => useRenameProviderProfile(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "managed_profile");

    await act(async () => {
      await result.current.mutateAsync({
        providerId: "claude-code",
        profileId: "p1",
        label: "After",
        enabled: true,
        environmentProfileId: "p1",
      });
    });

    expect(itemWrites(harness)).toEqual([]);
    expect(harness.saveRequests).toEqual(["providers.setEnabled"]);
  });

  it("keeps a provider's MCP server remove on the computer, which alone knows the server's item", async () => {
    const harness = makeSaveHarness({
      ownerKind: "user",
      rowsByKind: {
        mcp_server: [
          itemRow(
            { kind: "mcp_server", key: "linear" },
            null,
            { transport: "http", url: "https://mcp.example" },
            3,
          ),
        ],
      },
    });
    const { result } = renderHook(
      () => useSettingsSave(harness.client, ["mcp_server"]),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "mcp_server");
    const sent = vi.fn(() => Promise.resolve("host-answered"));

    const pending = await result.current(
      {
        method: "providers.nativeMutate",
        request: {
          providerId: PROVIDER_ID,
          mutation: {
            kind: "mcp",
            scope: "global",
            workspaceRoot: null,
            mutation: { action: "remove", name: "linear" },
          },
          executableWriteGrant: null,
          expectedEnvironmentId: null,
        },
      },
      HOST_ID,
      captureSettingsSaveOrigin(() => harness.environmentCloud()),
    );
    const answer = await sendFollowedSave(
      pending,
      sent,
          answeredByTheComputer,
    );

    expect(answer).toBe("host-answered");
    expect(itemWrites(harness)).toEqual([]);
  });

  it("writes a setup script over the revision its editor shows, not a newer one the service's read holds", async () => {
    const harness = makeSaveHarness({
      ownerKind: "user",
      localHostId: HOST_ID,
      rowsByKind: {
        setup_script: [
          itemRow(
            { kind: "setup_script", key: "setup" },
            "macos",
            { text: "teammate" },
            2,
          ),
        ],
      },
    });
    harness.state.setupScripts = [
      { os: "macos", text: "original", revision: 1 },
    ];

    render(harness.wrapper({ children: <MachineSetupSettingsPanel /> }));
    await waitFor(() => {
      expect(harness.hostRequests).toContain("environment.setup.get");
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/items?kind=setup_script"),
        ),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const scriptField = screen.getByRole("textbox", {
      name: "macOS setup script",
    });
    expect(scriptField).toHaveProperty("value", "original");
    fireEvent.change(scriptField, { target: { value: "mine" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(itemWrites(harness)).toEqual([
        {
          method: "PUT",
          body: {
            key: "setup",
            os: "macos",
            value: { text: "mine" },
            revision: 1,
            upload: null,
          },
        },
      ]),
    );
    expect(harness.saveRequests).toEqual([]);
  });

  it.each([
    {
      label: "a pin the computer keeps",
      version: "1.3.0",
      listed: { pinnedVersion: "1.3.0" },
      expected: { ok: true, pinnedVersion: "1.3.0" },
    },
    {
      label: "a pin the computer does not keep",
      version: "1.3.0",
      listed: { pinnedVersion: null },
      expected: { ok: false, code: "verification-failed", detail: null },
    },
    {
      label: "a clear the computer shows",
      version: null,
      listed: { pinnedVersion: null },
      expected: { ok: true, pinnedVersion: null },
    },
    {
      label: "a clear with no row that reads the pack",
      version: null,
      listed: null,
      expected: { ok: false, code: "verification-failed", detail: null },
    },
  ])(
    "answers $label as the computer holds it, though the service took it",
    async ({ version, listed, expected }) => {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rowsByKind: {
          pack_policy: [
            itemRow(
              { kind: "pack_policy", key: "pack-a" },
              null,
              { pinnedVersion: "1.2.0", autoDownload: true },
              3,
            ),
          ],
        },
      });
      harness.state.listedProviders = [
        {
          ...providerMutationState(PROVIDER_ID),
          packId: "pack-a",
          managedVersions:
            listed === null
              ? null
              : {
                  autoDownload: true,
                  pinnedVersion: listed.pinnedVersion,
                  updateAvailable: null,
                  sharedWithProviders: [],
                  totalSizeBytes: null,
                  available: [],
                },
        },
      ];
      const { result } = renderHook(() => useProvidersUsePackVersion(null), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "pack_policy");

      let answer: unknown = null;
      await act(async () => {
        answer = await result.current.mutateAsync({
          packId: "pack-a",
          version,
          policy: { pinnedVersion: version, autoDownload: true },
        });
      });

      expect(itemWrites(harness)).toHaveLength(1);
      expect(harness.saveRequests).toEqual([]);
      expect(answer).toEqual({ result: expected });
    },
  );
});
