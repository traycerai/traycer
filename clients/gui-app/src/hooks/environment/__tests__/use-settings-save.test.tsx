import { NO_SERVING_PEER_DECISION } from "@traycer-clients/shared/host-client/host-rpc-routing";
import "../../../../__tests__/test-browser-apis";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  configure,
  getConfig,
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
import type { ConfigShellGetResponseV11 } from "@traycer/protocol/host/config/index";
import { hostRpcRegistry } from "@traycer/protocol/host";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  installHostConnectionRegistrySource,
  resetHostConnectionRegistryForTest,
} from "@traycer-clients/shared/host-client/host-connection-registry";
import { otherComputerClient } from "@/hooks/environment/__tests__/other-computer";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type {
  ProviderCliState,
  ProviderProfile,
  ProvidersListEnvironmentItems,
} from "@traycer/protocol/host/provider-schemas";
import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  type ProviderMcpServer,
  type ProviderMcpServerTransportWrite,
} from "@traycer/protocol/host/provider-native-schemas";
import * as settingsSaveMapping from "@traycer/protocol/host/environment/settings-save-mapping";
import type { ShellConfigController } from "@/components/settings/panels/shell/shell-config-controller";
import { BrowserAgentAccessGroup } from "@/components/settings/panels/browser-agent-access-group";
import { useProvidersList } from "@/hooks/providers/use-providers-list-query";
import { useWithKeptSaves } from "@/hooks/environment/use-kept-saves";
import {
  endEveryKeptSave,
  keptBrowserSaves,
  keptVariableSaves,
  keptProviderSaves,
} from "@/lib/environment/kept-saves";
import { drawnFromNow } from "@/hooks/environment/__tests__/drawn-from-now";
import { ProviderEnvOverridesSection } from "@/components/settings/panels/provider-env-overrides-section";
import { useProvidersDeleteEnvOverride } from "@/hooks/providers/use-providers-delete-env-override-mutation";
import { useProvidersSetEnvOverride } from "@/hooks/providers/use-providers-set-env-override-mutation";
import { useProvidersSetPackPolicy } from "@/hooks/providers/use-providers-set-pack-policy-mutation";
import { useProvidersUsePackVersion } from "@/hooks/providers/use-providers-use-pack-version-mutation";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { SettingsSaveEditorProvider } from "@/providers/settings-save-editor-provider";
import { useRenameProviderProfile } from "@/hooks/providers/use-rename-provider-profile-mutation";
import { useRemoveProviderProfileForClient } from "@/hooks/providers/use-remove-provider-profile-mutation";
import { useProvidersMcpMutate } from "@/hooks/providers/use-providers-mcp-mutate-mutation";
import type { McpListData } from "@/hooks/providers/native-response-map";
import { providersNativeQueryKeys } from "@/lib/query-keys/providers-native-query-keys";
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

/** The app's active computer, when a case makes it another than the page's. */
const activeHostMock = vi.hoisted((): { id: string | null } => ({ id: null }));
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...original,
    useEffectiveHostId: () => {
      const hostId = original.useEffectiveHostId();
      return activeHostMock.id ?? hostId;
    },
  };
});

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

interface ConsumedGate<T> extends Deferred<T> {
  readonly consumed: Promise<void>;
  readonly markConsumed: () => void;
}

