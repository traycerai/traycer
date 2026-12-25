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

import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import type { ReactElement, ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  type Query,
} from "@tanstack/react-query";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { ListedSecret } from "@traycer-clients/shared/environment/configuration-secrets";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type {
  EnvironmentSecretRemovalV12,
  EnvironmentSecretsDestroyResponseV11,
  EnvironmentSecretsReplaceValueRequest,
  EnvironmentSecretsReplaceValueResponse,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
import type { EnvironmentMcpServerDeclaration } from "@traycer/protocol/host/environment/configuration-contracts";
import {
  sandboxSecretAccessPutRequestSchema,
  type SandboxSecretAccessPutRequest,
  type SandboxSecretDelivery,
} from "@traycer/protocol/host/sandbox-secrets-human-routes";
import {
  authnAnswer,
  mountTeamPage,
  personalPoolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { reachableHost } from "@/components/settings/environment/__tests__/mcp-skills-test-support";
import { useSecretMcpServerNames } from "@/hooks/environment/team/use-mcp-servers";
import { environmentCloudQuery } from "@/hooks/environment/use-environment-cloud";
import { SECRET_READS } from "@/lib/environment/delta-fed-reads";
import { hostQueryKeys } from "@/lib/query-keys";
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { SecretEnvironmentRow } from "@/components/settings/secrets/secret-environment-row";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
import type { SecretAccessFields } from "@/hooks/environment/team/use-environment-secret-access";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { INVALID_DOMAIN_PATTERN_MESSAGE } from "@/lib/sandboxes/secret-domain-patterns";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REPLACE_ANYWAY_LABEL,
  SECRET_REPLACE_UNCONFIRMED,
  SECRET_REPLACED_LABEL,
  formatSecretUpdatedDate,
  secretRemoveConnectorsLine,
  secretRemoveImpactLine,
  type SecretUsedByLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  holdCall,
  mcpServer,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  secretRowFixture,
} from "./secret-row-test-support";

const ENV = "env-personal";
const ENV_LABEL = "Personal";
const SECRET_ID = "30000000-0000-4000-8000-000000000001";
const VERSION_1_ID = "40000000-0000-4000-8000-000000000001";
const VERSION_2_ID = "40000000-0000-4000-8000-000000000002";
const VERSION_3_ID = "40000000-0000-4000-8000-000000000003";
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
const PUT_KEY = `PUT /api/v3/environments/${ENV}/secrets/${SECRET_ID}/access`;
const SERVER_REFUSAL = "Refused";
const CLEAN_DELIVERY: SandboxSecretDelivery = { sandboxes: 2, failed: 0 };

interface HarnessState {
  versions: SecretVersion[];
  /** Answers to successive destroys; the last one repeats. */
  destroyAnswers: EnvironmentSecretsDestroyResponseV11[];
  putAnswer: EnvironmentTransportAnswer;
  putBodies: SandboxSecretAccessPutRequest[];
  replaceRequests: EnvironmentSecretsReplaceValueRequest[];
  /** The MCP servers the configuration declares. */
  servers: EnvironmentMcpServerDeclaration[];
  /** Answers to successive replaces; the last one repeats. */
  replaceAnswers: EnvironmentSecretsReplaceValueResponse[];
  /** What the versions read says about a removal. */
  versionsRemoval: EnvironmentSecretRemovalV12 | null;
  /** Versions reads the host has answered. */
  versionsAnswered: number;
  /** Optional custom handler for `environment.secrets.versions`. */
  versionsRead:
    | (() => Promise<{
        readonly versions: SecretVersion[];
        readonly removal: EnvironmentSecretRemovalV12 | null;
      }>)
    | null;
  /** A replace waits for this after the host has received it. */
  replaceGate: Promise<void> | null;
  /** A destroy waits for this after the host has received it. */
  destroyGate: Promise<void> | null;
}

interface RowCallbacks {
  readonly onRefreshAccess: Mock<() => void>;
  readonly onDelivery: Mock<
    (secretId: string, delivery: SandboxSecretDelivery) => void
  >;
  readonly onDeliverySuperseded: Mock<(secretId: string) => void>;
  readonly onRowPanelOpenChange: Mock<
    (secretId: string, open: boolean) => void
  >;
}

interface RowView {
  readonly secret: ListedSecret;
  readonly access: SecretAccessFields | null;
  readonly accessStale: boolean;
  readonly readOnly: boolean;
  readonly deliveryFailed: boolean;
}

interface MountedRow {
  readonly state: HarnessState;
  readonly harness: TeamPageHarness;
  readonly callbacks: RowCallbacks;
  readonly view: (next: RowView) => ReactElement;
  readonly rendered: RenderResult;
}

const ENVIRONMENT_ACCESS: SecretAccessFields = {
  accessMode: "environment",
  destinationPatterns: ["old.example.com"],
  accessRevision: 1,
};

function environmentView(overrides: Partial<RowView>): RowView {
  return {
    secret: secretRowFixture({
      secretId: SECRET_ID,
      name: "WEATHER_TOKEN",
      destinations: [],
      currentVersionId: VERSION_1_ID,
      updatedAt: ADDED_AT,
    }),
    access: ENVIRONMENT_ACCESS,
    accessStale: false,
    readOnly: false,
    deliveryFailed: false,
    ...overrides,
  };
}

function version(versionId: string, ordinal: number, current: boolean) {
  return {
    versionId,
    ordinal,
    createdAt: ADDED_AT,
    supersededAt: current ? null : ADDED_AT,
    destroyedAt: null,
    current,
    rotationState: null,
  };
}

const FIXED_ACCESS: SecretAccessFields = {
  accessMode: "fixed",
  destinationPatterns: [],
  accessRevision: 0,
};
const TYPED_VALUE = "sk_live_REPLACEMENT_VALUE_4d1e8b";
const CURRENT_VALUE_SAVED_AT = Date.UTC(2026, 10, 3, 9, 30);

function fixedView(overrides: Partial<RowView>): RowView {
  return environmentView({
    secret: secretRowFixture({
      secretId: SECRET_ID,
      name: "STRIPE_KEY",
      destinations: ["api.stripe.com"],
      currentVersionId: VERSION_1_ID,
      updatedAt: ADDED_AT,
    }),
    access: FIXED_ACCESS,
    ...overrides,
  });
}

/** The test ids of the entries the row's menu offers, in order. */
async function menuEntries(user: UserEvent): Promise<string[]> {
  await user.click(within(theRow()).getByTestId("secret-row-menu"));
  const menu = await screen.findByRole("menu");
  const entries = within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-testid") ?? "");
  await user.keyboard("{Escape}");
  return entries;
}

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

/** The configuration the page sits in, as a writer's or a reader's. */
function roleSource(readOnly: boolean): ConfigurationSource {
  const personal = personalPoolSource();
  if (personal.kind !== "pool") throw new Error("Expected a pool source");
  return readOnly ? { ...personal, effectiveRole: "viewer" } : personal;
}

/** The row as the page draws it, under the configuration its role names. */
function RowUnderParent(props: {
  readonly row: RowView;
  readonly callbacks: RowCallbacks;
}): ReactElement {
  const { row, callbacks } = props;
  return (
    <ConfigurationSourceContext.Provider value={roleSource(row.readOnly)}>
      <ul>
        <SecretEnvironmentRow
          secret={row.secret}
          access={row.access}
          accessStale={row.accessStale}
          onRefreshAccess={callbacks.onRefreshAccess}
          client={requireTeamHostClient()}
          configurationName={ENV_LABEL}
          readOnly={row.readOnly}
          deliveryFailed={row.deliveryFailed}
          onDelivery={callbacks.onDelivery}
          onDeliverySuperseded={callbacks.onDeliverySuperseded}
          replacedFromAdd={0}
          onRowPanelOpenChange={callbacks.onRowPanelOpenChange}
          selection={null}
          removing={false}
        />
      </ul>
    </ConfigurationSourceContext.Provider>
  );
}

/** Every destroy the app sent to authn: its path and body. */
function destroyRequests(
  mounted: MountedRow,
): Array<{ readonly path: string; readonly body: unknown }> {
  return mounted.harness.cloudRequests
    .filter(
      (request) =>
        request.method === "POST" &&
        new URL(request.url).pathname.endsWith("/destroy"),
    )
    .map((request) => ({
      path: new URL(request.url).pathname,
      body: request.body,
    }));
}

function destroyOf(versionId: string): {
  readonly path: string;
  readonly body: unknown;
} {
  return {
    path: `/api/v3/environments/${ENV}/secrets/${SECRET_ID}/versions/${versionId}/destroy`,
    body: { allowCurrent: true },
  };
}

function mountRow(initial: RowView): MountedRow {
  return mountSeededRow(initial, () => undefined);
}

/** `seed` sets what the host answers before the row's first reads. */
function mountSeededRow(
  initial: RowView,
  seed: (state: HarnessState) => void,
): MountedRow {
  const state: HarnessState = {
    versions: [version(VERSION_1_ID, 1, true)],
    destroyAnswers: [{ outcome: "revoked" }],
    putAnswer: authnAnswer(200, { delivery: CLEAN_DELIVERY }),
    putBodies: [],
    replaceRequests: [],
    servers: [],
    replaceAnswers: [
      { outcome: "accepted", rotationId: "rot-1", versionId: VERSION_2_ID },
    ],
    replaceGate: null,
    destroyGate: null,
    versionsRemoval: null,
    versionsAnswered: 0,
    versionsRead: null,
  };
  seed(state);
  const harness = mountTeamPage(personalPoolSource(), {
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
          hostId: "10000000-0000-4000-8000-000000000001",
          hostLabel: "mac-laptop",
          kind: "personal",
          enrolledByUserId: "user-me",
        },
      ],
    }),
    "environment.secrets.versions": async () => {
      if (state.versionsRead !== null) {
        const answer = await state.versionsRead();
        state.versionsAnswered += 1;
        return answer;
      }
      state.versionsAnswered += 1;
      return { versions: [...state.versions], removal: state.versionsRemoval };
    },
    "environment.secrets.rotation": () => ({
      rotation: {
        rotationId: "rot-1",
        fromVersionId: VERSION_1_ID,
        toVersionId: VERSION_2_ID,
        state: "enforcing" as const,
        issuedAt: ADDED_AT,
        producers: [],
      },
      lastVerify: null,
    }),
    "environment.secrets.replaceValue": async (request) => {
      state.replaceRequests.push(request);
      if (state.replaceGate !== null) await state.replaceGate;
      const answer =
        state.replaceAnswers.length > 1
          ? state.replaceAnswers.shift()
          : state.replaceAnswers[0];
      if (answer === undefined) throw new Error("No replace answer");
      return answer;
    },
    "environment.configuration.mcpServers.list": () => ({
      servers: state.servers,
    }),
    "environment.secrets.verify": () => ({ evidence: "probe_accepted" }),
    "environment.secrets.destroy": async () => {
      if (state.destroyGate !== null) await state.destroyGate;
      const answer =
        state.destroyAnswers.length > 1
          ? state.destroyAnswers.shift()
          : state.destroyAnswers[0];
      if (answer === undefined) throw new Error("No destroy answer");
      return answer;
    },
    "environment.history": () => ({
      readerScope: "full" as const,
      entries: [],
      hostStates: [],
    }),
  });
  harness.cloudResponses.set(PUT_KEY, (request) => {
    state.putBodies.push(
      sandboxSecretAccessPutRequestSchema.parse(request.body),
    );
    return state.putAnswer;
  });
  const callbacks: RowCallbacks = {
    onRefreshAccess: vi.fn<() => void>(),
    onDelivery:
      vi.fn<(secretId: string, delivery: SandboxSecretDelivery) => void>(),
    onDeliverySuperseded: vi.fn<(secretId: string) => void>(),
    onRowPanelOpenChange: vi.fn<(secretId: string, open: boolean) => void>(),
  };
  const view = (next: RowView): ReactElement => (
    <RowUnderParent row={next} callbacks={callbacks} />
  );
  const rendered = render(view(initial), { wrapper: harness.Wrapper });
  return { state, harness, callbacks, view, rendered };
}

