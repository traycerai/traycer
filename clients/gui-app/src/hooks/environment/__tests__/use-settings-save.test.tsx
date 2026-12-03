import "../../../../__tests__/test-browser-apis";
import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
} from "@tanstack/react-query";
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
import { HostRequestAbortedError } from "@traycer-clients/shared/host-transport/host-messenger";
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
import type {
  SettingsShownCopy,
  SettingsShownRows,
} from "@traycer/protocol/host/environment/settings-shown-copy";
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
import { settingValueDigest } from "@traycer-clients/shared/environment/environment-review";
import * as environmentReview from "@traycer-clients/shared/environment/environment-review";
import { useProvidersDeleteEnvOverride } from "@/hooks/providers/use-providers-delete-env-override-mutation";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersSetPackPolicy } from "@/hooks/providers/use-providers-set-pack-policy-mutation";
import { useProvidersUsePackVersion } from "@/hooks/providers/use-providers-use-pack-version-mutation";
import { useRenameProviderProfile } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { useRecolorProviderProfile } from "@/hooks/providers/use-recolor-provider-profile-mutation";
import { useRpcShellConfigController } from "@/components/settings/panels/shell/use-rpc-shell-config-controller";
import type { ShellConfigController } from "@/components/settings/panels/shell/shell-config-controller";
import { EnvOverrideEditor } from "@/components/settings/panels/env-override-editor";
import {
  everyAnswerProposes,
  sendFollowedSave,
} from "@/lib/environment/settings-save-follow";
import {
  useSettingsSave,
  useSettingsItemExists,
} from "@/hooks/environment/use-settings-save";
import { captureSettingsSaveOrigin } from "@/lib/environment/settings-save-origin";
import { SettingsSaveCoordinatorProvider } from "@/providers/settings-save-coordinator-provider";
import { HostRuntimeContext, type HostRpcRegistry } from "@/lib/host";
import { AuthService } from "@/lib/auth/auth-service";
import { createAuthBoundHostDirectory } from "@/lib/host/auth-bound-host-directory";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import {
  buildEnvironmentClient,
  hostEntryFixture,
  type EnvironmentClientFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { settingsSaveMemoryKey } from "@/lib/persist";
import { recordMapStorageKey } from "@/lib/persist/keys";
import {
  useSettingsSaveMemoryStore,
  type SettingsSaveMemoryRecord,
} from "@/stores/settings/settings-save-memory-store";
import { recordsGone } from "@/lib/environment/__tests__/settings-save-test-support";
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
const ACCOUNT_B = "account-b";
const ENVIRONMENT_ID = "environment-a";
const HOST_ID = "host-a";
const OTHER_HOST_ID = "host-b";
const SHARING_GENERATION = 4;
function shownCopyFor(
  sharingGeneration: number,
  revision: number,
): NonNullable<SettingsShownCopy> {
  return {
    environmentId: ENVIRONMENT_ID,
    bindingGeneration: 1,
    sharingGeneration,
    revision,
  };
}
const SHOWN_COPY = shownCopyFor(SHARING_GENERATION, 7);
const PROVIDER_ID = "codex";
const ITEM_KEY = `${PROVIDER_ID}:CODEX_API_KEY`;
const EDITOR_VARIABLE_KEY = "APP_MODE";
const EDITOR_ITEM_KEY = `${PROVIDER_ID}:${EDITOR_VARIABLE_KEY}`;
const ROW_ORDER_KEY = "SAVE_ORDERING_CASE";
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

function renderManagedProfileDialog(
  harness: SaveHarness,
  profile: ProviderProfile,
): void {
  render(
    harness.wrapper({
      children: (
        <TooltipProvider>
          <ProfileEditDialog
            state={profileCliState(profile)}
            profile={profile}
            profiles={[profile]}
            canOauth
            oauthUnavailableHint={null}
            startInReauth={false}
            isLocalHost
            open
            onOpenChange={() => undefined}
            remainingProfilesAfterRemoval={[]}
            onSelectedProfileIdChange={() => undefined}
            profileEnablementAvailable
            profileEnablementPending={() => false}
            onSetProfileEnabled={() => undefined}
          />
        </TooltipProvider>
      ),
    }),
  );
}

interface MutableAuthnState {
  rows: readonly AuthnItemRow[];
  rowsByKind: Readonly<Record<string, readonly AuthnItemRow[]>>;
  rowsByKindAfterApply: Readonly<
    Record<string, readonly AuthnItemRow[]>
  > | null;
  hostListed: boolean;
  failHosts: boolean;
  failItems: boolean;
  failProposals: boolean;
  readonly itemsStarted: Deferred<void>;
  itemsGate: Deferred<EnvironmentTransportAnswer> | null;
  failSave: boolean;
  localHostId: string | null;
  readonly shellConfig: ConfigShellGetResponseV11 & {
    readonly shownCopy: SettingsShownCopy;
    readonly shownRows: SettingsShownRows;
  };
  proposals: EnvironmentProposalsResponse;
  reviewAnswer: EnvironmentTransportAnswer;
  reviewPostAnswer: EnvironmentTransportAnswer;
  reviewPostGate: Deferred<EnvironmentTransportAnswer> | null;
  itemReadGates: Deferred<EnvironmentTransportAnswer>[];
  setupScripts: SetupScript[];
  setupLocalOnly: boolean;
  originSignInChecks: number;
  itemReadResponsesReturned: number;
  lastSaveProposalId: string | null;
  lastProposalResponse: EnvironmentProposalsResponse | null;
  revisionAfterApply: number | null;
  valueAfterApply: string | null;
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
  readonly recordsAtSend: (SettingsSaveMemoryRecord | null)[];
  readonly cloud: EnvironmentCloud;
  readonly environmentCloud: () => EnvironmentCloud;
  readonly refetchShownCopy: (copy: SettingsShownCopy) => Promise<void>;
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
  }
  if (state.failItems) return { status: 503, text: "" };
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

async function reviewApplyAnswer(
  state: MutableAuthnState,
): Promise<EnvironmentTransportAnswer> {
  if (state.reviewPostGate !== null) return state.reviewPostGate.promise;
  if (state.rowsByKindAfterApply !== null) {
    state.rowsByKind = state.rowsByKindAfterApply;
    state.rowsByKindAfterApply = null;
  }
  if (state.revisionAfterApply !== null && state.valueAfterApply !== null) {
    state.rows = [
      row("macos", state.valueAfterApply, state.revisionAfterApply),
    ];
  }
  return state.reviewPostAnswer;
}

function makeSaveHarness(overrides: {
  readonly rows?: readonly AuthnItemRow[];
  readonly hostListed?: boolean;
  readonly failHosts?: boolean;
  readonly failItems?: boolean;
  readonly shownCopies?: readonly SettingsShownCopy[];
  readonly itemsGate?: Deferred<EnvironmentTransportAnswer> | null;
  readonly rowsByKind?: Readonly<Record<string, readonly AuthnItemRow[]>>;
  readonly localHostId?: string | null;
  readonly proposals?: EnvironmentProposalsResponse;
  readonly reviewAnswer?: EnvironmentTransportAnswer;
  readonly shellConfig?: ConfigShellGetResponseV11;
  readonly shownRows?: SettingsShownRows;
  readonly shownRowsByAnswer?: readonly SettingsShownRows[];
  readonly omitShownRowsByAnswer?: readonly boolean[];
}): SaveHarness {
  const listeners = new Set<() => void>();
  const state: MutableAuthnState = {
    rows: overrides.rows ?? [row("macos", "old-value", 3)],
    rowsByKind: overrides.rowsByKind ?? {},
    rowsByKindAfterApply: null,
    hostListed: overrides.hostListed ?? true,
    failHosts: overrides.failHosts ?? false,
    failItems: overrides.failItems ?? false,
    failProposals: false,
    itemsStarted: deferred<void>(),
    itemsGate: overrides.itemsGate ?? null,
    failSave: false,
    localHostId: overrides.localHostId ?? null,
    shellConfig: {
      ...(overrides.shellConfig ?? {
        path: "/bin/zsh",
        args: ["-l"],
        synthesised: false,
        entries: [{ path: "/bin/bash", args: ["-x"] }],
      }),
      shownCopy: SHOWN_COPY,
      shownRows: [{ key: "shell", os: "macos" }],
    },
    proposals: overrides.proposals ?? { proposals: [] },
    reviewAnswer: overrides.reviewAnswer ?? {
      status: 200,
      text: JSON.stringify({ review: { hosts: [], needsYou: [] } }),
    },
    reviewPostAnswer: { status: 200, text: "" },
    reviewPostGate: null,
    itemReadGates: [],
    setupScripts: [],
    setupLocalOnly: false,
    originSignInChecks: 0,
    itemReadResponsesReturned: 0,
    lastSaveProposalId: null,
    lastProposalResponse: null,
    revisionAfterApply: null,
    valueAfterApply: null,
  };
  const authnRequests: EnvironmentTransportRequest[] = [];
  const hostRequests: string[] = [];
  const hostEvents: string[] = [];
  const saveRequests: string[] = [];
  const savePayloads: SavePayload[] = [];
  const recordsAtSend: (SettingsSaveMemoryRecord | null)[] = [];
  const bindSaveProposalId = (request: unknown): void => {
    const proposalId: unknown = Reflect.get(
      typeof request === "object" && request !== null ? request : {},
      "proposalId",
    );
    if (typeof proposalId !== "string") return;
    state.lastSaveProposalId = proposalId;
  };
  const captureSave = (method: string, request: unknown): void => {
    bindSaveProposalId(request);
    hostRequests.push(method);
    hostEvents.push(`request:${method}`);
    saveRequests.push(method);
    savePayloads.push({ method, request });
    recordsAtSend.push(
      Object.values(useSettingsSaveMemoryStore.getState().records)[0] ?? null,
    );
  };
  const proposalsForCurrentSave = (): EnvironmentProposalsResponse => {
    const proposalId = state.lastSaveProposalId;
    if (proposalId === null) return state.proposals;
    return {
      proposals: state.proposals.proposals.map((listed) => ({
        ...listed,
        proposal: { ...listed.proposal, proposalId },
      })),
    };
  };
  const reviewForCurrentSave = (): EnvironmentTransportAnswer => {
    const proposalId = state.lastSaveProposalId;
    const { text } = state.reviewAnswer;
    if (proposalId === null || text === null) return state.reviewAnswer;
    const payload = JSON.parse(text) as {
      review?: {
        hosts?: readonly unknown[];
        needsYou?: readonly Record<string, unknown>[];
      } | null;
    };
    const review = payload.review;
    if (review === null || review === undefined) return state.reviewAnswer;
    return {
      status: state.reviewAnswer.status,
      text: JSON.stringify({
        review: {
          ...review,
          needsYou: (review.needsYou ?? []).map((entry) => ({
            ...entry,
            proposalIds: [proposalId],
          })),
        },
      }),
    };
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
      if (request.url.includes("/items?kind=")) {
        return itemListAnswer(request, state);
      }
      if (request.url.includes("/review?include=operation")) {
        return reviewForCurrentSave();
      }
      if (request.method === "POST" && request.url.includes("/review/")) {
        return reviewApplyAnswer(state);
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
    environment: {
      environmentId: ENVIRONMENT_ID,
      ownerKind: "user",
      ownerId: ACCOUNT_A,
      roomId: "room-a",
      label: "Personal",
    },
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: SHARING_GENERATION,
  };
  const { client, hosts } = buildEnvironmentClient({
    hostId: HOST_ID,
    handlers: {
      "environment.host.read": () => {
        hostRequests.push("environment.host.read");
        return hostBinding;
      },
      "environment.proposals": () => {
        hostRequests.push("environment.proposals");
        hostEvents.push("read:environment.proposals");
        if (state.failProposals)
          throw new Error("The proposal receipt is unreadable");
        const response = proposalsForCurrentSave();
        state.lastProposalResponse = response;
        return response;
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
        return {
          entries: [],
          shownCopy: SHOWN_COPY,
          shownRows: overrides.shownRows ?? [
            { key: ROW_ORDER_KEY, os: "macos" },
          ],
        };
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
    "environment.host.read": { major: 1, minor: 1 },
    "providers.setEnvOverride": { major: 2, minor: 3 },
    "providers.deleteEnvOverride": { major: 2, minor: 1 },
    "environment.proposals": { major: 1, minor: 1 },
    "environment.setup.get": { major: 1, minor: 0 },
    "environment.setup.put": { major: 1, minor: 2 },
    "config.shell.get": { major: 1, minor: 2 },
    "config.shell.listDetected": { major: 1, minor: 0 },
    "config.env.list": { major: 1, minor: 1 },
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
  const shellShownRows: SettingsShownRows = [{ key: "shell", os: "macos" }];
  const shellAnswer = {
    ...state.shellConfig,
    shownCopy: SHOWN_COPY,
    shownRows: shellShownRows,
  };
  queryClient.getQueryCache().build(
    queryClient,
    queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope(HOST_ID, "config.shell.get"),
        "settings-save-test-answer",
        shellAnswer,
      ],
      queryFn: () => Promise.resolve(shellAnswer),
      initialData: shellAnswer,
    }),
  );
  const envShownRows = overrides.shownRows ?? [
    { key: ROW_ORDER_KEY, os: "macos" },
  ];
  const envAnswer = {
    entries: [],
    shownCopy: SHOWN_COPY,
    shownRows: envShownRows,
  };
  queryClient.getQueryCache().build(
    queryClient,
    queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope(HOST_ID, "config.env.list"),
        "settings-save-test-answer",
        envAnswer,
      ],
      queryFn: () => Promise.resolve(envAnswer),
      initialData: envAnswer,
    }),
  );
  const shownCopies = overrides.shownCopies ?? [SHOWN_COPY];
  shownCopies.forEach((shownCopy, index) => {
    const rowsForAnswer = overrides.shownRowsByAnswer?.[index];
    let shownRows: SettingsShownRows;
    if (rowsForAnswer !== undefined) {
      shownRows = rowsForAnswer;
    } else if ("shownRows" in overrides) {
      shownRows = overrides.shownRows ?? null;
    } else {
      shownRows = [
        { key: ITEM_KEY, os: "macos" },
        { key: EDITOR_ITEM_KEY, os: "macos" },
      ];
    }
    const answer = {
      providers: [],
      native: null,
      shownCopy,
      ...(overrides.omitShownRowsByAnswer?.[index] ? {} : { shownRows }),
    };
    const options = queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope(HOST_ID, "providers.list"),
        "settings-save-test-answer",
        index,
      ],
      queryFn: () => Promise.resolve(answer),
      initialData: answer,
    });
    queryClient.getQueryCache().build(queryClient, options);
  });
  const refetchShownCopy = async (copy: SettingsShownCopy): Promise<void> => {
    const answer = {
      providers: [],
      native: null,
      shownCopy: copy,
      shownRows: overrides.shownRows ?? [
        { key: ITEM_KEY, os: "macos" },
        { key: EDITOR_ITEM_KEY, os: "macos" },
      ],
    };
    await queryClient.fetchQuery(
      queryOptions({
        queryKey: [
          ...hostQueryKeys.methodScope(HOST_ID, "providers.list"),
          "settings-save-test-answer",
          0,
        ],
        queryFn: () => Promise.resolve(answer),
        staleTime: 0,
      }),
    );
  };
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
          <SettingsSaveCoordinatorProvider>
            {props.children}
          </SettingsSaveCoordinatorProvider>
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
    recordsAtSend,
    cloud,
    environmentCloud,
    refetchShownCopy,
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

