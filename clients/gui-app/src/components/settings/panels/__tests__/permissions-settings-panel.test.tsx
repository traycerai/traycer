import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetRulesEditForTests } from "@/components/settings/panels/permissions/rules-edit-store";
import type {
  HostScope,
  HostScopeSelection,
} from "@/components/settings/host-scope/use-host-scope";
import {
  hostScopeFixture,
  hostScopeOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import type { EnvironmentHostBinding } from "@traycer/protocol/host/environment/contracts";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import {
  ApprovalsSettingsPanel,
  PermissionsSettingsPanel,
} from "@/components/settings/panels/permissions-settings-panel";
import type { PendingRuleDraft } from "@/components/settings/panels/auto-policy-document";
import { settingsHostSelection } from "@/stores/settings/__tests__/settings-host-scope-test-support";
import { personalPoolSource } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useSettingsSearchStore } from "@/stores/settings/settings-search-store";
import {
  armSettingsOpenIntent,
  resetSettingsOpenIntentForTests,
  useSettingsOpenIntentStore,
} from "@/stores/tabs/settings-open-intent-store";
import * as systemModalBridge from "@/stores/tabs/system-tab-modal-bridge";
import type { SettingsRuleDraft } from "@/stores/tabs/system-overlay-types";

// The panel is host-scoped, so it reads `useHostScope`; mocked at that
// boundary, as the shell panel suite does.
const scopeOverrides = vi.hoisted((): { current: Partial<HostScope> } => ({
  current: {},
}));
type PlacementFixture =
  | { readonly kind: "own_settings" }
  | { readonly kind: "pending" }
  | { readonly kind: "failed"; readonly retry: () => void }
  | {
      readonly kind: "binding";
      readonly query: {
        readonly isError: boolean;
        readonly data?: EnvironmentHostBinding;
      };
    };

const placementFixtures = vi.hoisted(
  (): {
    readonly byHostId: Map<string, PlacementFixture>;
    readonly fallback: { current: { readonly kind: "pending" } };
  } => ({ byHostId: new Map(), fallback: { current: { kind: "pending" } } }),
);

function bindingPlacement(
  hostId: string,
  environmentId: string,
  ownerKind: EnvironmentHostBinding["environment"]["ownerKind"],
): PlacementFixture {
  const personal = ownerKind === "user";
  return {
    kind: "binding",
    query: {
      isError: false,
      data: {
        hostId,
        environment: {
          environmentId,
          ownerKind,
          ownerId: personal ? "user-me" : "team-a",
          roomId: personal ? "room-personal" : "room-a",
          label: personal ? "Personal" : "Acme",
        },
        explicit: true,
        enrolledByUserId: "user-me",
        canUnbind: false,
      },
    },
  };
}
const requesterFixture = vi.hoisted((): { current: string | null } => ({
  current: null,
}));
const physicalHostFixture = vi.hoisted((): { current: string | null } => ({
  current: null,
}));
const readinessFixture = vi.hoisted((): { current: boolean } => ({
  current: true,
}));
vi.mock("@/components/settings/host-scope/use-host-scope", () => {
  const useHostScope = () => hostScopeFixture(scopeOverrides.current);
  const useHostScopeFor = (selection: HostScopeSelection) => {
    const overrides = scopeOverrides.current;
    const hostId = selection.scopedHostId ?? overrides.hostId ?? null;
    const host =
      hostId === null
        ? overrides.host
        : (overrides.hosts?.find((option) => option.hostId === hostId) ??
          (overrides.host?.hostId === hostId ? overrides.host : null));
    return hostScopeFixture({ ...overrides, host, hostId });
  };
  return {
    useHostScope,
    useHostScopeFor,
    usePersonalHostScope: useHostScope,
  };
});
vi.mock("@/hooks/environment/use-environment-host-read-query", () => ({
  useEnvironmentHostReadQuery: (_client: unknown, hostId: string | null) =>
    hostId === null
      ? placementFixtures.fallback.current
      : (placementFixtures.byHostId.get(hostId) ??
        placementFixtures.fallback.current),
}));
vi.mock("@/hooks/host/use-requester-host-id", () => ({
  useRequesterHostId: () => requesterFixture.current,
}));
vi.mock("@/hooks/host/use-reactive-local-host-id", () => ({
  useReactiveLocalHostId: () => physicalHostFixture.current,
}));
vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({ canExecute: readinessFixture.current }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => ({}),
}));
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => null,
}));
vi.mock("@/components/settings/environment/environment-host-binding", () => ({
  EnvironmentHostBinding: (props: {
    readonly children: ReactNode;
  }): ReactNode => props.children,
}));
vi.mock("@/components/settings/environment/team-pick-label", () => ({
  useConfigurationName: () => "Acme",
}));
vi.mock(
  "@/components/settings/personal/personal-page-frame",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/settings/personal/personal-page-frame")
    >()),
    PersonalPageHeaderStatus: (): null => null,
    PersonalPermissionsComputerStatus: (props: {
      readonly children: ReactNode;
    }): ReactNode => props.children,
  }),
);

