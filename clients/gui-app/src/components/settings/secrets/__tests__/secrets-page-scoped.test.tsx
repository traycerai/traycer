const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "user-me",
}));

vi.mock(
  "@/components/settings/environment/use-hosts-running-configuration",
  () => ({
    useHostsRunningPersonal: () => ({
      hosts: [],
      state: "ready",
      collisions: [],
      retry: () => undefined,
    }),
  }),
);

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsListResponseV12,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import {
  sandboxSecretAccessPutEnvironmentRequestSchema,
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretValueCreateDeferredRequestSchema,
  sandboxSecretValueCreateEnvironmentRequestSchema,
  SANDBOX_SECRETS_CAPABILITIES_VERSION,
  SANDBOX_SECRETS_CAPABILITIES_VERSION_LEGACY,
  type SandboxSecretAccessMode,
  type SandboxSecretAccessPutEnvironmentRequest,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretAccessResponse,
  type SandboxSecretAccessStatus,
  type SandboxSecretEnvironmentRule,
  type SandboxSecretScopedRow,
  type SandboxSecretValueCreateEnvironmentRequest,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretsCapabilitiesResponse,
  type SandboxSecretsCapabilitiesResponseV2,
  type SandboxSecretsCapabilitiesResponseLegacy,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
} from "@/components/settings/secrets/secret-inline-editor";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import type { HostRpcRegistry } from "@/lib/host";
import {
  DUPLICATE_DOMAIN_PATTERN_MESSAGE,
  INVALID_DOMAIN_PATTERN_MESSAGE,
  MAX_SECRET_DOMAIN_PATTERNS,
  PUBLIC_SUFFIX_PATTERN_MESSAGE,
} from "@/lib/sandboxes/secret-domain-patterns";
import {
  SECRET_DATABASE_URL_MESSAGE,
  SECRET_DUPLICATE_NAME_MESSAGE,
  SECRET_NAME_GRAMMAR_MESSAGE,
  SECRET_PASTE_INVALID_KEY_MESSAGE,
  SECRET_PASTE_SINGLE_LINE_MESSAGE,
} from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRET_REMOVE_IMPACT_CHECKING,
  SECRET_REMOVE_IMPACT_UNKNOWN,
  SECRETS_EMPTY_TEXT,
  SECRET_FIXED_ACCESS_READONLY_LINE,
  SECRET_REPLACE_STALE,
  SECRET_REPLACE_UNCONFIRMED,
  SECRET_SAVED_UNBOUND_NOTICE,
} from "@/lib/sandboxes/secrets-page-copy";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";
import { z } from "zod";

const PERSONAL_ENV = "env-personal";
const TEAM_ENV = "env-a";
const PERSONAL_HOST_ID = "10000000-0000-4000-8000-000000000001";
const SANDBOX_1_ID = "20000000-0000-4000-8000-000000000001";
const SANDBOX_2_ID = "20000000-0000-4000-8000-000000000002";
const SECRET_1_ID = "30000000-0000-4000-8000-000000000001";
const SECRET_2_ID = "30000000-0000-4000-8000-000000000002";
const SECRET_NEW_ID = "30000000-0000-4000-8000-000000000099";
const VERSION_1_ID = "40000000-0000-4000-8000-000000000001";
const VERSION_2_ID = "40000000-0000-4000-8000-000000000002";
const VERSION_NEW_ID = "40000000-0000-4000-8000-000000000099";
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
const TYPED_SECRET = "sk_live_SCOPED_VALUE_8831=pad==";

const ENVIRONMENT_ACCESS_MODE = "environment" as const;

const EXAMPLE_NETWORK_ALLOW = [
  "api.weather.example",
  "other.example",
  "api.stripe.com",
] as const;

interface EnvironmentHarnessState extends ScopedHarnessState {
  capabilities: SandboxSecretsCapabilitiesResponseV2;
  environmentValueCreateBodies: SandboxSecretValueCreateEnvironmentRequest[];
  environmentAccessPutBodies: Array<{
    secretId: string;
    body: SandboxSecretAccessPutEnvironmentRequest;
  }>;
}

interface MountedEnvironmentPage {
  readonly state: EnvironmentHarnessState;
  readonly client: HostClient<HostRpcRegistry>;
  readonly harness: TeamPageHarness;
}

function makeEnvironmentRecord(
  overrides: Partial<ScopedSecretFixtureRecord> | undefined,
): ScopedSecretFixtureRecord {
  return makeScopedRecord({
    accessMode: "environment",
    accessRevision: 1,
    status: "active",
    hostId: null,
    hostName: null,
    patterns: [],
    ...overrides,
  });
}

function defaultEnvironmentCapabilities(
  overrides: Partial<SandboxSecretsCapabilitiesResponseV2> | undefined,
): SandboxSecretsCapabilitiesResponseV2 {
  const base: SandboxSecretsCapabilitiesResponseV2 = {
    version: SANDBOX_SECRETS_CAPABILITIES_VERSION,
    canWrite: true,
    values: true,
    scopedAccess: true,
    domainPatterns: true,
    environmentSecrets: true,
    networkPolicy: {
      mode: "enforce",
      allow: [...EXAMPLE_NETWORK_ALLOW],
    },
    rules: [],
  };
  if (overrides === undefined) {
    return base;
  }
  const networkPolicy =
    "networkPolicy" in overrides
      ? (overrides.networkPolicy ?? null)
      : base.networkPolicy;
  return {
    ...base,
    ...overrides,
    version: SANDBOX_SECRETS_CAPABILITIES_VERSION,
    environmentSecrets: overrides.environmentSecrets ?? base.environmentSecrets,
    networkPolicy,
  };
}

const PAUSED_LEGACY_V2_CAPABILITY_GATES: Partial<SandboxSecretsCapabilitiesResponseV2> =
  {
    values: false,
    scopedAccess: false,
    domainPatterns: false,
    environmentSecrets: true,
  };

function mountEnvironmentSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SandboxSecretsCapabilitiesResponseV2>;
  readonly secrets?: ScopedSecretFixtureRecord[];
  readonly removed?: EnvironmentSecretsListResponseV12["removed"];
  readonly renderMode?: "page" | "panel";
}): MountedEnvironmentPage {
  const scoped = mountScopedSecretsPage({
    source: options.source,
    secrets: options.secrets,
    removed: options.removed,
    skipRender: true,
  });
  const state = scoped.state as EnvironmentHarnessState;
  state.capabilities = defaultEnvironmentCapabilities(options.capabilities);
  state.environmentValueCreateBodies = [];
  state.environmentAccessPutBodies = [];

  const baseEnvPath = `/api/v3/environments/${encodeURIComponent(state.environmentId)}/secrets`;

  scoped.harness.cloudResponses.set(`GET ${baseEnvPath}/capabilities`, () =>
    authnAnswer(200, state.capabilities),
  );

  scoped.harness.cloudResponses.set(`POST ${baseEnvPath}/values`, (request) => {
    const body = sandboxSecretValueCreateEnvironmentRequestSchema.parse(
      request.body,
    );
    if (state.nextValueCreateThrowsOnce) {
      state.nextValueCreateThrowsOnce = false;
      throw new Error("simulated environment value create transport failure");
    }
    state.environmentValueCreateBodies.push(body);
    state.valueCreateBodies.push({
      name: body.name,
      value: body.value,
      operationId: body.operationId,
    });
    if (state.nextNameTakenConflict !== null) {
      const conflict = state.nextNameTakenConflict;
      state.nextNameTakenConflict = null;
      if (
        !state.secrets.some((entry) => entry.secretId === conflict.secretId)
      ) {
        state.secrets = [
          ...state.secrets,
          makeEnvironmentRecord({
            secretId: conflict.secretId,
            name: conflict.name,
            versionId: conflict.versionId,
            accessRevision: conflict.accessRevision,
          }),
        ];
      }
      return authnAnswer(409, {
        code: "secret_name_taken",
        message: conflict.message,
        secretId: conflict.secretId,
        name: conflict.name,
        versionId: conflict.versionId,
        kind: "api_key",
        accessMode: ENVIRONMENT_ACCESS_MODE,
        accessRevision: conflict.accessRevision,
        heldBy: [],
        patterns: [],
        hosts: [],
      });
    }
    const created = makeEnvironmentRecord({
      secretId: SECRET_NEW_ID,
      name: body.name,
      versionId: VERSION_NEW_ID,
      accessRevision: 1,
      patterns: [...body.patterns],
    });
    state.secrets = [...state.secrets, created];
    return authnAnswer(201, {
      secretId: created.secretId,
      name: created.name,
      versionId: created.versionId,
      accessMode: ENVIRONMENT_ACCESS_MODE,
      accessRevision: created.accessRevision,
      status: "active",
      hostId: null,
      hostName: null,
      patterns: created.patterns,
      replayed: false,
    });
  });

  for (const id of [SECRET_1_ID, SECRET_2_ID, SECRET_NEW_ID]) {
    scoped.harness.cloudResponses.set(
      `PUT ${baseEnvPath}/${id}/access`,
      (request) => {
        const body = sandboxSecretAccessPutEnvironmentRequestSchema.parse(
          request.body,
        );
        state.environmentAccessPutBodies.push({ secretId: id, body });
        if (state.nextAccessConflict !== null) {
          const conflict = state.nextAccessConflict;
          state.nextAccessConflict = null;
          return authnAnswer(409, conflict);
        }
        const found = state.secrets.find((entry) => entry.secretId === id);
        if (found === undefined) {
          return authnAnswer(404, {
            code: "secret_not_found",
            error: "Missing",
          });
        }
        const updated = makeEnvironmentRecord({
          ...found,
          accessRevision: found.accessRevision + 1,
          patterns: [...body.patterns],
        });
        state.secrets = state.secrets.map((entry) =>
          entry.secretId === id ? updated : entry,
        );
        return authnAnswer(200, {
          access: {
            ...toAccessResponse(updated),
            accessMode: ENVIRONMENT_ACCESS_MODE,
            hostId: null,
            hostName: null,
            patterns: [...body.patterns],
          },
          replayed: false,
        });
      },
    );
  }

  renderScopedSecretsHarness(scoped, options.renderMode ?? "panel");

  return { state, client: scoped.client, harness: scoped.harness };
}

const replaceBodySchema = z.object({
  expectedVersionId: z.string(),
  value: z.string(),
});

