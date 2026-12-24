/**
 * The tick boxes, "Select all" and the bar of the real Settings › Sandboxes
 * panel: the control plane and the app's edges are faked, and the list, its
 * rows and their menus run for real.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import {
  mountTeamPage,
  personalPoolSource,
  poolSource,
  requireTeamEnvironmentAuthnBinding,
  requireTeamHostClient,
  resetTeamPageHarness,
  type TeamPageHarness,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";
import {
  createFakeSandboxBinding,
  type FakeSandboxBinding,
} from "@/hooks/sandboxes/__tests__/sandbox-binding-fixture";
import { sandboxSummaryFixture } from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import { sandboxQueryKeys } from "@/lib/query-keys";
import { PERSONAL_PICK } from "@/lib/settings-environment-pages";
import type { SandboxPageConfiguration } from "@/lib/sandboxes/sandbox-row-lines";
import { useAuthStore } from "@/stores/auth/auth-store";
import { resetSandboxesPage } from "@/stores/sandboxes/sandboxes-page-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

const TEAM_ENV = "env-acme";

const mocks = vi.hoisted(() => ({
  binding: null as FakeSandboxBinding | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useHostClient: () => requireTeamHostClient(),
  useHostBinding: () => {
    const authnBinding = requireTeamEnvironmentAuthnBinding();
    if (mocks.binding === null) return authnBinding;
    return {
      ...authnBinding,
      ...mocks.binding,
      directory: authnBinding.directory,
      // The list is cached under its `auth`'s identity, so authn members go onto that object.
      auth: Object.assign(mocks.binding.auth, authnBinding.auth),
    };
  },
}));
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostClient: () => requireTeamHostClient(),
}));
vi.mock("@/hooks/chats/use-cloud-chat-queries", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/chats/use-cloud-chat-queries")
  >()),
  useCloudChatViewerId: () => "u1",
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useRouter: () => null,
  useNavigate: () => () => new Promise<void>(() => undefined),
}));
vi.mock(
  "@/hooks/sandboxes/use-sandbox-configurations",
  async (importOriginal) => {
    const configurations: SandboxPageConfiguration[] = [
      { kind: "personal" },
      {
        kind: "team",
        teamId: "team-1",
        teamName: "Acme",
        environmentId: "env-acme",
      },
    ];
    return {
      ...(await importOriginal<
        typeof import("@/hooks/sandboxes/use-sandbox-configurations")
      >()),
      useSandboxConfigurations: () => ({
        configurations,
        teamEnvironmentIds: new Set(["env-acme"]),
        complete: true,
        personalEnvironmentId: "env-personal",
      }),
      useSandboxWakeString: () => null,
    };
  },
);
vi.mock(
  "@/hooks/sandbox-setup/use-sandbox-setup-reads",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/hooks/sandbox-setup/use-sandbox-setup-reads")
    >()),
    useSandboxSetupData: () => ({ kind: "idle" }),
    useSandboxSetupDecline: () => ({
      isError: false,
      data: { setup: { enabled: true, turnOnCount: 4 }, declined: false },
    }),
  }),
);
vi.mock("@/hooks/host/use-composer-surface-host-pin", () => ({
  useComposerSurfaceHostKey: () => "landing:window-test",
}));
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "laptop",
  useDerivedEffectiveHostId: () => "laptop",
}));
vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHost: () => ({ signInUrl: "https://platform.example.dev/sign-in" }),
  useRunnerHostOrNull: () => ({
    signInUrl: "https://platform.example.dev/sign-in",
  }),
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/stores/tabs/use-system-tab-modal", () => ({
  useSystemTabModalActions: () => ({ close: vi.fn(), openSettings: vi.fn() }),
}));
vi.mock("@/lib/host/fleet-refresh", () => ({ requestFleetRefresh: vi.fn() }));
vi.mock("@/lib/auth-error-toast", () => ({ toastFromAuthError: vi.fn() }));

import { SandboxesSettingsPanel } from "@/components/settings/panels/sandboxes-settings-panel";

function row(id: string, overrides: Partial<SandboxSummary>): SandboxSummary {
  return sandboxSummaryFixture({
    id,
    hostId: `host-${id}`,
    displayName: id,
    state: "suspended",
    ...overrides,
  });
}

/** A row waiting for a machine. */
function waiting(
  id: string,
  overrides: Partial<SandboxSummary>,
): SandboxSummary {
  return row(id, {
    state: "resuming",
    wakeOperationId: "operation-1",
    capacityWait: { operationId: "operation-1", since: 4 },
    ...overrides,
  });
}

