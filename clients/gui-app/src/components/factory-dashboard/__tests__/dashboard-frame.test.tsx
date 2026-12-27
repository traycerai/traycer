import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { buildManifestFromRegistry } from "@traycer/protocol/framework/rpc-manifest";
import type { FactoryDashboardTab } from "@traycer/protocol/host/factory-dashboard";
import {
  DASHBOARD_EPIC_ID,
  DASHBOARD_NOW,
  DASHBOARD_TASK_TITLE,
} from "@/components/factory-dashboard/__tests__/dashboard-figures-fixture";
import {
  BUILT_IN_TABS,
  builtInTab,
  createDashboardHost,
  DASHBOARD_METHODS,
  ownTab,
} from "@/components/factory-dashboard/__tests__/dashboard-host-fixture";
import {
  DASHBOARD_DEFAULTS,
  renderTaskDashboard,
  resetTaskDashboard,
  type RenderedTaskDashboard,
} from "@/components/factory-dashboard/__tests__/render-task-dashboard";
import { TaskDashboardDialog } from "@/components/factory-dashboard/task-dashboard-dialog";
import { computerLocalHomeRow } from "@/lib/history-composition/test-support/history-wire-fixtures";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";

afterEach(() => {
  resetTaskDashboard();
  vi.restoreAllMocks();
});

const RELEASES = ownTab("releases", "Releases", []);

function open(
  tabs: readonly FactoryDashboardTab[],
  initialTabId: string | null,
) {
  return renderTaskDashboard({
    ...DASHBOARD_DEFAULTS,
    tabs,
    surface: { kind: "dialog", initialTabId },
  });
}

const openTab = () =>
  screen.getByRole("tab", { selected: true }).textContent.trim();
const tabTitles = () =>
  screen.getAllByRole("tab").map((tab) => tab.textContent.trim());

async function openMenu(dashboard: RenderedTaskDashboard): Promise<void> {
  await dashboard.user.click(screen.getByTestId("dashboard-menu"));
}

async function choose(
  dashboard: RenderedTaskDashboard,
  name: string,
): Promise<void> {
  await openMenu(dashboard);
  await dashboard.user.click(screen.getByRole("menuitem", { name }));
}

/**
 * Gives the dashboard's row of tabs and controls a width, which jsdom never
 * lays out. Set it before the dashboard is drawn.
 */
function rowWidth(px: number): void {
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(
    function (this: Element): number {
      const row = this.querySelector(
        ':scope > [data-testid="dashboard-tab-row"]',
      );
      return row === null ? 0 : px;
    },
  );
}

const inRow = (name: string) => screen.queryByRole("button", { name });
const inMenu = () => screen.queryByRole("menuitem", { name: "Open in panel" });

/** The edits sent to the computer, one list per request. */
function watchEdits(dashboard: RenderedTaskDashboard) {
  const edit = vi.spyOn(dashboard.host.handlers, "host.factory.dashboard.edit");
  return () => edit.mock.calls.map(([request]) => request);
}

describe("the dashboard's tabs", () => {
  it.each([
    { initialTabId: null, title: "Overview" },
    { initialTabId: "usage", title: "Usage" },
  ])("opens on $title when asked for $initialTabId", async (input) => {
    await open(BUILT_IN_TABS, input.initialTabId);

    expect(openTab()).toContain(input.title);
  });

  it("falls back to the first tab once an agent removes the open one, and stays there", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");

    await dashboard.agentChanges((current) => ({
      ...current,
      tabs: current.tabs.filter((tab) => tab.tabId !== "work"),
    }));
    await waitFor(() => expect(openTab()).toContain("Overview"));
    await dashboard.agentChanges((current) => ({
      ...current,
      tabs: [...BUILT_IN_TABS],
    }));

    await screen.findByRole("tab", { name: "Work" });
    expect(openTab()).toContain("Overview");
  });

  it("keeps a half-typed name while an agent removes another tab", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    await choose(dashboard, "Rename tab");
    const field = screen.getByRole("textbox", { name: "Tab name" });
    await dashboard.user.keyboard("Shipped");

    await dashboard.agentChanges((current) => ({
      ...current,
      tabs: current.tabs.filter((tab) => tab.tabId !== "overview"),
    }));

    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: "Overview" })).toBeNull(),
    );
    expect(screen.getByDisplayValue("Shipped")).toBe(field);
  });

  it("offers no new tab once there are twelve", async () => {
    const own = Array.from({ length: 9 }, (_, index) =>
      ownTab(`own${String(index)}`, `Own ${String(index)}`, []),
    );
    const dashboard = await open([...BUILT_IN_TABS, ...own], null);
    expect(screen.queryByRole("button", { name: "New tab" })).toBeNull();

    await dashboard.agentChanges((current) => ({
      ...current,
      tabs: current.tabs.slice(0, 11),
    }));

    expect(
      await screen.findByRole("button", { name: "New tab" }),
    ).toBeDefined();
  });
});

