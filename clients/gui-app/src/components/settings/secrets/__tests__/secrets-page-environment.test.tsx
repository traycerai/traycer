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
import { SecretsSettingsPanel } from "@/components/settings/panels/secrets-settings-panel";
import {
  SecretInlineEditor,
  type ExistingSecretLookupEntry,
} from "@/components/settings/secrets/secret-inline-editor";
import {
  SECRET_DATABASE_URL_MESSAGE,
  SECRET_DUPLICATE_NAME_MESSAGE,
} from "@/lib/sandboxes/secret-value-editor-model";
import { SECRET_REPLACE_STALE } from "@/lib/sandboxes/secrets-page-copy";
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
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
const TYPED_SECRET = "sk_live_ENVIRONMENT_VALUE_8831=pad==";
const BASE_PATH = `/api/v3/environments/${ENV}/secrets`;
const LIST_KEY = `GET ${BASE_PATH}`;
const CREATE_KEY = `POST ${BASE_PATH}/values`;
const ACCESS_PUT_KEY = (secretId: string): string =>
  `PUT ${BASE_PATH}/${secretId}/access`;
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
  accessMode: "fixed" | "environment";
  accessRevision: number;
  patterns: string[];
  destinations: string[];
  updatedAt: number;
}

interface NameTakenAnswer {
  secretId: string;
  name: string;
  versionId: string;
  message: string;
}

interface StaleAnswer {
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
  nextNameTaken: NameTakenAnswer | null;
  nextStale: StaleAnswer | null;
  nextReplaceStale: boolean;
  nextAccessPutThrows: boolean;
  createBodies: SandboxSecretValueCreateRequest[];
  putBodies: Array<{ secretId: string; body: SandboxSecretAccessPutRequest }>;
  replaceBodies: Array<{
    secretId: string;
    body: { expectedVersionId: string; value: string };
  }>;
}

interface MountedPage {
  readonly state: HarnessState;
  readonly harness: TeamPageHarness;
}

