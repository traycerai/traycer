const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
// Whether a computer serves the app: a write's hand-over reaches its host.
const servingComputer = vi.hoisted(() => ({ serves: false }));
/** Who is signed in, as the page's reads name the viewer. */
const viewer = vi.hoisted(() => ({ id: "user-me" }));
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  const original =
    await importOriginal<typeof import("@/hooks/host/use-effective-host-id")>();
  return {
    ...original,
    useEffectiveHostId: () => {
      const hostId = original.useEffectiveHostId();
      return servingComputer.serves ? mockLocalHostEntry.hostId : hostId;
    },
  };
});
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => viewer.id,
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

import { notifyManager, onlineManager } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, expect, vi } from "vitest";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsListResponseV12,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  SecretRemoveResult,
  SecretRemoveTarget,
  SecretsCapabilitiesAnswer,
} from "@traycer-clients/shared/environment/configuration-secrets-broker";
import {
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretValueCreateRequestSchema,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretDelivery,
  type SandboxSecretValueCreateRequest,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import type {
  ConfigurationRole,
  ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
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
import { openLimitsEditor } from "@/components/settings/secrets/__tests__/secret-row-test-support";
import {
  PERSONAL_HOST_ID,
  PageUnderTest,
  RoleOverride,
  type RoleStore,
} from "./secrets-page-environment-test-page";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSecretsRemoveRunsStore } from "@/stores/settings/secrets-remove-runs-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";
import { z } from "zod";

export const ENV = "env-personal";
export const ENV_LABEL = "Personal";
export const SECRET_1_ID = "30000000-0000-4000-8000-000000000001";
export const SECRET_2_ID = "30000000-0000-4000-8000-000000000002";
export const SECRET_EXTRA_ID = "30000000-0000-4000-8000-000000000098";
export const SECRET_REMOVED_ID = "30000000-0000-4000-8000-000000000097";
export const SECRET_NEW_ID = "30000000-0000-4000-8000-000000000099";
export const VERSION_1_ID = "40000000-0000-4000-8000-000000000001";
export const VERSION_2_ID = "40000000-0000-4000-8000-000000000002";
export const VERSION_NEW_ID = "40000000-0000-4000-8000-000000000099";
export const VERSION_REPLACED_ID = "40000000-0000-4000-8000-0000000000aa";
export const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
/** When a server that dates values says each current value was saved. */
export const VALUE_SAVED_AT = Date.UTC(2026, 10, 3, 9, 30);
export const TYPED_SECRET = "sk_live_ENVIRONMENT_VALUE_8831=pad==";
export const BASE_PATH = `/api/v3/environments/${ENV}/secrets`;
export const LIST_KEY = `GET ${BASE_PATH}`;
export const CAPABILITIES_KEY = `GET ${BASE_PATH}/capabilities`;
export const CREATE_KEY = `POST ${BASE_PATH}/values`;
export const REMOVE_KEY = `POST ${BASE_PATH}/remove`;
export const accessPutKey = (secretId: string): string =>
  `PUT ${BASE_PATH}/${secretId}/access`;
export const ACCESS_LIST_KEY_HEAD = "settings-secrets-access-list";
export const CLEAN_DELIVERY: SandboxSecretDelivery = {
  sandboxes: 2,
  failed: 0,
};
export const FAILED_DELIVERY: SandboxSecretDelivery = {
  sandboxes: 2,
  failed: 1,
};

export const EXAMPLE_NETWORK_ALLOW = [
  "api.weather.example",
  "other.example",
  "api.stripe.com",
] as const;

interface FixtureSecret {
  secretId: string;
  name: string;
  versionId: string;
  kind: EnvironmentSecretV12["kind"];
  accessMode: "fixed" | "environment";
  accessRevision: number;
  patterns: string[];
  destinations: string[];
  updatedAt: number;
}

interface StaleAnswer {
  code: "secret_access_stale" | "access_mode_fixed";
  message: string;
  patterns: string[];
  accessRevision: number;
}

export interface HarnessState {
  /** The server trims the list as asked; off, it is an older server. */
  trimsList: boolean;
  capabilities: SecretsCapabilitiesAnswer;
  /** The connectors the configuration declares. */
  connectors: EnvironmentMcpServerDeclaration[];
  /** Each bulk Remove's secrets, as its body carried them. */
  removeBodies: SecretRemoveTarget[][];
  /** A key's own outcome of a bulk Remove, in place of what its version earns. */
  removeOutcomes: Map<string, RemoveOutcome>;
  secrets: FixtureSecret[];
  removed: EnvironmentSecretsListResponseV12["removed"];
  versions: SecretVersion[];
  delivery: SandboxSecretDelivery;
  /** Names a key this page does not list holds: a create answers them as taken. */
  hiddenNames: string[];
  nextStale: StaleAnswer | null;
  nextAccessPutThrows: boolean;
  /** A destroy answers refused, and the key stays listed. */
  destroyRefused: boolean;
  /** A destroy answers that only an older value went, and the key stays listed. */
  destroyedOlderOnly: boolean;
  /** A destroy waits for this before it answers. */
  destroyGate: Promise<void> | null;
  /** The plain list read waits for this before it answers. */
  plainListGate: Promise<void> | null;
  /** Each `include=access` read waits for this before it answers. */
  accessGate: Promise<void> | null;
  /** The capabilities read waits for this before it answers. */
  capabilitiesGate: Promise<void> | null;
  /** `environment.list`, which names the environment, waits for this. */
  environmentListGate: Promise<void> | null;
  /** The plain list read answers with a server failure. */
  plainListFailing: boolean;
  /** The capabilities read answers with a server failure. */
  capabilitiesFailing: boolean;
  /** The next `include=access` read answers with no rows at all. */
  emptyNextAccessRead: boolean;
  /** An `include=access` answer lists these keys by `id` only. */
  bareAccessIds: string[];
  /** An `include=access` answer leaves these keys out. */
  uncoveredIds: string[];
  createBodies: SandboxSecretValueCreateRequest[];
  putBodies: Array<{ secretId: string; body: SandboxSecretAccessPutRequest }>;
  replaceBodies: Array<{
    secretId: string;
    body: { expectedVersionId: string; value: string };
  }>;
  /** What the versions read says about a removal. */
  versionsRemoval: EnvironmentSecretRemovalV12 | null;
  /** The versions read waits for this before it answers. */
  versionsGate: Promise<void> | null;
  /** The host's read of a change waits for this after receiving it. */
  readNowGate: Promise<void> | null;
  /** Reads of a change the host has received. */
  readNowReceived: number;
}

type RemoveOutcome =
  | { readonly outcome: "stale" | "not_found" }
  | { readonly outcome: "refused"; readonly code: string };

const removeBodySchema = z.strictObject({
  secrets: z.array(
    z.strictObject({ secretId: z.string(), versionId: z.string() }),
  ),
});

export interface MountedPage {
  readonly state: HarnessState;
  readonly harness: TeamPageHarness;
  readonly unmount: () => void;
  /** Draws the page again, new, as a later visit does. */
  readonly remount: () => void;
}

export const replaceBodySchema = z.object({
  expectedVersionId: z.string(),
  value: z.string(),
});

export function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

export function makeSecret(overrides: Partial<FixtureSecret>): FixtureSecret {
  return {
    secretId: SECRET_1_ID,
    name: "WEATHER_TOKEN",
    versionId: VERSION_1_ID,
    kind: "api_key",
    accessMode: "environment",
    accessRevision: 1,
    patterns: [],
    destinations: [],
    updatedAt: ADDED_AT,
    ...overrides,
  };
}

export function toHostSecret(secret: FixtureSecret): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: secret.secretId,
    name: secret.name,
    kind: secret.kind,
    protocol: "https",
    destinations: secret.destinations,
    currentVersionId: secret.versionId,
    revoked: false,
    updatedAt: secret.updatedAt,
    variables: [],
  };
}