function theRow(): HTMLElement {
  return screen.getByTestId("secret-environment-row");
}

function patternInputs(panel: HTMLElement): HTMLInputElement[] {
  return within(panel)
    .getAllByTestId("secret-access-pattern-input")
    .map(asInput);
}

async function typeInto(
  user: UserEvent,
  input: HTMLInputElement,
  text: string,
): Promise<void> {
  await user.clear(input);
  await user.type(input, text);
}

function saveButton(panel: HTMLElement): HTMLElement {
  return within(panel).getByTestId("secret-access-save");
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
  navigateToSettingsSectionMock.mockReset();
  resetTeamPageHarness();
  useAuthStore.setState({ status: "signed-out" });
});

describe("SecretEnvironmentRow", () => {
  it("sends one destroy for the version the panel showed, reads no versions at Confirm, and closes on revoked", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    const readsAtOpen = mounted.state.versionsAnswered;

    // The value is replaced while the panel is open: Confirm still names the
    // version it showed, and the server decides what that means now.
    mounted.state.versions = [
      version(VERSION_2_ID, 2, true),
      version(VERSION_1_ID, 1, false),
    ];
    const gate = Promise.withResolvers<void>();
    mounted.state.destroyGate = gate.promise;
    await user.click(confirm);
    await waitFor(() => {
      expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
    });
    expect(mounted.state.versionsAnswered).toBe(readsAtOpen);
    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toHaveLength(1);
  });

  it("keeps the panel and says only an older value was deleted when the destroy answers destroyed", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.destroyAnswers = [
      { outcome: "destroyed", destroyedAt: ADDED_AT },
    ];

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(confirm);

    expect((await screen.findByTestId("secret-remove-error")).textContent).toBe(
      "Only an older value was deleted. This key is still saved; remove it again.",
    );
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
    // The answer is final for this panel: only Close is left.
    expect(screen.queryByTestId("secret-remove-confirm")).toBeNull();
    expect(screen.getByTestId("secret-remove-cancel").textContent).toBe(
      "Close",
    );
    expect(screen.queryByText("Checking the current version.")).toBeNull();
    expect(screen.queryByTestId("secret-environment-row")).not.toBeNull();

    // Opening Remove again pins the version now current.
    mounted.state.versions = [
      version(VERSION_2_ID, 2, true),
      version(VERSION_1_ID, 1, false),
    ];
    mounted.state.destroyAnswers = [{ outcome: "revoked" }];
    await user.click(screen.getByTestId("secret-remove-cancel"));
    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const again = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(again.hasAttribute("disabled")).toBe(false);
    });
    await user.click(again);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([
      destroyOf(VERSION_1_ID),
      destroyOf(VERSION_2_ID),
    ]);
  });

  it("shows the refusal line and keeps the panel when the destroy is refused", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.destroyAnswers = [
      { outcome: "refused", code: "version_current" },
    ];

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(confirm);

    expect((await screen.findByTestId("secret-remove-error")).textContent).toBe(
      "This is the current value. Replace or revoke it first.",
    );
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
    expect(screen.queryByTestId("secret-inline-delete-panel")).not.toBeNull();
  });

  it("enables Remove when a revision refresh cancels and invalidates secret reads mid-flight", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    mounted.state.versionsRead = async () => {
      reached.resolve();
      await gate.promise;
      return { versions: [version(VERSION_1_ID, 1, true)], removal: null };
    };

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await reached.promise;
    const confirm = await screen.findByTestId("secret-remove-confirm");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Checking the current version.")).toBeTruthy();

    // Same cancel + invalidate sequence `useRereadOnRevision` runs when a host
    // reports a new revision right after an add.
    const filters = {
      predicate: (query: Query) =>
        SECRET_READS.some((method) =>
          hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, method),
        ),
    };
    await act(async () => {
      await mounted.harness.queryClient
        .cancelQueries(filters)
        .then(() => mounted.harness.queryClient.invalidateQueries(filters));
    });

    gate.resolve();
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    expect(
      screen.queryByText("There is no current version to remove."),
    ).toBeNull();

    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
    expect(mounted.state.versionsAnswered).toBe(1);
  });

  it("ignores fresh cached versions data and pins the fresh answer when Remove opens", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const cachedKey = environmentCloudQuery(
      "environment.secrets.versions",
      { secretId: SECRET_ID, environmentId: ENV },
      "user-me",
      [],
    ).queryKey;
    mounted.harness.queryClient.setQueryDefaults(cachedKey, {
      staleTime: 60_000,
    });
    mounted.harness.queryClient.setQueryData(cachedKey, {
      versions: [version(VERSION_1_ID, 1, true)],
      removal: null,
    });
    const reached = Promise.withResolvers<void>();
    const gate = Promise.withResolvers<void>();
    mounted.state.versionsRead = async () => {
      reached.resolve();
      await gate.promise;
      return {
        versions: [
          version(VERSION_2_ID, 2, true),
          version(VERSION_1_ID, 1, false),
        ],
        removal: null,
      };
    };

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await reached.promise;
    const confirm = await screen.findByTestId("secret-remove-confirm");
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Checking the current version.")).toBeTruthy();

    gate.resolve();
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_2_ID)]);
  });

  it("keeps Remove disabled with the no-current-version line when versions returns none", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.versions = [version(VERSION_1_ID, 1, false)];

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(
        screen.getByText("There is no current version to remove."),
      ).toBeTruthy();
    });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(destroyRequests(mounted)).toEqual([]);
  });

  it("shows the versions read error, keeps Remove disabled, and succeeds after closing and reopening", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.versionsRead = () =>
      Promise.reject(new Error("Service unavailable"));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(screen.getByText("Couldn't check. Try again.")).toBeTruthy();
    });
    expect(confirm.hasAttribute("disabled")).toBe(true);

    await user.click(screen.getByTestId("secret-remove-cancel"));
    mounted.state.versionsRead = null;
    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const reopened = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(reopened.hasAttribute("disabled")).toBe(false);
    });
    await user.click(reopened);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
  });

  it("ignores a late answer or error from an earlier Remove open after closing and reopening", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const firstReached = Promise.withResolvers<void>();
    const firstGate = Promise.withResolvers<void>();
    const secondReached = Promise.withResolvers<void>();
    const secondGate = Promise.withResolvers<void>();
    const thirdReached = Promise.withResolvers<void>();
    const thirdGate = Promise.withResolvers<void>();
    let calls = 0;
    let settledStaleCalls = 0;
    mounted.state.versionsRead = async () => {
      calls += 1;
      if (calls === 1) {
        firstReached.resolve();
        await firstGate.promise;
        settledStaleCalls += 1;
        return { versions: [version(VERSION_1_ID, 1, true)], removal: null };
      }
      if (calls === 2) {
        secondReached.resolve();
        await secondGate.promise;
        settledStaleCalls += 1;
        throw new Error("Stale open failed");
      }
      if (calls === 3) {
        thirdReached.resolve();
        await thirdGate.promise;
        return {
          versions: [
            version(VERSION_2_ID, 2, true),
            version(VERSION_1_ID, 1, false),
          ],
          removal: null,
        };
      }
      throw new Error("Unexpected versions call");
    };

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await firstReached.promise;
    await user.click(screen.getByTestId("secret-remove-cancel"));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await secondReached.promise;
    await user.click(screen.getByTestId("secret-remove-cancel"));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await thirdReached.promise;
    const confirm = await screen.findByTestId("secret-remove-confirm");
    expect(confirm.hasAttribute("disabled")).toBe(true);

    // Earlier opens settle (one answer, one error) while the third open is still checking.
    firstGate.resolve();
    secondGate.resolve();
    await waitFor(() => {
      expect(settledStaleCalls).toBe(2);
    });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Checking the current version.")).toBeTruthy();
    expect(screen.queryByText("Couldn't check. Try again.")).toBeNull();

    thirdGate.resolve();
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(confirm);
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_2_ID)]);
  });

  it("drops the unsaved draft on a stale save and saves the next edit against the newer revision", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.putAnswer = authnAnswer(409, {
      code: "secret_access_stale",
      message: "Limits changed.",
      accessRevision: 2,
      versionId: VERSION_2_ID,
    });

    const panel = await openLimitsEditor(user, theRow());
    expect(mounted.callbacks.onRefreshAccess).toHaveBeenCalledTimes(1);
    await typeInto(user, patternInputs(panel)[0], "mine.example.com");
    await user.click(saveButton(panel));

    expect((await screen.findByTestId("secret-access-error")).textContent).toBe(
      SECRET_ACCESS_CONFLICT_MESSAGE.secret_access_stale,
    );
    expect(mounted.state.putBodies).toEqual([
      { accessRevision: 1, destinationPatterns: ["mine.example.com"] },
    ]);
    // Only opening the panel asked for a read; the write's own invalidation
    // is the refresh after the conflict.
    expect(mounted.callbacks.onRefreshAccess).toHaveBeenCalledTimes(1);

    // The conflict itself drops the unsaved draft, before any new read lands.
    expect(
      patternValues(screen.getByTestId("secret-row-access-panel")),
    ).toEqual(["old.example.com"]);

    // Another editor changed the limits and changed them back: the same
    // patterns at a newer revision.
    mounted.rendered.rerender(
      mounted.view(
        environmentView({
          access: {
            accessMode: "environment",
            destinationPatterns: ["old.example.com"],
            accessRevision: 2,
          },
        }),
      ),
    );

    mounted.state.putAnswer = authnAnswer(200, { delivery: CLEAN_DELIVERY });
    const redrafted = screen.getByTestId("secret-row-access-panel");
    await typeInto(user, patternInputs(redrafted)[0], "next.example.com");
    await user.click(saveButton(redrafted));
    await waitFor(() => {
      expect(mounted.state.putBodies).toHaveLength(2);
    });
    expect(mounted.state.putBodies[1]).toEqual({
      accessRevision: 2,
      destinationPatterns: ["next.example.com"],
    });
  });

  it("clears a pattern's local problem once it is corrected so the server's refusal is what shows", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.putAnswer = authnAnswer(400, {
      code: "invalid",
      error: SERVER_REFUSAL,
    });

    const panel = await openLimitsEditor(user, theRow());
    const input = patternInputs(panel)[0];
    await typeInto(user, input, "not a domain");
    expect(
      within(panel).getByTestId("secret-access-pattern-problem").textContent,
    ).toBe(INVALID_DOMAIN_PATTERN_MESSAGE);
    expect(saveButton(panel).hasAttribute("disabled")).toBe(true);

    await typeInto(user, input, "good.example.com");
    expect(screen.queryByText(INVALID_DOMAIN_PATTERN_MESSAGE)).toBeNull();
    expect(saveButton(panel).hasAttribute("disabled")).toBe(false);
    await user.click(saveButton(panel));

    expect((await screen.findByTestId("secret-access-error")).textContent).toBe(
      SERVER_REFUSAL,
    );
    expect(screen.queryByText(INVALID_DOMAIN_PATTERN_MESSAGE)).toBeNull();
  });

  it("holds the row's menu while a limits save is pending so it cannot close another panel", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const held = holdCall(mounted.harness, PUT_KEY, 0);

    const panel = await openLimitsEditor(user, theRow());
    await typeInto(user, patternInputs(panel)[0], "slow.example.com");
    await user.click(saveButton(panel));
    await held.reached;

    const menu = within(theRow()).getByTestId("secret-row-menu");
    expect(menu.getAttribute("aria-disabled")).toBe("true");
    expect(
      within(theRow()).getByTestId("secret-row-status").textContent,
    ).toContain(SECRET_APPLYING_LABEL);
    await user.click(menu);
    expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    expect(screen.queryByTestId("secret-row-access-panel")).not.toBeNull();

    held.release();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    });
    expect(
      within(theRow())
        .getByTestId("secret-row-menu")
        .getAttribute("aria-disabled"),
    ).toBeNull();
  });

  it("refuses numeric and 0x domains and saves real names made of hex letters as limits", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));

    const panel = await openLimitsEditor(user, theRow());
    const input = patternInputs(panel)[0];
    for (const refused of ["0x7f.1", "1.2.3.4"]) {
      await typeInto(user, input, refused);
      expect(
        within(panel).getByTestId("secret-access-pattern-problem").textContent,
      ).toBe(INVALID_DOMAIN_PATTERN_MESSAGE);
      expect(saveButton(panel).hasAttribute("disabled")).toBe(true);
    }

    await typeInto(user, input, "abc.de");
    await user.click(within(panel).getByTestId("secret-access-add-pattern"));
    await typeInto(user, patternInputs(panel)[1], "bbc.ca");
    expect(saveButton(panel).hasAttribute("disabled")).toBe(false);
    await user.click(saveButton(panel));

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    });
    expect(mounted.state.putBodies).toEqual([
      { accessRevision: 1, destinationPatterns: ["abc.de", "bbc.ca"] },
    ]);
    expect(mounted.callbacks.onDelivery).toHaveBeenCalledWith(
      SECRET_ID,
      CLEAN_DELIVERY,
    );
  });

  it("opens Domain limits from the menu only, never from the expanded row", async () => {
    const user = userEvent.setup();
    mountRow(environmentView({}));

    await user.click(within(theRow()).getByTestId("secret-row-name"));
    const expanded = await within(theRow()).findByTestId("secret-row-expanded");
    expect(within(expanded).getByTestId("secret-row-usage")).not.toBeNull();
    expect(within(expanded).queryByText("Domain limits")).toBeNull();
    expect(within(expanded).queryByRole("button")).toBeNull();
    expect(within(expanded).queryByRole("link")).toBeNull();
    expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();

    await user.click(within(theRow()).getByTestId("secret-row-menu"));
    await user.click(await screen.findByTestId("secret-row-domain-limits"));
    expect(
      await within(theRow()).findByTestId("secret-row-access-panel"),
    ).not.toBeNull();
  });

  it("shows only the name of a key whose mode is unknown, with every action disabled", async () => {
    const user = userEvent.setup();
    mountRow(environmentView({ access: null, deliveryFailed: true }));

    const row = theRow();
    expect(row.getAttribute("data-secret-mode")).toBe("unknown");
    expect(
      within(row).getByTestId("secret-row-name").hasAttribute("disabled"),
    ).toBe(true);
    const menu = within(row).getByTestId("secret-row-menu");
    expect(menu.getAttribute("aria-disabled")).toBe("true");
    await user.click(menu);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(within(row).getByTestId("secret-row-name"));
    expect(within(row).queryByTestId("secret-row-expanded")).toBeNull();

    expect(
      within(row).getByTestId("secret-row-delivery-failed").textContent,
    ).toContain(SECRET_DELIVERY_FAILED_LINE);
    expect(
      within(row)
        .getByTestId("secret-row-delivery-retry")
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("reports a superseded delivery, without a message or its own re-read, when Retry meets a newer revision", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(
      environmentView({ deliveryFailed: true, accessStale: true }),
    );
    const retry = (): HTMLElement =>
      within(theRow()).getByTestId("secret-row-delivery-retry");
    expect(retry().hasAttribute("disabled")).toBe(true);

    mounted.rendered.rerender(
      mounted.view(environmentView({ deliveryFailed: true })),
    );
    mounted.state.putAnswer = authnAnswer(409, {
      code: "secret_access_stale",
      message: "Limits changed.",
      accessRevision: 2,
      versionId: VERSION_2_ID,
    });
    await user.click(retry());

    await waitFor(() => {
      expect(mounted.callbacks.onDeliverySuperseded).toHaveBeenCalledWith(
        SECRET_ID,
      );
    });
    expect(mounted.state.putBodies).toEqual([
      { accessRevision: 1, destinationPatterns: ["old.example.com"] },
    ]);
    expect(mounted.callbacks.onDeliverySuperseded).toHaveBeenCalledTimes(1);
    expect(mounted.callbacks.onRefreshAccess).not.toHaveBeenCalled();
    expect(screen.queryByTestId("secret-access-error")).toBeNull();
    expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
  });

  it("keeps Replace and Remove while limits are stale and blocks saving Domain limits", async () => {
    const user = userEvent.setup();
    mountRow(environmentView({ accessStale: true }));

    await user.click(within(theRow()).getByTestId("secret-row-menu"));
    expect(await screen.findByTestId("secret-row-replace")).not.toBeNull();
    expect(screen.getByTestId("secret-row-remove")).not.toBeNull();
    await user.click(screen.getByTestId("secret-row-domain-limits"));

    const panel = await within(theRow()).findByTestId(
      "secret-row-access-panel",
    );
    expect(patternInputs(panel)[0].disabled).toBe(true);
    expect(saveButton(panel).hasAttribute("disabled")).toBe(true);
  });
});