function consumedGate<T>(): ConsumedGate<T> {
  const answer = deferred<T>();
  const consumed = deferred<void>();
  return {
    ...answer,
    consumed: consumed.promise,
    markConsumed: () => consumed.resolve(undefined),
  };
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
  hostListed: boolean;
  failHosts: boolean;
  failItems: boolean;
  readonly itemsStarted: Deferred<void>;
  itemsGate: Deferred<EnvironmentTransportAnswer> | null;
  ownSettings: boolean;
  failSave: boolean;
  localHostId: string | null;
  readonly shellConfig: ConfigShellGetResponseV11;
  itemReadGates: ConsumedGate<EnvironmentTransportAnswer>[];
  originSignInChecks: number;
  itemReadResponsesReturned: number;
  /** The service's answer to an item put or delete; null answers it saved. */
  itemWriteAnswer: EnvironmentTransportAnswer | null;
  /** While set, the service's answer to an item delete, its puts unchanged. */
  itemDeleteAnswer: Promise<EnvironmentTransportAnswer> | null;
  /** The computer's provider rows, as its `providers.list` answers them. */
  listedProviders: ProviderCliState[];
  /** The items the computer names for its acts; undefined as a computer before 10.15 answers. */
  listedEnvironmentItems: ProvidersListEnvironmentItems | undefined;
  /** The global MCP servers the computer's MCP list answers; null answers none. */
  listedMcpServers: ProviderMcpServer[] | null;
  /** Holds the next `providers.list` answer, read before the hold, until it resolves. */
  providersListGate: ConsumedGate<void> | null;
  /** The environment the computer is in, which a write naming it must address. */
  hostEnvironmentId: string;
  /** The service keeps each write at the next revision and refuses one over any other. */
  serviceKeepsWrites: boolean;
  /** The computer's `providers.list` fails. */
  failProvidersList: boolean;
  /** The service's read of this kind's rows fails. */
  failItemKind: string | null;
  /** While set, the computer's answer to `environment.readNow` waits for it. */
  readNowGate: Promise<void> | null;
  listedVariables: ResponseOfMethod<HostRpcRegistry, "config.env.list">;
  browserAccess: boolean;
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
    readGate.markConsumed();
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
  os: z.string().nullable(),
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
  const rows =
    kind === "env_override" ? state.rows : (state.rowsByKind[kind] ?? []);
  const setRows = (next: readonly AuthnItemRow[]): void => {
    if (kind === "env_override") state.rows = next;
    else state.rowsByKind = { ...state.rowsByKind, [kind]: next };
  };
  const current = rows.find(
    (candidate) =>
      candidate.key === body.key &&
      (candidate.os ?? "any") === (body.os ?? "any"),
  );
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
    setRows(others);
    return { status: 204, text: "" };
  }
  const revision = current.revision + 1;
  setRows([...others, { ...current, value: body.value, revision }]);
  return {
    status: 200,
    text: JSON.stringify({ item: null, replayed: false, revision }),
  };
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
    itemReadGates: [],
    originSignInChecks: 0,
    itemReadResponsesReturned: 0,
    itemWriteAnswer: null,
    itemDeleteAnswer: null,
    listedProviders: [providerMutationState(PROVIDER_ID)],
    listedEnvironmentItems: undefined,
    listedMcpServers: null,
    providersListGate: null,
    hostEnvironmentId: ENVIRONMENT_ID,
    serviceKeepsWrites: false,
    failProvidersList: false,
    failItemKind: null,
    readNowGate: null,
    listedVariables: { entries: [] },
    browserAccess: false,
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
        if (request.method === "DELETE" && state.itemDeleteAnswer !== null)
          return state.itemDeleteAnswer;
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
      "environment.readNow": async () => {
        hostEvents.push("request:environment.readNow");
        await state.readNowGate;
        return { applied: true };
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
        if (gate !== null) {
          gate.markConsumed();
          await gate.promise;
        }
        return answer;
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
        return state.listedVariables;
      },
      "config.browser.get": () => {
        hostRequests.push("config.browser.get");
        return { agentAccess: state.browserAccess };
      },
      "config.browser.set": (request) => {
        captureSave("config.browser.set", request);
        return { agentAccess: request.agentAccess };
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
      "providers.nativeMutate": (request) => {
        captureSave("providers.nativeMutate", request);
        return { result: { ok: true, kind: "mcp", servers: [] } };
      },
    },
  });
  recordNegotiatedHostManifest(HOST_ID, {
    "environment.status": { major: 1, minor: 1 },
    "environment.host.read": { major: 1, minor: 1 },
    "environment.readNow": { major: 1, minor: 0 },
    "providers.list": { major: 10, minor: 15 },
    "providers.setEnvOverride": { major: 2, minor: 2 },
    "providers.deleteEnvOverride": { major: 2, minor: 1 },
    "config.shell.get": { major: 1, minor: 1 },
    "config.shell.listDetected": { major: 1, minor: 0 },
    "config.env.list": { major: 1, minor: 0 },
    "config.env.set": { major: 1, minor: 1 },
    "config.env.delete": { major: 1, minor: 0 },
    "config.browser.get": { major: 1, minor: 0 },
    "config.browser.set": { major: 1, minor: 0 },
    "config.shell.set": { major: 1, minor: 2 },
    "config.shell.add": { major: 1, minor: 2 },
    "config.shell.remove": { major: 1, minor: 2 },
    "config.shell.revertArgs": { major: 1, minor: 2 },
    "providers.setPackPolicy": { major: 1, minor: 1 },
    "providers.usePackVersion": { major: 1, minor: 2 },
    "providers.setEnabled": { major: 2, minor: 2 },
    "providers.nativeMutate": { major: 1, minor: 6 },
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
    false,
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

/** The variables a computer's Providers page draws, with its two saves. */
function useProviderVariablesPage() {
  const list = useProvidersList({ enabled: true, subscribed: true }).data;
  const withKeptSaves = useWithKeptSaves(keptProviderSaves, HOST_ID);
  return {
    drawn:
      list === undefined
        ? undefined
        : withKeptSaves(list).providers[0]?.envOverrides,
    set: useEnvOverrideEditor(),
    remove: useProvidersDeleteEnvOverride(),
  };
}

/** A Personal computer that lists one provider variable and takes a while. */
async function renderProviderVariables() {
  const harness = makeSaveHarness({ ownerKind: "user" });
  harness.state.listedProviders = [
    {
      ...providerMutationState(PROVIDER_ID),
      envOverrides: [{ key: "CODEX_API_KEY", value: "old-value" }],
    },
  ];
  const { result } = renderHook(() => useProviderVariablesPage(), {
    wrapper: harness.wrapper,
  });
  await waitForPreparedReads(harness, "env_override");
  await waitFor(() => expect(result.current.drawn).toHaveLength(1));
  harness.state.readNowGate = new Promise<void>(() => undefined);
  return { harness, result };
}

function listRequests(harness: SaveHarness): number {
  return harness.hostEvents.filter(
    (event) => event === "request:providers.list",
  ).length;
}

/** A Personal computer that lists one shell variable. */
function shellVariableComputer() {
  const listed = [{ key: "FOO", value: "old-value" }];
  const harness = makeSaveHarness({
    ownerKind: "user",
    rowsByKind: {
      variable: [
        itemRow(
          { kind: "variable", key: "FOO" },
          "macos",
          { value: "old-value" },
          3,
        ),
      ],
    },
  });
  harness.state.listedVariables = { entries: listed };
  return { harness, listed };
}

/** Its Shell page, on a computer taking a while. */
async function renderShellVariables() {
  const { harness, listed } = shellVariableComputer();
  const { result } = renderHook(
    () => useRpcShellConfigController({ enabled: true, pickProgramFile: null }),
    { wrapper: harness.wrapper },
  );
  await waitFor(() => expect(result.current.overrides).toEqual(listed));
  await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
  harness.state.readNowGate = new Promise<void>(() => undefined);
  return { harness, result };
}

/** Runs a Shell page command, which tells the page once it has saved. */
async function shellSave(
  invoke: (callbacks: ShellCallbacks) => void,
): Promise<void> {
  let saved = false;
  act(() =>
    invoke({
      onSuccess: () => {
        saved = true;
      },
      onError: () => undefined,
    }),
  );
  await waitFor(() => expect(saved).toBe(true));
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
    false,
  );
  return (
    <EnvOverrideEditor
      onFreshAddOpenChange={undefined}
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

// Testing Library's waits give up after one second unless told otherwise, so a
// slow machine could fail an arrival the test would still have seen. Every
// `findBy` and `waitFor` here waits this long instead: under the test's own
// limit, so it still fails with its own error.
const ELEMENT_WAIT_MS = 15_000;
const elementWait = { priorMs: getConfig().asyncUtilTimeout };

beforeEach(() => {
  elementWait.priorMs = getConfig().asyncUtilTimeout;
  configure({ asyncUtilTimeout: ELEMENT_WAIT_MS });
  authIdentityGeneration = 1;
  window.localStorage.clear();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
  setAccount(ACCOUNT_A);
});

afterEach(() => {
  configure({ asyncUtilTimeout: elementWait.priorMs });
  cleanup();
  endEveryKeptSave();
  for (const harness of activeHarnesses.splice(0)) harness.dispose();
  addressableHostMock.id = HOST_ID;
  activeHostMock.id = null;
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
  it("sends a project MCP Add to the computer when the optional item lookup fails", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    harness.state.failProvidersList = true;
    const transport: ProviderMcpServerTransportWrite = {
      type: "http",
      url: "https://project-mcp.example",
      auth: null,
    };
    const { result } = renderHook(
      () => useProvidersMcpMutate(() => transport, null),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "mcp_server");

    await act(async () => {
      await result.current.mutateAsync({
        providerId: "claude-code",
        scope: "project",
        workspaceRoot: "/Users/dev/app",
        mutation: { action: "add", name: "project-only" },
        suppressToast: false,
      });
    });

    expect(harness.savePayloads).toMatchObject([
      {
        method: "providers.nativeMutate",
        request: {
          providerId: "claude-code",
          mutation: {
            kind: "mcp",
            scope: "project",
            workspaceRoot: "/Users/dev/app",
            mutation: {
              action: "add",
              name: "project-only",
              transport,
            },
          },
        },
      },
    ]);
    expect(harness.hostEvents).not.toContain("request:providers.list");
  });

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

  describe("a Claude Code variable stored under both key forms", () => {
    const CLAUDE_KEY = "claude:ANTHROPIC_API_KEY";
    const OLD_CLAUDE_KEY = "claude-code:ANTHROPIC_API_KEY";
    const CLAUDE_TARGET = {
      providerId: "claude-code",
      key: "ANTHROPIC_API_KEY",
    } as const;

    function claudeHarness(rows: readonly AuthnItemRow[]): SaveHarness {
      const harness = makeSaveHarness({ ownerKind: "user", rows });
      harness.state.serviceKeepsWrites = true;
      harness.state.listedProviders = [providerMutationState("claude-code")];
      return harness;
    }

    function storedRow(
      key: string,
      value: string,
      revision: number,
    ): AuthnItemRow {
      return itemRow(
        { kind: "env_override", key },
        "macos",
        { value },
        revision,
      );
    }

    it("edits an old-form row at its stored key and revision", async () => {
      const harness = claudeHarness([storedRow(OLD_CLAUDE_KEY, "old", 5)]);
      const { result } = renderHook(
        () =>
          useProvidersSetEnvOverride(
            () => "new-value",
            () => undefined,
            false,
          ),
        { wrapper: harness.wrapper },
      );
      await waitForPreparedReads(harness, "env_override");

      await act(async () => {
        await result.current.mutateAsync({
          ...CLAUDE_TARGET,
          executableWriteGrant: null,
        });
      });

      expect(itemWrites(harness)).toEqual([
        {
          method: "PUT",
          body: {
            key: OLD_CLAUDE_KEY,
            os: "macos",
            value: { value: "new-value" },
            revision: 5,
            upload: null,
          },
        },
      ]);
    });

    it("sends one delete for the winning row when both forms exist at the same OS", async () => {
      const harness = claudeHarness([
        storedRow(CLAUDE_KEY, "shadowed", 2),
        storedRow(OLD_CLAUDE_KEY, "winner", 7),
      ]);
      const { result } = renderHook(() => useProvidersDeleteEnvOverride(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");

      await act(async () => {
        await result.current.mutateAsync(CLAUDE_TARGET);
      });

      expect(itemWrites(harness)).toEqual([
        {
          method: "DELETE",
          body: { key: OLD_CLAUDE_KEY, os: "macos", revision: 7, upload: null },
        },
      ]);
      expect(harness.saveRequests).toEqual([]);
    });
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

  it("follows providers.usePackVersion and providers.setPackPolicy to pack_policy on a team pool page under one shared editor", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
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
    harness.state.serviceKeepsWrites = true;
    harness.state.listedProviders = [
      {
        ...providerMutationState(PROVIDER_ID),
        packId: "pack-a",
        managedVersions: {
          autoDownload: false,
          pinnedVersion: "1.3.0",
          updateAvailable: null,
          sharedWithProviders: [],
          totalSizeBytes: null,
          available: [],
        },
      },
    ];
    const teamWrapper = ({ children }: { readonly children: ReactNode }) => (
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId: ENVIRONMENT_ID,
          roomId: "room-team",
          providerHandle: null,
          effectiveRole: "editor",
        }}
      >
        <harness.wrapper>
          <SettingsSaveEditorProvider>{children}</SettingsSaveEditorProvider>
        </harness.wrapper>
      </ConfigurationSourceContext.Provider>
    );
    const { result } = renderHook(
      () => ({
        usePack: useProvidersUsePackVersion(null),
        setPolicy: useProvidersSetPackPolicy(),
      }),
      { wrapper: teamWrapper },
    );
    await waitFor(() => {
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/hosts?include=binding"),
        ),
      ).toBe(true);
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/items?kind=pack_policy"),
        ),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    let pinAnswer: unknown = null;
    await act(async () => {
      pinAnswer = await result.current.usePack.mutateAsync({
        packId: "pack-a",
        version: "1.3.0",
        policy: { pinnedVersion: "1.3.0", autoDownload: true },
      });
    });
    expect(pinAnswer).toEqual({ result: { ok: true, pinnedVersion: "1.3.0" } });

    await act(async () => {
      await result.current.setPolicy.mutateAsync({
        packId: "pack-a",
        autoDownload: false,
        policy: { pinnedVersion: "1.3.0", autoDownload: false },
      });
    });

    const packPutRequests = harness.authnRequests.filter(
      (request) =>
        request.method === "PUT" && request.url.includes("/items/pack_policy"),
    );
    expect(packPutRequests).toHaveLength(2);
    const writes = itemWrites(harness);
    expect(writes).toHaveLength(2);
    expect(writes[0]?.body).toMatchObject({
      key: "pack-a",
      value: { pinnedVersion: "1.3.0", autoDownload: true },
      revision: 3,
    });
    expect(writes[1]?.body).toMatchObject({
      key: "pack-a",
      value: { pinnedVersion: "1.3.0", autoDownload: false },
      revision: 4,
    });
    expect(harness.saveRequests).toEqual([]);
  });

  it("refuses a pack_policy save on a team pool page when authn no longer lists the viewed host", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      hostListed: false,
    });
    const teamWrapper = ({ children }: { readonly children: ReactNode }) => (
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId: ENVIRONMENT_ID,
          roomId: "room-team",
          providerHandle: null,
          effectiveRole: "editor",
        }}
      >
        <harness.wrapper>{children}</harness.wrapper>
      </ConfigurationSourceContext.Provider>
    );
    const { result } = renderHook(() => useProvidersUsePackVersion(null), {
      wrapper: teamWrapper,
    });
    await waitFor(() => {
      expect(
        harness.authnRequests.some((request) =>
          request.url.includes("/hosts?include=binding"),
        ),
      ).toBe(true);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    await expect(
      result.current.mutateAsync({
        packId: "pack-a",
        version: "1.3.0",
        policy: { pinnedVersion: "1.3.0", autoDownload: true },
      }),
    ).rejects.toMatchObject({ code: "host-left-environment" });
    expect(itemWrites(harness)).toEqual([]);
    expect(harness.saveRequests).toEqual([]);
  });

  it("refuses a pack_policy save on a team pool page instead of sending directly to the host when authn read fails", async () => {
    const harness = makeSaveHarness({
      ownerKind: "organization",
      failHosts: true,
    });
    const teamWrapper = ({ children }: { readonly children: ReactNode }) => (
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId: ENVIRONMENT_ID,
          roomId: "room-team",
          providerHandle: null,
          effectiveRole: "editor",
        }}
      >
        <harness.wrapper>{children}</harness.wrapper>
      </ConfigurationSourceContext.Provider>
    );
    const { result } = renderHook(() => useProvidersUsePackVersion(null), {
      wrapper: teamWrapper,
    });

    await expect(
      result.current.mutateAsync({
        packId: "pack-a",
        version: "1.3.0",
        policy: { pinnedVersion: "1.3.0", autoDownload: true },
      }),
    ).rejects.toMatchObject({ code: "RPC_ERROR" });
    expect(itemWrites(harness)).toEqual([]);
    expect(harness.saveRequests).toEqual([]);
  });

  it("does not prefetch authn pack_policy items for a read-only team viewer", async () => {
    const harness = makeSaveHarness({ ownerKind: "organization" });
    const viewerWrapper = ({ children }: { readonly children: ReactNode }) => (
      <ConfigurationSourceContext.Provider
        value={{
          kind: "pool",
          configuration: "team",
          environmentId: ENVIRONMENT_ID,
          roomId: "room-team",
          providerHandle: null,
          effectiveRole: "viewer",
        }}
      >
        <harness.wrapper>{children}</harness.wrapper>
      </ConfigurationSourceContext.Provider>
    );
    renderHook(() => useProvidersUsePackVersion(null), {
      wrapper: viewerWrapper,
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(harness.authnRequests).toEqual([]);
  });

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
      const listAnswered = consumedGate<void>();
      harness.state.providersListGate = listAnswered;

      removeThroughDialog();
      await listAnswered.consumed;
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
      const listAnswered = consumedGate<void>();
      harness.state.providersListGate = listAnswered;

      let failure: unknown = null;
      const saving = result.current
        .mutateAsync(RENAME)
        .catch((error: unknown) => {
          failure = error;
        });
      await listAnswered.consumed;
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
      const listKey = providersNativeQueryKeys.mcpList(HOST_ID, {
        providerId: PROVIDER_ID,
        scope: "global",
        workspaceRoot: null,
      });
      expect(
        harness.queryClient.getQueryData<McpListData>(listKey)?.servers,
      ).toEqual(harness.state.listedMcpServers);
      expect(harness.saveRequests).toEqual([]);
    });
  });
});