// The real carry, observed: the mock records the call and forwards it, so the
// scope store is what proves "carried" and "not carried".
const carryMock = vi.hoisted(() => vi.fn<(hostId: string | null) => void>());
const carryForwards = vi.hoisted((): { current: boolean } => ({
  current: true,
}));
vi.mock(
  "@/components/settings/host-scope/carry-viewed-host-into-settings",
  async (importOriginal) => {
    const original =
      await importOriginal<
        typeof import("@/components/settings/host-scope/carry-viewed-host-into-settings")
      >();
    return {
      carryViewedHostIntoSettingsScope: (hostId: string | null) => {
        carryMock(hostId);
        if (carryForwards.current) {
          original.carryViewedHostIntoSettingsScope(hostId);
        }
      },
    };
  },
);

// The three host-scoped tab bodies have their own suites; here they are
// markers, so the panel's routing is what is under test.
const rulesProps = vi.hoisted(
  (): { current: ReadonlyArray<PendingRuleDraft> } => ({ current: [] }),
);
// The Judge stub notes the scope it rendered under, so a body mounting against
// the machine the page is leaving is observable.
const judgeRenderedUnder = vi.hoisted(
  (): { current: Array<string | null> } => ({ current: [] }),
);
vi.mock("@/components/settings/panels/permissions/judge-tab", () => ({
  JudgeTab: (): ReactNode => {
    judgeRenderedUnder.current.push(settingsHostSelection()?.hostId ?? null);
    return <div data-testid="judge-body" />;
  },
}));
vi.mock("@/components/settings/panels/permissions/rules-tab", () => ({
  RulesTab: (props: {
    readonly active: boolean;
    readonly drafts: ReadonlyArray<PendingRuleDraft>;
  }): ReactNode => {
    rulesProps.current = props.drafts;
    // Local state, as the real editor's unsaved text is: a remount loses it.
    const [text, setText] = useState("pristine");
    return (
      <div data-testid="rules-body">
        <span data-testid="rules-text">{text}</span>
        <button type="button" onClick={() => setText("UNSAVED EDIT")}>
          stub edit
        </button>
      </div>
    );
  },
}));
vi.mock("@/components/settings/panels/permissions/activity-tab", () => ({
  ActivityTab: (props: {
    readonly onAllowFromNowOn: ((draft: SettingsRuleDraft) => void) | null;
    readonly onFixInJudge: () => void;
  }): ReactNode => (
    <div data-testid="activity-body">
      {props.onAllowFromNowOn === null ? null : (
        <button
          type="button"
          onClick={() =>
            props.onAllowFromNowOn?.({
              section: "allow",
              text: "from activity",
            })
          }
        >
          stub allow
        </button>
      )}
      <button type="button" onClick={props.onFixInJudge}>
        stub fix
      </button>
    </div>
  ),
}));

// The selected policy has its own service-read suite; here it marks its page slot.
vi.mock("@/components/settings/environment/team-permissions", () => ({
  EnvironmentPolicy: (): ReactNode => <div data-testid="environment-policy" />,
}));

// A team's switch reads and writes through the pool; both are markers here, as
// the team's own suite owns them.
vi.mock("@/hooks/environment/team/use-browser-access-query", () => ({
  useEnvironmentBrowserAccessQuery: () => ({
    isPending: false,
    data: { agentAccess: true },
  }),
}));
vi.mock("@/hooks/environment/team/use-configuration-item-mutations", () => ({
  useConfigurationItemMutations: () => ({
    put: { mutate: vi.fn(), isPending: false, data: undefined },
  }),
}));

const initialInnerWidth = window.innerWidth;

beforeEach(() => {
  scopeOverrides.current = {};
  carryMock.mockReset();
  carryForwards.current = true;
  useSettingsEnvironmentPickStore.setState({ pick: null, acts: 0 });
  judgeRenderedUnder.current = [];
  rulesProps.current = [];
  useSettingsHostScopeStore.getState().reset();
  placementFixtures.byHostId.clear();
  placementFixtures.fallback.current = { kind: "pending" };
  requesterFixture.current = null;
  physicalHostFixture.current = null;
  readinessFixture.current = true;
  useSettingsSearchStore.setState({ pendingReveal: null });
  resetSettingsOpenIntentForTests();
  resetRulesEditForTests();
});

