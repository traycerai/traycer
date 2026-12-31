const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));

// The page names its environment through the surface's client and the viewer;
// its secrets are read and written through the sign-in's own calls.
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

// The computers holding a copy are covered by `secret-remove-preview-computers`;
// here Remove's preview is read with none.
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

import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsCreateRequest,
  EnvironmentSecretsCreateResponse,
  EnvironmentSecretsVerifyRequest,
  SecretVerifyResult,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import { dashboardRunnerHost } from "@/components/settings/host-scope/__tests__/host-access-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import {
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  authnAnswer,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { SecretsPage } from "@/components/settings/secrets/secrets-page";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import type { HostRpcRegistry } from "@/lib/host";
import { SECRETS_EMPTY_TEXT } from "@/lib/sandboxes/secrets-page-copy";
import { RunnerHostContext } from "@/providers/runner-host-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_CREATE_FIELDS,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";

const HOST_ID = "host-secrets";
const TYPED_VALUE = "sk_live_TYPED_VALUE_9f3a7c";
const PERSONAL_ENV = "env-personal";
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);

/** The day and month a row names, as the page formats them. */
function dayMonth(at: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
  }).format(at);
}

interface SecretsHostState {
  secrets: EnvironmentSecretV12[];
  /** What `environment.secrets.versions` answers for any secret. */
  versions: SecretVersion[];
  /** The list read rejects with this. */
  listError: Error | null;
  /** The list read waits for this to settle before it answers. */
  listHold: Promise<void> | null;
  /** `environment.list` rejects with this. */
  environmentsError: Error | null;
  verifyAnswer: SecretVerifyResult;
  createAnswer: EnvironmentSecretsCreateResponse;
  createRefusal: string | null;
  /** The create waits for this to settle before it answers. */
  createHold: Promise<void> | null;
}

interface SecretsHost {
  readonly state: SecretsHostState;
  readonly client: HostClient<HostRpcRegistry>;
  readonly harness: TeamPageHarness;
  readonly reads: { list: number };
  readonly verifyRequests: EnvironmentSecretsVerifyRequest[];
  readonly createRequests: EnvironmentSecretsCreateRequest[];
}

function secretFixture(
  overrides: Partial<EnvironmentSecretV12>,
): EnvironmentSecretV12 {
  return {
    ...RETIRED_SECRET_ROW_FIELDS,
    providerVariables: [...RETIRED_PROVIDER_VARIABLES],
    secretId: "sec-1",
    name: "STRIPE_KEY",
    kind: "api_key",
    protocol: "https",
    destinations: ["api.stripe.com"],
    currentVersionId: "ver-1",
    revoked: false,
    updatedAt: 1,
    variables: [],
    ...overrides,
  };
}