export function toListRow(secret: FixtureSecret, includeAccess: boolean) {
  return {
    id: secret.secretId,
    name: secret.name,
    kind: secret.kind,
    protocol: "https" as const,
    hosts: secret.destinations,
    port: null,
    connector: null,
    identity: null,
    database: null,
    variables: [],
    sandboxesByDefault: secret.accessMode === "environment",
    plaintextConsent: false,
    currentVersionId: secret.versionId,
    heldBy: [],
    defaultGrantedBy: null,
    createdAt: secret.updatedAt,
    updatedAt: secret.updatedAt,
    ...(includeAccess
      ? {
          accessMode: secret.accessMode,
          destinationPatterns: secret.patterns,
          accessRevision: secret.accessRevision,
        }
      : {}),
  };
}

type ListedRemoved = EnvironmentSecretsListResponseV12["removed"][number];

/**
 * A removed key as a server that trims the list sends it: its hosts counted,
 * and only those that failed or the one still waited on among the targets.
 */
function trimmedRemoved(entry: ListedRemoved) {
  const hosts = entry.removal.targets.filter(
    (target) => target.target === "host",
  );
  const requested = hosts.filter((target) => target.state === "requested");
  return {
    ...entry,
    removal: {
      ...entry.removal,
      targetCounts: {
        requested: requested.length,
        confirmed: hosts.filter((target) => target.state === "confirmed")
          .length,
      },
      targets: requested.filter(
        (target) => target.failedAt !== null || requested.length === 1,
      ),
    },
  };
}