interface ScopedSecretFixtureRecord {
  secretId: string;
  name: string;
  versionId: string;
  accessMode: SandboxSecretAccessMode;
  accessRevision: number;
  status: SandboxSecretAccessStatus;
  hostId: string | null;
  hostName: string | null;
  patterns: string[];
  hosts: string[];
  editable: boolean;
  updatedAt: number;
}

interface ScopedHarnessState {
  environmentId: string;
  capabilities: SandboxSecretsCapabilitiesResponse;
  secrets: ScopedSecretFixtureRecord[];
  removed: EnvironmentSecretsListResponseV12["removed"];
  versions: SecretVersion[];
  sandboxes: Array<{ hostId: string; hostLabel: string }>;
  nextNameTakenConflict: {
    secretId: string;
    name: string;
    versionId: string;
    accessMode: SandboxSecretAccessMode;
    accessRevision: number;
    message: string;
  } | null;
  nextAccessConflict: {
    code:
      | "secret_access_stale"
      | "secret_version_stale"
      | "secret_access_conflict"
      | "access_mode_fixed";
    message: string;
    access: SandboxSecretAccessResponse;
  } | null;
  nextReplaceStale: boolean;
  nextValueCreateThrowsOnce: boolean;
  nextReplaceThrowsOnce: boolean;
  valueCreateBodies: SandboxSecretValueCreateRequest[];
  accessPutBodies: Array<{
    secretId: string;
    body: SandboxSecretAccessPutRequest;
  }>;
  replaceBodies: Array<{
    secretId: string;
    body: { expectedVersionId: string; value: string };
  }>;
  destroyedRequests: Array<{
    secretId: string;
    versionId: string;
    environmentId: string;
  }>;
}

interface MountedScopedPage {
  readonly state: ScopedHarnessState;
  readonly client: HostClient<HostRpcRegistry>;
  readonly harness: TeamPageHarness;
}

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

function asButton(element: HTMLElement): HTMLButtonElement {
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error("Expected an HTMLButtonElement");
  }
  return element;
}

function makeScopedRecord(
  overrides: Partial<ScopedSecretFixtureRecord>,
): ScopedSecretFixtureRecord {
  return {
    secretId: SECRET_1_ID,
    name: "WEATHER_TOKEN",
    versionId: VERSION_1_ID,
    accessMode: "deferred",
    accessRevision: 0,
    status: "saved_only",
    hostId: null,
    hostName: null,
    patterns: [],
    hosts: [],
    editable: true,
    updatedAt: ADDED_AT,
    ...overrides,
  };
}

function toLegacyProtocolSecret(
  record: ScopedSecretFixtureRecord,
): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: record.secretId,
    name: record.name,
    kind: "api_key",
    protocol: "https",
    destinations: record.hosts,
    currentVersionId: record.versionId,
    revoked: false,
    updatedAt: record.updatedAt,
    variables: [],
  };
}

function toAuthnBareRow(record: ScopedSecretFixtureRecord) {
  return {
    id: record.secretId,
    name: record.name,
    kind: "api_key" as const,
    protocol: "https" as const,
    hosts: record.hosts,
    port: null,
    connector: null,
    identity: null,
    database: null,
    variables: [],
    sandboxesByDefault: record.accessMode === "fixed",
    plaintextConsent: false,
    currentVersionId: record.versionId,
    heldBy:
      record.hostId !== null
        ? [{ hostId: record.hostId, name: record.hostName }]
        : [],
    defaultGrantedBy: null,
    createdAt: record.updatedAt,
    updatedAt: record.updatedAt,
  };
}

function toAuthnScopedRow(
  record: ScopedSecretFixtureRecord,
): SandboxSecretScopedRow {
  return {
    ...toAuthnBareRow(record),
    accessMode: record.accessMode,
    destinationPatterns: record.patterns,
    accessRevision: record.accessRevision,
    scopedStatus: record.status,
  };
}

function toAccessResponse(
  record: ScopedSecretFixtureRecord,
): SandboxSecretAccessResponse {
  return {
    secretId: record.secretId,
    name: record.name,
    versionId: record.versionId,
    accessMode: record.accessMode,
    accessRevision: record.accessRevision,
    editable: record.editable,
    status: record.status,
    hostId: record.hostId,
    hostName: record.hostName,
    patterns: record.patterns,
    hosts: record.hosts,
    heldBy:
      record.hostId !== null
        ? [{ hostId: record.hostId, name: record.hostName }]
        : [],
  };
}

function defaultCapabilities(
  overrides: Partial<SandboxSecretsCapabilitiesResponseLegacy> | undefined,
): SandboxSecretsCapabilitiesResponseLegacy {
  const base: SandboxSecretsCapabilitiesResponseLegacy = {
    version: SANDBOX_SECRETS_CAPABILITIES_VERSION_LEGACY,
    canWrite: true,
    values: true,
    scopedAccess: true,
    domainPatterns: true,
    rules: [],
  };
  if (overrides === undefined) {
    return base;
  }
  return {
    ...base,
    ...overrides,
    version: SANDBOX_SECRETS_CAPABILITIES_VERSION_LEGACY,
  };
}

function renderScopedSecretsHarness(
  mounted: MountedScopedPage,
  renderMode: "page" | "panel",
): void {
  const { state, client, harness } = mounted;
  render(
    <RunnerHostContext.Provider value={dashboardRunnerHost()}>
      {renderMode === "panel" ? (
        <SecretsSettingsPanel />
      ) : (
        <SecretsPage
          client={client}
          hostId={PERSONAL_HOST_ID}
          emptyText={SECRETS_EMPTY_TEXT}
          hostName={(hostId) =>
            state.sandboxes.find((s) => s.hostId === hostId)?.hostLabel ??
            hostId
          }
        />
      )}
    </RunnerHostContext.Provider>,
    { wrapper: harness.Wrapper },
  );
}

function mountScopedSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SandboxSecretsCapabilitiesResponseLegacy>;
  readonly secrets?: ScopedSecretFixtureRecord[];
  readonly removed?: EnvironmentSecretsListResponseV12["removed"];
  readonly sandboxes?: Array<{ hostId: string; hostLabel: string }>;
  readonly renderMode?: "page" | "panel";
  readonly skipRender?: boolean;
}): MountedScopedPage {
  const environmentId =
    options.source.kind === "pool"
      ? options.source.environmentId
      : PERSONAL_ENV;
  const isTeam =
    options.source.kind === "pool" && options.source.configuration === "team";
  const effectiveRole: "owner" | "admin" | "editor" | "viewer" =
    options.source.kind === "pool" && isTeam
      ? (options.source.effectiveRole ?? "editor")
      : "owner";
  const state: ScopedHarnessState = {
    environmentId,
    capabilities: defaultCapabilities(options.capabilities),
    secrets: options.secrets ?? [],
    removed: options.removed ?? [],
    versions: [
      {
        versionId: VERSION_1_ID,
        ordinal: 1,
        createdAt: ADDED_AT,
        supersededAt: null,
        destroyedAt: null,
        current: true,
        rotationState: null,
      },
    ],
    sandboxes: options.sandboxes ?? [
      { hostId: SANDBOX_1_ID, hostLabel: "build-preview" },
      { hostId: SANDBOX_2_ID, hostLabel: "staging-pod" },
    ],
    nextNameTakenConflict: null,
    nextAccessConflict: null,
    nextReplaceStale: false,
    nextValueCreateThrowsOnce: false,
    nextReplaceThrowsOnce: false,
    valueCreateBodies: [],
    accessPutBodies: [],
    replaceBodies: [],
    destroyedRequests: [],
  };

  const harness = mountTeamPage(options.source, {
    "environment.status": () => environmentStatusFixture({ principal: null }),
    "environment.list": () => ({
      environments: [
        {
          environmentId,
          ownerKind: isTeam ? ("organization" as const) : ("user" as const),
          ownerId: isTeam ? "team-a" : "user-me",
          roomId: "room-secrets",
          label: isTeam ? "Acme" : "Personal",
          effectiveRole,
          kind: isTeam ? ("team" as const) : ("personal" as const),
          hostCount: state.sandboxes.length + 1,
          providerHandle: isTeam ? "handle-a" : null,
        },
      ],
    }),
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: PERSONAL_HOST_ID,
          hostLabel: "mac-laptop",
          kind: "personal",
          enrolledByUserId: "user-me",
        },
        ...state.sandboxes.map((sandbox) => ({
          ...reachableHost,
          hostId: sandbox.hostId,
          hostLabel: sandbox.hostLabel,
          kind: "sandbox" as const,
          enrolledByUserId: "user-me",
        })),
      ],
    }),
    "environment.secrets.list": () => ({
      secrets: state.secrets.map(toLegacyProtocolSecret),
      removed: state.removed,
    }),
    "environment.secrets.versions": () => ({
      versions: [...state.versions],
      removal: null,
    }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
    "environment.secrets.destroy": (params) => {
      state.destroyedRequests.push({
        secretId: params.secretId,
        versionId: params.versionId,
        environmentId: params.environmentId ?? "",
      });
      state.secrets = state.secrets.filter(
        (entry) => entry.secretId !== params.secretId,
      );
      return { outcome: "revoked" as const };
    },
    "environment.history": () => ({
      readerScope: "full" as const,
      entries: [],
      hostStates: [],
    }),
  });

  const baseEnvPath = `/api/v3/environments/${encodeURIComponent(environmentId)}/secrets`;

  harness.cloudResponses.set(`GET ${baseEnvPath}/capabilities`, () =>
    authnAnswer(200, state.capabilities),
  );

  harness.cloudResponses.set(`GET ${baseEnvPath}`, (request) => {
    const include = new URL(request.url).searchParams.get("include");
    if (include === "scoped_metadata") {
      return authnAnswer(200, {
        secrets: state.secrets.map(toAuthnScopedRow),
        removed: state.removed,
      });
    }
    return authnAnswer(200, {
      secrets: state.secrets.map(toAuthnBareRow),
      removed: state.removed,
    });
  });

  harness.cloudResponses.set(`POST ${baseEnvPath}/values`, (request) => {
    const body = sandboxSecretValueCreateDeferredRequestSchema.parse(
      request.body,
    );
    if (state.nextValueCreateThrowsOnce) {
      state.nextValueCreateThrowsOnce = false;
      throw new Error("simulated value create transport failure");
    }
    state.valueCreateBodies.push(body);
    if (state.nextNameTakenConflict !== null) {
      const conflict = state.nextNameTakenConflict;
      state.nextNameTakenConflict = null;
      if (
        !state.secrets.some((entry) => entry.secretId === conflict.secretId)
      ) {
        state.secrets = [
          ...state.secrets,
          makeScopedRecord({
            secretId: conflict.secretId,
            name: conflict.name,
            versionId: conflict.versionId,
            accessMode: conflict.accessMode,
            accessRevision: conflict.accessRevision,
          }),
        ];
      }
      return authnAnswer(409, {
        code: "secret_name_taken",
        message: conflict.message,
        secretId: conflict.secretId,
        name: conflict.name,
        versionId: conflict.versionId,
        kind: "api_key",
        accessMode: conflict.accessMode,
        accessRevision: conflict.accessRevision,
        heldBy: [],
        patterns: [],
        hosts: [],
      });
    }
    const matchingRule =
      typeof body.templateId === "string"
        ? (state.capabilities.rules.find(
            (rule) => rule.templateId === body.templateId,
          ) ?? null)
        : null;
    const created: ScopedSecretFixtureRecord = makeScopedRecord({
      secretId: SECRET_NEW_ID,
      name: body.name,
      versionId: VERSION_NEW_ID,
      accessMode: matchingRule !== null ? "scoped" : "deferred",
      accessRevision: matchingRule !== null ? 1 : 0,
      status: matchingRule !== null ? "active" : "saved_only",
      hostId: matchingRule?.hostId ?? null,
      hostName: matchingRule?.hostName ?? null,
      patterns: matchingRule !== null ? [...matchingRule.patterns] : [],
    });
    state.secrets = [...state.secrets, created];
    return authnAnswer(201, {
      secretId: created.secretId,
      name: created.name,
      versionId: created.versionId,
      accessMode: created.accessMode === "scoped" ? "scoped" : "deferred",
      accessRevision: created.accessRevision,
      status: created.status,
      hostId: created.hostId,
      hostName: created.hostName,
      patterns: created.patterns,
      replayed: false,
    });
  });

  for (const id of [SECRET_1_ID, SECRET_2_ID, SECRET_NEW_ID]) {
    harness.cloudResponses.set(`GET ${baseEnvPath}/${id}/access`, () => {
      const found = state.secrets.find((entry) => entry.secretId === id);
      if (found === undefined) {
        return authnAnswer(404, { code: "secret_not_found", error: "Missing" });
      }
      return authnAnswer(200, toAccessResponse(found));
    });

    harness.cloudResponses.set(`PUT ${baseEnvPath}/${id}/access`, (request) => {
      const body = sandboxSecretAccessPutRequestSchema.parse(request.body);
      state.accessPutBodies.push({ secretId: id, body });
      if (state.nextAccessConflict !== null) {
        const conflict = state.nextAccessConflict;
        state.nextAccessConflict = null;
        state.secrets = state.secrets.map((entry) =>
          entry.secretId === id
            ? {
                ...entry,
                accessMode: conflict.access.accessMode,
                accessRevision: conflict.access.accessRevision,
                status: conflict.access.status,
                hostId: conflict.access.hostId,
                hostName: conflict.access.hostName,
                patterns: [...conflict.access.patterns],
              }
            : entry,
        );
        return authnAnswer(409, conflict);
      }
      const found = state.secrets.find((entry) => entry.secretId === id);
      if (found === undefined) {
        return authnAnswer(404, { code: "secret_not_found", error: "Missing" });
      }
      const nextPatterns = [...body.patterns];
      const nextHostId =
        body.hostId !== null && nextPatterns.length > 0 ? body.hostId : null;
      const nextHostName =
        nextHostId === null
          ? null
          : (state.sandboxes.find((s) => s.hostId === nextHostId)?.hostLabel ??
            nextHostId);
      const updated: ScopedSecretFixtureRecord = {
        ...found,
        accessMode: nextPatterns.length === 0 ? "deferred" : "scoped",
        accessRevision: found.accessRevision + 1,
        status: nextPatterns.length === 0 ? "saved_only" : "active",
        hostId: nextHostId,
        hostName: nextHostName,
        patterns: nextPatterns,
      };
      state.secrets = state.secrets.map((entry) =>
        entry.secretId === id ? updated : entry,
      );
      return authnAnswer(200, {
        access: toAccessResponse(updated),
        replayed: false,
      });
    });

    harness.cloudResponses.set(`PATCH ${baseEnvPath}/${id}`, (request) => {
      const body = replaceBodySchema.parse(request.body);
      if (state.nextReplaceThrowsOnce) {
        state.nextReplaceThrowsOnce = false;
        throw new Error("simulated replace transport failure");
      }
      state.replaceBodies.push({ secretId: id, body });
      if (state.nextReplaceStale) {
        state.nextReplaceStale = false;
        return authnAnswer(409, {
          code: "secret_version_stale",
          currentVersionId: VERSION_2_ID,
          changedBy: { kind: "dashboard" },
        });
      }
      state.secrets = state.secrets.map((entry) =>
        entry.secretId === id ? { ...entry, versionId: VERSION_2_ID } : entry,
      );
      return authnAnswer(200, {
        secret: toAuthnBareRow(
          state.secrets.find((entry) => entry.secretId === id) ??
            makeScopedRecord({ secretId: id, versionId: VERSION_2_ID }),
        ),
        rotation: {
          rotationId: "50000000-0000-4000-8000-000000000001",
          versionId: VERSION_2_ID,
        },
      });
    });
  }

  const client = requireTeamHostClient();
  const mounted: MountedScopedPage = { state, client, harness };
  if (options.skipRender !== true) {
    renderScopedSecretsHarness(mounted, options.renderMode ?? "page");
  }

  return mounted;
}

function environmentSecretsPath(environmentId: string): string {
  return `/api/v3/environments/${encodeURIComponent(environmentId)}/secrets`;
}

function requestedUrls(harness: TeamPageHarness, fragment: string): string[] {
  return harness.cloudRequests
    .map((request) => request.url)
    .filter((url) => url.includes(fragment));
}

/** Answers the scoped-metadata list read with a failure; the bare list stays. */
function withholdScopedMetadata(
  harness: TeamPageHarness,
  environmentId: string,
): void {
  const listPath = `GET ${environmentSecretsPath(environmentId)}`;
  const bareList = harness.cloudResponses.get(listPath);
  if (bareList === undefined) {
    throw new Error("Expected the secrets list handler");
  }
  harness.cloudResponses.set(listPath, (request) =>
    new URL(request.url).searchParams.get("include") === "scoped_metadata"
      ? authnAnswer(500, { code: "unavailable", error: "Unavailable" })
      : bareList(request),
  );
}

function expectRowDoesNotClaimSavedOnly(row: HTMLElement): void {
  expect(within(row).queryByTestId("secret-row-setup-access")).toBeNull();
  expect(within(row).getByTestId("secret-row-usage").textContent).not.toContain(
    "No sandbox access yet",
  );
  expect(row.textContent).not.toContain("Set up access");
}

async function openRowMenuAction(
  user: UserEvent,
  row: HTMLElement,
  actionTestId:
    | "secret-row-replace"
    | "secret-row-manage-access"
    | "secret-row-domain-limits"
    | "secret-row-remove"
    | "secret-row-details",
): Promise<void> {
  await user.click(within(row).getByTestId("secret-row-menu"));
  await user.click(await screen.findByTestId(actionTestId));
}

function assertNoSecretInQueryOrMutationCaches(
  harness: TeamPageHarness,
  secretValue: string,
): void {
  const serialized = JSON.stringify([
    ...harness.queryClient
      .getQueryCache()
      .getAll()
      .map((q) => q.state),
    ...harness.queryClient
      .getMutationCache()
      .getAll()
      .map((m) => m.state),
  ]);
  expect(serialized).not.toContain(secretValue);
  expect(serialized).not.toContain(JSON.stringify(secretValue).slice(1, -1));
}

function pasteTextInto(element: HTMLElement, text: string): void {
  fireEvent.paste(element, {
    clipboardData: {
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
    pick: null,
  });
});

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
  navigateToSettingsSectionMock.mockReset();
  useAuthStore.setState({ status: "signed-out" });
});