function mountSecretsHost(
  overrides: Partial<SecretsHostState>,
  source: ConfigurationSource,
): SecretsHost {
  const state: SecretsHostState = {
    secrets: [],
    versions: [
      {
        versionId: "ver-1",
        ordinal: 1,
        createdAt: ADDED_AT,
        supersededAt: null,
        destroyedAt: null,
        current: true,
        rotationState: null,
      },
    ],
    listError: null,
    listHold: null,
    environmentsError: null,
    verifyAnswer: { evidence: "probe_accepted" },
    createAnswer: {
      outcome: "created",
      secret: secretFixture({ secretId: "sec-new" }),
    },
    createRefusal: null,
    createHold: null,
    ...overrides,
  };
  const reads = { list: 0 };
  const verifyRequests: EnvironmentSecretsVerifyRequest[] = [];
  const createRequests: EnvironmentSecretsCreateRequest[] = [];
  if (source.kind === "host") {
    recordNegotiatedHostMethods(mockLocalHostEntry.hostId, [
      "environment.status",
    ]);
  }
  const harness = mountTeamPage(source, {
    "environment.status": () => environmentStatusFixture({ principal: null }),
    "environment.list": () => {
      if (state.environmentsError !== null) throw state.environmentsError;
      return {
        environments: [
          {
            environmentId: PERSONAL_ENV,
            ownerKind: "user" as const,
            ownerId: "user-me",
            roomId: "room-personal",
            label: "Personal",
            effectiveRole: "owner" as const,
            kind: "personal" as const,
            hostCount: 1,
            providerHandle: null,
          },
        ],
      };
    },
    "environment.host.list": () => ({
      hosts: [
        {
          ...reachableHost,
          hostId: HOST_ID,
          hostLabel: "dev-box",
          enrolledByUserId: "user-me",
        },
      ],
    }),
    "environment.secrets.versions": () => ({
      versions: [...state.versions],
      removal: null,
    }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
    "environment.history": () => ({
      readerScope: "full" as const,
      entries: [],
      hostStates: [],
    }),
    "environment.secrets.list": async () => {
      reads.list += 1;
      if (state.listHold !== null) await state.listHold;
      if (state.listError !== null) throw state.listError;
      return { removed: [], secrets: [...state.secrets] };
    },
    "environment.secrets.verify": (request) => {
      verifyRequests.push(request);
      return state.verifyAnswer;
    },
    "environment.secrets.create": async (request) => {
      createRequests.push(request);
      if (state.createHold !== null) await state.createHold;
      return state.createAnswer;
    },
  });
  const baseCloud = harness.auth.environmentCloud.bind(harness.auth);
  harness.auth.environmentCloud = () => {
    const cloud = baseCloud();
    return {
      ...cloud,
      transport: async (request) => {
        if (
          state.createRefusal !== null &&
          request.method === "POST" &&
          new URL(request.url).pathname.endsWith("/secrets")
        ) {
          return {
            status: 409,
            text: JSON.stringify({ message: state.createRefusal }),
          };
        }
        return cloud.transport(request);
      },
    };
  };
  return {
    state,
    client: requireTeamHostClient(),
    harness,
    reads,
    verifyRequests,
    createRequests,
  };
}

function buildSecretsHost(overrides: Partial<SecretsHostState>): SecretsHost {
  return mountSecretsHost(overrides, personalPoolSource());
}

function renderPage(host: SecretsHost): QueryClient {
  render(
    <RunnerHostContext.Provider value={dashboardRunnerHost()}>
      <SecretsPage
        client={host.client}
        hostId={HOST_ID}
        emptyText={SECRETS_EMPTY_TEXT}
        hostName={() => "dev-box"}
        onHeaderActionChange={() => undefined}
      />
    </RunnerHostContext.Provider>,
    { wrapper: host.harness.Wrapper },
  );
  return host.harness.queryClient;
}

beforeEach(() => {
  useSettingsEnvironmentPickStore.setState({
    defaultPick: { kind: "personal" },
  });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 9, 25, 12, 0));
  useAuthStore.setState({ status: "signed-in" });
  useSettingsEnvironmentPickStore.setState({ pick: null });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  resetTeamPageHarness();
  navigateToSettingsSectionMock.mockReset();
  useAuthStore.setState({ status: "signed-out" });
});

async function openAddDialog(): Promise<void> {
  fireEvent.click(await screen.findByTestId("secrets-add"));
  await screen.findByTestId("secret-kind-picker");
}

async function openApiKeyForm(): Promise<void> {
  await openAddDialog();
  fireEvent.click(screen.getByTestId("secret-kind-option-api_key"));
  await screen.findByTestId("secret-form-name");
}

function fillApiKeyForm(): void {
  fireEvent.change(screen.getByTestId("secret-form-name"), {
    target: { value: "STRIPE_KEY" },
  });
  fireEvent.change(screen.getByTestId("secret-form-hosts"), {
    target: { value: "api.stripe.com" },
  });
  fireEvent.change(screen.getByTestId("secret-form-value"), {
    target: { value: TYPED_VALUE },
  });
}

/** Opens a row's Details and waits for the secret's own controls. */
async function openRowDetails(row: HTMLElement): Promise<HTMLElement> {
  fireEvent.click(within(row).getByRole("button", { name: "Details" }));
  return screen.findByTestId("secret-details-controls");
}

function buttonOf(testId: string): HTMLButtonElement {
  const element = screen.getByTestId(testId);
  if (!(element instanceof HTMLButtonElement)) {
    throw new Error(`${testId} is not a button`);
  }
  return element;
}