describe("the dashboard menu", () => {
  const entries = () =>
    within(screen.getByRole("menu"))
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);

  it("lists a default tab's entries in order, and no tab reset on an agent's tab", async () => {
    const dashboard = await open([builtInTab("work"), RELEASES], "work");
    await openMenu(dashboard);
    expect(entries()).toEqual([
      "Filter by label",
      "Rename tab",
      "Move tab",
      "Remove tab",
      "Reset this tab to default",
      "Reset all tabs to default",
      "Copy image",
      "Download image",
      "Account usage",
    ]);
    await dashboard.user.keyboard("{Escape}");

    await dashboard.user.click(screen.getByRole("tab", { name: "Releases" }));
    await openMenu(dashboard);

    expect(entries()).toEqual([
      "Rename tab",
      "Move tab",
      "Remove tab",
      "Reset all tabs to default",
      "Copy image",
      "Download image",
      "Account usage",
    ]);
  });

  it("holds Open in panel once a dialog's row is compact, and the row does not", async () => {
    rowWidth(511);
    const dashboard = await open([builtInTab("work")], "work");
    expect(inRow("Open in panel")).toBeNull();

    await openMenu(dashboard);

    expect(entries()).toEqual([
      "Change dashboard",
      "New tab",
      "Filter by label",
      "Rename tab",
      "Move tab",
      "Remove tab",
      "Reset this tab to default",
      "Reset all tabs to default",
      "Copy image",
      "Download image",
      "Open in panel",
      "Account usage",
    ]);
  });

  it("leaves Open in panel to the row where a dialog's row is wide enough", async () => {
    rowWidth(512);
    const dashboard = await open(BUILT_IN_TABS, null);
    expect(inRow("Open in panel")).not.toBeNull();

    await openMenu(dashboard);

    expect(inMenu()).toBeNull();
  });

  it.each([
    { width: 448, state: "wide", changeButtons: 1 },
    { width: 447, state: "compact", changeButtons: 0 },
  ])(
    "offers no Open in panel in a $state tile, $width px wide",
    async ({ width, changeButtons }) => {
      rowWidth(width);
      const dashboard = await renderTaskDashboard({
        ...DASHBOARD_DEFAULTS,
        tabs: BUILT_IN_TABS,
        surface: { kind: "tile", dashboardTabId: null },
      });
      // A compact row has no "Change dashboard" of its own.
      expect(
        screen.queryAllByRole("button", { name: "Change dashboard" }),
      ).toHaveLength(changeButtons);
      expect(inRow("Open in panel")).toBeNull();

      await openMenu(dashboard);

      expect(inMenu()).toBeNull();
    },
  );

  it("turns off Move left on the first tab, and sends the new place for Right", async () => {
    const dashboard = await open(BUILT_IN_TABS, null);
    const sent = watchEdits(dashboard);
    await openMenu(dashboard);
    await dashboard.user.click(
      screen.getByRole("menuitem", { name: "Move tab" }),
    );
    expect(
      screen
        .getByRole("menuitem", { name: "Left" })
        .getAttribute("aria-disabled"),
    ).toBe("true");

    fireEvent.click(screen.getByRole("menuitem", { name: "Right" }));

    await waitFor(() =>
      expect(tabTitles()).toEqual(["Work", "Overview", "Usage"]),
    );
    expect(sent()).toMatchObject([
      {
        versions: { layout: 1, tabs: { overview: 0 } },
        edits: [{ op: "moveTab", tabId: "overview", index: 1 }],
      },
    ]);
  });

  it("turns off Remove on the last tab", async () => {
    const dashboard = await open([RELEASES], null);
    await openMenu(dashboard);

    expect(
      screen
        .getByRole("menuitem", { name: "Remove tab" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("saves a new name on Enter and not on Escape", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    const sent = watchEdits(dashboard);
    await choose(dashboard, "Rename tab");
    await dashboard.user.keyboard("Dropped{Escape}");
    expect(screen.getByRole("tab", { name: "Work" })).toBeDefined();
    expect(sent()).toEqual([]);

    await choose(dashboard, "Rename tab");
    await dashboard.user.keyboard("Shipped{Enter}");

    expect(await screen.findByRole("tab", { name: "Shipped" })).toBeDefined();
    expect(sent()).toMatchObject([
      { edits: [{ op: "renameTab", tabId: "work", title: "Shipped" }] },
    ]);
  });

  it.each([
    { key: "Enter", isComposing: true },
    { key: "Escape", isComposing: true },
    // As Safari sends the Enter that confirms a composition.
    { key: "Enter", isComposing: false, keyCode: 229 },
  ])(
    "leaves $key to the input method while it composes a name ($isComposing)",
    async (pressed) => {
      const dashboard = await open(BUILT_IN_TABS, "work");
      const sent = watchEdits(dashboard);
      await choose(dashboard, "Rename tab");
      const field = screen.getByRole("textbox", { name: "Tab name" });
      await dashboard.user.keyboard("出荷");

      fireEvent.keyDown(field, pressed);

      expect(screen.getByDisplayValue("出荷")).toBe(field);
      expect(sent()).toEqual([]);
    },
  );

  it("keeps the field open and says why a taken name is refused", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    const sent = watchEdits(dashboard);
    await choose(dashboard, "Rename tab");

    await dashboard.user.keyboard("usage{Enter}");

    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Another tab has this name.",
    );
    expect(
      screen
        .getByRole("textbox", { name: "Tab name" })
        .getAttribute("aria-invalid"),
    ).toBe("true");
    expect(sent()).toEqual([]);
  });
});

describe("removing a tab", () => {
  const remove = () => screen.getByTestId("dashboard-remove-tab");

  it("asks for a second press, then removes with no Undo offered", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    const sent = watchEdits(dashboard);
    await openMenu(dashboard);

    await dashboard.user.click(remove());

    expect(remove().textContent).toBe("Click again to remove");
    expect(sent()).toEqual([]);
    await dashboard.user.click(remove());
    await waitFor(() => expect(tabTitles()).toEqual(["Overview", "Usage"]));
    expect(sent()).toMatchObject([
      { edits: [{ op: "removeTab", tabId: "work" }] },
    ]);
    expect(screen.queryByRole("button", { name: /undo/i })).toBeNull();
  });

  it("does not remove on a double click", async () => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    const sent = watchEdits(dashboard);
    await openMenu(dashboard);

    await dashboard.user.dblClick(remove());

    expect(remove().textContent).toBe("Click again to remove");
    expect(sent()).toEqual([]);
  });

  it.each([
    {
      how: "the menu closes",
      leave: async (dashboard: RenderedTaskDashboard) => {
        await dashboard.user.keyboard("{Escape}");
        await openMenu(dashboard);
      },
    },
    {
      how: "focus moves to another entry",
      leave: () => {
        act(() => screen.getByRole("menuitem", { name: "Rename tab" }).focus());
      },
    },
    {
      how: "an agent removes the tab and the menu is another one's",
      leave: async (dashboard: RenderedTaskDashboard) => {
        await dashboard.agentChanges((current) => ({
          ...current,
          tabs: current.tabs.filter((tab) => tab.tabId !== "work"),
        }));
        await screen.findByRole("tab", {
          name: "Overview",
          selected: true,
          hidden: true,
        });
      },
    },
  ])("forgets the first press once $how", async ({ leave }) => {
    const dashboard = await open(BUILT_IN_TABS, "work");
    await openMenu(dashboard);
    await dashboard.user.click(remove());

    await leave(dashboard);

    expect(remove().textContent).toBe("Remove tab");
  });
});