describe("SecretEnvironmentRow for a fixed key", () => {
  it("offers Replace value and Remove, and Remove alone once there is no current value", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));
    expect(theRow().getAttribute("data-secret-mode")).toBe("fixed");

    expect(await menuEntries(user)).toEqual([
      "secret-row-replace",
      "secret-row-remove",
    ]);

    mounted.rendered.rerender(
      mounted.view(
        fixedView({
          secret: secretRowFixture({
            secretId: SECRET_ID,
            name: "STRIPE_KEY",
            currentVersionId: null,
          }),
        }),
      ),
    );
    expect(await menuEntries(user)).toEqual(["secret-row-remove"]);
  });

  it("offers an environment key Domain limits and no Details", async () => {
    const user = userEvent.setup();
    mountRow(environmentView({}));

    expect(await menuEntries(user)).toEqual([
      "secret-row-replace",
      "secret-row-domain-limits",
      "secret-row-remove",
    ]);
  });

  it.each([
    { mode: "environment", build: environmentView },
    { mode: "fixed", build: fixedView },
  ] as const)(
    "offers no Replace value, Domain limits or Remove on a managed GitHub key in $mode mode",
    ({ build }) => {
      mountRow(
        build({
          secret: secretRowFixture({
            secretId: SECRET_ID,
            name: "GH_TOKEN",
            kind: "github",
            destinations: [],
            currentVersionId: VERSION_1_ID,
            updatedAt: ADDED_AT,
          }),
        }),
      );

      expect(within(theRow()).queryByTestId("secret-row-menu")).toBeNull();
    },
  );

  it("opens a fixed key into one line naming where it is sent and what uses it", async () => {
    const user = userEvent.setup();
    mountSeededRow(fixedView({}), (state) => {
      state.servers = [mcpServer("Linear", SECRET_ID)];
    });

    await user.click(within(theRow()).getByTestId("secret-row-name"));
    const usage = await within(theRow()).findByTestId("secret-row-usage");
    await waitFor(() => {
      expect(usage.textContent).toBe("Sent to api.stripe.com · Used by Linear");
    });
    expect(within(theRow()).queryByTestId("secret-row-used-by")).toBeNull();
  });

  it("is not openable when a fixed key has neither an address nor a server", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(
      fixedView({
        secret: secretRowFixture({
          secretId: SECRET_ID,
          name: "STRIPE_KEY",
          destinations: [],
          currentVersionId: VERSION_1_ID,
        }),
      }),
    );
    await waitFor(() => {
      expect(mounted.harness.queryClient.isFetching()).toBe(0);
    });

    const name = within(theRow()).getByTestId("secret-row-name");
    expect(name.hasAttribute("disabled")).toBe(true);
    await user.click(name);
    expect(within(theRow()).queryByTestId("secret-row-expanded")).toBeNull();
  });

  it.each([
    {
      when: "the list's date for the current value, not when the key last changed",
      currentVersionCreatedAt: CURRENT_VALUE_SAVED_AT,
      shown: CURRENT_VALUE_SAVED_AT,
    },
    {
      when: "when the key last changed, from a server whose list doesn't date values",
      currentVersionCreatedAt: undefined,
      shown: ADDED_AT,
    },
  ])("shows $when", ({ currentVersionCreatedAt, shown }) => {
    mountRow(
      fixedView({
        secret: { ...fixedView({}).secret, currentVersionCreatedAt },
      }),
    );

    expect(theRow().textContent).toContain(formatSecretUpdatedDate(shown));
  });

  it.each([
    { kind: "fixed", name: "STRIPE_KEY", draw: fixedView },
    { kind: "environment", name: "WEATHER_TOKEN", draw: environmentView },
  ])(
    "replaces a $kind key's value in its row with one request, no warning line and Replaced beside the date",
    async ({ name, draw }) => {
      const user = userEvent.setup();
      const mounted = mountRow(draw({}));
      expect(within(theRow()).queryByTestId("secret-row-status")).toBeNull();

      await openRowMenuAction(user, theRow(), "secret-row-replace");
      const panel = await within(theRow()).findByTestId(
        "secret-row-replace-panel",
      );
      const form = within(panel).getByTestId("secret-row-replace-form");
      expect(form.getAttribute("aria-label")).toBe(`Replace value of ${name}`);
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_VALUE,
      );
      await user.click(within(form).getByTestId("secret-editor-submit"));

      await waitFor(() => {
        expect(
          within(theRow()).getByTestId("secret-row-status").textContent,
        ).toContain(SECRET_REPLACED_LABEL);
      });
      expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
      expect(theRow().textContent).not.toContain(SECRET_DELIVERY_FAILED_LINE);
      expect(mounted.state.replaceRequests).toEqual([
        {
          secretId: SECRET_ID,
          expectedVersionId: VERSION_1_ID,
          value: TYPED_VALUE,
          environmentId: ENV,
        },
      ]);

      // The rotation status belongs to the opened row.
      expect(screen.queryByTestId("secret-rotation-status")).toBeNull();
      await user.click(within(theRow()).getByTestId("secret-row-name"));
      expect(
        await within(theRow()).findByTestId("secret-rotation-status"),
      ).not.toBeNull();
    },
  );

  it("sends a value with a line break as the field holds it", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    const field = asInput(within(form).getByTestId("secret-editor-value"));
    fireEvent.change(field, { target: { value: "line one\nline two" } });
    const held = field.value;
    await user.click(within(form).getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(1);
    });
    expect(mounted.state.replaceRequests[0]?.value).toBe(held);
    // A single-line field takes no line break: report what it holds.
    expect(held).toBe("line oneline two");
  });

  it.each([
    { action: "secret-row-replace", landing: "secret-editor-value" },
    { action: "secret-row-remove", landing: "secret-remove-cancel" },
  ] as const)(
    "puts focus in the panel $action opens once the menu has closed",
    async ({ action, landing }) => {
      const user = userEvent.setup();
      mountRow(fixedView({}));

      await openRowMenuAction(user, theRow(), action);
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      await waitFor(() => {
        expect(document.activeElement).toBe(
          within(theRow()).getByTestId(landing),
        );
      });
    },
  );

  it("cancels Replace on Escape and on the name, sending nothing", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    await within(theRow()).findByTestId("secret-row-replace-panel");
    await user.click(within(theRow()).getByTestId("secret-editor-value"));
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    await within(theRow()).findByTestId("secret-row-replace-panel");
    await user.click(within(theRow()).getByTestId("secret-row-name"));
    expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    expect(mounted.state.replaceRequests).toEqual([]);
  });

  it("removes the current value with the released request from a panel in its row and closes on revoked", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const panel = await within(theRow()).findByTestId(
      "secret-row-delete-panel",
    );
    const group = within(panel).getByRole("group", {
      name: "Remove STRIPE_KEY",
    });
    expect(within(group).getByTestId("secret-remove-impact").textContent).toBe(
      "Sandboxes using this key will lose access, and this can’t be undone.",
    );
    const confirm = within(group).getByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(confirm);

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
  });

  it.each([
    { kind: "fixed", draw: fixedView },
    { kind: "environment", draw: environmentView },
  ])(
    "names the servers that use a $kind key in Remove, and Connectors closes the panel and opens them",
    async ({ draw }) => {
      const user = userEvent.setup();
      mountSeededRow(draw({}), (state) => {
        state.servers = [mcpServer("Linear", SECRET_ID)];
      });

      await openRowMenuAction(user, theRow(), "secret-row-remove");
      const usedBy = await screen.findByTestId("secret-remove-used-by");
      expect(usedBy.textContent).toBe(
        "Linear will lose this key. Pick another on Connectors.",
      );
      await user.click(
        within(usedBy).getByRole("button", { name: "Connectors" }),
      );

      expect(navigateToSettingsSectionMock).toHaveBeenCalledWith("mcp-servers");
      expect(screen.queryByTestId("secret-row-delete-panel")).toBeNull();
    },
  );

  it("counts the other connectors in one line when several use the key", async () => {
    const user = userEvent.setup();
    mountSeededRow(environmentView({}), (state) => {
      state.servers = [
        mcpServer("Linear", SECRET_ID),
        mcpServer("Sentry", SECRET_ID),
        mcpServer("Notion", SECRET_ID),
      ];
    });

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    expect(
      (await screen.findByTestId("secret-remove-used-by")).textContent,
    ).toBe(
      "Linear and 2 more connectors will lose this key. Pick another on Connectors.",
    );
  });

  it("reads an environment key's servers once, when Remove opens, and not before", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(environmentView({}), (state) => {
      state.servers = [mcpServer("Linear", SECRET_ID)];
    });
    const serverGets = (): number =>
      mounted.harness.cloudRequests.filter(
        (request) =>
          request.method === "GET" &&
          new URL(request.url).pathname.endsWith("/mcp-servers"),
      ).length;

    await user.click(within(theRow()).getByTestId("secret-row-name"));
    await within(theRow()).findByTestId("secret-row-usage");
    await waitFor(() => {
      expect(mounted.harness.queryClient.isFetching()).toBe(0);
    });
    expect(serverGets()).toBe(0);

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    await screen.findByTestId("secret-remove-used-by");
    expect(serverGets()).toBe(1);
  });

  it("draws one state at a time in the slot beside the date: the missed push over Replaced, and Applying over the missed push", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    const status = (): HTMLElement =>
      within(theRow()).getByTestId("secret-row-status");
    const held = holdCall(mounted.harness, PUT_KEY, 0);

    expect(status().textContent).toContain(SECRET_DELIVERY_FAILED_LINE);
    expect(status().textContent).not.toContain(SECRET_APPLYING_LABEL);

    // A replace made here is said only once nothing else needs saying.
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    });
    expect(mounted.state.replaceRequests).toHaveLength(1);
    expect(status().textContent).toContain(SECRET_DELIVERY_FAILED_LINE);
    expect(status().textContent).not.toContain(SECRET_REPLACED_LABEL);

    await user.click(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    );
    await held.reached;
    expect(status().textContent).toContain(SECRET_APPLYING_LABEL);
    expect(
      within(theRow()).queryByTestId("secret-row-delivery-failed"),
    ).toBeNull();

    held.release();
    await waitFor(() => {
      expect(
        within(theRow()).queryByTestId("secret-row-status")?.textContent,
      ).not.toContain(SECRET_APPLYING_LABEL);
    });
    expect(mounted.state.putBodies).toHaveLength(1);
  });

  it("keeps the delivery Retry disabled while a Replace is pending", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    const gate = Promise.withResolvers<void>();
    mounted.state.replaceGate = gate.promise;

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(1);
    });

    expect(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    ).toHaveProperty("disabled", true);
    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    });
  });

  it("disables Connectors in Remove once the viewer becomes a reader", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(environmentView({}), (state) => {
      state.servers = [mcpServer("Linear", SECRET_ID)];
    });

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const usedBy = await screen.findByTestId("secret-remove-used-by");
    expect(
      within(usedBy).getByRole("button", { name: "Connectors" }),
    ).toHaveProperty("disabled", false);
    mounted.rendered.rerender(
      mounted.view(environmentView({ readOnly: true })),
    );

    expect(
      within(usedBy).getByRole("button", { name: "Connectors" }),
    ).toHaveProperty("disabled", true);
  });

  it("holds Remove's confirm while a delivery Retry is pending", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    const held = holdCall(mounted.harness, PUT_KEY, 0);

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    await user.click(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    );
    await held.reached;
    expect(confirm.hasAttribute("disabled")).toBe(true);
    await user.click(confirm);
    expect(destroyRequests(mounted)).toEqual([]);
    held.release();
    await waitFor(() => {
      expect(
        within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
      ).toHaveProperty("disabled", false);
    });
  });

  it("locks the Replace Save while a delivery Retry is pending", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    const held = holdCall(mounted.harness, PUT_KEY, 0);

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    expect(within(form).getByTestId("secret-editor-submit")).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    );
    await held.reached;

    expect(within(form).getByTestId("secret-editor-submit")).toHaveProperty(
      "disabled",
      true,
    );
    held.release();
  });

  it("leaves the same warning and Retry, and no error in the limits editor, when a delivery Retry is refused", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    mounted.state.putAnswer = authnAnswer(400, {
      code: "invalid",
      error: SERVER_REFUSAL,
    });

    await user.click(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    );
    await waitFor(() => {
      expect(mounted.state.putBodies).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });

    expect(
      within(theRow()).getByTestId("secret-row-delivery-failed"),
    ).toBeTruthy();
    expect(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    ).toHaveProperty("disabled", false);
    // The refusal stays visible on the row, and the editor opens clean.
    expect(within(theRow()).getByRole("alert").textContent).toBe(
      SERVER_REFUSAL,
    );
    await openLimitsEditor(user, theRow());
    expect(screen.queryByTestId("secret-access-error")).toBeNull();
  });

  it.each([
    {
      panel: "Replace",
      action: "secret-row-replace" as const,
      draft: async (user: UserEvent) => {
        const form = await within(theRow()).findByTestId(
          "secret-row-replace-form",
        );
        await user.type(
          asInput(within(form).getByTestId("secret-editor-value")),
          TYPED_VALUE,
        );
        return {
          stillOpen: () => {
            expect(
              asInput(within(form).getByTestId("secret-editor-value")).value,
            ).toBe(TYPED_VALUE);
          },
          close: () => within(form).getByTestId("secret-editor-cancel"),
        };
      },
    },
    {
      panel: "Remove",
      action: "secret-row-remove" as const,
      draft: async () => {
        await screen.findByTestId("secret-inline-delete-panel");
        return {
          stillOpen: () => {
            expect(
              screen.getByTestId("secret-inline-delete-panel"),
            ).toBeTruthy();
          },
          close: () => screen.getByTestId("secret-remove-cancel"),
        };
      },
    },
  ])(
    "keeps a refused delivery Retry's line under the row while $panel is open, and after it closes",
    async ({ action, draft }) => {
      const user = userEvent.setup();
      const mounted = mountRow(environmentView({ deliveryFailed: true }));
      mounted.state.putAnswer = authnAnswer(404, {
        code: "secret_not_found",
        error: "Not found.",
      });
      await openRowMenuAction(user, theRow(), action);
      const opened = await draft(user);

      await user.click(
        within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
      );

      const refused = await screen.findByTestId("secret-row-retry-refused");
      expect(refused.textContent).toBe("This key was removed.");
      opened.stillOpen();

      await user.click(opened.close());
      expect(
        within(theRow()).getByTestId("secret-row-retry-refused").textContent,
      ).toBe("This key was removed.");
    },
  );

  it("says it couldn't confirm when a delivery Retry throws", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    mounted.harness.cloudResponses.set(PUT_KEY, () => {
      throw new Error("simulated transport failure");
    });

    await user.click(
      within(theRow()).getByRole("button", { name: "Retry WEATHER_TOKEN" }),
    );

    expect((await within(theRow()).findByRole("alert")).textContent).toBe(
      "Couldn't confirm this change. Try again.",
    );
    expect(
      within(theRow()).getByTestId("secret-row-delivery-failed"),
    ).toBeTruthy();
  });

  it("marks the Replace form as the focus spot while Save is pending, natively disabled, and enables Save again after a refused answer with the panel open, keeping its tabindex", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(environmentView({}), (state) => {
      state.replaceAnswers = [
        {
          outcome: "stale",
          currentVersionId: VERSION_2_ID,
          changedBy: { kind: "dashboard" },
        },
      ];
    });
    const gate = Promise.withResolvers<void>();
    mounted.state.replaceGate = gate.promise;

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    const save = within(form).getByTestId("secret-editor-submit");
    await user.click(save);
    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(1);
    });

    expect(save).toHaveProperty("disabled", true);
    expect(save.hasAttribute("aria-disabled")).toBe(false);
    expect(form.hasAttribute("data-pending-focus")).toBe(true);
    expect(form.getAttribute("tabindex")).toBe("-1");
    gate.resolve();
    expect(
      await within(form).findByTestId("secret-editor-problem"),
    ).toBeTruthy();
    expect(screen.queryByTestId("secret-row-replace-panel")).not.toBeNull();
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
    expect(form.hasAttribute("data-pending-focus")).toBe(false);
    expect(form.getAttribute("tabindex")).toBe("-1");
  });

  it("marks the Domain limits form as the focus spot while Save is pending, natively disabled, and enables Save again after a refused answer with the panel open", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.putAnswer = authnAnswer(400, {
      code: "invalid",
      error: SERVER_REFUSAL,
    });
    const held = holdCall(mounted.harness, PUT_KEY, 0);

    const panel = await openLimitsEditor(user, theRow());
    await typeInto(user, patternInputs(panel)[0], "next.example.com");
    const save = saveButton(panel);
    await user.click(save);
    await held.reached;

    expect(save).toHaveProperty("disabled", true);
    expect(save.hasAttribute("aria-disabled")).toBe(false);
    const limitsForm = within(panel).getByTestId("secret-access-editor");
    expect(limitsForm.hasAttribute("data-pending-focus")).toBe(true);
    expect(limitsForm.getAttribute("tabindex")).toBe("-1");
    held.release();
    expect(await screen.findByTestId("secret-access-error")).toBeTruthy();
    expect(screen.queryByTestId("secret-row-access-panel")).not.toBeNull();
    await waitFor(() => {
      expect(save).toHaveProperty("disabled", false);
    });
    expect(limitsForm.hasAttribute("data-pending-focus")).toBe(false);
  });

  it("marks the Remove panel as the focus spot while confirm is pending, natively disabled, and enables confirm again after a refused answer with the panel open", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.destroyAnswers = [
      { outcome: "refused", code: "version_current" },
    ];

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    const gate = Promise.withResolvers<void>();
    mounted.state.destroyGate = gate.promise;
    await user.click(confirm);
    await waitFor(() => {
      expect(destroyRequests(mounted)).toHaveLength(1);
    });

    expect(confirm).toHaveProperty("disabled", true);
    expect(confirm.hasAttribute("aria-disabled")).toBe(false);
    const removePanel = screen.getByTestId("secret-inline-delete-panel");
    expect(removePanel.hasAttribute("data-pending-focus")).toBe(true);
    expect(removePanel.getAttribute("tabindex")).toBe("-1");
    gate.resolve();
    expect(await screen.findByTestId("secret-remove-error")).toBeTruthy();
    expect(screen.queryByTestId("secret-row-delete-panel")).not.toBeNull();
    await waitFor(() => {
      expect(confirm).toHaveProperty("disabled", false);
    });
    expect(removePanel.hasAttribute("data-pending-focus")).toBe(false);
  });

  it("locks an open Replace form when the viewer becomes a reader, and keeps Cancel and the failed line without Retry", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({ deliveryFailed: true }));

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    mounted.rendered.rerender(
      mounted.view(environmentView({ deliveryFailed: true, readOnly: true })),
    );

    expect(within(form).getByTestId("secret-editor-value")).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(form).getByTestId("secret-editor-reveal")).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(form).getByTestId("secret-editor-submit")).toHaveProperty(
      "disabled",
      true,
    );
    expect(within(form).getByTestId("secret-editor-cancel")).toHaveProperty(
      "disabled",
      false,
    );
    expect(within(theRow()).queryByTestId("secret-row-menu")).toBeNull();
    expect(
      within(theRow()).queryByTestId("secret-row-delivery-retry"),
    ).toBeNull();
    expect(
      within(theRow()).getByTestId("secret-row-delivery-failed"),
    ).toBeTruthy();

    await user.click(within(form).getByTestId("secret-editor-cancel"));
    expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    expect(mounted.state.replaceRequests).toEqual([]);
  });

  it("locks an open Domain limits editor when the viewer becomes a reader, and keeps Cancel", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const panel = await openLimitsEditor(user, theRow());

    mounted.rendered.rerender(
      mounted.view(environmentView({ readOnly: true })),
    );

    for (const input of patternInputs(panel)) {
      expect(input.disabled).toBe(true);
    }
    expect(
      within(panel).getByTestId("secret-access-add-pattern"),
    ).toHaveProperty("disabled", true);
    expect(saveButton(panel).hasAttribute("disabled")).toBe(true);
    expect(within(panel).getByTestId("secret-access-cancel")).toHaveProperty(
      "disabled",
      false,
    );
    await user.click(within(panel).getByTestId("secret-access-cancel"));
    expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    expect(mounted.state.putBodies).toEqual([]);
  });

  it("holds the menu, the name and Cancel inert while Remove's destroy is in flight, then closes on revoked", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));

    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });
    const gate = Promise.withResolvers<void>();
    mounted.state.destroyGate = gate.promise;
    await user.click(confirm);
    await waitFor(() => {
      expect(destroyRequests(mounted)).toHaveLength(1);
    });

    expect(
      within(theRow())
        .getByTestId("secret-row-menu")
        .getAttribute("aria-disabled"),
    ).toBe("true");
    await user.click(within(theRow()).getByTestId("secret-row-name"));
    expect(screen.queryByTestId("secret-row-delete-panel")).not.toBeNull();
    expect(screen.getByTestId("secret-remove-cancel")).toHaveProperty(
      "disabled",
      true,
    );
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("secret-row-delete-panel")).not.toBeNull();

    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toHaveLength(1);
  });

  it("takes the version a stale Replace names over the one the list shows, and sends it on the second Save", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.replaceAnswers = [
        {
          outcome: "stale",
          currentVersionId: VERSION_3_ID,
          changedBy: { kind: "dashboard" },
        },
        { outcome: "accepted", rotationId: "rot-1", versionId: VERSION_2_ID },
      ];
    });

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    const field = asInput(within(form).getByTestId("secret-editor-value"));
    await user.type(field, TYPED_VALUE);
    await user.click(within(form).getByTestId("secret-editor-submit"));
    expect(
      (await within(form).findByTestId("secret-editor-problem")).textContent,
    ).not.toBe("");

    mounted.rendered.rerender(
      mounted.view(
        fixedView({
          secret: secretRowFixture({
            secretId: SECRET_ID,
            name: "STRIPE_KEY",
            destinations: ["api.stripe.com"],
            currentVersionId: VERSION_2_ID,
            updatedAt: ADDED_AT,
          }),
        }),
      ),
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(2);
    });
    expect(
      mounted.state.replaceRequests.map((request) => request.expectedVersionId),
    ).toEqual([VERSION_1_ID, VERSION_3_ID]);
  });

  /** Opens Replace on the fixed key, types a value and presses Save once. */
  async function saveOnceRefused(
    user: UserEvent,
    mounted: MountedRow,
  ): Promise<HTMLElement> {
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));
    await within(form).findByTestId("secret-editor-problem");
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });
    return form;
  }

  it("keeps the draft and sends nothing after a stale Replace until Save reads Replace anyway", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.replaceAnswers = [
        {
          outcome: "stale",
          currentVersionId: VERSION_3_ID,
          changedBy: { kind: "dashboard" },
        },
        { outcome: "accepted", rotationId: "rot-1", versionId: VERSION_2_ID },
      ];
    });

    const form = await saveOnceRefused(user, mounted);

    expect(mounted.state.replaceRequests).toHaveLength(1);
    expect(within(form).getByTestId("secret-editor-submit").textContent).toBe(
      SECRET_REPLACE_ANYWAY_LABEL,
    );
    expect(asInput(within(form).getByTestId("secret-editor-value")).value).toBe(
      TYPED_VALUE,
    );

    await user.click(within(form).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(2);
    });
    expect(
      mounted.state.replaceRequests.map((request) => request.expectedVersionId),
    ).toEqual([VERSION_1_ID, VERSION_3_ID]);
  });

  it("keeps Save's label and the original version after a Replace the host could not confirm", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.replaceAnswers = [];
    });

    const form = await saveOnceRefused(user, mounted);

    expect(within(form).getByTestId("secret-editor-problem").textContent).toBe(
      SECRET_REPLACE_UNCONFIRMED,
    );
    expect(within(form).getByTestId("secret-editor-submit").textContent).toBe(
      "Save",
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(2);
    });
    expect(
      mounted.state.replaceRequests.map((request) => request.expectedVersionId),
    ).toEqual([VERSION_1_ID, VERSION_1_ID]);
  });

  it("points the Value input at the refusal's alert paragraph, and at nothing before there is one", async () => {
    const user = userEvent.setup();
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.replaceAnswers = [
        {
          outcome: "stale",
          currentVersionId: VERSION_3_ID,
          changedBy: { kind: "dashboard" },
        },
      ];
    });
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    const field = asInput(within(form).getByTestId("secret-editor-value"));
    expect(field.hasAttribute("aria-describedby")).toBe(false);

    await user.type(field, TYPED_VALUE);
    await user.click(within(form).getByTestId("secret-editor-submit"));
    const problem = await within(form).findByTestId("secret-editor-problem");

    expect(problem.getAttribute("role")).toBe("alert");
    expect(problem.id).not.toBe("");
    expect(field.getAttribute("aria-describedby")).toBe(problem.id);
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });
  });

  it.each([
    {
      where: "Save",
      valueFieldMustUseButton: false,
      focus: (form: HTMLElement) =>
        within(form).getByTestId("secret-editor-submit"),
    },
    {
      where: "the Value field",
      valueFieldMustUseButton: true,
      focus: (form: HTMLElement) =>
        within(form).getByTestId("secret-editor-value"),
    },
  ])(
    "sends one Replace when Enter is held on $where over a stale answer and requires activation of Replace anyway for the newer version",
    async ({ focus, valueFieldMustUseButton }) => {
      const user = userEvent.setup();
      const mounted = mountSeededRow(fixedView({}), (state) => {
        state.replaceAnswers = [
          {
            outcome: "stale",
            currentVersionId: VERSION_3_ID,
            changedBy: { kind: "dashboard" },
          },
          { outcome: "accepted", rotationId: "rot-1", versionId: VERSION_2_ID },
        ];
      });
      await openRowMenuAction(user, theRow(), "secret-row-replace");
      const form = await within(theRow()).findByTestId(
        "secret-row-replace-form",
      );
      await user.type(
        asInput(within(form).getByTestId("secret-editor-value")),
        TYPED_VALUE,
      );
      act(() => {
        focus(form).focus();
      });

      await user.keyboard("{Enter>}");
      const submit = await waitFor(() => {
        const button = within(form).getByRole("button", {
          name: SECRET_REPLACE_ANYWAY_LABEL,
        });
        expect(button).toHaveProperty("disabled", false);
        return button;
      });
      const target = focus(form);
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
      await user.keyboard("{/Enter}");
      expect(mounted.state.replaceRequests).toHaveLength(1);
      if (valueFieldMustUseButton) {
        await user.keyboard("{Enter}");
        expect(submit).toHaveProperty("disabled", false);
        expect(mounted.state.replaceRequests).toHaveLength(1);
        act(() => {
          submit.focus();
        });
      }
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(mounted.state.replaceRequests).toHaveLength(2);
      });
      expect(
        mounted.state.replaceRequests.map(
          (request) => request.expectedVersionId,
        ),
      ).toEqual([VERSION_1_ID, VERSION_3_ID]);
    },
  );

  it("sends Replace against the list's current version, without reading the key's versions", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(
      fixedView({
        secret: { ...fixedView({}).secret, currentVersionId: VERSION_2_ID },
      }),
    );

    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    await user.click(within(form).getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(
        mounted.state.replaceRequests.map(
          (request) => request.expectedVersionId,
        ),
      ).toEqual([VERSION_2_ID]);
    });
    expect(mounted.harness.paramsOf("environment.secrets.versions")).toEqual(
      [],
    );
  });

  it("offers no Replace when the list names no current value", async () => {
    const user = userEvent.setup();
    mountRow(
      fixedView({
        secret: { ...fixedView({}).secret, currentVersionId: null },
      }),
    );

    expect(await menuEntries(user)).toEqual(["secret-row-remove"]);
  });

  it("focuses Cancel when the editor opens while the access read is pending", async () => {
    const user = userEvent.setup();
    mountRow(environmentView({ accessStale: true }));

    await openRowMenuAction(user, theRow(), "secret-row-domain-limits");
    const panel = await within(theRow()).findByTestId(
      "secret-row-access-panel",
    );
    await waitFor(() => {
      expect(document.activeElement).toBe(
        within(panel).getByTestId("secret-access-cancel"),
      );
    });
  });

  it("gives a viewer who cannot edit no menu, and still opens the row", async () => {
    const user = userEvent.setup();
    mountRow(fixedView({ readOnly: true }));

    expect(within(theRow()).queryByTestId("secret-row-menu")).toBeNull();
    await user.click(within(theRow()).getByTestId("secret-row-name"));
    expect(
      (await within(theRow()).findByTestId("secret-row-usage")).textContent,
    ).toContain("Sent to api.stripe.com");
  });
});

