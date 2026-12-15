import type { AppearanceAction } from "@/hooks/organization/organization-context";
import type { WritePress } from "@/hooks/use-write-press";
import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import { TaskAppearancePicker } from "@/components/organization/task-appearance-picker";
import {
  HistoryOrganizationDropdown,
  HistoryTaskOrganizationMenu,
  TaskOrganizationDropdown,
  TaskOrganizationMenu,
} from "@/components/organization/task-organization-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  OrganizationDialogHost,
  type OrganizationDialog,
} from "@/components/organization/organization-dialogs";
import { OrganizationSyncNote } from "@/components/organization/organization-metadata";

const state = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [
      { taskId: "task-1", version: "0", color: "#445566", icon: "API" },
    ],
    taskLabels: { "task-1": { labels: [], removed: [] } },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  const command = vi.fn<(action: OrganizationAction) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const editAppearance = vi.fn<
    (action: AppearanceAction, press: WritePress) => Promise<void>
  >(() => Promise.resolve());
  const organization = {
    supported: true,
    hostSupport: true as boolean | null,
    userId: "user-1",
    readView: (): OrganizationView | undefined => view,
    subscribeView: () => () => undefined,
    register: vi.fn(
      (_key: string, _taskIds: readonly string[]) => () => undefined,
    ),
    openDialog: vi.fn(),
    command,
    editAppearance,
    refresh: () => Promise.resolve(),
  };
  const collaboratorRows: Array<{
    readonly userId: string;
    readonly displayName: string;
  }> = [];
  // A whole context standing in for `organization`, for the connection
  // states the shared fixture cannot express (no view yet, no support).
  const override: {
    current:
      | (Omit<typeof organization, "supported" | "hostSupport"> & {
          readonly supported: boolean;
          readonly hostSupport: boolean | null;
        })
      | null;
  } = { current: null };
  return {
    command,
    editAppearance,
    collaboratorRows,
    organization,
    override,
    view,
  };
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function withQueryClient(ui: ReactNode): ReactNode {
  return <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>;
}

function render(ui: ReactNode) {
  return renderUi(withQueryClient(ui));
}

vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () => state.override.current ?? state.organization,
    useOrganizationTasks: () => state.override.current ?? state.organization,
    ...organizationViewHookOverrides(
      () => (state.override.current ?? state.organization).readView(),
      actual.taskOrganization,
    ),
  };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({}),
}));

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    data: { flatRows: state.collaboratorRows },
  }),
}));

// The Factory row reads the task list and the host's methods, which this file
// does not stand up; its own cases are in use-epic-get-task-contexts-query.test.tsx.
// Here it only marks where the panel puts it, in the menu it is drawn in.
vi.mock("@/components/task-bots/factory-label", async () => {
  const { ContextMenuCheckboxItem } =
    await import("@/components/ui/context-menu");
  const { DropdownMenuCheckboxItem } =
    await import("@/components/ui/dropdown-menu");
  return {
    FactoryLabelItem: (props: { readonly dropdown: boolean }) => {
      const CheckboxItem = props.dropdown
        ? DropdownMenuCheckboxItem
        : ContextMenuCheckboxItem;
      return <CheckboxItem checked={false}>Factory</CheckboxItem>;
    },
    FactoryLabelSheetRow: () => <button type="button">Factory</button>,
  };
});

vi.mock("@/components/layout/tabs/tab-appearance-menu", () => ({
  TabColorPicker: (props: {
    readonly onChange: (color: string | null) => void;
    readonly onDefault?: () => void;
  }) => (
    <div>
      <button type="button" aria-label="Default" onClick={props.onDefault}>
        Default
      </button>
      <button
        type="button"
        aria-label="Choose color"
        onClick={() => props.onChange("#445566")}
      >
        Choose color
      </button>
    </div>
  ),
}));

function label(input: {
  readonly ownerId: string;
  readonly labelId: string;
  readonly name: string;
  readonly kind?: "custom" | "system";
}): LabelDefinition {
  return {
    ownerId: input.ownerId,
    labelId: input.labelId,
    kind: input.kind ?? "custom",
    systemKey: input.kind === "system" ? "imported" : null,
    name: input.name,
    color: "#112233",
    version: "0",
  };
}

function appliedLabel(definition: LabelDefinition): TaskLabel {
  return { ...definition, assignmentId: `${definition.labelId}-assignment` };
}

