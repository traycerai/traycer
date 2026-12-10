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
import { useRef, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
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
import { EXPECTED_HOST_ID_HEADER } from "@traycer-clients/shared/environment/expected-host";
import type { EnvironmentProposalsResponse } from "@traycer/protocol/host/environment/settings-proposals";
import type { ConfigShellGetResponseV11 } from "@traycer/protocol/host/config/index";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { configAgentMemoriesGetUpgradeV10ToV11 } from "@traycer/protocol/host/config/contracts";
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
  ProvidersListEnvironmentItems,
} from "@traycer/protocol/host/provider-schemas";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderMcpServer,
} from "@traycer/protocol/host/provider-native-schemas";
import * as settingsSaveMapping from "@traycer/protocol/host/environment/settings-save-mapping";
import { useProvidersDeleteEnvOverride } from "@/hooks/providers/use-providers-delete-env-override-mutation";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersUsePackVersion } from "@/hooks/providers/use-providers-use-pack-version-mutation";
import { useRenameProviderProfile } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { useRemoveProviderProfileForClient } from "@/hooks/providers/use-remove-provider-profile-mutation";
import { useProvidersMcpMutate } from "@/hooks/providers/use-providers-mcp-mutate-mutation";
import { useRpcShellConfigController } from "@/components/settings/panels/shell/use-rpc-shell-config-controller";
import { wasRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  SettingsSaveSignInEndedError,
  sendFollowedSave,
} from "@/lib/environment/settings-save-follow";
import { useSettingsSave } from "@/hooks/environment/use-settings-save";
import {
  newSettingsSaveEditor,
  SettingsSaveEditorContext,
} from "@/providers/settings-save-editor-context";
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
import { useAuthStore } from "@/stores/auth/auth-store";
import { ProfileEditDialog } from "@/components/settings/panels/provider-profile-edit-dialog";
import { EnvOverrideEditor } from "@/components/settings/panels/env-override-editor";
import { AgentMemoriesSettingsPanel } from "@/components/settings/panels/agent-memories-settings-panel";
import { AGENT_MEMORIES } from "@/components/settings/panels/agent-memories.definitions";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { TooltipProvider } from "@/components/ui/tooltip";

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
  memoryItemRevision: number | null | "unavailable" | undefined;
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
  originSignInChecks: number;
  itemReadResponsesReturned: number;
  /** The service's answer to an item put or delete; null answers it saved. */
  itemWriteAnswer: EnvironmentTransportAnswer | null;
  /** The computer's provider rows, as its `providers.list` answers them. */
  listedProviders: ProviderCliState[];
  /** The items the computer names for its acts; undefined as a computer before 10.15 answers. */
  listedEnvironmentItems: ProvidersListEnvironmentItems | undefined;
  /** The global MCP servers the computer's MCP list answers; null answers none. */
  listedMcpServers: ProviderMcpServer[] | null;
  /** Holds the next `providers.list` answer, read before the hold, until it resolves. */
  providersListGate: Deferred<void> | null;
  /** The environment the computer is in, which a write naming it must address. */
  hostEnvironmentId: string;
  /** The service keeps each write at the next revision and refuses one over any other. */
  serviceKeepsWrites: boolean;
  /** The computer's `providers.list` fails. */
  failProvidersList: boolean;
  /** The service's read of this kind's rows fails. */
  failItemKind: string | null;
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
  if (kind === state.failItemKind) return { status: 503, text: "" };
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

const keptWriteSchema = z.object({
  key: z.string(),
  revision: z.number().nullable(),
  value: z.json().optional(),
});

/** A write to a row the service holds, kept as `serviceKeepsWrites` says. */
function keptWrite(
  request: EnvironmentTransportRequest,
  state: MutableAuthnState,
): EnvironmentTransportAnswer {
  const kind = new URL(request.url).pathname.split("/").at(-1) ?? "";
  const body = keptWriteSchema.parse(requestBody(request));
  const rows = state.rowsByKind[kind] ?? [];
  const current = rows.find((candidate) => candidate.key === body.key);
  if (current === undefined || current.revision !== body.revision) {
    return {
      status: 409,
      text: JSON.stringify({
        code: "revision_conflict",
        current: current ?? null,
      }),
    };
  }
  const others = rows.filter((candidate) => candidate !== current);
  if (request.method === "DELETE" || body.value === undefined) {
    state.rowsByKind = { ...state.rowsByKind, [kind]: others };
    return { status: 204, text: "" };
  }
  const revision = current.revision + 1;
  state.rowsByKind = {
    ...state.rowsByKind,
    [kind]: [...others, { ...current, value: body.value, revision }],
  };
  return {
    status: 200,
    text: JSON.stringify({ item: null, replayed: false, revision }),
  };
}