describe("SecretInlineDeletePanel", () => {
  const panel = (
    overrides: Partial<{
      finished: boolean;
      errorText: string | null;
      blockedReason: string | null;
      usedBy: SecretUsedByLine | null;
      onCancel: () => void;
    }>,
  ): ReactElement => (
    <SecretInlineDeletePanel
      secretName="STRIPE_KEY"
      computersLines={[]}
      impactLine={secretRemoveImpactLine(ENV_LABEL, "environment")}
      usedBy={overrides.usedBy ?? null}
      onOpenConnectors={() => undefined}
      blockedReason={overrides.blockedReason ?? null}
      errorText={overrides.errorText ?? null}
      finished={overrides.finished ?? false}
      isPending={false}
      locked={false}
      onCancel={overrides.onCancel ?? (() => undefined)}
      onConfirm={() => undefined}
    />
  );

  it("discards on Escape from its Cancel", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn<() => void>();
    render(panel({ onCancel }));

    screen.getByRole("button", { name: "Cancel" }).focus();
    await user.keyboard("{Escape}");

    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("offers only Close, and hides the checking line, once its answer is final", () => {
    render(
      panel({
        finished: true,
        errorText: "Only an older value was deleted.",
        blockedReason: "Checking the current version.",
        usedBy: secretRemoveConnectorsLine(["Linear"]),
      }),
    );

    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.queryByText("Checking the current version.")).toBeNull();
    expect(screen.queryByTestId("secret-remove-used-by")).toBeNull();
    expect(screen.queryByRole("button", { name: "Connectors" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toBe(
      "Only an older value was deleted.",
    );
  });
});

describe("useSecretMcpServerNames", () => {
  const serverReads = (mounted: MountedRow): number =>
    mounted.harness.paramsOf("environment.configuration.mcpServers.list")
      .length;

  it("reads no servers until the environment it is given is resolved, then names them", async () => {
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.servers = [mcpServer("Linear", SECRET_ID)];
    });
    // Its own client: the mounted row's fixed key shares the harness cache.
    const isolated = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }): ReactElement => (
      <QueryClientProvider client={isolated}>{children}</QueryClientProvider>
    );
    const named = (environment: {
      readonly environmentId: string | null;
      readonly resolved: boolean;
    }) =>
      renderHook(
        () => useSecretMcpServerNames(environment, [SECRET_ID], true),
        {
          wrapper,
        },
      ).result;

    const before = serverReads(mounted);
    expect(named({ environmentId: ENV, resolved: false }).current).toEqual([]);
    expect(named({ environmentId: null, resolved: true }).current).toEqual([]);
    expect(isolated.isFetching()).toBe(0);
    expect(serverReads(mounted)).toBe(before);

    const resolved = named({ environmentId: ENV, resolved: true });
    await waitFor(() => {
      expect(resolved.current).toEqual(["Linear"]);
    });
  });
});