function renderDialog(dialog: OrganizationDialog) {
  return render(<OrganizationDialogHost dialog={dialog} onClose={vi.fn()} />);
}

function resetOrganization(): void {
  state.override.current = null;
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  state.command.mockReset();
  state.command.mockImplementation(() => Promise.resolve());
  state.editAppearance.mockReset();
  state.editAppearance.mockImplementation(() => Promise.resolve());
  state.view.catalog = [];
  state.view.groups = {
    version: "0",
    groups: [],
    memberships: [],
  };
  state.view.appearances = [
    { taskId: "task-1", version: "0", color: "#445566", icon: "API" },
  ];
  state.view.taskLabels = {
    "task-1": { labels: [], removed: [] },
  };
  state.view.pending = [];
  state.view.authenticationRequired = false;
  state.collaboratorRows.length = 0;
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  resetOrganization();
});

describe("organization Revision 2", () => {
  it("saves the icon on blur and patches Default color independently", async () => {
    const user = userEvent.setup();
    render(<TaskAppearancePicker taskId="task-1" />);

    const icon = screen.getByLabelText("Icon");
    await user.clear(icon);
    await user.type(icon, "UI");
    fireEvent.blur(icon);

    await waitFor(() => expect(state.editAppearance).toHaveBeenCalledOnce());
    expect(state.editAppearance.mock.calls[0]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      icon: "UI",
    });

    await user.click(screen.getByRole("button", { name: "Default" }));
    await waitFor(() => expect(state.editAppearance).toHaveBeenCalledTimes(2));
    expect(state.editAppearance.mock.calls[1]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      color: null,
    });
  });

  it("keeps the appearance submenu usable from the real task dropdown", async () => {
    const user = userEvent.setup();
    render(<TaskOrganizationDropdown taskId="task-1" canEdit title="Task" />);

    const launcher = screen.getByRole("button", { name: "Organize Task" });
    await user.click(launcher);
    await user.click(screen.getByRole("menuitem", { name: "Task appearance" }));
    const icon = screen.getByLabelText("Icon");
    expect(icon).toBeTruthy();

    await user.clear(icon);
    expect(icon.isConnected).toBe(true);
    expect(document.activeElement).toBe(icon);
    await user.type(icon, "UI");
    expect(icon.isConnected).toBe(true);
    expect(document.activeElement).toBe(icon);
    expect(screen.getByDisplayValue("UI")).toBe(icon);
    await user.keyboard("{ArrowLeft}");
    expect(icon.isConnected).toBe(true);
    expect(document.activeElement).toBe(icon);
    await user.keyboard("{Enter}");

    await waitFor(() => expect(state.editAppearance).toHaveBeenCalledOnce());
    expect(state.editAppearance.mock.calls[0]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      icon: "UI",
    });

    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(launcher));
  });

  it("moves a closed task without reopening retained tabs, but opens a live group member", async () => {
    const user = userEvent.setup();
    const closedMemberTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("closed-member", "Closed member");
    const closedTaskTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("closed-task", "Closed task");
    useEpicCanvasStore.setState({ openTabOrder: [], activeTabId: null });
    state.view.groups = {
      version: "0",
      groups: [
        { groupId: "group-1", name: "Project", color: "#445566", position: 0 },
      ],
      memberships: [
        { taskId: "closed-member", groupId: "group-1", position: 0 },
      ],
    };
    state.view.appearances = [
      { taskId: "closed-member", version: "0", color: null, icon: null },
      { taskId: "closed-task", version: "0", color: null, icon: null },
    ];

    render(
      <TaskOrganizationDropdown
        taskId="closed-task"
        canEdit
        title="Closed task"
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Organize Closed task" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Add to group" }));
    const firstProjectItem = screen.getByRole("menuitem", { name: "Project" });
    firstProjectItem.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
    expect(
      useEpicCanvasStore.getState().tabsById[closedMemberTabId],
    ).toBeDefined();
    expect(
      useEpicCanvasStore.getState().tabsById[closedTaskTabId],
    ).toBeDefined();

    cleanup();
    state.command.mockClear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    const openMemberTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("open-member", "Open member");
    const closedAgainTabId = useEpicCanvasStore
      .getState()
      .openEpicTab("closed-again", "Closed again");
    useEpicCanvasStore.setState({
      openTabOrder: [openMemberTabId],
      activeTabId: openMemberTabId,
    });
    state.view.groups.memberships = [
      { taskId: "open-member", groupId: "group-1", position: 0 },
    ];
    state.view.appearances = [
      { taskId: "open-member", version: "0", color: null, icon: null },
      { taskId: "closed-again", version: "0", color: null, icon: null },
    ];

    render(
      <TaskOrganizationDropdown
        taskId="closed-again"
        canEdit
        title="Closed again"
      />,
    );
    await user.click(
      screen.getByRole("button", { name: "Organize Closed again" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Add to group" }));
    const secondProjectItem = screen.getByRole("menuitem", {
      name: "Project",
    });
    secondProjectItem.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
        openMemberTabId,
        closedAgainTabId,
      ]),
    );
  });

  it("enters the appearance submenu through keyboard navigation", async () => {
    const user = userEvent.setup();
    render(<TaskOrganizationDropdown taskId="task-1" canEdit title="Task" />);

    const launcher = screen.getByRole("button", { name: "Organize Task" });
    launcher.focus();
    await user.keyboard("{Enter}");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowRight}");

    const icon = screen.getByLabelText("Icon");
    await waitFor(() => expect(document.activeElement).toBe(icon));
    await user.clear(icon);
    await user.type(icon, "K");
    expect(document.activeElement).toBe(icon);
    expect(screen.getByDisplayValue("K")).toBe(icon);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(launcher));
  });

  it("keeps a context-menu picker connected and focused after a deferred icon save", async () => {
    const user = userEvent.setup();
    let resolveSave: (() => void) | undefined;
    state.editAppearance.mockImplementation((action) => {
      if (action.icon !== undefined) {
        return new Promise<void>((resolve) => {
          resolveSave = resolve;
        });
      }
      return Promise.resolve();
    });
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Task row</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TaskOrganizationMenu
            taskId="task-1"
            canEdit
            title="Task"
            rightsUnknown={false}
            onEditGroup={null}
          />
        </ContextMenuContent>
      </ContextMenu>,
    );

    const taskRow = screen.getByRole("button", { name: "Task row" });
    fireEvent.contextMenu(taskRow);
    await user.click(screen.getByRole("menuitem", { name: "Task appearance" }));
    const icon = screen.getByLabelText("Icon");
    await user.clear(icon);
    await user.type(icon, "UI");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(resolveSave).toBeDefined());
    if (icon instanceof HTMLInputElement && icon.disabled) {
      // Browsers dispatch focusout when disabling the focused input; jsdom's
      // disabled blur is a no-op, so model that native transition explicitly.
      icon.disabled = false;
      icon.blur();
      expect(document.activeElement).toBe(document.body);
      icon.disabled = true;
    }
    const resolve = resolveSave;
    if (resolve === undefined) throw new Error("Expected pending icon save");
    await act(async () => {
      resolve();
      await Promise.resolve();
    });

    if (!(icon instanceof HTMLInputElement)) {
      throw new Error("Expected icon input");
    }
    await waitFor(() => {
      expect(icon.readOnly).toBe(false);
      expect(icon.disabled).toBe(false);
    });
    expect(icon.isConnected).toBe(true);
    expect(document.activeElement).toBe(icon);
    await user.clear(icon);
    await user.type(icon, "NEXT");
    expect(document.activeElement).toBe(icon);
    expect(screen.getByDisplayValue("NEXT")).toBe(icon);
  });

  it("keeps an applied label checkbox focused across a deferred Space toggle", async () => {
    const user = userEvent.setup();
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    state.view.catalog = [owned];
    state.view.taskLabels = {
      "task-1": { labels: [appliedLabel(owned)], removed: [] },
    };
    const resolves: Array<() => void> = [];
    state.command.mockImplementation((action) => {
      if (action.kind === "labels") {
        return new Promise<void>((resolve) => {
          resolves.push(resolve);
        });
      }
      return Promise.resolve();
    });
    const dialog = { kind: "labels" as const, taskId: "task-1", canEdit: true };
    const rendered = renderDialog(dialog);

    const checkbox = screen.getByRole("checkbox", { name: "Owned" });
    checkbox.focus();
    await user.keyboard(" ");
    await waitFor(() => expect(resolves).toHaveLength(1));
    expect(state.command.mock.calls[0]?.[0]).toMatchObject({
      kind: "labels",
      taskId: "task-1",
      operations: [
        { operation: "remove", ownerId: "user-1", labelId: "owned" },
      ],
    });

    await user.keyboard(" ");
    expect(resolves).toHaveLength(1);

    // Browsers drop focus when disabling the active native button; jsdom's
    // disabled blur is a no-op, so model that transition explicitly.
    if (checkbox instanceof HTMLButtonElement && checkbox.disabled) {
      checkbox.disabled = false;
      checkbox.blur();
      expect(document.activeElement).toBe(document.body);
      checkbox.disabled = true;
    }
    state.view.taskLabels = {
      "task-1": {
        labels: [],
        removed: [
          {
            ownerId: "user-1",
            labelId: "owned",
            assignmentId: "owned-assignment",
          },
        ],
      },
    };
    rendered.rerender(
      withQueryClient(
        <OrganizationDialogHost dialog={dialog} onClose={vi.fn()} />,
      ),
    );
    const resolveFirst = resolves.at(0);
    if (resolveFirst === undefined)
      throw new Error("Expected pending label toggle");
    await act(async () => {
      resolveFirst();
      await Promise.resolve();
    });

    expect(checkbox.isConnected).toBe(true);
    expect(document.activeElement).toBe(checkbox);
    await user.keyboard(" ");
    await waitFor(() => expect(resolves).toHaveLength(2));
    expect(state.command.mock.calls[1]?.[0]).toMatchObject({
      kind: "labels",
      taskId: "task-1",
      operations: [{ operation: "attach", labelId: "owned" }],
    });
    const resolveSecond = resolves.at(1);
    if (resolveSecond === undefined)
      throw new Error("Expected second label toggle");
    await act(async () => {
      resolveSecond();
      await Promise.resolve();
    });
  });

  it("does not reclaim focus after an intentional navigation away during a pointer toggle", async () => {
    const user = userEvent.setup();
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    state.view.catalog = [owned];
    state.view.taskLabels = {
      "task-1": { labels: [appliedLabel(owned)], removed: [] },
    };
    let resolveToggle: (() => void) | undefined;
    state.command.mockImplementation((action) => {
      if (action.kind === "labels") {
        return new Promise<void>((resolve) => {
          resolveToggle = resolve;
        });
      }
      return Promise.resolve();
    });
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

    const checkbox = screen.getByRole("checkbox", { name: "Owned" });
    const search = screen.getByRole("searchbox", { name: /labels/i });
    await user.click(checkbox);
    await waitFor(() => expect(resolveToggle).toBeDefined());
    search.focus();
    expect(document.activeElement).toBe(search);

    const resolve = resolveToggle;
    if (resolve === undefined) throw new Error("Expected pending label toggle");
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(search);
  });

  it("resets both personal appearance fields only when an override exists", async () => {
    const user = userEvent.setup();
    render(<TaskAppearancePicker taskId="task-1" />);

    const icon = screen.getByLabelText("Icon");
    await user.clear(icon);
    await user.type(icon, "UI");
    await user.click(screen.getByRole("button", { name: "Reset" }));

    await waitFor(() => expect(state.editAppearance).toHaveBeenCalledTimes(2));
    expect(state.editAppearance.mock.calls[0]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      icon: "UI",
    });
    expect(state.editAppearance.mock.calls[1]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      color: null,
      icon: null,
    });
  });

  it("stops every edit in a picker that is already open when the host stops taking organization commands", async () => {
    const user = userEvent.setup();
    const rendered = render(<TaskAppearancePicker taskId="task-1" />);
    const icon = screen.getByLabelText("Icon");
    // An edit begun while the host could take it, and not yet saved.
    await user.clear(icon);
    await user.type(icon, "UI");
    expect(icon.hasAttribute("disabled")).toBe(false);

    // Radix keeps an open submenu mounted when its trigger is disabled, so
    // the picker sees only the new context, with the same cached view.
    state.override.current = { ...state.organization, supported: false };
    rendered.rerender(
      withQueryClient(<TaskAppearancePicker taskId="task-1" />),
    );

    expect(screen.getByLabelText("Icon").hasAttribute("disabled")).toBe(true);
    const colorControls = screen
      .getByRole("button", { name: "Default" })
      .closest("fieldset");
    expect(colorControls?.hasAttribute("disabled")).toBe(true);
    expect(
      screen.getByRole("button", { name: "Reset" }).hasAttribute("disabled"),
    ).toBe(true);

    // And nothing gets through when it is tried: the drafted icon's save, the
    // colour buttons, and Reset.
    fireEvent.submit(screen.getByRole("form", { name: "Task appearance" }));
    await user.click(screen.getByRole("button", { name: "Default" }));
    await user.click(screen.getByRole("button", { name: "Choose color" }));
    await user.click(screen.getByRole("button", { name: "Reset" }));
    expect(state.editAppearance).not.toHaveBeenCalled();
    expect(state.command).not.toHaveBeenCalled();
  });

  it("does not offer Reset when the task has no personal override", () => {
    state.view.appearances = [
      { taskId: "task-1", version: "0", color: null, icon: null },
    ];
    render(<TaskAppearancePicker taskId="task-1" />);

    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
  });

  it("keeps the drafted icon visible and read-only until its save is acknowledged", async () => {
    const user = userEvent.setup();
    let resolveSave: (() => void) | undefined;
    state.editAppearance.mockImplementation((action) => {
      if (action.icon !== undefined) {
        return new Promise<void>((resolve) => {
          resolveSave = resolve;
        });
      }
      return Promise.resolve();
    });
    render(<TaskAppearancePicker taskId="task-1" />);

    const icon = screen.getByLabelText("Icon");
    await user.clear(icon);
    await user.type(icon, "UI");
    fireEvent.blur(icon);

    await waitFor(() => expect(resolveSave).toBeDefined());
    expect(screen.getByDisplayValue("UI")).toBeTruthy();
    expect(icon.getAttribute("readonly")).not.toBeNull();
    expect(icon.getAttribute("disabled")).toBeNull();
    await user.type(icon, "X");
    expect(screen.getByDisplayValue("UI")).toBeTruthy();

    const resolve = resolveSave;
    if (resolve === undefined) throw new Error("Expected pending icon save");
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
  });

  it("does not reclaim focus from Default after an icon save started by Enter", async () => {
    const user = userEvent.setup();
    let resolveIconSave: (() => void) | undefined;
    state.editAppearance.mockImplementation((action) => {
      if (action.icon !== undefined) {
        return new Promise<void>((resolve) => {
          resolveIconSave = resolve;
        });
      }
      return Promise.resolve();
    });
    render(<TaskAppearancePicker taskId="task-1" />);

    const icon = screen.getByLabelText("Icon");
    await user.clear(icon);
    await user.type(icon, "UI");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(resolveIconSave).toBeDefined());

    const defaultButton = screen.getByRole("button", { name: "Default" });
    await user.click(defaultButton);
    expect(state.editAppearance.mock.calls[1]?.[0]).toEqual({
      kind: "appearance",
      taskId: "task-1",
      color: null,
    });
    const resolve = resolveIconSave;
    if (resolve === undefined) throw new Error("Expected pending icon save");
    await act(async () => {
      resolve();
      await Promise.resolve();
    });

    expect(document.activeElement).toBe(defaultButton);
  });

  it("keeps picker keyboard input inside the submenu while allowing Escape out", () => {
    const parentKeyDown = vi.fn();
    render(
      <div role="toolbar" tabIndex={-1} onKeyDown={parentKeyDown}>
        <TaskAppearancePicker taskId="task-1" />
      </div>,
    );
    const icon = screen.getByLabelText("Icon");

    fireEvent.keyDown(icon, { key: "ArrowDown" });
    expect(parentKeyDown).not.toHaveBeenCalled();
    fireEvent.keyDown(icon, { key: "Escape" });
    expect(parentKeyDown).toHaveBeenCalledOnce();
  });

  it("renders one searchable owned catalog with assignment checkboxes", async () => {
    const user = userEvent.setup();
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    const second = label({
      ownerId: "user-1",
      labelId: "second",
      name: "Second",
    });
    const foreign = label({
      ownerId: "owner-2",
      labelId: "foreign",
      name: "Shared",
    });
    state.view.catalog = [owned, second];
    state.view.taskLabels = {
      "task-1": {
        labels: [appliedLabel(owned), appliedLabel(foreign)],
        removed: [],
      },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

    expect(screen.getByRole("searchbox", { name: /labels/i })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Owned" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Second" })).toBeTruthy();
    expect(screen.getAllByText("Shared")).toHaveLength(1);
    expect(screen.getByLabelText("Labels").textContent).toContain("Shared");
    expect(screen.queryByText("Applied labels")).toBeNull();
    expect(screen.queryByText("Your labels")).toBeNull();
    expect(screen.queryByRole("button", { name: "Manage Labels" })).toBeNull();

    await user.click(screen.getByRole("button", { name: "Options for Owned" }));
    expect(screen.getByRole("menuitem", { name: "Edit label" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete label" })).toBeTruthy();
    await user.keyboard("{Escape}");

    const ownedCheckbox = screen.getByRole("checkbox", { name: "Owned" });
    expect(ownedCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(screen.getAllByText("Owned")).toHaveLength(1);
    await user.click(ownedCheckbox);
    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command.mock.calls[0]?.[0]).toMatchObject({
      kind: "labels",
      taskId: "task-1",
      operations: [
        { operation: "remove", ownerId: "user-1", labelId: "owned" },
      ],
    });
    await user.click(screen.getByRole("checkbox", { name: "Second" }));
    await waitFor(() => expect(state.command).toHaveBeenCalledTimes(2));
    expect(state.command.mock.calls[1]?.[0]).toMatchObject({
      kind: "labels",
      taskId: "task-1",
      operations: [{ operation: "attach", labelId: "second" }],
    });
  });

  it("omits self attribution for own-only labels and includes You for mixed owners", () => {
    const own = label({ ownerId: "user-1", labelId: "own", name: "Mine" });
    state.view.taskLabels = {
      "task-1": { labels: [appliedLabel(own)], removed: [] },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: false });
    expect(screen.getByLabelText("Labels").textContent).toContain("Mine");
    expect(screen.getByLabelText("Labels").textContent).not.toContain("You");

    cleanup();
    const foreign = label({
      ownerId: "owner-2",
      labelId: "foreign",
      name: "Shared",
    });
    state.view.taskLabels = {
      "task-1": {
        labels: [appliedLabel(own), appliedLabel(foreign)],
        removed: [],
      },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: false });
    expect(screen.getByLabelText("Labels").textContent).toContain("You");
  });

  it("keeps the owned catalog while child label dialogs open and restores it on cancel", async () => {
    const user = userEvent.setup();
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    state.view.catalog = [owned];
    renderDialog({ kind: "manage-labels" });

    const search = screen.getByRole("searchbox", { name: /labels/i });
    const labelsSection = screen.getByLabelText("Labels");
    const opener = screen.getByRole("button", { name: "Options for Owned" });
    await user.type(search, "own");
    labelsSection.scrollTop = 120;
    await user.click(opener);
    await user.click(screen.getByRole("menuitem", { name: "Edit label" }));
    expect(
      screen.getByRole("heading", { name: "Edit label everywhere" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Cancel label edit" }),
    ).toBeNull();
    expect(labelsSection.isConnected).toBe(true);
    expect(search.isConnected).toBe(true);
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("heading", { name: "Manage Labels" })).toBeTruthy();
    expect(screen.getByLabelText("Labels")).toBe(labelsSection);
    expect(screen.getByRole("searchbox", { name: /labels/i })).toBe(search);
    expect(screen.getByDisplayValue("own")).toBe(search);
    expect(labelsSection.scrollTop).toBe(120);
    expect(document.activeElement).toBe(opener);
  });

  it("uses a separate delete confirmation with a child Cancel control", async () => {
    const user = userEvent.setup();
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    state.view.catalog = [owned];
    renderDialog({ kind: "manage-labels" });

    await user.click(screen.getByRole("button", { name: "Options for Owned" }));
    await user.click(screen.getByRole("menuitem", { name: "Delete label" }));
    expect(screen.getByRole("heading", { name: "Delete label" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.getByRole("heading", { name: "Manage Labels" })).toBeTruthy();
    expect(screen.getByText("Owned")).toBeTruthy();
    expect(state.command).not.toHaveBeenCalled();
  });

  it("reports only task-scoped pending work and uses truthful waiting copy", () => {
    const owned = label({
      ownerId: "user-1",
      labelId: "owned",
      name: "Owned",
    });
    state.view.catalog = [owned];
    state.view.pending = [
      { commandIds: ["command-1"], scope: "labels:task-1", status: "queued" },
      {
        commandIds: ["command-2"],
        scope: "appearance:task-1",
        status: "delivering",
      },
      { commandIds: ["command-3"], scope: "label:owned", status: "retrying" },
      { commandIds: ["command-4"], scope: "groups", status: "delivering" },
    ];
    render(<OrganizationSyncNote taskId="task-1" labels={[owned]} />);
    expect(screen.getByRole("status").textContent).toContain("Waiting to sync");

    cleanup();
    state.view.pending = [
      { commandIds: ["command-5"], scope: "groups", status: "delivering" },
    ];
    render(<OrganizationSyncNote taskId="task-1" labels={[owned]} />);
    expect(screen.queryByRole("status")).toBeNull();

    cleanup();
    state.view.pending = [
      { commandIds: ["command-6"], scope: "label:owned", status: "retrying" },
      { commandIds: ["command-7"], scope: "labels:task-1", status: "queued" },
    ];
    render(<OrganizationSyncNote taskId={null} labels={[owned]} />);
    expect(screen.getByRole("status").textContent).toContain("Waiting to sync");
  });
});

describe("TaskOrganizationMenu while the host connection is not ready", () => {
  const user = userEvent.setup();

  function contextOverride(input: {
    readonly view: OrganizationView | undefined;
    readonly supported: boolean;
    readonly hostSupport: boolean | null;
  }): void {
    state.override.current = {
      ...state.organization,
      supported: input.supported,
      hostSupport: input.hostSupport,
      readView: () => input.view,
    };
  }

  function groupedView(): OrganizationView {
    return {
      ...state.view,
      catalog: [label({ ownerId: "user-1", labelId: "mine", name: "Mine" })],
      groups: {
        version: "0",
        groups: [
          { groupId: "group-1", name: "Work", color: "#445566", position: 0 },
        ],
        memberships: [],
      },
    };
  }

  function renderTaskMenu() {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Task row</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TaskOrganizationMenu
            taskId="task-1"
            canEdit
            title="Task"
            rightsUnknown={false}
            onEditGroup={null}
          />
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
  }

  it("tells the person to update a host that has answered without the organization commands", () => {
    contextOverride({ view: undefined, supported: false, hostSupport: false });

    renderTaskMenu();

    const update = screen.getByRole("menuitem", {
      name: "Update this device to organize tasks",
    });
    expect(update.getAttribute("aria-disabled")).toBe("true");
    expect(screen.queryByRole("menuitem", { name: "Labels" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Add to group" })).toBeNull();
  });

  it("offers nothing, and no update prompt, before the host has answered", () => {
    contextOverride({ view: undefined, supported: false, hostSupport: null });

    renderTaskMenu();

    expect(screen.queryAllByRole("menuitem")).toEqual([]);
  });

  it("lists the account's cached groups but disables every command when the host is not ready to take them", async () => {
    contextOverride({
      view: groupedView(),
      supported: false,
      hostSupport: true,
    });

    renderTaskMenu();
    await user.click(screen.getByRole("menuitem", { name: "Add to group" }));

    expect(
      screen.queryByRole("menuitem", {
        name: "Update this device to organize tasks",
      }),
    ).toBeNull();
    for (const name of ["New group…", "Work"]) {
      expect(
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled"),
        `${name} is enabled`,
      ).toBe("true");
    }
    await user.click(screen.getByRole("menuitem", { name: "Labels" }));
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Mine" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
  });

  it("enables the same commands once the host is ready", async () => {
    contextOverride({
      view: groupedView(),
      supported: true,
      hostSupport: true,
    });

    renderTaskMenu();
    await user.click(screen.getByRole("menuitem", { name: "Add to group" }));

    for (const name of ["New group…", "Work"]) {
      expect(
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled"),
        `${name} is disabled`,
      ).toBeNull();
    }
    await user.click(screen.getByRole("menuitem", { name: "Labels" }));
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Mine" })
        .hasAttribute("disabled"),
    ).toBe(false);
    expect(screen.getByRole("button", { name: "New label" })).toBeTruthy();
  });
});

describe("a task's Labels submenu", () => {
  function ownAndOthers(): void {
    state.view.catalog = [
      label({ ownerId: "user-1", labelId: "mine", name: "Mine" }),
      label({ ownerId: "user-2", labelId: "theirs", name: "Theirs" }),
      label({
        ownerId: "user-1",
        labelId: "imported",
        name: "Imported",
        kind: "system",
      }),
    ];
  }

  function renderMenu(canEdit: boolean): void {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Task row</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <TaskOrganizationMenu
            taskId="task-1"
            canEdit={canEdit}
            title="Task"
            rightsUnknown={false}
            onEditGroup={null}
          />
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
  }

  function submenuItems(): readonly (string | null)[] {
    return Array.from(
      screen
        .getByRole("menu", { name: /Labels/ })
        .querySelectorAll('[role^="menuitem"]'),
      (item) => item.textContent,
    );
  }

  it("lists the person's own labels, then Factory, and not other people's or system labels", () => {
    ownAndOthers();
    renderMenu(true);

    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(submenuItems()).toEqual(["Mine", "Factory"]);
  });

  it("offers Factory and a New label row when the person has no labels", () => {
    renderMenu(true);

    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(submenuItems()).toEqual(["Factory"]);
    expect(screen.getByRole("button", { name: "New label" })).toBeTruthy();
  });

  it("attaches an unticked label with its id, and keeps the menu open", async () => {
    ownAndOthers();
    renderMenu(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
    const mine = screen.getByRole("menuitemcheckbox", { name: "Mine" });
    expect(mine.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(mine);

    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command.mock.calls[0]?.[0]).toEqual({
      kind: "labels",
      taskId: "task-1",
      operations: [{ operation: "attach", labelId: "mine" }],
    });
    expect(screen.getByRole("menuitemcheckbox", { name: "Mine" })).toBe(mine);
  });

  it("removes a ticked label by its owner and id", async () => {
    ownAndOthers();
    state.view.taskLabels = {
      "task-1": {
        labels: [appliedLabel(state.view.catalog[0])],
        removed: [],
      },
    };
    renderMenu(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
    const mine = screen.getByRole("menuitemcheckbox", { name: "Mine" });
    expect(mine.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(mine);

    await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
    expect(state.command.mock.calls[0]?.[0]).toEqual({
      kind: "labels",
      taskId: "task-1",
      operations: [{ operation: "remove", ownerId: "user-1", labelId: "mine" }],
    });
  });

  it("disables the labels for a task the person may not edit, and sends nothing", () => {
    ownAndOthers();
    renderMenu(false);
    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
    const mine = screen.getByRole("menuitemcheckbox", { name: "Mine" });

    expect(mine.hasAttribute("disabled")).toBe(true);
    fireEvent.click(mine);
    expect(state.command).not.toHaveBeenCalled();
  });

  it("disables the labels until the task's own labels have loaded", () => {
    ownAndOthers();
    state.view.taskLabels = {};
    renderMenu(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Mine" })
        .hasAttribute("disabled"),
    ).toBe(true);
  });

  it("draws the same panel in the dropdown", async () => {
    ownAndOthers();
    render(<TaskOrganizationDropdown taskId="task-1" canEdit title="Task" />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Organize Task" }));

    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(submenuItems()).toEqual(["Mine", "Factory"]);
  });
});

describe("a History row's organize menus and their last row", () => {
  const item: HistoryItem = {
    listedByPeerId: "host-1",
    id: "task-1",
    epicId: "task-1",
    taskType: "epic",
    title: "Task",
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
  };

  /** The open menu's own role, whichever menu primitive drew it. */
  function openMenu(): HTMLElement {
    return screen.getByRole("menu");
  }

  async function openDropdown(): Promise<HTMLElement> {
    render(<HistoryOrganizationDropdown item={item} canEdit />);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Organize Task" }));
    return openMenu();
  }

  function renderRightClick(): HTMLElement {
    render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button type="button">Task row</button>
        </ContextMenuTrigger>
        <ContextMenuContent>
          <HistoryTaskOrganizationMenu item={item} canEdit />
          <ContextMenuItem>Open in background</ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>,
    );
    fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
    return openMenu();
  }

  it.each([
    ["the phone's ⋯ dropdown", openDropdown],
    ["the right-click menu", () => Promise.resolve(renderRightClick())],
  ] as const)(
    "opens the Labels panel, with no Manage labels…, from %s",
    async (_title, open) => {
      await open();

      fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));

      expect(
        screen.getByRole("textbox", { name: "Search labels" }),
      ).toBeTruthy();
      expect(
        screen.queryByRole("menuitem", { name: "Manage labels…" }),
      ).toBeNull();
    },
  );

  it("ends the phone's ⋯ dropdown on an item, not a divider", async () => {
    const menu = await openDropdown();

    expect(menu.lastElementChild?.getAttribute("role")).toBe("menuitem");
  });

  it("ends the phone's ⋯ dropdown on an item when the host must be updated first", async () => {
    state.override.current = {
      ...state.organization,
      hostSupport: false,
      readView: () => undefined,
    };

    const menu = await openDropdown();

    expect(menu.lastElementChild?.textContent).toBe(
      "Update this device to organize tasks",
    );
  });

  it("keeps a divider between the right-click menu's organize items and the items History puts below them", () => {
    const menu = renderRightClick();

    const last = menu.lastElementChild;
    expect(last?.textContent).toBe("Open in background");
    expect(last?.previousElementSibling?.getAttribute("role")).toBe(
      "separator",
    );
  });
});