async function saveApiKey(): Promise<void> {
  await openApiKeyForm();
  fillApiKeyForm();
  fireEvent.click(buttonOf("secret-form-continue"));
  fireEvent.click(await screen.findByTestId("secret-save"));
}

describe("the secrets list", () => {
  it("shows one row per secret as one line, with Replace, Remove and Details", async () => {
    const host = buildSecretsHost({
      secrets: [
        secretFixture({ secretId: "sec-1", name: "STRIPE_KEY" }),
        secretFixture({
          secretId: "sec-2",
          name: "PROD_DB",
          kind: "database",
          protocol: "postgres",
          destinations: ["db.example.com", "db2.example.com"],
        }),
        secretFixture({ secretId: "sec-3", name: "OLD_KEY", revoked: true }),
      ],
    });
    renderPage(host);

    const rows = await screen.findAllByTestId("secret-row");
    expect(rows.map((row) => row.getAttribute("data-secret-name"))).toEqual([
      "STRIPE_KEY",
      "PROD_DB",
      "OLD_KEY",
    ]);
    const added = dayMonth(ADDED_AT);
    await waitFor(() => {
      expect(within(rows[0]).getByTestId("secret-row-line").textContent).toBe(
        `STRIPE_KEY · Set · sent to api.stripe.com · added by you ${added}`,
      );
    });
    expect(within(rows[1]).getByTestId("secret-row-line").textContent).toBe(
      `PROD_DB · Set · sent to db.example.com, db2.example.com · added by you ${added}`,
    );
    for (const row of rows) {
      expect(row.textContent).not.toContain("Written as a plain value");
      expect(within(row).queryByTestId("secret-row-verify")).toBeNull();
      expect(within(row).queryByTestId("secret-row-versions")).toBeNull();
      expect(within(row).getByRole("button", { name: "Details" })).toBeTruthy();
    }
    expect(
      within(rows[0])
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Replace", "Remove", "Details"]);
    expect(screen.queryByTestId("secrets-empty")).toBeNull();
    const details = await openRowDetails(rows[1]);
    const recovery = within(details).getByTestId("secret-recovery");
    expect(within(recovery).queryByText("Secret leaked?")).toBeNull();
    expect(
      within(recovery)
        .getAllByRole("listitem")
        .map((step) => step.textContent),
    ).toEqual([
      "Remove it first: every sandbox stops using the old value.",
      "Rotate the credential at the service it belongs to.",
      "Replace the value here.",
      "Grant it again.",
    ]);
    expect(recovery.textContent).toContain("If this secret leaked");
    expect(recovery.textContent).toContain(
      "If Traycer can't be reached, finish or stop running agent turns and shells before stopping the sandbox to end its sessions.",
    );
  });

  it("says replaced, not added, once the current version is a replacement", async () => {
    renderPage(
      buildSecretsHost({
        secrets: [secretFixture({})],
        versions: [
          {
            versionId: "ver-2",
            ordinal: 2,
            createdAt: ADDED_AT,
            supersededAt: null,
            destroyedAt: null,
            current: true,
            rotationState: null,
          },
        ],
      }),
    );

    const line = await screen.findByTestId("secret-row-line");
    await waitFor(() => {
      expect(line.textContent).toBe(
        `STRIPE_KEY · Set · sent to api.stripe.com · replaced by you ${dayMonth(ADDED_AT)}`,
      );
    });
  });

  it("leaves out the added clause while the versions are unread", async () => {
    const host = buildSecretsHost({ secrets: [secretFixture({})] });
    host.state.versions = [];
    renderPage(host);

    const line = await screen.findByTestId("secret-row-line");
    expect(line.textContent).toBe("STRIPE_KEY · Set · sent to api.stripe.com");
  });

  it("says what secrets are when there are none", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));

    const empty = await screen.findByTestId("secrets-empty");
    expect(empty.textContent).toBe(SECRETS_EMPTY_TEXT);
    expect(screen.queryByTestId("secret-row")).toBeNull();
    expect(screen.getByTestId("secrets-add")).toBeTruthy();
  });

  it("keeps the rows it already showed beside the failure line when a later read fails, and recovers on Retry", async () => {
    const host = buildSecretsHost({ secrets: [secretFixture({})] });
    const queryClient = renderPage(host);
    await screen.findByTestId("secret-row");

    host.state.listError = new Error("Connect to manage secrets.");
    await queryClient.invalidateQueries();

    // The last answer is still the best known one: its completion is unknown,
    // so the row stays, and the page never claims there is nothing.
    const error = await screen.findByTestId("secrets-page-error");
    expect(screen.getByTestId("secret-row")).toBeTruthy();
    expect(screen.queryByTestId("secrets-empty")).toBeNull();

    host.state.listError = null;
    fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
    await waitFor(() => {
      expect(screen.queryByTestId("secrets-page-error")).toBeNull();
    });
    expect(screen.getByTestId("secret-row")).toBeTruthy();
  });

  it("reads a failed list as Personal's one failure line with Retry, never the empty state", async () => {
    const host = buildSecretsHost({
      secrets: [secretFixture({})],
      listError: new Error("Connect to manage secrets."),
    });
    renderPage(host);

    const error = await screen.findByTestId("secrets-page-error");
    expect(error.textContent).toContain("Couldn't read Personal's secrets.");
    expect(error.textContent).not.toContain("Connect to manage secrets.");
    expect(within(error).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("secrets-empty")).toBeNull();
    expect(screen.queryByTestId("secret-row")).toBeNull();
    expect(screen.queryByTestId("secrets-add")).toBeNull();

    host.state.listError = null;
    fireEvent.click(within(error).getByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("secret-row")).toBeTruthy();
    expect(screen.queryByTestId("secrets-page-error")).toBeNull();
  });
});