function makeSaveHarness(overrides: {
  readonly memoryItemRevision?: number | null | "unavailable" | undefined;
  readonly memoryGetMinor?: number | undefined;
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
    memoryItemRevision: overrides.memoryItemRevision,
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
    originSignInChecks: 0,
    itemReadResponsesReturned: 0,
    itemWriteAnswer: null,
    listedProviders: [providerMutationState(PROVIDER_ID)],
    listedEnvironmentItems: undefined,
    listedMcpServers: null,
    providersListGate: null,
    hostEnvironmentId: ENVIRONMENT_ID,
    serviceKeepsWrites: false,
    failProvidersList: false,
    failItemKind: null,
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
        if (
          request.headers[EXPECTED_HOST_ID_HEADER] === HOST_ID &&
          !request.url.includes(`/environments/${state.hostEnvironmentId}/`)
        ) {
          return {
            status: 409,
            text: JSON.stringify({ code: "host_not_bound" }),
          };
        }
        if (state.serviceKeepsWrites) return keptWrite(request, state);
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
        return {
          ...hostBinding,
          environment: {
            ...hostBinding.environment,
            environmentId: state.hostEnvironmentId,
          },
        };
      },
      "environment.readNow": () => {
        hostEvents.push("request:environment.readNow");
        return { applied: true };
      },
      "config.agentMemories.get": () => {
        const read = {
          enabled: false,
          revision: 1,
          environmentId: ENVIRONMENT_ID,
        };
        if (overrides.memoryGetMinor === 0)
          return configAgentMemoriesGetUpgradeV10ToV11.upgradeResponse(read);
        return {
          ...read,
          ...(state.memoryItemRevision === undefined
            ? {}
            : { itemRevision: state.memoryItemRevision }),
        };
      },
      "config.agentMemories.set": (request) => {
        captureSave("config.agentMemories.set", request);
        return {
          enabled: request.enabled,
          state: "saved",
          revision: 2,
          environmentId: ENVIRONMENT_ID,
          uploadId: null,
        };
      },
      "providers.list": async (request) => {
        hostEvents.push("request:providers.list");
        if (state.failProvidersList) throw new Error("Test list failed");
        const answer: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
          providers: state.listedProviders,
          native:
            request.native?.kind === "mcp" && state.listedMcpServers !== null
              ? {
                  ok: true,
                  kind: "mcp",
                  servers: state.listedMcpServers,
                  notices: [],
                }
              : null,
          ...(state.listedEnvironmentItems === undefined
            ? {}
            : { environmentItems: state.listedEnvironmentItems }),
        };
        const gate = state.providersListGate;
        state.providersListGate = null;
        if (gate !== null) await gate.promise;
        return answer;
      },
      "environment.proposals": () => {
        hostRequests.push("environment.proposals");
        hostEvents.push("read:environment.proposals");
        return state.proposals;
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
    "config.agentMemories.get": {
      major: 1,
      minor: overrides.memoryGetMinor ?? 1,
    },
    "config.agentMemories.set": { major: 1, minor: 0 },
    "environment.status": { major: 1, minor: 1 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.readNow": { major: 1, minor: 0 },
    "providers.list": { major: 10, minor: 15 },
    "providers.setEnvOverride": { major: 2, minor: 2 },
    "providers.deleteEnvOverride": { major: 2, minor: 1 },
    "environment.proposals": { major: 1, minor: 0 },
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
    // The harness signs in through the auth store, so its press and its
    // memory read the account from there.
    chosenSignIn: () => ({
      ...AuthService.prototype.chosenSignIn.call(authService),
      userId: useAuthStore.getState().contextMetadata?.userId ?? null,
    }),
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

/** The answer to a save the service took, for a case whose save stays on the computer. */
function notSavedByTheService(): Promise<never> {
  return Promise.reject(new Error("The save was written to the service"));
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

const NO_ROW_NOTES: ReadonlyMap<string, ReactNode> = new Map();

/** The real env-override editor, saving through the real set-override mutation. */
function EnvOverridePage(): ReactNode {
  const typed = useRef<string | null>(null);
  const setOverride = useProvidersSetEnvOverride(
    () => typed.current,
    () => undefined,
  );
  return (
    <EnvOverrideEditor
      overrides={[]}
      disabled={false}
      rowNotes={NO_ROW_NOTES}
      staleRefusal={null}
      namePlaceholder="OPENAI_API_KEY"
      emptyLabel="No environment variables."
      onCommit={async (_oldKey, key, value) => {
        typed.current = value;
        await setOverride.mutateAsync({
          providerId: PROVIDER_ID,
          key,
          executableWriteGrant: null,
        });
      }}
      onDelete={() => undefined}
    />
  );
}

/** Renders the page with a variable typed in and its Apply button ready. */
function renderEnvOverridePage(harness: SaveHarness): {
  readonly apply: () => void;
  readonly closePage: () => void;
} {
  const view = render(harness.wrapper({ children: <EnvOverridePage /> }));
  fireEvent.click(screen.getByRole("button", { name: "Add a variable" }));
  fireEvent.change(screen.getByLabelText("New variable name"), {
    target: { value: "CODEX_API_KEY" },
  });
  fireEvent.change(screen.getByLabelText("New variable value"), {
    target: { value: "new-value" },
  });
  return {
    apply: () =>
      fireEvent.click(screen.getByRole("button", { name: "Apply variable" })),
    closePage: () => view.rerender(harness.wrapper({ children: null })),
  };
}

/** The same account signing out, then in again. */
function signOutAndReenterSameAccount(): void {
  act(() => {
    authIdentityGeneration += 1;
    useAuthStore.getState().setSignedOut();
  });
  act(() => {
    authIdentityGeneration += 1;
    setAccount(ACCOUNT_A);
  });
}

/** The same account signing out and in again within one render batch. */
function reenterSameAccountNow(): void {
  authIdentityGeneration += 1;
  useAuthStore.getState().setSignedOut();
  authIdentityGeneration += 1;
  setAccount(ACCOUNT_A);
}

/** The save's own mutation has ended, however it ended. */
async function waitForSaveToEnd(harness: SaveHarness): Promise<void> {
  await waitFor(() => {
    const mutations = harness.queryClient.getMutationCache().getAll();
    expect(mutations.length).toBeGreaterThan(0);
    expect(
      mutations.every((mutation) => mutation.state.status !== "pending"),
    ).toBe(true);
  });
}

function expectNothingSent(harness: SaveHarness): void {
  expect(harness.saveRequests).toEqual([]);
  expect(itemWrites(harness)).toEqual([]);
}

const ENV_FAILED_TOAST = "Couldn't save the variable.";
const ENV_FAILED_LINE = "Couldn't save this variable.";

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

describe("Memories on a computer running a team environment", () => {
  it("uses an initialized missing item as a null revision", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: null,
    });
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    expect(itemWrites(harness)).toHaveLength(1);
    expect(
      keptWriteSchema.parse(itemWrites(harness)[0]?.body).revision,
    ).toBeNull();
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
  });

  it("does not send a save after its pressed sign-in ends", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
    });
    const hostsGate = deferred<EnvironmentTransportAnswer>();
    const hostReadStarted = deferred<void>();
    const transport = harness.cloud.transport;
    vi.spyOn(harness.cloud, "transport").mockImplementation((request) => {
      if (request.url.includes("/hosts?include=binding")) {
        hostReadStarted.resolve(undefined);
        return hostsGate.promise;
      }
      return transport(request);
    });
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await hostReadStarted.promise;
    const checksBeforePress = harness.state.originSignInChecks;
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(harness.state.originSignInChecks).toBeGreaterThan(
        checksBeforePress,
      ),
    );
    act(() => setAccount(ACCOUNT_B));
    act(() => hostsGate.resolve(hostListAnswer(harness.state)));
    await waitForSaveToEnd(harness);
    expectNothingSent(harness);
  });

  it("keeps the service role refusal and does not retry it on the computer", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
    });
    harness.state.itemWriteAnswer = { status: 403, text: "" };
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    const mutation = harness.queryClient.getMutationCache().getAll().at(-1);
    expect(mutation?.state.error).toMatchObject({ code: "E_ROLE_FORBIDDEN" });
    expect(itemWrites(harness)).toHaveLength(1);
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
  });

  it("saves the displayed revision while the service item list is pending", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
    });
    const itemsGate = deferred<EnvironmentTransportAnswer>();
    harness.state.itemReadGates.push(itemsGate);
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitFor(() =>
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/items?kind=agent_memory"),
        ),
      ).toBe(true),
    );
    fireEvent.click(toggle);
    await waitFor(() => expect(itemWrites(harness)).toHaveLength(1));
    expect(keptWriteSchema.parse(itemWrites(harness)[0]?.body).revision).toBe(
      1,
    );
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
    act(() =>
      itemsGate.resolve({ status: 200, text: JSON.stringify({ items: [] }) }),
    );
    await waitForSaveToEnd(harness);
  });

  it("writes the shown item revision through the service while the computer remains bound", async () => {
    const memory = itemRow(
      { kind: "agent_memory", key: "memory" },
      "any",
      { enabled: false },
      1,
    );
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
      rowsByKind: { agent_memory: [memory] },
    });
    harness.state.serviceKeepsWrites = true;
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    expect(itemWrites(harness)).toHaveLength(1);
    const write = harness.authnRequests.find(
      (request) => request.method === "PUT" && request.url.includes("/items/"),
    );
    if (write === undefined) throw new Error("expected the service write");
    expect(write.url).toContain(`/environments/${ENVIRONMENT_ID}/items/`);
    expect(write.headers[EXPECTED_HOST_ID_HEADER]).toBe(HOST_ID);
    expect(keptWriteSchema.parse(itemWrites(harness)[0]?.body)).toMatchObject({
      revision: 1,
      value: { enabled: true },
    });
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
  });

  it("does not write locally if the computer leaves before the save", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
    });
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    harness.state.hostEnvironmentId = "another-environment";
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
    expect(
      harness.authnRequests.some(
        (request) =>
          request.headers[EXPECTED_HOST_ID_HEADER] === HOST_ID &&
          request.method === "PUT",
      ),
    ).toBe(true);
  });

  it("refuses a stale edit when the service changes away and back from the value shown", async () => {
    const memoryRow = (revision: number, enabled: boolean): AuthnItemRow =>
      itemRow(
        { kind: "agent_memory", key: "memory" },
        "any",
        { enabled },
        revision,
      );
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryItemRevision: 1,
      rowsByKind: { agent_memory: [memoryRow(3, false)] },
    });
    harness.state.serviceKeepsWrites = true;
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    expect(itemWrites(harness)).toHaveLength(1);
    expect(keptWriteSchema.parse(itemWrites(harness)[0]?.body).revision).toBe(
      1,
    );
    expect(harness.saveRequests).not.toContain("config.agentMemories.set");
    expect(harness.state.rowsByKind.agent_memory).toEqual([
      memoryRow(3, false),
    ]);
  });

  it.each(["unavailable", undefined] as const)(
    "does not send a newer host's bound save without an item baseline (%s)",
    async (memoryItemRevision) => {
      const harness = makeSaveHarness({
        ownerKind: "organization",
        memoryGetMinor: 1,
        memoryItemRevision,
      });
      render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
      const toggle = await screen.findByRole("switch", {
        name: AGENT_MEMORIES.definitions.traycerMemories.label,
      });
      await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
      await waitForPreparedReads(harness, "agent_memory");
      fireEvent.click(toggle);
      await waitForSaveToEnd(harness);
      expectNothingSent(harness);
    },
  );

  it("keeps an older computer's save on its existing host route", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      memoryGetMinor: 0,
    });
    render(harness.wrapper({ children: <AgentMemoriesSettingsPanel /> }));
    const toggle = await screen.findByRole("switch", {
      name: AGENT_MEMORIES.definitions.traycerMemories.label,
    });
    await waitFor(() => expect(toggle.hasAttribute("disabled")).toBe(false));
    await waitForPreparedReads(harness, "agent_memory");
    fireEvent.click(toggle);
    await waitForSaveToEnd(harness);
    expect(harness.saveRequests).toEqual(["config.agentMemories.set"]);
    expect(itemWrites(harness)).toEqual([]);
  });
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

  it("keeps an account's rename on a computer too old to name its item", async () => {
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

  it("keeps an MCP server remove on a computer too old to name its item", async () => {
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
    const answer = await sendFollowedSave(pending, sent, notSavedByTheService);

    expect(answer).toBe("host-answered");
    expect(itemWrites(harness)).toEqual([]);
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

  describe("by the item the computer names", () => {
    const NAMED_PROFILE_KEY = "claude:named-profile";
    const PROFILE_VALUE = {
      id: "named-profile",
      name: "Before",
      color: "#10b981",
      enabled: true,
    };

    const IN_ENVIRONMENT: ProvidersListEnvironmentItems["placement"] = {
      kind: "environment",
      environmentId: ENVIRONMENT_ID,
    };

    /** The computer, at `placement`, names `NAMED_PROFILE_KEY` for the account `p1`. */
    function namedProfileItems(
      renames: boolean,
      placement: ProvidersListEnvironmentItems["placement"],
    ): ProvidersListEnvironmentItems {
      return {
        placement,
        profiles: [
          {
            providerId: "claude-code",
            profileId: "p1",
            itemKey: NAMED_PROFILE_KEY,
            renames,
          },
        ],
        mcpServers: [],
      };
    }

    function namedProfileHarness(renames: boolean): SaveHarness {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rowsByKind: {
          managed_profile: [
            itemRow(
              { kind: "managed_profile", key: MANAGED_PROFILE_KEY },
              null,
              { ...PROFILE_VALUE, id: "p1" },
              3,
            ),
            itemRow(
              { kind: "managed_profile", key: NAMED_PROFILE_KEY },
              null,
              PROFILE_VALUE,
              5,
            ),
          ],
        },
      });
      harness.state.listedProviders = [providerMutationState("claude-code")];
      harness.state.listedEnvironmentItems = namedProfileItems(
        renames,
        IN_ENVIRONMENT,
      );
      return harness;
    }

    const RENAME = {
      providerId: "claude-code",
      profileId: "p1",
      label: "After",
      enabled: true,
      environmentProfileId: "p1",
    } as const;

    it("writes an account's rename to the item the computer names, not the one its list row suggests", async () => {
      const harness = namedProfileHarness(true);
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

      expect(itemWrites(harness)).toEqual([
        {
          method: "PUT",
          body: {
            key: NAMED_PROFILE_KEY,
            os: null,
            value: { ...PROFILE_VALUE, name: "After" },
            revision: 5,
            upload: null,
          },
        },
      ]);
      expect(saveOrder(harness)).toEqual([
        "request:providers.list",
        "write:PUT",
        "request:environment.readNow",
        "request:providers.list",
      ]);
      expect(harness.saveRequests).toEqual([]);
    });

    it("keeps a rename the computer edits no item for on the computer", async () => {
      const harness = namedProfileHarness(false);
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

    it("deletes an account's named item at the service, and leaves a folder the computer kept to it", async () => {
      const harness = namedProfileHarness(true);
      harness.state.listedProviders = [
        {
          ...providerMutationState("claude-code"),
          profiles: [editableManagedProfile(true)],
        },
      ];
      const { result } = renderHook(
        () => useRemoveProviderProfileForClient(harness.client),
        { wrapper: harness.wrapper },
      );
      await waitForPreparedReads(harness, "managed_profile");

      await act(async () => {
        await result.current.mutateAsync({
          providerId: "claude-code",
          profileId: "p1",
        });
      });

      expect(itemWrites(harness)).toEqual([
        {
          method: "DELETE",
          body: {
            key: NAMED_PROFILE_KEY,
            os: null,
            revision: 5,
            upload: null,
          },
        },
      ]);
      expect(harness.saveRequests).toEqual([]);
    });

    function removeThroughDialog(): void {
      fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
      fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    }

    const LEFT =
      "These settings no longer apply to this computer. Nothing was saved.";
    const NOT_READ_YET =
      "This computer hasn't read your configuration yet. Try again in a moment.";

    it.each([
      {
        label: "in another environment",
        placement: { kind: "environment", environmentId: "environment-b" },
        hostListed: true,
        message: LEFT,
      },
      {
        label: "in no environment",
        placement: { kind: "none" },
        hostListed: true,
        message: LEFT,
      },
      {
        label: "in no environment, which the old one no longer lists",
        placement: { kind: "none" },
        hostListed: false,
        message: LEFT,
      },
      {
        label: "not settled yet",
        placement: { kind: "unsettled" },
        hostListed: true,
        message: NOT_READ_YET,
      },
      {
        label: "not settled yet, which the old environment no longer lists",
        placement: { kind: "unsettled" },
        hostListed: false,
        message: NOT_READ_YET,
      },
    ] as const)(
      "sends an account's Remove nowhere when its computer is $label",
      async ({ placement, hostListed, message }) => {
        const harness = namedProfileHarness(true);
        harness.state.hostListed = hostListed;
        harness.state.listedEnvironmentItems = namedProfileItems(
          true,
          placement,
        );
        const profile = editableManagedProfile(true);
        harness.state.listedProviders = [
          { ...providerMutationState("claude-code"), profiles: [profile] },
        ];
        const toastError = vi.spyOn(toast, "error");
        renderManagedProfileDialog(harness, profile);
        await waitForPreparedReads(harness, "managed_profile");

        removeThroughDialog();

        await waitFor(() => expect(toastError).toHaveBeenCalledWith(message));
        expect(toastError).not.toHaveBeenCalledWith("Couldn't remove profile.");
        expect(itemWrites(harness)).toEqual([]);
        expect(harness.saveRequests).toEqual([]);
      },
    );

    it("says the account could not be removed when its sign-in ended while the computer's list was read, and writes nothing", async () => {
      const harness = namedProfileHarness(true);
      const profile = editableManagedProfile(true);
      harness.state.listedProviders = [
        { ...providerMutationState("claude-code"), profiles: [profile] },
      ];
      const toastError = vi.spyOn(toast, "error");
      renderManagedProfileDialog(harness, profile);
      await waitForPreparedReads(harness, "managed_profile");
      const listAnswered = deferred<void>();
      harness.state.providersListGate = listAnswered;

      removeThroughDialog();
      await waitFor(() => expect(harness.state.providersListGate).toBeNull());
      signOutAndReenterSameAccount();
      listAnswered.resolve(undefined);

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith("Couldn't remove profile."),
      );
      expect(screen.getByText("Couldn't remove profile.")).toBeTruthy();
      expect(screen.queryByText(/sign-in ended/)).toBeNull();
      expect(itemWrites(harness)).toEqual([]);
      expect(harness.saveRequests).toEqual([]);
    });

    it.each([
      {
        label: "its list fails",
        fail: (state: MutableAuthnState) => {
          state.failProvidersList = true;
        },
      },
      {
        label: "the service's read of the item fails",
        fail: (state: MutableAuthnState) => {
          state.failItemKind = "managed_profile";
        },
      },
      {
        label: "the service holds no row of the item it names",
        fail: (state: MutableAuthnState) => {
          state.rowsByKind = { managed_profile: [] };
        },
      },
    ])("sends an account's Remove nowhere when $label", async ({ fail }) => {
      const harness = namedProfileHarness(true);
      harness.state.listedProviders = [
        {
          ...providerMutationState("claude-code"),
          profiles: [editableManagedProfile(true)],
        },
      ];
      fail(harness.state);
      const { result } = renderHook(
        () => useRemoveProviderProfileForClient(harness.client),
        { wrapper: harness.wrapper },
      );
      await waitForPreparedReads(harness, "managed_profile");

      let failure: unknown = null;
      await act(async () => {
        await result.current
          .mutateAsync({ providerId: "claude-code", profileId: "p1" })
          .catch((error: unknown) => {
            failure = error;
          });
      });

      expect(failure).toBeInstanceOf(HostRpcError);
      expect(failure).toHaveProperty("message", "Couldn't remove profile.");
      expect(itemWrites(harness)).toEqual([]);
      expect(harness.saveRequests).toEqual([]);
    });

    it("saves nothing once the computer leaves the environment while the save is held", async () => {
      const harness = namedProfileHarness(true);
      harness.state.serviceKeepsWrites = true;
      const { result } = renderHook(() => useRenameProviderProfile(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "managed_profile");
      const rowsBefore = harness.state.rowsByKind;
      const listAnswered = deferred<void>();
      harness.state.providersListGate = listAnswered;

      let failure: unknown = null;
      const saving = result.current
        .mutateAsync(RENAME)
        .catch((error: unknown) => {
          failure = error;
        });
      await waitFor(() =>
        expect(harness.hostEvents).toContain("request:providers.list"),
      );
      harness.state.hostEnvironmentId = "environment-b";
      listAnswered.resolve(undefined);
      await act(async () => {
        await saving;
      });

      expect(failure).toBeInstanceOf(HostRpcError);
      expect(failure).toHaveProperty(
        "message",
        "These settings no longer apply to this computer. Nothing was saved.",
      );
      expect(itemWrites(harness)).toHaveLength(1);
      expect(harness.state.rowsByKind).toBe(rowsBefore);
      expect(harness.saveRequests).toEqual([]);
    });

    it("saves an account's new name and colour from one Save in the dialog, the colour over the name", async () => {
      const harness = namedProfileHarness(true);
      harness.state.serviceKeepsWrites = true;
      renderManagedProfileDialog(harness, editableManagedProfile(true));
      await waitForPreparedReads(harness, "managed_profile");

      fireEvent.change(screen.getByLabelText("Profile name"), {
        target: { value: "After" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: "Use color #f97316" }),
      );
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(itemWrites(harness)).toHaveLength(2));

      expect(itemWrites(harness)).toEqual([
        {
          method: "PUT",
          body: {
            key: NAMED_PROFILE_KEY,
            os: null,
            value: { ...PROFILE_VALUE, name: "After" },
            revision: 5,
            upload: null,
          },
        },
        {
          method: "PUT",
          body: {
            key: NAMED_PROFILE_KEY,
            os: null,
            value: { ...PROFILE_VALUE, name: "After", color: "#f97316" },
            revision: 6,
            upload: null,
          },
        },
      ]);
      expect(harness.saveRequests).toEqual([]);
    });

    it("keeps the remove of an account the computer names no item for on the computer", async () => {
      const harness = namedProfileHarness(true);
      harness.state.listedEnvironmentItems = {
        placement: IN_ENVIRONMENT,
        profiles: [],
        mcpServers: [],
      };
      const { result } = renderHook(
        () => useRemoveProviderProfileForClient(harness.client),
        { wrapper: harness.wrapper },
      );
      await waitForPreparedReads(harness, "managed_profile");

      await act(async () => {
        await result.current.mutateAsync({
          providerId: "claude-code",
          profileId: "p1",
        });
      });

      expect(itemWrites(harness)).toEqual([]);
      expect(harness.saveRequests).toEqual(["providers.setEnabled"]);
    });

    it("removes a provider's MCP server at the item the computer names, not the server's name, and leaves what the computer kept to it", async () => {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rowsByKind: {
          mcp_server: [
            itemRow(
              { kind: "mcp_server", key: "linear" },
              null,
              { transport: "http", url: "https://other.example" },
              2,
            ),
            itemRow(
              { kind: "mcp_server", key: "linear-held" },
              null,
              { transport: "http", url: "https://mcp.example" },
              4,
            ),
          ],
        },
      });
      harness.state.listedEnvironmentItems = {
        placement: IN_ENVIRONMENT,
        profiles: [],
        mcpServers: [
          {
            providerId: PROVIDER_ID,
            name: "linear",
            itemKey: "linear-held",
            togglesTools: false,
          },
        ],
      };
      // A local edit made since: the computer keeps the server, now its own.
      harness.state.listedMcpServers = [
        {
          name: "linear",
          enabled: true,
          transport: { type: "http", url: "https://mcp.example", auth: null },
          status: "connected",
          statusSource: "probe",
          statusDetail: null,
          tools: [],
          discoveryPending: false,
          instructions: null,
          configOnly: false,
          stdioDegraded: false,
        },
      ];
      const { result } = renderHook(() => useProvidersMcpMutate(null, null), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "mcp_server");

      await act(async () => {
        await result.current.mutateAsync({
          providerId: PROVIDER_ID,
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: "linear" },
          suppressToast: true,
        });
      });

      expect(itemWrites(harness)).toEqual([
        {
          method: "DELETE",
          body: { key: "linear-held", os: null, revision: 4, upload: null },
        },
      ]);
      expect(harness.saveRequests).toEqual([]);
    });
  });
});