describe("on a computer running Personal, a save it has not picked up yet", () => {
  it("shows a provider variable as set, answered from the list on screen", async () => {
    const { harness, result } = await renderProviderVariables();
    const before = listRequests(harness);

    let answer: SetEnvOverrideResponse | null = null;
    await act(async () => {
      answer = await result.current.set.mutateAsync(setTarget("new-value"));
    });

    const saved = [{ key: "CODEX_API_KEY", value: "new-value" }];
    expect(answer).toMatchObject({ state: { envOverrides: saved } });
    expect(result.current.drawn).toEqual(saved);
    expect(harness.hostEvents).toContain("request:environment.readNow");
    // The one read is the re-read every save asks for, not one for the answer.
    expect(listRequests(harness)).toBe(before + 1);
  });

  it("shows a provider variable's new name and not its old one", async () => {
    const { harness, result } = await renderProviderVariables();
    const before = listRequests(harness);

    typedValue = "old-value";
    await act(async () => {
      await result.current.set.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_OTHER_KEY",
        executableWriteGrant: null,
      });
      await result.current.remove.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
      });
    });

    expect(result.current.drawn).toEqual([
      { key: "CODEX_OTHER_KEY", value: "old-value" },
    ]);
    // One re-read for each of the two saves.
    expect(listRequests(harness)).toBe(before + 2);
  });

  it("drops a removed provider variable", async () => {
    const { harness, result } = await renderProviderVariables();
    const before = listRequests(harness);

    await act(async () => {
      await result.current.remove.mutateAsync({
        providerId: PROVIDER_ID,
        key: "CODEX_API_KEY",
      });
    });

    expect(result.current.drawn).toEqual([]);
    expect(listRequests(harness)).toBe(before + 1);
  });

  it.each([
    {
      change: "set",
      press: (page: ShellConfigController, callbacks: ShellCallbacks): void =>
        page.setEnv({ key: "FOO", value: "new-value" }, callbacks),
      shown: [{ key: "FOO", value: "new-value" }],
    },
    {
      change: "renamed",
      press: (page: ShellConfigController, callbacks: ShellCallbacks): void =>
        page.renameEnv(
          { oldKey: "FOO", newKey: "BAR", value: "old-value" },
          callbacks,
        ),
      shown: [{ key: "BAR", value: "old-value" }],
    },
    {
      change: "removed",
      press: (page: ShellConfigController, callbacks: ShellCallbacks): void =>
        page.deleteEnv("FOO", callbacks),
      shown: [],
    },
  ])("shows a shell variable as $change", async ({ press, shown }) => {
    const { harness, result } = await renderShellVariables();
    const reads = harness.hostRequests.filter(
      (method) => method === "config.env.list",
    ).length;

    await shellSave((callbacks) => press(result.current, callbacks));

    expect(result.current.overrides).toEqual(shown);
    expect(harness.hostEvents).toContain("request:environment.readNow");
    expect(
      harness.hostRequests.filter((method) => method === "config.env.list"),
    ).toHaveLength(reads + 1);
  });

  it("guard: lasts until the computer has it for a caller whose next step runs there", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    let computerAnswers: () => void = () => undefined;
    harness.state.readNowGate = new Promise<void>((resolve) => {
      computerAnswers = resolve;
    });
    const { result } = renderHook(
      () =>
        useProvidersSetEnvOverride(
          () => "new-value",
          () => undefined,
          true,
        ),
      { wrapper: harness.wrapper },
    );
    await waitForPreparedReads(harness, "env_override");

    act(() => result.current.mutate(setTarget("new-value")));

    await waitFor(() =>
      expect(harness.hostEvents).toContain("request:environment.readNow"),
    );
    expect(result.current.isPending).toBe(true);
    act(computerAnswers);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  });

  it("shows browser access as switched", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    harness.state.readNowGate = new Promise<void>(() => undefined);
    render(harness.wrapper({ children: <BrowserAgentAccessGroup /> }));
    const access = (): HTMLElement =>
      screen.getByLabelText("Let agents use the in-app browser");
    await waitFor(() => {
      expect(access().hasAttribute("disabled")).toBe(false);
      expect(harness.queryClient.isFetching()).toBe(0);
    });

    fireEvent.click(access());

    await waitFor(() =>
      expect(harness.hostEvents).toContain("request:environment.readNow"),
    );
    await waitForSaveToEnd(harness);
    expect(access().getAttribute("aria-checked")).toBe("true");
    expect(access().hasAttribute("disabled")).toBe(false);
  });

  it("ends a shell choice once the page's computer has it, while the app's active one never answers", async () => {
    activeHostMock.id = "host-b";
    const { harness, result } = await renderShellVariables();
    harness.state.readNowGate = null;
    const activeReadNow = vi.fn(
      () => new Promise<{ applied: boolean }>(() => undefined),
    );
    const active = otherComputerClient(activeReadNow);
    const named = harness.client.createRequesterForHostId.bind(harness.client);
    vi.spyOn(harness.client, "createRequesterForHostId").mockImplementation(
      (hostId) => (hostId === "host-b" ? active : named(hostId)),
    );

    await shellSave((callbacks) =>
      result.current.setShell({ path: "/bin/bash", args: null }, callbacks),
    );

    expect(activeReadNow).toHaveBeenCalledOnce();
  });
});

