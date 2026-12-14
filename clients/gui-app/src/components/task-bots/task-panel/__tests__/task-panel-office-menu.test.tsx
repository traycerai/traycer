/**
 * The task's "..." menu offers the office between Usage and Clean up
 * worktrees, and choosing it opens the office tile. The real menu over a real
 * open-epic store; only the tile opener is a spy.
 */
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  coolAllEpics,
  warmEpic,
} from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";
import { recordNegotiatedHostMethods } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  __getOpenEpicRegistryForTests,
  EpicSessionContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { makeCommGraphTileRef } from "@/stores/epics/canvas/tile-schema/comm-graph-tile";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";
import { TaskPanelMoreMenu } from "../task-panel";

const tileNavigation = vi.hoisted(() => ({ openTile: vi.fn() }));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => tileNavigation,
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));
vi.mock(
  "@/components/epic-canvas/panels/epic-connection-pill",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/epic-canvas/panels/epic-connection-pill")
    >()),
    // The reading of the connection, calm: the menu is drawn from it.
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: "Connected",
        sentences: [],
        severity: "steady",
        announcement: null,
      }),
  }),
);
vi.mock("@/lib/host/use-worktree-delete-stream-transport", () => ({
  useWorktreeDeleteStreamTransportFactory: () => () => () => null,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: "/epics" } }),
}));

const EPIC_ID = "epic-office-menu";
const TAB_ID = "tab-office-menu";

function mountMenu(snapshotLoaded: boolean, inColumnHeader: boolean): void {
  warmEpic(EPIC_ID, []);
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  if (handle === null) throw new Error(`${EPIC_ID} is not warm`);
  // Usage is offered where the task's host answers its method.
  handleHostIds.set(handle, "host-test");
  recordNegotiatedHostMethods("host-test", ["host.usage.summary"]);
  act(() => {
    handle.store.setState({ snapshotLoaded });
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <EpicSessionContext value={handle}>
          <TaskPanelMoreMenu
            epicId={EPIC_ID}
            tabId={TAB_ID}
            inColumnHeader={inColumnHeader}
          />
        </EpicSessionContext>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function menuLabels(): string[] {
  return screen.getAllByRole("menuitem").map((item) => item.textContent.trim());
}

function resizeTo(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
  });
  window.dispatchEvent(new Event("resize"));
}

beforeEach(() => {
  tileNavigation.openTile.mockClear();
});

afterEach(() => {
  cleanup();
  coolAllEpics();
});

describe.each([
  { name: "at a desktop width", width: 1280 },
  { name: "at a phone width", width: 390 },
])("the task's More menu $name", ({ width }) => {
  beforeEach(() => {
    resizeTo(width);
  });

  it("offers Worker office after Usage and before Clean up worktrees", async () => {
    mountMenu(true, false);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));

    const labels = menuLabels();
    const usage = labels.findIndex((label) => label.startsWith("Usage"));
    const office = labels.indexOf("Worker office");
    const sweep = labels.findIndex((label) =>
      label.startsWith("Clean up worktrees"),
    );
    expect(usage).toBeGreaterThanOrEqual(0);
    expect(office).toBe(usage + 1);
    expect(sweep).toBe(office + 1);
  });

  it("opens the office tile when it is chosen", async () => {
    mountMenu(true, false);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("task-panel-more"));

    await user.click(screen.getByTestId("epic-sidebar-more-open-comm-graph"));

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(tileNavigation.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        dedupe: true,
        node: expect.objectContaining({
          id: makeCommGraphTileRef(EPIC_ID).id,
          type: "comm-graph",
          epicId: EPIC_ID,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
  });
});

describe("the task column header's Worker office icon", () => {
  it("opens the office tile through the same path as the menu item", async () => {
    mountMenu(true, true);

    await userEvent
      .setup()
      .click(screen.getByTestId("comm-graph-open-icon-button"));

    expect(tileNavigation.openTile).toHaveBeenCalledTimes(1);
    expect(tileNavigation.openTile).toHaveBeenCalledWith(
      expect.objectContaining({
        target: { epicId: EPIC_ID },
        dedupe: true,
        node: expect.objectContaining({
          id: makeCommGraphTileRef(EPIC_ID).id,
          type: "comm-graph",
          epicId: EPIC_ID,
        }) as EpicCanvasTileRef,
      }),
      "user",
    );
  });

  it("is absent before the task's snapshot has loaded", () => {
    mountMenu(false, true);

    expect(screen.getByTestId("task-column-header-icons")).not.toBeNull();
    expect(screen.queryByTestId("comm-graph-open-icon-button")).toBeNull();
  });
});

describe("before the task's snapshot has loaded", () => {
  it("offers no office item yet", async () => {
    mountMenu(false, false);
    await userEvent.setup().click(screen.getByTestId("task-panel-more"));

    expect(
      screen.queryByTestId("epic-sidebar-more-open-comm-graph"),
    ).toBeNull();
  });
});
