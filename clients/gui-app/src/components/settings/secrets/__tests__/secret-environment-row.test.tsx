const navigateToSettingsSectionMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: navigateToSettingsSectionMock,
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => requireTeamEnvironmentAuthnBinding(),
}));
// The computer that serves the app, so a write's hand-over reaches the host.
vi.mock("@/hooks/host/use-effective-host-id", async (importOriginal) => {
  const { mockLocalHostEntry } =
    await import("@traycer-clients/shared/host-client/mock/mock-host-directory");
  return {
    ...(await importOriginal<
      typeof import("@/hooks/host/use-effective-host-id")
    >()),
    useEffectiveHostId: () => mockLocalHostEntry.hostId,
  };
});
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
import type { ReactElement } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type { EnvironmentTransportAnswer } from "@traycer-clients/shared/environment/environment-cloud";
import type { ConfigurationSource } from "@/components/settings/environment/configuration-source";
import type {
  EnvironmentSecretRemovalV12,
  EnvironmentSecretV12,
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
import { ConfigurationSourceContext } from "@/components/settings/environment/configuration-source";
import { SecretEnvironmentRow } from "@/components/settings/secrets/secret-environment-row";
import { SecretsRemovedRows } from "@/components/settings/secrets/secrets-removed-rows";
import { SecretInlineDeletePanel } from "@/components/settings/secrets/secret-inline-delete-panel";
import type { SecretAccessFields } from "@/hooks/environment/team/use-environment-secret-access";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { INVALID_DOMAIN_PATTERN_MESSAGE } from "@/lib/sandboxes/secret-domain-patterns";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REMOVE_NOT_CURRENT,
  SECRET_REPLACED_LABEL,
  formatSecretUpdatedDate,
  secretRemoveImpactLine,
} from "@/lib/sandboxes/secrets-page-copy";
import { SECRET_KEY_REMOVED_LINE } from "@/lib/sandboxes/secret-change-refusal-copy";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import {
  holdCall,
  holdingNotifications,
  mcpServer,
  openLimitsEditor,
  openRowMenuAction,
  patternValues,
  removalFixture,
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
  /** The versions read waits for this before it answers. */
  versionsGate: Promise<void> | null;
  /** What the versions read says about a removal. */
  versionsRemoval: EnvironmentSecretRemovalV12 | null;
  /** Versions reads the host has answered. */
  versionsAnswered: number;
  /** A replace waits for this after the host has received it. */
  replaceGate: Promise<void> | null;
  /** A destroy waits for this after the host has received it. */
  destroyGate: Promise<void> | null;
  /** The host's read of the change waits for this after receiving it. */
  readNowGate: Promise<void> | null;
  /** Reads of a change the host has received. */
  readNowReceived: number;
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
  readonly secret: EnvironmentSecretV12;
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
    versionsGate: null,
    replaceGate: null,
    destroyGate: null,
    readNowGate: null,
    readNowReceived: 0,
    versionsRemoval: null,
    versionsAnswered: 0,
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
      if (state.versionsGate !== null) await state.versionsGate;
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
    "environment.readNow": async () => {
      state.readNowReceived += 1;
      if (state.readNowGate !== null) await state.readNowGate;
      return { applied: true };
    },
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
      SECRET_REMOVE_NOT_CURRENT,
    );
    expect(SECRET_REMOVE_NOT_CURRENT).toBe(
      "Only an older value was deleted. This key is still saved; remove it again.",
    );
    expect(destroyRequests(mounted)).toEqual([destroyOf(VERSION_1_ID)]);
    expect(screen.queryByTestId("secret-inline-delete-panel")).not.toBeNull();
    expect(screen.queryByTestId("secret-environment-row")).not.toBeNull();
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

  it("shows when the current value was saved, once the versions answer, not when the key last changed", async () => {
    mountSeededRow(fixedView({}), (state) => {
      state.versions = [
        {
          ...version(VERSION_1_ID, 1, true),
          createdAt: CURRENT_VALUE_SAVED_AT,
        },
      ];
    });

    await waitFor(() => {
      expect(theRow().textContent).toContain(
        formatSecretUpdatedDate(CURRENT_VALUE_SAVED_AT),
      );
    });
    expect(theRow().textContent).not.toContain(
      formatSecretUpdatedDate(ADDED_AT),
    );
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
      expect(screen.queryByTestId("secret-editor-replace-warning")).toBeNull();
      expect(screen.queryByTestId("secret-inline-editor")).toBeNull();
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
      expect(screen.queryByTestId("secret-row-notice")).toBeNull();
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
    expect(within(theRow()).queryByRole("alert")).toBeNull();
    await openLimitsEditor(user, theRow());
    expect(screen.queryByTestId("secret-access-error")).toBeNull();
  });

  it("keeps focus on a pending Replace Save, and still there after a refused answer with the panel open", async () => {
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

    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(save);
    gate.resolve();
    expect(
      await within(form).findByTestId("secret-editor-problem"),
    ).toBeTruthy();
    expect(screen.queryByTestId("secret-row-replace-panel")).not.toBeNull();
    expect(document.activeElement).toBe(save);
  });

  it("keeps focus on a pending Domain limits Save, and still there after a refused answer with the panel open", async () => {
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

    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(save);
    held.release();
    expect(await screen.findByTestId("secret-access-error")).toBeTruthy();
    expect(screen.queryByTestId("secret-row-access-panel")).not.toBeNull();
    expect(document.activeElement).toBe(save);
  });

  it("keeps focus on a pending Remove confirm, and still there after a refused answer with the panel open", async () => {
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

    expect(confirm.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(confirm);
    gate.resolve();
    expect(await screen.findByTestId("secret-remove-error")).toBeTruthy();
    expect(screen.queryByTestId("secret-row-delete-panel")).not.toBeNull();
    expect(document.activeElement).toBe(confirm);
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

  it("gives a revoked key no menu", () => {
    mountRow(
      environmentView({
        secret: secretRowFixture({
          secretId: SECRET_ID,
          name: "WEATHER_TOKEN",
          currentVersionId: VERSION_1_ID,
          revoked: true,
        }),
      }),
    );

    expect(within(theRow()).queryByTestId("secret-row-menu")).toBeNull();
  });
});

describe("a Replace or a limits save answered by authn", () => {
  const REMOVED_PATH = `PATCH /api/v3/environments/${ENV}/secrets/${SECRET_ID}`;

  async function typeReplacement(user: UserEvent): Promise<HTMLElement> {
    await openRowMenuAction(user, theRow(), "secret-row-replace");
    const form = await within(theRow()).findByTestId("secret-row-replace-form");
    await user.type(
      asInput(within(form).getByTestId("secret-editor-value")),
      TYPED_VALUE,
    );
    return form;
  }

  it("closes Replace on the accepted answer while the host's read of the change is still held", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    const gate = Promise.withResolvers<void>();
    mounted.state.readNowGate = gate.promise;

    const form = await typeReplacement(user);
    await user.click(within(form).getByTestId("secret-editor-submit"));

    await waitFor(() => {
      expect(screen.queryByTestId("secret-row-replace-panel")).toBeNull();
    });
    await waitFor(() => {
      expect(mounted.state.readNowReceived).toBe(1);
    });
    expect(mounted.state.replaceRequests).toHaveLength(1);
    gate.resolve();
  });

  it("keeps the draft and says why when the replace is refused", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.harness.cloudResponses.set(REMOVED_PATH, () =>
      authnAnswer(400, { code: "invalid", error: SERVER_REFUSAL }),
    );

    const form = await typeReplacement(user);
    await user.click(within(form).getByTestId("secret-editor-submit"));

    expect(
      (await within(form).findByTestId("secret-editor-problem")).textContent,
    ).toBe(SERVER_REFUSAL);
    expect(screen.queryByTestId("secret-row-replace-panel")).not.toBeNull();
    expect(asInput(within(form).getByTestId("secret-editor-value")).value).toBe(
      TYPED_VALUE,
    );
  });

  it("says the key was removed when authn answers a replace 404 secret_not_found", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.harness.cloudResponses.set(REMOVED_PATH, () =>
      authnAnswer(404, { code: "secret_not_found", error: "Not found." }),
    );

    const form = await typeReplacement(user);
    await user.click(within(form).getByTestId("secret-editor-submit"));

    expect(
      (await within(form).findByTestId("secret-editor-problem")).textContent,
    ).toBe(SECRET_KEY_REMOVED_LINE);
    expect(screen.queryByTestId("secret-row-replace-panel")).not.toBeNull();
  });

  it("says the key was removed when authn answers a limits save 404 secret_not_found", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.harness.cloudResponses.set(PUT_KEY, () =>
      authnAnswer(404, { code: "secret_not_found", error: "Not found." }),
    );

    const panel = await openLimitsEditor(user, theRow());
    await typeInto(user, patternInputs(panel)[0], "next.example.com");
    await user.click(saveButton(panel));

    expect((await screen.findByTestId("secret-access-error")).textContent).toBe(
      SECRET_KEY_REMOVED_LINE,
    );
    expect(screen.queryByTestId("secret-row-access-panel")).not.toBeNull();
  });
});

