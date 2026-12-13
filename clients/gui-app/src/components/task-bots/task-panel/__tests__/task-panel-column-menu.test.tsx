import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  TaskPanelDrawerContext,
  TaskPanelDrawerFrontItemsContext,
} from "../task-panel-drawer-context";
import { TaskPanelMoreMenu } from "../task-panel";

/**
 * The task's menu in the desktop column's header: the entries it offers, in
 * order, what each one opens, and the dot on its button while the task's link
 * status wants a look. The status, the queue, the export and the dialogs are
 * test doubles; the menu's own wiring is real.
 */

const state = vi.hoisted(() => ({
  severity: "steady" as "steady" | "warning" | "danger",
  commands: [] as ReadonlyArray<{ readonly id: string }>,
  paused: false,
  exportMutate: vi.fn(),
}));

vi.mock("@/components/epic-canvas/panels/epic-connection-pill", async () => {
  const actual = await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-connection-pill")
  >("@/components/epic-canvas/panels/epic-connection-pill");
  return {
    ...actual,
    EpicConnectionStatusReader: (props: {
      readonly children: (status: {
        readonly text: string;
        readonly sentences: ReadonlyArray<string>;
        readonly severity: "steady" | "warning" | "danger";
        readonly announcement: null;
      }) => ReactNode;
    }) =>
      props.children({
        text: state.severity === "steady" ? "Connected" : "Offline",
        sentences: [],
        severity: state.severity,
        announcement: null,
      }),
  };
});

vi.mock("@/components/epic-canvas/panels/epic-durability-plane", async () => ({
  ...(await vi.importActual<
    typeof import("@/components/epic-canvas/panels/epic-durability-plane")
  >("@/components/epic-canvas/panels/epic-durability-plane")),
  useEpicDurabilityPlane: () => null,
}));

vi.mock("@/lib/epic-selectors", async () => {
  const actual = await vi.importActual<typeof import("@/lib/epic-selectors")>(
    "@/lib/epic-selectors",
  );
  return {
    ...actual,
    useEpicSnapshotLoaded: () => true,
    useEpicWriteCommands: () => state.commands,
    useEpicDurabilityView: () => ({
      kind: "stated" as const,
      status: state.paused ? ("paused" as const) : ("protected" as const),
    }),
    useEpicDurabilityPauseReason: () =>
      state.paused ? ("access-revoked" as const) : null,
    useEpicArtifactRecords: () => [
      { id: "spec-1", name: "Auth Spec", type: "spec" },
    ],
    useEpicSnapshotMeta: () => ({ epicLight: { title: "Task" } }),
  };
});

vi.mock("@/hooks/epic/use-epic-export-artifacts-mutation", () => ({
  useEpicExportArtifacts: () => ({
    mutate: state.exportMutate,
    isPending: false,
  }),
}));

vi.mock("@/components/epic-canvas/panels/epic-usage-entry-point", () => ({
  EpicUsageMenuItem: (props: { readonly onSelect: () => void }) => (
    <DropdownMenuItem
      data-testid="epic-usage-menu-item"
      onSelect={props.onSelect}
    >
      Usage
    </DropdownMenuItem>
  ),
  EpicUsageMenuDialog: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="usage-dialog" /> : null,
}));

vi.mock("@/components/epic-canvas/panels/epic-sweep-action", () => ({
  EpicSweepMenuItem: (props: { readonly onSelect: () => void }) => (
    <DropdownMenuItem
      data-testid="epic-sweep-menu-item"
      onSelect={props.onSelect}
    >
      Clean up worktrees
    </DropdownMenuItem>
  ),
  EpicSweepMenuFlow: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="sweep-flow" /> : null,
}));

vi.mock("@/components/epic-canvas/panels/epic-write-commands-dialog", () => ({
  EpicWriteCommandsDialog: (props: { readonly open: boolean }) =>
    props.open ? <div data-testid="write-commands-dialog" /> : null,
}));

vi.mock("@/components/soundtrack/soundtrack-playback-controls", async () => {
  const { DropdownMenuGroup, DropdownMenuSeparator } =
    await import("@/components/ui/dropdown-menu");
  return {
    SoundtrackMenuItems: () => (
      <DropdownMenuGroup data-testid="soundtrack-menu-items">
        <DropdownMenuSeparator />
      </DropdownMenuGroup>
    ),
  };
});

const MENU_PARTS = [
  "epic-connection-status",
  "epic-write-commands-menu-item",
  "epic-durability-export-menu-item",
  "front-item",
  "epic-usage-menu-item",
  "epic-sweep-menu-item",
  "soundtrack-menu-items",
].map((id) => `[data-testid="${id}"]`);