/** The page's list, holding only what `url` asked for from a server that trims. */
function pageList(state: HarnessState, url: URL) {
  const asked = (param: string, name: string): boolean =>
    state.trimsList &&
    (url.searchParams.get(param)?.split(",").includes(name) ?? false);
  return {
    secrets: state.secrets.map((secret) => ({
      ...toListRow(secret, false),
      ...(asked("include", "version_dates")
        ? { currentVersionCreatedAt: VALUE_SAVED_AT }
        : {}),
    })),
    removed: asked("omit", "removal_targets")
      ? state.removed.map(trimmedRemoved)
      : state.removed,
  };
}

/** A team's source, which can hold a role below owner; Personal never does. */
export function teamSource(role: "editor" | "viewer"): ConfigurationSource {
  const team = poolSource(role);
  if (team.kind !== "pool") throw new Error("Expected a pool source");
  return { ...team, environmentId: ENV, roomId: "room-secrets" };
}

export function createRoleStore(): RoleStore {
  return { override: undefined, source: null, listeners: new Set() };
}

export function setRole(
  store: RoleStore,
  role: ConfigurationRole | null | undefined,
): void {
  act(() => {
    store.override = role;
    for (const listener of store.listeners) listener();
  });
}

/** Puts the page on another configuration; `null` returns the mounted one. */
export function setSource(
  store: RoleStore,
  source: ConfigurationSource | null,
): void {
  act(() => {
    store.source = source;
    for (const listener of store.listeners) listener();
  });
}

export function setRoleUnknown(store: RoleStore, unknown: boolean): void {
  setRole(store, unknown ? null : undefined);
}