describe("one write at a time, taken at the press", () => {
  const pressTwice = (button: HTMLElement): void => {
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
  };
  const putCount = (mounted: MountedRow): number =>
    mounted.harness.cloudRequests.filter(
      (request) => request.method === "PUT" && request.url.endsWith("/access"),
    ).length;

  it("sends one limits PUT for two presses of Save changes", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const held = holdCall(mounted.harness, PUT_KEY, 0);
    const panel = await openLimitsEditor(user, theRow());
    await typeInto(user, patternInputs(panel)[0], "twice.example.com");

    pressTwice(saveButton(panel));
    await held.reached;
    held.release();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-access-panel")).toBeNull();
    });

    expect(putCount(mounted)).toBe(1);
  });

  it("sends one limits PUT for two presses of the delivery Retry", async () => {
    const mounted = mountRow(environmentView({ deliveryFailed: true }));
    const held = holdCall(mounted.harness, PUT_KEY, 0);
    const retry = within(theRow()).getByRole("button", {
      name: "Retry WEATHER_TOKEN",
    });

    pressTwice(retry);
    await held.reached;
    held.release();
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });
    await waitFor(() => {
      expect(
        within(theRow()).getByTestId("secret-row-status").textContent,
      ).not.toContain(SECRET_APPLYING_LABEL);
    });

    expect(putCount(mounted)).toBe(1);
  });

  it("sends one Replace for two presses of Save", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const gate = Promise.withResolvers<void>();
    mounted.state.replaceGate = gate.promise;
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );

    pressTwice(within(form).getByTestId("secret-editor-submit"));
    await waitFor(() => {
      expect(mounted.state.replaceRequests).toHaveLength(1);
    });
    // Let the write settle, and the panel close, before counting.
    gate.resolve();
    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    });
    await waitFor(() => {
      expect(
        within(theRow()).getByTestId("secret-row-status").textContent,
      ).toContain(SECRET_REPLACED_LABEL);
    });

    expect(mounted.state.replaceRequests).toHaveLength(1);
  });

  it("sends one destroy for two presses of Remove's confirm", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    await openRowMenuAction(user, theRow(), "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });

    pressTwice(confirm);

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-delete-panel")).toBeNull();
    });
    expect(destroyRequests(mounted)).toHaveLength(1);
  });

  it("sends nothing when the viewer is demoted between pressing Save changes and the write starting", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const panel = await openLimitsEditor(user, theRow());
    await typeInto(user, patternInputs(panel)[0], "late.example.com");

    fireEvent.click(saveButton(panel));
    mounted.rendered.rerender(
      mounted.view(environmentView({ readOnly: true })),
    );
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });

    expect(putCount(mounted)).toBe(0);
  });

  it("sends nothing when the viewer is demoted between pressing Replace's Save and the write starting", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );

    fireEvent.click(within(form).getByTestId("secret-editor-submit"));
    mounted.rendered.rerender(
      mounted.view(environmentView({ readOnly: true })),
    );
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });

    expect(mounted.state.replaceRequests).toEqual([]);
  });
});