describe("a list read that never answers", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads as Personal's one failure line with Retry after 15 seconds, not a spinner for ever", async () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const host = buildSecretsHost({
      secrets: [secretFixture({})],
      listHold: new Promise<void>(() => undefined),
    });
    renderPage(host);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_000);
    });
    expect(screen.queryByTestId("secrets-page-error")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    const error = screen.getByTestId("secrets-page-error");
    expect(error.textContent).toContain("Couldn't read Personal's secrets.");
    expect(within(error).getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByTestId("secrets-empty")).toBeNull();
  });
});

/** Details, once it knows the environment: that draws its controls anew. */
async function openNamedRowDetails(row: HTMLElement): Promise<HTMLElement> {
  await openRowDetails(row);
  await screen.findByRole("tab", { name: "Export diagnostics" });
  return screen.getByTestId("secret-details-controls");
}

describe("a row's Verify", () => {
  it("probes the secret by id and names the setting when the port is wrong", async () => {
    const host = buildSecretsHost({
      secrets: [secretFixture({ secretId: "sec-1" })],
      verifyAnswer: { evidence: "probe_refused", hop: "port" },
    });
    renderPage(host);

    const controls = await openNamedRowDetails(
      await screen.findByTestId("secret-row"),
    );
    fireEvent.click(within(controls).getByTestId("secret-row-verify"));

    const line = await screen.findByTestId("secret-verify-line");
    expect(line.textContent).toBe(
      "Nothing answered on that port. Check the port this secret is set to.",
    );
    expect(host.verifyRequests).toEqual([
      { target: "secret", secretId: "sec-1", environmentId: PERSONAL_ENV },
    ]);
  });

  it("says an accepted HTTPS probe reached the destination", async () => {
    const host = buildSecretsHost({
      secrets: [secretFixture({ secretId: "sec-1" })],
    });
    renderPage(host);

    const controls = await openNamedRowDetails(
      await screen.findByTestId("secret-row"),
    );
    fireEvent.click(within(controls).getByTestId("secret-row-verify"));

    expect((await screen.findByTestId("secret-verify-line")).textContent).toBe(
      "Reached the destination. The key is checked the first time an agent uses it.",
    );
  });
});

