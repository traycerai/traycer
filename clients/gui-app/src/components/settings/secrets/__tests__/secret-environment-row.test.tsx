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
  cleanup,
  render,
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
import type {
  EnvironmentSecretV12,
  EnvironmentSecretsDestroyResponseV11,
  SecretVersion,
} from "@traycer/protocol/host/environment-schemas";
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
import { SecretEnvironmentRow } from "@/components/settings/secrets/secret-environment-row";
import type {
  EnvironmentSecretsNetworkPolicyView,
  SecretAccessFields,
} from "@/hooks/environment/team/use-environment-secret-access";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import { INVALID_DOMAIN_PATTERN_MESSAGE } from "@/lib/sandboxes/secret-domain-patterns";
import {
  SECRET_ACCESS_CONFLICT_MESSAGE,
  SECRET_APPLYING_LABEL,
  SECRET_DELIVERY_FAILED_LINE,
  SECRET_REMOVE_NOT_CURRENT,
  SECRET_REMOVE_VERSION_CHANGED,
} from "@/lib/sandboxes/secrets-page-copy";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { secretRowFixture } from "./secret-row-test-support";

const ENV = "env-personal";
const ENV_LABEL = "Personal";
const SECRET_ID = "30000000-0000-4000-8000-000000000001";
const VERSION_1_ID = "40000000-0000-4000-8000-000000000001";
const VERSION_2_ID = "40000000-0000-4000-8000-000000000002";
const ADDED_AT = Date.UTC(2026, 9, 24, 9, 30);
const PUT_KEY = `PUT /api/v3/environments/${ENV}/secrets/${SECRET_ID}/access`;
const SERVER_REFUSAL = "Refused";
const CLEAN_DELIVERY: SandboxSecretDelivery = { sandboxes: 2, failed: 0 };

interface HarnessState {
  versions: SecretVersion[];
  /** Answers to successive destroys; the last one repeats. */
  destroyAnswers: EnvironmentSecretsDestroyResponseV11[];
  destroyCalls: Array<{ secretId: string; versionId: string }>;
  putAnswer: EnvironmentTransportAnswer;
  putBodies: SandboxSecretAccessPutRequest[];
}

interface RowCallbacks {
  readonly onRefreshAccess: Mock<() => void>;
  readonly onDismissNotice: Mock<() => void>;
  readonly onNotice: Mock<(secretId: string, text: string) => void>;
  readonly onDelivery: Mock<
    (secretId: string, delivery: SandboxSecretDelivery) => void
  >;
  readonly onDeliverySuperseded: Mock<(secretId: string) => void>;
  readonly onChanged: Mock<() => void>;
  readonly onRowPanelOpenChange: Mock<
    (secretId: string, open: boolean) => void
  >;
}

interface RowView {
  readonly secret: EnvironmentSecretV12;
  readonly access: SecretAccessFields | null;
  readonly accessStale: boolean;
  readonly networkPolicy: EnvironmentSecretsNetworkPolicyView | null;
  readonly deliveryFailed: boolean;
}

interface MountedRow {
  readonly state: HarnessState;
  readonly harness: TeamPageHarness;
  readonly callbacks: RowCallbacks;
  readonly view: (next: RowView) => ReactElement;
  readonly rendered: RenderResult;
}