export function mountSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SecretsCapabilitiesAnswer>;
  readonly secrets: FixtureSecret[];
  readonly removed?: EnvironmentSecretsListResponseV12["removed"];
  readonly renderMode?: "panel" | "page" | "framed";
  readonly capabilitiesFail?: boolean;
  /** Runs before the page renders, so a hold or a fault covers its first read. */
  readonly setup?: (state: HarnessState) => void;
  /** Runs after the harness is mounted and before the page renders. */
  readonly seed?: (harness: TeamPageHarness) => void;
  /** Draws the page under a role this store can flip. */
  readonly roleStore?: RoleStore;
}): MountedPage {
  const state: HarnessState = {
    trimsList: false,
    connectors: [],
    removeBodies: [],
    removeOutcomes: new Map(),
    capabilities: {
      environmentSecretsWrite: true,
      networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      ...options.capabilities,
    },
    secrets: options.secrets,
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
    delivery: CLEAN_DELIVERY,
    hiddenNames: [],
    nextStale: null,
    nextAccessPutThrows: false,
    destroyRefused: false,
    destroyedOlderOnly: false,
    destroyGate: null,
    plainListGate: null,
    accessGate: null,
    capabilitiesGate: null,
    plainListFailing: false,
    environmentListGate: null,
    capabilitiesFailing: options.capabilitiesFail === true,
    emptyNextAccessRead: false,
    bareAccessIds: [],
    uncoveredIds: [],
    createBodies: [],
    putBodies: [],
    replaceBodies: [],
    versionsRemoval: null,
    versionsGate: null,
    readNowGate: null,
    readNowReceived: 0,
  };

  options.setup?.(state);
  const harness = mountTeamPage(options.source, {
    "environment.status": () => environmentStatusFixture({ principal: null }),
    "environment.list": () => {
      const answer = {
        environments: [
          {
            environmentId: ENV,
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-secrets",
            label: ENV_LABEL,
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      };
      return state.environmentListGate === null
        ? answer
        : state.environmentListGate.then(() => answer);
    },
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: PERSONAL_HOST_ID,
          hostLabel: "mac-laptop",
          kind: "personal",
          enrolledByUserId: "user-me",
        },
      ],
    }),
    "environment.configuration.mcpServers.list": () => ({
      servers: state.connectors,
    }),
    "environment.secrets.list": () => {
      return {
        secrets: state.secrets.map(toHostSecret),
        removed: state.removed,
      };
    },
    "environment.secrets.versions": async () => {
      if (state.versionsGate !== null) await state.versionsGate;
      return { versions: [...state.versions], removal: state.versionsRemoval };
    },
    "environment.readNow": async () => {
      state.readNowReceived += 1;
      if (state.readNowGate !== null) await state.readNowGate;
      return { applied: true };
    },
    "environment.secrets.rotation": () => ({
      rotation: {
        rotationId: "50000000-0000-4000-8000-000000000001",
        fromVersionId: VERSION_1_ID,
        toVersionId: VERSION_REPLACED_ID,
        state: "enforcing" as const,
        issuedAt: ADDED_AT,
        producers: [],
      },
      lastVerify: null,
    }),
    "environment.secrets.destroy": async (params) => {
      if (state.destroyGate !== null) await state.destroyGate;
      if (state.destroyedOlderOnly) {
        return { outcome: "destroyed" as const, destroyedAt: ADDED_AT };
      }
      if (state.destroyRefused) {
        return {
          outcome: "refused" as const,
          code: "version_current" as const,
        };
      }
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

  harness.cloudResponses.set(CAPABILITIES_KEY, async () => {
    // The answer the server held when the read arrived, whatever a test sets
    // while the read is held.
    const answer = state.capabilitiesFailing
      ? authnAnswer(500, { code: "unavailable", error: "Unavailable" })
      : authnAnswer(200, state.capabilities);
    if (state.capabilitiesGate !== null) await state.capabilitiesGate;
    return answer;
  });

  harness.cloudResponses.set(LIST_KEY, async (request) => {
    const url = new URL(request.url);
    const includeAccess = url.searchParams.get("include") === "access";
    if (!includeAccess) {
      if (state.plainListGate !== null) await state.plainListGate;
      if (state.plainListFailing) {
        return authnAnswer(500, { code: "unavailable", error: "Unavailable" });
      }
      return authnAnswer(200, pageList(state, url));
    }
    const empty = state.emptyNextAccessRead;
    state.emptyNextAccessRead = false;
    if (state.accessGate !== null) await state.accessGate;
    if (empty) return authnAnswer(200, { secrets: [], removed: [] });
    return authnAnswer(200, {
      secrets: state.secrets
        .filter((secret) => !state.uncoveredIds.includes(secret.secretId))
        .map((secret) =>
          state.bareAccessIds.includes(secret.secretId)
            ? { id: secret.secretId }
            : toListRow(secret, true),
        ),
      removed: state.removed,
    });
  });

  harness.cloudResponses.set(CREATE_KEY, (request) => {
    const body = sandboxSecretValueCreateRequestSchema.parse(request.body);
    state.createBodies.push(body);
    const taken = state.secrets.find((entry) => entry.name === body.name);
    if (taken?.accessMode === "environment") {
      return authnAnswer(409, {
        code: "secret_name_taken",
        message: `${body.name} is already in use.`,
        accessMode: "environment",
        secretId: taken.secretId,
        versionId: taken.versionId,
      });
    }
    if (taken !== undefined || state.hiddenNames.includes(body.name)) {
      return authnAnswer(409, {
        code: "secret_name_taken",
        message: `${body.name} is already in use.`,
        accessMode: "fixed",
      });
    }
    const created = makeSecret({
      secretId: SECRET_NEW_ID,
      name: body.name,
      versionId: VERSION_NEW_ID,
      patterns: [...body.destinationPatterns],
    });
    state.secrets = [...state.secrets, created];
    return authnAnswer(201, {
      secretId: created.secretId,
      delivery: state.delivery,
    });
  });

  harness.cloudResponses.set(REMOVE_KEY, (request) => {
    const { secrets } = removeBodySchema.parse(request.body);
    state.removeBodies.push(secrets);
    const results = secrets.map(
      ({ secretId, versionId }): SecretRemoveResult => {
        const own = state.removeOutcomes.get(secretId);
        if (own !== undefined) return { secretId, ...own };
        const found = state.secrets.find(
          (entry) => entry.secretId === secretId,
        );
        if (found === undefined) return { secretId, outcome: "not_found" };
        if (found.versionId !== versionId) {
          return { secretId, outcome: "stale" };
        }
        state.secrets = state.secrets.filter((entry) => entry !== found);
        return { secretId, outcome: "revoked" };
      },
    );
    return authnAnswer(200, { results });
  });

  for (const id of [SECRET_1_ID, SECRET_2_ID, SECRET_NEW_ID]) {
    harness.cloudResponses.set(accessPutKey(id), (request) => {
      if (state.nextAccessPutThrows) {
        state.nextAccessPutThrows = false;
        throw new Error("simulated limits save transport failure");
      }
      const body = sandboxSecretAccessPutRequestSchema.parse(request.body);
      state.putBodies.push({ secretId: id, body });
      const found = state.secrets.find((entry) => entry.secretId === id);
      if (found === undefined) {
        return authnAnswer(404, { code: "secret_not_found", error: "Missing" });
      }
      const replace = (next: FixtureSecret): void => {
        state.secrets = state.secrets.map((entry) =>
          entry.secretId === id ? next : entry,
        );
      };
      if (state.nextStale !== null) {
        const stale = state.nextStale;
        state.nextStale = null;
        replace({
          ...found,
          accessRevision: stale.accessRevision,
          patterns: stale.patterns,
          updatedAt: found.updatedAt + 1,
        });
        return authnAnswer(409, {
          code: stale.code,
          message: stale.message,
          accessRevision: stale.accessRevision,
          versionId: found.versionId,
        });
      }
      // A write at any other revision than the stored one is refused,
      // whether it is a first save or a Retry pushing again.
      if (body.accessRevision !== found.accessRevision) {
        return authnAnswer(409, {
          code: "secret_access_stale",
          message: "server words that must not be shown",
          accessRevision: found.accessRevision,
          versionId: found.versionId,
        });
      }
      const unchanged =
        body.destinationPatterns.length === found.patterns.length &&
        body.destinationPatterns.every(
          (pattern, index) => pattern === found.patterns[index],
        );
      // An unchanged save is a retry: it only pushes again.
      if (!unchanged) {
        replace({
          ...found,
          accessRevision: found.accessRevision + 1,
          patterns: [...body.destinationPatterns],
          updatedAt: found.updatedAt + 1,
        });
      }
      return authnAnswer(200, { delivery: state.delivery });
    });

    harness.cloudResponses.set(`PATCH ${BASE_PATH}/${id}`, (request) => {
      const body = replaceBodySchema.parse(request.body);
      state.replaceBodies.push({ secretId: id, body });
      const found = state.secrets.find((entry) => entry.secretId === id);
      if (found === undefined) {
        return authnAnswer(404, { code: "secret_not_found", error: "Missing" });
      }
      // A replace pinned to an older value is refused, however often it is sent.
      if (body.expectedVersionId !== found.versionId) {
        return authnAnswer(409, {
          code: "secret_version_stale",
          currentVersionId: found.versionId,
          changedBy: { kind: "dashboard" },
        });
      }
      const replaced = { ...found, versionId: VERSION_REPLACED_ID };
      state.secrets = state.secrets.map((entry) =>
        entry.secretId === id ? replaced : entry,
      );
      return authnAnswer(200, {
        secret: toListRow(replaced, false),
        rotation: {
          rotationId: "50000000-0000-4000-8000-000000000001",
          versionId: VERSION_REPLACED_ID,
        },
      });
    });
  }

  options.seed?.(harness);
  const draw = (): (() => void) =>
    render(
      <RunnerHostContext.Provider value={dashboardRunnerHost()}>
        {options.roleStore === undefined ? (
          <PageUnderTest mode={options.renderMode} />
        ) : (
          <RoleOverride store={options.roleStore} source={options.source}>
            <PageUnderTest mode={options.renderMode} />
          </RoleOverride>
        )}
      </RunnerHostContext.Provider>,
      { wrapper: harness.Wrapper },
    ).unmount;
  let unmountCurrent = draw();
  return {
    state,
    harness,
    unmount: () => unmountCurrent(),
    remount: () => {
      unmountCurrent();
      unmountCurrent = draw();
    },
  };
}

/** Whether a request is the list read that carries each key's access. */
export function asksForAccess(request: { readonly url: string }): boolean {
  return new URL(request.url).searchParams.get("include") === "access";
}

/**
 * Answers the requests of `key` that `only` selects with a server failure
 * until the returned switch is turned off; every other request is answered
 * as before.
 */
export function failCalls(
  harness: TeamPageHarness,
  key: string,
  only: (request: { readonly url: string }) => boolean,
): { stop: () => void } {
  const answer = harness.cloudResponses.get(key);
  if (answer === undefined) throw new Error(`No handler for ${key}`);
  let failing = true;
  harness.cloudResponses.set(key, (request) =>
    failing && only(request)
      ? authnAnswer(500, { code: "unavailable", error: "Unavailable" })
      : answer(request),
  );
  return {
    stop: () => {
      failing = false;
    },
  };
}

export const CAPABILITIES_KEY_HEAD = "settings-secrets-capabilities";

export function capabilityReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname.endsWith("/capabilities"),
  ).length;
}

