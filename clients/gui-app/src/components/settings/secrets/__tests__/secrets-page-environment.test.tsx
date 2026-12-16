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

import { useState, type ReactNode } from "react";
import { onlineManager } from "@tanstack/react-query";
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
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  holdCall,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
} from "@/components/settings/secrets/__tests__/secret-row-test-support";
import { READ_BOUND_MS } from "@/hooks/environment/team/use-bounded-read";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { SECRETS } from "@/components/settings/panels/secrets.definitions";
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { SECRET_DUPLICATE_NAME_MESSAGE } from "@/lib/sandboxes/secret-value-editor-model";
import {
  SECRET_REPLACE_STALE,
  REMOVED_SECRETS_NOTE,
  SECRET_ACCESS_CONFLICT_MESSAGE,
  removedSecretsSummary,
  secretCreateUnconfirmedMessage,
  secretLimitsSavedNotice,
  secretNameTakenByRowMessage,
  secretNameTakenMessage,
  secretRemoveImpactLine,
  secretReplaceImpactLine,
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
const DELIVERY_FAILED_LINE =
  "Some running sandboxes didn't get this change yet.";

const EXAMPLE_NETWORK_ALLOW = [
  "api.weather.example",
  "other.example",
  "api.stripe.com",
] as const;

interface FixtureSecret {
  secretId: string;
  name: string;
  versionId: string;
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
  destroyCalls: Array<{ secretId: string; versionId: string }>;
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
    kind: "api_key",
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
    kind: "api_key" as const,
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

function mountSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SandboxSecretsCapabilitiesResponse>;
  readonly secrets: FixtureSecret[];
  readonly removed?: EnvironmentSecretsListResponseV12["removed"];
  readonly renderMode?: "panel" | "page";
  readonly capabilitiesFail?: boolean;
  /** Runs before the page renders, so a hold or a fault covers its first read. */
  readonly setup?: (state: HarnessState) => void;
  /** Runs after the harness is mounted and before the page renders. */
  readonly seed?: (harness: TeamPageHarness) => void;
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
    destroyCalls: [],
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
    "environment.secrets.versions": () => ({
      versions: [...state.versions],
      removal: null,
    }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
    "environment.secrets.destroy": (params) => {
      state.destroyCalls.push({
        secretId: params.secretId,
        versionId: params.versionId,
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

  harness.cloudResponses.set(CAPABILITIES_KEY, async () => {
    if (state.capabilitiesGate !== null) await state.capabilitiesGate;
    return state.capabilitiesFailing
      ? authnAnswer(500, { code: "unavailable", error: "Unavailable" })
      : authnAnswer(200, state.capabilities);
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
        {options.renderMode === "page" ? (
          <PageWithHeaderAction />
        ) : (
          <SecretsSettingsPanel />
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

function removalOf(failed: boolean) {
  return {
    outcome: "revoked" as const,
    revokedAt: ADDED_AT,
    destroyedAt: null,
    targets: [
      {
        target: "host" as const,
        hostId: "host-a",
        hostName: "dev-box",
        state: "requested" as const,
        at: ADDED_AT,
        failedAt: failed ? ADDED_AT : null,
      },
    ],
  };
}

describe("Secrets page where the environment takes keys by name", () => {
  it("names what the page is for in its subtitle", async () => {
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });
    expect(await screen.findByText(SECRETS.page.description)).toBeTruthy();
  });

  describe("which form the capabilities read selects", () => {
    async function expectReleasedPage(harness: TeamPageHarness): Promise<void> {
      const user = userEvent.setup();
      await screen.findByTestId("secret-row");
      await waitFor(() => {
        expect(
          harness.cloudRequests.some((request) =>
            request.url.endsWith("/capabilities"),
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
        secrets: [makeSecret({ name: "API_KEY", accessMode: "fixed" })],
      });
      await expectReleasedPage(harness);
    });

    it("keeps the released page when the capabilities read fails", async () => {
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        capabilitiesFail: true,
        secrets: [makeSecret({ name: "API_KEY", accessMode: "fixed" })],
      });
      await expectReleasedPage(harness);
    });
  });

  describe("adding a key", () => {
    it("shows the audience and allowed domains, and creates a key with no limit", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      expect(
        within(editor).getByTestId("secret-editor-audience").textContent,
      ).toContain(`All current and future sandboxes in ${ENV_LABEL}`);
      await user.click(
        within(
          within(editor).getByTestId("secret-view-allowed-domains"),
        ).getByText("View allowed domains"),
      );
      expect(
        within(editor).getByTestId("secret-allowed-domains-body").textContent,
      ).toContain("api.weather.example");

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

    it("shows only the name while a create is pending, then the saved notice", async () => {
      const user = userEvent.setup();
      const { harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const held = holdCall(harness, CREATE_KEY, 0);

      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "WEATHER_TOKEN");
      await held.reached;

      const provisional = await screen.findByTestId("secret-provisional-row");
      expect(provisional.textContent).toContain("WEATHER_TOKEN");
      expect(provisional.textContent).toContain("Applying");
      expect(document.body.textContent).not.toContain(TYPED_SECRET);

      held.release();
      expect(
        (await screen.findByTestId("secret-row-notice")).textContent,
      ).toContain(`WEATHER_TOKEN saved for all ${ENV_LABEL} sandboxes.`);
      expect(screen.queryByTestId("secret-provisional-row")).toBeNull();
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
    });

    it("previews a domain limit, syncs include-subdomains and shows it on the row", async () => {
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
      const preview = within(editor).getByTestId(
        "secret-access-pattern-preview",
      );
      const includeSubdomains = within(editor).getByTestId(
        "secret-access-include-subdomains",
      );
      await user.type(input, "api.example.com");
      expect(preview.textContent).toBe("Matches only api.example.com.");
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

    it("marks a create that reached only some running sandboxes", async () => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      state.delivery = FAILED_DELIVERY;

      const editor = await screen.findByTestId("secrets-inline-add");
      await saveNewKey(user, editor, "PARTIAL_KEY");
      expect(
        (await screen.findByTestId("secret-row-delivery-failed")).textContent,
      ).toContain(DELIVERY_FAILED_LINE);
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
      await waitFor(() => {
        expect(rowOf("WEATHER_TOKEN")).toBeTruthy();
      });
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
      expect(state.replaceBodies).toEqual([
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
        },
        {
          secretId: SECRET_1_ID,
          body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
        },
      ]);
    });

    it("sends a name a fixed key already holds to its own row, with no Replace", async () => {
      const user = userEvent.setup();
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "FIXED_KEY", accessMode: "fixed" })],
      });
      await user.click(await screen.findByTestId("secrets-add"));
      const editor = await submitCreate(user, "FIXED_KEY");

      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toContain(secretNameTakenByRowMessage("FIXED_KEY"));
      expect(
        within(editor).queryByTestId("secret-editor-replace-instead"),
      ).toBeNull();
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
    await screen.findByTestId("secret-row-notice");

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
      expect(
        within(row).getByTestId("secret-row-notice").textContent,
      ).toContain(secretLimitsSavedNotice(ENV_LABEL, ["b.example"]));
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
        within(panel).getByTestId("secret-access-empty-patterns"),
      ).toBeTruthy();
      expect(state.putBodies).toHaveLength(0);
      await user.click(within(panel).getByTestId("secret-access-save"));

      await waitFor(() => {
        expect(state.putBodies).toHaveLength(1);
      });
      expect(state.putBodies[0]?.body).toEqual({
        accessRevision: 1,
        destinationPatterns: [],
      });
      expect(
        (await within(row).findByTestId("secret-row-notice")).textContent,
      ).toContain("Domain limits removed.");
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
      ).toContain("Applying");
      held.release();
      await waitFor(() => {
        expect(
          within(row).getByTestId("secret-row-status").textContent,
        ).not.toContain("Applying");
      });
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

      it("clears the failed line when the retry reaches every sandbox", async () => {
        const user = userEvent.setup();
        const { state, row, retry } = await mountFailedDelivery(user);
        state.delivery = CLEAN_DELIVERY;

        await user.click(retry);
        await waitFor(() => {
          expect(
            within(row).queryByTestId("secret-row-delivery-failed"),
          ).toBeNull();
        });
      });
    });
  });

  describe("reading each key's mode", () => {
    it("shows the read-failure banner when the access read fails and Retry reads again", async () => {
      const user = userEvent.setup();
      const { harness } = mountOne([]);
      const failing = failCalls(harness, LIST_KEY, asksForAccess);

      const banner = await screen.findByTestId("secrets-page-error");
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

  it("removes a row's notice when another panel on it opens", async () => {
    const user = userEvent.setup();
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });
    const editor = await screen.findByTestId("secrets-inline-add");
    await saveNewKey(user, editor, "NOTED_KEY");
    await screen.findByTestId("secret-row-notice");
    const row = await environmentRow("NOTED_KEY");

    await openRowMenuAction(user, row, "secret-row-domain-limits");
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-notice")).toBeNull();
    });
  });

  describe("on a computer's own page where the environment is Personal", () => {
    it("names Personal, never this team, in the add, replace and remove lines", async () => {
      const user = userEvent.setup();
      useSettingsEnvironmentPickStore.setState({ pick: { kind: "personal" } });
      mountSecretsPage({
        source: { kind: "host" },
        secrets: [makeSecret({ name: "API_KEY" })],
        renderMode: "page",
      });

      await user.click(await screen.findByTestId("secrets-add"));
      const editor = screen.getByTestId("secrets-inline-add");
      expect(
        within(editor).getByTestId("secret-editor-audience").textContent,
      ).toContain("All current and future sandboxes in Personal");
      await user.click(within(editor).getByTestId("secret-editor-cancel"));

      const row = await environmentRow("API_KEY");
      await openRowMenuAction(user, row, "secret-row-replace");
      expect(document.body.textContent).toContain(
        secretReplaceImpactLine("Personal"),
      );
      await user.click(await screen.findByTestId("secret-editor-cancel"));

      await openRowMenuAction(
        user,
        await environmentRow("API_KEY"),
        "secret-row-remove",
      );
      expect(
        (await screen.findByTestId("secret-remove-impact")).textContent,
      ).toBe(secretRemoveImpactLine("Personal"));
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
    it("renders a fixed key as the released row, an environment key as the environment row and an uncovered key neutral", async () => {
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
      const released = await screen.findAllByTestId("secret-row");
      expect(released).toHaveLength(1);
      expect(released[0]?.textContent).toContain("FIXED_KEY");
      const neutral = rowOf("NEW_KEY");
      expect(neutral.getAttribute("data-secret-mode")).toBe("unknown");
      expect(
        within(neutral).getByTestId("secret-row-menu").hasAttribute("disabled"),
      ).toBe(true);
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
        within(row).getByTestId("secret-row-menu").hasAttribute("disabled"),
      ).toBe(true);
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });

    it("makes a key neutral again when a later answer lists it bare", async () => {
      const { harness, state } = mountOne([]);
      await environmentRow("API_KEY");

      state.bareAccessIds = [SECRET_1_ID];
      state.secrets = state.secrets.map((entry) => ({
        ...entry,
        updatedAt: entry.updatedAt + 1,
      }));
      await pollList(harness);

      await waitFor(() => {
        expect(rowOf("API_KEY").getAttribute("data-secret-mode")).toBe(
          "unknown",
        );
      });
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

    it("reads at once when a create answers, without waiting for the list", async () => {
      const user = userEvent.setup();
      const { harness, state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });
      const editor = await screen.findByTestId("secrets-inline-add");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(1);
        expect(harness.queryClient.isFetching()).toBe(0);
      });
      const listHold = openGate();
      state.plainListGate = listHold.promise;

      await saveNewKey(user, editor, "FRESH_KEY");
      await waitFor(() => {
        expect(accessReads(harness)).toBe(2);
      });
      listHold.resolve();

      expect(
        (await screen.findByTestId("secret-row-notice")).textContent,
      ).toContain(`FRESH_KEY saved for all ${ENV_LABEL} sandboxes.`);
      await environmentRow("FRESH_KEY");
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
    async function openDraftPanelFailedLineAndNotice(user: UserEvent): Promise<{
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
      expect(within(rows.rowA).getByTestId("secret-row-notice")).toBeTruthy();
      expect(screen.queryByTestId("secret-row")).toBeNull();
    }

    it("keeps a draft, a panel, a Failed line and the notice when a refresh answers false", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelFailedLineAndNotice(user);
      open.state.capabilities = {
        ...open.state.capabilities,
        environmentSecretsWrite: false,
      };

      await refreshCapabilities(open.harness);

      expectEverythingKept(open);
    });

    it("keeps them when a refresh fails", async () => {
      const user = userEvent.setup();
      const open = await openDraftPanelFailedLineAndNotice(user);
      open.state.capabilitiesFailing = true;

      await refreshCapabilities(open.harness);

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

    it("keeps a Retry shown before the choice working after it, on the same element", async () => {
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
      const shown = await screen.findByTestId("secrets-page-error");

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
      expect(screen.getByTestId("secrets-page-error")).toBe(shown);

      state.plainListFailing = false;
      const before = plainListReads(harness);
      await user.click(within(shown).getByRole("button", { name: "Retry" }));
      await waitFor(() => {
        expect(plainListReads(harness)).toBeGreaterThan(before);
      });
      await environmentRow("API_KEY");
      expect(state.secrets).toHaveLength(1);
    });

    it("chooses the released form when the capabilities and the list are both held past 15 seconds", async () => {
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

      await advance(READ_BOUND_MS);
      expect(screen.getByTestId("secrets-page-error")).toBeTruthy();

      // The list that was held is read again on Retry: a released form shows
      // its rows with Add, an environment form would show neutral rows.
      list.resolve();
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await advance(100);
      expect(screen.getByTestId("secret-row")).toBeTruthy();
      expect(screen.getByTestId("secrets-add")).toBeTruthy();

      caps.resolve();
      await advance(100);
      expect(screen.queryAllByTestId("secret-environment-row")).toHaveLength(0);
    });
  });

  describe("removed keys still being cleaned up", () => {
    it("says no action is needed while a host is deleting its copy, with no Retry", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          { id: SECRET_2_ID, name: "OLD_KEY", removal: removalOf(false) },
        ],
      });

      const disclosure = await screen.findByTestId(
        "secrets-removed-disclosure",
      );
      expect(disclosure.textContent).toContain(removedSecretsSummary(1));
      expect(disclosure.textContent).toContain(REMOVED_SECRETS_NOTE);
      const status = within(disclosure).getByTestId("secret-removal-status");
      expect(status.textContent).toContain(
        "waiting for dev-box to delete its copy · no action needed",
      );
      expect(
        within(status).queryByRole("button", { name: /Retry/ }),
      ).toBeNull();
    });

    it("offers Retry only once a host reports it couldn't delete its copy", async () => {
      mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
        removed: [
          { id: SECRET_2_ID, name: "OLD_KEY", removal: removalOf(true) },
        ],
      });

      const status = await screen.findByTestId("secret-removal-status");
      expect(status.textContent).toContain("dev-box couldn't delete its copy");
      expect(status.textContent).not.toContain("no action needed");
      expect(
        within(status).getByRole("button", { name: /Retry/ }),
      ).toBeTruthy();
    });
  });
});