describe("Legacy scoped build · SecretsPage two-field inline editor", () => {
  it("opens the two-field editor on an empty Personal page, saves an unbound secret, expands details on name click, and keeps Setup access persistent", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    expect(screen.queryByTestId("secrets-add")).toBeNull();

    const nameInput = asInput(within(editor).getByTestId("secret-editor-name"));
    const valueInput = asInput(
      within(editor).getByTestId("secret-editor-value"),
    );
    const revealButton = within(editor).getByTestId("secret-editor-reveal");
    const submitButton = asButton(
      within(editor).getByTestId("secret-editor-submit"),
    );

    expect(valueInput.type).toBe("password");
    expect(submitButton.disabled).toBe(true);

    await user.type(nameInput, "WEATHER_TOKEN");
    await user.type(valueInput, TYPED_SECRET);
    expect(submitButton.disabled).toBe(false);

    await user.click(revealButton);
    expect(valueInput.type).toBe("text");
    expect(revealButton.getAttribute("aria-pressed")).toBe("true");
    await user.click(revealButton);
    expect(valueInput.type).toBe("password");

    await user.click(submitButton);

    const notice = await screen.findByTestId("secret-row-notice");
    expect(notice.textContent).toContain(SECRET_SAVED_UNBOUND_NOTICE);
    expect(state.valueCreateBodies).toHaveLength(1);
    expect(state.valueCreateBodies[0]).toMatchObject({
      name: "WEATHER_TOKEN",
      value: TYPED_SECRET,
    });
    expect(state.valueCreateBodies[0]?.operationId).toMatch(/^[0-9a-f-]{36}$/i);
    assertNoSecretInQueryOrMutationCaches(harness, TYPED_SECRET);

    const row = await screen.findByTestId("secret-scoped-row");
    expect(within(row).queryByTestId("secret-row-expanded")).toBeNull();
    expect(within(row).getByTestId("secret-row-setup-access").textContent).toBe(
      "Set up access",
    );

    const nameButton = within(row).getByTestId("secret-row-name");
    await user.click(nameButton);
    expect(nameButton.getAttribute("aria-expanded")).toBe("true");
    const expanded = within(row).getByTestId("secret-row-expanded");
    expect(
      within(expanded).getByTestId("secret-row-masked-value").textContent,
    ).toBe("••••••••");
    expect(within(expanded).getByTestId("secret-row-usage").textContent).toBe(
      "No sandbox access yet.",
    );
    expect(
      within(expanded).getByTestId("secret-row-expanded-manage-access")
        .textContent,
    ).toContain("Set up access");

    await user.click(within(row).getByTestId("secret-row-notice-dismiss"));
    expect(screen.queryByTestId("secret-row-notice")).toBeNull();
    expect(within(row).getByTestId("secret-row-setup-access").textContent).toBe(
      "Set up access",
    );

    await user.click(within(row).getByTestId("secret-row-setup-access"));
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    await user.click(within(accessPanel).getByTestId("secret-access-cancel"));
    expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    expect(within(row).getByTestId("secret-row-setup-access").textContent).toBe(
      "Set up access",
    );
  });

  it("advertises an existing approved environment rule and sends templateId and templateRevision on save", async () => {
    const user = userEvent.setup();
    const rule: SandboxSecretEnvironmentRule = {
      templateId: "tpl-stripe",
      revision: 4,
      name: "STRIPE_KEY",
      hostId: SANDBOX_1_ID,
      hostName: "build-preview",
      patterns: ["api.stripe.com"],
    };
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      capabilities: { rules: [rule] },
      secrets: [],
    });

    const nameInput = await screen.findByTestId("secret-editor-name");
    const valueInput = screen.getByTestId("secret-editor-value");

    await user.type(nameInput, "STRIPE_KEY");
    await user.type(valueInput, TYPED_SECRET);

    const coverage = await screen.findByTestId(
      "secret-editor-approved-coverage",
    );
    expect(coverage.textContent).toContain("build-preview gets access on save");
    expect(coverage.textContent).toContain("api.stripe.com");

    await user.click(screen.getByTestId("secret-editor-submit"));

    const notice = await screen.findByTestId("secret-row-notice");
    expect(notice.textContent).toContain(
      "STRIPE_KEY saved. An existing rule in Personal gives build-preview access.",
    );
    expect(state.valueCreateBodies[0]).toMatchObject({
      name: "STRIPE_KEY",
      templateId: "tpl-stripe",
      templateRevision: 4,
    });
  });

  it("handles single-line NAME=value paste with equals signs and rejects multi-line or invalid-key pastes", async () => {
    mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const nameInput = asInput(await screen.findByTestId("secret-editor-name"));
    const valueInput = asInput(screen.getByTestId("secret-editor-value"));

    pasteTextInto(nameInput, "FIRST=1\nSECOND=2");
    expect(screen.getByTestId("secret-editor-problem").textContent).toBe(
      SECRET_PASTE_SINGLE_LINE_MESSAGE,
    );
    expect(nameInput.value).toBe("");
    expect(valueInput.value).toBe("");

    pasteTextInto(nameInput, "9BAD=token");
    expect(screen.getByTestId("secret-editor-problem").textContent).toBe(
      SECRET_PASTE_INVALID_KEY_MESSAGE,
    );

    pasteTextInto(nameInput, "API_TOKEN=part1=part2==");
    expect(screen.queryByTestId("secret-editor-problem")).toBeNull();
    expect(nameInput.value).toBe("API_TOKEN");
    expect(valueInput.value).toBe("part1=part2==");
    expect(valueInput.type).toBe("password");
    expect(document.activeElement).toBe(valueInput);
  });

  it("validates variable grammar, database URLs, duplicates, server 409 conflicts, and Escape cancellation on populated pages", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({ secretId: SECRET_1_ID, name: "EXISTING_KEY" }),
      ],
    });

    const addButton = await screen.findByTestId("secrets-add");
    await user.click(addButton);

    const nameInput = asInput(await screen.findByTestId("secret-editor-name"));
    const valueInput = asInput(screen.getByTestId("secret-editor-value"));

    await user.type(nameInput, "bad_name");
    await user.type(valueInput, "tok");
    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(screen.getByTestId("secret-editor-problem").textContent).toBe(
      SECRET_NAME_GRAMMAR_MESSAGE,
    );
    expect(nameInput.getAttribute("aria-invalid")).toBe("true");
    expect(state.valueCreateBodies).toHaveLength(0);

    await user.clear(nameInput);
    await user.type(nameInput, "EXISTING_KEY");
    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(screen.getByTestId("secret-editor-problem").textContent).toContain(
      SECRET_DUPLICATE_NAME_MESSAGE,
    );
    expect(state.valueCreateBodies).toHaveLength(0);

    await user.clear(nameInput);
    await user.type(nameInput, "DB_TOKEN");
    await user.clear(valueInput);
    await user.click(screen.getByTestId("secret-editor-reveal"));
    expect(valueInput.type).toBe("text");
    await user.type(valueInput, "postgres://user:pass@db.example.com/prod");
    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(screen.getByTestId("secret-editor-problem").textContent).toContain(
      SECRET_DATABASE_URL_MESSAGE,
    );
    await user.click(screen.getByTestId("secret-editor-open-database"));
    expect(navigateToSettingsSectionMock).not.toHaveBeenCalled();
    expect(valueInput.value).toBe("");
    expect(valueInput.type).toBe("password");

    const intakeDialog = await screen.findByTestId("add-secret-dialog");
    expect(
      asInput(within(intakeDialog).getByTestId("secret-form-port")).value,
    ).toBe("5432");
    const intakeValue = asInput(
      within(intakeDialog).getByTestId("secret-form-value"),
    );
    expect(intakeValue.type).toBe("password");
    expect(intakeValue.value).toBe("");
    expect(
      within(intakeDialog).getByTestId("secret-form-consent").textContent,
    ).toContain("pass through Traycer's gateway");

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
  });

  it("recovers from server name conflict with one version-pinned replace, stale rejection, and no second creation", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({ secretId: SECRET_1_ID, name: "EXISTING_KEY" }),
      ],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const nameInput = asInput(await screen.findByTestId("secret-editor-name"));
    const valueInput = asInput(screen.getByTestId("secret-editor-value"));

    state.nextNameTakenConflict = {
      secretId: SECRET_2_ID,
      name: "RACE_KEY",
      versionId: VERSION_1_ID,
      accessMode: "deferred",
      accessRevision: 0,
      message: "RACE_KEY already exists on the server.",
    };
    await user.type(nameInput, "RACE_KEY");
    await user.type(valueInput, TYPED_SECRET);
    await user.click(screen.getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Replace value" }),
      ).toBeTruthy();
    });
    expect(nameInput.readOnly).toBe(true);
    expect(nameInput.value).toBe("RACE_KEY");
    expect(state.valueCreateBodies).toHaveLength(1);
    expect(state.replaceBodies).toHaveLength(0);
    expect(
      state.secrets.filter((entry) => entry.name === "RACE_KEY"),
    ).toHaveLength(1);
    expect(
      state.secrets.some((entry) => entry.secretId === SECRET_NEW_ID),
    ).toBe(false);

    state.nextReplaceStale = true;
    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(
      (await screen.findByTestId("secret-editor-problem")).textContent,
    ).toBe(SECRET_REPLACE_STALE);
    expect(state.replaceBodies).toHaveLength(1);
    expect(state.replaceBodies[0]).toEqual({
      secretId: SECRET_2_ID,
      body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
    });
    expect(state.valueCreateBodies).toHaveLength(1);

    await user.click(screen.getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });
    expect(state.replaceBodies).toHaveLength(2);
    expect(state.replaceBodies[1]).toEqual({
      secretId: SECRET_2_ID,
      body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
    });
    expect(state.valueCreateBodies).toHaveLength(1);
    expect(
      state.secrets.filter((entry) => entry.name === "RACE_KEY"),
    ).toHaveLength(1);
    expect(
      state.secrets.find((entry) => entry.secretId === SECRET_2_ID)?.versionId,
    ).toBe(VERSION_2_ID);
    expect(await screen.findByTestId("secret-row-notice")).toBeTruthy();
    expect(screen.getByTestId("secret-row-notice").textContent).toContain(
      "RACE_KEY updated.",
    );
  });

  it("cancels replace mode after server name conflict without a replacement write", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({ secretId: SECRET_1_ID, name: "EXISTING_KEY" }),
      ],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const nameInput = asInput(await screen.findByTestId("secret-editor-name"));
    const valueInput = asInput(screen.getByTestId("secret-editor-value"));

    state.nextNameTakenConflict = {
      secretId: SECRET_2_ID,
      name: "RACE_KEY",
      versionId: VERSION_1_ID,
      accessMode: "deferred",
      accessRevision: 0,
      message: "RACE_KEY already exists on the server.",
    };
    await user.type(nameInput, "RACE_KEY");
    await user.type(valueInput, TYPED_SECRET);
    await user.click(screen.getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Replace value" }),
      ).toBeTruthy();
    });

    fireEvent.keyDown(screen.getByTestId("secret-inline-editor"), {
      key: "Escape",
    });
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(state.replaceBodies).toHaveLength(0);
    expect(state.valueCreateBodies).toHaveLength(1);

    await user.click(screen.getByTestId("secrets-add"));
    expect(asInput(screen.getByTestId("secret-editor-value")).value).toBe("");
  });

  it("places Add secret in the panel header, hides it while editing, and separates Removed secrets disclosure", async () => {
    const user = userEvent.setup();
    mountScopedSecretsPage({
      source: personalPoolSource(),
      renderMode: "panel",
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "ACTIVE_KEY",
          accessMode: "scoped",
          accessRevision: 1,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
      removed: [
        {
          id: SECRET_2_ID,
          name: "REVOKED_KEY",
          removal: {
            outcome: "revoked",
            revokedAt: ADDED_AT,
            destroyedAt: null,
            targets: [],
          },
        },
      ],
    });

    const listHeader = await screen.findByTestId("secrets-list-header");
    expect(listHeader.textContent).toContain("Secret name");
    expect(listHeader.textContent).toContain("Updated");

    const activeList = screen.getByTestId("secrets-list");
    expect(within(activeList).getAllByTestId("secret-scoped-row")).toHaveLength(
      1,
    );
    expect(within(activeList).queryByText("REVOKED_KEY")).toBeNull();

    const disclosure = screen.getByTestId("secrets-removed-disclosure");
    expect(disclosure.textContent).toContain("Removed secrets (1)");
    expect(within(disclosure).getByText("REVOKED_KEY")).toBeTruthy();

    const headerAdd = await screen.findByTestId("secrets-add");
    expect(screen.getByTestId("secrets-page").contains(headerAdd)).toBe(false);

    await user.click(headerAdd);
    expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
    expect(screen.queryByTestId("secrets-add")).toBeNull();

    fireEvent.keyDown(screen.getByTestId("secret-inline-editor"), {
      key: "Escape",
    });
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(await screen.findByTestId("secrets-add")).toBeTruthy();

    const row = within(activeList).getByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-manage-access");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    expect(screen.queryByTestId("secrets-add")).toBeNull();

    await user.click(within(accessPanel).getByTestId("secret-access-cancel"));
    expect(await screen.findByTestId("secrets-add")).toBeTruthy();
  });

  it("supports two-field save and scoped access on a team editor page while restricting read-only viewers", async () => {
    const user = userEvent.setup();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: TEAM_ENV },
    });
    const { state } = mountScopedSecretsPage({
      source: poolSource("editor"),
      secrets: [],
    });

    await user.type(
      await screen.findByTestId("secret-editor-name"),
      "TEAM_TOKEN",
    );
    await user.type(screen.getByTestId("secret-editor-value"), TYPED_SECRET);
    await user.click(screen.getByTestId("secret-editor-submit"));

    await screen.findByTestId("secret-row-notice");
    expect(state.valueCreateBodies).toHaveLength(1);
    expect(
      screen.getByTestId("secret-scoped-row").getAttribute("data-secret-name"),
    ).toBe("TEAM_TOKEN");

    cleanup();
    resetTeamPageHarness();
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: TEAM_ENV },
    });
    mountScopedSecretsPage({
      source: poolSource("viewer"),
      secrets: [makeScopedRecord({ secretId: SECRET_1_ID, name: "TEAM_KEY" })],
    });

    await screen.findByText("TEAM_KEY");
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    expect(screen.queryByTestId("secrets-add")).toBeNull();
    expect(screen.queryByTestId("secret-row-setup-access")).toBeNull();
    expect(screen.queryByTestId("secret-row-menu")).toBeNull();
  });
});