/** A call a test holds open until it releases it. */
interface HeldCall {
  /** Settles once the held call has reached the server. */
  readonly reached: Promise<void>;
  readonly release: () => void;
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

function toAccessAnswer(secret: FixtureSecret) {
  return {
    secretId: secret.secretId,
    name: secret.name,
    versionId: secret.versionId,
    accessMode: "environment" as const,
    accessRevision: secret.accessRevision,
    editable: true,
    destinationPatterns: secret.patterns,
  };
}

function mountSecretsPage(options: {
  readonly source: ConfigurationSource;
  readonly capabilities?: Partial<SandboxSecretsCapabilitiesResponse>;
  readonly secrets: FixtureSecret[];
  readonly removed?: EnvironmentSecretsListResponseV12["removed"];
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
    nextNameTaken: null,
    nextStale: null,
    nextReplaceStale: false,
    nextAccessPutThrows: false,
    createBodies: [],
    putBodies: [],
    replaceBodies: [],
  };

  const harness = mountTeamPage(options.source, {
    "environment.status": () => environmentStatusFixture({ principal: null }),
    "environment.list": () => ({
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
      ],
    }),
    "environment.secrets.list": () => ({
      secrets: state.secrets.map(toHostSecret),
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

  harness.cloudResponses.set(`GET ${BASE_PATH}/capabilities`, () =>
    authnAnswer(200, state.capabilities),
  );

  harness.cloudResponses.set(LIST_KEY, (request) => {
    const includeAccess =
      new URL(request.url).searchParams.get("include") === "access";
    return authnAnswer(200, {
      secrets: state.secrets.map((secret) => toListRow(secret, includeAccess)),
      removed: state.removed,
    });
  });

  harness.cloudResponses.set(CREATE_KEY, (request) => {
    const body = sandboxSecretValueCreateRequestSchema.parse(request.body);
    state.createBodies.push(body);
    if (state.nextNameTaken !== null) {
      const taken = state.nextNameTaken;
      state.nextNameTaken = null;
      state.secrets = [
        ...state.secrets,
        makeSecret({
          secretId: taken.secretId,
          name: taken.name,
          versionId: taken.versionId,
        }),
      ];
      return authnAnswer(409, {
        code: "secret_name_taken",
        message: taken.message,
        secretId: taken.secretId,
        name: taken.name,
        versionId: taken.versionId,
        accessMode: "environment",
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
      name: created.name,
      versionId: created.versionId,
      accessRevision: created.accessRevision,
      destinationPatterns: created.patterns,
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
      if (state.nextStale !== null) {
        const stale = state.nextStale;
        state.nextStale = null;
        const current = {
          ...found,
          accessRevision: stale.accessRevision,
          patterns: stale.patterns,
        };
        state.secrets = state.secrets.map((entry) =>
          entry.secretId === id ? current : entry,
        );
        return authnAnswer(409, {
          code: "secret_access_stale",
          message: stale.message,
          access: toAccessAnswer(current),
        });
      }
      const updated = {
        ...found,
        accessRevision: found.accessRevision + 1,
        patterns: [...body.destinationPatterns],
      };
      state.secrets = state.secrets.map((entry) =>
        entry.secretId === id ? updated : entry,
      );
      return authnAnswer(200, {
        access: toAccessAnswer(updated),
        delivery: state.delivery,
      });
    });

    harness.cloudResponses.set(`PATCH ${BASE_PATH}/${id}`, (request) => {
      const body = replaceBodySchema.parse(request.body);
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
      const replaced =
        state.secrets.find((entry) => entry.secretId === id) ??
        makeSecret({ secretId: id, versionId: VERSION_2_ID });
      return authnAnswer(200, {
        secret: toListRow(replaced, false),
        rotation: {
          rotationId: "50000000-0000-4000-8000-000000000001",
          versionId: VERSION_2_ID,
        },
      });
    });
  }

  render(
    <RunnerHostContext.Provider value={dashboardRunnerHost()}>
      <SecretsSettingsPanel />
    </RunnerHostContext.Provider>,
    { wrapper: harness.Wrapper },
  );
  return { state, harness };
}

/** Holds the `callIndex`th (0-based) call of `key` until the test releases it. */
function holdCall(
  harness: TeamPageHarness,
  key: string,
  callIndex: number,
): HeldCall {
  const answer = harness.cloudResponses.get(key);
  if (answer === undefined) throw new Error(`No handler for ${key}`);
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markReached: () => void = () => undefined;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  let calls = 0;
  harness.cloudResponses.set(key, async (request) => {
    const index = calls;
    calls += 1;
    if (index === callIndex) {
      markReached();
      await gate;
    }
    return answer(request);
  });
  return { reached, release };
}

/** Answers `key` with a server failure until the returned switch is turned off. */
function failCalls(
  harness: TeamPageHarness,
  key: string,
): { stop: () => void } {
  const answer = harness.cloudResponses.get(key);
  if (answer === undefined) throw new Error(`No handler for ${key}`);
  let failing = true;
  harness.cloudResponses.set(key, (request) =>
    failing
      ? authnAnswer(500, { code: "unavailable", error: "Unavailable" })
      : answer(request),
  );
  return {
    stop: () => {
      failing = false;
    },
  };
}

function accessReads(harness: TeamPageHarness): number {
  return harness.cloudRequests.filter(
    (request) =>
      request.method === "GET" && request.url.includes("include=access"),
  ).length;
}

async function openRowMenuAction(
  user: UserEvent,
  row: HTMLElement,
  actionTestId:
    | "secret-row-replace"
    | "secret-row-domain-limits"
    | "secret-row-remove",
): Promise<void> {
  await user.click(within(row).getByTestId("secret-row-menu"));
  await user.click(await screen.findByTestId(actionTestId));
}

/** Opens Domain limits from the menu and waits for its access read to settle. */
async function openLimitsEditor(
  user: UserEvent,
  row: HTMLElement,
): Promise<HTMLElement> {
  await openRowMenuAction(user, row, "secret-row-domain-limits");
  const panel = await within(row).findByTestId("secret-row-access-panel");
  await waitFor(() => {
    expect(
      within(panel)
        .getByTestId("secret-access-add-pattern")
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return panel;
}

function patternValues(panel: HTMLElement): string[] {
  return within(panel)
    .getAllByTestId("secret-access-pattern-input")
    .map((input) => asInput(input).value);
}

async function saveNewKey(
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

describe("SecretInlineEditor standalone replacement and pagehide clearing", () => {
  it("switches to replace mode on duplicate and clears typed value on pagehide", async () => {
    const user = userEvent.setup();
    const onSwitchToReplace =
      vi.fn<(entry: ExistingSecretLookupEntry) => void>();
    const existingEntry: ExistingSecretLookupEntry = {
      secretId: SECRET_1_ID,
      name: "STRIPE_KEY",
      currentVersionId: VERSION_1_ID,
    };

    render(
      <SecretInlineEditor
        mode={{ kind: "add" }}
        configurationName={ENV_LABEL}
        networkPolicy={null}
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

    const valueInput = asInput(screen.getByTestId("secret-editor-value"));
    await user.type(screen.getByTestId("secret-editor-name"), "STRIPE_KEY");
    await user.type(valueInput, "secret-123");
    await user.click(screen.getByTestId("secret-editor-reveal"));
    expect(valueInput.type).toBe("text");

    await user.click(screen.getByTestId("secret-editor-submit"));
    expect(screen.getByTestId("secret-editor-problem").textContent).toContain(
      SECRET_DUPLICATE_NAME_MESSAGE,
    );
    await user.click(screen.getByTestId("secret-editor-replace-instead"));
    expect(onSwitchToReplace).toHaveBeenCalledWith(existingEntry);

    fireEvent(window, new Event("pagehide"));
    expect(valueInput.value).toBe("");
    expect(valueInput.type).toBe("password");
  });
});

describe("Environment secrets revision", () => {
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
    const body = within(editor).getByTestId("secret-allowed-domains-body");
    expect(body.textContent).toContain("api.weather.example");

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

  it("uses Clear on an empty page without closing the inline editor", async () => {
    const user = userEvent.setup();
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });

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
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "EXISTING_KEY" })],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const editor = screen.getByTestId("secrets-inline-add");
    expect(within(editor).getByTestId("secret-editor-cancel").textContent).toBe(
      "Cancel",
    );
    await user.click(within(editor).getByTestId("secret-editor-cancel"));
    expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
  });

  it("previews a domain limit on add, syncs include-subdomains and shows it on the row", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(within(editor).getByTestId("secret-editor-limit-domains"));
    const input = asInput(
      within(editor).getByTestId("secret-access-pattern-input"),
    );
    const preview = within(editor).getByTestId("secret-access-pattern-preview");
    const includeSubdomains = within(editor).getByTestId(
      "secret-access-include-subdomains",
    );
    await user.type(input, "api.example.com");
    expect(includeSubdomains.getAttribute("aria-checked")).toBe("false");
    expect(preview.textContent).toBe("Matches only api.example.com.");
    await user.click(includeSubdomains);
    expect(input.value).toBe("*.api.example.com");
    expect(preview.textContent).toBe(
      "Matches api.example.com and all its subdomains.",
    );

    await saveNewKey(user, editor, "LIMITED_KEY");
    const row = await screen.findByTestId("secret-environment-row");
    expect(state.createBodies[0]?.destinationPatterns).toEqual([
      "*.api.example.com",
    ]);
    expect((await expandedUsage(user, row)).textContent).toBe(
      `All sandboxes in ${ENV_LABEL} · Only api.example.com and its subdomains`,
    );
  });

  it("Remove limits drops the engaged pattern and creates without a limit", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(within(editor).getByTestId("secret-editor-limit-domains"));
    await user.type(
      asInput(within(editor).getByTestId("secret-access-pattern-input")),
      "api.example.com",
    );
    await user.click(within(editor).getByTestId("secret-editor-remove-limits"));
    expect(
      within(editor).queryByTestId("secret-access-pattern-input"),
    ).toBeNull();

    await saveNewKey(user, editor, "NO_LIMIT_KEY");
    await screen.findByTestId("secret-environment-row");
    expect(state.createBodies[0]?.destinationPatterns).toEqual([]);
  });

  it.each([
    ["an empty pattern row", ""],
    ["an invalid pattern", "*"],
  ])(
    "blocks the save and names the domain patterns for %s",
    async (_title, typed) => {
      const user = userEvent.setup();
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [],
      });

      const editor = await screen.findByTestId("secrets-inline-add");
      await user.click(
        within(editor).getByTestId("secret-editor-limit-domains"),
      );
      if (typed.length > 0) {
        await user.type(
          asInput(within(editor).getByTestId("secret-access-pattern-input")),
          typed,
        );
      }
      await saveNewKey(user, editor, "BLOCKED_KEY");

      expect(state.createBodies).toHaveLength(0);
      expect(
        (await within(editor).findByTestId("secret-editor-problem"))
          .textContent,
      ).toMatch(/domain patterns/i);
    },
  );

  it("shows policy unavailable instead of unrestricted when network policy is missing", async () => {
    const user = userEvent.setup();
    mountSecretsPage({
      source: personalPoolSource(),
      capabilities: { networkPolicy: null },
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(
      within(
        within(editor).getByTestId("secret-view-allowed-domains"),
      ).getByText("View allowed domains"),
    );
    expect(
      within(editor).getByTestId("secret-allowed-domains-unavailable")
        .textContent,
    ).toBe("This environment's network policy is unavailable right now.");
  });

  it.each([
    {
      title: "warn mode with examples",
      mode: "warn" as const,
      allow: ["api.weather.example"],
    },
    { title: "warn mode with no entries", mode: "warn" as const, allow: [] },
    {
      title: "enforce mode with entries",
      mode: "enforce" as const,
      allow: ["api.stripe.com"],
    },
    {
      title: "enforce mode with no entries",
      mode: "enforce" as const,
      allow: [],
    },
  ])("describes the network policy for $title", async (policy) => {
    const user = userEvent.setup();
    mountSecretsPage({
      source: personalPoolSource(),
      capabilities: {
        networkPolicy: { mode: policy.mode, allow: policy.allow },
      },
      secrets: [],
    });

    const editor = await screen.findByTestId("secrets-inline-add");
    await user.click(
      within(
        within(editor).getByTestId("secret-view-allowed-domains"),
      ).getByText("View allowed domains"),
    );
    const text = within(editor).getByTestId(
      "secret-allowed-domains-body",
    ).textContent;
    for (const entry of policy.allow) expect(text).toContain(entry);
    if (policy.allow.length === 0) {
      expect(text).toContain("no published permitted destinations");
    }
    expect(text).toContain(
      policy.mode === "warn" ? "Warn mode" : "Enforce mode",
    );
    if (policy.mode === "warn") expect(text).toMatch(/not exhaustive/i);
    else expect(text).not.toMatch(/not exhaustive/i);
  });

  it("offers the database connections intake for a database URL", async () => {
    const user = userEvent.setup();
    mountSecretsPage({ source: personalPoolSource(), secrets: [] });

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
  });

  it("offers Replace when the name is taken and pins the taken version across a stale answer", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "EXISTING_KEY" })],
    });

    await user.click(await screen.findByTestId("secrets-add"));
    const editor = await screen.findByTestId("secrets-inline-add");
    state.nextNameTaken = {
      secretId: SECRET_2_ID,
      name: "RACE_KEY",
      versionId: VERSION_1_ID,
      message: "RACE_KEY already exists on the server.",
    };
    await saveNewKey(user, editor, "RACE_KEY");
    expect(
      (await within(editor).findByTestId("secret-editor-problem")).textContent,
    ).toContain("RACE_KEY already exists on the server.");
    await user.click(
      within(editor).getByTestId("secret-editor-replace-instead"),
    );

    state.nextReplaceStale = true;
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    expect(
      (await within(editor).findByTestId("secret-editor-problem")).textContent,
    ).toBe(SECRET_REPLACE_STALE);
    await user.click(within(editor).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-inline-add")).toBeNull();
    });