function setRequest(value: string) {
  return {
    providerId: PROVIDER_ID,
    key: "CODEX_API_KEY",
    value,
    executableWriteGrant: null,
  } as const;
}

let typedValue: string | null = null;

function useEnvOverrideEditor() {
  return useProvidersSetEnvOverride(
    () => typedValue,
    () => undefined,
  );
}

function SettingsSaveEnvOverrideEditor(props: {
  readonly onSaved: () => void;
}): ReactNode {
  const save = useEnvOverrideEditor();
  return (
    <EnvOverrideEditor
      overrides={[{ key: EDITOR_VARIABLE_KEY, value: "old-value" }]}
      disabled={save.isPending}
      namePlaceholder="VARIABLE_NAME"
      emptyLabel="No variables."
      rowNotes={new Map()}
      staleRefusal={null}
      onCommit={async (_oldKey, key, value) => {
        if (value === null) throw new Error("Expected a saved value");
        typedValue = value;
        await save.mutateAsync({
          providerId: PROVIDER_ID,
          key,
          executableWriteGrant: null,
        });
        props.onSaved();
      }}
      onDelete={() => Promise.resolve()}
    />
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

function proposalIdFromSave(request: unknown): string {
  const proposalId: unknown = Reflect.get(
    typeof request === "object" && request !== null ? request : {},
    "proposalId",
  );
  if (typeof proposalId !== "string") {
    throw new Error("Expected the save request to carry its proposal id");
  }
  return proposalId;
}

function proposalForEdit(
  proposalId: string,
  deliveredRevision: number,
  sharingGeneration: number,
): EnvironmentProposalsResponse {
  return {
    proposals: [
      {
        proposal: {
          proposalId,
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          sharingGeneration,
          kind: "env_override",
          key: ITEM_KEY,
          os: "macos",
          operation: "put",
          state: "proposed",
        },
        localOverride: false,
        deliveredRevision,
        copy: shownCopyFor(sharingGeneration, 7),
      },
    ],
  };
}

function proposalForEditor(
  copy: NonNullable<SettingsShownCopy>,
): EnvironmentProposalsResponse {
  const receipt = proposalForEdit(
    "receipt-placeholder",
    3,
    copy.sharingGeneration,
  ).proposals[0];
  return {
    proposals: [
      {
        ...receipt,
        proposal: { ...receipt.proposal, key: EDITOR_ITEM_KEY },
        copy,
      },
    ],
  };
}

function editorReviewAnswer(heldId: string): EnvironmentTransportAnswer {
  return {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId,
            revision: 9,
            kind: "env_override",
            key: EDITOR_ITEM_KEY,
            os: "macos",
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            hostName: "Local host",
            heldAt: 2,
            live: { revision: 3, value: { value: "old-value" } },
            op: "put",
            value: { value: "saved-offline" },
            proposalIds: [],
          },
        ],
      },
    }),
  };
}

function withCopy(
  response: EnvironmentProposalsResponse,
  copy: SettingsShownCopy,
): EnvironmentProposalsResponse {
  return {
    proposals: response.proposals.map((listed) => ({
      ...listed,
      copy,
    })),
  };
}

function reviewAnswerForEdit(options: {
  readonly heldId: string;
  readonly value: string;
  readonly liveRevision: number;
  readonly liveValue: string;
  readonly proposalIds: readonly string[];
  readonly sharingGeneration: number;
}): EnvironmentTransportAnswer {
  const {
    heldId,
    value,
    liveRevision,
    liveValue,
    proposalIds,
    sharingGeneration,
  } = options;
  return {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId,
            revision: 9,
            kind: "env_override",
            key: ITEM_KEY,
            os: "macos",
            hostId: HOST_ID,
            sharingGeneration,
            hostName: "Local host",
            heldAt: 2,
            live: { revision: liveRevision, value: { value: liveValue } },
            op: "put",
            value: { value },
            proposalIds,
          },
        ],
      },
    }),
  };
}

function setupProposalForEdit(
  proposalId: string,
): EnvironmentProposalsResponse {
  return {
    proposals: [
      {
        proposal: {
          proposalId,
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          sharingGeneration: SHARING_GENERATION,
          kind: "setup_script",
          key: "setup",
          os: "macos",
          operation: "put",
          state: "proposed",
        },
        localOverride: false,
        deliveredRevision: 9,
        copy: SHOWN_COPY,
      },
    ],
  };
}