/** Each variable row's name and value, as its two fields hold them. */
function variableRows(): string {
  const field = (label: string): string[] =>
    Array.from(
      document.querySelectorAll(
        `input[aria-label^="${label} for "], textarea[aria-label^="${label} for "]`,
      ),
      (element) =>
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement
          ? element.value
          : "not a field",
    );
  const values = field("Value");
  return field("Name")
    .map((name, row) => `${name}=${values[row]}`)
    .join(", ");
}

/** Edits one field of a saved variable's row, or presses its Remove. */
function editVariable(
  key: string,
  edit: { readonly field: "Name" | "Value"; readonly to: string } | null,
): void {
  if (edit === null) {
    fireEvent.click(screen.getByRole("button", { name: `Remove ${key}` }));
    return;
  }
  const input = screen.getByLabelText(`${edit.field} for ${key}`);
  fireEvent.change(input, { target: { value: edit.to } });
  fireEvent.blur(input);
}

function ProviderVariables(): ReactNode {
  const { drawn } = useProviderVariablesPage();
  if (drawn === undefined) return null;
  return (
    <ProviderEnvOverridesSection
      providerId={PROVIDER_ID}
      overrides={drawn}
      envOverrideScope={
        providerMutationState(PROVIDER_ID).nativeCapabilities.envOverrideScope
      }
    />
  );
}