/** `box-10` onwards, so their names sort as they count. */
function boxes(count: number): SandboxSummary[] {
  return Array.from({ length: count }, (_, index) =>
    row(`box-${index + 10}`, {}),
  );
}

interface World {
  readonly harness: TeamPageHarness;
  readonly binding: FakeSandboxBinding;
  /** What the next list read answers. */
  rows: readonly SandboxSummary[];
  /** The team's pods, and whether Personal has an Automations host to create. */
  pods: readonly SandboxSummary[];
  unstartedAutomations: boolean;
}

let current: World | null = null;

function world(): World {
  if (current === null) throw new Error("no world");
  return current;
}

function createWorld(): World {
  const binding = createFakeSandboxBinding();
  mocks.binding = binding;
  const harness = mountTeamPage(poolSource("editor"), {
    "host.status": () => new Promise<never>(() => undefined),
    "environment.list": () => ({ environments: [] }),
    "environment.configuration.items": () => ({ items: [] }),
  });
  const next: World = {
    harness,
    binding,
    rows: [],
    pods: [],
    unstartedAutomations: false,
  };
  binding.auth.listSandboxes.mockImplementation(() =>
    Promise.resolve({ kind: "ok", response: { sandboxes: [...next.rows] } }),
  );
  binding.auth.getSandboxAutomation.mockImplementation((environmentId) =>
    Promise.resolve({
      kind: "ok",
      automation: {
        available:
          environmentId === TEAM_ENV
            ? next.pods.length > 0
            : next.unstartedAutomations,
        sandbox: null,
        pods:
          environmentId === TEAM_ENV
            ? next.pods.map((sandbox, ordinal) => ({
                sandbox,
                ordinal,
                liveShells: 0,
                headroom: 4,
              }))
            : [],
      },
    }),
  );
  return next;
}

function panelFor(source: ConfigurationSource) {
  return (
    <ConfigurationSourceContext.Provider value={source}>
      <SandboxesSettingsPanel />
    </ConfigurationSourceContext.Provider>
  );
}

function panel(role: "viewer" | "editor") {
  return panelFor(poolSource(role));
}

async function mount(rows: readonly SandboxSummary[]) {
  world().rows = rows;
  const view = render(panel("editor"), { wrapper: world().harness.Wrapper });
  await screen.findAllByTestId("sandboxes-row");
  return view;
}

/** The list read answers with `rows` from here on, and is read now. */
async function listNow(rows: readonly SandboxSummary[]): Promise<void> {
  world().rows = rows;
  await act(() =>
    world().harness.queryClient.refetchQueries({
      queryKey: sandboxQueryKeys.listAll(),
    }),
  );
}

function names(): string[] {
  return screen
    .queryAllByTestId("sandboxes-row-name")
    .map((node) => node.textContent);
}

function box(name: string): HTMLElement {
  return screen.getByRole("checkbox", { name: `Select ${name}` });
}

function tick(name: string): void {
  fireEvent.click(box(name));
}

/** The ticked rows on the page shown, top to bottom. */
function tickedNames(): string[] {
  return names().filter(
    (name) =>
      screen
        .queryByRole("checkbox", { name: `Select ${name}` })
        ?.getAttribute("aria-checked") === "true",
  );
}

function selectAll(): HTMLElement {
  return screen.getByRole("checkbox", {
    name: "Select all sandboxes on this page",
  });
}

function bar(): HTMLElement | null {
  return screen.queryByTestId("sandboxes-selection-action-bar");
}