/** Asks the capabilities again and returns once its answer, or failure, is in. */
export async function refreshCapabilities(
  harness: TeamPageHarness,
): Promise<void> {
  const before = capabilityReads(harness);
  await harness.queryClient.invalidateQueries({
    predicate: (query) =>
      JSON.stringify(query.queryKey).includes(CAPABILITIES_KEY_HEAD),
  });
  expect(capabilityReads(harness)).toBeGreaterThan(before);
}

/**
 * Returns once the page has drawn every cache notification queued so far: a
 * callback queued behind them on the query notify scheduler runs after they
 * are delivered, and `act` commits the render they caused.
 */
export async function drawn(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      notifyManager.schedule(resolve);
    });
  });
}

/**
 * Asks capabilities again and returns once the page has drawn the answer, so
 * a test that checks what the page keeps never asserts on the invalidation
 * alone.
 */
export async function refreshedAndDrawn(
  harness: TeamPageHarness,
): Promise<void> {
  await refreshCapabilities(harness);
  await settled(harness);
  await drawn();
}

export function accessReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" && request.url.includes("include=access"),
  ).length;
}

export interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

export function openGate(): Gate {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The ordinary list read the page polls: every list GET that is not the access read. */
export function plainListReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname === BASE_PATH &&
      !request.url.includes("include=access"),
  ).length;
}