describe("Reset all tabs", () => {
  const description = () =>
    within(
      screen.getByRole("dialog", { name: "Reset all tabs to default?" }),
    ).getByText(/^Brings back/).textContent;

  it("names what comes back and what goes, and sends the versions read", async () => {
    const dashboard = await open([...BUILT_IN_TABS, RELEASES], null);
    const reset = vi.spyOn(
      dashboard.host.handlers,
      "host.factory.dashboard.reset",
    );
    await choose(dashboard, "Reset all tabs to default");
    expect(description()).toBe(
      "Brings back Overview, Work and Usage as they are in a new task, and removes Releases. To get Releases back later, ask an agent.",
    );

    await dashboard.user.click(
      screen.getByRole("button", { name: "Reset all tabs" }),
    );

    await waitFor(() =>
      expect(tabTitles()).toEqual(["Overview", "Work", "Usage"]),
    );
    expect(reset.mock.calls[0]?.[0]).toMatchObject({
      tabId: null,
      versions: {
        layout: 1,
        tabs: { overview: 0, work: 0, usage: 0, releases: 1 },
      },
    });
  });

  it("stays open with the newer tabs when they changed since they were read", async () => {
    const dashboard = await open(BUILT_IN_TABS, null);
    await choose(dashboard, "Reset all tabs to default");
    // An agent adds a tab the open dashboard has not read.
    dashboard.host.change((current) => ({
      ...current,
      layoutVersion: current.layoutVersion + 1,
      tabs: [...current.tabs, RELEASES],
    }));

    await dashboard.user.click(
      screen.getByRole("button", { name: "Reset all tabs" }),
    );

    await waitFor(() => expect(description()).toContain("removes Releases."));

    await dashboard.user.click(
      screen.getByRole("button", { name: "Reset all tabs" }),
    );

    await waitFor(() =>
      expect(tabTitles()).toEqual(["Overview", "Work", "Usage"]),
    );
    expect(
      screen.queryByRole("dialog", { name: /^Reset all tabs/ }),
    ).toBeNull();
  });
});