describe("Personal secrets when the environment cannot be named", () => {
  it("leaves secrets unresolved when a cold environment list cannot be read", async () => {
    const host = mountSecretsHost(
      {
        secrets: [secretFixture({ secretId: "sec-1" })],
        environmentsError: new Error("environment list unavailable"),
      },
      { kind: "host" },
    );
    renderPage(host);

    await waitFor(() => {
      expect(
        host.harness.queryClient
          .getQueryCache()
          .findAll({
            predicate: (query) =>
              query.meta?.hostRpcMethod === "environment.list",
          })
          .some(
            (query) =>
              query.state.status === "error" &&
              query.state.fetchStatus === "idle",
          ),
      ).toBe(true);
    });
    expect(host.harness.paramsOf("environment.list")).toHaveLength(1);
    expect(screen.queryByTestId("secret-row")).toBeNull();
    expect(screen.queryByTestId("secrets-add")).toBeNull();
    expect(host.reads.list).toBe(0);
    expect(host.verifyRequests).toEqual([]);
    expect(
      host.harness.messenger.calls.filter((call) =>
        call.method.startsWith("environment.secrets."),
      ),
    ).toEqual([]);
  });
});

describe("the add dialog's kind picker", () => {
  it("offers only the API key and database kinds, and points provider keys to Providers", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openAddDialog();

    const picker = screen.getByTestId("secret-kind-picker");
    const offered = within(picker)
      .getAllByRole("button")
      .map((option) => option.getAttribute("data-testid"));
    expect(offered.sort()).toEqual([
      "secret-kind-option-api_key",
      "secret-kind-option-database",
    ]);
    expect(screen.queryByText("Model provider API key")).toBeNull();
    for (const kind of ["provider", "ssh", "aws", "broker", "mail", "rdp"]) {
      expect(
        screen.queryByTestId(`secret-kind-option-${kind}`),
        kind,
      ).toBeNull();
    }
    expect(screen.getByTestId("secret-provider-keys-line").textContent).toBe(
      "Provider keys are set on each provider's page, under Providers.",
    );
  });

  it("closes the dialog and opens the Providers page from the provider-keys line", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openAddDialog();

    fireEvent.click(screen.getByTestId("secret-provider-keys-link"));

    expect(navigateToSettingsSectionMock).toHaveBeenCalledTimes(1);
    expect(navigateToSettingsSectionMock).toHaveBeenCalledWith("providers");
    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
  });

  it("says who holds the value on the form, and the add dialog names no web handoff", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();

    expect(screen.getByTestId("secret-custody-sentence").textContent).toBe(
      "Stored encrypted in Traycer's cloud. Sandboxes use it without seeing it.",
    );
    expect(screen.getByTestId("add-secret-dialog").textContent).not.toMatch(
      /on the web|dashboard/i,
    );
  });

  it("opens a database form on PostgreSQL with the plaintext notice", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openAddDialog();

    fireEvent.click(screen.getByTestId("secret-kind-option-database"));

    const port = await screen.findByTestId("secret-form-port");
    if (!(port instanceof HTMLInputElement)) {
      throw new Error("the port field is not an input");
    }
    expect(port.value).toBe("5432");
    const consent = screen.getByTestId("secret-form-consent");
    expect(consent.textContent).toContain("pass through Traycer's gateway");
    expect(consent.textContent).toContain("38 of 100");
  });
});

describe("Verify in the add dialog", () => {
  it("keeps Verify held until the destination and the value are filled", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();

    expect(buttonOf("secret-form-verify").disabled).toBe(true);
  });

  it("shows no problem before Continue, then names the server address and stays on the form", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();
    fireEvent.change(screen.getByTestId("secret-form-name"), {
      target: { value: "STRIPE_KEY" },
    });
    fireEvent.change(screen.getByTestId("secret-form-value"), {
      target: { value: TYPED_VALUE },
    });

    expect(screen.queryByText("Enter the server address.")).toBeNull();
    expect(screen.queryByTestId("secret-form-problem")).toBeNull();
    expect(buttonOf("secret-form-continue").disabled).toBe(false);

    fireEvent.click(buttonOf("secret-form-continue"));

    const problem = await screen.findByRole("alert");
    expect(problem.getAttribute("data-testid")).toBe("secret-form-problem");
    expect(problem.textContent).toBe("Enter the server address.");
    expect(screen.getByTestId("secret-form-name")).toBeTruthy();
    expect(screen.queryByTestId("secret-save")).toBeNull();
  });

  it("sends the candidate with the typed value and names the port setting above", async () => {
    const host = buildSecretsHost({
      secrets: [],
      verifyAnswer: { evidence: "probe_refused", hop: "port" },
    });
    renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();

    fireEvent.click(buttonOf("secret-form-verify"));

    const line = await screen.findByTestId("secret-form-verify-line");
    expect(line.textContent).toBe(
      "Nothing answered on that port. Check the port above.",
    );
    expect(host.verifyRequests).toHaveLength(1);
    const request = host.verifyRequests[0];
    expect(request.target).toBe("candidate");
    expect(request).toMatchObject({
      target: "candidate",
      kind: "api_key",
      protocol: "https",
      hosts: ["api.stripe.com"],
      port: null,
      value: TYPED_VALUE,
    });
    expect("name" in request).toBe(false);
  });
});