/** What the page's list poll does: asks the ordinary list again, nothing else. */
export async function pollList(harness: TeamPageHarness): Promise<void> {
  await harness.queryClient.invalidateQueries({
    predicate: (query) =>
      JSON.stringify(query.queryKey).includes("environment.secrets.list"),
  });
}

/** Every read and write the page started has answered. */
export async function settled(harness: TeamPageHarness): Promise<void> {
  const { queryClient } = harness;
  const idle = (): boolean =>
    queryClient.isFetching() === 0 && queryClient.isMutating() === 0;
  if (idle()) return;
  const { promise, resolve } = Promise.withResolvers<void>();
  const unsubscribe = [
    queryClient.getQueryCache(),
    queryClient.getMutationCache(),
  ].map((cache) =>
    cache.subscribe(() => {
      if (idle()) resolve();
    }),
  );
  await promise;
  for (const stop of unsubscribe) stop();
}

export async function typeNameAndValue(
  user: UserEvent,
  editor: HTMLElement,
  name: string,
): Promise<void> {
  await user.type(
    asInput(within(editor).getByTestId("secret-editor-name")),
    name,
  );
  await user.type(
    asInput(within(editor).getByTestId("secret-editor-value")),
    TYPED_SECRET,
  );
}

export async function saveNewKey(
  user: UserEvent,
  editor: HTMLElement,
  name: string,
): Promise<void> {
  await typeNameAndValue(user, editor, name);
  await user.click(within(editor).getByTestId("secret-editor-submit"));
}