    expect(state.createBodies).toHaveLength(1);
    expect(state.replaceBodies).toEqual([
      {
        secretId: SECRET_2_ID,
        body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
      },
      {
        secretId: SECRET_2_ID,
        body: { expectedVersionId: VERSION_1_ID, value: TYPED_SECRET },
      },
    ]);
    expect(
      (await screen.findByTestId("secret-row-notice")).textContent,
    ).toContain(`RACE_KEY updated for all ${ENV_LABEL} sandboxes.`);
  });

  it("tells a replace that every sandbox uses the new value and keeps its limits", async () => {
    const user = userEvent.setup();
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });

    const row = await screen.findByTestId("secret-environment-row");
    await openRowMenuAction(user, row, "secret-row-replace");
    expect(
      (await within(row).findByTestId("secret-editor-replace-warning"))
        .textContent,
    ).toBe(
      `All ${ENV_LABEL} sandboxes will use the new value. Domain limits stay the same.`,
    );
  });

  it("tells a remove that every sandbox loses access", async () => {
    const user = userEvent.setup();
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });

    const row = await screen.findByTestId("secret-environment-row");
    await openRowMenuAction(user, row, "secret-row-remove");
    expect(
      (await within(row).findByTestId("secret-remove-impact")).textContent,
    ).toBe(
      `All sandboxes in ${ENV_LABEL} will lose access. This can’t be undone here.`,
    );
  });

  it("opens Domain limits, saves a pattern and reports it on the row", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });

    const row = await screen.findByTestId("secret-environment-row");
    await saveLimits(user, row, "api.weather.example");

    expect(state.putBodies).toEqual([
      {
        secretId: SECRET_1_ID,
        body: {
          versionId: VERSION_1_ID,
          accessRevision: 1,
          destinationPatterns: ["api.weather.example"],
        },
      },
    ]);
    expect(
      (await within(row).findByTestId("secret-row-notice")).textContent,
    ).toContain(`Domain limits updated for all ${ENV_LABEL} sandboxes.`);
    await user.click(within(row).getByTestId("secret-row-name"));
    await waitFor(() => {
      expect(within(row).getByTestId("secret-row-usage").textContent).toBe(
        `All sandboxes in ${ENV_LABEL} · Only api.weather.example`,
      );
    });
  });

  it("saves an empty limit list after the last pattern is removed", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeSecret({ name: "API_KEY", patterns: ["api.weather.example"] }),
      ],
    });

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await user.click(within(panel).getByTestId("secret-access-pattern-remove"));
    expect(
      within(panel).getByTestId("secret-access-empty-patterns").textContent,
    ).toContain(`any domain ${ENV_LABEL} allows receive this key`);
    await user.click(within(panel).getByTestId("secret-access-save"));

    expect(
      (await within(row).findByTestId("secret-row-notice")).textContent,
    ).toContain(
      `Domain limits removed. Any domain ${ENV_LABEL} allows can receive this key.`,
    );
    expect(state.putBodies[0]?.body.destinationPatterns).toEqual([]);
  });

  it("keeps independent pattern rows after removing one limit and adding another", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeSecret({ name: "API_KEY", patterns: ["api.weather.example"] }),
      ],
    });

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await user.click(within(panel).getByTestId("secret-access-add-pattern"));
    const inputsAfterAdd = within(panel).getAllByTestId(
      "secret-access-pattern-input",
    );
    expect(inputsAfterAdd).toHaveLength(2);
    await user.type(asInput(inputsAfterAdd[1]), "cdn.example.com");

    await user.click(
      within(panel).getAllByTestId("secret-access-pattern-remove")[0],
    );
    await user.click(within(panel).getByTestId("secret-access-add-pattern"));
    expect(patternValues(panel)).toEqual(["cdn.example.com", ""]);
    await user.type(
      asInput(within(panel).getAllByTestId("secret-access-pattern-input")[1]),
      "other.example",
    );

    await user.click(within(panel).getByTestId("secret-access-save"));
    await waitFor(() => {
      expect(state.putBodies).toHaveLength(1);
    });
    expect(state.putBodies[0]?.body.destinationPatterns).toEqual([
      "cdn.example.com",
      "other.example",
    ]);
  });

  it("cancels domain limit edits without a save or a change to the row", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeSecret({ name: "API_KEY", patterns: ["api.weather.example"] }),
      ],
    });

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await user.type(
      asInput(within(panel).getByTestId("secret-access-pattern-input")),
      "other.example",
    );
    await user.click(within(panel).getByTestId("secret-access-cancel"));

    expect(state.putBodies).toHaveLength(0);
    expect((await expandedUsage(user, row)).textContent).toBe(
      `All sandboxes in ${ENV_LABEL} · Only api.weather.example`,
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
    await saveNewKey(user, editor, "WEATHER_TOKEN");

    const failed = await screen.findByTestId("secret-row-delivery-failed");
    expect(failed.textContent).toContain(
      "Some running sandboxes didn't get this change yet.",
    );
    expect(
      within(failed).getByTestId("secret-row-delivery-retry"),
    ).toBeTruthy();
  });

  it("marks a limits save that reached only some running sandboxes", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
    });
    state.delivery = FAILED_DELIVERY;

    const row = await screen.findByTestId("secret-environment-row");
    await saveLimits(user, row, "b.example");

    expect(
      (await within(row).findByTestId("secret-row-delivery-failed"))
        .textContent,
    ).toContain("Some running sandboxes didn't get this change yet.");
  });

  describe("retrying a failed delivery", () => {
    async function mountFailedDelivery(user: UserEvent): Promise<{
      readonly state: HarnessState;
      readonly row: HTMLElement;
      readonly retry: HTMLElement;
    }> {
      const { state } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
      });
      state.delivery = FAILED_DELIVERY;
      const row = await screen.findByTestId("secret-environment-row");
      await saveLimits(user, row, "b.example");
      const retry = await within(row).findByTestId("secret-row-delivery-retry");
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
      expect(state.putBodies[0]?.body.accessRevision).toBe(1);
      expect(state.putBodies[1]?.body).toEqual({
        versionId: VERSION_1_ID,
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

  it("keeps the editor open and marks nothing when the limits save throws", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
    });

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await editFirstPattern(user, panel, "b.example");
    state.nextAccessPutThrows = true;
    await user.click(within(panel).getByTestId("secret-access-save"));

    expect(
      (await within(panel).findByTestId("secret-access-error")).textContent,
    ).toBe("Couldn't save domain limits.");
    expect(within(row).queryByTestId("secret-row-delivery-failed")).toBeNull();
    expect(state.putBodies).toHaveLength(0);
  });

  it("shows Applying on the row while its limits save is pending", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
    });
    const held = holdCall(harness, ACCESS_PUT_KEY(SECRET_1_ID), 0);

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await editFirstPattern(user, panel, "b.example");
    await user.click(within(panel).getByTestId("secret-access-save"));
    await held.reached;
    await waitFor(() => {
      expect(
        within(row).getByTestId("secret-row-status").textContent,
      ).toContain("Applying");
    });

    held.release();
    await within(row).findByTestId("secret-row-notice");
    expect(within(row).getByTestId("secret-row-status").textContent).toBe("");
  });

  it("shows only the name and disables Domain limits until the access read answers", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY", patterns: ["a.example"] })],
    });
    const held = holdCall(harness, LIST_KEY, 0);

    const row = await screen.findByTestId("secret-environment-row");
    await held.reached;
    await user.click(within(row).getByTestId("secret-row-menu"));
    expect(
      (await screen.findByTestId("secret-row-domain-limits")).getAttribute(
        "aria-disabled",
      ),
    ).toBe("true");
    await user.keyboard("{Escape}");
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).queryByTestId("secret-row-usage")).toBeNull();

    held.release();
    await within(row).findByTestId("secret-row-usage");
  });

  it("shows the read-failure banner when the access read fails and Retry reads again", async () => {
    const user = userEvent.setup();
    const { harness } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY" })],
    });
    const failing = failCalls(harness, LIST_KEY);

    const banner = await screen.findByTestId("secrets-page-error");
    const readsBefore = accessReads(harness);
    failing.stop();
    await user.click(within(banner).getByRole("button", { name: "Retry" }));

    await waitFor(() => {
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
    });
    expect(accessReads(harness)).toBeGreaterThan(readsBefore);
    const row = screen.getByTestId("secret-environment-row");
    await within(row).findByTestId("secret-row-menu");
    expect((await expandedUsage(user, row)).textContent).toContain(ENV_LABEL);
  });

  it("keeps the released row, Details and Verify for a fixed key beside an environment key", async () => {
    mountSecretsPage({
      source: personalPoolSource(),
      secrets: [
        makeSecret({
          secretId: SECRET_1_ID,
          name: "STRIPE_KEY",
          accessMode: "fixed",
          destinations: ["api.stripe.com"],
        }),
        makeSecret({ secretId: SECRET_2_ID, name: "API_KEY" }),
      ],
    });

    const fixedRow = await screen.findByTestId("secret-row");
    expect(fixedRow.textContent).toContain("STRIPE_KEY");
    fireEvent.click(within(fixedRow).getByRole("button", { name: "Details" }));
    const controls = await screen.findByTestId("secret-details-controls");
    expect(within(controls).getByTestId("secret-row-verify")).toBeTruthy();

    const environmentRow = screen.getByTestId("secret-environment-row");
    expect(environmentRow.getAttribute("data-secret-name")).toBe("API_KEY");
    expect(within(environmentRow).getByTestId("secret-row-menu")).toBeTruthy();
  });

  it.each(["the menu", "the expanded row"])(
    "reads the limits again when opened from %s and drafts from the new answer",
    async (opener) => {
      const user = userEvent.setup();
      const { state, harness } = mountSecretsPage({
        source: personalPoolSource(),
        secrets: [makeSecret({ name: "API_KEY", patterns: ["first.example"] })],
      });
      const held = holdCall(harness, LIST_KEY, 1);

      const row = await screen.findByTestId("secret-environment-row");
      await expandedUsage(user, row);
      expect(accessReads(harness)).toBe(1);
      if (opener === "the menu") {
        await openRowMenuAction(user, row, "secret-row-domain-limits");
      } else {
        await user.click(
          within(row).getByTestId("secret-row-expanded-domain-limits"),
        );
      }
      await held.reached;
      const panel = await within(row).findByTestId("secret-row-access-panel");
      expect(accessReads(harness)).toBe(2);
      expect(
        asInput(within(panel).getByTestId("secret-access-pattern-input"))
          .disabled,
      ).toBe(true);
      expect(
        within(panel)
          .getByTestId("secret-access-save")
          .hasAttribute("disabled"),
      ).toBe(true);

      state.secrets = [
        makeSecret({
          name: "API_KEY",
          patterns: ["second.example"],
          accessRevision: 2,
        }),
      ];
      held.release();
      await waitFor(() => {
        expect(patternValues(panel)).toEqual(["second.example"]);
      });
      await waitFor(() => {
        expect(
          asInput(within(panel).getByTestId("secret-access-pattern-input"))
            .disabled,
        ).toBe(false);
      });
    },
  );

  it("shows the server's message on a stale save and redrafts from the new limits", async () => {
    const user = userEvent.setup();
    const { state } = mountSecretsPage({
      source: personalPoolSource(),
      secrets: [makeSecret({ name: "API_KEY", patterns: ["old.example"] })],
    });

    const row = await screen.findByTestId("secret-environment-row");
    const panel = await openLimitsEditor(user, row);
    await editFirstPattern(user, panel, "mine.example");
    state.nextStale = {
      message: "Changed somewhere else just now.",
      patterns: ["theirs.example"],
      accessRevision: 2,
    };
    await user.click(within(panel).getByTestId("secret-access-save"));

    expect(
      (await within(panel).findByTestId("secret-access-error")).textContent,
    ).toBe("Changed somewhere else just now.");
    await waitFor(() => {
      expect(patternValues(panel)).toEqual(["theirs.example"]);
    });
    expect(state.putBodies[0]?.body.accessRevision).toBe(1);
    expect(within(row).queryByTestId("secret-row-delivery-failed")).toBeNull();
  });
});