describe("saving a secret", () => {
  it("confirms where the value becomes readable, creates it, closes and re-reads the list", async () => {
    const host = buildSecretsHost({ secrets: [] });
    const queryClient = renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();

    fireEvent.click(buttonOf("secret-form-continue"));

    const confirmation = await screen.findByTestId("secret-save-confirmation");
    // The custody sentence and its disclosure, and nothing else before Save.
    expect(confirmation.textContent).toBe(
      "Stored encrypted in Traycer's cloud. Sandboxes use it without seeing it.How Traycer handles this",
    );
    expect(confirmation.textContent).not.toContain("plain value");
    expect(host.createRequests).toEqual([]);
    expect(host.reads.list).toBe(1);

    fireEvent.click(screen.getByTestId("secret-save"));

    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
    expect(host.createRequests).toEqual([
      {
        name: "STRIPE_KEY",
        kind: "api_key",
        protocol: "https",
        hosts: ["api.stripe.com"],
        port: null,
        identity: null,
        database: null,
        policy: null,
        tlsPolicy: null,
        pinnedHostKeys: null,
        connectorId: null,
        confirmedAddresses: null,
        value: TYPED_VALUE,
        // The two fields a released host still reads off this request, with
        // the only values this tree sends.
        ...RETIRED_SECRET_CREATE_FIELDS,
        portOverride: false,
        swapSites: ["header"],
        variables: [],
        sandboxesByDefault: true,
        plaintextConsent: null,
        environmentId: PERSONAL_ENV,
      },
    ]);
    await waitFor(() => {
      expect(host.reads.list).toBe(2);
    });

    // The typed value reached no query or mutation cache.
    const queries = queryClient.getQueryCache().getAll();
    const mutations = queryClient.getMutationCache().getAll();
    expect(queries.length).toBeGreaterThan(0);
    const cached = JSON.stringify([
      ...queries.map((query) => ({
        key: query.queryKey,
        state: query.state,
      })),
      ...mutations.map((mutation) => ({
        key: mutation.options.mutationKey,
        state: mutation.state,
      })),
    ]);
    expect(cached).not.toContain(TYPED_VALUE);

    // Closing dropped the form: the dialog opens at the picker again.
    fireEvent.click(await screen.findByTestId("secrets-add"));
    expect(await screen.findByTestId("secret-kind-picker")).toBeTruthy();
    expect(screen.queryByTestId("secret-form-value")).toBeNull();
  });

  it("a stale completion of a closed save does not close the reopened form", async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = buildSecretsHost({ secrets: [], createHold: hold });
    renderPage(host);
    await saveApiKey();
    await waitFor(() => {
      expect(host.createRequests).toHaveLength(1);
    });

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
    await openApiKeyForm();
    expect(screen.getByTestId("add-secret-dialog")).toBeTruthy();

    release();
    await waitFor(() => {
      expect(host.reads.list).toBe(2);
    });

    expect(screen.getByTestId("add-secret-dialog")).toBeTruthy();
  });

  it("shows the refusal's own words when the create is rejected, and keeps the dialog", async () => {
    const host = buildSecretsHost({
      secrets: [],
      createRefusal: "A secret named STRIPE_KEY already exists.",
    });
    renderPage(host);

    await saveApiKey();

    const note = await screen.findByTestId("secret-save-note");
    expect(note.textContent).toBe("A secret named STRIPE_KEY already exists.");
    expect(screen.getByTestId("add-secret-dialog")).toBeTruthy();
    expect(screen.getByTestId("secret-save")).toBeTruthy();
    expect(screen.queryByTestId("secret-save-done")).toBeNull();
    expect(host.reads.list).toBe(1);
  });
});

