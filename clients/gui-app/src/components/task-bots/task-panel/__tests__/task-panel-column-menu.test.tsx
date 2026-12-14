import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  screen,
  within,
  type RenderResult,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { EpicWriteCommandIntent } from "@/stores/epics/open-epic/runtime/epic-write-command";
import type { EpicStreamClientFactory } from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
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
  EpicUsageIconButton: (props: { readonly onSelect: () => void }) => (
    <button
      type="button"
      data-testid="epic-usage-icon-button"
      aria-label="Usage"
      onClick={props.onSelect}
    />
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
  EpicSweepIconButton: (props: { readonly onSelect: () => void }) => (
    <button
      type="button"
      data-testid="epic-sweep-icon-button"
      aria-label="Clean up worktrees"
      onClick={props.onSelect}
    />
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
    SoundtrackMenuButton: () => (
      <button
        type="button"
        data-testid="soundtrack-menu-button"
        aria-label="Music"
      />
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

const noopStreamClientFactory: EpicStreamClientFactory = () => ({
  applyUpdate: () => undefined,
  awareness: () => undefined,
  applyArtifactRoomUpdate: () => undefined,
  artifactRoomAwareness: () => undefined,
  retryMigration: () => undefined,
  close: () => undefined,
});

let sessionHandle: OpenedStoreForTest | null = null;

function ensureSessionHandle(): OpenedStoreForTest {
  if (sessionHandle === null) {
    sessionHandle = openStoreForTest({
      epicId: "epic-1",
      userId: null,
      factories: {
        streamClientFactory: noopStreamClientFactory,
        laneSelection: null,
      },
      writeCommand: null,
    });
  }
  return sessionHandle;
}

function renderMenu(drawer: boolean): RenderResult {
  const handle = ensureSessionHandle();
  const tree = (
    <TooltipProvider>
      <EpicSessionContext value={handle}>
        <TaskPanelMoreMenu
          epicId="epic-1"
          tabId="tab-1"
          inColumnHeader={!drawer}
        />
      </EpicSessionContext>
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

afterEach(() => {
  cleanup();
  sessionHandle?.dispose();
  sessionHandle = null;
});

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
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status")).not.toBeNull();

    state.severity = "danger";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(screen.getByTestId("task-panel-more-status")).not.toBeNull();

    state.severity = "steady";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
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
    expect(screen.queryByTestId("task-column-header-icons")).toBeNull();
  });
});

describe("the task column header icons", () => {
  it("keeps one task-panel-more, one live status region, and no duplicated ids or test ids", () => {
    state.severity = "warning";
    const { container } = renderMenu(false);

    expect(screen.getByTestId("task-column-header-icons")).not.toBeNull();
    expect(screen.getAllByTestId("task-panel-more")).toHaveLength(1);
    expect(screen.getAllByRole("status")).toHaveLength(1);

    const ids = Array.from(container.querySelectorAll("[id]"), (node) =>
      node.getAttribute("id"),
    );
    expect(new Set(ids).size).toBe(ids.length);

    const testIds = Array.from(
      container.querySelectorAll("[data-testid]"),
      (node) => node.getAttribute("data-testid"),
    );
    expect(new Set(testIds).size).toBe(testIds.length);
  });

  it("opens Usage and Clean up worktrees from their header icons", async () => {
    renderMenu(false);
    const user = userEvent.setup();

    await user.click(screen.getByTestId("epic-usage-icon-button"));
    expect(screen.getByTestId("usage-dialog")).not.toBeNull();
    expect(screen.queryByTestId("sweep-flow")).toBeNull();

    await user.click(screen.getByTestId("epic-sweep-icon-button"));
    expect(screen.getByTestId("sweep-flow")).not.toBeNull();
  });

  it("shows the status dot only for warning, danger, or held failed moves", () => {
    const view = renderMenu(false);
    expect(screen.queryByTestId("task-column-status-dot")).toBeNull();

    state.severity = "warning";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(
      screen
        .getByTestId("task-column-status-dot")
        .getAttribute("data-severity"),
    ).toBe("warning");

    state.severity = "danger";
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(
      screen
        .getByTestId("task-column-status-dot")
        .getAttribute("data-severity"),
    ).toBe("danger");

    state.severity = "steady";
    act(() => {
      ensureSessionHandle().store.setState({
        poolReplacementReparentFailures: [
          {
            state: "abandoned",
            commandId: "cmd-reparent-1",
            intent: {
              kind: "reparent-artifact",
              artifactId: "spec-1",
              parentId: null,
            },
          },
        ],
      });
    });
    view.rerender(
      <TooltipProvider>
        <EpicSessionContext value={ensureSessionHandle()}>
          <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
        </EpicSessionContext>
      </TooltipProvider>,
    );
    expect(
      screen
        .getByTestId("task-column-status-dot")
        .getAttribute("data-severity"),
    ).toBe("activity");
  });

  it("opens the status popover with pending changes, opens the write-commands dialog, and returns focus on Escape", async () => {
    state.severity = "warning";
    state.commands = [{ id: "write-1" }, { id: "write-2" }];
    renderMenu(false);
    const user = userEvent.setup();

    const dot = screen.getByTestId("task-column-status-dot");
    await user.click(dot);
    const popover = await screen.findByTestId("task-column-status-popover");
    expect(
      within(popover).getByTestId("epic-connection-status"),
    ).not.toBeNull();
    const pendingBtn = within(popover).getByTestId(
      "epic-write-commands-labelled-button",
    );
    expect(pendingBtn.textContent).toContain("2 pending changes");

    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("task-column-status-popover")).toBeNull();
    expect(document.activeElement).toBe(dot);

    await user.click(dot);
    await user.click(
      await screen.findByTestId("epic-write-commands-labelled-button"),
    );
    expect(screen.queryByTestId("task-column-status-popover")).toBeNull();
    expect(screen.getByTestId("write-commands-dialog")).not.toBeNull();
  });

  it("draws the grey dot for settled (abandoned or committed) writes when calm, and no dot for merely pending writes", async () => {
    const makeWrite = (
      commandId: string,
      commandState: "pending" | "abandoned" | "committed",
    ): CommandRecord<EpicWriteCommandIntent> => {
      let resolution: CommandRecord<EpicWriteCommandIntent>["resolution"] =
        null;
      if (commandState === "abandoned") {
        resolution = { kind: "abandoned" };
      } else if (commandState === "committed") {
        resolution = {
          kind: "committed",
          hostId: "host-test",
          entityVersion: 1,
        };
      }
      return {
        commandId,
        intent: {
          kind: "rename-artifact",
          artifactId: "spec-1",
          title: "Updated spec",
        },
        state: commandState,
        delivery: commandState === "pending" ? "queued" : "settled",
        issuedAtMs: 1000,
        attempts: 1,
        expectedEntityVersion: null,
        resolution,
      };
    };

    const handle = ensureSessionHandle();
    const pending = makeWrite("write-pending", "pending");
    state.commands = [{ id: pending.commandId }];
    handle.store.setState({ writeCommands: [pending] });
    const view = renderMenu(false);
    expect(screen.queryByTestId("task-column-status-dot")).toBeNull();

    const user = userEvent.setup();
    for (const settledState of ["abandoned", "committed"] as const) {
      const record = makeWrite(`write-${settledState}`, settledState);
      state.commands = [{ id: record.commandId }];
      act(() => {
        handle.store.setState({ writeCommands: [record] });
      });
      view.rerender(
        <TooltipProvider>
          <EpicSessionContext value={handle}>
            <TaskPanelMoreMenu epicId="epic-1" tabId="tab-1" inColumnHeader />
          </EpicSessionContext>
        </TooltipProvider>,
      );

      const dot = screen.getByTestId("task-column-status-dot");
      expect(dot.getAttribute("data-severity")).toBe("activity");
      await user.click(dot);
      const popover = await screen.findByTestId("task-column-status-popover");
      expect(
        within(popover).getByTestId("epic-write-commands-labelled-button")
          .textContent,
      ).toContain("1 pending change");
      await user.keyboard("{Escape}");
      expect(screen.queryByTestId("task-column-status-popover")).toBeNull();
    }
  });
});