/** A call a test holds open until it releases it. */
interface HeldCall {
  readonly reached: Promise<void>;
  readonly release: () => void;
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
    networkPolicy: null,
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

function asInput(element: HTMLElement): HTMLInputElement {
  if (!(element instanceof HTMLInputElement)) {
    throw new Error("Expected an HTMLInputElement");
  }
  return element;
}

function mountRow(initial: RowView): MountedRow {
  const state: HarnessState = {
    versions: [version(VERSION_1_ID, 1, true)],
    destroyAnswers: [{ outcome: "revoked" }],
    destroyCalls: [],
    putAnswer: authnAnswer(200, { delivery: CLEAN_DELIVERY }),
    putBodies: [],
  };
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
    "environment.secrets.versions": () => ({
      versions: [...state.versions],
      removal: null,
    }),
    "environment.secrets.rotation": () => ({
      rotation: null,
      lastVerify: null,
    }),
    "environment.secrets.verify": () => ({ evidence: "probe_accepted" }),
    "environment.secrets.destroy": (params) => {
      state.destroyCalls.push({
        secretId: params.secretId,
        versionId: params.versionId,
      });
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
    onDismissNotice: vi.fn<() => void>(),
    onNotice: vi.fn<(secretId: string, text: string) => void>(),
    onDelivery:
      vi.fn<(secretId: string, delivery: SandboxSecretDelivery) => void>(),
    onDeliverySuperseded: vi.fn<(secretId: string) => void>(),
    onChanged: vi.fn<() => void>(),
    onRowPanelOpenChange: vi.fn<(secretId: string, open: boolean) => void>(),
  };
  const view = (next: RowView): ReactElement => (
    <ul>
      <SecretEnvironmentRow
        secret={next.secret}
        access={next.access}
        accessStale={next.accessStale}
        onRefreshAccess={callbacks.onRefreshAccess}
        client={requireTeamHostClient()}
        configurationName={ENV_LABEL}
        networkPolicy={next.networkPolicy}
        notice={null}
        deliveryFailed={next.deliveryFailed}
        onNotice={callbacks.onNotice}
        onDismissNotice={callbacks.onDismissNotice}
        onDelivery={callbacks.onDelivery}
        onDeliverySuperseded={callbacks.onDeliverySuperseded}
        onChanged={callbacks.onChanged}
        onRowPanelOpenChange={callbacks.onRowPanelOpenChange}
      />
    </ul>
  );
  const rendered = render(view(initial), { wrapper: harness.Wrapper });
  return { state, harness, callbacks, view, rendered };
}

/** Holds the first call of `key` until the test releases it. */
function holdFirstCall(harness: TeamPageHarness, key: string): HeldCall {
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
  let held = false;
  harness.cloudResponses.set(key, async (request) => {
    if (!held) {
      held = true;
      markReached();
      await gate;
    }
    return answer(request);
  });
  return { reached, release };
}

function theRow(): HTMLElement {
  return screen.getByTestId("secret-environment-row");
}

async function openMenuAction(
  user: UserEvent,
  actionTestId: string,
): Promise<void> {
  await user.click(within(theRow()).getByTestId("secret-row-menu"));
  await user.click(await screen.findByTestId(actionTestId));
}

/** Opens Domain limits and waits for its fields to be usable. */
async function openLimits(user: UserEvent): Promise<HTMLElement> {
  await openMenuAction(user, "secret-row-domain-limits");
  const panel = await within(theRow()).findByTestId("secret-row-access-panel");
  await waitFor(() => {
    expect(
      within(panel)
        .getByTestId("secret-access-add-pattern")
        .hasAttribute("disabled"),
    ).toBe(false);
  });
  return panel;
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
  resetTeamPageHarness();
  useAuthStore.setState({ status: "signed-out" });
});