/** authn applies `change` to the next request of `key` and its answer is lost. */
function loseAnswer(host: SecretsHost, key: string, change: () => void): void {
  host.harness.cloudResponses.set(key, () => {
    change();
    throw new Error("The answer was lost.");
  });
}

describe("a released form's write whose answer is lost", () => {
  const SECRETS_PATH = `/api/v3/environments/${PERSONAL_ENV}/secrets`;

  it("closes Add once the list names the key", async () => {
    const host = buildSecretsHost({ secrets: [] });
    renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();
    loseAnswer(host, `POST ${SECRETS_PATH}`, () => {
      host.state.secrets = [secretFixture({ secretId: "sec-new" })];
    });

    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));

    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
    expect(
      (await screen.findByTestId("secret-row")).getAttribute(
        "data-secret-name",
      ),
    ).toBe("STRIPE_KEY");
  });

  it("keeps the dialog when an edited value's answer is lost and the first one lands", async () => {
    const host = buildSecretsHost({ secrets: [] });
    renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();
    loseAnswer(host, `POST ${SECRETS_PATH}`, () => undefined);
    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));
    await screen.findByTestId("secret-save-note");

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.change(screen.getByTestId("secret-form-value"), {
      target: { value: "sk_live_SECOND_VALUE" },
    });
    loseAnswer(host, `POST ${SECRETS_PATH}`, () => {
      host.state.secrets = [secretFixture({ secretId: "sec-new" })];
    });
    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));

    // The row is drawn once the settling read is in.
    await screen.findByTestId("secret-row");
    await waitFor(() => {
      expect(screen.getByTestId("secret-save-note").textContent).toBe(
        "Couldn't confirm this change. Try again.",
      );
    });
    expect(screen.getByTestId("add-secret-dialog")).toBeTruthy();
  });

  it("says Save is unconfirmed when authn answers 503 and the list doesn't name the key", async () => {
    const host = buildSecretsHost({ secrets: [] });
    renderPage(host);
    host.harness.cloudResponses.set(`POST ${SECRETS_PATH}`, () =>
      authnAnswer(503, { code: "unavailable", error: "Unavailable" }),
    );

    await saveApiKey();

    expect((await screen.findByTestId("secret-save-note")).textContent).toBe(
      "Couldn't confirm this change. Try again.",
    );
  });

  it("closes Add on the key the page's list already names when the read after it fails", async () => {
    const host = buildSecretsHost({ secrets: [] });
    const queryClient = renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();
    const arrived = Promise.withResolvers<void>();
    const lost = Promise.withResolvers<never>();
    host.harness.cloudResponses.set(`POST ${SECRETS_PATH}`, () => {
      host.state.secrets = [secretFixture({ secretId: "sec-new" })];
      arrived.resolve();
      return lost.promise;
    });
    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));

    await arrived.promise;
    await act(() => queryClient.invalidateQueries());
    await screen.findByTestId("secret-row");
    host.state.listError = new Error("Connect to manage secrets.");
    lost.reject(new Error("The answer was lost."));

    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
  });

  it("closes Add when the same form is saved twice, both answers are lost and the list names the key", async () => {
    const host = buildSecretsHost({ secrets: [] });
    renderPage(host);
    await openApiKeyForm();
    fillApiKeyForm();
    loseAnswer(host, `POST ${SECRETS_PATH}`, () => undefined);
    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));
    await screen.findByTestId("secret-save-note");

    loseAnswer(host, `POST ${SECRETS_PATH}`, () => {
      host.state.secrets = [secretFixture({ secretId: "sec-new" })];
    });
    fireEvent.click(screen.getByTestId("secret-save"));

    await waitFor(() => {
      expect(screen.queryByTestId("add-secret-dialog")).toBeNull();
    });
  });

  it("closes Remove's dialog and drops the row once the list no longer names the key", async () => {
    const host = buildSecretsHost({ secrets: [secretFixture({})] });
    renderPage(host);
    fireEvent.click(await screen.findByTestId("secret-row-remove"));
    const dialog = await screen.findByTestId("confirm-destructive-dialog");
    const remove = within(dialog).getByRole("button", { name: "Remove" });
    await waitFor(() => {
      expect(remove.hasAttribute("disabled")).toBe(false);
    });
    loseAnswer(
      host,
      `POST ${SECRETS_PATH}/sec-1/versions/ver-1/destroy`,
      () => {
        host.state.secrets = [];
      },
    );

    fireEvent.click(remove);

    await waitFor(() => {
      expect(screen.queryByTestId("confirm-destructive-dialog")).toBeNull();
      expect(screen.queryByTestId("secret-row")).toBeNull();
    });
  });
});