describe("SecretInlineEditor standalone replacement and pagehide clearing", () => {
  it("switches to replace mode on duplicate and clears typed value on pagehide", async () => {
    const user = userEvent.setup();
    const onSwitchToReplace =
      vi.fn<(entry: ExistingSecretLookupEntry) => void>();
    const existingEntry: ExistingSecretLookupEntry = {
      secretId: SECRET_1_ID,
      name: "STRIPE_KEY",
      currentVersionId: VERSION_1_ID,
      sandboxLabel: "build-preview",
      hasFixedDestinations: false,
    };

    render(
      <SecretInlineEditor
        mode={{ kind: "add" }}
        configurationName="Personal"
        approvedRules={[]}
        existingSecrets={[existingEntry]}
        isPending={false}
        externalProblem={null}
        onClearExternalProblem={() => undefined}
        onCreateValue={() => undefined}
        onReplaceValue={() => undefined}
        onSwitchToReplace={onSwitchToReplace}
        onOpenDatabaseConnections={null}
        onCancel={() => undefined}
        pageEmptyList={false}
      />,
    );

    const nameInput = screen.getByTestId("secret-editor-name");
    const valueInput = asInput(screen.getByTestId("secret-editor-value"));
    await user.type(nameInput, "STRIPE_KEY");
    await user.type(valueInput, "secret-123");
    await user.click(screen.getByTestId("secret-editor-reveal"));
    expect(valueInput.type).toBe("text");

    await user.click(screen.getByTestId("secret-editor-submit"));
    await user.click(screen.getByTestId("secret-editor-replace-instead"));
    expect(onSwitchToReplace).toHaveBeenCalledWith(existingEntry);

    fireEvent(window, new Event("pagehide"));
    expect(valueInput.value).toBe("");
    expect(valueInput.type).toBe("password");
  });
});

describe("Legacy scoped build · Inline sandbox & domain pattern access editor", () => {
  it("binds a sandbox, syncs Include subdomains and *. prefix on paste/toggle, and saves patterns", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [makeScopedRecord({ secretId: SECRET_1_ID, name: "API_KEY" })],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await user.click(within(row).getByTestId("secret-row-setup-access"));
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );

    const trigger = within(accessPanel).getByTestId(
      "secret-access-sandbox-select",
    );
    await user.click(trigger);
    expect(screen.queryByRole("option", { name: "mac-laptop" })).toBeNull();
    await user.click(
      await screen.findByRole("option", { name: "build-preview" }),
    );

    const firstInput = asInput(
      within(accessPanel).getByTestId("secret-access-pattern-input"),
    );
    const firstCheckbox = within(accessPanel).getByTestId(
      "secret-access-include-subdomains",
    );
    const firstPreview = within(accessPanel).getByTestId(
      "secret-access-pattern-preview",
    );

    await user.type(firstInput, "api.example.com");
    expect(firstCheckbox.getAttribute("aria-checked")).toBe("false");
    expect(firstPreview.textContent).toBe("Matches only api.example.com.");

    await user.click(firstCheckbox);
    expect(firstInput.value).toBe("*.api.example.com");
    expect(firstCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(firstPreview.textContent).toBe(
      "Matches api.example.com and all its subdomains.",
    );

    await user.click(firstCheckbox);
    expect(firstInput.value).toBe("api.example.com");

    await user.click(
      within(accessPanel).getByTestId("secret-access-add-pattern"),
    );
    const inputs = within(accessPanel)
      .getAllByTestId("secret-access-pattern-input")
      .map(asInput);
    const checkboxes = within(accessPanel).getAllByTestId(
      "secret-access-include-subdomains",
    );
    const previews = within(accessPanel).getAllByTestId(
      "secret-access-pattern-preview",
    );

    await user.click(inputs[1]);
    await user.paste("*.example.com");
    expect(checkboxes[1].getAttribute("aria-checked")).toBe("true");
    expect(previews[1].textContent).toBe(
      "Matches example.com and all its subdomains.",
    );

    const saveButton = asButton(
      within(accessPanel).getByTestId("secret-access-save"),
    );
    expect(saveButton.disabled).toBe(false);
    await user.click(saveButton);

    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    });
    expect(state.accessPutBodies).toHaveLength(1);
    expect(state.accessPutBodies[0]).toMatchObject({
      secretId: SECRET_1_ID,
      body: {
        versionId: VERSION_1_ID,
        accessRevision: 0,
        hostId: SANDBOX_1_ID,
        patterns: ["api.example.com", "*.example.com"],
      },
    });
    expect(state.accessPutBodies[0]?.body.operationId).toMatch(
      /^[0-9a-f-]{36}$/i,
    );

    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-setup-access")).toBeNull();
    });
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "Available to build-preview (api.example.com, *.example.com).",
    );
  });

  it("rejects invalid patterns, public/shared suffixes, duplicates, and caps at 16 patterns", async () => {
    const user = userEvent.setup();
    mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          accessMode: "scoped",
          accessRevision: 1,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-manage-access");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );

    const saveButton = asButton(
      within(accessPanel).getByTestId("secret-access-save"),
    );
    const firstInput = asInput(
      within(accessPanel).getByTestId("secret-access-pattern-input"),
    );
    const firstPreview = within(accessPanel).getByTestId(
      "secret-access-pattern-preview",
    );

    for (const bad of ["*", "https://api.example.com/v1", "127.0.0.1"]) {
      fireEvent.change(firstInput, { target: { value: bad } });
      expect(firstInput.getAttribute("aria-invalid")).toBe("true");
      expect(firstPreview.textContent).toBe(INVALID_DOMAIN_PATTERN_MESSAGE);
      expect(saveButton.disabled).toBe(true);
    }

    for (const suffix of ["co.uk", "*.vercel.app"]) {
      fireEvent.change(firstInput, { target: { value: suffix } });
      expect(firstPreview.textContent).toBe(PUBLIC_SUFFIX_PATTERN_MESSAGE);
      expect(saveButton.disabled).toBe(true);
    }

    fireEvent.change(firstInput, { target: { value: "example.com" } });
    await user.click(
      within(accessPanel).getByTestId("secret-access-add-pattern"),
    );
    const inputs = within(accessPanel).getAllByTestId(
      "secret-access-pattern-input",
    );
    const previews = within(accessPanel).getAllByTestId(
      "secret-access-pattern-preview",
    );
    fireEvent.change(inputs[1], { target: { value: "*.example.com" } });
    expect(previews[1].textContent).toBe(DUPLICATE_DOMAIN_PATTERN_MESSAGE);
    expect(saveButton.disabled).toBe(true);

    for (let i = 2; i < MAX_SECRET_DOMAIN_PATTERNS; i += 1) {
      await user.click(
        within(accessPanel).getByTestId("secret-access-add-pattern"),
      );
    }
    expect(
      within(accessPanel).getAllByTestId("secret-access-pattern-row"),
    ).toHaveLength(MAX_SECRET_DOMAIN_PATTERNS);
    expect(
      within(accessPanel).queryByTestId("secret-access-add-pattern"),
    ).toBeNull();
  });

  it("withdraws access when clearing the last pattern, discards on Escape, and handles 409 conflicts", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          accessMode: "scoped",
          accessRevision: 2,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-manage-access");
    let accessPanel = await within(row).findByTestId("secret-row-access-panel");

    fireEvent.change(
      within(accessPanel).getByTestId("secret-access-pattern-input"),
      { target: { value: "changed.example.com" } },
    );
    fireEvent.keyDown(within(accessPanel).getByTestId("secret-access-editor"), {
      key: "Escape",
    });
    expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    expect(state.accessPutBodies).toHaveLength(0);

    await openRowMenuAction(user, row, "secret-row-manage-access");
    accessPanel = await within(row).findByTestId("secret-row-access-panel");
    expect(
      asInput(within(accessPanel).getByTestId("secret-access-pattern-input"))
        .value,
    ).toBe("api.example.com");

    state.nextAccessConflict = {
      code: "secret_access_stale",
      message: "Access was updated in another window.",
      access: toAccessResponse(
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          accessMode: "scoped",
          accessRevision: 3,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com", "cdn.example.com"],
        }),
      ),
    };
    await user.click(
      within(accessPanel).getByTestId("secret-access-pattern-remove"),
    );
    expect(
      within(accessPanel).getByTestId("secret-access-empty-patterns")
        .textContent,
    ).toBe("No patterns left. Saving removes sandbox access.");
    await user.click(within(accessPanel).getByTestId("secret-access-save"));

    expect(
      (await within(accessPanel).findByTestId("secret-access-error"))
        .textContent,
    ).toBe("Access was updated in another window.");
    await waitFor(() => {
      expect(
        within(accessPanel).getAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(2);
    });

    const removeButtons = within(accessPanel).getAllByTestId(
      "secret-access-pattern-remove",
    );
    await user.click(removeButtons[0]);
    await user.click(
      within(accessPanel).getByTestId("secret-access-pattern-remove"),
    );
    await user.click(within(accessPanel).getByTestId("secret-access-save"));

    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    });
    expect(state.accessPutBodies.at(-1)?.body).toMatchObject({
      hostId: null,
      patterns: [],
    });
    await waitFor(() => {
      expect(within(row).getByTestId("secret-row-setup-access")).toBeTruthy();
    });
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "No sandbox access yet.",
    );
  });

  it("shows read-only fixed access note without a save button and renders failed row status when expanded", async () => {
    const user = userEvent.setup();
    mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "FIXED_KEY",
          accessMode: "fixed",
          status: "active",
          hosts: ["api.stripe.com"],
          editable: false,
        }),
        makeScopedRecord({
          secretId: SECRET_2_ID,
          name: "FAILED_KEY",
          accessMode: "scoped",
          accessRevision: 1,
          status: "failed",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
    });

    const rows = await screen.findAllByTestId("secret-scoped-row");
    expect(
      within(rows[1]).getByTestId("secret-row-setup-access").textContent,
    ).toContain("Set up access");
    await user.click(within(rows[1]).getByTestId("secret-row-name"));
    expect(within(rows[1]).getByTestId("secret-row-usage").textContent).toBe(
      "Access update didn't finish. Open Manage access to retry.",
    );

    await openRowMenuAction(user, rows[0], "secret-row-manage-access");
    const accessPanel = await within(rows[0]).findByTestId(
      "secret-row-access-panel",
    );
    expect(
      within(accessPanel).getByTestId("secret-access-readonly-note")
        .textContent,
    ).toBe(SECRET_FIXED_ACCESS_READONLY_LINE);
    expect(within(accessPanel).queryByTestId("secret-access-save")).toBeNull();
    await user.click(within(accessPanel).getByTestId("secret-access-cancel"));
    expect(within(rows[0]).queryByTestId("secret-row-access-panel")).toBeNull();
  });
});