describe("SecretEnvironmentRow", () => {
  it("removes the key itself, asks again when its value changed, and closes only on revoked", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));
    mounted.state.destroyAnswers = [
      { outcome: "destroyed", destroyedAt: ADDED_AT },
      { outcome: "revoked" },
    ];

    await openMenuAction(user, "secret-row-remove");
    const confirm = await screen.findByTestId("secret-remove-confirm");
    await waitFor(() => {
      expect(confirm.hasAttribute("disabled")).toBe(false);
    });

    // The value is replaced while the panel is open.
    mounted.state.versions = [
      version(VERSION_2_ID, 2, true),
      version(VERSION_1_ID, 1, false),
    ];
    await user.click(confirm);
    expect((await screen.findByTestId("secret-remove-error")).textContent).toBe(
      SECRET_REMOVE_VERSION_CHANGED,
    );
    expect(mounted.state.destroyCalls).toEqual([]);

    // Confirmed again: the current value is removed, and an older one is not success.
    await user.click(screen.getByTestId("secret-remove-confirm"));
    await waitFor(() => {
      expect(screen.getByTestId("secret-remove-error").textContent).toBe(
        SECRET_REMOVE_NOT_CURRENT,
      );
    });
    expect(mounted.state.destroyCalls).toEqual([
      { secretId: SECRET_ID, versionId: VERSION_2_ID },
    ]);
    expect(screen.queryByTestId("secret-inline-delete-panel")).not.toBeNull();

    await user.click(screen.getByTestId("secret-remove-confirm"));
    await waitFor(() => {
      expect(screen.queryByTestId("secret-inline-delete-panel")).toBeNull();
    });
    expect(mounted.state.destroyCalls).toHaveLength(2);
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

    const panel = await openLimits(user);
    expect(mounted.callbacks.onRefreshAccess).toHaveBeenCalledTimes(1);
    await typeInto(user, patternInputs(panel)[0], "mine.example.com");
    await user.click(saveButton(panel));

    expect((await screen.findByTestId("secret-access-error")).textContent).toBe(
      SECRET_ACCESS_CONFLICT_MESSAGE.secret_access_stale,
    );
    expect(mounted.state.putBodies).toEqual([
      { accessRevision: 1, destinationPatterns: ["mine.example.com"] },
    ]);
    expect(mounted.callbacks.onRefreshAccess).toHaveBeenCalledTimes(2);

    // The conflict itself drops the unsaved draft, before any new read lands.
    expect(
      patternInputs(screen.getByTestId("secret-row-access-panel")).map(
        (input) => input.value,
      ),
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

    const panel = await openLimits(user);
    const input = patternInputs(panel)[0];
    await typeInto(user, input, "not a domain");
    expect(
      within(panel).getByTestId("secret-access-pattern-preview").textContent,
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
    const held = holdFirstCall(mounted.harness, PUT_KEY);

    const panel = await openLimits(user);
    await typeInto(user, patternInputs(panel)[0], "slow.example.com");
    await user.click(saveButton(panel));
    await held.reached;

    const menu = within(theRow()).getByTestId("secret-row-menu");
    expect(menu.hasAttribute("disabled")).toBe(true);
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
      within(theRow()).getByTestId("secret-row-menu").hasAttribute("disabled"),
    ).toBe(false);
  });

  it("refuses numeric and 0x domains and saves real names made of hex letters as limits", async () => {
    const user = userEvent.setup();
    const mounted = mountRow(environmentView({}));

    const panel = await openLimits(user);
    const input = patternInputs(panel)[0];
    for (const refused of ["0x7f.1", "1.2.3.4"]) {
      await typeInto(user, input, refused);
      expect(
        within(panel).getByTestId("secret-access-pattern-preview").textContent,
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

  it("states what sandboxes can reach once, for warn and enforce, listed or not", async () => {
    const user = userEvent.setup();
    const listed = ["api.weather.example", "other.example"];
    const mounted = mountRow(
      environmentView({ networkPolicy: { mode: "warn", allow: listed } }),
    );
    const panel = await openLimits(user);
    await user.click(
      within(panel).getByRole("button", { name: "View allowed domains" }),
    );
    const reach = (): string =>
      within(panel).getByTestId("secret-allowed-domains-reach").textContent;
    const body = (): HTMLElement =>
      within(panel).getByTestId("secret-allowed-domains-body");

    expect(reach()).toBe(
      `Sandboxes in ${ENV_LABEL} can reach any public domain. Some examples:`,
    );
    expect(within(body()).getAllByRole("listitem")).toHaveLength(2);
    expect(within(body()).getAllByText(/can reach/)).toHaveLength(1);

    mounted.rendered.rerender(
      mounted.view(
        environmentView({ networkPolicy: { mode: "warn", allow: [] } }),
      ),
    );
    expect(reach()).toBe(
      `Sandboxes in ${ENV_LABEL} can reach any public domain.`,
    );
    expect(within(body()).queryAllByRole("listitem")).toHaveLength(0);

    mounted.rendered.rerender(
      mounted.view(
        environmentView({ networkPolicy: { mode: "enforce", allow: listed } }),
      ),
    );
    expect(reach()).toBe(
      `Sandboxes in ${ENV_LABEL} can reach only these domains:`,
    );
    expect(within(body()).getAllByRole("listitem")).toHaveLength(2);

    mounted.rendered.rerender(
      mounted.view(
        environmentView({ networkPolicy: { mode: "enforce", allow: [] } }),
      ),
    );
    expect(reach()).toBe(`Sandboxes in ${ENV_LABEL} can't reach any domain.`);
    expect(within(body()).queryAllByRole("listitem")).toHaveLength(0);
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
    expect(
      within(row).getByTestId("secret-row-menu").hasAttribute("disabled"),
    ).toBe(true);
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

  it("re-reads the limits and reports a superseded delivery when Retry meets a newer revision, without a message", async () => {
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
    expect(mounted.callbacks.onRefreshAccess).toHaveBeenCalledTimes(1);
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