describe("the add form's words", () => {
  it("labels the host field Server address with where the key is sent", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();

    expect(screen.getByLabelText("Server address")).toBeTruthy();
    expect(screen.queryByLabelText("Host")).toBeNull();
    expect(
      screen.getByText(
        "Where this key is sent, e.g. api.stripe.com. Separate several with commas.",
      ),
    ).toBeTruthy();
  });

  it("uses the short hint on a database login's server address", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openAddDialog();
    fireEvent.click(screen.getByTestId("secret-kind-option-database"));

    await screen.findByLabelText("Server address");
    expect(screen.getByText("Separate several with commas.")).toBeTruthy();
    expect(screen.queryByText(/Where this key is sent/)).toBeNull();
  });

  it("says in plain words what a sandbox holds, and offers no way to hand over the value", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();

    const dialog = screen.getByTestId("add-secret-dialog");
    expect(dialog.textContent).toContain(
      "Agents use it without seeing it: the sandbox holds a stand-in and the real value is attached as a request leaves it.",
    );
    // No mode to choose: the radio is gone with the mode that fed it.
    expect(
      within(dialog).queryByTestId("secret-form-mode-brokered"),
    ).toBeNull();
    expect(dialog.textContent).not.toContain("Agents can read it");
    expect(dialog.textContent).not.toContain(
      "agents can use it and never read it",
    );
    expect(dialog.textContent).not.toMatch(/Broker/i);
  });

  it("offers How Traycer handles this on the form and on the confirmation", async () => {
    renderPage(buildSecretsHost({ secrets: [] }));
    await openApiKeyForm();
    fillApiKeyForm();

    fireEvent.click(screen.getByTestId("members-data-handling-trigger"));
    expect(screen.getByTestId("members-data-handling-notice").textContent).toBe(
      "Traycer's cloud stores the value encrypted. Sandboxes running Personal or a team use the value without seeing it. Share a work credential only if you have the authority to share it. Removing a value stops access from then on. It cannot take back copies a computer already made, task data already published, or exports already shared. Where Traycer processes this data is not yet stated. How long backups keep this data is not yet stated.",
    );

    fireEvent.click(buttonOf("secret-form-continue"));
    const confirmation = await screen.findByTestId("secret-save-confirmation");
    expect(
      within(confirmation).getByTestId("members-data-handling-trigger"),
    ).toBeTruthy();
  });

  it("names the server address typed when the host cannot find it", async () => {
    const host = buildSecretsHost({
      secrets: [],
      createAnswer: { outcome: "refused", code: "destination_unresolvable" },
    });
    renderPage(host);
    await openApiKeyForm();
    fireEvent.change(screen.getByTestId("secret-form-name"), {
      target: { value: "STRIPE_KEY" },
    });
    fireEvent.change(screen.getByTestId("secret-form-hosts"), {
      target: { value: "api.example.com, api2.example.com" },
    });
    fireEvent.change(screen.getByTestId("secret-form-value"), {
      target: { value: TYPED_VALUE },
    });
    fireEvent.click(buttonOf("secret-form-continue"));
    fireEvent.click(await screen.findByTestId("secret-save"));

    const note = await screen.findByTestId("secret-save-note");
    expect(note.textContent).toBe(
      "Couldn't reach api.example.com, api2.example.com. Check the server address, then save again.",
    );
    expect(screen.getByTestId("add-secret-dialog")).toBeTruthy();
  });
});