export async function editFirstPattern(
  user: UserEvent,
  panel: HTMLElement,
  value: string,
): Promise<void> {
  const input = asInput(
    within(panel).getAllByTestId("secret-access-pattern-input")[0],
  );
  await user.clear(input);
  await user.type(input, value);
}

/** Saves one pattern on the row's limits and returns once the panel has closed. */
export async function saveLimits(
  user: UserEvent,
  row: HTMLElement,
  pattern: string,
): Promise<void> {
  const panel = await openLimitsEditor(user, row);
  await editFirstPattern(user, panel, pattern);
  await user.click(within(panel).getByTestId("secret-access-save"));
  await waitFor(() => {
    expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
  });
}

/** Expands the row and waits for its access read: the usage line is the signal. */
export async function expandedUsage(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(row).getByTestId("secret-row-name"));
  return within(row).findByTestId("secret-row-usage");
}

export function rowOf(name: string): HTMLElement {
  const row = screen
    .getAllByTestId("secret-environment-row")
    .find((entry) => entry.getAttribute("data-secret-name") === name);
  if (row === undefined) throw new Error(`No row for ${name}`);
  return row;
}

beforeEach(() => {
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
    pick: null,
  });
});

afterEach(() => {
  servingComputer.serves = false;
  viewer.id = "user-me";
  vi.useRealTimers();
  cleanup();
  useSecretsRemoveRunsStore.setState(
    useSecretsRemoveRunsStore.getInitialState(),
  );
  onlineManager.setOnline(true);
  resetTeamPageHarness();
  navigateToSettingsSectionMock.mockReset();
  useAuthStore.setState({ status: "signed-out" });
});

export async function environmentRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = rowOf(name);
    expect(row.getAttribute("data-secret-mode")).toBe("environment");
    return row;
  });
}

export function mountOne(patterns: string[]): MountedPage {
  return mountSecretsPage({
    source: personalPoolSource(),
    secrets: [makeSecret({ name: "API_KEY", patterns })],
  });
}

export function cachedText(harness: TeamPageHarness): string {
  const { queryClient } = harness;
  return JSON.stringify([
    ...queryClient
      .getQueryCache()
      .getAll()
      .map((query) => ({ key: query.queryKey, state: query.state })),
    ...queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => ({
        key: mutation.options.mutationKey,
        state: mutation.state,
      })),
  ]);
}

export const DESTROYED_REMOVAL: EnvironmentSecretRemovalV12 = {
  outcome: "destroyed",
  revokedAt: ADDED_AT,
  destroyedAt: ADDED_AT,
  targets: [],
};

export const DESTROY = `POST /${SECRET_1_ID}/versions/${VERSION_1_ID}/destroy`;
export const REQUEST_LIMIT_MS = 15_000;

/** Every request the page sent for secrets, as method, path under them, query. */
export function secretRequests(harness: TeamPageHarness): string[] {
  return harness.cloudRequests.flatMap((request) => {
    const url = new URL(request.url);
    return url.pathname.startsWith(BASE_PATH)
      ? [
          `${request.method} ${url.pathname.slice(BASE_PATH.length)}${url.search}`,
        ]
      : [];
  });
}

export function host(
  name: string,
  state: "requested" | "confirmed",
  failed: boolean,
): EnvironmentSecretRemovalV12["targets"][number] {
  return {
    target: "host",
    hostId: `id-${name}`,
    hostName: name,
    state,
    at: ADDED_AT,
    failedAt: failed ? ADDED_AT : null,
  };
}

export function removedKey(
  id: string,
  name: string,
  targets: EnvironmentSecretRemovalV12["targets"],
): EnvironmentSecretsListResponseV12["removed"][number] {
  return {
    id,
    name,
    removal: {
      outcome: "cleanup_requested",
      revokedAt: ADDED_AT,
      destroyedAt: null,
      targets,
    },
  };
}

export function removedRow(name: string): HTMLElement {
  const row = screen
    .getAllByTestId("removed-secret-row")
    .find((entry) => entry.getAttribute("data-secret-name") === name);
  if (row === undefined) throw new Error(`No removed row for ${name}`);
  return row;
}

export async function openRemovedGroup(user: UserEvent): Promise<void> {
  await user.click(await screen.findByTestId("secrets-removed-toggle"));
}