describe("SecretInlineDeletePanel", () => {
  it("puts focus on Cancel when it opens, and Escape discards", async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn<() => void>();
    render(
      <SecretInlineDeletePanel
        secretName="STRIPE_KEY"
        impactLine={secretRemoveImpactLine(ENV_LABEL, "environment")}
        usedBy={null}
        onOpenConnectors={() => undefined}
        blockedReason={null}
        errorText={null}
        isPending={false}
        locked={false}
        onCancel={onCancel}
        onConfirm={() => undefined}
      />,
    );

    expect(document.activeElement).toBe(
      screen.getByTestId("secret-remove-cancel"),
    );
    await user.keyboard("{Escape}");
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("useSecretMcpServerNames", () => {
  it("names the connectors of the environment it is given, only once that environment is resolved", async () => {
    const mounted = mountSeededRow(fixedView({}), (state) => {
      state.servers = [mcpServer("Linear", SECRET_ID)];
    });
    const named = (environment: {
      readonly environmentId: string | null;
      readonly resolved: boolean;
    }) =>
      renderHook(() => useSecretMcpServerNames(environment, SECRET_ID, true), {
        wrapper: mounted.harness.Wrapper,
      }).result;

    // Read before the resolved case, which fills the shared cache.
    expect(named({ environmentId: ENV, resolved: false }).current).toEqual([]);
    expect(named({ environmentId: null, resolved: true }).current).toEqual([]);
    const resolved = named({ environmentId: ENV, resolved: true });
    await waitFor(() => {
      expect(resolved.current).toEqual(["Linear"]);
    });
  });
});

describe("Retry cleanup on a removed key", () => {
  const removedEntry = {
    id: SECRET_ID,
    name: "OLD_KEY",
    removal: removalFixture(true, ADDED_AT),
  };

  function RemovedUnderRole(props: { readonly readOnly: boolean }) {
    return (
      <ConfigurationSourceContext.Provider value={roleSource(props.readOnly)}>
        <ul>
          <SecretsRemovedRows
            removing={[removedEntry]}
            client={requireTeamHostClient()}
            hostName={() => "dev-box"}
            readOnly={props.readOnly}
          />
        </ul>
      </ConfigurationSourceContext.Provider>
    );
  }

  it("sends no destroy when the viewer becomes a reader while its versions read is held", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));
    const removed = render(<RemovedUnderRole readOnly={false} />, {
      wrapper: mounted.harness.Wrapper,
    });

    await user.click(await screen.findByTestId("secrets-removed-toggle"));
    const row = await screen.findByTestId("removed-secret-row");
    await user.click(within(row).getByTestId("removed-secret-row-name"));
    const retry = await within(row).findByRole("button", {
      name: "Retry cleanup of OLD_KEY",
    });
    const gate = Promise.withResolvers<void>();
    mounted.state.versionsGate = gate.promise;
    await user.click(retry);
    removed.rerender(<RemovedUnderRole readOnly />);

    const answered = mounted.state.versionsAnswered;
    mounted.state.versionsGate = null;
    gate.resolve();
    await waitFor(() => {
      expect(mounted.state.versionsAnswered).toBeGreaterThan(answered);
    });
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });
    expect(destroyRequests(mounted)).toEqual([]);
  });

  it("sends no destroy when its row is collapsed while the versions read is held, with or without a role change", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));
    const removed = render(<RemovedUnderRole readOnly={false} />, {
      wrapper: mounted.harness.Wrapper,
    });

    for (const demote of [false, true]) {
      await user.click(await screen.findByTestId("secrets-removed-toggle"));
      const row = await screen.findByTestId("removed-secret-row");
      await user.click(within(row).getByTestId("removed-secret-row-name"));
      const retry = await within(row).findByRole("button", {
        name: "Retry cleanup of OLD_KEY",
      });
      const gate = Promise.withResolvers<void>();
      mounted.state.versionsGate = gate.promise;
      await user.click(retry);
      if (demote) removed.rerender(<RemovedUnderRole readOnly />);
      await user.click(screen.getByTestId("secrets-removed-toggle"));
      expect(screen.queryByTestId("removed-secret-row")).toBeNull();

      const answered = mounted.state.versionsAnswered;
      mounted.state.versionsGate = null;
      gate.resolve();
      await waitFor(() => {
        expect(mounted.state.versionsAnswered).toBeGreaterThan(answered);
      });
      await waitFor(() => {
        expect(mounted.harness.queryClient.isMutating()).toBe(0);
      });
      expect(destroyRequests(mounted)).toEqual([]);
    }
  });

  it("sends one destroy for two presses of Retry cleanup", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(fixedView({}));
    render(<RemovedUnderRole readOnly={false} />, {
      wrapper: mounted.harness.Wrapper,
    });
    await user.click(await screen.findByTestId("secrets-removed-toggle"));
    const row = await screen.findByTestId("removed-secret-row");
    await user.click(within(row).getByTestId("removed-secret-row-name"));
    const retry = await within(row).findByRole("button", {
      name: "Retry cleanup of OLD_KEY",
    });

    await holdingNotifications(async () => {
      act(() => {
        fireEvent.click(retry);
        fireEvent.click(retry);
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(destroyRequests(mounted)).toHaveLength(1);
    });
    await waitFor(() => {
      expect(mounted.harness.queryClient.isMutating()).toBe(0);
    });
    expect(destroyRequests(mounted)).toHaveLength(1);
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

    await holdingNotifications(async () => {
      pressTwice(saveButton(panel));
      await held.reached;
    });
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

    await holdingNotifications(async () => {
      pressTwice(retry);
      await held.reached;
    });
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

  it("sends one Replace for a second press of Save made after the first Replace is in flight", async () => {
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

    const save = within(form).getByTestId("secret-editor-submit");
    await holdingNotifications(async () => {
      act(() => {
        fireEvent.click(save);
      });
      // The first Replace is in flight and has read its value.
      await waitFor(() => {
        expect(mounted.state.replaceRequests).toHaveLength(1);
      });
      act(() => {
        fireEvent.click(save);
      });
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

    await holdingNotifications(async () => {
      pressTwice(confirm);
      await Promise.resolve();
    });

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
