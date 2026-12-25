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

import { useState, useSyncExternalStore, type ReactNode } from "react";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsListResponseV12,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import {
  sandboxSecretAccessPutRequestSchema,
  sandboxSecretValueCreateRequestSchema,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretDelivery,
  type SandboxSecretValueCreateRequest,
  type SandboxSecretsCapabilitiesResponse,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  ConfigurationSourceContext,
  type ConfigurationRole,
  type ConfigurationSource,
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
import {
  holdCall,
  type HeldCall,
  holdingNotifications,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  removalFixture,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { HeldValueHostRuntime } from "@/components/settings/personal/__tests__/held-value-host-runtime";
import { PersonalPageFrame } from "@/components/settings/personal/personal-page-frame";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRET_REPLACE_ANYWAY_LABEL,
  SECRET_REPLACE_STALE,
  SECRET_REPLACE_UNCONFIRMED,
  REMOVED_SECRETS_CLEANUP,
  REMOVED_SECRETS_NEEDS_RETRY,
  REMOVED_SECRET_RETRY_LABEL,
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRETS_READ_ONLY_LABEL,
  removedSecretCopiesLine,
  removedSecretsLabel,
  secretCreateUnconfirmedMessage,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
  secretRemoveImpactLine,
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

const ENV = "env-personal";
const ENV_LABEL = "Personal";
const PERSONAL_HOST_ID = "10000000-0000-4000-8000-000000000001";
const SECRET_1_ID = "30000000-0000-4000-8000-000000000001";
const SECRET_2_ID = "30000000-0000-4000-8000-000000000002";
const SECRET_EXTRA_ID = "30000000-0000-4000-8000-000000000098";
const SECRET_REMOVED_ID = "30000000-0000-4000-8000-000000000097";
const SECRET_NEW_ID = "30000000-0000-4000-8000-000000000099";
const VERSION_1_ID = "40000000-0000-4000-8000-000000000001";
const VERSION_2_ID = "40000000-0000-4000-8000-000000000002";
const VERSION_NEW_ID = "40000000-0000-4000-8000-000000000099";
const VERSION_REPLACED_ID = "40000000-0000-4000-8000-0000000000aa";
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
const TYPED_SECRET = "sk_live_ENVIRONMENT_VALUE_8831=pad==";
const BASE_PATH = `/api/v3/environments/${ENV}/secrets`;
const LIST_KEY = `GET ${BASE_PATH}`;
const CAPABILITIES_KEY = `GET ${BASE_PATH}/capabilities`;
const CREATE_KEY = `POST ${BASE_PATH}/values`;
const ACCESS_PUT_KEY = (secretId: string): string =>
  `PUT ${BASE_PATH}/${secretId}/access`;
const ACCESS_LIST_KEY_HEAD = "settings-secrets-access-list";
const CLEAN_DELIVERY: SandboxSecretDelivery = { sandboxes: 2, failed: 0 };
const FAILED_DELIVERY: SandboxSecretDelivery = { sandboxes: 2, failed: 1 };

const EXAMPLE_NETWORK_ALLOW = [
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

interface HarnessState {
  capabilities: SandboxSecretsCapabilitiesResponse;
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

interface MountedPage {
  readonly state: HarnessState;
  readonly harness: TeamPageHarness;
  readonly unmount: () => void;
  /** Draws the page again, new, as a later visit does. */
  readonly remount: () => void;
}

const replaceBodySchema = z.object({
  expectedVersionId: z.string(),
  value: z.string(),
});

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

function makeSecret(overrides: Partial<FixtureSecret>): FixtureSecret {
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

function toHostSecret(secret: FixtureSecret): EnvironmentSecretV12 {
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

function toListRow(secret: FixtureSecret, includeAccess: boolean) {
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

/** The page where a computer's own Settings places it, with Add in the header. */
function PageWithHeaderAction(): ReactNode {
  const [action, setAction] = useState<ReactNode>(null);
  return (
    <>
      {action}
      <SecretsPage
        client={requireTeamHostClient()}
        hostId={PERSONAL_HOST_ID}
        emptyText="No secrets."
        hostName={() => "mac-laptop"}
        onHeaderActionChange={setAction}
      />
    </>
  );
}

/** A team's source, which can hold a role below owner; Personal never does. */
function teamSource(role: "editor" | "viewer"): ConfigurationSource {
  const team = poolSource(role);
  if (team.kind !== "pool") throw new Error("Expected a pool source");
  return { ...team, environmentId: ENV, roomId: "room-secrets" };
}

/** Flips the viewer between a writer and a role the app does not know. */
interface RoleStore {
  /** The role the viewer holds now; `undefined` leaves the source's own. */
  override: ConfigurationRole | null | undefined;
  readonly listeners: Set<() => void>;
}

function createRoleStore(): RoleStore {
  return { override: undefined, listeners: new Set() };
}

function setRole(
  store: RoleStore,
  role: ConfigurationRole | null | undefined,
): void {
  act(() => {
    store.override = role;
    for (const listener of store.listeners) listener();
  });
}

function setRoleUnknown(store: RoleStore, unknown: boolean): void {
  setRole(store, unknown ? null : undefined);
}

function RoleOverride(props: {
  readonly store: RoleStore;
  readonly source: ConfigurationSource;
  readonly children: ReactNode;
}): ReactNode {
  const { store, source } = props;
  const override = useSyncExternalStore(
    (listener) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    () => store.override,
  );
  if (source.kind !== "pool") throw new Error("Expected a pool source");
  return (
    <ConfigurationSourceContext.Provider
      value={
        override === undefined ? source : { ...source, effectiveRole: override }
      }
    >
      {props.children}
    </ConfigurationSourceContext.Provider>
  );
}

function PageUnderTest(props: {
  readonly mode: "panel" | "page" | "framed" | undefined;
}): ReactNode {
  if (props.mode === "page") return <PageWithHeaderAction />;
  if (props.mode === "framed") {
    return (
      <HeldValueHostRuntime>
        <PersonalPageFrame section="secrets">
          <SecretsSettingsPanel />
        </PersonalPageFrame>
      </HeldValueHostRuntime>
    );
  }
  return <SecretsSettingsPanel />;
}

function mountSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SandboxSecretsCapabilitiesResponse>;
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
    const includeAccess =
      new URL(request.url).searchParams.get("include") === "access";
    if (!includeAccess) {
      if (state.plainListGate !== null) await state.plainListGate;
      if (state.plainListFailing) {
        return authnAnswer(500, { code: "unavailable", error: "Unavailable" });
      }
      return authnAnswer(200, {
        secrets: state.secrets.map((secret) => toListRow(secret, false)),
        removed: state.removed,
      });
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

  for (const id of [SECRET_1_ID, SECRET_2_ID, SECRET_NEW_ID]) {
    harness.cloudResponses.set(ACCESS_PUT_KEY(id), (request) => {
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
function asksForAccess(request: { readonly url: string }): boolean {
  return new URL(request.url).searchParams.get("include") === "access";
}

/**
 * Answers the requests of `key` that `only` selects with a server failure
 * until the returned switch is turned off; every other request is answered
 * as before.
 */
function failCalls(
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

const CAPABILITIES_KEY_HEAD = "settings-secrets-capabilities";

function capabilityReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname.endsWith("/capabilities"),
  ).length;
}

/** Asks the capabilities again and returns once its answer, or failure, is in. */
async function refreshCapabilities(harness: TeamPageHarness): Promise<void> {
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
async function drawn(): Promise<void> {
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
async function refreshedAndDrawn(harness: TeamPageHarness): Promise<void> {
  await refreshCapabilities(harness);
  await settled(harness);
  await drawn();
}

function accessReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" && request.url.includes("include=access"),
  ).length;
}

interface Gate {
  readonly promise: Promise<void>;
  readonly resolve: () => void;
}

function openGate(): Gate {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** The ordinary list read the page polls: every list GET that is not the access read. */
function plainListReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" &&
      new URL(request.url).pathname === BASE_PATH &&
      !request.url.includes("include=access"),
  ).length;
}

/** What the page's list poll does: asks the ordinary list again, nothing else. */
async function pollList(harness: TeamPageHarness): Promise<void> {
  await harness.queryClient.invalidateQueries({
    predicate: (query) =>
      JSON.stringify(query.queryKey).includes("environment.secrets.list"),
  });
}

/** Every read and write the page started has answered. */
async function settled(harness: TeamPageHarness): Promise<void> {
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

async function typeNameAndValue(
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

async function saveNewKey(
  user: UserEvent,
  editor: HTMLElement,
  name: string,
): Promise<void> {
  await typeNameAndValue(user, editor, name);
  await user.click(within(editor).getByTestId("secret-editor-submit"));
}

async function editFirstPattern(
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
async function saveLimits(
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
async function expandedUsage(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await user.click(within(row).getByTestId("secret-row-name"));
  return within(row).findByTestId("secret-row-usage");
}

function rowOf(name: string): HTMLElement {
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
  vi.useRealTimers();
  cleanup();
  onlineManager.setOnline(true);
  resetTeamPageHarness();
  navigateToSettingsSectionMock.mockReset();
  useAuthStore.setState({ status: "signed-out" });
});

async function environmentRow(name: string): Promise<HTMLElement> {
  return waitFor(() => {
    const row = rowOf(name);
    expect(row.getAttribute("data-secret-mode")).toBe("environment");
    return row;
  });
}

function mountOne(patterns: string[]): MountedPage {
  return mountSecretsPage({
    source: personalPoolSource(),
    secrets: [makeSecret({ name: "API_KEY", patterns })],
  });
}

function cachedText(harness: TeamPageHarness): string {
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

const DESTROYED_REMOVAL: EnvironmentSecretRemovalV12 = {
  outcome: "destroyed",
  revokedAt: ADDED_AT,
  destroyedAt: ADDED_AT,
  targets: [],
};

describe("Secrets page where the environment takes keys by name", () => {
  it("names what the page is for in its subtitle", async () => {
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });
    expect(await screen.findByText(SECRETS.page.description)).toBeTruthy();
  });

  describe("which form the capabilities read selects", () => {
    async function expectReleasedPage(harness: TeamPageHarness): Promise<void> {
      const user = userEvent.setup();
      expect(await screen.findAllByTestId("secret-row")).toHaveLength(2);
      await waitFor(() => {
        expect(
          harness.cloudRequests.some((request) =>
            new URL(request.url).pathname.endsWith("/capabilities"),
          ),
        ).toBe(true);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await user.click(screen.getByTestId("secrets-add"));
      expect(await screen.findByTestId("add-secret-dialog")).toBeTruthy();
    }

    it("keeps the released page when the environment takes no keys by value", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        capabilities: { environmentSecretsWrite: false },
        secrets: [
          makeSecret({ name: "API_KEY", accessMode: "fixed" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      await expectReleasedPage(harness);
    });

    it("keeps the released page when the capabilities read fails", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        capabilitiesFail: true,
        secrets: [
          makeSecret({ name: "API_KEY", accessMode: "fixed" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      await expectReleasedPage(harness);
    });
  });

  describe("adding a key", () => {
    it("creates a key with no limit, and Limit domains opens its first pattern row and drops every drafted row on close", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      expect(within(editor).queryByTestId("secret-editor-audience")).toBeNull();
      expect(
        within(editor).queryByTestId("secret-view-allowed-domains"),
      ).toBeNull();
      expect(
        within(editor).queryByTestId("secret-editor-environment-create"),
      ).toBeNull();
      const toggle = within(editor).getByTestId("secret-editor-limit-domains");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");

      await user.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(
        within(
          within(editor).getByTestId("secret-editor-environment-create"),
        ).getAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(1);
      await user.type(
        asInput(within(editor).getByTestId("secret-access-pattern-input")),
        "drafted.example",
      );
      await user.click(within(editor).getByTestId("secret-access-add-pattern"));
      expect(
        within(editor).getAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(2);

      await user.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        within(editor).queryByTestId("secret-editor-environment-create"),
      ).toBeNull();
      expect(
        within(editor).queryByTestId("secret-access-pattern-row"),
      ).toBeNull();
      await user.click(toggle);
      expect(
        patternValues(
          within(editor).getByTestId("secret-editor-environment-create"),
        ),
      ).toEqual([""]);
      await user.click(toggle);

      await saveNewKey(user, editor, "WEATHER_TOKEN");
      await screen.findByTestId("secret-environment-row");
      expect(state.createBodies).toEqual([
        {
          name: "WEATHER_TOKEN",
          value: TYPED_SECRET,
          destinationPatterns: [],
        },
      ]);
    });

    it("moves focus to the first pattern when the keyboard opens Limit domains, and back to the toggle that closes it", async () => {
      const user = userEvent.setup();
      mountSecretsPage({ source: personalPoolSource(), secrets: [] });

      const editor = await screen.findByTestId("secrets-inline-add");
      const toggle = within(editor).getByTestId("secret-editor-limit-domains");
      await user.click(within(editor).getByTestId("secret-editor-value"));
      await user.tab();
      await user.tab();
      expect(document.activeElement).toBe(toggle);
      await user.keyboard("{Enter}");
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const first = within(editor).getByTestId("secret-access-pattern-input");
      expect(document.activeElement).toBe(first);

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(toggle);
      await user.keyboard("{Enter}");
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(
        within(editor).queryByTestId("secret-access-pattern-row"),
      ).toBeNull();
      expect(document.activeElement).toBe(toggle);
      expect(within(editor).getByTestId("secret-editor-limit-domains")).toBe(
        toggle,
      );
    });

    it("closes Add on the accepted create answer while the list read it starts is still held, and draws the key once it answers", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
      });
      await settled(harness);
      const reads = plainListReads(harness);
      const listHold = openGate();
      state.plainListGate = listHold.promise;

      await saveNewKey(user, editor, "WEATHER_TOKEN");

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      expect(state.createBodies).toHaveLength(1);
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);

      listHold.resolve();
      await environmentRow("WEATHER_TOKEN");
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it.each([
      {
        why: "a taken name",
        status: 409,
        body: {
          code: "secret_name_taken",
          message: "Taken.",
          accessMode: "fixed",
        },
      },
      {
        why: "a refusal",
        status: 400,
        body: { code: "invalid", error: "Refused." },
      },
    ])(
      "keeps the typed value when the create is refused for $why",
      async ({ status, body }) => {
        const user = userEvent.setup();
        const { harness } = mountSecretsPage({
          source: personalPoolSource(),
          secrets: [],
        });
        const editor = await screen.findByTestId("secrets-inline-add");
        harness.cloudResponses.set(CREATE_KEY, () => authnAnswer(status, body));

        await saveNewKey(user, editor, "REFUSED_KEY");
        await within(editor).findByTestId("secret-editor-problem");

        const value = asInput(
          within(editor).getByTestId("secret-editor-value"),
        );
        expect(value.value).toBe(TYPED_SECRET);
        expect(value.placeholder).toBe("Paste an API key or token");
      },
    );

    it("sends one create for two presses of Save in the same turn", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await typeNameAndValue(user, editor, "TWICE_KEY");
      const submit = within(editor).getByTestId("secret-editor-submit");

      act(() => {
        fireEvent.click(submit);
        fireEvent.click(submit);
      });
      // Let the write settle, and Add close onto the list, before counting.
      await environmentRow("TWICE_KEY");
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });

      expect(
        harness.cloudRequests.filter(
          (request) =>
            request.method === "POST" &&
            new URL(request.url).pathname.endsWith("/secrets/values"),
        ),
      ).toHaveLength(1);
    });

    it("draws no Clear and leaves Escape alone on an untouched empty-page form, and clears once anything is typed", async () => {
      const user = userEvent.setup();
      mountSecretsPage({ source: personalPoolSource(), secrets: [] });
      const editor = await screen.findByTestId("secrets-inline-add");
      const form = within(editor).getByTestId("secret-inline-editor");
      const name = asInput(within(editor).getByTestId("secret-editor-name"));

      expect(within(editor).queryByTestId("secret-editor-cancel")).toBeNull();
      // `fireEvent` answers false when the handler prevented the default.
      expect(fireEvent.keyDown(form, { key: "Escape" })).toBe(true);

      await user.type(name, "TMP_KEY");
      const clear = within(editor).getByTestId("secret-editor-cancel");
      expect(clear.textContent).toBe("Clear");
      await user.click(clear);
      expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
      expect(name.value).toBe("");
      expect(document.activeElement).toBe(name);
      expect(within(editor).queryByTestId("secret-editor-cancel")).toBeNull();

      await user.type(name, "TMP_KEY");
      expect(fireEvent.keyDown(form, { key: "Escape" })).toBe(false);
      expect(name.value).toBe("");
    });

    it("uses Cancel on a populated page and closes inline add", async () => {
      const user = userEvent.setup();
      mountOne([]);
      await user.click(await screen.findByTestId("secrets-add"));
      const populated = screen.getByTestId("secrets-inline-add");
      expect(
        within(populated).getByTestId("secret-editor-cancel").textContent,
      ).toBe("Cancel");
      await user.click(within(populated).getByTestId("secret-editor-cancel"));
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("flags an invalid domain on its own row only, syncs include-subdomains and shows the limit on the row", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      await user.click(
        within(editor).getByTestId("secret-editor-limit-domains"),
      );
      const input = asInput(
        within(editor).getByTestId("secret-access-pattern-input"),
      );
      const includeSubdomains = within(editor).getByTestId(
        "secret-access-include-subdomains",
      );
      await user.type(input, "not a domain");
      expect(
        within(editor).getByTestId("secret-access-pattern-problem"),
      ).toBeTruthy();
      expect(
        within(editor).queryByTestId("secret-access-pattern-preview"),
      ).toBeNull();
      await user.clear(input);
      await user.type(input, "api.example.com");
      expect(
        within(editor).queryByTestId("secret-access-pattern-problem"),
      ).toBeNull();
      await user.click(includeSubdomains);
      expect(input.value).toBe("*.api.example.com");

      await saveNewKey(user, editor, "LIMITED_KEY");
      const row = await screen.findByTestId("secret-environment-row");
      expect(state.createBodies[0]?.destinationPatterns).toEqual([
        "*.api.example.com",
      ]);
      expect((await expandedUsage(user, row)).textContent).toBe(
        `All sandboxes in ${ENV_LABEL} · Only api.example.com and its subdomains`,
      );
    });

    it("marks a create that could not be handed to some running sandboxes on the key's row, and clears it once Retry is handed to every one", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      state.delivery = FAILED_DELIVERY;

      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "PARTIAL_KEY");
      const row = await environmentRow("PARTIAL_KEY");
      expect(
        (await within(row).findByTestId("secret-row-delivery-failed"))
          .textContent,
      ).toContain(SECRET_DELIVERY_FAILED_LINE);

      state.delivery = CLEAN_DELIVERY;
      const retry = within(row).getByRole("button", {
        name: "Retry PARTIAL_KEY",
      });
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await user.click(retry);

      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      });
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });
  });

  describe("how a refused create is shown", () => {
    async function submitCreate(
      user: UserEvent,
      name: string,
    ): Promise<HTMLElement> {
      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, name);
      return editor;
    }

    it("offers Replace for a taken environment key, pinned to the version the answer named", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        // The list publishes the key at v2; the answer names v1.
        state.secrets = [
          makeSecret({ name: "WEATHER_TOKEN", versionId: VERSION_2_ID }),
        ];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "WEATHER_TOKEN is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });
      await saveNewKey(user, editor, "WEATHER_TOKEN");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(SECRET_DUPLICATE_NAME_MESSAGE);
      await user.click(
        within(editor).getByTestId("secret-editor-replace-instead"),
      );
      await user.click(within(editor).getByTestId("secret-editor-submit"));

      // The retained value, pinned to v1: the current v2 refuses it.
      await waitFor(() => {
        expect(
          within(editor).getByTestId("secret-editor-problem").textContent,
        ).toContain(SECRET_REPLACE_STALE);
      });
      await user.click(within(editor).getByTestId("secret-editor-submit"));
      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(state.createBodies).toHaveLength(1);
      // After the stale answer the form takes the version the list shows.
      expect(state.replaceBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
        },
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_2_ID, value: TYPED_SECRET },
        },
      ]);

      // A replace accepted from Add is said on the key's own row.
      await waitFor(() => {
        expect(
          within(rowOf("WEATHER_TOKEN")).getByTestId("secret-row-status")
            .textContent,
        ).toContain("Replaced");
      });
      await user.click(
        within(rowOf("WEATHER_TOKEN")).getByTestId("secret-row-name"),
      );
      expect(
        await within(rowOf("WEATHER_TOKEN")).findByTestId(
          "secret-rotation-status",
        ),
      ).toBeTruthy();
    });

    const clickSave = async (user: UserEvent, editor: HTMLElement) => {
      await user.click(within(editor).getByTestId("secret-editor-submit"));
    };

    /** Add's taken name turned into Replace, pinned to v1 while the list shows v2; the first Replace answers `first`. */
    async function openAddReplaceAnsweredBy(
      first: "stale" | "unconfirmed",
      submit: (user: UserEvent, editor: HTMLElement) => Promise<void>,
    ) {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        state.secrets = [
          makeSecret({ name: "WEATHER_TOKEN", versionId: VERSION_2_ID }),
        ];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "WEATHER_TOKEN is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });
      let replaces = 0;
      harness.cloudResponses.set(
        `PATCH ${BASE_PATH}/${SECRET_1_ID}`,
        (request) => {
          state.replaceBodies.push({
            secretId: SECRET_1_ID,
            body: replaceBodySchema.parse(request.body),
          });
          replaces += 1;
          if (replaces > 1) {
            return authnAnswer(200, {
              secret: toListRow(
                makeSecret({
                  name: "WEATHER_TOKEN",
                  versionId: VERSION_REPLACED_ID,
                }),
                false,
              ),
              rotation: {
                rotationId: "50000000-0000-4000-8000-000000000001",
                versionId: VERSION_REPLACED_ID,
              },
            });
          }
          if (first === "unconfirmed") {
            throw new Error("simulated transport failure");
          }
          return authnAnswer(409, {
            code: "secret_version_stale",
            currentVersionId: VERSION_REPLACED_ID,
            changedBy: { kind: "dashboard" },
          });
        },
      );
      await saveNewKey(user, editor, "WEATHER_TOKEN");
      await user.click(
        await within(editor).findByTestId("secret-editor-replace-instead"),
      );
      await submit(user, editor);
      await waitFor(() => {
        expect(
          within(editor).getByTestId("secret-editor-problem"),
        ).toBeTruthy();
      });
      await settled(harness);
      return { user, state, editor };
    }

    it("keeps the typed value and sends nothing after a stale Replace from Add until Save reads Replace anyway", async () => {
      const { user, state, editor } = await openAddReplaceAnsweredBy(
        "stale",
        clickSave,
      );

      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(SECRET_REPLACE_STALE);
      expect(
        within(editor).getByTestId("secret-editor-submit").textContent,
      ).toBe(SECRET_REPLACE_ANYWAY_LABEL);
      expect(
        asInput(within(editor).getByTestId("secret-editor-value")).value,
      ).toBe(TYPED_SECRET);
      expect(state.replaceBodies).toHaveLength(1);

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(
        state.replaceBodies.map((entry) => entry.body.expectedVersionId),
      ).toEqual([VERSION_1_ID, VERSION_REPLACED_ID]);
    });

    it.each([
      {
        where: "Save",
        valueFieldMustUseButton: false,
        focus: (editor: HTMLElement) =>
          within(editor).getByTestId("secret-editor-submit"),
      },
      {
        where: "the Value field",
        valueFieldMustUseButton: true,
        focus: (editor: HTMLElement) =>
          within(editor).getByTestId("secret-editor-value"),
      },
    ])(
      "sends one Replace from Add when Enter is held on $where over a stale answer, and a fresh Enter then sends the newer version",
      async ({ focus, valueFieldMustUseButton }) => {
        const { user, state, editor } = await openAddReplaceAnsweredBy(
          "stale",
          async (typist, form) => {
            act(() => {
              focus(form).focus();
            });
            await typist.keyboard("{Enter>}");
          },
        );

        await waitFor(() => {
          expect(
            within(editor).getByRole("button", {
              name: SECRET_REPLACE_ANYWAY_LABEL,
            }),
          ).toHaveProperty("disabled", false);
        });
        const target = focus(editor);
        const submit = within(editor).getByRole("button", {
          name: SECRET_REPLACE_ANYWAY_LABEL,
        });
        act(() => {
          target.focus();
        });
        expect(
          fireEvent.keyDown(target, {
            key: "Enter",
            code: "Enter",
            repeat: true,
          }),
        ).toBe(false);
        if (target !== submit) {
          expect(
            fireEvent.keyDown(submit, {
              key: "Enter",
              code: "Enter",
              repeat: true,
            }),
          ).toBe(false);
        }
        await user.keyboard("{/Enter}");
        expect(state.replaceBodies).toHaveLength(1);

        if (valueFieldMustUseButton) {
          await user.keyboard("{Enter}");
          await waitFor(() => {
            expect(submit).toHaveProperty("disabled", false);
          });
          expect(state.replaceBodies).toHaveLength(1);
          act(() => {
            submit.focus();
          });
          await user.keyboard("{Enter}");
        } else {
          await user.keyboard("{Enter}");
        }

        await waitFor(() => {
          expect(state.replaceBodies).toHaveLength(2);
        });
        expect(state.replaceBodies[1].body.expectedVersionId).toBe(
          VERSION_REPLACED_ID,
        );
      },
    );

    it("keeps Save's label and the original version after an unconfirmed Replace from Add", async () => {
      const { user, state, editor } = await openAddReplaceAnsweredBy(
        "unconfirmed",
        clickSave,
      );

      expect(
        within(editor).getByTestId("secret-editor-problem").textContent,
      ).toContain(SECRET_REPLACE_UNCONFIRMED);
      expect(
        within(editor).getByTestId("secret-editor-submit").textContent,
      ).toBe("Save");

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(state.replaceBodies).toHaveLength(2);
      });
      expect(
        state.replaceBodies.map((entry) => entry.body.expectedVersionId),
      ).toEqual([VERSION_1_ID, VERSION_1_ID]);
    });

    it("says to use the row only while a row of that name is listed, and the generic taken-name line once the list drops it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "FIXED_KEY", accessMode: "fixed" })],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = await submitCreate(user, "FIXED_KEY");
      const problem = (): string =>
        within(editor).getByTestId("secret-editor-problem").textContent;
      await waitFor(() => {
        expect(problem()).toContain(secretNameTakenByRowMessage("FIXED_KEY"));
      });
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();

      state.secrets = [];
      await pollList(harness);

      await waitFor(() => {
        expect(problem()).toContain(secretNameTakenMessage("FIXED_KEY"));
      });
      expect(problem()).not.toContain(secretNameTakenByRowMessage("FIXED_KEY"));
    });

    it("asks for another name when the key is one this page does not list", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      state.hiddenNames = ["OTHER_KEY"];
      const editor = await submitCreate(user, "OTHER_KEY");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(secretNameTakenMessage("OTHER_KEY"));
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
    });

    it("says it could not confirm the save when the create's answer is lost", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      harness.cloudResponses.set(CREATE_KEY, () => {
        throw new Error("simulated transport failure");
      });
      const editor = await submitCreate(user, "LOST_KEY");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(secretCreateUnconfirmedMessage("LOST_KEY"));
    });
  });

  it("leaves no typed value in the input or in any cache once a save settles", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "EXISTING_KEY" })],
    });
    await user.click(await screen.findByTestId("secrets-add"));
    const editor = screen.getByTestId("secrets-inline-add");
    await saveNewKey(user, editor, "FRESH_KEY");
    await environmentRow("FRESH_KEY");

    expect(cachedText(harness)).not.toContain(TYPED_SECRET);
    await user.click(await screen.findByTestId("secrets-add"));
    expect(
      asInput(
        within(screen.getByTestId("secrets-inline-add")).getByTestId(
          "secret-editor-value",
        ),
      ).value,
    ).toBe("");
  });

  describe("a key's domain limits", () => {
    it("opens Domain limits, sends exactly the revision and patterns, and reports it on the row", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      await saveLimits(user, row, "b.example");

      expect(state.putBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { accessRevision: 1, destinationPatterns: ["b.example"] },
        },
      ]);
      expect(within(row).queryByTestId("secret-row-notice")).toBeNull();
      expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only b.example");
      });
    });

    it("saves an empty limit list after the last pattern is removed", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await user.click(
        within(panel).getByTestId("secret-access-pattern-remove"),
      );
      expect(
        within(panel).queryAllByTestId("secret-access-pattern-row"),
      ).toHaveLength(0);
      expect(state.putBodies).toHaveLength(0);
      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(state.putBodies).toHaveLength(1);
      });
      expect(state.putBodies[0]?.body).toEqual({
        accessRevision: 1,
        destinationPatterns: [],
      });
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      });
      expect(within(row).queryByTestId("secret-row-notice")).toBeNull();
    });

    it("cancels edits without a save or a change to the row", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "changed.example");
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      expect(state.putBodies).toHaveLength(0);
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );
    });

    it("shows Applying on the row while the save is pending", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const held = holdCall(harness, ACCESS_PUT_KEY(SECRET_1_ID), 0);

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));
      await held.reached;

      expect(
        within(row).getByTestId("secret-row-status").textContent,
      ).toContain(SECRET_APPLYING_LABEL);
      held.release();
      // A save handed to every running sandbox leaves the slot empty: no warning.
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-status")).toBeNull();
      });
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });

    it("keeps the editor open and marks nothing when the save throws", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      state.nextAccessPutThrows = true;

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await within(panel).findByTestId("secret-access-error")).textContent,
      ).toContain("Couldn't save domain limits.");
      expect(
        within(row).queryByTestId("secret-row-delivery-failed"),
      ).toBeNull();
    });

    it("says limits don't apply when the key turns out to be fixed", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      state.nextStale = {
        code: "access_mode_fixed",
        message: "server words",
        patterns: ["a.example"],
        accessRevision: 1,
      };

      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await within(row).findByTestId("secret-access-error")).textContent,
      ).toContain(SECRET_ACCESS_CONFLICT_MESSAGE.access_mode_fixed);
    });

    describe("retrying a failed delivery", () => {
      async function mountFailedDelivery(user: UserEvent): Promise<{
        readonly state: HarnessState;
        readonly row: HTMLElement;
        readonly retry: HTMLElement;
      }> {
        const { state } = mountOne(["a.example"]);
        state.delivery = FAILED_DELIVERY;
        const row = await environmentRow("API_KEY");
        await saveLimits(user, row, "b.example");
        const retry = await within(row).findByTestId(
          "secret-row-delivery-retry",
        );
        await waitFor(() => {
          expect(retry.hasAttribute("disabled")).toBe(false);
        });
        return { state, row, retry };
      }

      it("pushes the row's unchanged limits at its refetched revision", async () => {
        const user = userEvent.setup();
        const { state, retry } = await mountFailedDelivery(user);

        await user.click(retry);
        await waitFor(() => {
          expect(state.putBodies).toHaveLength(2);
        });
        expect(state.putBodies[1]?.body).toEqual({
          accessRevision: 2,
          destinationPatterns: ["b.example"],
        });
      });

      it("clears the failed line when the retry is handed to every running sandbox", async () => {
        const user = userEvent.setup();
        const { state, row, retry } = await mountFailedDelivery(user);
        state.delivery = CLEAN_DELIVERY;

        await user.click(retry);
        await waitFor(() => {
          expect(within(row).queryByTestId("secret-row-status")).toBeNull();
        });
        expect(
          within(row).queryByTestId("secret-row-delivery-failed"),
        ).toBeNull();
      });
    });
  });

  describe("reading each key's mode", () => {
    it("shows the read-failure banner when the access read fails and Retry reads again", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const failing = failCalls(harness, LIST_KEY, asksForAccess);

      const banner = await screen.findByTestId("secrets-page-error");
      await waitFor(() => {
        expect(banner.getAttribute("role")).toBe("alert");
      });
      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe("unknown");
      const readsBefore = accessReads(harness);
      failing.stop();
      await user.click(within(banner).getByRole("button", { name: "Retry" }));

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      });
      expect(accessReads(harness)).toBeGreaterThan(readsBefore);
      await environmentRow("API_KEY");
    });

    it("keeps a key's mode through a later failed read", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      failCalls(harness, LIST_KEY, asksForAccess);

      await openRowMenuAction(user, row, "secret-row-domain-limits");
      await screen.findByTestId("secrets-page-error");

      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe(
        "environment",
      );
    });

    it("holds the delivery Retry while the limits may be stale", async () => {
      const user = userEvent.setup();
      const { state, harness } = mountOne(["a.example"]);
      state.delivery = FAILED_DELIVERY;
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      failCalls(harness, LIST_KEY, asksForAccess);

      const panel = await within(
        await (async () => {
          await openRowMenuAction(user, row, "secret-row-domain-limits");
          return row;
        })(),
      ).findByTestId("secret-row-access-panel");
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      await waitFor(() => {
        expect(
          within(row)
            .getByTestId("secret-row-delivery-retry")
            .hasAttribute("disabled"),
        ).toBe(true);
      });
    });

    it("asks again after a save moves the list, and not when the list is read unchanged", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      const before = accessReads(harness);
      await editFirstPattern(user, panel, "b.example");
      await user.click(within(panel).getByTestId("secret-access-save"));
      await waitFor(() => {
        expect(within(row).queryByTestId("secret-row-access-panel")).toBeNull();
      });
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only b.example");
      });
      const settled = accessReads(harness);
      expect(settled).toBeGreaterThan(before);

      const listReads = plainListReads(harness);
      await pollList(harness);
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(listReads);
      });
      expect(accessReads(harness)).toBe(settled);
    });

    it("drafts the limits from a read taken when Domain limits opens", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      // Changed elsewhere, without moving the list's own stamp.
      state.secrets = state.secrets.map((entry) => ({
        ...entry,
        patterns: ["ext.example"],
        accessRevision: 2,
      }));

      const panel = await openLimitsEditor(user, row);
      expect(patternValues(panel)).toEqual(["ext.example"]);
    });
  });

  describe("on a computer's own page where the environment is Personal", () => {
    it("names Personal, never this team, in the remove line", async () => {
      const user = userEvent.setup();
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      mountSecretsPage({
        source: { kind: "host" },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await user.click(within(editor).getByTestId("secret-editor-cancel"));

      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-replace");
      await screen.findByTestId("secret-row-replace-form");
      await user.click(await screen.findByTestId("secret-editor-cancel"));

      await openRowMenuAction(
        user,
        await environmentRow("API_KEY"),
        "secret-row-remove",
      );
      expect(
        (await screen.findByTestId("secret-remove-impact")).textContent,
      ).toBe(secretRemoveImpactLine("Personal", "environment"));
      expect(document.body.textContent).not.toContain("this team");
    });

    it("draws the released form at once when the environment is unnamed, the session cannot ask and a list has answered", async () => {
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      const naming = openGate();
      const secret = makeSecret({ name: "API_KEY" });
      mountSecretsPage({
        source: { kind: "host" },
        secrets: [secret],
        renderMode: "page",
        setup: (held) => {
          held.environmentListGate = naming.promise;
        },
        seed: (harness) => {
          // Mounting the harness signs the session in: lapse it before the
          // page draws.
          useAuthStore.setState({ status: "unverified" });
          // The list a visit before the session lapsed read, under the key the
          // page reads while the environment is still being named.
          harness.queryClient.setQueryData(
            environmentCloudQuery(
              "environment.secrets.list",
              { environmentId: null },
              "user-me",
              [],
            ).queryKey,
            { secrets: [toHostSecret(secret)], removed: [] },
          );
        },
      });

      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryByRole("list", { name: "Secrets" })).toBeNull();
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      naming.resolve();
    });
  });

  describe("an add form opened on an empty list", () => {
    it("stays mounted with its draft, and offers Replace, when the create finds the key and the list gains its row", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, () => {
        state.secrets = [makeSecret({ name: "TAKEN_KEY" })];
        return authnAnswer(409, {
          code: "secret_name_taken",
          message: "TAKEN_KEY is already in use.",
          accessMode: "environment",
          secretId: SECRET_1_ID,
          versionId: VERSION_1_ID,
        });
      });

      await saveNewKey(user, editor, "TAKEN_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("TAKEN_KEY")).toBeTruthy();
      });

      const kept = screen.getByTestId("secrets-inline-add");
      expect(
        asInput(within(kept).getByTestId("secret-editor-name")).value,
      ).toBe("TAKEN_KEY");
      expect(
        within(kept).getByTestId("secret-editor-replace-instead"),
      ).toBeTruthy();
    });

    it("keeps the form and its unsent draft when another editor adds the first key", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-name")),
        "DRAFT_KEY",
      );

      state.secrets = [makeSecret({ name: "THEIR_KEY" })];
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("THEIR_KEY")).toBeTruthy();
      });

      const kept = screen.getByTestId("secrets-inline-add");
      expect(
        asInput(within(kept).getByTestId("secret-editor-name")).value,
      ).toBe("DRAFT_KEY");
    });
  });

  describe("which row each key's mode selects", () => {
    it("draws a fixed key, an environment key and an uncovered key in the same row, each in its own mode", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({
            name: "FIXED_KEY",
            accessMode: "fixed",
            accessRevision: 0,
          }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "ENV_KEY",
            versionId: VERSION_2_ID,
          }),
          makeSecret({
            secretId: SECRET_NEW_ID,
            name: "NEW_KEY",
            versionId: VERSION_NEW_ID,
          }),
        ],
        setup: (state) => {
          state.uncoveredIds = [SECRET_NEW_ID];
        },
      });

      await environmentRow("ENV_KEY");
      await waitFor(() => {
        expect(rowOf("FIXED_KEY").getAttribute("data-secret-mode")).toBe(
          "fixed",
        );
      });
      expect(screen.queryByTestId("secret-row")).toBeNull();
      const neutral = rowOf("NEW_KEY");
      expect(neutral.getAttribute("data-secret-mode")).toBe("unknown");
      expect(
        within(neutral)
          .getByTestId("secret-row-menu")
          .getAttribute("aria-disabled"),
      ).toBe("true");
    });

    it("keeps a key a bare answer lists neutral, and never treats it as fixed", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (state) => {
          state.bareAccessIds = [SECRET_1_ID];
        },
      });
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
        expect(harness.queryClient.isFetching()).toBe(0);
      });

      const row = rowOf("API_KEY");
      expect(row.getAttribute("data-secret-mode")).toBe("unknown");
      expect(
        within(row)
          .getByTestId("secret-row-menu")
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });

    it("keeps a key's mode and its open limits editor, with Save disabled, when a later answer lists it bare", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);

      state.bareAccessIds = [SECRET_1_ID];
      state.secrets = state.secrets.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt + 1,
      }));
      await pollList(harness);

      await waitFor(() => {
        expect(
          within(panel)
            .getByTestId("secret-access-save")
            .hasAttribute("disabled"),
        ).toBe(true);
      });
      expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe(
        "environment",
      );
      expect(within(row).getByTestId("secret-row-access-panel")).toBe(
        panel.closest("[data-testid='secret-row-access-panel']"),
      );
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });
  });

  describe("when the access read is asked again by itself", () => {
    it("reads once more when the list moved during the first read, and only once", async () => {
      const gate = openGate();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "FIRST_KEY" })],
        setup: (held) => {
          held.accessGate = gate.promise;
          held.emptyNextAccessRead = true;
        },
      });
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
      });
      state.secrets = [
        ...state.secrets,
        makeSecret({
          secretId: SECRET_2_ID,
          name: "SECOND_KEY",
          versionId: VERSION_2_ID,
        }),
      ];
      await pollList(harness);
      await waitFor(() => {
        expect(rowOf("SECOND_KEY")).toBeTruthy();
      });

      gate.resolve();
      await environmentRow("SECOND_KEY");
      await environmentRow("FIRST_KEY");
      expect(accessReads(harness)).toBe(2);
    });

    it("sends exactly one read when the list is loaded before the writer turns on", async () => {
      const gate = openGate();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await screen.findByRole("list", { name: "Secrets" });
      gate.resolve();
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(accessReads(harness)).toBe(1);

      const listReads = plainListReads(harness);
      await pollList(harness);
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(listReads);
      });
      expect(accessReads(harness)).toBe(1);
    });

    it("draws the released form when a cached true meets a session that cannot ask, and reads access once on a later visit with the session restored", async () => {
      const page = mountOne(["a.example"]);
      const { harness } = page;
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      page.unmount();

      let fetchStarts = 0;
      const stopWatching = harness.queryClient
        .getQueryCache()
        .subscribe((event) => {
          if (
            event.type === "updated" &&
            event.action.type === "fetch" &&
            JSON.stringify(event.query.queryKey).includes(ACCESS_LIST_KEY_HEAD)
          ) {
            fetchStarts += 1;
          }
        });
      useAuthStore.setState({ status: "unverified" });
      page.remount();
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await pollList(harness);
      await pollList(harness);
      expect(fetchStarts).toBe(0);

      useAuthStore.setState({ status: "signed-in" });
      page.remount();
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(fetchStarts).toBe(1);
      await pollList(harness);
      await waitFor(() => {
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      expect(fetchStarts).toBe(1);
      stopWatching();
    });

    it("reads once, and drops Failed, when a Retry is refused as stale with the list held", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      state.delivery = FAILED_DELIVERY;
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      // Another editor has changed the limits since.
      state.nextStale = {
        code: "secret_access_stale",
        message: "server words",
        patterns: ["c.example"],
        accessRevision: 3,
      };
      const listHold = openGate();
      state.plainListGate = listHold.promise;
      const before = accessReads(harness);

      await user.click(retry);
      await waitFor(() => {
        expect(
          within(row).queryByTestId("secret-row-delivery-failed"),
        ).toBeNull();
      });
      const usage = await expandedUsage(user, row);
      await waitFor(() => {
        expect(usage.textContent).toContain("Only c.example");
      });
      expect(accessReads(harness)).toBe(before + 1);
      listHold.resolve();
    });

    it("reads at once when a write answers, without waiting for the list", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      state.delivery = FAILED_DELIVERY;
      const listHold = openGate();
      const accessHold = openGate();
      const before = accessReads(harness);
      await editFirstPattern(user, panel, "b.example");
      state.plainListGate = listHold.promise;
      state.accessGate = accessHold.promise;
      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(accessReads(harness)).toBe(before + 1);
      });
      expect(state.putBodies).toHaveLength(1);
      expect(
        within(row).getByTestId("secret-row-status").textContent,
      ).not.toContain("Applying");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      expect(retry.hasAttribute("disabled")).toBe(true);

      accessHold.resolve();
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await user.click(retry);
      await waitFor(() => {
        expect(state.putBodies).toHaveLength(2);
      });
      expect(state.putBodies[1]?.body).toEqual({
        accessRevision: 2,
        destinationPatterns: ["b.example"],
      });
      listHold.resolve();
    });
  });

  describe("until the capabilities answer is known", () => {
    function mountHeld(
      capabilities: Partial<SandboxSecretsCapabilitiesResponse>,
    ): {
      readonly gate: Gate;
    } {
      const gate = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        capabilities,
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      return { gate };
    }

    it("shows names only, then the environment form when the answer is true", async () => {
      const { gate } = mountHeld({ environmentSecretsWrite: true });

      const names = await screen.findByRole("list", { name: "Secrets" });
      expect(within(names).getByText("API_KEY")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();

      gate.resolve();
      await environmentRow("API_KEY");
    });

    it("opens the released form with Add when the answer is false", async () => {
      const { gate } = mountHeld({ environmentSecretsWrite: false });
      await screen.findByRole("list", { name: "Secrets" });

      gate.resolve();
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
    });
  });

  describe("a form that is open when a later capabilities answer disagrees", () => {
    async function openDraftPanelAndFailedLine(user: UserEvent): Promise<{
      readonly harness: TeamPageHarness;
      readonly state: HarnessState;
      readonly rowA: HTMLElement;
      readonly rowB: HTMLElement;
      readonly retry: HTMLElement;
    }> {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "A_KEY", patterns: ["a.example"] }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "B_KEY",
            versionId: VERSION_2_ID,
            patterns: ["b.example"],
          }),
        ],
      });
      const rowA = await environmentRow("A_KEY");
      const rowB = await environmentRow("B_KEY");

      await user.click(await screen.findByTestId("secrets-add"));
      await user.type(
        asInput(
          within(screen.getByTestId("secrets-inline-add")).getByTestId(
            "secret-editor-name",
          ),
        ),
        "DRAFT_KEY",
      );
      const panelB = await openLimitsEditor(user, rowB);
      state.delivery = FAILED_DELIVERY;
      await saveLimits(user, rowA, "a2.example");
      const retry = await within(rowA).findByTestId(
        "secret-row-delivery-retry",
      );
      await waitFor(() => {
        expect(retry.hasAttribute("disabled")).toBe(false);
      });
      await editFirstPattern(user, panelB, "edited.example");
      return { harness, state, rowA, rowB, retry };
    }

    function expectEverythingKept(rows: {
      readonly rowA: HTMLElement;
      readonly rowB: HTMLElement;
      readonly retry: HTMLElement;
    }): void {
      expect(
        asInput(
          within(screen.getByTestId("secrets-inline-add")).getByTestId(
            "secret-editor-name",
          ),
        ).value,
      ).toBe("DRAFT_KEY");
      expect(
        patternValues(within(rows.rowB).getByTestId("secret-row-access-panel")),
      ).toEqual(["edited.example"]);
      expect(within(rows.rowA).getByTestId("secret-row-delivery-retry")).toBe(
        rows.retry,
      );
      expect(rows.retry.hasAttribute("disabled")).toBe(false);
      expect(screen.queryByTestId("secret-row")).toBeNull();
    }

    it("keeps a draft, a panel and a Failed line when a refresh answers false", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelAndFailedLine(user);
      open.state.capabilities = {
        ...open.state.capabilities,
        environmentSecretsWrite: false,
      };

      await refreshedAndDrawn(open.harness);

      expectEverythingKept(open);
    });

    it("keeps them when a refresh fails", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelAndFailedLine(user);
      open.state.capabilitiesFailing = true;

      await refreshedAndDrawn(open.harness);

      expectEverythingKept(open);
    });
  });

  describe("a released form that is already chosen", () => {
    async function mountReleasedWithDraft(
      user: UserEvent,
      how: "false" | "failed",
    ): Promise<MountedPage> {
      const page = mountSecretsPage({
        source: personalPoolSource(),
        capabilities: { environmentSecretsWrite: false },
        capabilitiesFail: how === "failed",
        secrets: [makeSecret({ name: "API_KEY" })],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      await user.click(await screen.findByTestId("secret-kind-option-api_key"));
      fireEvent.change(await screen.findByTestId("secret-form-name"), {
        target: { value: "TYPED_NAME" },
      });
      return page;
    }

    it.each(["false", "failed"] as const)(
      "keeps an open Add dialog and its typed text when a later answer is true, and gives the environment form on the next visit (first answer %s)",
      async (how) => {
        const user = userEvent.setup();
        const page = await mountReleasedWithDraft(user, how);
        page.state.capabilitiesFailing = false;
        page.state.capabilities = {
          ...page.state.capabilities,
          environmentSecretsWrite: true,
        };

        await refreshCapabilities(page.harness);

        expect(asInput(screen.getByTestId("secret-form-name")).value).toBe(
          "TYPED_NAME",
        );
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();

        page.remount();
        await environmentRow("API_KEY");
      },
    );
  });

  describe("the list read across the choice of form", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it("ends the wait at the list's own 15 seconds, however late the capabilities answer", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const caps = openGate();
      const list = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListGate = list.promise;
        },
      });

      await advance(READ_BOUND_MS - 3_000);
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      caps.resolve();
      await advance(2_999);
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();

      await advance(1);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();
      list.resolve();
    });

    it("keeps the Retry shown before the choice connected and working after it, in the same row", async () => {
      const user = userEvent.setup();
      const caps = openGate();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListFailing = true;
        },
      });
      const row = await screen.findByTestId("secrets-page-error");
      expect(row.getAttribute("role")).toBe("status");
      const retry = within(row).getByRole("button", { name: "Retry" });
      // The keyboard reaches Retry before the capabilities have answered.
      retry.focus();
      expect(document.activeElement).toBe(retry);

      caps.resolve();
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
        expect(
          harness.queryClient.isFetching({
            predicate: (query) =>
              JSON.stringify(query.queryKey).includes(CAPABILITIES_KEY_HEAD),
          }),
        ).toBe(0);
      });
      await waitFor(() => {
        expect(
          screen.getByTestId("secrets-page-error").getAttribute("role"),
        ).toBe("alert");
      });
      expect(retry.isConnected).toBe(true);
      expect(screen.getByTestId("secrets-page-error")).toBe(row);
      expect(document.activeElement).toBe(retry);

      state.plainListFailing = false;
      const reads = plainListReads(harness);
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(reads);
      });
      await environmentRow("API_KEY");
      expect(screen.queryByTestId("secrets-page-error-list")).toBeNull();
      expect(document.activeElement).not.toBe(document.body);
    });

    it("draws a failed list read as an alert row of the list on the environment form", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        setup: (held) => {
          held.plainListFailing = true;
        },
      });

      const row = await screen.findByTestId("secrets-page-error");
      await waitFor(() => {
        expect(row.getAttribute("role")).toBe("alert");
      });
      expect(row.tagName).toBe("LI");
      expect(within(row).getByRole("button", { name: "Retry" })).toBeTruthy();
    });

    it("chooses the released form when the capabilities and the list are both held past 15 seconds", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const caps = openGate();
      const list = openGate();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.capabilitiesGate = caps.promise;
          held.plainListGate = list.promise;
        },
      });

      await advance(READ_BOUND_MS);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();
      // The deadline has fired; the reads that follow are awaited for real.
      vi.useRealTimers();

      // The list that was held is read again on Retry: a released form shows
      // its rows with Add, an environment form would show neutral rows.
      list.resolve();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();

      caps.resolve();
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
    });
  });

  describe("which keys the page lists", () => {
    it("lists an ordinary key and leaves out a harness, a connector and a provider key, and still shows a removal in progress of a harness key", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({
            name: "FIXED_KEY",
            accessMode: "fixed",
            accessRevision: 0,
          }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "HARNESS_KEY",
            kind: "harness",
          }),
          makeSecret({
            secretId: SECRET_NEW_ID,
            name: "CONNECTOR_KEY",
            kind: "mcp_credential",
          }),
          makeSecret({
            secretId: SECRET_EXTRA_ID,
            name: "PROVIDER_KEY",
            kind: "provider",
          }),
        ],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_HARNESS_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      const rows = await screen.findAllByTestId("secret-environment-row");
      expect(rows).toHaveLength(1);
      expect(rows[0]?.textContent).toContain("FIXED_KEY");
      for (const hidden of ["HARNESS_KEY", "CONNECTOR_KEY", "PROVIDER_KEY"]) {
        expect(screen.queryByText(hidden)).toBeNull();
      }
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      expect(
        (await screen.findByTestId("removed-secret-row")).textContent,
      ).toContain("OLD_HARNESS_KEY");
    });
  });

  describe("the page's own Details in the header", () => {
    it.each([
      ["environment", {}, 0],
      ["released", { environmentSecretsWrite: false }, 1],
    ] as const)(
      "is drawn on the %s form only where it is released",
      async (form, capabilities, expected) => {
        mountSecretsPage({
          source: personalPoolSource(),
          capabilities,
          secrets: [makeSecret({ name: "API_KEY", accessMode: "fixed" })],
          renderMode: "framed",
        });

        await screen.findByTestId(
          form === "environment" ? "secret-environment-row" : "secret-row",
        );
        await waitFor(() => {
          expect(screen.getAllByTestId("secrets-page")).toHaveLength(1);
        });
        const headerDetails = screen
          .queryAllByRole("button", { name: "Details" })
          .filter((button) => button.closest("li") === null);
        expect(headerDetails).toHaveLength(expected);
      },
    );
  });

  describe("removed keys still being cleaned up", () => {
    const versionReads = (harness: TeamPageHarness): number =>
      harness.paramsOf("environment.secrets.versions").length;

    it("says one tail line for the removals, drawn from the list alone, and reads no versions until it is opened", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      expect(disclosure.tagName).toBe("LI");
      expect(
        within(disclosure).getByTestId("secrets-removed-toggle").textContent,
      ).toContain(removedSecretsLabel(1));
      expect(disclosure.textContent).toContain(REMOVED_SECRETS_CLEANUP);
      expect(disclosure.textContent).not.toContain(REMOVED_SECRETS_NEEDS_RETRY);
      expect(screen.queryByTestId("removed-secret-row")).toBeNull();
      expect(versionReads(harness)).toBe(0);

      await user.click(
        within(disclosure).getByTestId("secrets-removed-toggle"),
      );
      await screen.findByTestId("removed-secret-row");
      await waitFor(() => {
        expect(versionReads(harness)).toBeGreaterThan(0);
      });
    });

    it("says the cleanup needs a retry in the tail when the list names a host that failed", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
          {
            id: SECRET_REMOVED_ID,
            name: "STUCK_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
      });

      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      expect(disclosure.textContent).toContain(removedSecretsLabel(2));
      expect(disclosure.textContent).toContain(REMOVED_SECRETS_NEEDS_RETRY);
      expect(disclosure.textContent).not.toContain(REMOVED_SECRETS_CLEANUP);
    });

    it("keeps the group's summary line as one status element whose words change in place", async () => {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      const status = await screen.findByTestId("secrets-removed-status");
      expect(status.getAttribute("role")).toBe("status");
      expect(status.textContent).toBe(REMOVED_SECRETS_CLEANUP);

      state.removed = [
        {
          id: SECRET_2_ID,
          name: "OLD_KEY",
          removal: removalFixture(true, ADDED_AT),
        },
      ];
      await pollList(harness);

      await waitFor(() => {
        expect(status.textContent).toContain(REMOVED_SECRETS_NEEDS_RETRY);
      });
      expect(screen.getByTestId("secrets-removed-status")).toBe(status);
    });

    it("names the sandboxes still holding a copy when opened, and Retry cleanup removes the key again", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      expect(within(row).getByTestId("secret-removal-status").textContent).toBe(
        removedSecretCopiesLine(1),
      );
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const opened = await within(row).findByTestId(
        "removed-secret-row-opened",
      );
      expect(opened.textContent).toContain("dev-box");
      await user.click(
        within(opened).getByRole("button", {
          name: `${REMOVED_SECRET_RETRY_LABEL} of OLD_KEY`,
        }),
      );
      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
          {
            environmentId: ENV,
            secretId: SECRET_2_ID,
            versionId: VERSION_1_ID,
          },
        ]);
      });
    });

    it("says which host couldn't delete its copy once a host reports it", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
      });

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const status = await screen.findByTestId("secret-removal-status");
      expect(status.textContent).toContain("dev-box couldn't delete its copy");
    });
  });

  describe("who sees the list read-only", () => {
    function poolSourceWith(
      overrides: Partial<{
        effectiveRole: "viewer";
        transportReadOnly: true;
      }>,
    ): ConfigurationSource {
      const personal = personalPoolSource();
      if (personal.kind !== "pool") throw new Error("Expected a pool source");
      return { ...personal, ...overrides };
    }

    it("gives a viewer the released names list, with no environment list and no Read only badge", async () => {
      const { harness } = mountSecretsPage({
        source: poolSourceWith({ effectiveRole: "viewer" }),
        capabilities: { environmentSecretsWrite: false },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      await drawn();
      expect(screen.getByRole("list", { name: "Secrets" })).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-list")).toBeNull();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it("says No secrets. to a reader once the list has answered empty, and not before", async () => {
      const listHold = openGate();
      mountSecretsPage({
        source: poolSourceWith({ transportReadOnly: true }),
        secrets: [],
        renderMode: "page",
        setup: (state) => {
          state.plainListGate = listHold.promise;
        },
      });

      await screen.findByTestId("secrets-read-only");
      expect(screen.queryByTestId("secrets-none")).toBeNull();

      listHold.resolve();
      expect((await screen.findByTestId("secrets-none")).textContent).toBe(
        "No secrets.",
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("reads the same rows with the Read only badge, no Add, no menu and no Retry cleanup for a writer on a read-only computer", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: poolSourceWith({ transportReadOnly: true }),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
      expect(within(row).queryByTestId("secret-row-menu")).toBeNull();
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );

      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await within(removed).findByTestId("removed-secret-row-opened");
      expect(within(removed).queryByTestId("removed-secret-retry")).toBeNull();
    });
  });

  describe("what the list that closes Add names", () => {
    const createWithoutListing = (
      harness: TeamPageHarness,
      state: HarnessState,
      secretIds: string[],
    ): void => {
      harness.cloudResponses.set(CREATE_KEY, (request) => {
        state.createBodies.push(
          sandboxSecretValueCreateRequestSchema.parse(request.body),
        );
        const secretId = secretIds.shift();
        if (secretId === undefined) throw new Error("No create answer left");
        return authnAnswer(201, { secretId, delivery: CLEAN_DELIVERY });
      });
    };

    it("draws nothing when the first list answer names the saved id only as a completed removal, and shows one row for a later key of that name", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      createWithoutListing(harness, state, [SECRET_NEW_ID, SECRET_EXTRA_ID]);
      const reads = plainListReads(harness);
      const listHold = openGate();
      state.plainListGate = listHold.promise;

      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "FRESH_KEY",
      );
      await waitFor(() => {
        expect(state.createBodies).toHaveLength(1);
      });
      state.removed = [
        {
          id: SECRET_NEW_ID,
          name: "FRESH_KEY",
          removal: {
            outcome: "destroyed",
            revokedAt: ADDED_AT,
            destroyedAt: ADDED_AT,
            targets: [],
          },
        },
      ];
      listHold.resolve();

      // The list that names the saved id only as removed has answered.
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-removed-disclosure")).toBeNull();

      // A new key of the same name is the only row with that name.
      state.removed = [];
      state.plainListGate = null;
      await user.click(await screen.findByTestId("secrets-add"));
      state.secrets = [
        makeSecret({
          secretId: SECRET_EXTRA_ID,
          name: "FRESH_KEY",
          versionId: VERSION_NEW_ID,
        }),
      ];
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "FRESH_KEY",
      );
      await environmentRow("FRESH_KEY");
      expect(
        screen
          .getAllByTestId("secret-environment-row")
          .filter(
            (entry) => entry.getAttribute("data-secret-name") === "FRESH_KEY",
          ),
      ).toHaveLength(1);
    });

    it("closes Add and draws nothing when the fresh read after the answer names the saved id neither live nor removed", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      createWithoutListing(harness, state, [SECRET_NEW_ID]);
      const reads = plainListReads(harness);

      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "GONE_KEY",
      );

      // The fresh read that names the saved id neither live nor removed.
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-removed-disclosure")).toBeNull();
      expect(screen.queryByTestId("secret-row-delivery-failed")).toBeNull();
    });
  });

  describe("how a write's answer ends the form, then the list reads once", () => {
    async function typeReplacement(
      user: UserEvent,
      row: HTMLElement,
    ): Promise<HTMLElement> {
      await openRowMenuAction(user, row, "secret-row-replace");
      const form = await within(row).findByTestId("secret-row-replace-form");
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_SECRET,
      );
      return form;
    }

    /** Add offering Replace for API_KEY, pinned and with its value retained. */
    async function chooseReplaceFromAdd(user: UserEvent): Promise<HTMLElement> {
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "API_KEY");
      await user.click(
        await within(editor).findByTestId("secret-editor-replace-instead"),
      );
      return editor;
    }

    it("closes a row's Replace on the accepted answer while the host's read of the change is held, then reads the list once", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);
      const hold = openGate();
      state.readNowGate = hold.promise;

      const form = await typeReplacement(user, row);
      await user.click(within(form).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(
          within(row).queryByTestId("secret-row-replace-panel"),
        ).toBeNull();
      });
      await waitFor(() => {
        expect(state.readNowReceived).toBe(1);
      });
      expect(plainListReads(harness)).toBe(reads);

      hold.resolve();
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("closes Add's Replace on the accepted answer while the host's read of the change is held, then reads the list once", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      const editor = await chooseReplaceFromAdd(user);
      await settled(harness);
      const reads = plainListReads(harness);
      const received = state.readNowReceived;
      const hold = openGate();
      state.readNowGate = hold.promise;

      await user.click(within(editor).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      await waitFor(() => {
        expect(state.readNowReceived).toBe(received + 1);
      });
      expect(plainListReads(harness)).toBe(reads);

      hold.resolve();
      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    /** What a write set going after it answered. */
    const followUps = (
      harness: TeamPageHarness,
      state: HarnessState,
    ): { lists: number; access: number; handovers: number } => ({
      lists: plainListReads(harness),
      access: accessReads(harness),
      handovers: state.readNowReceived,
    });

    it("keeps a row's Replace draft and starts no list read or handover when authn says the key was removed, then drops the row when the list does", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const before = followUps(harness, state);
      state.secrets = [];

      const form = await typeReplacement(user, row);
      await user.click(within(form).getByTestId("secret-editor-submit"));

      expect(
        (await within(form).findByTestId("secret-editor-problem")).textContent,
      ).toBe("This key was removed.");
      await settled(harness);
      expect(
        asInput(within(form).getByTestId("secret-editor-value")).value,
      ).toBe(TYPED_SECRET);
      expect(state.replaceBodies).toHaveLength(1);
      expect(followUps(harness, state)).toEqual(before);

      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
    });

    it("drops the row and its editor, and starts no follow-up, when the list drops the key before authn's refusal arrives", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const held = holdCall(harness, `PATCH ${BASE_PATH}/${SECRET_1_ID}`, 0);
      const form = await typeReplacement(user, row);

      await user.click(within(form).getByTestId("secret-editor-submit"));
      await held.reached;
      state.secrets = [];
      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      const afterList = followUps(harness, state);
      held.release();
      await settled(harness);

      expect(state.replaceBodies).toHaveLength(1);
      expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
      expect(followUps(harness, state)).toEqual(afterList);
    });

    it.each([
      { when: "after the page has drawn the list's move", gap: false },
      { when: "in the gap before the page draws the list's move", gap: true },
    ])(
      "sends Add's Replace for a key the list moved to removed $when, keeps the draft, and starts no follow-up",
      async ({ gap }) => {
        const user = userEvent.setup();
        servingComputer.serves = true;
        const { harness, state } = mountOne([]);
        await environmentRow("API_KEY");
        const editor = await chooseReplaceFromAdd(user);
        const save = within(editor).getByTestId("secret-editor-submit");
        expect(save.textContent).toBe("Save");
        await settled(harness);

        state.secrets = [];
        state.removed = [
          { id: SECRET_1_ID, name: "API_KEY", removal: DESTROYED_REMOVAL },
        ];
        let afterList = followUps(harness, state);
        if (gap) {
          await holdingNotifications(async () => {
            await pollList(harness);
            act(() => {
              fireEvent.click(save);
            });
          });
          // The list refresh and the access read it starts, drawn after the press.
          afterList = {
            ...afterList,
            lists: afterList.lists + 1,
            access: afterList.access + 1,
          };
        } else {
          await pollList(harness);
          await waitFor(() => {
            expect(
              screen.queryAllByTestId("secret-environment-row"),
            ).toHaveLength(0);
          });
          afterList = followUps(harness, state);
          expect(
            within(editor).getByTestId("secret-editor-submit").textContent,
          ).toBe("Save");
          await user.click(within(editor).getByTestId("secret-editor-submit"));
        }

        expect(
          (await within(editor).findByTestId("secret-editor-problem"))
            .textContent,
        ).toBe("This key was removed.");
        await settled(harness);
        expect(state.replaceBodies).toHaveLength(1);
        expect(state.createBodies).toHaveLength(1);
        expect(
          asInput(within(editor).getByTestId("secret-editor-value")).value,
        ).toBe(TYPED_SECRET);
        expect(followUps(harness, state)).toEqual(afterList);
      },
    );

    it("keeps a limits editor's draft and starts no follow-up when authn says the key was removed, then drops the row when the list does", async () => {
      const user = userEvent.setup();
      servingComputer.serves = true;
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await settled(harness);
      const before = followUps(harness, state);
      state.secrets = [];
      await editFirstPattern(user, panel, "b.example");

      await user.click(within(panel).getByTestId("secret-access-save"));

      expect(
        (await screen.findByTestId("secret-access-error")).textContent,
      ).toBe("This key was removed.");
      await settled(harness);
      expect(patternValues(panel)).toEqual(["b.example"]);
      expect(followUps(harness, state)).toEqual(before);

      await pollList(harness);
      await waitFor(() => {
        expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(
          0,
        );
      });
      expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    });

    it.each([
      {
        what: "a create answered name-taken",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CREATE_KEY, () =>
            authnAnswer(409, {
              code: "secret_name_taken",
              message: "Taken.",
              accessMode: "fixed",
            }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await user.click(await screen.findByTestId("secrets-add"));
          await saveNewKey(
            user,
            screen.getByTestId("secrets-inline-add"),
            "NEW_KEY",
          );
        },
      },
      {
        what: "a create refused",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CREATE_KEY, () =>
            authnAnswer(400, { code: "invalid", error: "Refused." }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await user.click(await screen.findByTestId("secrets-add"));
          await saveNewKey(
            user,
            screen.getByTestId("secrets-inline-add"),
            "NEW_KEY",
          );
        },
      },
      {
        what: "a Replace answered stale",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(`PATCH ${BASE_PATH}/${SECRET_1_ID}`, () =>
            authnAnswer(409, {
              code: "secret_version_stale",
              currentVersionId: VERSION_2_ID,
              changedBy: { kind: "dashboard" },
            }),
          );
        },
        open: () => Promise.resolve(),
        act: async (user: UserEvent) => {
          await openRowMenuAction(user, rowOf("API_KEY"), "secret-row-replace");
          const form = await within(rowOf("API_KEY")).findByTestId(
            "secret-row-replace-form",
          );
          await user.type(
            asInput(within(form).getByTestId("secret-editor-value")),
            TYPED_SECRET,
          );
          await user.click(within(form).getByTestId("secret-editor-submit"));
        },
      },
      {
        what: "a limits save refused",
        arrange: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(ACCESS_PUT_KEY(SECRET_1_ID), () =>
            authnAnswer(400, { code: "invalid", error: "Refused." }),
          );
        },
        open: async (user: UserEvent) => {
          await openLimitsEditor(user, rowOf("API_KEY"));
        },
        act: async (user: UserEvent) => {
          const panel = screen.getByTestId("secret-row-access-panel");
          await editFirstPattern(user, panel, "b.example");
          await user.click(within(panel).getByTestId("secret-access-save"));
        },
      },
    ])(
      "starts no list read, access read or handover after $what",
      async ({ arrange, open, act: perform }) => {
        const user = userEvent.setup();
        servingComputer.serves = true;
        const { harness, state } = mountOne(["a.example"]);
        await environmentRow("API_KEY");
        await settled(harness);
        arrange(harness);
        await open(user);
        await settled(harness);
        const before = followUps(harness, state);

        await perform(user);
        await waitFor(() => {
          expect(
            screen.queryAllByRole("alert").length +
              screen.queryAllByTestId("secret-editor-problem").length,
          ).toBeGreaterThan(0);
        });
        await settled(harness);

        expect(followUps(harness, state)).toEqual(before);
      },
    );

    it("refreshes the access read after a limits 409 conflict", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await settled(harness);
      const reads = accessReads(harness);
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      await editFirstPattern(user, panel, "b.example");

      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(accessReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(accessReads(harness)).toBe(reads + 1);
    });

    it("reads the list once after a limits save settles", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);

      await saveLimits(user, row, "b.example");

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("reads the list once after Remove settles", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(confirm);

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("reads the list once after Retry cleanup settles", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(retry);

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("adds no list read when the versions answer of an open removed row is destroyed", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        setup: (held) => {
          held.versionsRemoval = DESTROYED_REMOVAL;
        },
      });
      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      await settled(harness);
      const reads = plainListReads(harness);

      await user.click(
        within(disclosure).getByTestId("secrets-removed-toggle"),
      );

      await waitFor(() => {
        expect(screen.queryByTestId("removed-secret-row")).toBeNull();
      });
      await settled(harness);
      expect(plainListReads(harness)).toBe(reads);
    });
  });

  describe("where focus goes when the control that held it goes", () => {
    async function openRemove(
      user: UserEvent,
      row: HTMLElement,
    ): Promise<HTMLElement> {
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      return confirm;
    }

    it("parks focus on the Add form while Save is pending, and hands it back to the Value field after a refusal, when Enter in Value sends the create", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      harness.cloudResponses.set(CREATE_KEY, () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const held = holdCall(harness, CREATE_KEY, 0);
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-name")),
        "REFUSED_KEY",
      );
      await user.type(
        asInput(within(editor).getByTestId("secret-editor-value")),
        `${TYPED_SECRET}{Enter}`,
      );
      await held.reached;

      const save = within(editor).getByTestId("secret-editor-submit");
      expect(save).toHaveProperty("disabled", true);
      expect(save.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement?.hasAttribute("data-pending-focus")).toBe(
        true,
      );
      expect(editor.contains(document.activeElement)).toBe(true);

      held.release();
      await within(editor).findByTestId("secret-editor-problem");
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(editor).getByTestId("secret-editor-value"),
        );
      });
      expect(save).toHaveProperty("disabled", false);
    });

    async function openLimitsSaveHeldRefused(user: UserEvent): Promise<{
      readonly harness: TeamPageHarness;
      readonly row: HTMLElement;
      readonly panel: HTMLElement;
      readonly save: HTMLElement;
      readonly held: HeldCall;
    }> {
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      harness.cloudResponses.set(ACCESS_PUT_KEY(SECRET_1_ID), () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      const save = within(panel).getByTestId("secret-access-save");
      const held = holdCall(harness, ACCESS_PUT_KEY(SECRET_1_ID), 0);
      return { harness, row, panel, save, held };
    }

    it("parks focus on the Domain limits form while a Space-pressed Save is pending, and gives it back to an enabled Save after the refusal", async () => {
      const user = userEvent.setup();
      const { panel, save, held } = await openLimitsSaveHeldRefused(user);
      act(() => {
        save.focus();
      });

      await user.keyboard(" ");
      await held.reached;

      expect(save).toHaveProperty("disabled", true);
      expect(save.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(
        within(panel).getByTestId("secret-access-editor"),
      );
      held.release();
      await screen.findByTestId("secret-access-error");
      await waitFor(() => {
        expect(document.activeElement).toBe(save);
      });
      expect(save).toHaveProperty("disabled", false);
    });

    it("leaves focus where the person put it while a row Save is pending, and Save does not take it back after the refusal", async () => {
      const user = userEvent.setup();
      const { row, panel, save, held } = await openLimitsSaveHeldRefused(user);
      await user.click(save);
      await held.reached;
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByTestId("secret-access-editor"),
        );
      });
      const opener = within(row).getByTestId("secret-row-name");
      act(() => {
        opener.focus();
      });

      held.release();
      await screen.findByTestId("secret-access-error");
      await waitFor(() => {
        expect(save).toHaveProperty("disabled", false);
      });

      expect(document.activeElement).toBe(opener);
    });

    it("puts focus on the row's menu when a row Replace accepted while its form held the parked focus closes the panel", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-replace");
      const form = await within(row).findByTestId("secret-row-replace-form");
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_SECRET,
      );
      const held = holdCall(harness, `PATCH ${BASE_PATH}/${SECRET_1_ID}`, 0);

      await user.click(within(form).getByTestId("secret-editor-submit"));
      await held.reached;
      expect(document.activeElement).toBe(form);
      held.release();

      await waitFor(() => {
        expect(screen.queryByTestId("secret-row-replace-form")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(row).getByTestId("secret-row-menu"),
        );
      });
    });

    it("parks focus on the removed row's opener when Enter is held on Retry cleanup, keeps the row open, and gives focus back to an enabled Retry after a refused destroy that a fresh Enter repeats", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        setup: (held) => {
          held.destroyRefused = true;
        },
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      const opener = within(row).getByTestId("removed-secret-row-name");
      await user.click(opener);
      const retry = await within(row).findByTestId("removed-secret-retry");
      const hold = openGate();
      state.versionsGate = hold.promise;
      act(() => {
        retry.focus();
      });

      await user.keyboard("{Enter>3/}");

      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(opener);
      expect(within(row).getByTestId("removed-secret-retry")).toBe(retry);
      state.versionsGate = null;
      hold.resolve();
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", false);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(retry);
      });
      expect(within(row).getByTestId("removed-secret-retry")).toBe(retry);
      const sent = harness.paramsOf("environment.secrets.destroy").length;
      expect(sent).toBe(1);

      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toHaveLength(2);
      });
    });

    it("moves focus from the parked Remove panel to Close when the destroy answers that only an older value went", async () => {
      const user = userEvent.setup();
      const { state } = mountOne([]);
      const row = await environmentRow("API_KEY");
      const confirm = await openRemove(user, row);
      const gate = openGate();
      state.destroyGate = gate.promise;
      state.destroyedOlderOnly = true;

      await user.click(confirm);
      await waitFor(() => {
        expect(confirm).toHaveProperty("disabled", true);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByTestId("secret-inline-delete-panel"),
        );
      });
      gate.resolve();

      const close = await within(row).findByRole("button", { name: "Close" });
      expect(screen.queryByTestId("secret-remove-confirm")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(close);
      });
    });

    it("keeps focus on Save when a limits save is refused, which starts no refresh", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      harness.cloudResponses.set(ACCESS_PUT_KEY(SECRET_1_ID), () =>
        authnAnswer(400, { code: "invalid", error: "Refused." }),
      );
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      const save = within(panel).getByTestId("secret-access-save");

      await user.click(save);

      expect(
        (await screen.findByTestId("secret-access-error")).textContent,
      ).toBe("Refused.");
      await settled(harness);
      expect(document.activeElement).toBe(save);
    });

    it("moves focus to the panel's Cancel when a limits conflict leaves the new editor's fields disabled for the access refresh", async () => {
      const user = userEvent.setup();
      const { state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      const hold = openGate();
      state.accessGate = hold.promise;

      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(document.activeElement?.getAttribute("data-testid")).toBe(
          "secret-access-cancel",
        );
      });
      hold.resolve();
    });

    it("keeps focus on the row's menu through Cancel of its panel", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");

      const panel = await openLimitsEditor(user, row);
      await user.click(within(panel).getByTestId("secret-access-cancel"));

      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(row).getByTestId("secret-row-menu"),
        );
      });
    });

    it("puts focus on the row's menu when the delivery Retry turns into Applying, and the busy menu does not open", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        setup: (state) => {
          state.delivery = FAILED_DELIVERY;
        },
      });
      const row = await environmentRow("API_KEY");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
      const held = holdCall(harness, ACCESS_PUT_KEY(SECRET_1_ID), 0);

      await user.click(retry);
      await held.reached;

      const menu = within(row).getByTestId("secret-row-menu");
      expect(menu.getAttribute("aria-disabled")).toBe("true");
      await waitFor(() => {
        expect(document.activeElement).toBe(menu);
      });
      await user.click(menu);
      expect(screen.queryByRole("menu")).toBeNull();
      held.release();
    });

    it("puts focus on Add secret when Remove's Confirm goes with its key, and the other key stays", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "KEY_A" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "KEY_B",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      const confirm = await openRemove(user, await environmentRow("KEY_A"));

      await user.click(confirm);

      await waitFor(() => {
        expect(
          screen
            .getAllByTestId("secret-environment-row")
            .map((entry) => entry.getAttribute("data-secret-name")),
        ).toEqual(["KEY_B"]);
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("puts focus on the panel's first control, Add pattern, when the last domain pattern is removed", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);

      await user.click(
        within(panel).getByTestId("secret-access-pattern-remove"),
      );

      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(panel).getByTestId("secret-access-add-pattern"),
        );
      });
    });

    it("puts focus on the list when Add is cancelled while another row's panel is open", async () => {
      const user = userEvent.setup();
      mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await openLimitsEditor(user, row);

      await user.click(within(editor).getByTestId("secret-editor-cancel"));

      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-page"));
      });
    });

    it("parks focus on the removed row's opener while Retry cleanup is pending, with Retry natively disabled", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);

      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      expect(retry.hasAttribute("aria-disabled")).toBe(false);
      expect(document.activeElement).toBe(
        within(row).getByTestId("removed-secret-row-name"),
      );
      hold.resolve();
    });
  });

  describe("Add's one current result", () => {
    async function openAddFor(user: UserEvent): Promise<HTMLElement> {
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      return screen.getByTestId("secrets-inline-add");
    }

    it("lets Save go for a name the cached list holds, and the server's answer offers Replace", async () => {
      const user = userEvent.setup();
      const { state } = mountOne([]);
      const editor = await openAddFor(user);

      await typeNameAndValue(user, editor, "API_KEY");
      const save = within(editor).getByTestId("secret-editor-submit");
      expect(save.hasAttribute("disabled")).toBe(false);
      await user.click(save);

      await within(editor).findByTestId("secret-editor-replace-instead");
      expect(state.createBodies).toHaveLength(1);
    });

    it.each([
      {
        next: "a refusal",
        status: 400,
        body: { code: "invalid", error: "Refused." },
        words: "Refused.",
      },
      {
        next: "a fixed-name answer",
        status: 409,
        body: {
          code: "secret_name_taken",
          message: "Taken.",
          accessMode: "fixed",
        },
        words: secretNameTakenByRowMessage("API_KEY"),
      },
    ])(
      "drops an unchosen offer when the next submission gets $next",
      async ({ status, body, words }) => {
        const user = userEvent.setup();
        const { harness } = mountOne([]);
        const editor = await openAddFor(user);
        await saveNewKey(user, editor, "API_KEY");
        await within(editor).findByTestId("secret-editor-replace-instead");
        harness.cloudResponses.set(CREATE_KEY, () => authnAnswer(status, body));

        await user.click(within(editor).getByTestId("secret-editor-submit"));

        await waitFor(() => {
          expect(
            within(editor).getByTestId("secret-editor-problem").textContent,
          ).toContain(words);
        });
        expect(
          within(editor).queryByTestId("secret-editor-replace-instead"),
        ).toBeNull();
      },
    );

    it("takes the unchosen offer away at the press, so Replace its value cannot be chosen while the request is pending", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const editor = await openAddFor(user);
      await saveNewKey(user, editor, "API_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      const held = holdCall(harness, CREATE_KEY, 0);

      await user.click(within(editor).getByTestId("secret-editor-submit"));
      await held.reached;

      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
      held.release();
      await within(editor).findByTestId("secret-editor-replace-instead");
    });
  });

  describe("where focus goes while the list is read again", () => {
    it("puts focus on Add secret when the first create is accepted on an empty list and its read is held", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await settled(harness);
      const hold = openGate();
      state.plainListGate = hold.promise;

      await saveNewKey(user, editor, "FIRST_KEY");

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      hold.resolve();
      await environmentRow("FIRST_KEY");
    });

    it("keeps focus off the page body when a list Retry from the error state succeeds", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        setup: (held) => {
          held.plainListFailing = true;
        },
      });
      const retry = await within(
        await screen.findByTestId("secrets-page-error"),
      ).findByRole("button", { name: "Retry" });
      state.plainListFailing = false;

      await user.click(retry);

      await environmentRow("API_KEY");
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
      expect([
        screen.getByTestId("secrets-add"),
        screen.getByTestId("secrets-page"),
      ]).toContain(document.activeElement);
    });
  });

  describe("answers that arrive in the background", () => {
    let outside: HTMLInputElement | null = null;
    function focusOutside(): HTMLInputElement {
      const input = document.createElement("input");
      document.body.append(input);
      input.focus();
      outside = input;
      return input;
    }
    afterEach(() => {
      outside?.remove();
      outside = null;
    });

    it("redraws the limits editor from the server's limits on a 409 and leaves focus where it was", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountOne(["a.example"]);
      const row = await environmentRow("API_KEY");
      const panel = await openLimitsEditor(user, row);
      await editFirstPattern(user, panel, "b.example");
      state.nextStale = {
        code: "secret_access_stale",
        message: "Limits changed.",
        patterns: ["theirs.example"],
        accessRevision: 2,
      };
      const held = holdCall(harness, ACCESS_PUT_KEY(SECRET_1_ID), 0);
      await user.click(within(panel).getByTestId("secret-access-save"));
      await held.reached;
      const elsewhere = focusOutside();

      held.release();

      await waitFor(() => {
        expect(
          patternValues(screen.getByTestId("secret-row-access-panel")),
        ).toEqual(["theirs.example"]);
      });
      await settled(harness);
      expect(document.activeElement).toBe(elsewhere);
    });

    it("leaves focus on the page when a row's control was blurred on purpose and a refresh then removes that row", async () => {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "KEY_A" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "KEY_B",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      const menu = within(await environmentRow("KEY_A")).getByTestId(
        "secret-row-menu",
      );
      act(() => {
        menu.focus();
      });
      expect(document.activeElement).toBe(menu);
      act(() => {
        menu.blur();
      });
      expect(document.activeElement).toBe(document.body);
      await Promise.resolve();
      state.secrets = [makeSecret({ name: "KEY_B", secretId: SECRET_2_ID })];

      await pollList(harness);

      await waitFor(() => {
        expect(screen.queryByText("KEY_A")).toBeNull();
      });
      expect(document.activeElement).toBe(document.body);
    });

    it("moves focus on to Add secret when a refresh removes the row whose control still holds focus", async () => {
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [
          makeSecret({ name: "KEY_A" }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "KEY_B",
            versionId: VERSION_2_ID,
          }),
        ],
      });
      const menu = within(await environmentRow("KEY_A")).getByTestId(
        "secret-row-menu",
      );
      act(() => {
        menu.focus();
      });
      state.secrets = [makeSecret({ name: "KEY_B", secretId: SECRET_2_ID })];

      await pollList(harness);

      await waitFor(() => {
        expect(document.activeElement).toBe(screen.getByTestId("secrets-add"));
      });
    });

    it("opens Add without taking focus when a refresh empties the list", async () => {
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      const elsewhere = focusOutside();
      state.secrets = [];

      await pollList(harness);

      await screen.findByTestId("secrets-inline-add");
      expect(document.activeElement).toBe(elsewhere);
    });

    it("puts focus on the page when the header's Add secret goes because a refresh emptied the list", async () => {
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");
      screen.getByTestId("secrets-add").focus();
      state.secrets = [];

      await pollList(harness);

      await screen.findByTestId("secrets-inline-add");
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(document.activeElement).toBe(screen.getByTestId("secrets-page"));
    });

    it("mounts no editor, offer or focus move when rights return after a read-only spell", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "API_KEY");
      await within(editor).findByTestId("secret-editor-replace-instead");
      const elsewhere = focusOutside();

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);

      await waitFor(() => {
        expect(screen.getByTestId("secrets-add")).toBeTruthy();
      });
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      expect(screen.queryByTestId("secret-inline-editor")).toBeNull();
      expect(screen.queryByTestId("secret-editor-replace-instead")).toBeNull();
      expect(document.activeElement).toBe(elsewhere);
    });

    it("keeps a fresh Add form blank when an older create's name-taken answer lands after rights went and came back", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const held = holdCall(harness, CREATE_KEY, 0);
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "API_KEY",
      );
      await held.reached;

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);
      await user.click(await screen.findByTestId("secrets-add"));
      held.release();
      await settled(harness);

      const fresh = screen.getByTestId("secrets-inline-add");
      expect(
        within(fresh).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
      expect(within(fresh).queryByTestId("secret-editor-problem")).toBeNull();
      expect(
        asInput(within(fresh).getByTestId("secret-editor-name")).value,
      ).toBe("");
      expect(
        asInput(within(fresh).getByTestId("secret-editor-value")).value,
      ).toBe("");
    });

    it("keeps a fresh Add form open, and still reads the list, when an older create is accepted after rights went and came back", async () => {
      const user = userEvent.setup();
      const roleStore = createRoleStore();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await settled(harness);
      const reads = plainListReads(harness);
      await user.click(await screen.findByTestId("secrets-add"));
      const held = holdCall(harness, CREATE_KEY, 0);
      await saveNewKey(
        user,
        screen.getByTestId("secrets-inline-add"),
        "NEW_KEY",
      );
      await held.reached;

      setRoleUnknown(roleStore, true);
      await waitFor(() => {
        expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
      });
      setRoleUnknown(roleStore, false);
      await user.click(await screen.findByTestId("secrets-add"));
      held.release();

      await waitFor(() => {
        expect(plainListReads(harness)).toBe(reads + 1);
      });
      await settled(harness);
      await environmentRow("NEW_KEY");
      expect(screen.getByTestId("secrets-inline-add")).toBeTruthy();
      expect(plainListReads(harness)).toBe(reads + 1);
    });

    it("focuses the name field when Add secret is pressed", async () => {
      const user = userEvent.setup();
      mountOne([]);
      await environmentRow("API_KEY");

      await user.click(await screen.findByTestId("secrets-add"));

      await waitFor(() => {
        expect(document.activeElement).toBe(
          screen.getByTestId("secret-editor-name"),
        );
      });
    });

    it.each([
      { action: "secret-row-replace", control: "secret-editor-value" },
      {
        action: "secret-row-domain-limits",
        control: "secret-access-pattern-input",
      },
    ] as const)(
      "focuses the panel's control after the person chooses $action from the menu",
      async ({ action, control }) => {
        const user = userEvent.setup();
        mountOne(["a.example"]);
        const row = await environmentRow("API_KEY");

        await openRowMenuAction(user, row, action);

        await waitFor(() => {
          expect(document.activeElement?.getAttribute("data-testid")).toBe(
            control,
          );
        });
      },
    );
  });

  describe("a viewer whose server says environment keys are on", () => {
    const viewerSource = (): ConfigurationSource => teamSource("viewer");
    const VIEWER_ON = {
      environmentSecretsWrite: false,
      environmentSecretsEnabled: true,
      networkPolicy: null,
    } as const;
    const writes = (harness: TeamPageHarness) =>
      harness.cloudRequests.filter((request) => request.method !== "GET");

    it("draws the new list read-only, with the rows, the status line and the opened details an editor sees, and nothing to press that writes", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
      });
      expect((await expandedUsage(user, row)).textContent).toContain(
        "Only a.example",
      );
      expect(screen.getByTestId("secrets-removed-status").textContent).toBe(
        REMOVED_SECRETS_CLEANUP,
      );
      await user.click(screen.getByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await within(removed).findByTestId("removed-secret-row-opened");

      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(screen.queryByTestId("secret-row-delivery-retry")).toBeNull();
      expect(screen.queryByTestId("removed-secret-retry")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("says No secrets. on an empty list and mounts no editor", async () => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [],
        renderMode: "page",
      });

      expect((await screen.findByTestId("secrets-none")).textContent).toBe(
        "No secrets.",
      );
      // The new list's read-only page, not the names list: it says so, asks
      // for each key's access, and offers no Add.
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await waitFor(() => {
        expect(accessReads(harness)).toBeGreaterThan(0);
      });
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-inline-editor")).toBeNull();
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    it("sends no write when it presses every control it has", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [
          makeSecret({ name: "API_KEY", patterns: ["a.example"] }),
          makeSecret({
            secretId: SECRET_2_ID,
            name: "FIXED_KEY",
            versionId: VERSION_2_ID,
            accessMode: "fixed",
            accessRevision: 0,
            destinations: ["api.stripe.com"],
          }),
        ],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await environmentRow("API_KEY");
      await waitFor(() => {
        expect(rowOf("FIXED_KEY").getAttribute("data-secret-mode")).toBe(
          "fixed",
        );
      });

      expect(
        (await expandedUsage(user, rowOf("FIXED_KEY"))).textContent,
      ).toContain("api.stripe.com");
      for (const name of ["API_KEY", "FIXED_KEY"]) {
        await user.click(within(rowOf(name)).getByTestId("secret-row-name"));
        await user.click(within(rowOf(name)).getByTestId("secret-row-name"));
      }
      await user.click(screen.getByTestId("secrets-removed-toggle"));
      const removed = await screen.findByTestId("removed-secret-row");
      await user.click(within(removed).getByTestId("removed-secret-row-name"));
      await settled(harness);

      expect(writes(harness)).toEqual([]);
      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("sends no write when it presses the list's read Retry", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        setup: (held) => {
          held.plainListFailing = true;
        },
      });
      const retry = await within(
        await screen.findByTestId("secrets-page-error"),
      ).findByRole("button", { name: "Retry" });
      state.plainListFailing = false;

      await user.click(retry);

      await environmentRow("API_KEY");
      await settled(harness);
      expect(writes(harness)).toEqual([]);
    });

    const HIDDEN_KEYS = [
      makeSecret({ name: "API_KEY" }),
      makeSecret({
        secretId: SECRET_2_ID,
        name: "HARNESS_KEY",
        kind: "harness",
      }),
      makeSecret({
        secretId: SECRET_NEW_ID,
        name: "CONNECTOR_KEY",
        kind: "mcp_credential",
      }),
    ];

    it("lists neither a harness nor a connector key, before the capabilities answer and after", async () => {
      const gate = openGate();
      mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: HIDDEN_KEYS,
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });

      // The first render, with the capabilities still held.
      const names = await screen.findByRole("list", { name: "Secrets" });
      expect(within(names).getByText("API_KEY")).toBeTruthy();
      expect(screen.queryByText("HARNESS_KEY")).toBeNull();
      expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();

      gate.resolve();
      await environmentRow("API_KEY");
      expect(screen.queryByText("HARNESS_KEY")).toBeNull();
      expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();
    });

    it.each([
      {
        why: "an old server's answer",
        capabilities: { environmentSecretsWrite: false },
      },
      {
        why: "enabled false",
        capabilities: {
          environmentSecretsWrite: false,
          environmentSecretsEnabled: false,
        },
      },
    ])(
      "hides a harness and a connector key while the capabilities are held, and lists them once $why confirms the released form",
      async ({ capabilities }) => {
        const gate = openGate();
        const { harness } = mountSecretsPage({
          source: personalPoolSource(),
          capabilities,
          secrets: HIDDEN_KEYS,
          setup: (held) => {
            held.capabilitiesGate = gate.promise;
          },
        });

        const names = await screen.findByRole("list", { name: "Secrets" });
        expect(within(names).getByText("API_KEY")).toBeTruthy();
        expect(screen.queryByText("HARNESS_KEY")).toBeNull();
        expect(screen.queryByText("CONNECTOR_KEY")).toBeNull();

        gate.resolve();
        await waitFor(() => {
          expect(screen.getAllByTestId("secret-row")).toHaveLength(3);
        });
        await settled(harness);
        expect(screen.getByText("HARNESS_KEY")).toBeTruthy();
        expect(screen.getByText("CONNECTOR_KEY")).toBeTruthy();
      },
    );

    it("keeps a removed harness key's removed state while the capabilities are held", async () => {
      const gate = openGate();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          {
            id: SECRET_REMOVED_ID,
            name: "OLD_HARNESS_KEY",
            removal: removalFixture(false, ADDED_AT),
          },
        ],
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });

      expect(await screen.findByText("OLD_HARNESS_KEY")).toBeTruthy();
      gate.resolve();
    });

    it("reads a stale editor role as read-only when the server says write is off", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: teamSource("editor"),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      await user.click(within(row).getByTestId("secret-row-name"));
      await settled(harness);
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      expect(writes(harness)).toEqual([]);
    });

    it("stays read-only while the promoted viewer's second capabilities read is held, then draws Add and the menus on write true", async () => {
      const roleStore = createRoleStore();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
      });
      await environmentRow("API_KEY");
      await screen.findByTestId("secrets-read-only");
      await settled(harness);
      // The refusal as it stands before the promotion.
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      const asked = capabilityReads(harness);
      // The first capabilities read from here on is the promotion's.
      const held = holdCall(harness, CAPABILITIES_KEY, 0);

      setRole(roleStore, "editor");
      await held.reached;

      expect(capabilityReads(harness)).toBe(asked + 1);
      expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();

      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };
      held.release();

      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it("turns a writer's list read-only when the role becomes viewer", async () => {
      const roleStore = createRoleStore();
      mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
      });
      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();

      setRole(roleStore, "viewer");

      expect((await screen.findByTestId("secrets-read-only")).textContent).toBe(
        SECRETS_READ_ONLY_LABEL,
      );
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(
        within(rowOf("API_KEY")).queryByTestId("secret-row-menu"),
      ).toBeNull();
    });

    it("keeps a writer writable when a later capabilities refresh fails", async () => {
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      state.capabilitiesFailing = true;

      await refreshCapabilities(harness);
      await settled(harness);

      expect(screen.getByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it.each([
      { why: "an old server's answer", capabilities: {} },
      {
        why: "enabled false",
        capabilities: { environmentSecretsEnabled: false },
      },
    ])("keeps the names list for $why", async ({ capabilities }) => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: {
          environmentSecretsWrite: false,
          networkPolicy: null,
          ...capabilities,
        },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      await settled(harness);
      await drawn();
      expect(screen.getByRole("list", { name: "Secrets" })).toBeTruthy();
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
      expect(screen.queryByTestId("secrets-list")).toBeNull();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    it.each([
      {
        why: "a writer on a server that sends the field",
        capabilities: { environmentSecretsEnabled: true },
      },
      { why: "a writer on an old server", capabilities: {} },
    ])("keeps the editable list for $why", async ({ capabilities }) => {
      mountSecretsPage({
        source: personalPoolSource(),
        capabilities,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      const row = await environmentRow("API_KEY");
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(within(row).getByTestId("secret-row-menu")).toBeTruthy();
      expect(screen.queryByTestId("secrets-read-only")).toBeNull();
    });

    const REFUSES_VIEWER = {
      environmentSecretsWrite: false,
      environmentSecretsEnabled: true,
      networkPolicy: null,
    } as const;

    it("sends no destroy when Retry cleanup's versions read is still out as the capabilities refuse the viewer", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      state.capabilities = REFUSES_VIEWER;
      await refreshCapabilities(harness);
      await drawn();
      state.versionsGate = null;
      hold.resolve();
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
      expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
    });

    it("sends no destroy for a row's Remove pressed after the capabilities refused the viewer but before the page drew it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-remove");
      const confirm = await screen.findByTestId("secret-remove-confirm");
      await waitFor(() => {
        expect(confirm.hasAttribute("disabled")).toBe(false);
      });
      await settled(harness);
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(confirm);
        });
      });
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("sends no create for an Add Save pressed after the capabilities refused the viewer but before the page drew it", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      await environmentRow("API_KEY");
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      await typeNameAndValue(user, editor, "NEW_KEY");
      const save = within(editor).getByTestId("secret-editor-submit");
      await settled(harness);
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(save);
        });
      });
      await settled(harness);

      expect(state.createBodies).toEqual([]);
    });

    /** Answers that say nothing about this viewer: they refuse and allow no one. */
    const NEUTRAL_ANSWERS: ReadonlyArray<{
      readonly why: string;
      readonly answer: (harness: TeamPageHarness, state: HarnessState) => void;
    }> = [
      {
        why: "enabled false",
        answer: (_harness: TeamPageHarness, state: HarnessState) => {
          state.capabilities = {
            environmentSecretsWrite: false,
            environmentSecretsEnabled: false,
            networkPolicy: null,
          };
        },
      },
      {
        why: "an old server's answer",
        answer: (_harness: TeamPageHarness, state: HarnessState) => {
          state.capabilities = {
            environmentSecretsWrite: false,
            networkPolicy: null,
          };
        },
      },
      {
        why: "no capabilities route (404)",
        answer: (harness: TeamPageHarness) => {
          harness.cloudResponses.set(CAPABILITIES_KEY, () =>
            authnAnswer(404, { code: "not_found", error: "Not found" }),
          );
        },
      },
    ];

    it.each(NEUTRAL_ANSWERS)(
      "keeps an open Add form and its draft when the capabilities refresh to $why",
      async ({ answer }) => {
        const user = userEvent.setup();
        const { harness, state } = mountSecretsPage({
          source: teamSource("editor"),
          secrets: [makeSecret({ name: "API_KEY" })],
          renderMode: "page",
        });
        await environmentRow("API_KEY");
        await user.click(await screen.findByTestId("secrets-add"));
        const editor = screen.getByTestId("secrets-inline-add");
        await typeNameAndValue(user, editor, "DRAFT_KEY");
        answer(harness, state);

        await refreshedAndDrawn(harness);

        const kept = screen.getByTestId("secrets-inline-add");
        expect(kept).toBe(editor);
        expect(
          asInput(within(kept).getByTestId("secret-editor-name")).value,
        ).toBe("DRAFT_KEY");
        expect(
          asInput(within(kept).getByTestId("secret-editor-value")).value,
        ).toBe(TYPED_SECRET);
        expect(screen.queryByTestId("secrets-read-only")).toBeNull();
      },
    );

    it("sends one capabilities read when a viewer is promoted, through the real panel", async () => {
      const roleStore = createRoleStore();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        roleStore,
      });
      await environmentRow("API_KEY");
      await screen.findByTestId("secrets-read-only");
      await settled(harness);
      // The refusal as it stands before the promotion.
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      const asked = capabilityReads(harness);
      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };

      setRole(roleStore, "editor");
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(asked + 1);
      });
      await settled(harness);

      expect(capabilityReads(harness)).toBe(asked + 1);
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
    });

    it.each(NEUTRAL_ANSWERS)(
      "keeps a stale editor read-only when the capabilities refresh to $why after refusing the viewer",
      async ({ answer }) => {
        const { harness, state } = mountSecretsPage({
          source: teamSource("editor"),
          capabilities: REFUSES_VIEWER,
          secrets: [makeSecret({ name: "API_KEY" })],
          renderMode: "page",
        });
        await environmentRow("API_KEY");
        await screen.findByTestId("secrets-read-only");
        expect(screen.queryByTestId("secrets-add")).toBeNull();
        await settled(harness);
        answer(harness, state);

        await refreshedAndDrawn(harness);

        expect(screen.getByTestId("secrets-read-only")).toBeTruthy();
        expect(screen.queryByTestId("secrets-add")).toBeNull();
        expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      },
    );

    it("sends no destroy for a pending Retry cleanup across a refusal followed by a neutral answer", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [],
        removed: [
          {
            id: SECRET_2_ID,
            name: "OLD_KEY",
            removal: removalFixture(true, ADDED_AT),
          },
        ],
        renderMode: "page",
      });
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByTestId("removed-secret-retry");
      await settled(harness);
      const hold = openGate();
      state.versionsGate = hold.promise;

      await user.click(retry);
      await waitFor(() => {
        expect(retry).toHaveProperty("disabled", true);
      });
      state.capabilities = REFUSES_VIEWER;
      await refreshCapabilities(harness);
      await drawn();
      state.capabilities = {
        environmentSecretsWrite: false,
        environmentSecretsEnabled: false,
        networkPolicy: null,
      };
      await refreshCapabilities(harness);
      await drawn();
      state.versionsGate = null;
      hold.resolve();
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.destroy")).toEqual([]);
    });

    it("loses the released form's Add and edit controls when a later refresh denies the viewer", async () => {
      const { harness, state } = mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesFailing = true;
        },
      });
      expect(await screen.findByTestId("secret-row")).toBeTruthy();
      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(screen.getByTestId("secret-row-replace")).toBeTruthy();
      expect(screen.getByTestId("secret-row-remove")).toBeTruthy();
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await refreshedAndDrawn(harness);

      await waitFor(() => {
        expect(screen.queryByTestId("secrets-add")).toBeNull();
      });
      expect(screen.queryByTestId("secret-row-replace")).toBeNull();
      expect(screen.queryByTestId("secret-row-remove")).toBeNull();
    });

    /** A stale editor on the released form: the first capabilities read failed. */
    function mountReleasedStaleEditor() {
      return mountSecretsPage({
        source: teamSource("editor"),
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        setup: (held) => {
          held.capabilitiesFailing = true;
        },
      });
    }

    it("sends no replace for the released form's Replace pressed after an explicit denial was cached but before the page drew it", async () => {
      const { harness, state } = mountReleasedStaleEditor();
      fireEvent.click(await screen.findByTestId("secret-row-replace"));
      fireEvent.change(await screen.findByTestId("replace-secret-value"), {
        target: { value: TYPED_SECRET },
      });
      const confirm = await screen.findByTestId("replace-secret-confirm");
      await settled(harness);
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(confirm);
        });
      });
      await settled(harness);

      expect(state.replaceBodies).toEqual([]);
    });

    it("sends no verify for the released row's Verify pressed after an explicit denial was cached but before the page drew it", async () => {
      const { harness, state } = mountReleasedStaleEditor();
      await screen.findByTestId("secret-row");
      fireEvent.click(screen.getByRole("button", { name: "Details" }));
      const verify = await screen.findByTestId("secret-row-verify");
      await settled(harness);
      state.capabilitiesFailing = false;
      state.capabilities = REFUSES_VIEWER;

      await holdingNotifications(async () => {
        await refreshCapabilities(harness);
        act(() => {
          fireEvent.click(verify);
        });
      });
      await settled(harness);

      expect(harness.paramsOf("environment.secrets.verify")).toEqual([]);
    });

    it("removes the version its preview names when the list advances to v2 over a cached versions read that still shows v1 current", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountReleasedStaleEditor();
      await screen.findByTestId("secret-row");
      await settled(harness);
      state.secrets = [
        makeSecret({ name: "API_KEY", versionId: VERSION_2_ID }),
      ];
      await pollList(harness);
      await settled(harness);

      await user.click(screen.getByTestId("secret-row-remove"));
      const dialog = await screen.findByTestId("confirm-destructive-dialog");
      await waitFor(() => {
        expect(dialog.textContent).toContain("Version 1.");
      });
      await user.click(within(dialog).getByTestId("confirm-action"));

      await waitFor(() => {
        expect(harness.paramsOf("environment.secrets.destroy")).toEqual([
          {
            environmentId: ENV,
            secretId: SECRET_1_ID,
            versionId: VERSION_1_ID,
          },
        ]);
      });
    });

    it("sends no second capabilities read when a viewer is promoted and demoted again while the first is still held", async () => {
      const roleStore = createRoleStore();
      const gate = openGate();
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });

      setRole(roleStore, "editor");
      setRole(roleStore, "viewer");
      gate.resolve();

      expect(await screen.findByTestId("secrets-read-only")).toBeTruthy();
      await settled(harness);
      expect(capabilityReads(harness)).toBe(1);
    });

    it("sends one more capabilities read when a viewer is promoted while the first is still held, then draws the controls on write true", async () => {
      const roleStore = createRoleStore();
      const gate = openGate();
      const { harness, state } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
        roleStore,
        setup: (held) => {
          held.capabilitiesGate = gate.promise;
        },
      });
      await waitFor(() => {
        expect(capabilityReads(harness)).toBe(1);
      });
      // The first read is out and waits on the gate; the next one is held.
      const second = holdCall(harness, CAPABILITIES_KEY, 0);

      setRole(roleStore, "editor");
      gate.resolve();

      // The refusal as it stands the moment the first answer is drawn.
      expect(await screen.findByTestId("secrets-read-only")).toBeTruthy();
      expect(screen.queryByTestId("secrets-add")).toBeNull();
      expect(screen.queryByTestId("secret-row-menu")).toBeNull();
      await second.reached;
      expect(capabilityReads(harness)).toBe(2);

      state.capabilities = {
        environmentSecretsWrite: true,
        environmentSecretsEnabled: true,
        networkPolicy: { mode: "enforce", allow: [...EXAMPLE_NETWORK_ALLOW] },
      };
      second.release();

      expect(await screen.findByTestId("secrets-add")).toBeTruthy();
      expect(
        within(rowOf("API_KEY")).getByTestId("secret-row-menu"),
      ).toBeTruthy();
      await settled(harness);
      expect(capabilityReads(harness)).toBe(2);
    });

    it("asks for capabilities with include=enabled", async () => {
      const { harness } = mountSecretsPage({
        source: viewerSource(),
        capabilities: VIEWER_ON,
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });
      await environmentRow("API_KEY");

      const asked = harness.cloudRequests.filter(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname.endsWith("/capabilities"),
      );
      expect(asked.length).toBeGreaterThan(0);
      for (const request of asked) {
        expect(new URL(request.url).searchParams.get("include")).toBe(
          "enabled",
        );
      }
    });
  });
});