it("a task made today has no daily bars yet, also when its session does not say when it was made", async () => {
  const cloudEntry = poolHostDirectoryEntry("wss://pool.test/rpc");
  if (cloudEntry === null) throw new Error("no cloud entry");
  const cloud = createDashboardHost({
    tabs: BUILT_IN_TABS,
    overrides: {
      "epic.getTaskContexts": () => ({
        tasks: {
          [DASHBOARD_EPIC_ID]: {
            status: "found",
            task: computerLocalHomeRow({
              id: DASHBOARD_EPIC_ID,
              title: DASHBOARD_TASK_TITLE,
              recentAt: DASHBOARD_NOW,
              pinned: false,
              userId: "dashboard-viewer",
              createdAt: DASHBOARD_NOW,
              updatedAt: DASHBOARD_NOW,
            }),
          },
        },
      }),
    },
  });
  const cloudSpine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === POOL_HOST_ID ? cloudEntry : null),
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "cloud-dashboard",
      handlers: cloud.handlers,
    }),
  });
  cloudSpine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  const newest = buildManifestFromRegistry(hostRpcRegistry);
  const cloudMethods = [...DASHBOARD_METHODS, "epic.getTaskContexts"] as const;
  recordNegotiatedHostManifest(
    POOL_HOST_ID,
    Object.fromEntries(cloudMethods.map((method) => [method, newest[method]])),
  );

  // The app's own computer is different and does not know this task's record.
  await renderTaskDashboard({
    ...DASHBOARD_DEFAULTS,
    tabs: BUILT_IN_TABS,
    methods: DASHBOARD_METHODS,
    surface: {
      kind: "elements",
      elements: (
        <TaskDashboardDialog
          epicId={DASHBOARD_EPIC_ID}
          viewTabId="tab-1"
          hostId={POOL_HOST_ID}
          client={cloudSpine.createRequester(cloudEntry)}
          open
          onOpenChange={() => undefined}
          initialTabId={null}
          sandboxId={null}
          onSandboxBack={() => undefined}
        />
      ),
    },
  });
  const summary = await screen.findByTestId("factory-widget-workSummary");
  await within(summary).findByRole("slider");

  act(() =>
    __getOpenEpicRegistryForTests()
      .peek(DASHBOARD_EPIC_ID)
      ?.store.setState({ snapshotMeta: null }),
  );

  expect(
    await within(summary).findByText("Daily bars start tomorrow."),
  ).toBeDefined();
  expect(within(summary).queryByRole("slider")).toBeNull();
});