/** The menu's parts in the order they are drawn, a separator as "separator". */
function menuOrder(menu: HTMLElement): string[] {
  const selector = [...MENU_PARTS, '[role="separator"]'].join(",");
  return Array.from(menu.querySelectorAll(selector), (node) =>
    node.getAttribute("role") === "separator"
      ? "separator"
      : (node.getAttribute("data-testid") ?? ""),
  );
}

function renderMenu(drawer: boolean): RenderResult {
  const tree = (
    <TooltipProvider>
      <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" />
    </TooltipProvider>
  );
  return render(
    drawer ? (
      <TaskPanelDrawerContext value={() => undefined}>
        <TaskPanelDrawerFrontItemsContext
          value={
            <DropdownMenuItem data-testid="front-item">
              Detailed view
            </DropdownMenuItem>
          }
        >
          {tree}
        </TaskPanelDrawerFrontItemsContext>
      </TaskPanelDrawerContext>
    ) : (
      tree
    ),
  );
}

async function openMenu(): Promise<HTMLElement> {
  await userEvent.setup().click(screen.getByTestId("task-panel-more"));
  return screen.findByRole("menu");
}

beforeEach(() => {
  state.severity = "steady";
  state.commands = [];
  state.paused = false;
  state.exportMutate.mockReset();
});

afterEach(cleanup);

describe("the task menu in the desktop column's header", () => {
  it("offers the status line, then Usage and Clean up worktrees, then the music, and none of the removed entries", async () => {
    renderMenu(false);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "separator",
      "epic-usage-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
    for (const name of [
      "Make this task a factory",
      "Show archived bots",
      "Files",
      "Comments",
      "Sharing",
    ]) {
      expect(within(menu).queryByText(name)).toBeNull();
    }
  });

  it("puts Pending changes and the paused Export under the status line while they apply", async () => {
    state.commands = [{ id: "write-1" }];
    state.paused = true;
    renderMenu(false);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "epic-write-commands-menu-item",
      "epic-durability-export-menu-item",
      "separator",
      "epic-usage-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
  });

  it("opens the Pending changes dialog from its entry", async () => {
    state.commands = [{ id: "write-1" }];
    renderMenu(false);
    await openMenu();

    await userEvent
      .setup()
      .click(screen.getByTestId("epic-write-commands-menu-item"));

    expect(screen.getByTestId("write-commands-dialog")).not.toBeNull();
  });

  it("exports the markdown artifacts from the paused Export entry", async () => {
    state.paused = true;
    renderMenu(false);
    await openMenu();

    await userEvent
      .setup()
      .click(screen.getByTestId("epic-durability-export-menu-item"));

    expect(state.exportMutate).toHaveBeenCalledExactlyOnceWith({
      artifacts: [{ id: "spec-1", title: "Auth Spec" }],
      format: "markdown",
      archive: true,
      archiveTitle: "Task",
      includeNested: false,
    });
  });

  it("opens the Usage dialog from Usage and starts the cleanup flow from Clean up worktrees", async () => {
    renderMenu(false);
    await openMenu();
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-usage-menu-item"));
    expect(screen.getByTestId("usage-dialog")).not.toBeNull();
    expect(screen.queryByTestId("sweep-flow")).toBeNull();

    await user.click(await screen.findByTestId("task-panel-more"));
    await user.click(await screen.findByTestId("epic-sweep-menu-item"));
    expect(screen.getByTestId("sweep-flow")).not.toBeNull();
  });
});

describe("the dot on the menu's button", () => {
  it("is absent while the status is calm, present on warning and danger, and gone again", () => {
    const view = renderMenu(false);
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();

    state.severity = "warning";
    view.rerender(
      <TooltipProvider>
        <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status")).not.toBeNull();

    state.severity = "danger";
    view.rerender(
      <TooltipProvider>
        <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" />
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status")).not.toBeNull();

    state.severity = "steady";
    view.rerender(
      <TooltipProvider>
        <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" />
      </TooltipProvider>,
    );
    expect(screen.queryByTestId("task-panel-more-status")).toBeNull();
  });

  it("makes the button's tooltip say the status text while it shows", async () => {
    state.severity = "warning";
    renderMenu(false);

    await userEvent.setup().hover(screen.getByTestId("task-panel-more"));

    expect((await screen.findAllByText("Offline")).length).toBeGreaterThan(0);
  });
});

describe("the phone drawer's menu", () => {
  it("keeps its entries: the status line, the chat in front's item, then Usage, Clean up worktrees and the music", async () => {
    state.commands = [{ id: "write-1" }];
    state.paused = true;
    renderMenu(true);
    const menu = await openMenu();

    expect(menuOrder(menu)).toEqual([
      "epic-connection-status",
      "epic-write-commands-menu-item",
      "epic-durability-export-menu-item",
      "front-item",
      "separator",
      "epic-usage-menu-item",
      "epic-sweep-menu-item",
      "soundtrack-menu-items",
      "separator",
    ]);
  });
});