/** The Shell page's variable editor, over its real controller. */
function ShellVariables(): ReactNode {
  const controller = useRpcShellConfigController({
    enabled: true,
    pickProgramFile: null,
  });
  const run = (press: (callbacks: ShellCallbacks) => void): Promise<void> =>
    new Promise((resolve, reject) => {
      press({ onSuccess: () => resolve(), onError: reject });
    });
  return (
    <EnvOverrideEditor
      onFreshAddOpenChange={undefined}
      rowNotes={new Map()}
      overrides={controller.overrides}
      disabled={controller.envPending}
      namePlaceholder="NAME"
      emptyLabel="No variables."
      staleRefusal={null}
      onCommit={(oldKey, newKey, value) =>
        run((callbacks) =>
          oldKey === newKey
            ? controller.setEnv({ key: newKey, value }, callbacks)
            : controller.renameEnv({ oldKey, newKey, value }, callbacks),
        )
      }
      onDelete={(key) =>
        run((callbacks) => controller.deleteEnv(key, callbacks))
      }
    />
  );
}

describe("every value a Personal computer's setting draws, from the press until the computer lists it", () => {
  const VARIABLE_CHANGES = [
    {
      change: "set",
      edit: { field: "Value", to: "new-value" },
      rows: (key: string) => `${key}=new-value`,
      listed: (key: string) => [{ key, value: "new-value" }],
    },
    {
      change: "renamed",
      edit: { field: "Name", to: "RENAMED" },
      rows: () => "RENAMED=old-value",
      listed: () => [{ key: "RENAMED", value: "old-value" }],
    },
    {
      change: "removed",
      edit: null,
      rows: () => "",
      listed: () => [],
    },
  ] as const;

  it.each(VARIABLE_CHANGES)(
    "a provider variable $change",
    async ({ edit, rows, listed }) => {
      const harness = makeSaveHarness({ ownerKind: "user" });
      const withVariables = (
        envOverrides: ProviderCliState["envOverrides"],
      ): ProviderCliState[] => [
        { ...providerMutationState(PROVIDER_ID), envOverrides },
      ];
      harness.state.listedProviders = withVariables([
        { key: "CODEX_API_KEY", value: "old-value" },
      ]);
      render(harness.wrapper({ children: <ProviderVariables /> }));
      await waitForPreparedReads(harness, "env_override");
      await screen.findByLabelText("Value for CODEX_API_KEY");
      const computer = deferred<void>();
      harness.state.readNowGate = computer.promise;
      const drawn = drawnFromNow(variableRows);

      editVariable("CODEX_API_KEY", edit);
      await waitFor(() =>
        expect(harness.hostEvents).toContain("request:environment.readNow"),
      );
      await waitForSaveToEnd(harness);
      harness.state.listedProviders = withVariables([
        ...listed("CODEX_API_KEY"),
      ]);
      computer.resolve(undefined);
      await waitFor(() =>
        expect(keptProviderSaves.store.getState()).toEqual([]),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      expect(drawn).toEqual(["CODEX_API_KEY=old-value", rows("CODEX_API_KEY")]);
    },
  );

  it("a provider variable renamed, its old name's removal refused", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const withVariables = (
      envOverrides: ProviderCliState["envOverrides"],
    ): ProviderCliState[] => [
      { ...providerMutationState(PROVIDER_ID), envOverrides },
    ];
    const old = { key: "CODEX_API_KEY", value: "old-value" };
    harness.state.listedProviders = withVariables([old]);
    const removal = deferred<EnvironmentTransportAnswer>();
    harness.state.itemDeleteAnswer = removal.promise;
    render(harness.wrapper({ children: <ProviderVariables /> }));
    await waitForPreparedReads(harness, "env_override");
    await screen.findByLabelText("Value for CODEX_API_KEY");
    const computer = deferred<void>();
    harness.state.readNowGate = computer.promise;
    // Rows by their labels: a row whose save failed keeps the typed text.
    const rowLabels = (): string =>
      screen
        .getAllByLabelText(/^Name for /)
        .map((field) => field.getAttribute("aria-label"))
        .join(", ");
    const drawn = drawnFromNow(rowLabels);

    editVariable("CODEX_API_KEY", { field: "Name", to: "RENAMED" });
    await waitFor(() => expect(harness.hostEvents).toContain("write:DELETE"));
    // The new name is saved and the old one's removal is still out.
    expect(variableRows()).toBe("RENAMED=old-value");
    removal.resolve({ status: 422, text: "{}" });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "The settings request was refused.",
    );
    await waitForSaveToEnd(harness);
    harness.state.listedProviders = withVariables([
      old,
      { key: "RENAMED", value: "old-value" },
    ]);
    computer.resolve(undefined);
    await waitFor(() => expect(keptProviderSaves.store.getState()).toEqual([]));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(drawn).toEqual([
      "Name for CODEX_API_KEY",
      "Name for CODEX_API_KEY, Name for RENAMED",
    ]);
  });

  it.each(VARIABLE_CHANGES)(
    "a shell variable $change",
    async ({ edit, rows, listed }) => {
      const { harness } = shellVariableComputer();
      render(harness.wrapper({ children: <ShellVariables /> }));
      await screen.findByLabelText("Value for FOO");
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));
      const computer = deferred<void>();
      harness.state.readNowGate = computer.promise;
      const drawn = drawnFromNow(variableRows);

      editVariable("FOO", edit);
      await waitFor(() =>
        expect(harness.hostEvents).toContain("request:environment.readNow"),
      );
      await waitForSaveToEnd(harness);
      harness.state.listedVariables = { entries: [...listed("FOO")] };
      computer.resolve(undefined);
      await waitFor(() =>
        expect(keptVariableSaves.store.getState()).toEqual([]),
      );
      await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

      expect(drawn).toEqual(["FOO=old-value", rows("FOO")]);
    },
  );

  it("browser access switched", async () => {
    const harness = makeSaveHarness({ ownerKind: "user" });
    const computer = deferred<void>();
    harness.state.readNowGate = computer.promise;
    render(harness.wrapper({ children: <BrowserAgentAccessGroup /> }));
    const access = (): HTMLElement =>
      screen.getByLabelText("Let agents use the in-app browser");
    await waitFor(() => {
      expect(access().hasAttribute("disabled")).toBe(false);
      expect(harness.queryClient.isFetching()).toBe(0);
    });
    const drawn = drawnFromNow(() => String(access().ariaChecked));

    fireEvent.click(access());
    await waitFor(() =>
      expect(harness.hostEvents).toContain("request:environment.readNow"),
    );
    await waitForSaveToEnd(harness);
    harness.state.browserAccess = true;
    computer.resolve(undefined);
    await waitFor(() => expect(keptBrowserSaves.store.getState()).toEqual([]));
    await waitFor(() => expect(harness.queryClient.isFetching()).toBe(0));

    expect(drawn).toEqual(["false", "true"]);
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
      const firstRead = consumedGate<EnvironmentTransportAnswer>();
      const secondRead = consumedGate<EnvironmentTransportAnswer>();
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
      await firstRead.consumed;
      act(() => {
        secondSave = save(second, "value-3");
      });
      await secondRead.consumed;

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
      const oldSnapshot = consumedGate<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(oldSnapshot);
      const pendingRead = harness.queryClient.refetchQueries({
        queryKey: base.queryKey,
        exact: true,
      });
      await oldSnapshot.consumed;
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
      harness.state.serviceKeepsWrites = true;
      const { result } = renderHook(() => useEnvOverrideEditor(), {
        wrapper: harness.wrapper,
      });
      await waitForPreparedReads(harness, "env_override");
      const ownRowRead = consumedGate<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(ownRowRead);

      let firstSave!: Promise<unknown>;
      act(() => {
        firstSave = result.current.mutateAsync(setTarget("own-value"));
      });
      await ownRowRead.consumed;
      expect(harness.state.rows).toEqual([row("macos", "own-value", 2)]);
      harness.state.rows = [row("macos", "teammate-value", 3)];
      await act(async () => {
        ownRowRead.resolve({
          status: 200,
          text: JSON.stringify({ items: harness.state.rows }),
        });
        await firstSave;
      });
      let failure: unknown = null;
      await act(async () => {
        await result.current
          .mutateAsync(setTarget("second-value"))
          .catch((error: unknown) => {
            failure = error;
          });
      });

      expect(writeRevisions(harness)).toEqual([1, 1]);
      expect(failure).toBeInstanceOf(HostRpcError);
      expect(failure).toMatchObject({
        code: "ENVIRONMENT_WRITE_STALE",
        staleWrite: { changedBy: { kind: "dashboard" }, currentRevision: 3 },
      });
      expect(harness.state.rows).toEqual([row("macos", "teammate-value", 3)]);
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
      const ownRowRead = consumedGate<EnvironmentTransportAnswer>();
      harness.state.itemReadGates.push(ownRowRead);

      let saving!: Promise<unknown>;
      act(() => {
        saving = result.current.mutateAsync(setTarget("new-value"));
      });
      await ownRowRead.consumed;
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