export async function toggleRemovedRow(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  const row = removedRow(name);
  await user.click(within(row).getByTestId("removed-secret-row-name"));
  return row;
}

export async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** From here on, the app's timers move only as the test advances them. */
export function holdClock(): void {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
  });
}

/** authn applies `change` and its answer never arrives. */
export function loseAnswer(
  harness: TeamPageHarness,
  key: string,
  change: () => void,
): void {
  harness.cloudResponses.set(key, () => {
    change();
    return new Promise<never>(() => undefined);
  });
}

/**
 * Returns once the page is idle with every answer drawn, the reads an answer
 * started included. It waits on the page's own events, never on real time.
 */
async function idleAndDrawn(harness: TeamPageHarness): Promise<void> {
  const { queryClient } = harness;
  do {
    await settled(harness);
    await drawn();
  } while (queryClient.isFetching() > 0 || queryClient.isMutating() > 0);
}

/**
 * Draws the page with STRIPE_KEY and confirms its Remove on a held clock;
 * authn applies `change`, its answer is lost and the list is asked once.
 */
export async function loseRemove(
  change: (state: HarnessState) => void,
): Promise<MountedPage> {
  const user = userEvent.setup();
  const mounted = mountSecretsPage({
    source: personalPoolSource(),
    secrets: [makeSecret({ name: "STRIPE_KEY" })],
  });
  const { harness, state } = mounted;
  await idleAndDrawn(harness);
  const row = rowOf("STRIPE_KEY");
  expect(row.getAttribute("data-secret-mode")).toBe("environment");
  await user.click(within(row).getByTestId("secret-row-menu"));
  await user.click(screen.getByTestId("secret-row-remove"));
  await idleAndDrawn(harness);
  const confirm = screen.getByTestId("secret-remove-confirm");
  // A disabled button drops the press.
  expect(confirm.hasAttribute("disabled"), "Remove is disabled").toBe(false);
  loseAnswer(harness, DESTROY.replace("POST ", `POST ${BASE_PATH}`), () => {
    change(state);
  });

  holdClock();
  fireEvent.click(confirm);
  await advance(REQUEST_LIMIT_MS);
  await advance(0);
  return mounted;
}

/**
 * Draws the page with `listedBefore` and saves FRESH_KEY on a held clock;
 * authn applies `change`, its answer is lost and the list is asked once.
 */
export async function loseAdd(
  listedBefore: HarnessState["secrets"],
  change: (state: HarnessState) => void,
): Promise<MountedPage> {
  const user = userEvent.setup();
  const mounted = mountSecretsPage({
    source: personalPoolSource(),
    secrets: listedBefore,
  });
  const { harness, state } = mounted;
  await idleAndDrawn(harness);
  if (listedBefore.length > 0) {
    await user.click(screen.getByTestId("secrets-add"));
  }
  const editor = screen.getByTestId("secrets-inline-add");
  await typeNameAndValue(user, editor, "FRESH_KEY");
  await idleAndDrawn(harness);
  const submit = within(editor).getByTestId("secret-editor-submit");
  // A disabled button drops the press.
  expect(submit.hasAttribute("disabled"), "Save is disabled").toBe(false);
  loseAnswer(harness, CREATE_KEY, () => {
    change(state);
  });

  holdClock();
  fireEvent.click(submit);
  await advance(REQUEST_LIMIT_MS);
  await advance(0);
  return mounted;
}

/**
 * From here on, each page list read answers with what the server held when the
 * read arrived, once the test releases it. The access read is left alone.
 */
export function holdLists(harness: TeamPageHarness): Array<() => void> {
  const answer = harness.cloudResponses.get(LIST_KEY);
  if (answer === undefined) throw new Error(`No handler for ${LIST_KEY}`);
  const held: Array<() => void> = [];
  harness.cloudResponses.set(LIST_KEY, async (request) => {
    if (asksForAccess(request)) return answer(request);
    const asArrived = answer(request);
    const gate = openGate();
    held.push(gate.resolve);
    await gate.promise;
    return asArrived;
  });
  return held;
}

/** The keys that have a row, in the list's order. */
export function liveNames(): Array<string | null> {
  return screen
    .queryAllByTestId("secret-environment-row")
    .map((row) => row.getAttribute("data-secret-name"));
}

export { navigateToSettingsSectionMock, servingComputer, viewer };