afterEach(() => {
  cleanup();
  resetRulesEditForTests();
  window.innerWidth = initialInnerWidth;
});

function armIntent(overrides: {
  readonly section?: "permissions" | "approvals";
  readonly tab: string | null;
  readonly draft: SettingsRuleDraft | null;
  readonly hostId: string | null;
}): void {
  armSettingsOpenIntent({
    section: "permissions",
    resetToGeneral: false,
    ...overrides,
  });
}

/**
 * Whether the element, or an ancestor, is hidden: a concealed `Activity`, or
 * an inactive tab pane (whose Tailwind `hidden` class jsdom does not apply).
 */
function isConcealed(element: HTMLElement): boolean {
  for (
    let node: HTMLElement | null = element;
    node !== null;
    node = node.parentElement
  ) {
    if (
      node.hidden ||
      node.getAttribute("data-state") === "inactive" ||
      getComputedStyle(node).display === "none"
    ) {
      return true;
    }
  }
  return false;
}

/** The connecting notices on screen; the force-mounted Rules pane keeps a hidden one. */
function shownConnectingNotices(): ReadonlyArray<HTMLElement> {
  return screen
    .queryAllByTestId("host-scope-connecting")
    .filter((notice) => !isConcealed(notice));
}

function activeTabTestId(): string | null {
  const active = screen
    .getAllByRole("tab")
    .find((tab) => tab.getAttribute("data-state") === "active");
  return active?.getAttribute("data-testid") ?? null;
}