describe("on a computer running Personal, a save's base and its sign-in", () => {
  const OTHER_HOST_ID = "host-b";

  /** The revisions the service's item writes were made over, in order. */
  function writeRevisions(harness: SaveHarness): readonly (number | null)[] {
    return itemWrites(harness).map(
      (write) => keptWriteSchema.parse(write.body).revision,
    );
  }

  /** The base the editor of `account` edits env overrides over. */
  function itemBase(harness: SaveHarness, account: string) {
    const query = harness.queryClient
      .getQueryCache()
      .findAll()
      .find(
        (candidate) =>
          candidate.queryKey[1] === "settings-save" &&
          candidate.queryKey[2] === "items" &&
          candidate.queryKey[3] === ENVIRONMENT_ID &&
          candidate.queryKey[4] === "env_override" &&
          candidate.queryKey[5] === account,
      );
    if (query === undefined) throw new Error("Item base was not cached");
    return {
      queryKey: query.queryKey,
      rows: () =>
        harness.queryClient.getQueryData<readonly AuthnItemRow[]>(
          query.queryKey,
        ),
    };
  }

  /** Waits for the save's own-row read to be taken off the held reads. */
  async function ownRowReadsHeld(
    harness: SaveHarness,
    remaining: number,
  ): Promise<void> {
    await waitFor(() =>
      expect(harness.state.itemReadGates).toHaveLength(remaining),
    );
  }

  it("keeps the revision read when the editor opened", async () => {
    const harness = makeSaveHarness({
      ownerKind: "user",
      rows: [row("macos", "old-value", 3)],
    });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");
    harness.state.rows = [row("macos", "newer-value", 4)];

    await act(async () => {
      await result.current.mutateAsync(setTarget("person-edit"));
    });

    expect(writeRevisions(harness)).toEqual([3]);
  });

  it.each([
    {
      label: "falls back to the any row",
      rows: [row("any", "old-any", 3)],
      expectedOs: "any",
      expectedRevision: 3,
    },
    {
      label: "uses the macOS row when one exists",
      rows: [row("any", "old-any", 3), row("macos", "old-macos", 7)],
      expectedOs: "macos",
      expectedRevision: 7,
    },
  ])("$label", async ({ rows, expectedOs, expectedRevision }) => {
    const harness = makeSaveHarness({ ownerKind: "user", rows });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(itemWrites(harness)).toMatchObject([
      { method: "PUT", body: { os: expectedOs, revision: expectedRevision } },
    ]);
  });

  it("sends but does not follow a save sent on a different host", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const { result } = renderHook(
      () => useSettingsSave(harness.client, ["env_override"]),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "env_override");
    const sent = vi.fn(() => Promise.resolve("host-answered"));

    const pending = await result.current(
      {
        method: "providers.setEnvOverride",
        request: {
          providerId: PROVIDER_ID,
          key: "CODEX_API_KEY",
          value: "new-value",
          executableWriteGrant: null,
        },
      },
      OTHER_HOST_ID,
      captureSettingsSaveOrigin(() => harness.environmentCloud()),
    );
    const answer = await sendFollowedSave(pending, sent, notSavedByTheService);

    expect(answer).toBe("host-answered");
    expect(sent).toHaveBeenCalledTimes(1);
    expect(itemWrites(harness)).toEqual([]);
  });

  it("sends the save to the computer when the service's read of the computer fails", async () => {
    const harness = makeSaveHarness({ ownerKind: "user", failHosts: true });
    const { result } = renderHook(() => useEnvOverrideEditor(), {
      wrapper: harness.wrapper,
    });
    await waitForPreparedReads(harness, "env_override");

    await act(async () => {
      await result.current.mutateAsync(setTarget("new-value"));
    });

    expect(harness.saveRequests).toEqual(["providers.setEnvOverride"]);
    expect(itemWrites(harness)).toEqual([]);
  });

  describe("the base a save moves", () => {
    async function twoSavesOneReadAnsweredLast(
      first: "put" | "delete",
      second: "put" | "delete",
      thirdRevision: number | null,
    ): Promise<void> {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rows: [row("macos", "original", 1)],
      });
      const editor = newSettingsSaveEditor();
      const { result } = renderHook(
        () => ({
          set: useEnvOverrideEditor(),
          remove: useProvidersDeleteEnvOverride(),
        }),
        {
          // One editor, as the dialog's saves share, so they share a ledger.
          wrapper: ({ children }) => (
            <SettingsSaveEditorContext.Provider value={editor}>
              {harness.wrapper({ children })}
            </SettingsSaveEditorContext.Provider>
          ),
        },
      );
      await waitForPreparedReads(harness, "env_override");
      const firstRead = deferred<EnvironmentTransportAnswer>();
      const secondRead = deferred<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(firstRead, secondRead);
      const save = (operation: "put" | "delete", value: string) =>
        operation === "put"
          ? result.current.set.mutateAsync(setTarget(value))
          : result.current.remove.mutateAsync({
              providerId: PROVIDER_ID,
              key: "CODEX_API_KEY",
            });
      const rowsAfter = (operation: "put" | "delete", revision: number) => ({
        status: 200,
        text: JSON.stringify({
          items:
            operation === "put"
              ? [row("macos", `value-${revision}`, revision)]
              : [],
        }),
      });

      let firstSave!: Promise<unknown>;
      let secondSave!: Promise<unknown>;
      act(() => {
        firstSave = save(first, "value-2");
      });
      await ownRowReadsHeld(harness, 1);
      act(() => {
        secondSave = save(second, "value-3");
      });
      await ownRowReadsHeld(harness, 0);

      await act(async () => {
        secondRead.resolve(rowsAfter(second, 3));
        await secondSave;
      });
      await act(async () => {
        firstRead.resolve(rowsAfter(first, 2));
        await firstSave;
      });
      await act(async () => {
        await result.current.set.mutateAsync(setTarget("third-write"));
      });

      expect(writeRevisions(harness)).toEqual([1, 1, thirdRevision]);
    }

    it("keeps a later put's base when an earlier delete read answers last", async () => {
      await twoSavesOneReadAnsweredLast("delete", "put", 3);
    });

    it("keeps a later delete's base when an earlier put read answers last", async () => {
      await twoSavesOneReadAnsweredLast("put", "delete", null);
    });

    it("does not let an older own-row read move the editor base back", async () => {
      await twoSavesOneReadAnsweredLast("put", "put", 3);
    });

    it("keeps its saved row when an older item-base read answers after the save", async () => {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rows: [row("macos", "original", 3)],
      });
      const { result } = renderHook(() => useEnvOverrideEditor(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");
      const base = itemBase(harness, ACCOUNT_A);
      const oldSnapshot = deferred<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(oldSnapshot);
      const pendingRead = harness.queryClient.refetchQueries({
        queryKey: base.queryKey,
        exact: true,
      });
      await ownRowReadsHeld(harness, 0);
      harness.state.rows = [row("macos", "saved-value", 4)];

      await act(async () => {
        await result.current.mutateAsync(setTarget("saved-value"));
      });
      expect(base.rows()).toEqual([row("macos", "saved-value", 4)]);

      const answered = harness.state.itemReadResponsesReturned;
      oldSnapshot.resolve({
        status: 200,
        text: JSON.stringify({ items: [row("macos", "original", 3)] }),
      });
      await pendingRead;
      await waitFor(() =>
        expect(harness.state.itemReadResponsesReturned).toBeGreaterThan(
          answered,
        ),
      );

      expect(base.rows()).toEqual([row("macos", "saved-value", 4)]);
    });

    it("keeps the opened base when a teammate changes the row before our own-row read", async () => {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rows: [row("macos", "old-value", 1)],
      });
      const { result } = renderHook(() => useEnvOverrideEditor(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");
      const ownRowRead = deferred<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(ownRowRead);

      let firstSave!: Promise<unknown>;
      act(() => {
        firstSave = result.current.mutateAsync(setTarget("own-value"));
      });
      await ownRowReadsHeld(harness, 0);
      await act(async () => {
        ownRowRead.resolve({
          status: 200,
          text: JSON.stringify({ items: [row("macos", "teammate-value", 3)] }),
        });
        await firstSave;
      });
      await act(async () => {
        await result.current.mutateAsync(setTarget("second-value"));
      });

      expect(writeRevisions(harness)).toEqual([1, 1]);
    });

    it("does not move A's base with the row A's save wrote once the account switches to B", async () => {
      const harness = makeSaveHarness({
        ownerKind: "user",
        rows: [row("macos", "old-value", 3)],
      });
      const { result } = renderHook(() => useEnvOverrideEditor(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");
      const base = itemBase(harness, ACCOUNT_A);
      const ownRowRead = deferred<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(ownRowRead);

      let saving!: Promise<unknown>;
      act(() => {
        saving = result.current.mutateAsync(setTarget("new-value"));
      });
      await ownRowReadsHeld(harness, 0);
      act(() => setAccount(ACCOUNT_B));
      await act(async () => {
        ownRowRead.resolve({
          status: 200,
          text: JSON.stringify({ items: [row("macos", "new-value", 4)] }),
        });
        await saving.catch(() => undefined);
      });

      expect(itemWrites(harness)).toHaveLength(1);
      expect(base.rows()).toEqual([row("macos", "old-value", 3)]);
    });
  });

  describe("a save whose sign-in ended", () => {
    function deleteBaseOf(harness: SaveHarness) {
      return renderHook(() => useProvidersDeleteEnvOverride(), {
        wrapper: harness.wrapper,
      });
    }

    const DELETE_REQUEST = {
      providerId: PROVIDER_ID,
      key: "CODEX_API_KEY",
    } as const;

    it("abandons a delete when the editor's account changed before preparation", async () => {
      const harness = makeSaveHarness({ ownerKind: "user" });
      const toastError = vi.spyOn(toast, "error");
      const { result } = deleteBaseOf(harness);
      await waitForPreparedReads(harness, "env_override");

      let deleting!: Promise<DeleteEnvOverrideResponse>;
      act(() => {
        setAccount(ACCOUNT_B);
        deleting = result.current.mutateAsync(DELETE_REQUEST);
      });
      await act(async () => {
        await expect(deleting).rejects.toBeInstanceOf(HostRequestAbortedError);
      });

      expectNothingSent(harness);
      expect(toastError).not.toHaveBeenCalled();
    });

    it("abandons a delete when its items read finishes after the editor account switches", async () => {
      const itemsGate = deferred<EnvironmentTransportAnswer>();
      const harness = makeSaveHarness({
        ownerKind: "user",
        rows: [row("macos", "old-value", 3)],
        itemsGate,
      });
      const addressSpy = vi.spyOn(
        settingsSaveMapping,
        "settingsSaveBaseAddress",
      );
      const toastError = vi.spyOn(toast, "error");
      const { result } = deleteBaseOf(harness);
      await harness.state.itemsStarted.promise;

      let deleting!: Promise<DeleteEnvOverrideResponse>;
      act(() => {
        deleting = result.current.mutateAsync(DELETE_REQUEST);
      });
      await waitFor(() => expect(addressSpy).toHaveBeenCalled());
      act(() => setAccount(ACCOUNT_B));
      await act(async () => {
        itemsGate.resolve({ status: 503, text: "" });
        await expect(deleting).rejects.toBeInstanceOf(HostRequestAbortedError);
      });

      expectNothingSent(harness);
      expect(toastError).not.toHaveBeenCalled();
    });

    it.each([
      {
        label: "answers",
        answer: {
          status: 200,
          text: JSON.stringify({ items: [row("macos", "old-value", 3)] }),
        },
      },
      { label: "fails", answer: { status: 503, text: "" } },
    ])(
      "refuses a delete whose base read $label after same-account re-entry, and sends nothing",
      async ({ answer }) => {
        const itemsGate = deferred<EnvironmentTransportAnswer>();
        const harness = makeSaveHarness({ ownerKind: "user", itemsGate });
        const addressSpy = vi.spyOn(
          settingsSaveMapping,
          "settingsSaveBaseAddress",
        );
        const { result } = deleteBaseOf(harness);
        await harness.state.itemsStarted.promise;

        let deleting!: Promise<DeleteEnvOverrideResponse>;
        act(() => {
          deleting = result.current.mutateAsync(DELETE_REQUEST);
        });
        await waitFor(() => expect(addressSpy).toHaveBeenCalled());
        signOutAndReenterSameAccount();
        let refusal: unknown = null;
        await act(async () => {
          itemsGate.resolve(answer);
          refusal = await deleting.then(
            () => null,
            (error: unknown) => error,
          );
        });

        if (!(refusal instanceof SettingsSaveSignInEndedError))
          throw new Error("the delete was not refused as an ended sign-in");
        // Nothing of the press left, so the refusal says it was never sent.
        expect(wasRequestNotSent(refusal)).toBe(true);
        expectNothingSent(harness);
      },
    );

    it("sends a delete when only the token rotates during its base read", async () => {
      const itemsGate = deferred<EnvironmentTransportAnswer>();
      const harness = makeSaveHarness({ ownerKind: "user", itemsGate });
      const addressSpy = vi.spyOn(
        settingsSaveMapping,
        "settingsSaveBaseAddress",
      );
      const { result } = deleteBaseOf(harness);
      await harness.state.itemsStarted.promise;

      let deleting!: Promise<DeleteEnvOverrideResponse>;
      act(() => {
        deleting = result.current.mutateAsync(DELETE_REQUEST);
      });
      await waitFor(() => expect(addressSpy).toHaveBeenCalled());
      harness.rotateBearerToken();
      await act(async () => {
        itemsGate.resolve({
          status: 200,
          text: JSON.stringify({ items: [row("macos", "old-value", 3)] }),
        });
        await deleting;
      });

      expect(itemWrites(harness)).toMatchObject([
        { method: "DELETE", body: { key: ITEM_KEY, revision: 3 } },
      ]);
    });
  });
});

describe("a press whose sign-in ended", () => {
  it("says so on the page for a press made before its computer's environment is read, when the sign-in ended before the follow began", async () => {
    const harness = makeSaveHarness({});
    const toastError = vi.spyOn(toast, "error");
    const page = renderEnvOverridePage(harness);

    act(() => {
      page.apply();
      reenterSameAccountNow();
    });

    expect(await screen.findByText(ENV_FAILED_LINE)).toBeTruthy();
    expect(toastError).toHaveBeenCalledWith(ENV_FAILED_TOAST);
    expectNothingSent(harness);
  });

  it("tells a page nothing when another account signed in before the press was followed", async () => {
    const harness = makeSaveHarness({});
    const toastError = vi.spyOn(toast, "error");
    const page = renderEnvOverridePage(harness);
    await waitForPreparedReads(harness, "env_override");

    act(() => {
      setAccount(ACCOUNT_B);
      page.apply();
    });
    await waitForSaveToEnd(harness);

    expect(screen.queryByText(ENV_FAILED_LINE)).toBeNull();
    expect(toastError).not.toHaveBeenCalled();
    expectNothingSent(harness);
  });
});