describe("Legacy scoped build · Inline replace and row removal", () => {
  it("recovers inline replace after a thrown transport failure", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({ secretId: SECRET_1_ID, name: "EXISTING_KEY" }),
      ],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    state.nextNameTakenConflict = {
      secretId: SECRET_2_ID,
      name: "RACE_KEY",
      versionId: VERSION_1_ID,
      accessMode: "deferred",
      accessRevision: 0,
      message: "RACE_KEY already exists on the server.",
    };
    await user.type(
      asInput(await screen.findByTestId("secret-editor-name")),
      "RACE_KEY",
    );
    await user.type(
      asInput(screen.getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(screen.getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(
        screen.getByRole("heading", { name: "Replace value" }),
      ).toBeTruthy();
    });

    state.nextReplaceThrowsOnce = true;
    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(
      (await screen.findByTestId("secret-editor-problem")).textContent,
    ).toBe(SECRET_REPLACE_UNCONFIRMED);
    expect(state.replaceBodies).toHaveLength(0);

    await user.click(screen.getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });
    expect(state.replaceBodies).toHaveLength(1);
  });

  it("recovers environment inline create after a thrown transport failure", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    state.nextValueCreateThrowsOnce = true;
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "RETRY_ENV_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(state.environmentValueCreateBodies).toHaveLength(0);
    });
    expect(within(editor).getByTestId("secret-editor-name")).toBeTruthy();

    await user.click(within(editor).getByTestId("secret-editor-submit"));
    await screen.findByTestId("secret-scoped-row");
    expect(state.environmentValueCreateBodies).toHaveLength(1);
  });

  it("replaces a scoped secret value inline through the row menu and handles stale version conflicts", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "SCOPED_KEY",
          accessMode: "scoped",
          accessRevision: 1,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-replace");
    const replacePanel = await within(row).findByTestId(
      "secret-row-replace-panel",
    );

    expect(
      within(replacePanel).getByTestId("secret-editor-replace-warning")
        .textContent,
    ).toBe("This change affects build-preview.");

    const valueInput = within(replacePanel).getByTestId("secret-editor-value");
    state.nextReplaceStale = true;
    await user.type(valueInput, TYPED_SECRET);
    await user.click(within(replacePanel).getByTestId("secret-editor-submit"));

    expect(
      (await within(replacePanel).findByTestId("secret-editor-problem"))
        .textContent,
    ).toBe(SECRET_REPLACE_STALE);

    await user.click(within(replacePanel).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-replace-panel")).toBeNull();
    });
    expect(state.replaceBodies).toHaveLength(2);
    expect(state.replaceBodies[0]).toEqual({
      secretId: SECRET_1_ID,
      body: {
        expectedVersionId: VERSION_1_ID,
        value: TYPED_SECRET,
      },
    });
    assertNoSecretInQueryOrMutationCaches(harness, TYPED_SECRET);
  });

  it("focuses Cancel on inline Remove from the row menu, cancels on Escape, and removes only the targeted row on confirm", async () => {
    const user = userEvent.setup();
    const { state } = mountScopedSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeScopedRecord({
          secretId: SECRET_1_ID,
          name: "FIRST_KEY",
          accessMode: "deferred",
          status: "saved_only",
        }),
        makeScopedRecord({
          secretId: SECRET_2_ID,
          name: "SECOND_KEY",
          accessMode: "scoped",
          accessRevision: 1,
          status: "active",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
          patterns: ["api.example.com"],
        }),
      ],
    });

    const rows = await screen.findAllByTestId("secret-scoped-row");
    expect(rows).toHaveLength(2);

    await openRowMenuAction(user, rows[1], "secret-row-remove");
    const deletePanel = await within(rows[1]).findByTestId(
      "secret-inline-delete-panel",
    );
    expect(
      within(deletePanel).getByTestId("secret-remove-impact").textContent,
    ).toBe("build-preview will lose access.");
    expect(document.activeElement).toBe(
      within(deletePanel).getByTestId("secret-remove-cancel"),
    );
    expect(within(rows[0]).getByTestId("secret-row-menu")).toBeTruthy();

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(
        within(rows[1]).queryByTestId("secret-inline-delete-panel"),
      ).toBeNull();
    });
    expect(state.destroyedRequests).toHaveLength(0);

    await openRowMenuAction(user, rows[1], "secret-row-remove");
    const reopenedPanel = await within(rows[1]).findByTestId(
      "secret-inline-delete-panel",
    );
    await user.click(
      within(reopenedPanel).getByTestId("secret-remove-confirm"),
    );

    await waitFor(() => {
      expect(state.destroyedRequests).toHaveLength(1);
    });
    expect(state.destroyedRequests[0]).toEqual({
      secretId: SECRET_2_ID,
      versionId: VERSION_1_ID,
      environmentId: PERSONAL_ENV,
    });
    await waitFor(() => {
      expect(screen.getAllByTestId("secret-scoped-row")).toHaveLength(1);
    });
    expect(
      screen.getByTestId("secret-scoped-row").getAttribute("data-secret-name"),
    ).toBe("FIRST_KEY");
  });

  it("shows dependent Connectors impact and multi-sandbox details when clicked on SecretInlineDeletePanel", async () => {
    const user = userEvent.setup();
    const onNavigateConnectors = vi.fn();
    render(
      <SecretInlineDeletePanel
        secretName="MCP_PAT"
        impactLine="2 sandboxes will lose access."
        impactHolderLabels={["build-preview", "staging-pod"]}
        usedBy={{
          before:
            "Used by Linear. Removing it leaves Linear without a credential; if the server needs one, it stops working until you pick another secret on ",
          link: "Connectors",
          after: ".",
        }}
        blockedReason={null}
        errorText={null}
        isPending={false}
        autoFocusCancel
        onNavigateConnectors={onNavigateConnectors}
        onCancel={() => undefined}
        onConfirm={() => undefined}
      />,
    );

    expect(screen.getByText("Which sandboxes")).toBeTruthy();
    expect(screen.getByText("build-preview")).toBeTruthy();
    expect(screen.getByText("staging-pod")).toBeTruthy();
    const usedBy = screen.getByTestId("secret-remove-used-by");
    expect(usedBy.textContent).toContain("Used by Linear.");
    await user.click(
      within(usedBy).getByRole("button", { name: "Connectors" }),
    );
    expect(onNavigateConnectors).toHaveBeenCalledTimes(1);
  });
});
describe("Environment secrets revision", () => {
  it("shows audience, view allowed domains, and posts environment payload on save", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    expect(
      within(editor).getByTestId("secret-editor-audience").textContent,
    ).toMatch(/sandbox/i);

    const allowed = within(editor).getByTestId(
      "secret-editor-view-allowed-domains",
    );
    await user.click(within(allowed).getByText("View allowed domains"));
    const body = within(editor).getByTestId(
      "secret-editor-allowed-domains-body",
    );
    expect(body.textContent).toContain("api.weather.example");
    expect(body.textContent).toContain("Enforce mode");
    expect(body.textContent).not.toMatch(/not exhaustive/i);
    expect(
      within(editor).queryByTestId("secret-access-sandbox-select"),
    ).toBeNull();

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "WEATHER_TOKEN",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    await screen.findByTestId("secret-scoped-row");
    expect(state.environmentValueCreateBodies).toHaveLength(1);
    expect(state.environmentValueCreateBodies[0]).toMatchObject({
      name: "WEATHER_TOKEN",
      value: TYPED_SECRET,
      accessMode: ENVIRONMENT_ACCESS_MODE,
      patterns: [],
    });
    expect(state.environmentValueCreateBodies[0]?.operationId).toMatch(
      /^[0-9a-f-]{36}$/i,
    );
    expect(
      within(screen.getByTestId("secret-scoped-row")).queryByTestId(
        "secret-row-setup-access",
      ),
    ).toBeNull();
  });

  it("uses Clear on an empty page without closing the inline editor", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const clearButton = within(editor).getByTestId("secret-editor-cancel");
    expect(clearButton.textContent).toBe("Clear");

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "TMP_KEY",
    );
    await user.click(clearButton);
    expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
    expect(
      asInput(within(editor).getByTestId("secret-editor-name")).value,
    ).toBe("");
  });

  it("uses Cancel on a populated page and closes inline add", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "EXISTING_KEY",
        }),
      ],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const populatedEditor = screen.getByTestId("secrets-inline-add");
    expect(
      within(populatedEditor).getByTestId("secret-editor-cancel").textContent,
    ).toBe("Cancel");
    await user.click(
      within(populatedEditor).getByTestId("secret-editor-cancel"),
    );
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
  });

  it("expands optional domain limits on add with preview and include-subdomains sync", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(
      within(editor).getByTestId("secret-editor-limit-domains-toggle"),
    );
    const panel = within(editor).getByTestId(
      "secret-editor-limit-domains-panel",
    );
    const input = asInput(
      within(panel).getByTestId("secret-access-pattern-input"),
    );
    const preview = within(panel).getByTestId("secret-access-pattern-preview");
    const includeSubdomains = within(panel).getByTestId(
      "secret-access-include-subdomains",
    );
    await user.type(input, "api.example.com");
    expect(includeSubdomains.getAttribute("aria-checked")).toBe("false");
    expect(preview.textContent).toBe("Matches only api.example.com.");
    await user.click(includeSubdomains);
    expect(input.value).toBe("*.api.example.com");
    expect(includeSubdomains.getAttribute("aria-checked")).toBe("true");
    expect(preview.textContent).toBe(
      "Matches api.example.com and all its subdomains.",
    );

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "LIMITED_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    await screen.findByTestId("secret-scoped-row");
    expect(state.environmentValueCreateBodies[0]?.patterns).toEqual([
      "*.api.example.com",
    ]);
    const row = screen.getByTestId("secret-scoped-row");
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "Available to every sandbox in this environment.",
    );
    expect(
      within(row).getByTestId("secret-row-usage").textContent,
    ).not.toContain("*.");
    expect(
      within(row).getByTestId("secret-row-domain-summary").textContent,
    ).toBe("api.example.com and its subdomains");
  });

  it("opens Domain limits from the row menu without a sandbox selector and saves environment patterns", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: [],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    expect(
      within(accessPanel).queryByTestId("secret-access-sandbox-select"),
    ).toBeNull();
    expect(
      within(accessPanel).queryByTestId("secret-access-bound-sandbox"),
    ).toBeNull();

    const patternInput = asInput(
      within(accessPanel).getByTestId("secret-access-pattern-input"),
    );
    await user.type(patternInput, "api.weather.example");
    await user.click(within(accessPanel).getByTestId("secret-access-save"));

    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    });
    expect(state.environmentAccessPutBodies).toHaveLength(1);
    expect(state.environmentAccessPutBodies[0]).toMatchObject({
      secretId: SECRET_1_ID,
      body: {
        hostId: null,
        accessMode: ENVIRONMENT_ACCESS_MODE,
        patterns: ["api.weather.example"],
      },
    });
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "Available to every sandbox in this environment.",
    );
    expect(
      within(row).getByTestId("secret-row-usage").textContent,
    ).not.toContain("api.weather.example");
    expect(
      within(row).getByTestId("secret-row-domain-summary").textContent,
    ).toBe("api.weather.example");
  });

  it("discloses widen scope before saving cleared patterns", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: ["api.weather.example"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    await user.click(
      within(accessPanel).getByTestId("secret-access-pattern-remove"),
    );
    const disclosure = await within(accessPanel).findByTestId(
      "secret-access-widen-disclosure",
    );
    expect(disclosure.textContent).toMatch(/environment/i);
    await user.click(
      within(accessPanel).getByTestId("secret-access-widen-confirm"),
    );
    await waitFor(() => {
      expect(state.environmentAccessPutBodies).toHaveLength(1);
    });
    expect(state.environmentAccessPutBodies[0]?.body.patterns).toEqual([]);
  });

  it("shows policy unavailable instead of unrestricted when network policy is missing", async () => {
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: {
        networkPolicy: null,
      },
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    expect(
      within(editor).getByTestId("secret-editor-allowed-domains-unavailable"),
    ).toBeTruthy();
    expect(within(editor).queryByText(/any domain/i)).toBeNull();
  });

  it("recovers from server name conflict with one version-pinned replace and no second creation", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "EXISTING_KEY",
        }),
      ],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const editor = await screen.findByTestId("secrets-inline-add");
    state.nextNameTakenConflict = {
      secretId: SECRET_2_ID,
      name: "RACE_KEY",
      versionId: VERSION_1_ID,
      accessMode: "deferred",
      accessRevision: 1,
      message: "RACE_KEY already exists on the server.",
    };
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "RACE_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(
        within(editor).getByRole("heading", { name: "Replace value" }),
      ).toBeTruthy();
    });
    expect(state.environmentValueCreateBodies).toHaveLength(1);

    state.nextReplaceStale = true;
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    expect(
      (await within(editor).findByTestId("secret-editor-problem")).textContent,
    ).toBe(SECRET_REPLACE_STALE);

    await user.click(within(editor).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });
    expect(
      state.replaceBodies.length + state.environmentValueCreateBodies.length,
    ).toBeGreaterThanOrEqual(1);
    expect(
      state.secrets.filter((entry) => entry.secretId === SECRET_NEW_ID),
    ).toHaveLength(0);
  });

  it("still sends engaged patterns after collapsing Limit domains", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const limitsToggle = within(editor).getByTestId(
      "secret-editor-limit-domains-toggle",
    );
    await user.click(limitsToggle);
    const panel = within(editor).getByTestId(
      "secret-editor-limit-domains-panel",
    );
    await user.type(
      asInput(within(panel).getByTestId("secret-access-pattern-input")),
      "api.example.com",
    );
    await user.click(limitsToggle);
    expect(
      within(editor).queryByTestId("secret-editor-limit-domains-panel"),
    ).toBeNull();

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "COLLAPSE_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    await screen.findByTestId("secret-scoped-row");
    expect(state.environmentValueCreateBodies).toHaveLength(1);
    expect(state.environmentValueCreateBodies[0]?.patterns).toEqual([
      "api.example.com",
    ]);
  });

  it("Remove limits clears engagement and saves without a domain limit", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(
      within(editor).getByTestId("secret-editor-limit-domains-toggle"),
    );
    const panel = within(editor).getByTestId(
      "secret-editor-limit-domains-panel",
    );
    await user.type(
      asInput(within(panel).getByTestId("secret-access-pattern-input")),
      "api.example.com",
    );
    await user.click(within(editor).getByTestId("secret-editor-remove-limits"));
    expect(
      within(editor).queryByTestId("secret-editor-limit-domains-panel"),
    ).toBeNull();
    expect(
      within(editor).queryByTestId("secret-editor-remove-limits"),
    ).toBeNull();

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "NO_LIMIT_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    await screen.findByTestId("secret-scoped-row");
    expect(state.environmentValueCreateBodies[0]?.patterns).toEqual([]);
  });

  it("blocks save when limits are engaged but patterns are still empty", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(
      within(editor).getByTestId("secret-editor-limit-domains-toggle"),
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "EMPTY_LIMIT_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    expect(state.environmentValueCreateBodies).toHaveLength(0);
    expect(
      (await within(editor).findByTestId("secret-editor-problem")).textContent,
    ).toMatch(/domain patterns/i);
  });

  it("blocks broad save when engaged invalid patterns stay collapsed", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const limitsToggle = within(editor).getByTestId(
      "secret-editor-limit-domains-toggle",
    );
    await user.click(limitsToggle);
    const panel = within(editor).getByTestId(
      "secret-editor-limit-domains-panel",
    );
    await user.type(
      asInput(within(panel).getByTestId("secret-access-pattern-input")),
      "*",
    );
    await user.click(limitsToggle);

    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "INVALID_LIMIT_KEY",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));

    expect(state.environmentValueCreateBodies).toHaveLength(0);
    expect(
      (await within(editor).findByTestId("secret-editor-problem")).textContent,
    ).toMatch(/domain patterns/i);
  });

  it("describes warn-mode allow list as examples, not exhaustive", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: {
        networkPolicy: {
          mode: "warn",
          allow: ["api.weather.example"],
        },
      },
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const allowed = within(editor).getByTestId(
      "secret-editor-view-allowed-domains",
    );
    await user.click(within(allowed).getByText("View allowed domains"));
    const body = within(editor).getByTestId(
      "secret-editor-allowed-domains-body",
    );
    expect(body.textContent).toContain("api.weather.example");
    expect(body.textContent).toContain("Warn mode");
    expect(body.textContent).toMatch(/not exhaustive/i);
  });

  it("uses environment-only v2 flags with paused scoped and domain pattern gates", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: [],
        }),
      ],
      capabilities: PAUSED_LEGACY_V2_CAPABILITY_GATES,
    });

    const row = await screen.findByTestId("secret-scoped-row");
    expect(within(row).queryByTestId("secret-row-setup-access")).toBeNull();
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    expect(
      within(accessPanel).queryByTestId("secret-access-sandbox-select"),
    ).toBeNull();
    await user.type(
      asInput(within(accessPanel).getByTestId("secret-access-pattern-input")),
      "api.weather.example",
    );
    await user.click(within(accessPanel).getByTestId("secret-access-save"));
    await waitFor(() => {
      expect(state.environmentAccessPutBodies).toHaveLength(1);
    });
    expect(state.environmentAccessPutBodies[0]?.body).toMatchObject({
      accessMode: ENVIRONMENT_ACCESS_MODE,
      patterns: ["api.weather.example"],
    });
  });

  it("keeps independent pattern rows after removing one limit and adding another", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: ["api.weather.example"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );

    await user.click(
      within(accessPanel).getByTestId("secret-access-add-pattern"),
    );
    const inputsAfterAdd = within(accessPanel)
      .getAllByTestId("secret-access-pattern-input")
      .map(asInput);
    expect(inputsAfterAdd).toHaveLength(2);
    await user.type(inputsAfterAdd[1], "cdn.example.com");

    await user.click(
      within(accessPanel).getAllByTestId("secret-access-pattern-remove")[0],
    );
    await user.click(
      within(accessPanel).getByTestId("secret-access-add-pattern"),
    );
    const inputsAfterRecycle = within(accessPanel)
      .getAllByTestId("secret-access-pattern-input")
      .map(asInput);
    expect(inputsAfterRecycle).toHaveLength(2);
    expect(inputsAfterRecycle[0].value).toBe("cdn.example.com");
    await user.type(inputsAfterRecycle[1], "other.example");

    await user.click(within(accessPanel).getByTestId("secret-access-save"));
    await waitFor(() => {
      expect(state.environmentAccessPutBodies).toHaveLength(1);
    });
    expect(state.environmentAccessPutBodies[0]?.body.patterns).toEqual([
      "cdn.example.com",
      "other.example",
    ]);
  });

  it("opens the database connections intake when values are paused but environment secrets are enabled", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: PAUSED_LEGACY_V2_CAPABILITY_GATES,
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-name")),
      "DB_TOKEN",
    );
    await user.type(
      asInput(within(editor).getByTestId("secret-editor-value")),
      "postgres://user:pass@db.example.com/prod",
    );
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    expect(
      within(editor).getByTestId("secret-editor-problem").textContent,
    ).toContain(SECRET_DATABASE_URL_MESSAGE);
    await user.click(within(editor).getByTestId("secret-editor-open-database"));
    expect(navigateToSettingsSectionMock).not.toHaveBeenCalled();

    const intakeDialog = await screen.findByTestId("add-secret-dialog");
    expect(
      asInput(within(intakeDialog).getByTestId("secret-form-port")).value,
    ).toBe("5432");
    expect(
      within(intakeDialog).getByTestId("secret-form-consent").textContent,
    ).toContain("pass through Traycer's gateway");
  });

  it("shows enforce-mode policy with an empty published destination list", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: {
        networkPolicy: {
          mode: "enforce",
          allow: [],
        },
      },
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const allowed = within(editor).getByTestId(
      "secret-editor-view-allowed-domains",
    );
    await user.click(within(allowed).getByText("View allowed domains"));
    const body = within(editor).getByTestId(
      "secret-editor-allowed-domains-body",
    );
    expect(body.textContent).toContain("no published permitted destinations");
    expect(body.textContent).toContain("Enforce mode");
    expect(body.textContent).not.toMatch(/not exhaustive/i);
  });

  it("shows warn-mode policy with no listed destinations as non-exhaustive", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: {
        networkPolicy: {
          mode: "warn",
          allow: [],
        },
      },
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const allowed = within(editor).getByTestId(
      "secret-editor-view-allowed-domains",
    );
    await user.click(within(allowed).getByText("View allowed domains"));
    const body = within(editor).getByTestId(
      "secret-editor-allowed-domains-body",
    );
    expect(body.textContent).toContain("no published permitted destinations");
    expect(body.textContent).toContain("Warn mode");
    expect(body.textContent).toMatch(/not exhaustive/i);
  });

  it("lists enforce-mode published destinations when the allow list is non-empty", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [],
      capabilities: {
        networkPolicy: {
          mode: "enforce",
          allow: ["api.stripe.com"],
        },
      },
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    const allowed = within(editor).getByTestId(
      "secret-editor-view-allowed-domains",
    );
    await user.click(within(allowed).getByText("View allowed domains"));
    const body = within(editor).getByTestId(
      "secret-editor-allowed-domains-body",
    );
    expect(body.textContent).toContain("api.stripe.com");
    expect(body.textContent).toContain("Enforce mode");
    expect(body.textContent).not.toMatch(/not exhaustive/i);
  });

  it("cancels domain limit edits without mutating saved patterns", async () => {
    const user = userEvent.setup();
    const { state } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: ["api.weather.example"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    await user.type(
      asInput(within(accessPanel).getByTestId("secret-access-pattern-input")),
      "other.example",
    );
    await user.click(within(accessPanel).getByTestId("secret-access-cancel"));
    expect(state.environmentAccessPutBodies).toHaveLength(0);
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "Available to every sandbox in this environment.",
    );
    expect(
      within(row).getByTestId("secret-row-usage").textContent,
    ).not.toContain("api.weather.example");
    expect(
      within(row).getByTestId("secret-row-domain-summary").textContent,
    ).toBe("api.weather.example");
  });

  it("tells a replace on an environment-wide secret with one holder that every sandbox is affected", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-replace");
    const replacePanel = await within(row).findByTestId(
      "secret-row-replace-panel",
    );
    const warning = within(replacePanel).getByTestId(
      "secret-editor-replace-warning",
    ).textContent;
    expect(warning).toMatch(/^This change affects every sandbox in .+\.$/);
    expect(warning).not.toContain("build-preview");
  });

  it("tells a remove on an environment-wide secret with one holder that every sandbox loses access", async () => {
    const user = userEvent.setup();
    mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          hostId: SANDBOX_1_ID,
          hostName: "build-preview",
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-remove");
    const deletePanel = await within(row).findByTestId(
      "secret-inline-delete-panel",
    );
    expect(
      within(deletePanel).getByTestId("secret-remove-impact").textContent,
    ).toBe("Every sandbox in this environment will lose access.");
  });

  it("shows the fresher list limits and pins the fresher version after Domain limits was opened and closed", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          versionId: VERSION_1_ID,
          patterns: ["api.old.example"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const accessPanel = await within(row).findByTestId(
      "secret-row-access-panel",
    );
    await user.click(within(accessPanel).getByTestId("secret-access-cancel"));
    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    });

    state.secrets = state.secrets.map((entry) =>
      makeEnvironmentRecord({
        ...entry,
        versionId: VERSION_2_ID,
        accessRevision: entry.accessRevision + 1,
        patterns: ["api.new.example"],
      }),
    );
    await harness.queryClient.invalidateQueries();

    await user.click(within(row).getByTestId("secret-row-name"));
    await waitFor(() => {
      expect(
        within(row).getByTestId("secret-row-domain-summary").textContent,
      ).toBe("api.new.example");
    });

    await openRowMenuAction(user, row, "secret-row-replace");
    const replacePanel = await within(row).findByTestId(
      "secret-row-replace-panel",
    );
    await user.type(
      asInput(within(replacePanel).getByTestId("secret-editor-value")),
      TYPED_SECRET,
    );
    await user.click(within(replacePanel).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(state.replaceBodies).toHaveLength(1);
    });
    expect(state.replaceBodies[0]?.body.expectedVersionId).toBe(VERSION_2_ID);
  });

  it("opens Domain limits with the fresher saved limits after the list changed while it was closed", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({
          secretId: SECRET_1_ID,
          name: "API_KEY",
          patterns: ["api.old.example"],
        }),
      ],
    });

    const row = await screen.findByTestId("secret-scoped-row");
    await openRowMenuAction(user, row, "secret-row-domain-limits");
    await user.click(
      within(
        await within(row).findByTestId("secret-row-access-panel"),
      ).getByTestId("secret-access-cancel"),
    );
    await waitFor(() => {
      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
    });

    state.secrets = state.secrets.map((entry) =>
      makeEnvironmentRecord({
        ...entry,
        accessRevision: entry.accessRevision + 1,
        patterns: ["api.new.example"],
      }),
    );
    await harness.queryClient.invalidateQueries();

    await openRowMenuAction(user, row, "secret-row-domain-limits");
    const reopened = await within(row).findByTestId("secret-row-access-panel");
    await waitFor(() => {
      expect(
        within(reopened)
          .getAllByTestId("secret-access-pattern-input")
          .map((input) => asInput(input).value),
      ).toEqual(["api.new.example"]);
    });
  });

  it("keeps the row unverified without reading /access, then reports the check pending on Remove", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({ secretId: SECRET_1_ID, name: "API_KEY" }),
      ],
    });
    withholdScopedMetadata(harness, state.environmentId);
    let releaseAccess: () => void = () => undefined;
    const accessHeld = new Promise<void>((resolve) => {
      releaseAccess = resolve;
    });
    harness.cloudResponses.set(
      `GET ${environmentSecretsPath(state.environmentId)}/${SECRET_1_ID}/access`,
      async () => {
        await accessHeld;
        return authnAnswer(500, { code: "unavailable", error: "Unavailable" });
      },
    );

    const row = await screen.findByTestId("secret-scoped-row");
    await waitFor(() => {
      expect(
        requestedUrls(harness, "include=scoped_metadata").length,
      ).toBeGreaterThan(0);
    });
    expect(requestedUrls(harness, "/access")).toHaveLength(0);
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
      "Checking sandbox access.",
    );
    expectRowDoesNotClaimSavedOnly(row);

    await openRowMenuAction(user, row, "secret-row-remove");
    const deletePanel = await within(row).findByTestId(
      "secret-inline-delete-panel",
    );
    await waitFor(() => {
      expect(requestedUrls(harness, "/access")).toHaveLength(1);
    });
    expect(
      within(deletePanel).getByTestId("secret-remove-impact").textContent,
    ).toBe(SECRET_REMOVE_IMPACT_CHECKING);
    releaseAccess();
  });

  it("tells Remove the sandboxes could not be checked when /access fails and list metadata is missing", async () => {
    const user = userEvent.setup();
    const { state, harness } = mountEnvironmentSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeEnvironmentRecord({ secretId: SECRET_1_ID, name: "API_KEY" }),
      ],
    });
    withholdScopedMetadata(harness, state.environmentId);
    harness.cloudResponses.set(
      `GET ${environmentSecretsPath(state.environmentId)}/${SECRET_1_ID}/access`,
      () => authnAnswer(500, { code: "unavailable", error: "Unavailable" }),
    );

    const row = await screen.findByTestId("secret-scoped-row");
    await waitFor(() => {
      expect(
        requestedUrls(harness, "include=scoped_metadata").length,
      ).toBeGreaterThan(0);
    });
    expect(requestedUrls(harness, "/access")).toHaveLength(0);
    await user.click(within(row).getByTestId("secret-row-name"));
    expectRowDoesNotClaimSavedOnly(row);

    await openRowMenuAction(user, row, "secret-row-remove");
    const deletePanel = await within(row).findByTestId(
      "secret-inline-delete-panel",
    );
    await waitFor(
      () => {
        expect(
          within(deletePanel).getByTestId("secret-remove-impact").textContent,
        ).toBe(SECRET_REMOVE_IMPACT_UNKNOWN);
      },
      { timeout: 5000 },
    );
    expect(
      within(deletePanel).getByTestId("secret-remove-impact").textContent,
    ).not.toContain("No sandbox uses this secret");
  });
});