describe("PermissionsSettingsPanel", () => {
  it("renders five tab triggers, each carrying its settings anchor", () => {
    render(<PermissionsSettingsPanel />);

    for (const [tab, label] of [
      ["modes", "Modes"],
      ["judge", "Judge"],
      ["activity", "Activity"],
      ["allowed", "Allowed"],
      ["browser", "Browser"],
    ] as const) {
      const trigger = screen.getByTestId(`permissions-tab-${tab}`);
      expect(trigger.textContent).toBe(label);
      expect(trigger.getAttribute("data-settings-anchor")).toBe(
        `permissions-tab-${tab}`,
      );
    }
    expect(screen.getAllByRole("tab")).toHaveLength(5);
  });

  it("shows the Browser agent access switch on its tab and keeps the visited tab hidden", async () => {
    const user = userEvent.setup();
    render(<PermissionsSettingsPanel />);

    expect(screen.queryByTestId("settings-browser-agent-access")).toBeNull();

    await user.click(screen.getByTestId("permissions-tab-browser"));
    expect(activeTabTestId()).toBe("permissions-tab-browser");
    const group = screen.getByTestId("settings-browser-agent-access");
    expect(group.textContent).toContain("Browser agent access");
    expect(
      within(group).getByRole("switch", {
        name: "Let agents use the in-app browser",
      }),
    ).toBeTruthy();

    await user.click(screen.getByTestId("permissions-tab-judge"));
    expect(
      isConcealed(screen.getByTestId("settings-browser-agent-access")),
    ).toBe(true);
  });

  it("starts on Modes", () => {
    render(<PermissionsSettingsPanel />);

    expect(activeTabTestId()).toBe("permissions-tab-modes");
  });

  describe("the page subtitle", () => {
    afterEach(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: null,
        defaultPick: PERSONAL_PICK,
      });
    });

    it("says what the person's agents may do across computers and sandboxes", () => {
      useSettingsEnvironmentPickStore.setState({ pick: PERSONAL_PICK });
      render(<PermissionsSettingsPanel />);

      expect(
        screen.getByText(
          "What your agents may do without asking, on every computer and sandbox running Personal.",
        ),
      ).not.toBeNull();
    });

    it("keeps the general subtitle on a computer's own row", () => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "MacBook Pro" },
      });
      render(<PermissionsSettingsPanel />);

      expect(
        screen.getByText(
          "How much an agent may do on its own, and who reviews the rest.",
        ),
      ).not.toBeNull();
      expect(screen.queryByText(/running Personal/)).toBeNull();
    });
  });

  describe("with Personal selected", () => {
    beforeEach(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: PERSONAL_PICK,
        defaultPick: PERSONAL_PICK,
      });
    });

    afterEach(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: null,
        defaultPick: PERSONAL_PICK,
      });
    });

    function renderPersonalSource(page: ReactNode) {
      return render(
        <ConfigurationSourceContext.Provider value={personalPoolSource()}>
          {page}
        </ConfigurationSourceContext.Provider>,
      );
    }

    it("keeps Browser available and hides the empty Rules tab without a matching computer", async () => {
      scopeOverrides.current = { host: null, hostId: null, hosts: [] };
      physicalHostFixture.current = null;
      requesterFixture.current = null;
      renderPersonalSource(<PermissionsSettingsPanel />);

      expect(screen.queryByTestId("permissions-tab-rules")).toBeNull();
      await userEvent.click(screen.getByTestId("permissions-tab-browser"));
      expect(activeTabTestId()).toBe("permissions-tab-browser");
      expect(
        screen.getByTestId("settings-browser-agent-access"),
      ).not.toBeNull();
    });

    it("clears a held named-host Connecting view when the same Personal pick is repeated", async () => {
      const host = hostScopeOptionFixture({
        hostId: "host-b",
        name: "Studio",
        isLocalMachine: false,
        connectable: false,
      });
      scopeOverrides.current = {
        host: null,
        hostId: null,
        hosts: [host],
        status: "connecting",
        isLoading: true,
      };
      placementFixtures.byHostId.set("host-b", { kind: "pending" });
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      renderPersonalSource(<PermissionsSettingsPanel />);

      expect(shownConnectingNotices()).toHaveLength(1);
      expect(useSettingsOpenIntentStore.getState().intent).not.toBeNull();

      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
      });

      await waitFor(() => {
        expect(shownConnectingNotices()).toHaveLength(0);
        expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      });
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
    });

    it("keeps account Rules, without the Team policy editor, on a matching Personal computer", () => {
      const host = hostScopeOptionFixture({
        hostId: "host-a",
        name: "MacBook Pro",
      });
      scopeOverrides.current = { host, hostId: "host-a", hosts: [host] };
      physicalHostFixture.current = "host-a";
      requesterFixture.current = "host-a";
      placementFixtures.byHostId.set(
        "host-a",
        bindingPlacement("host-a", "env-personal", "user"),
      );
      renderPersonalSource(<ApprovalsSettingsPanel />);
      expect(screen.getByTestId("rules-body")).not.toBeNull();
      expect(screen.queryByTestId("environment-policy")).toBeNull();
    });
  });

  describe("Modes with no usable host", () => {
    it("renders and works while the scope is connecting", () => {
      scopeOverrides.current = { status: "connecting" };
      render(<PermissionsSettingsPanel />);

      expect(screen.getByText(/New conversations start in/)).not.toBeNull();
      expect(screen.getByText("This app only")).not.toBeNull();
    });

    it("renders with no host at all", () => {
      scopeOverrides.current = { host: null };
      render(<PermissionsSettingsPanel />);

      expect(screen.getByText(/New conversations start in/)).not.toBeNull();
    });
  });

  describe("while the host is connecting", () => {
    beforeEach(() => {
      scopeOverrides.current = { status: "connecting" };
    });

    it("holds Judge and Activity behind the connecting copy", async () => {
      const user = userEvent.setup();
      render(<PermissionsSettingsPanel />);

      // The gate holds a body inside a hidden `Activity`, so "not shown" is
      // concealed rather than absent.
      await user.click(screen.getByTestId("permissions-tab-judge"));
      expect(shownConnectingNotices()).toHaveLength(1);
      expect(isConcealed(screen.getByTestId("judge-body"))).toBe(true);

      await user.click(screen.getByTestId("permissions-tab-activity"));
      expect(shownConnectingNotices()).toHaveLength(1);
      expect(isConcealed(screen.getByTestId("activity-body"))).toBe(true);
    });
  });

  describe("the open intent", () => {
    it("opens Judge for tab: judge", () => {
      armIntent({ tab: "judge", draft: null, hostId: null });
      render(<PermissionsSettingsPanel />);

      expect(activeTabTestId()).toBe("permissions-tab-judge");
      expect(screen.getByTestId("judge-body")).not.toBeNull();
    });

    it("hands an approval draft to the rules editor", () => {
      armIntent({
        section: "approvals",
        tab: null,
        draft: { section: "allow", text: "Run the linter" },
        hostId: null,
      });
      render(<ApprovalsSettingsPanel />);

      expect(screen.getByRole("heading", { name: "Approvals" })).toBeTruthy();
      expect(rulesProps.current).toEqual([
        { id: 1, draft: { section: "allow", text: "Run the linter" } },
      ]);
    });

    it("does not remount Rules when the intent names the host Settings already follows", async () => {
      const user = userEvent.setup();
      physicalHostFixture.current = "host-a";
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "MacBook Pro" },
      });
      scopeOverrides.current = { hostId: "host-a" };
      render(<ApprovalsSettingsPanel />);
      await user.click(screen.getByRole("button", { name: "stub edit" }));
      expect(screen.getByTestId("rules-text").textContent).toBe("UNSAVED EDIT");

      act(() => {
        armIntent({
          section: "approvals",
          tab: null,
          draft: { section: "allow", text: "second draft" },
          hostId: "host-a",
        });
      });

      expect(screen.getByTestId("rules-text").textContent).toBe("UNSAVED EDIT");
    });

    it("keeps a later Local pick when a named host intent is pending", () => {
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK);
      render(<PermissionsSettingsPanel />);

      expect(carryMock).not.toHaveBeenCalledWith("host-b");
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        PERSONAL_PICK,
      );
      expect(judgeRenderedUnder.current).toEqual([]);
    });

    it("does not carry a host when the intent names none", () => {
      armIntent({ tab: "judge", draft: null, hostId: null });
      render(<PermissionsSettingsPanel />);

      expect(settingsHostSelection()?.hostId ?? null).toBeNull();
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
    });

    it("waits for a named host's environment without carrying or mounting Judge", () => {
      scopeOverrides.current = {
        host: null,
        hostId: null,
        status: "connecting",
        isLoading: true,
      };
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      render(<PermissionsSettingsPanel />);

      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
      expect(shownConnectingNotices()).toHaveLength(1);
      expect(judgeRenderedUnder.current).toEqual([]);
      expect(useSettingsOpenIntentStore.getState().intent).not.toBeNull();
    });
  });

  describe("with a team picked", () => {
    const TEAM_PICK = { kind: "team", environmentId: "env-a" } as const;
    type PoolConfigurationSource = Extract<
      ConfigurationSource,
      { readonly kind: "pool" }
    >;

    const POOL: PoolConfigurationSource = {
      kind: "pool",
      configuration: "team",
      environmentId: "env-a",
      roomId: "room-a",
      providerHandle: "handle-a",
      effectiveRole: "admin",
    };

    function teamSource(environmentId: string): PoolConfigurationSource {
      return {
        ...POOL,
        environmentId,
        effectiveRole: environmentId === "env-b" ? "viewer" : "admin",
      };
    }

    /** `PersonalPageFrame`'s rule: the team's source while a team is picked. */
    function PickedSource(props: { readonly children: ReactNode }): ReactNode {
      const pick = useEnvironmentPick();
      return pick.kind === "team" ? (
        <ConfigurationSourceContext.Provider
          value={teamSource(pick.environmentId)}
        >
          {props.children}
        </ConfigurationSourceContext.Provider>
      ) : (
        props.children
      );
    }

    function renderPicked(page: ReactNode) {
      return render(<PickedSource>{page}</PickedSource>);
    }

    beforeEach(() => {
      const windowHost = hostScopeOptionFixture({
        hostId: "host-a",
        name: "MacBook Pro",
      });
      scopeOverrides.current = {
        host: windowHost,
        hosts: [
          windowHost,
          hostScopeOptionFixture({
            hostId: "host-b",
            name: "Studio",
            isLocalMachine: false,
          }),
        ],
      };
      useSettingsEnvironmentPickStore.setState({
        pick: TEAM_PICK,
        defaultPick: PERSONAL_PICK,
      });
      requesterFixture.current = "host-a";
    });

    afterEach(() => {
      useSettingsEnvironmentPickStore.setState({
        pick: null,
        defaultPick: PERSONAL_PICK,
      });
    });

    it("shows the unified Permissions tabs while the Team remains selected", () => {
      renderPicked(<PermissionsSettingsPanel />);

      expect(screen.queryByTestId("permissions-tab-rules")).toBeNull();
      expect(screen.getByTestId("permissions-tab-browser")).not.toBeNull();
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
    });

    it("shows the Allowed and Activity tabs, as Judge, only when the Team's matching computer is this window's, with no account-rule draft from Activity", async () => {
      physicalHostFixture.current = "host-a";
      placementFixtures.byHostId.set(
        "host-a",
        bindingPlacement("host-a", "env-a", "organization"),
      );
      renderPicked(<PermissionsSettingsPanel />);

      expect(screen.getByTestId("permissions-tab-allowed")).not.toBeNull();
      expect(screen.getByTestId("permissions-tab-judge")).not.toBeNull();
      await userEvent.click(screen.getByTestId("permissions-tab-activity"));
      expect(screen.getByTestId("activity-body")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "stub allow" })).toBeNull();
    });

    it("hides the Allowed tab while following a remote computer with a matching Team binding", () => {
      scopeOverrides.current = { hostId: "host-b" };
      requesterFixture.current = "host-b";
      placementFixtures.byHostId.set(
        "host-b",
        bindingPlacement("host-b", "env-a", "organization"),
      );
      renderPicked(<PermissionsSettingsPanel />);

      expect(screen.queryByTestId("permissions-tab-allowed")).toBeNull();
      expect(screen.queryByTestId("permissions-tab-activity")).toBeNull();
      expect(screen.queryByTestId("permissions-tab-rules")).toBeNull();
    });

    it("shows the selected policy in Rules and Browser in its tab", async () => {
      const view = renderPicked(<ApprovalsSettingsPanel />);
      expect(screen.getByTestId("environment-policy")).not.toBeNull();
      view.rerender(
        <PickedSource>
          <PermissionsSettingsPanel />
        </PickedSource>,
      );
      await userEvent.click(screen.getByTestId("permissions-tab-browser"));
      const group = screen.getByTestId("settings-browser-agent-access");
      expect(group.textContent).toContain("Browser agent access");
      expect(
        within(group)
          .getByRole("switch", { name: "Let agents use the in-app browser" })
          .getAttribute("aria-checked"),
      ).toBe("true");
      expect(
        screen
          .getByTestId("permissions-tab-browser")
          .getAttribute("data-settings-anchor"),
      ).toBe("permissions-tab-browser");
    });

    it("keeps the matched Team service page available while its named computer is away", async () => {
      const awayHost = hostScopeOptionFixture({
        hostId: "host-b",
        name: "Studio",
        isLocalMachine: false,
        connectable: false,
      });
      scopeOverrides.current = {
        host: awayHost,
        hosts: [awayHost],
        hostId: "host-b",
        status: "unreachable",
      };
      physicalHostFixture.current = "host-b";
      requesterFixture.current = "host-b";
      readinessFixture.current = false;
      placementFixtures.byHostId.set(
        "host-b",
        bindingPlacement("host-b", "env-a", "organization"),
      );
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      const view = renderPicked(<PermissionsSettingsPanel />);

      await waitFor(() =>
        expect(useSettingsOpenIntentStore.getState().intent).toBeNull(),
      );
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(screen.queryByTestId("permissions-tab-judge")).toBeNull();
      expect(screen.queryByTestId("judge-body")).toBeNull();

      view.rerender(
        <PickedSource>
          <ApprovalsSettingsPanel />
        </PickedSource>,
      );
      expect(screen.getByTestId("environment-policy")).not.toBeNull();
      expect(screen.queryByTestId("rules-body")).toBeNull();
      view.rerender(
        <PickedSource>
          <PermissionsSettingsPanel />
        </PickedSource>,
      );
      await userEvent.click(screen.getByTestId("permissions-tab-browser"));
      expect(
        screen.getByTestId("settings-browser-agent-access"),
      ).not.toBeNull();
      expect(rulesProps.current).toEqual([]);
    });

    it.each([
      ["pending", { kind: "pending" as const }],
      ["failed", { kind: "failed" as const, retry: () => undefined }],
    ])(
      "does not change the selected Team or mount Judge while the remote binding is %s",
      (state, remotePlacement) => {
        placementFixtures.byHostId.set(
          "host-a",
          bindingPlacement("host-a", "env-a", "organization"),
        );
        placementFixtures.byHostId.set("host-b", remotePlacement);
        armIntent({ tab: "judge", draft: null, hostId: "host-b" });
        renderPicked(<PermissionsSettingsPanel />);

        expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
          TEAM_PICK,
        );
        if (state === "pending") {
          expect(shownConnectingNotices()).toHaveLength(1);
          expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
        } else {
          expect(screen.getByRole("status").textContent).toContain(
            "Couldn't read this computer's environment.",
          );
          expect(screen.getByRole("button", { name: "Retry" })).not.toBeNull();
        }
        expect(judgeRenderedUnder.current).toEqual([]);
        expect(useSettingsOpenIntentStore.getState().intent).not.toBeNull();
      },
    );

    it("keeps a team picked after the open that named a machine", () => {
      const later = { kind: "team", environmentId: "env-c" } as const;
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      useSettingsEnvironmentPickStore.getState().setPick(later);
      renderPicked(<PermissionsSettingsPanel />);

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(later);
      expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    });

    it("consumes a same-host Team intent once without changing the selected source", () => {
      physicalHostFixture.current = "host-a";
      placementFixtures.byHostId.set(
        "host-a",
        bindingPlacement("host-a", "env-a", "organization"),
      );
      armIntent({
        section: "approvals",
        tab: null,
        draft: null,
        hostId: "host-a",
      });
      renderPicked(<ApprovalsSettingsPanel />);

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual(
        TEAM_PICK,
      );
      expect(screen.getByRole("heading", { name: "Approvals" })).toBeTruthy();
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(screen.getByTestId("environment-policy")).not.toBeNull();
      expect(screen.queryByTestId("rules-body")).toBeNull();
      expect(carryMock).toHaveBeenCalledWith("host-a");
    });

    it.each([null, "physical-host-a"] as const)(
      "does not show the window Judge while following a remote computer with a matching Team binding (physical host %s)",
      (physicalHostId) => {
        scopeOverrides.current = { hostId: "host-b" };
        requesterFixture.current = "host-b";
        physicalHostFixture.current = physicalHostId;
        placementFixtures.byHostId.set(
          "host-b",
          bindingPlacement("host-b", "env-a", "organization"),
        );
        renderPicked(<PermissionsSettingsPanel />);

        expect(screen.queryByTestId("permissions-tab-judge")).toBeNull();
        expect(screen.queryByTestId("judge-body")).toBeNull();
      },
    );

    it("keeps the Local account Rules entry usable", async () => {
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "MacBook Pro" },
        defaultPick: PERSONAL_PICK,
      });
      render(<ApprovalsSettingsPanel />);

      expect(screen.getByTestId("rules-body")).not.toBeNull();
      expect(screen.queryByTestId("environment-policy")).toBeNull();
      await userEvent.click(screen.getByRole("button", { name: "stub edit" }));
      expect(screen.getByTestId("rules-text").textContent).toBe("UNSAVED EDIT");
    });
  });

  describe("a settings-search reveal", () => {
    it("switches to Modes for the default-permission row anchor", () => {
      armIntent({ tab: "judge", draft: null, hostId: null });
      render(<PermissionsSettingsPanel />);
      expect(activeTabTestId()).toBe("permissions-tab-judge");

      act(() => {
        useSettingsSearchStore.setState({
          pendingReveal: {
            section: "permissions",
            anchor: "permissions-default-permission-mode",
            requestedAt: 2,
          },
        });
      });

      expect(activeTabTestId()).toBe("permissions-tab-modes");
    });

    it("ignores a reveal for another section", () => {
      useSettingsSearchStore.setState({
        pendingReveal: {
          section: "general",
          anchor: "permissions-tab-rules",
          requestedAt: 1,
        },
      });
      render(<PermissionsSettingsPanel />);

      expect(activeTabTestId()).toBe("permissions-tab-modes");
    });
  });

  describe("tab-to-tab hand-offs from Activity", () => {
    it("requests Approvals with the drafted line from Activity", async () => {
      const openSettings = vi.fn();
      const bridge = vi.spyOn(systemModalBridge, "getSystemTabModalApi");
      bridge.mockReturnValue({
        active: null,
        openSettings,
        openHistory: vi.fn(),
        close: vi.fn(),
        setSection: vi.fn(),
        isOverlayActive: () => false,
      });
      try {
        armIntent({ tab: "activity", draft: null, hostId: null });
        const view = render(<PermissionsSettingsPanel />);
        await userEvent.click(
          screen.getByRole("button", { name: "stub allow" }),
        );
        expect(openSettings).toHaveBeenCalledWith({
          section: "approvals",
          tab: null,
          draft: null,
          hostId: null,
          resetToGeneral: false,
        });
        view.rerender(<ApprovalsSettingsPanel />);
        expect(rulesProps.current).toEqual([
          { id: 1, draft: { section: "allow", text: "from activity" } },
        ]);
      } finally {
        bridge.mockRestore();
      }
    });

    it("Fix in Judge switches to Judge", async () => {
      const user = userEvent.setup();
      armIntent({ tab: "activity", draft: null, hostId: null });
      render(<PermissionsSettingsPanel />);

      await user.click(screen.getByRole("button", { name: "stub fix" }));

      expect(activeTabTestId()).toBe("permissions-tab-judge");
    });
  });

  describe("on a phone", () => {
    const PHONE_TEAM_SOURCE: Extract<
      ConfigurationSource,
      { readonly kind: "pool" }
    > = {
      kind: "pool",
      configuration: "team",
      environmentId: "env-b",
      roomId: "room-b",
      providerHandle: "handle-b",
      effectiveRole: "viewer",
    };

    function PhonePickedSource(props: {
      readonly children: ReactNode;
    }): ReactNode {
      const pick = useEnvironmentPick();
      return pick.kind === "team" ? (
        <ConfigurationSourceContext.Provider
          value={{ ...PHONE_TEAM_SOURCE, environmentId: pick.environmentId }}
        >
          {props.children}
        </ConfigurationSourceContext.Provider>
      ) : (
        props.children
      );
    }

    function renderPhonePicked() {
      return render(
        <PhonePickedSource>
          <PermissionsSettingsPanel />
        </PhonePickedSource>,
      );
    }

    beforeEach(() => {
      window.innerWidth = 500;
    });

    it("replaces the tab bar with one Select carrying the active tab's anchor", () => {
      render(<PermissionsSettingsPanel />);

      expect(screen.queryAllByRole("tab")).toHaveLength(0);
      const select = screen.getByRole("combobox", { name: "Section" });
      expect(select.getAttribute("data-settings-anchor")).toBe(
        "permissions-tab-modes",
      );
    });

    it("moves the anchor to the newly active tab", () => {
      armIntent({ tab: "judge", draft: null, hostId: null });
      render(<PermissionsSettingsPanel />);

      expect(
        screen
          .getByRole("combobox", { name: "Section" })
          .getAttribute("data-settings-anchor"),
      ).toBe("permissions-tab-judge");
    });

    it("waits on Local A for named B, then opens B's Viewer policy without mounting A's Judge", async () => {
      const hostA = hostScopeOptionFixture({
        hostId: "host-a",
        name: "MacBook Pro",
      });
      const hostB = hostScopeOptionFixture({
        hostId: "host-b",
        name: "Studio",
        isLocalMachine: false,
      });
      physicalHostFixture.current = "host-a";
      requesterFixture.current = "host-a";
      scopeOverrides.current = {
        host: hostA,
        hostId: "host-a",
        hosts: [hostA, hostB],
      };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "MacBook Pro" },
      });
      placementFixtures.byHostId.set("host-b", { kind: "pending" });
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      const view = renderPhonePicked();

      expect(shownConnectingNotices()).toHaveLength(1);
      expect(judgeRenderedUnder.current).toEqual([]);
      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "local",
        hostId: "host-a",
        hostName: "MacBook Pro",
      });

      act(() => {
        placementFixtures.byHostId.set(
          "host-b",
          bindingPlacement("host-b", "env-b", "organization"),
        );
        view.rerender(
          <PhonePickedSource>
            <PermissionsSettingsPanel />
          </PhonePickedSource>,
        );
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-b",
      });
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(judgeRenderedUnder.current).toEqual([]);
      view.rerender(
        <PhonePickedSource>
          <ApprovalsSettingsPanel />
        </PhonePickedSource>,
      );
      expect(screen.getByTestId("environment-policy")).not.toBeNull();
      view.rerender(
        <PhonePickedSource>
          <PermissionsSettingsPanel />
        </PhonePickedSource>,
      );
      await userEvent.click(screen.getByRole("combobox", { name: "Section" }));
      await userEvent.click(screen.getByRole("option", { name: "Browser" }));
      expect(screen.getByText("On")).not.toBeNull();
      expect(
        screen.queryByRole("switch", {
          name: "Let agents use the in-app browser",
        }),
      ).toBeNull();
    });

    it("keeps a later Team pick when named B placement resolves", () => {
      const hostA = hostScopeOptionFixture({
        hostId: "host-a",
        name: "MacBook Pro",
      });
      const hostB = hostScopeOptionFixture({
        hostId: "host-b",
        name: "Studio",
        isLocalMachine: false,
      });
      physicalHostFixture.current = "host-a";
      scopeOverrides.current = {
        host: hostA,
        hostId: "host-a",
        hosts: [hostA, hostB],
      };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "host-a", hostName: "MacBook Pro" },
      });
      placementFixtures.byHostId.set("host-b", { kind: "pending" });
      armIntent({ tab: "judge", draft: null, hostId: "host-b" });
      const view = renderPhonePicked();

      act(() => {
        useSettingsEnvironmentPickStore.getState().setPick({
          kind: "team",
          environmentId: "env-c",
        });
      });
      act(() => {
        placementFixtures.byHostId.set(
          "host-b",
          bindingPlacement("host-b", "env-b", "organization"),
        );
        view.rerender(
          <PhonePickedSource>
            <PermissionsSettingsPanel />
          </PhonePickedSource>,
        );
      });

      expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
        kind: "team",
        environmentId: "env-c",
      });
      expect(useSettingsOpenIntentStore.getState().intent).toBeNull();
      expect(judgeRenderedUnder.current).toEqual([]);
    });
  });
});