function setupReviewAnswerForEdit(
  heldId: string,
  text: string,
  liveRevision: number,
  liveText: string,
): EnvironmentTransportAnswer {
  return {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId,
            revision: 9,
            kind: "setup_script",
            key: "setup",
            os: "macos",
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            hostName: "Local host",
            heldAt: 2,
            live: { revision: liveRevision, value: { text: liveText } },
            op: "put",
            value: { text },
          },
        ],
      },
    }),
  };
}

function variableProposalForEdit(
  proposalId: string,
  operation: "put" | "delete",
): EnvironmentProposalsResponse {
  return {
    proposals: [
      {
        proposal: {
          proposalId,
          environmentId: ENVIRONMENT_ID,
          hostId: HOST_ID,
          sharingGeneration: SHARING_GENERATION,
          kind: "variable",
          key: ROW_ORDER_KEY,
          os: "macos",
          operation,
          state: "proposed",
        },
        localOverride: false,
        deliveredRevision: 9,
        copy: SHOWN_COPY,
      },
    ],
  };
}

function variableReviewAnswerForEdit(options: {
  readonly heldId: string;
  readonly operation: "put" | "delete";
  readonly heldValue: string;
  readonly liveRevision: number | null;
  readonly liveValue: string | null;
}): EnvironmentTransportAnswer {
  const { heldId, operation, heldValue, liveRevision, liveValue } = options;
  const live =
    liveRevision === null
      ? null
      : { revision: liveRevision, value: { value: liveValue } };
  return {
    status: 200,
    text: JSON.stringify({
      review: {
        hosts: [],
        needsYou: [
          {
            type: "held",
            heldId,
            revision: 9,
            kind: "variable",
            key: ROW_ORDER_KEY,
            os: "macos",
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            hostName: "Local host",
            heldAt: 2,
            live,
            op: operation,
            value: operation === "put" ? { value: heldValue } : null,
          },
        ],
      },
    }),
  };
}

type ShellSaveCallbacks = {
  readonly onSuccess: () => void;
  readonly onError: (error: unknown) => void;
};

async function invokeShellSave(
  invoke: (callbacks: ShellSaveCallbacks) => void,
): Promise<void> {
  const finished = deferred<void>();
  let saveError: unknown;
  await act(async () => {
    invoke({
      onSuccess: () => finished.resolve(undefined),
      onError: (error) => {
        saveError = error;
        finished.resolve(undefined);
      },
    });
    await finished.promise;
  });
  if (saveError !== undefined) {
    if (saveError instanceof Error) throw saveError;
    const message =
      typeof saveError === "string" ? saveError : JSON.stringify(saveError);
    throw new Error(message);
  }
}

function reviewApplyRequests(
  harness: SaveHarness,
): readonly EnvironmentTransportRequest[] {
  return harness.authnRequests.filter(
    (request) => request.method === "POST" && request.url.includes("/review/"),
  );
}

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

const activeHarnesses: SaveHarness[] = [];

function records(): readonly SettingsSaveMemoryRecord[] {
  return Object.values(useSettingsSaveMemoryStore.getState().records);
}

function storedRows(accountId: string): readonly string[] {
  const prefix = `${settingsSaveMemoryKey(accountId)}:records:`;
  const rows: string[] = [];
  for (let index = 0; index < window.localStorage.length; index += 1) {
    const key = window.localStorage.key(index);
    if (key === null || !key.startsWith(prefix)) continue;
    const value = window.localStorage.getItem(key);
    if (value !== null && value !== "null") rows.push(value);
  }
  return rows;
}

beforeEach(() => {
  authIdentityGeneration = 1;
  window.localStorage.clear();
  useSettingsSaveMemoryStore.persist.setOptions({
    name: settingsSaveMemoryKey(null),
  });
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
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
  useSettingsSaveMemoryStore.persist.clearStorage();
  useSettingsSaveMemoryStore.setState({ records: {}, inFlight: {} });
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  window.localStorage.clear();
});