/** The bar's Destroy, by what it says it will do. */
function destroySelected(count: number): HTMLElement {
  return screen.getByRole("button", {
    name: `Destroy ${count} selected ${count === 1 ? "sandbox" : "sandboxes"}`,
  });
}

function goToPage(page: number): void {
  fireEvent.click(screen.getByRole("button", { name: `Page ${page}` }));
}

function pickTeam(): void {
  act(() =>
    useSettingsEnvironmentPickStore
      .getState()
      .setPick({ kind: "team", environmentId: TEAM_ENV }),
  );
}

function pickPersonal(): void {
  act(() => useSettingsEnvironmentPickStore.getState().setPick(PERSONAL_PICK));
}

describe("ticking rows of Settings › Sandboxes for a batch Destroy", () => {
  beforeEach(() => {
    resetSandboxesPage();
    useSettingsEnvironmentPickStore.setState({
      pick: null,
      defaultPick: PERSONAL_PICK,
    });
    useAuthStore.setState({
      status: "signed-in",
      contextMetadata: { userId: "u1", username: "ada" },
    });
    current = createWorld();
  });

  afterEach(() => {
    cleanup();
    resetTeamPageHarness();
    mocks.binding = null;
    current = null;
    useAuthStore.setState({ status: "signed-out", contextMetadata: null });
  });

  it("puts a tick box on every row whose menu offers Destroy, awake ones included, and on no other", async () => {
    await mount([
      row("awake", { state: "awake" }),
      row("asleep", {}),
      row("stopped", { state: "stopped" }),
      row("broken", { state: "failed", failureCode: "boom" }),
      row("making", { state: "creating" }),
      row("unpaid", { frozen: true, frozenAt: 1 }),
      row("resuming", { state: "resuming" }),
      waiting("queued", {}),
      waiting("queued-unpaid", { frozen: true, frozenAt: 1 }),
      row("automation-host", { kind: "automation", state: "awake" }),
    ]);
    expect(names()).toHaveLength(10);
    expect(
      screen
        .queryAllByRole("checkbox", { name: /^Select (?!all)/ })
        .map((item) => item.getAttribute("aria-label"))
        .sort(),
    ).toEqual(
      ["asleep", "awake", "broken", "making", "stopped", "unpaid"].map(
        (name) => `Select ${name}`,
      ),
    );
  });

  it("puts no tick box on an Automations host that is not created yet", async () => {
    world().unstartedAutomations = true;
    await mount([row("one", {})]);
    await waitFor(() => expect(names()).toContain("Automations"));

    expect(box("one")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: /^Select Automations/ }),
    ).toBeNull();
  });

  it("puts no tick box on a team's Automations pod", async () => {
    world().pods = [
      row("pod", {
        displayName: "Automations",
        kind: "automation",
        state: "awake",
        environmentId: TEAM_ENV,
      }),
    ];
    pickTeam();
    await mount([
      ...world().pods,
      row("team-box", { environmentId: TEAM_ENV }),
    ]);
    await waitFor(() => expect(names()).toContain("Automations (Pod 1)"));

    expect(box("team-box")).toBeTruthy();
    expect(
      screen.queryByRole("checkbox", { name: /^Select Automations/ }),
    ).toBeNull();
  });

  it("gives a viewer no tick box, no Select all and no bar, over rows an editor had ticked", async () => {
    const view = await mount([row("one", {})]);
    tick("one");
    expect(bar()).not.toBeNull();

    view.rerender(panel("viewer"));

    expect(names()).toEqual(["one"]);
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(bar()).toBeNull();
  });

  it("lets the person tick and destroy their own sandboxes while the window is on a team's computer", async () => {
    world().rows = [row("one", {}), row("two", {})];
    const personal = personalPoolSource();
    if (personal.kind !== "pool") throw new Error("Expected Personal's source");
    render(panelFor({ ...personal, transportReadOnly: true }), {
      wrapper: world().harness.Wrapper,
    });
    await screen.findAllByTestId("sandboxes-row");

    fireEvent.click(selectAll());
    expect(tickedNames()).toEqual(["one", "two"]);
    fireEvent.click(destroySelected(2));
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Destroy 2",
      }),
    );

    await waitFor(() =>
      expect(
        world().binding.auth.destroySandbox.mock.calls.map(([id]) => id),
      ).toEqual(["one", "two"]),
    );
  });

  it("ticks and clears the current page alone with Select all, which reads mixed when some are ticked", async () => {
    await mount(boxes(12));
    const firstPage = names();
    goToPage(2);
    const secondPage = names();
    tick(secondPage[0]);
    goToPage(1);
    expect(selectAll().getAttribute("aria-checked")).toBe("false");

    tick(firstPage[0]);
    expect(selectAll().getAttribute("aria-checked")).toBe("mixed");

    fireEvent.click(selectAll());
    expect(selectAll().getAttribute("aria-checked")).toBe("true");
    expect(tickedNames()).toEqual(firstPage);
    expect(destroySelected(11)).toBeTruthy();
    goToPage(2);
    expect(tickedNames()).toEqual([secondPage[0]]);
    goToPage(1);

    fireEvent.click(selectAll());
    expect(tickedNames()).toEqual([]);
    expect(destroySelected(1)).toBeTruthy();
    goToPage(2);
    expect(tickedNames()).toEqual([secondPage[0]]);
  });

  it("shows the bar from the first tick, counting every page, and Clear empties it", async () => {
    await mount(boxes(12));
    expect(bar()).toBeNull();

    tick(names()[0]);
    expect(bar()?.textContent).toContain("1 selected");
    goToPage(2);
    tick(names()[1]);
    expect(bar()?.textContent).toContain("2 selected");

    fireEvent.click(screen.getByTestId("sandboxes-clear-selection-inline"));

    expect(bar()).toBeNull();
    expect(tickedNames()).toEqual([]);
    goToPage(1);
    expect(tickedNames()).toEqual([]);
  });

  it("opens a confirmation naming exactly the ticked rows of every page", async () => {
    await mount(boxes(12));
    const first = names()[1];
    tick(first);
    goToPage(2);
    const second = names()[0];
    tick(second);

    fireEvent.click(destroySelected(2));

    const dialog = screen.getByRole("dialog", { name: "Destroy 2 sandboxes?" });
    expect(
      within(dialog)
        .getAllByTestId("sandbox-destroy-selected-target")
        .map((target) => target.textContent),
    ).toEqual([`${first}Suspended`, `${second}Suspended`]);
  });

  it("drops the tick of a row that starts resuming, and does not give it back once the row can be ticked again", async () => {
    const rows = [row("one", {}), row("two", {})];
    await mount(rows);
    tick("one");
    tick("two");

    await listNow([row("one", { state: "resuming" }), rows[1]]);
    await waitFor(() => expect(destroySelected(1)).toBeTruthy());
    await listNow(rows);

    await waitFor(() => expect(box("one")).toBeTruthy());
    expect(tickedNames()).toEqual(["two"]);
    expect(destroySelected(1)).toBeTruthy();
  });

  it("drops the tick of a row that leaves the list, for good", async () => {
    const rows = [row("one", {}), row("two", {})];
    await mount(rows);
    tick("one");
    tick("two");

    await listNow([rows[1]]);
    await waitFor(() => expect(names()).toEqual(["two"]));
    await listNow(rows);

    await waitFor(() => expect(box("one")).toBeTruthy());
    expect(tickedNames()).toEqual(["two"]);
    expect(destroySelected(1)).toBeTruthy();
  });

  it.each([
    {
      control: "the search",
      narrow: () => {
        fireEvent.change(screen.getByTestId("sandboxes-search"), {
          target: { value: "shown" },
        });
        return Promise.resolve();
      },
      widen: () => {
        fireEvent.change(screen.getByTestId("sandboxes-search"), {
          target: { value: "" },
        });
        return Promise.resolve();
      },
    },
    {
      control: "a segment",
      narrow: () =>
        userEvent.click(screen.getByRole("button", { name: /^Awake/ })),
      widen: () =>
        userEvent.click(screen.getByRole("button", { name: /^All\d/ })),
    },
    {
      control: "the Filter menu",
      narrow: async () => {
        await userEvent.click(screen.getByTestId("sandboxes-filter"));
        await userEvent.click(
          screen.getByTestId("sandboxes-filter-kind-agent"),
        );
        await userEvent.keyboard("{Escape}");
      },
      widen: async () => {
        await userEvent.click(screen.getByTestId("sandboxes-filter"));
        await userEvent.click(screen.getByTestId("sandboxes-filter-kind-all"));
        await userEvent.keyboard("{Escape}");
      },
    },
  ])(
    "drops the tick of a row $control hides, and does not give it back once it is cleared",
    async ({ narrow, widen }) => {
      await mount([
        row("hidden", { burst: false }),
        row("shown", { state: "awake", burst: true }),
      ]);
      tick("hidden");
      tick("shown");

      await narrow();
      expect(names()).toEqual(["shown"]);
      expect(destroySelected(1)).toBeTruthy();
      await widen();

      expect(names()).toContain("hidden");
      expect(tickedNames()).toEqual(["shown"]);
      expect(destroySelected(1)).toBeTruthy();
    },
  );

  it("goes from a row's tick box to its name, its menu and what it folds out to with Tab", async () => {
    await mount([row("one", {}), row("two", {})]);
    fireEvent.click(screen.getByRole("button", { name: "one" }));
    act(() => box("one").focus());

    const reached: (string | null | undefined)[] = [];
    for (let press = 0; press < 4; press += 1) {
      await userEvent.tab();
      const focused = document.activeElement;
      reached.push(focused?.getAttribute("aria-label") ?? focused?.textContent);
    }

    expect(reached).toEqual([
      "one",
      "Actions for one",
      "More in Hosts",
      "Select two",
    ]);
  });

  it("keeps ticks through leaving the page and coming back", async () => {
    const rows = [row("one", {}), row("two", {})];
    const view = await mount(rows);
    tick("two");
    view.unmount();

    await mount(rows);

    expect(tickedNames()).toEqual(["two"]);
  });

  it("keeps each configuration's ticks apart", async () => {
    await mount([row("mine", {}), row("theirs", { environmentId: TEAM_ENV })]);
    tick("mine");

    pickTeam();
    expect(bar()).toBeNull();
    tick("theirs");
    expect(destroySelected(1)).toBeTruthy();

    pickPersonal();
    expect(tickedNames()).toEqual(["mine"]);
    expect(destroySelected(1)).toBeTruthy();
    pickTeam();
    expect(tickedNames()).toEqual(["theirs"]);
  });

  it("has no ticks left once the page is reset for another account", async () => {
    const rows = [row("one", {})];
    const view = await mount(rows);
    tick("one");
    view.unmount();

    act(() => resetSandboxesPage());
    await mount(rows);

    expect(tickedNames()).toEqual([]);
    expect(bar()).toBeNull();
  });

  it("leaves every row where it was when one is ticked", async () => {
    await mount(boxes(12));
    const before = names();

    tick(before[4]);

    expect(names()).toEqual(before);
  });

  it("keeps both targets in the open confirmation when their ticks drop, though the bar goes", async () => {
    const rows = [row("one", {}), row("two", {})];
    await mount(rows);
    tick("one");
    tick("two");
    fireEvent.click(destroySelected(2));
    const dialog = screen.getByRole("dialog", { name: "Destroy 2 sandboxes?" });

    await listNow([
      row("one", { state: "resuming" }),
      row("two", { state: "resuming" }),
    ]);
    await waitFor(() => expect(bar()).toBeNull());

    expect(screen.getByRole("dialog", { name: "Destroy 2 sandboxes?" })).toBe(
      dialog,
    );
    expect(
      within(dialog)
        .getAllByTestId("sandbox-destroy-selected-target")
        .map((target) => target.textContent),
    ).toEqual([expect.stringContaining("one"), expect.stringContaining("two")]);
  });

  it("marks a ticked row that has left the list as already destroyed, and sends only the other", async () => {
    const rows = [row("one", {}), row("two", {})];
    await mount(rows);
    tick("one");
    tick("two");
    fireEvent.click(destroySelected(2));

    await listNow([rows[1]]);
    const dialog = await screen.findByRole("dialog", {
      name: "Destroy 1 sandbox?",
    });
    expect(
      within(dialog)
        .getAllByTestId("sandbox-destroy-selected-target")
        .map((target) => target.textContent),
    ).toEqual(["oneAlready destroyed", "twoSuspended"]);
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Destroy 1" }),
    );

    await waitFor(() =>
      expect(world().binding.auth.destroySandbox).toHaveBeenCalled(),
    );
    expect(
      world().binding.auth.destroySandbox.mock.calls.map(([id]) => id),
    ).toEqual(["two"]);
  });

  it("closes the confirmation once every ticked row has left the list", async () => {
    await mount([row("one", {}), row("two", {}), row("other", {})]);
    tick("one");
    tick("two");
    fireEvent.click(destroySelected(2));
    expect(screen.getByRole("dialog")).toBeTruthy();

    await listNow([row("other", {})]);

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(world().binding.auth.destroySandbox).not.toHaveBeenCalled();
  });

  it("ticks only the rows page 1 shows with Select all, under an Automations row that has not started", async () => {
    world().unstartedAutomations = true;
    await mount(boxes(10));
    await waitFor(() => expect(names()).toContain("Automations"));
    // The Automations row takes a place, so the tenth sandbox is on page 2.
    const firstPage = names().slice(1);
    expect(firstPage).toHaveLength(9);

    fireEvent.click(selectAll());

    expect(tickedNames()).toEqual(firstPage);
    expect(destroySelected(9)).toBeTruthy();
    goToPage(2);
    expect(names()).toHaveLength(1);
    expect(tickedNames()).toEqual([]);
  });

  it("moves the focus to the search when Clear is pressed on a page with nothing to tick", async () => {
    await mount([
      ...Array.from({ length: 10 }, (_, index) =>
        waiting(`box-${index + 10}`, {}),
      ),
      row("box-20", {}),
    ]);
    goToPage(2);
    tick("box-20");
    goToPage(1);
    expect(selectAll().hasAttribute("disabled")).toBe(true);
    const clear = screen.getByTestId("sandboxes-clear-selection-inline");
    act(() => clear.focus());

    await userEvent.keyboard("{Enter}");

    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("sandboxes-search"));
  });

  it.each([
    {
      press: "the mouse",
      // Plain events: after userEvent's, jsdom reads any focus as showing.
      clear: (button: HTMLElement) => {
        fireEvent.pointerDown(button);
        fireEvent.mouseDown(button);
        fireEvent.pointerUp(button);
        fireEvent.mouseUp(button);
        fireEvent.click(button);
        return Promise.resolve();
      },
      label: "keeps its label shut",
      showing: false,
      shown: null,
    },
    {
      press: "the keyboard",
      clear: (button: HTMLElement) => {
        act(() => button.focus());
        return userEvent.keyboard("{Enter}");
      },
      label: "opens its label",
      showing: true,
      shown: "Select all sandboxes on this page",
    },
  ])(
    "moves the focus to Select all without scrolling when Clear is pressed by $press, and $label",
    async ({ clear, showing, shown }) => {
      await mount([row("one", {})]);
      tick("one");
      const focus = vi.spyOn(selectAll(), "focus");

      await clear(screen.getByTestId("sandboxes-clear-selection-inline"));

      expect(bar()).toBeNull();
      expect(document.activeElement).toBe(selectAll());
      expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
      expect(selectAll().matches(":focus-visible")).toBe(showing);
      expect(screen.queryByRole("tooltip")?.textContent ?? null).toBe(shown);
    },
  );
});