describe("settings-save callers", () => {
  it("remembers the env override before sending it on its host", async () => {
    const harness = makeSaveHarness({});
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });

    const remembered = harness.recordsAtSend[0];
    expect(remembered).toMatchObject({
      kind: "env_override",
      key: ITEM_KEY,
      os: "macos",
      operation: "put",
      expectedLiveRevision: 3,
    });
    expect(remembered?.valueDigest).toBe(
      await settingValueDigest({ value: "new-value" }),
    );
  });

  it("keeps the revision read when the editor opened", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: proposalForEdit("receipt-placeholder", 2, SHARING_GENERATION),
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    harness.state.rows = [row("macos", "newer-value", 4)];

    await act(async () => {
      await result.current.mutateAsync(setTarget("person-edit"));
    });

    expect(harness.recordsAtSend[0]?.expectedLiveRevision).toBe(3);
    expect(
      harness.state.lastProposalResponse?.proposals[0]?.deliveredRevision,
    ).toBe(2);
  });

  it("remembers a save made once the service went down, from an editor whose reads answered before", async () => {
    const harness = makeSaveHarness({ rows: [row("macos", "old-value", 3)] });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    harness.state.failHosts = true;
    harness.state.failItems = true;
    const readsBefore = harness.authnRequests.length;

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });

    expect(harness.authnRequests).toHaveLength(readsBefore);
    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(records()).toEqual([
      expect.objectContaining({
        kind: "env_override",
        key: ITEM_KEY,
        os: "macos",
        operation: "put",
        expectedLiveRevision: 3,
        valueDigest: await settingValueDigest({ value: "saved-offline" }),
      }),
    ]);
  });

  it("applies a cold editor save from the receipt for the shown copy", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: proposalForEdit("receipt-placeholder", 3, 17),
      shownCopies: [shownCopyFor(17, 7)],
      reviewAnswer: reviewAnswerForEdit({
        heldId: "held-cold-save",
        value: "saved-offline",
        liveRevision: 3,
        liveValue: "old-value",
        proposalIds: [],
        sharingGeneration: 17,
      }),
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });
    await waitFor(() =>
      expect(harness.hostEvents).toContain("read:environment.proposals"),
    );
    const answerIndex = harness.hostEvents.indexOf(
      "answer:providers.setEnvOverride",
    );
    const receiptReadIndex = harness.hostEvents.indexOf(
      "read:environment.proposals",
      answerIndex + 1,
    );
    expect(receiptReadIndex).toBeGreaterThan(answerIndex);
    const saveRequest = harness.savePayloads[0];
    const proposalId = proposalIdFromSave(saveRequest.request);
    expect(harness.state.lastProposalResponse).toMatchObject({
      proposals: [
        {
          proposal: {
            proposalId,
            environmentId: ENVIRONMENT_ID,
            hostId: HOST_ID,
            sharingGeneration: 17,
            kind: "env_override",
            key: ITEM_KEY,
            os: "macos",
            operation: "put",
            state: "proposed",
          },
          deliveredRevision: 3,
          copy: shownCopyFor(17, 7),
        },
      ],
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
    await recordsGone();

    expect(requestBody(reviewApplyRequests(harness)[0])).toMatchObject({
      revision: 9,
      expectedLiveRevision: 3,
    });
    expect(records()).toEqual([]);
  });

  it("leaves an open environment-variable draft in Review after a newer display read", async () => {
    const newerCopy = shownCopyFor(SHARING_GENERATION, SHOWN_COPY.revision + 1);
    const harness = makeSaveHarness({
      rows: [
        itemRow(
          { kind: "env_override", key: EDITOR_ITEM_KEY },
          "macos",
          { value: "old-value" },
          3,
        ),
      ],
      proposals: proposalForEditor(newerCopy),
      reviewAnswer: editorReviewAnswer("held-newer-display-copy"),
      failHosts: true,
      failItems: true,
    });
    const saved = deferred<void>();
    render(
      harness.wrapper({
        children: (
          <SettingsSaveEnvOverrideEditor
            onSaved={() => saved.resolve(undefined)}
          />
        ),
      }),
    );
    await waitForPreparedReads(harness, "env_override");

    const valueInput = screen.getByRole("textbox", {
      name: `Value for ${EDITOR_VARIABLE_KEY}`,
    });
    fireEvent.change(valueInput, { target: { value: "saved-offline" } });
    await act(async () => harness.refetchShownCopy(newerCopy));
    fireEvent.blur(valueInput);
    await act(async () => saved.promise);

    expect(harness.savePayloads[0]?.request).toMatchObject({
      key: EDITOR_VARIABLE_KEY,
      value: "saved-offline",
    });
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("remembers and applies an editor draft opened and saved without a refetch", async () => {
    const harness = makeSaveHarness({
      rows: [
        itemRow(
          { kind: "env_override", key: EDITOR_ITEM_KEY },
          "macos",
          { value: "old-value" },
          3,
        ),
      ],
      proposals: proposalForEditor(SHOWN_COPY),
      reviewAnswer: editorReviewAnswer("held-no-refetch"),
      failHosts: true,
      failItems: true,
    });
    const saved = deferred<void>();
    render(
      harness.wrapper({
        children: (
          <SettingsSaveEnvOverrideEditor
            onSaved={() => saved.resolve(undefined)}
          />
        ),
      }),
    );
    await waitForPreparedReads(harness, "env_override");

    const valueInput = screen.getByRole("textbox", {
      name: `Value for ${EDITOR_VARIABLE_KEY}`,
    });
    fireEvent.change(valueInput, { target: { value: "saved-offline" } });
    fireEvent.blur(valueInput);
    await act(async () => saved.promise);

    expect(harness.savePayloads[0]?.request).toMatchObject({
      key: EDITOR_VARIABLE_KEY,
      value: "saved-offline",
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
    expect(requestBody(reviewApplyRequests(harness)[0])).toMatchObject({
      revision: 9,
      expectedLiveRevision: 3,
    });
    expect(records()).toEqual([]);
  });

  it("keeps a cold editor save in Review when its receipt copy differs from the shown copy", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: withCopy(
        proposalForEdit("receipt-placeholder", 6, SHARING_GENERATION),
        shownCopyFor(SHARING_GENERATION, 6),
      ),
      reviewAnswer: reviewAnswerForEdit({
        heldId: "held-newer-receipt",
        value: "saved-offline",
        liveRevision: 3,
        liveValue: "old-value",
        proposalIds: [],
        sharingGeneration: SHARING_GENERATION,
      }),
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });

    expect(harness.savePayloads).toHaveLength(1);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("keeps a cold save in Review when cached answers of the shown read disagree", async () => {
    const harness = makeSaveHarness({
      proposals: proposalForEdit("receipt-placeholder", 3, SHARING_GENERATION),
      shownCopies: [SHOWN_COPY, shownCopyFor(SHARING_GENERATION, 8)],
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });

    expect(harness.savePayloads).toHaveLength(1);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("uses the shown row OS for a cold environment-override save", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
      shownRows: [{ key: ITEM_KEY, os: "macos" }],
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-macos-value"));
    });

    expect(records()).toMatchObject([{ os: "macos" }]);
    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
  });

  it("states any when the shown copy has no row for the cold save", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
      shownRows: [],
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-any-value"));
    });

    expect(records()).toMatchObject([{ os: "any" }]);
    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
  });

  it("does not remember a cold save when shown answers disagree on its row OS", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
      shownCopies: [SHOWN_COPY, SHOWN_COPY],
      shownRowsByAnswer: [
        [{ key: ITEM_KEY, os: "macos" }],
        [{ key: ITEM_KEY, os: "linux" }],
      ],
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-disagreeing-value"));
    });

    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("does not remember a cold per-OS save from an older answer without rows", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
      shownCopies: [SHOWN_COPY],
      omitShownRowsByAnswer: [true],
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-older-computer-value"));
    });

    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("does not remember a save when only part of the service base was read", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: proposalForEdit("receipt-placeholder", 3, SHARING_GENERATION),
      failHosts: true,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });

    expect(harness.savePayloads).toHaveLength(1);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("keeps an older computer's unstamped save in Review", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: proposalForEdit("receipt-placeholder", 6, SHARING_GENERATION),
      shownCopies: [null],
      reviewAnswer: reviewAnswerForEdit({
        heldId: "held-newer-receipt-after-return",
        value: "saved-offline",
        liveRevision: 6,
        liveValue: "changed-elsewhere",
        proposalIds: [],
        sharingGeneration: SHARING_GENERATION,
      }),
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const readsAtPress = harness.authnRequests.length;

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });

    expect(harness.savePayloads).toHaveLength(1);
    expect(records()).toEqual([]);
    expect(reviewApplyRequests(harness)).toEqual([]);
    expect(harness.authnRequests).toHaveLength(readsAtPress);
  });

  it("keeps a cold save in Review when its receipt base conflicts with a later live revision", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      proposals: proposalForEdit("receipt-placeholder", 3, 17),
      shownCopies: [shownCopyFor(17, 7)],
      reviewAnswer: reviewAnswerForEdit({
        heldId: "held-cold-conflict",
        value: "saved-offline",
        liveRevision: 4,
        liveValue: "changed-elsewhere",
        proposalIds: [],
        sharingGeneration: 17,
      }),
      failHosts: true,
      failItems: true,
    });
    harness.state.reviewPostAnswer = {
      status: 409,
      text: JSON.stringify({ code: "revision_conflict", current: null }),
    };
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("saved-offline"));
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));

    expect(requestBody(reviewApplyRequests(harness)[0])).toMatchObject({
      revision: 9,
      expectedLiveRevision: 3,
    });
    await waitFor(() => expect(records()).toEqual([]));
    expect(harness.state.reviewAnswer.text).toContain("held-cold-conflict");
  });

  it.each([
    {
      label: "falls back to the any row",
      rows: [row("any", "old-any", 3)],
      expectedOs: "any",
    },
    {
      label: "uses the macOS row when one exists",
      rows: [row("any", "old-any", 3), row("macos", "old-macos", 3)],
      expectedOs: "macos",
    },
  ])("$label", async ({ rows: itemRows, expectedOs }) => {
    const harness = makeSaveHarness({ rows: itemRows });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(records()[0]?.os).toBe(expectedOs);
  });

  it.each([
    {
      label: "the value already matches authn",
      overrides: { rows: [row("macos", "same-value", 3)] },
      value: "same-value",
    },
    {
      label: "authn does not list the host",
      overrides: { hostListed: false },
      value: "new-value",
    },
    {
      label: "authn's host read fails",
      overrides: { failHosts: true },
      value: "new-value",
    },
  ])("still sends when $label", async ({ overrides, value }) => {
    const harness = makeSaveHarness(overrides);
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget(value));
    });

    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(records()).toEqual([]);
  });

  it("sends but does not follow a save sent on a different host", async () => {
    const harness = makeSaveHarness({});
    const { result } = renderHook(
      () => useSettingsSave(harness.client, ["env_override"]),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "env_override");
    const sent = vi.fn(() => Promise.resolve("host-answered"));

    const pending = await result.current(
      {
        method: "providers.setEnvOverride",
        request: setRequest("new-value"),
      },
      OTHER_HOST_ID,
      captureSettingsSaveOrigin(() => harness.environmentCloud()),
    );
    const answer = await sendFollowedSave(pending, sent, everyAnswerProposes);

    expect(answer).toBe("host-answered");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(records()).toEqual([]);
  });

  it("clears in-flight after the host answers and keeps its record", async () => {
    const harness = makeSaveHarness({});
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.getState().inFlight).toEqual({}),
    );

    expect(harness.saveRequests).toHaveLength(1);
    expect(records()).toHaveLength(1);
  });

  it("clears in-flight on a failed save, reports the error, and toasts it", async () => {
    const harness = makeSaveHarness({});
    harness.state.failSave = true;
    const toastError = vi.spyOn(toast, "error");
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await expect(
        result.current.mutateAsync(setTarget("new-value")),
      ).rejects.toBeDefined();
    });
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.getState().inFlight).toEqual({}),
    );

    expect(harness.saveRequests).toHaveLength(1);
    expect(records()).toHaveLength(1);
    expect(toastError).toHaveBeenCalled();
  });

  it("reads proposals after an answered save through the production mount", async () => {
    const harness = makeSaveHarness({ localHostId: HOST_ID });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const readsBeforeSave = harness.hostEvents.filter(
      (event) => event === "read:environment.proposals",
    ).length;
    expect(harness.hostEvents).not.toContain("answer:providers.setEnvOverride");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });
    await waitFor(() =>
      expect(
        harness.hostEvents.filter(
          (event) => event === "read:environment.proposals",
        ).length,
      ).toBeGreaterThan(readsBeforeSave),
    );

    const answerIndex = harness.hostEvents.indexOf(
      "answer:providers.setEnvOverride",
    );
    const proposalsReadIndex = harness.hostEvents.indexOf(
      "read:environment.proposals",
      answerIndex + 1,
    );
    expect(answerIndex).toBeGreaterThan(-1);
    expect(proposalsReadIndex).toBeGreaterThan(answerIndex);
    expect(
      harness.authnRequests.some((request) => request.method === "POST"),
    ).toBe(false);
  });

  describe("on a runner with no local host id", () => {
    const PROPOSAL_ID = "00000000-0000-4000-8000-000000000021";

    it("applies the hold of a save to a host the transport serves over the local socket", async () => {
      const harness = makeSaveHarness({
        localHostId: null,
        proposals: proposalForEdit(PROPOSAL_ID, 3, SHARING_GENERATION),
        reviewAnswer: reviewAnswerForEdit({
          heldId: "held-own-save",
          value: "new-value",
          liveRevision: 3,
          liveValue: "old-value",
          proposalIds: [],
          sharingGeneration: SHARING_GENERATION,
        }),
      });
      const { result } = renderHook(() => useEnvOverrideEditor(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");

      await act(async () => {
        await result.current.mutateAsync(setTarget("new-value"));
      });

      await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
      expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
        { revision: 9, expectedLiveRevision: 3 },
      ]);
      await waitFor(() => expect(records()).toEqual([]));
    });

    it("applies a remembered hold when the window opens, with no save", async () => {
      const harness = makeSaveHarness({
        localHostId: null,
        proposals: proposalForEdit("edit-remembered", 3, SHARING_GENERATION),
        reviewAnswer: reviewAnswerForEdit({
          heldId: "held-remembered-save",
          value: "new-value",
          liveRevision: 3,
          liveValue: "old-value",
          proposalIds: ["edit-remembered"],
          sharingGeneration: SHARING_GENERATION,
        }),
      });
      const remembered: SettingsSaveMemoryRecord = {
        editId: "edit-remembered",
        environmentId: ENVIRONMENT_ID,
        hostId: HOST_ID,
        sharingGeneration: SHARING_GENERATION,
        kind: "env_override",
        key: ITEM_KEY,
        os: "macos",
        operation: "put",
        valueDigest: await settingValueDigest({ value: "new-value" }),
        expectedLiveRevision: 3,
        writtenAt: Date.now(),
        unanswered: null,
        receiptBase: null,
      };
      window.localStorage.setItem(
        recordMapStorageKey(
          settingsSaveMemoryKey(ACCOUNT_A),
          remembered.editId,
        ),
        JSON.stringify(remembered),
      );

      render(harness.wrapper({ children: null }));

      await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
      expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
        { revision: 9, expectedLiveRevision: 3 },
      ]);
      expect(harness.saveRequests).toEqual([]);
      await waitFor(() => expect(records()).toEqual([]));
    });
  });

  it("aborts silently if the account switches while a put is hashed", async () => {
    const harness = makeSaveHarness({});
    const digest = deferred<string>();
    const digestSpy = vi
      .spyOn(environmentReview, "settingValueDigest")
      .mockReturnValue(digest.promise);
    const toastError = vi.spyOn(toast, "error");
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    let caught: unknown;
    let sending!: Promise<SetEnvOverrideResponse>;
    act(() => {
      sending = result.current.mutateAsync(setTarget("new-value"));
    });
    await waitFor(() => expect(digestSpy).toHaveBeenCalled());

    act(() => setAccount(ACCOUNT_B));
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
        settingsSaveMemoryKey(ACCOUNT_B),
      ),
    );
    await act(async () => {
      digest.resolve("held-digest");
      try {
        await sending;
      } catch (error) {
        caught = error;
      }
    });

    expect(caught).toBeInstanceOf(HostRequestAbortedError);
    expect(harness.saveRequests).toEqual([]);
    expect(records()).toEqual([]);
    expect(storedRows(ACCOUNT_A)).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("abandons a delete when the editor's account changed before preparation", async () => {
    const harness = makeSaveHarness({});
    const toastError = vi.spyOn(toast, "error");
    const { result } = renderHook(() => useProvidersDeleteEnvOverride(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    let deleting!: Promise<DeleteEnvOverrideResponse>;
    act(() => {
      setAccount(ACCOUNT_B);
      deleting = result.current.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
      });
    });
    let caught: unknown;
    await act(async () => {
      try {
        await deleting;
      } catch (error) {
        caught = error;
      }
    });
    expect(caught).toBeInstanceOf(HostRequestAbortedError);
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
        settingsSaveMemoryKey(ACCOUNT_B),
      ),
    );

    expect(harness.saveRequests).toEqual([]);
    expect(records()).toEqual([]);
    expect(storedRows(ACCOUNT_A)).toEqual([]);
    expect(storedRows(ACCOUNT_B)).toEqual([]);
    expect(toastError).not.toHaveBeenCalled();
  });

  it("remembers nothing and makes no read when saved while an opening read is still out", async () => {
    const itemsGate = deferred<EnvironmentTransportAnswer>();
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      itemsGate,
      shownCopies: [],
    });
    const { result } = renderHook(() => useProvidersDeleteEnvOverride(), {
      wrapper: harness.wrapper,
    });
    await harness.state.itemsStarted.promise;
    const readsAtPress = harness.authnRequests.length;

    await act(async () => {
      await result.current.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
      });
    });

    expect(harness.authnRequests).toHaveLength(readsAtPress);
    expect(harness.saveRequests).toEqual(["providers.deleteEnvOverride"]);
    expect(records()).toEqual([]);
    expect(storedRows(ACCOUNT_A)).toEqual([]);
    itemsGate.resolve({ status: 503, text: "" });
  });

  it("does not read A's applied row after the account switches to B", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 1)],
      localHostId: HOST_ID,
    });
    const applyAnswer = deferred<EnvironmentTransportAnswer>();
    harness.state.reviewPostGate = applyAnswer;
    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000053",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-account-a-save",
      value: "new-value",
      liveRevision: 1,
      liveValue: "old-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    let saving!: Promise<SetEnvOverrideResponse>;
    act(() => {
      saving = result.current.mutateAsync(setTarget("new-value"));
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
    const readsBeforeSwitch = itemReadCount();
    const checksBeforeApplyAnswer = harness.state.originSignInChecks;

    act(() => setAccount(ACCOUNT_B));
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
        settingsSaveMemoryKey(ACCOUNT_B),
      ),
    );
    // B's own session may start its base read during retargeting; let it start first.
    await waitFor(() =>
      expect(itemReadCount()).toBeGreaterThan(readsBeforeSwitch),
    );
    const readsAfterBRetarget = itemReadCount();
    harness.state.rows = [row("macos", "new-value", 2)];
    await act(async () => {
      applyAnswer.resolve({ status: 200, text: "" });
      await saving;
    });
    await waitFor(() =>
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforeApplyAnswer,
      ),
    );

    expect(itemReadCount()).toBe(readsAfterBRetarget);
    expect(records()).toEqual([]);
    expect(storedRows(ACCOUNT_A)).toHaveLength(1);
    expect(storedRows(ACCOUNT_B)).toEqual([]);
  });

  it("remembers and sends the save in the same account when no switch occurs", async () => {
    const harness = makeSaveHarness({});
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(useSettingsSaveMemoryStore.persist.getOptions().name).toBe(
      settingsSaveMemoryKey(ACCOUNT_A),
    );
    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(records()).toHaveLength(1);
  });

  it("remembers the selection from each shell mutation", async () => {
    const harness = makeSaveHarness({
      rowsByKind: {
        shell: [
          itemRow(
            { kind: "shell", key: "shell" },
            "macos",
            {
              path: "/bin/zsh",
              args: ["-l"],
            },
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
    await runShellCommand((callbacks) =>
      result.current.addShell("/bin/fish", callbacks),
    );
    await runShellCommand((callbacks) =>
      result.current.removeShell("/bin/zsh", callbacks),
    );
    await runShellCommand((callbacks) =>
      result.current.revertShellArgs("/bin/zsh", callbacks),
    );

    const selections = harness.savePayloads.map(({ request }) => {
      if (
        typeof request !== "object" ||
        request === null ||
        !("selection" in request)
      ) {
        throw new Error("Expected shell save to state its selection");
      }
      return request.selection;
    });
    const bash = { path: "/bin/bash", args: ["-x"] };
    const fish = {
      path: "/bin/fish",
      args: [...defaultShellArgs("/bin/fish")],
    };
    const zshDefault = {
      path: "/bin/zsh",
      args: [...defaultShellArgs("/bin/zsh")],
    };
    expect(harness.saveRequests).toEqual([
      "config.shell.set",
      "config.shell.add",
      "config.shell.remove",
      "config.shell.revertArgs",
    ]);
    expect(selections).toEqual([
      { kind: "shell", ...bash },
      { kind: "shell", ...fish },
      { kind: "system_default" },
      { kind: "shell", ...zshDefault },
    ]);
    expect(harness.recordsAtSend).toHaveLength(4);
    expect(harness.recordsAtSend[0]).toMatchObject({
      kind: "shell",
      key: "shell",
      os: "macos",
      operation: "put",
      valueDigest: await settingValueDigest(bash),
    });
    expect(harness.recordsAtSend[1]?.valueDigest).toBe(
      await settingValueDigest(fish),
    );
    expect(harness.recordsAtSend[2]).toMatchObject({
      kind: "shell",
      key: "shell",
      os: "macos",
      operation: "delete",
      valueDigest: null,
    });
    expect(harness.recordsAtSend[3]?.valueDigest).toBe(
      await settingValueDigest(zshDefault),
    );
  });

  describe("a shell save that states nothing", () => {
    const entries = [{ path: "/bin/bash", args: ["-x"] }];
    const followingSystemDefault: ConfigShellGetResponseV11 = {
      path: "/bin/zsh",
      args: ["-l"],
      synthesised: true,
      entries,
    };
    const otherShellSelected: ConfigShellGetResponseV11 = {
      path: "/bin/zsh",
      args: ["-l"],
      synthesised: false,
      entries,
    };

    async function saveShell(
      shellConfig: ConfigShellGetResponseV11,
      invoke: (
        controller: ShellConfigController,
        callbacks: ShellCallbacks,
      ) => void,
    ) {
      const harness = makeSaveHarness({
        localHostId: HOST_ID,
        shellConfig,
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
      await waitFor(() =>
        expect(result.current.config?.synthesised).toBe(
          shellConfig.synthesised,
        ),
      );
      await runShellCommand((callbacks) => invoke(result.current, callbacks));
      return harness;
    }

    async function settled(harness: SaveHarness): Promise<void> {
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      await waitFor(() =>
        expect(useSettingsSaveMemoryStore.getState().inFlight).toEqual({}),
      );
    }

    function expectLocalOnly(harness: SaveHarness, method: string): void {
      expect(harness.saveRequests).toEqual([method]);
      expect(harness.savePayloads[0]?.request).toMatchObject({
        selection: { kind: "not_stated" },
      });
      expect(harness.recordsAtSend).toEqual([null]);
      expect(records()).toEqual([]);
      expect(harness.hostRequests).not.toContain("environment.proposals");
    }

    it("sends new arguments for a computer that follows the system default as local only", async () => {
      const harness = await saveShell(followingSystemDefault, (c, cb) =>
        c.setShell({ path: null, args: ["-x"] }, cb),
      );
      await settled(harness);

      expectLocalOnly(harness, "config.shell.set");
      expect(harness.savePayloads[0]?.request).toMatchObject({
        path: null,
        args: ["-x"],
      });
    });

    it("states the selected shell for new arguments on a computer that has one", async () => {
      const harness = await saveShell(otherShellSelected, (c, cb) =>
        c.setShell({ path: null, args: ["-x"] }, cb),
      );

      expect(harness.savePayloads[0]?.request).toMatchObject({
        selection: { kind: "shell", path: "/bin/zsh", args: ["-x"] },
      });
      expect(harness.recordsAtSend[0]).not.toBeNull();
    });

    it.each([
      ["following the system default", followingSystemDefault, "/bin/zsh"],
      ["with another shell selected", otherShellSelected, "/bin/bash"],
    ])(
      "removes a shell that is not selected as local only on a computer %s",
      async (_label, shellConfig, path) => {
        const harness = await saveShell(shellConfig, (c, cb) =>
          c.removeShell(path, cb),
        );
        await settled(harness);

        expectLocalOnly(harness, "config.shell.remove");
      },
    );

    it.each([
      ["following the system default", followingSystemDefault, "/bin/zsh"],
      ["with another shell selected", otherShellSelected, "/bin/bash"],
    ])(
      "reverts the arguments of a shell that is not selected as local only on a computer %s",
      async (_label, shellConfig, path) => {
        const harness = await saveShell(shellConfig, (c, cb) =>
          c.revertShellArgs(path, cb),
        );
        await settled(harness);

        expectLocalOnly(harness, "config.shell.revertArgs");
      },
    );

    it("reads proposals after removing the selected shell, so the quiet cases above are not a missing read", async () => {
      const harness = await saveShell(otherShellSelected, (c, cb) =>
        c.removeShell("/bin/zsh", cb),
      );

      expect(harness.savePayloads[0]?.request).toMatchObject({
        selection: { kind: "system_default" },
      });
      expect(harness.recordsAtSend[0]).not.toBeNull();
      await waitFor(() =>
        expect(harness.hostRequests).toContain("environment.proposals"),
      );
    });
  });

  it("remembers the policy stated by pack policy callers", async () => {
    const packRow = itemRow(
      { kind: "pack_policy", key: "pack-a" },
      null,
      {
        pinnedVersion: "1.2.0",
        autoDownload: true,
      },
      3,
    );
    const harness = makeSaveHarness({
      rowsByKind: { pack_policy: [packRow] },
    });
    const { result } = renderHook(
      () => ({
        setPolicy: useProvidersSetPackPolicy(),
        useVersion: useProvidersUsePackVersion(null),
      }),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "pack_policy");

    await act(async () => {
      await result.current.setPolicy.mutateAsync({
        packId: "pack-a",
        autoDownload: false,
        policy: { pinnedVersion: "1.2.0", autoDownload: false },
      });
    });
    await act(async () => {
      await result.current.useVersion.mutateAsync({
        packId: "pack-a",
        version: "1.3.0",
        policy: { pinnedVersion: "1.3.0", autoDownload: true },
      });
    });
    await act(async () => {
      await result.current.useVersion.mutateAsync({
        packId: "pack-a",
        version: null,
        policy: { pinnedVersion: null, autoDownload: true },
      });
    });

    const policies = [
      { pinnedVersion: "1.2.0", autoDownload: false },
      { pinnedVersion: "1.3.0", autoDownload: true },
      { pinnedVersion: null, autoDownload: true },
    ] as const;
    expect(harness.saveRequests).toEqual([
      "providers.setPackPolicy",
      "providers.usePackVersion",
      "providers.usePackVersion",
    ]);
    expect(harness.recordsAtSend).toHaveLength(3);
    for (const [index, policy] of policies.entries()) {
      expect(harness.recordsAtSend[index]).toMatchObject({
        kind: "pack_policy",
        key: "pack-a",
        os: null,
        operation: "put",
        valueDigest: await settingValueDigest(policy),
      });
    }
  });

  it("remembers the managed profile after rename and recolor", async () => {
    const profileValue = {
      id: "p1",
      name: "Before",
      color: "#10b981",
      enabled: true,
    };
    const harness = makeSaveHarness({
      rowsByKind: {
        managed_profile: [
          itemRow(
            { kind: "managed_profile", key: MANAGED_PROFILE_KEY },
            null,
            profileValue,
            3,
          ),
        ],
      },
    });
    const { result } = renderHook(
      () => ({
        rename: useRenameProviderProfile(),
        recolor: useRecolorProviderProfile(),
        itemExists: useSettingsItemExists(harness.client, "managed_profile"),
      }),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "managed_profile");
    await expect(result.current.itemExists(MANAGED_PROFILE_KEY)).resolves.toBe(
      true,
    );
    await act(async () => {
      await result.current.rename.mutateAsync({
        providerId: "claude-code",
        profileId: "p1",
        label: "After",
        enabled: true,
        environmentProfileId: "p1",
      });
    });
    await act(async () => {
      await result.current.recolor.mutateAsync({
        providerId: "claude-code",
        profileId: "p1",
        accentColor: "#f97316",
        enabled: true,
        environmentProfileId: "p1",
      });
    });

    expect(harness.saveRequests).toEqual([
      "providers.setEnabled",
      "providers.setEnabled",
    ]);
    expect(
      harness.savePayloads.map(({ request }) => {
        if (
          typeof request !== "object" ||
          request === null ||
          !("profileAction" in request)
        ) {
          throw new Error("Expected profile save to state its action");
        }
        const { profileAction } = request;
        if (
          typeof profileAction !== "object" ||
          profileAction === null ||
          !("environmentProfileId" in profileAction)
        ) {
          throw new Error("Expected profile save action to name its profile");
        }
        const { environmentProfileId } = profileAction;
        if (
          environmentProfileId !== null &&
          typeof environmentProfileId !== "string"
        ) {
          throw new Error("Expected profile id to be a string or null");
        }
        return environmentProfileId;
      }),
    ).toEqual(["p1", "p1"]);
    expect(harness.recordsAtSend[0]).toMatchObject({
      kind: "managed_profile",
      key: MANAGED_PROFILE_KEY,
      os: null,
      operation: "put",
      valueDigest: await settingValueDigest({ ...profileValue, name: "After" }),
    });
    expect(harness.recordsAtSend[1]?.valueDigest).toBe(
      await settingValueDigest({ ...profileValue, color: "#f97316" }),
    );
  });

  it("keeps a disabled profile disabled through dialog rename and recolor", async () => {
    const profileValue = {
      id: "p1",
      name: "Before",
      color: null,
      enabled: false,
    };
    const profile = editableManagedProfile(false);
    const harness = makeSaveHarness({
      rowsByKind: {
        managed_profile: [
          itemRow(
            { kind: "managed_profile", key: MANAGED_PROFILE_KEY },
            null,
            profileValue,
            3,
          ),
        ],
      },
    });
    renderManagedProfileDialog(harness, profile);
    await waitForPreparedReads(harness, "managed_profile");

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "After" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(harness.saveRequests).toHaveLength(1));

    expect(harness.savePayloads[0]?.request).toMatchObject({
      enabled: false,
    });
    expect(harness.recordsAtSend[0]).toMatchObject({
      kind: "managed_profile",
      key: MANAGED_PROFILE_KEY,
      valueDigest: await settingValueDigest({ ...profileValue, name: "After" }),
    });

    fireEvent.click(screen.getByRole("button", { name: "Use color #f97316" }));
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(harness.saveRequests).toHaveLength(2));

    expect(harness.savePayloads[1]?.request).toMatchObject({
      enabled: false,
    });
    expect(harness.recordsAtSend[1]?.valueDigest).toBe(
      await settingValueDigest({ ...profileValue, color: "#f97316" }),
    );
  });

  it("keeps an enabled profile enabled through dialog rename", async () => {
    const profileValue = {
      id: "p1",
      name: "Before",
      color: null,
      enabled: true,
    };
    const profile = editableManagedProfile(true);
    const harness = makeSaveHarness({
      rowsByKind: {
        managed_profile: [
          itemRow(
            { kind: "managed_profile", key: MANAGED_PROFILE_KEY },
            null,
            profileValue,
            3,
          ),
        ],
      },
    });
    renderManagedProfileDialog(harness, profile);
    await waitForPreparedReads(harness, "managed_profile");

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "After" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(harness.saveRequests).toHaveLength(1));

    expect(harness.savePayloads[0]?.request).toMatchObject({
      enabled: true,
    });
  });

  it("applies its own hold while the host cannot be read, at the revision from the reopened editor", async () => {
    const proposal: EnvironmentProposalsResponse = {
      proposals: [
        {
          proposal: {
            proposalId: "00000000-0000-4000-8000-000000000001",
            environmentId: ENVIRONMENT_ID,
            hostId: HOST_ID,
            sharingGeneration: SHARING_GENERATION,
            kind: "env_override",
            key: ITEM_KEY,
            os: "macos",
            operation: "put",
            state: "proposed",
          },
          localOverride: false,
          deliveredRevision: 3,
          copy: SHOWN_COPY,
        },
      ],
    };
    const reviewAnswer: EnvironmentTransportAnswer = {
      status: 200,
      text: JSON.stringify({
        review: {
          hosts: [],
          needsYou: [
            {
              type: "held",
              heldId: "held-new-value",
              revision: 9,
              kind: "env_override",
              key: ITEM_KEY,
              os: "macos",
              hostId: HOST_ID,
              sharingGeneration: SHARING_GENERATION,
              hostName: "Local host",
              heldAt: 2,
              live: { revision: 4, value: { value: "advanced-live-value" } },
              op: "put",
              value: { value: "new-value" },
            },
          ],
        },
      }),
    };
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 3)],
      localHostId: HOST_ID,
      proposals: proposal,
      reviewAnswer,
    });
    const toastError = vi.spyOn(toast, "error");
    const toastSuccess = vi.spyOn(toast, "success");
    const firstEditor = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    expect(harness.hostRequests).not.toContain("environment.proposals");
    firstEditor.unmount();

    harness.state.rows = [row("macos", "advanced-live-value", 4)];
    const reopenedEditor = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    expect(harness.hostRequests).not.toContain("environment.proposals");

    act(() => harness.disconnectHost());
    await act(async () => {
      await reopenedEditor.result.current.mutateAsync(setTarget("new-value"));
    });
    expect(harness.recordsAtSend[0]?.expectedLiveRevision).toBe(4);

    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(1));
    expect(harness.hostRequests).not.toContain("environment.proposals");
    expect(requestBody(reviewApplyRequests(harness)[0])).toMatchObject({
      revision: 9,
      expectedLiveRevision: 4,
    });
    await waitFor(() => expect(records()).toEqual([]));
    expect(toastError).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("reopens an editor at the revision written by its previous save", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 1)],
      localHostId: HOST_ID,
    });
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    const firstEditor = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const readsAtFirstOpen = itemReadCount();
    const firstOwnRowRead = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(firstOwnRowRead);

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000031",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-first-reopen-save",
      value: "first-value",
      liveRevision: 1,
      liveValue: "old-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 2;
    harness.state.valueAfterApply = "first-value";
    await act(async () => {
      await firstEditor.result.current.mutateAsync(setTarget("first-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(records()).toEqual([]);
      expect(itemReadCount()).toBeGreaterThan(readsAtFirstOpen);
    });
    firstEditor.unmount();

    const readsBeforeReopen = itemReadCount();
    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000032",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-second-reopen-save",
      value: "second-value",
      liveRevision: 2,
      liveValue: "first-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 3;
    harness.state.valueAfterApply = "second-value";
    const reopenedEditor = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    await waitFor(() => {
      expect(itemReadCount()).toBeGreaterThan(readsBeforeReopen);
    });

    await act(async () => {
      await reopenedEditor.result.current.mutateAsync(
        setTarget("second-value"),
      );
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(2);
      expect(records()).toEqual([]);
    });

    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([1, 2]);
    expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
      { revision: 9, expectedLiveRevision: 1 },
      { revision: 9, expectedLiveRevision: 2 },
    ]);
    const checksBeforeEarlierRead = harness.state.originSignInChecks;
    firstOwnRowRead.resolve({
      status: 200,
      text: JSON.stringify({
        items: [row("macos", "first-value", 2)],
      }),
    });
    await waitFor(() => {
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforeEarlierRead,
      );
    });
  });

  async function runSetupConflict(
    secondSaveWhileApplyHeld: boolean,
  ): Promise<void> {
    const initialRow = itemRow(
      { kind: "setup_script", key: "setup" },
      "macos",
      { text: "original" },
      1,
    );
    const harness = makeSaveHarness({
      rowsByKind: { setup_script: [initialRow] },
      localHostId: HOST_ID,
    });
    harness.state.setupScripts = [
      { os: "macos", text: "original", revision: 1 },
    ];
    harness.state.proposals = setupProposalForEdit(
      "00000000-0000-4000-8000-000000000041",
    );
    harness.state.reviewAnswer = setupReviewAnswerForEdit(
      "held-script-a",
      "script A",
      1,
      "original",
    );
    const applyAnswer = deferred<EnvironmentTransportAnswer>();
    harness.state.reviewPostGate = applyAnswer;
    harness.state.reviewPostAnswer = {
      status: 409,
      text: JSON.stringify({
        code: "revision_conflict",
        current: itemRow(
          { kind: "setup_script", key: "setup" },
          "macos",
          { text: "teammate" },
          2,
        ),
      }),
    };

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
    const saveButton = screen.getByRole("button", { name: "Save" });
    fireEvent.change(scriptField, { target: { value: "script A" } });
    fireEvent.click(saveButton);
    await waitFor(() => {
      expect(harness.saveRequests).toEqual(["environment.setup.put"]);
      expect(reviewApplyRequests(harness)).toHaveLength(1);
    });

    fireEvent.change(scriptField, { target: { value: "script B" } });
    harness.state.rowsByKind = {
      ...harness.state.rowsByKind,
      setup_script: [
        itemRow(
          { kind: "setup_script", key: "setup" },
          "macos",
          { text: "teammate" },
          2,
        ),
      ],
    };

    if (secondSaveWhileApplyHeld) {
      harness.state.proposals = setupProposalForEdit(
        "00000000-0000-4000-8000-000000000042",
      );
      harness.state.reviewAnswer = setupReviewAnswerForEdit(
        "held-script-b",
        "script B",
        2,
        "teammate",
      );
      await waitFor(() =>
        expect(saveButton.hasAttribute("disabled")).toBe(false),
      );
      fireEvent.click(saveButton);
      await waitFor(() => expect(harness.saveRequests).toHaveLength(2));
      applyAnswer.resolve(harness.state.reviewPostAnswer);
      await waitFor(() => {
        expect(reviewApplyRequests(harness)).toHaveLength(2);
      });
    } else {
      applyAnswer.resolve(harness.state.reviewPostAnswer);
      await waitFor(() => expect(records()).toEqual([]));
      harness.state.proposals = setupProposalForEdit(
        "00000000-0000-4000-8000-000000000042",
      );
      harness.state.reviewAnswer = setupReviewAnswerForEdit(
        "held-script-b",
        "script B",
        2,
        "teammate",
      );
      await waitFor(() =>
        expect(saveButton.hasAttribute("disabled")).toBe(false),
      );
      fireEvent.click(saveButton);
      await waitFor(() => {
        expect(harness.saveRequests).toHaveLength(2);
        expect(reviewApplyRequests(harness)).toHaveLength(2);
      });
    }

    await waitFor(() => expect(records()).toEqual([]));
    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([1, 1]);
    expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
      { expectedLiveRevision: 1 },
      { expectedLiveRevision: 1 },
    ]);
  }

  it("settles a setup save the host answers local_only as not proposed, and reads no proposals for it", async () => {
    const harness = makeSaveHarness({
      rowsByKind: {
        setup_script: [
          itemRow(
            { kind: "setup_script", key: "setup" },
            "macos",
            { text: "original" },
            1,
          ),
        ],
      },
      localHostId: HOST_ID,
    });
    harness.state.setupScripts = [
      { os: "macos", text: "original", revision: 1 },
    ];
    harness.state.setupLocalOnly = true;
    render(harness.wrapper({ children: <MachineSetupSettingsPanel /> }));
    await waitFor(() => {
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/items?kind=setup_script"),
        ),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    // A remembered save is reconciled as its host connects, so the host proposes only from its answer on.
    const proposed = setupProposalForEdit(
      "00000000-0000-4000-8000-000000000051",
    );
    Object.defineProperty(harness.state, "proposals", {
      get: () =>
        harness.hostEvents.includes("answer:environment.setup.put")
          ? proposed
          : { proposals: [] },
    });
    harness.state.reviewAnswer = setupReviewAnswerForEdit(
      "held-local-only",
      "script A",
      1,
      "original",
    );
    const setupReads = (): number =>
      harness.hostRequests.filter((call) => call === "environment.setup.get")
        .length;
    const readsBeforeSave = setupReads();

    fireEvent.change(
      screen.getByRole("textbox", { name: "macOS setup script" }),
      { target: { value: "script A" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(harness.saveRequests).toEqual(["environment.setup.put"]);
      expect(setupReads()).toBeGreaterThan(readsBeforeSave);
    });
    await waitFor(() =>
      expect(useSettingsSaveMemoryStore.getState().inFlight).toEqual({}),
    );

    const answerIndex = harness.hostEvents.indexOf(
      "answer:environment.setup.put",
    );
    expect(answerIndex).toBeGreaterThan(-1);
    expect(harness.hostEvents.slice(answerIndex)).not.toContain(
      "read:environment.proposals",
    );
    expect(reviewApplyRequests(harness)).toEqual([]);
  });

  it("keeps a typed setup script on its original base when a teammate wins before apply", async () => {
    await runSetupConflict(false);
  });

  it("keeps the original base when a second script save starts while the first apply is held", async () => {
    await runSetupConflict(true);
  });

  it("moves the editor base only when a later reconcile applies its own hold", async () => {
    const harness = makeSaveHarness({ localHostId: HOST_ID });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    const readsAtOpen = itemReadCount();

    // The computer has not proposed the save yet: authn holds nothing for it.
    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000011",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = {
      status: 200,
      text: JSON.stringify({ review: null }),
    };
    harness.state.revisionAfterApply = 4;
    harness.state.valueAfterApply = "first-value";
    act(() => harness.disconnectHost());
    await act(async () => {
      await result.current.mutateAsync(setTarget("first-value"));
    });
    await waitFor(() => expect(records()).toHaveLength(1));
    expect(harness.hostRequests).not.toContain("environment.proposals");
    expect(reviewApplyRequests(harness)).toHaveLength(0);
    expect(itemReadCount()).toBe(readsAtOpen);

    const firstSave = harness.savePayloads[0];
    const firstProposalId = proposalIdFromSave(firstSave.request);
    harness.state.proposals = proposalForEdit(
      firstProposalId,
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-first-edit-after-connect",
      value: "first-value",
      liveRevision: 3,
      liveValue: "old-value",
      proposalIds: [firstProposalId],
      sharingGeneration: SHARING_GENERATION,
    });
    const ownRowRead = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(ownRowRead);
    act(() => harness.connectHost());
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen);
    });
    const checksBeforeOwnRowAnswer = harness.state.originSignInChecks;
    ownRowRead.resolve({
      status: 200,
      text: JSON.stringify({ items: [row("macos", "first-value", 4)] }),
    });
    await waitFor(() =>
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforeOwnRowAnswer,
      ),
    );

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000013",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-second-edit",
      value: "second-value",
      liveRevision: 4,
      liveValue: "first-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 5;
    harness.state.valueAfterApply = "second-value";
    await act(async () => {
      await result.current.mutateAsync(setTarget("second-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(2);
      expect(records()).toEqual([]);
    });

    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([3, 4]);
    expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
      { revision: 9, expectedLiveRevision: 3 },
      { revision: 9, expectedLiveRevision: 4 },
    ]);
  });

  it("uses the shown shell row OS for a cold shell save", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(
      () =>
        useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.config?.path).toBe("/bin/zsh"));

    await runShellCommand((callbacks) =>
      result.current.setShell({ path: "/bin/bash", args: ["-x"] }, callbacks),
    );

    expect(records()).toMatchObject([{ kind: "shell", os: "macos" }]);
    expect(harness.saveRequests).toEqual(["config.shell.set"]);
  });

  it("uses the shown row OS for a cold variable save", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
    });
    const { result } = renderHook(
      () =>
        useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.config?.path).toBe("/bin/zsh"));

    await runShellCommand((callbacks) =>
      result.current.setEnv(
        { key: ROW_ORDER_KEY, value: "from-editor" },
        callbacks,
      ),
    );

    expect(records()).toMatchObject([
      { kind: "variable", key: ROW_ORDER_KEY, os: "macos" },
    ]);
    expect(harness.saveRequests).toEqual(["config.env.set"]);
  });

  it("uses the shown row OS for a cold save of a variable named __proto__", async () => {
    const harness = makeSaveHarness({
      failHosts: true,
      failItems: true,
      shownRows: [{ key: "__proto__", os: "macos" }],
    });
    const { result } = renderHook(
      () =>
        useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
      { wrapper: harness.wrapper },
    );
    await waitFor(() => expect(result.current.config?.path).toBe("/bin/zsh"));

    await runShellCommand((callbacks) =>
      result.current.setEnv(
        { key: "__proto__", value: "from-editor" },
        callbacks,
      ),
    );

    expect(records()).toMatchObject([
      { kind: "variable", key: "__proto__", os: "macos" },
    ]);
    expect(harness.saveRequests).toEqual(["config.env.set"]);
  });

  it("keeps the opened base when a teammate changes the row before our own-row read", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "old-value", 1)],
      localHostId: HOST_ID,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    const readsAtOpen = itemReadCount();
    const ownRowRead = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(ownRowRead);
    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000051",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-own-edit-before-teammate",
      value: "own-value",
      liveRevision: 1,
      liveValue: "old-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 2;
    harness.state.valueAfterApply = "own-value";

    await act(async () => {
      await result.current.mutateAsync(setTarget("own-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen);
    });

    harness.state.rows = [row("macos", "teammate-value", 3)];
    const readResponsesBeforeRelease = harness.state.itemReadResponsesReturned;
    ownRowRead.resolve({
      status: 200,
      text: JSON.stringify({
        items: [row("macos", "teammate-value", 3)],
      }),
    });
    await waitFor(() => {
      expect(harness.state.itemReadResponsesReturned).toBeGreaterThan(
        readResponsesBeforeRelease,
      );
    });

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000052",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-second-edit-after-teammate",
      value: "second-value",
      liveRevision: 3,
      liveValue: "teammate-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.reviewPostAnswer = {
      status: 409,
      text: JSON.stringify({
        code: "revision_conflict",
        current: row("macos", "teammate-value", 3),
      }),
    };
    harness.state.revisionAfterApply = null;
    harness.state.valueAfterApply = null;
    await act(async () => {
      await result.current.mutateAsync(setTarget("second-value"));
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(2));

    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([1, 1]);
    expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
      { expectedLiveRevision: 1 },
      { expectedLiveRevision: 1 },
    ]);
  });

  async function runRowOrderingCase(
    firstOperation: "put" | "delete",
    secondOperation: "put" | "delete",
    finalExpectedRevision: number | null,
  ): Promise<void> {
    const harness = makeSaveHarness({
      rowsByKind: {
        variable: [
          itemRow(
            { kind: "variable", key: ROW_ORDER_KEY },
            "macos",
            { value: "original" },
            1,
          ),
        ],
      },
      localHostId: HOST_ID,
    });
    const { result } = renderHook(
      () =>
        useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "variable");
    await waitFor(() =>
      expect(harness.hostRequests).toContain("config.env.list"),
    );
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=variable"),
      ).length;
    const readsAtOpen = itemReadCount();
    const firstOwnRowRead = deferred<EnvironmentTransportAnswer>();
    const secondOwnRowRead = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(firstOwnRowRead, secondOwnRowRead);

    const firstValue = "first-write";
    const secondValue = "second-write";
    const firstRowsAfterApply =
      firstOperation === "put"
        ? [
            itemRow(
              { kind: "variable", key: ROW_ORDER_KEY },
              "macos",
              { value: firstValue },
              2,
            ),
          ]
        : [];
    harness.state.proposals = variableProposalForEdit(
      "00000000-0000-4000-8000-000000000071",
      firstOperation,
    );
    harness.state.reviewAnswer = variableReviewAnswerForEdit({
      heldId: "held-first-row-order-write",
      operation: firstOperation,
      heldValue: firstValue,
      liveRevision: 1,
      liveValue: "original",
    });
    harness.state.rowsByKindAfterApply = { variable: firstRowsAfterApply };
    await invokeShellSave((callbacks) => {
      if (firstOperation === "put") {
        result.current.setEnv(
          { key: ROW_ORDER_KEY, value: firstValue },
          callbacks,
        );
      } else {
        result.current.deleteEnv(ROW_ORDER_KEY, callbacks);
      }
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen);
    });

    const secondRowsAfterApply =
      secondOperation === "put"
        ? [
            itemRow(
              { kind: "variable", key: ROW_ORDER_KEY },
              "macos",
              { value: secondValue },
              3,
            ),
          ]
        : [];
    harness.state.proposals = variableProposalForEdit(
      "00000000-0000-4000-8000-000000000072",
      secondOperation,
    );
    harness.state.reviewAnswer = variableReviewAnswerForEdit({
      heldId: "held-second-row-order-write",
      operation: secondOperation,
      heldValue: secondValue,
      liveRevision: firstOperation === "put" ? 2 : null,
      liveValue: firstOperation === "put" ? firstValue : null,
    });
    harness.state.rowsByKindAfterApply = { variable: secondRowsAfterApply };
    await invokeShellSave((callbacks) => {
      if (secondOperation === "put") {
        result.current.setEnv(
          { key: ROW_ORDER_KEY, value: secondValue },
          callbacks,
        );
      } else {
        result.current.deleteEnv(ROW_ORDER_KEY, callbacks);
      }
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(2);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen + 1);
    });

    let signInChecks = harness.state.originSignInChecks;
    secondOwnRowRead.resolve({
      status: 200,
      text: JSON.stringify({ items: secondRowsAfterApply }),
    });
    await waitFor(() => {
      expect(harness.state.originSignInChecks).toBeGreaterThan(signInChecks);
    });

    signInChecks = harness.state.originSignInChecks;
    firstOwnRowRead.resolve({
      status: 200,
      text: JSON.stringify({ items: firstRowsAfterApply }),
    });
    await waitFor(() => {
      expect(harness.state.originSignInChecks).toBeGreaterThan(signInChecks);
    });

    harness.state.proposals = { proposals: [] };
    await act(async () => {
      await result.current.setEnvAsync({
        key: ROW_ORDER_KEY,
        value: "third-write",
      });
    });
    await waitFor(() => expect(harness.saveRequests).toHaveLength(3));
    expect(harness.recordsAtSend[2]?.expectedLiveRevision).toBe(
      finalExpectedRevision,
    );
  }

  it("keeps a later put's base when an earlier delete read answers last", async () => {
    await runRowOrderingCase("delete", "put", 3);
  });

  it("keeps a later delete's base when an earlier put read answers last", async () => {
    await runRowOrderingCase("put", "delete", null);
  });

  it("does not let an older own-row read move the editor base back", async () => {
    const harness = makeSaveHarness({
      rows: [row("macos", "initial-value", 1)],
      localHostId: HOST_ID,
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    const readsAtOpen = itemReadCount();
    const earlierRead = deferred<EnvironmentTransportAnswer>();
    const laterRead = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(earlierRead, laterRead);

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000061",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-first-own-write",
      value: "first-value",
      liveRevision: 1,
      liveValue: "initial-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 2;
    harness.state.valueAfterApply = "first-value";
    await act(async () => {
      await result.current.mutateAsync(setTarget("first-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen);
    });

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000062",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-second-own-write",
      value: "second-value",
      liveRevision: 2,
      liveValue: "first-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 3;
    harness.state.valueAfterApply = "second-value";
    await act(async () => {
      await result.current.mutateAsync(setTarget("second-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(2);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen + 1);
    });
    laterRead.resolve({
      status: 200,
      text: JSON.stringify({
        items: [row("macos", "second-value", 3)],
      }),
    });
    const checksBeforeLaterRead = harness.state.originSignInChecks;
    await waitFor(() => {
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforeLaterRead,
      );
    });

    const checksBeforeEarlierRead = harness.state.originSignInChecks;
    earlierRead.resolve({
      status: 200,
      text: JSON.stringify({
        items: [row("macos", "first-value", 2)],
      }),
    });
    await waitFor(() => {
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforeEarlierRead,
      );
    });

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000063",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-third-own-write",
      value: "third-value",
      liveRevision: 3,
      liveValue: "second-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 4;
    harness.state.valueAfterApply = "third-value";
    await act(async () => {
      await result.current.mutateAsync(setTarget("third-value"));
    });
    await waitFor(() => expect(reviewApplyRequests(harness)).toHaveLength(3));

    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([1, 1, 3]);
    expect(reviewApplyRequests(harness).map(requestBody)).toMatchObject([
      { expectedLiveRevision: 1 },
      { expectedLiveRevision: 1 },
      { expectedLiveRevision: 3 },
    ]);
  });

  it("keeps an external change visible to a second edit in the same editor", async () => {
    const harness = makeSaveHarness({ localHostId: HOST_ID });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    const itemReadCount = (): number =>
      harness.authnRequests.filter((request) =>
        request.url.includes("/items?kind=env_override"),
      ).length;
    const readsAtOpen = itemReadCount();

    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000021",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-own-edit",
      value: "own-value",
      liveRevision: 3,
      liveValue: "old-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.revisionAfterApply = 4;
    harness.state.valueAfterApply = "own-value";
    await act(async () => {
      await result.current.mutateAsync(setTarget("own-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(1);
      expect(records()).toEqual([]);
      expect(itemReadCount()).toBeGreaterThan(readsAtOpen);
    });

    harness.state.rows = [row("macos", "other-device-value", 5)];
    harness.state.proposals = proposalForEdit(
      "00000000-0000-4000-8000-000000000022",
      3,
      SHARING_GENERATION,
    );
    harness.state.reviewAnswer = reviewAnswerForEdit({
      heldId: "held-second-edit",
      value: "second-value",
      liveRevision: 5,
      liveValue: "other-device-value",
      proposalIds: [],
      sharingGeneration: SHARING_GENERATION,
    });
    harness.state.reviewPostAnswer = {
      status: 409,
      text: JSON.stringify({
        code: "revision_conflict",
        current: row("macos", "other-device-value", 5),
      }),
    };
    harness.state.revisionAfterApply = null;
    harness.state.valueAfterApply = null;
    await act(async () => {
      await result.current.mutateAsync(setTarget("second-value"));
    });
    await waitFor(() => {
      expect(reviewApplyRequests(harness)).toHaveLength(2);
      expect(records()).toEqual([]);
    });

    expect(
      harness.recordsAtSend.map((record) => record?.expectedLiveRevision),
    ).toEqual([3, 4]);
    const secondApplyRequest = reviewApplyRequests(harness).at(1);
    expect(secondApplyRequest).toBeDefined();
    expect(
      secondApplyRequest === undefined
        ? undefined
        : requestBody(secondApplyRequest),
    ).toMatchObject({
      revision: 9,
      expectedLiveRevision: 4,
    });
  });
});
