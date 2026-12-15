import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  within,
} from "@testing-library/react";
import { userEvent, type UserEvent } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type {
  OrganizationAction,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
import {
  OrganizationDialogHost,
  type OrganizationDialog,
} from "@/components/organization/organization-dialogs";
import {
  TaskOrganizationDropdown,
  TaskOrganizationMenu,
} from "@/components/organization/task-organization-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

const TASK_ID = "task-1";
const SYSTEM_NAME_REFUSAL =
  "This name belongs to a system label. Choose another name.";
const NEW_LABEL_ID = "00000000-0000-4000-8000-000000000001";

/** The nine label colours, in the order the editor offers them. */
const COLORS = [
  ["Gray", "#c4c7c5"],
  ["Blue", "#8ab4f8"],
  ["Red", "#f28b82"],
  ["Yellow", "#fdd663"],
  ["Green", "#81c995"],
  ["Pink", "#ff8bcb"],
  ["Purple", "#c58af9"],
  ["Cyan", "#78d9ec"],
  ["Orange", "#fcad70"],
] as const;
const [, BLUE] = COLORS[1];
const [, RED] = COLORS[2];
const [, YELLOW] = COLORS[3];
const [, GREEN] = COLORS[4];
const [, PINK] = COLORS[5];
const [, PURPLE] = COLORS[6];
const [, CYAN] = COLORS[7];

const state = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  const command = vi.fn<(action: OrganizationAction) => Promise<void>>(() =>
    Promise.resolve(),
  );
  const organization = {
    supported: true,
    hostSupport: true,
    userId: "user-1",
    readView: (): OrganizationView => view,
    subscribeView: () => () => undefined,
    register: vi.fn(
      (_key: string, _taskIds: readonly string[]) => () => undefined,
    ),
    openDialog: vi.fn<(dialog: OrganizationDialog) => void>(),
    command,
    editAppearance: () => Promise.resolve(),
    refresh: () => Promise.resolve(),
  };
  return {
    view,
    command,
    organization,
    collaboratorRows: [] as Array<{
      readonly userId: string;
      readonly displayName: string;
    }>,
    mobile: false,
    setTaskKind: vi.fn<(request: unknown) => Promise<void>>(),
  };
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

function render(ui: ReactNode) {
  return renderUi(
    <QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>,
  );
}

vi.mock("@/hooks/organization/organization-context", async (load) => {
  const actual =
    await load<typeof import("@/hooks/organization/organization-context")>();
  const { organizationViewHookOverrides } =
    await import("@/__tests__/organization-view-source");
  return {
    ...actual,
    useOrganization: () => state.organization,
    useOrganizationTasks: () => state.organization,
    ...organizationViewHookOverrides(
      () => state.organization.readView(),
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

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => state.mobile,
}));

// The Factory row is the real one. The task list and the computer it reads a
// task's kind from are not stood up here (its own cases are in
// use-epic-get-task-contexts-query.test.tsx): this file needs a task the
// person may make a factory.
vi.mock("@/components/task-bots/listed-task", () => ({
  useListedTask: (taskId: string) => ({
    row: {
      id: taskId,
      taskType: "epic",
      title: "Fix login",
      recentAt: 0,
      kind: "task",
      badgeColor: null,
      ownerEnvironmentId: undefined,
      accessType: undefined,
      permissionUserId: undefined,
      organizationId: undefined,
      creatorId: null,
      homeLocal: false,
      localHostId: null,
    },
    reading: false,
    failed: false,
    hostId: "host-1",
  }),
  useNextFactoryBadgeColor: () => "blue",
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/epic/use-epic-set-task-kind-mutation", () => ({
  useEpicSetTaskKind: () => ({
    mutateAsync: (request: unknown) => state.setTaskKind(request),
  }),
}));

// The sheet portals to <body> and re-asserts the app theme there; the provider
// itself is not under test.
vi.mock("@/providers/use-resolved-theme", () => ({
  useResolvedTheme: () => ({ resolvedTheme: "light", themePreset: "neutral" }),
}));

vi.mock("@/components/layout/tabs/tab-appearance-menu", () => ({
  TabColorPicker: () => null,
}));

function ownLabel(
  labelId: string,
  name: string,
  color: string,
): LabelDefinition {
  return {
    ownerId: "user-1",
    labelId,
    kind: "custom",
    systemKey: null,
    name,
    color,
    version: "0",
  };
}

function systemLabel(
  systemKey: "imported" | "automation",
  name: string,
): LabelDefinition {
  return {
    ownerId: "system",
    labelId: systemKey,
    kind: "system",
    systemKey,
    name,
    color: null,
    version: "0",
  };
}

function onTask(definition: LabelDefinition): TaskLabel {
  return { ...definition, assignmentId: `${definition.labelId}-assignment` };
}

const BUG = ownLabel("bug", "Bug", BLUE);
const DOCS = ownLabel("docs", "Docs", RED);
const BACKEND = ownLabel("backend", "Backend", YELLOW);
/** A label another person put on the task. */
const ROADMAP: LabelDefinition = {
  ownerId: "user-2",
  labelId: "roadmap",
  name: "Roadmap",
  color: CYAN,
  kind: "custom",
  systemKey: null,
  version: "0",
};

/** The labels the person can see, and which of them are on the task. */
function seedLabels(
  catalog: readonly LabelDefinition[],
  onTheTask: readonly LabelDefinition[],
): void {
  state.view.catalog = [...catalog];
  state.view.taskLabels = {
    [TASK_ID]: { labels: onTheTask.map(onTask), removed: [] },
  };
}

beforeEach(() => {
  state.command.mockReset();
  state.command.mockImplementation(() => Promise.resolve());
  state.organization.openDialog.mockReset();
  state.organization.supported = true;
  state.setTaskKind.mockReset();
  // A refused write settles the Factory row at once, so no pressed state
  // outlives the case that pressed it.
  state.setTaskKind.mockImplementation(() =>
    Promise.reject(new Error("refused")),
  );
  state.mobile = false;
  state.collaboratorRows.length = 0;
  seedLabels([BUG, DOCS, BACKEND], []);
  const randomUuid = vi
    .spyOn(crypto, "randomUUID")
    .mockReturnValue(NEW_LABEL_ID);
  onTestFinished(() => {
    randomUuid.mockRestore();
  });
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  vi.useRealTimers();
});

interface MenuOptions {
  readonly canEdit: boolean;
  readonly poolLabelFallback: boolean;
}
const EDITOR: MenuOptions = { canEdit: true, poolLabelFallback: false };

function renderContextMenu(options: MenuOptions): void {
  render(
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <button type="button">Task row</button>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <TaskOrganizationMenu
          taskId={TASK_ID}
          canEdit={options.canEdit}
          title="Fix login"
          poolLabelFallback={options.poolLabelFallback}
          rightsUnknown={false}
          onEditGroup={null}
        />
      </ContextMenuContent>
    </ContextMenu>,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
}

function renderDropdown(): void {
  render(
    <TaskOrganizationDropdown taskId={TASK_ID} canEdit title="Fix login" />,
  );
}

/** The task's right-click menu with its Labels panel open. */
async function openPanel(options: MenuOptions): Promise<UserEvent> {
  const user = userEvent.setup();
  renderContextMenu(options);
  await user.click(screen.getByRole("menuitem", { name: "Labels" }));
  return user;
}

/** The "⋯" dropdown, which a task's header and a History row use, with Labels open. */
async function openDropdownPanel(): Promise<UserEvent> {
  const user = userEvent.setup();
  renderDropdown();
  await user.click(screen.getByRole("button", { name: "Organize Fix login" }));
  await user.click(screen.getByRole("menuitem", { name: "Labels" }));
  return user;
}

function searchField(): HTMLInputElement {
  const field = screen.getByRole("textbox", { name: "Search labels" });
  if (!(field instanceof HTMLInputElement))
    throw new Error("The search field is not an input");
  return field;
}

function ownRow(name: string | RegExp): HTMLElement {
  return screen.getByRole("menuitemcheckbox", { name });
}

function commands(): readonly OrganizationAction[] {
  return state.command.mock.calls.map(([action]) => action);
}

/** The headings of the groups the panel shows under the list, in order. */
function groupNames(): readonly (string | null | undefined)[] {
  return screen.queryAllByRole("group").map((group) => {
    const heading = group.getAttribute("aria-labelledby");
    return heading === null
      ? null
      : document.getElementById(heading)?.textContent;
  });
}

function editorForm(name: string): HTMLElement {
  return screen.getByRole("form", { name });
}

function nameField(form: HTMLElement): HTMLInputElement {
  const field = within(form).getByRole("textbox");
  if (!(field instanceof HTMLInputElement))
    throw new Error("The name field is not an input");
  return field;
}

function colorRadio(form: HTMLElement, name: string): HTMLElement {
  return within(form).getByRole("radio", { name });
}

function chosenColor(form: HTMLElement): string | null {
  return (
    within(form)
      .getAllByRole("radio")
      .find((radio) => radio.getAttribute("aria-checked") === "true")
      ?.getAttribute("aria-label") ?? null
  );
}

/** What a person hears for the control holding focus. */
function focused(): string | null {
  const active = document.activeElement;
  return active?.getAttribute("aria-label") ?? active?.textContent ?? null;
}

async function openNewLabelEditor(user: UserEvent): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: "New label" }));
  return editorForm("New label");
}

async function openLabelEditor(
  user: UserEvent,
  name: string,
): Promise<HTMLElement> {
  await user.click(screen.getByRole("button", { name: `Edit ${name}` }));
  return editorForm(`Edit ${name}`);
}

describe("the Labels panel in a task's menu", () => {
  describe("opening it", () => {
    /** A fake clock, as the panel hands focus to its search field on a timer. */
    function useClock(): UserEvent {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    }

    async function advance(ms: number): Promise<void> {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    }

    it.each([
      [
        "the right-click menu",
        () => {
          renderContextMenu(EDITOR);
          return Promise.resolve();
        },
      ],
      [
        "the dropdown",
        async (user: UserEvent) => {
          renderDropdown();
          await user.click(
            screen.getByRole("button", { name: "Organize Fix login" }),
          );
        },
      ],
    ] as const)(
      "focuses the search field when %s opens it by a click",
      async (_title, openMenu) => {
        const user = useClock();
        await openMenu(user);

        await user.click(screen.getByRole("menuitem", { name: "Labels" }));
        await advance(0);

        expect(document.activeElement).toBe(searchField());
      },
    );

    it("focuses the search field when the pointer rests on Labels until it opens", async () => {
      const user = useClock();
      renderContextMenu(EDITOR);

      await user.hover(screen.getByRole("menuitem", { name: "Labels" }));
      // Radix opens a hovered submenu after 100ms.
      await advance(100);
      await advance(0);

      expect(document.activeElement).toBe(searchField());
    });

    it("focuses the search field, not Factory, when the keyboard opens it", async () => {
      const user = useClock();
      renderContextMenu(EDITOR);
      screen.getByRole("menuitem", { name: "Labels" }).focus();

      await user.keyboard("{ArrowRight}");
      await advance(0);

      expect(document.activeElement).toBe(searchField());
      expect(ownRow(/^Factory/).getAttribute("aria-disabled")).toBeNull();
    });
  });

  describe("search", () => {
    it("only filters: it hides what does not match, ignoring case, and creates nothing", async () => {
      const user = await openPanel(EDITOR);

      await user.type(searchField(), "BAC");

      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Bug" }),
      ).toBeNull();
      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Docs" }),
      ).toBeNull();
      expect(ownRow("Backend")).toBeTruthy();
      expect(state.command).not.toHaveBeenCalled();
    });

    it("ticks the first match on Enter, keeps the menu open, and clears the field", async () => {
      const user = await openPanel(EDITOR);

      await user.type(searchField(), "b{Enter}");

      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "bug" }],
        },
      ]);
      expect(screen.getByRole("menu", { name: /Labels/ })).toBeTruthy();
      expect(searchField().value).toBe("");
      expect(ownRow("Docs")).toBeTruthy();
    });

    it("unticks a first match that is already on the task", async () => {
      seedLabels([BUG, DOCS, BACKEND], [BUG]);
      const user = await openPanel(EDITOR);

      await user.type(searchField(), "bug{Enter}");

      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [
            { operation: "remove", ownerId: "user-1", labelId: "bug" },
          ],
        },
      ]);
    });

    it("says no label matches and creates nothing on Enter", async () => {
      const user = await openPanel(EDITOR);

      await user.type(searchField(), "zebra{Enter}");

      expect(screen.getByRole("status").textContent).toBe("No labels match.");
      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Bug" }),
      ).toBeNull();
      expect(state.command).not.toHaveBeenCalled();
    });

    it("filters labels from others and system labels with the same search", async () => {
      seedLabels(
        [BUG, ROADMAP],
        [ROADMAP, systemLabel("imported", "Imported")],
      );
      const user = await openPanel(EDITOR);
      expect(groupNames()).toEqual(["Labels from others", "System labels"]);

      await user.type(searchField(), "road");
      expect(groupNames()).toEqual(["Labels from others"]);

      await user.clear(searchField());
      await user.type(searchField(), "imp");
      expect(groupNames()).toEqual(["System labels"]);
      expect(ownRow("Imported")).toBeTruthy();
      expect(
        screen.queryByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeNull();

      await user.clear(searchField());
      await user.type(searchField(), "bug");
      expect(groupNames()).toEqual([]);
    });
  });

  describe("New label", () => {
    it("opens an editor under the list on the next colour the person has not used", async () => {
      const user = await openPanel(EDITOR);

      const form = await openNewLabelEditor(user);

      expect(chosenColor(form)).toBe("Green");
      expect(nameField(form).value).toBe("");
      expect(within(form).queryByRole("button", { name: "Delete" })).toBeNull();
      expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    });

    it.each([
      ["Blue when the person has no labels", [], "Blue"],
      [
        "Red past a colour already used, however its hex is written",
        [ownLabel("a", "A", "#8AB4F8")],
        "Red",
      ],
      [
        "Gray last, when it is the only colour left",
        COLORS.slice(1).map(([name, hex]) => ownLabel(name, name, hex)),
        "Gray",
      ],
      [
        "Blue again when all nine are used",
        COLORS.map(([name, hex]) => ownLabel(name, name, hex)),
        "Blue",
      ],
    ] as const)("starts on %s", async (_title, catalog, expected) => {
      seedLabels(catalog, []);
      const user = await openPanel(EDITOR);

      expect(chosenColor(await openNewLabelEditor(user))).toBe(expected);
    });

    it.each([
      ["what was searched when nothing matched", "  zebra ", "zebra"],
      ["empty when something matched", "bug", ""],
    ] as const)("starts its name as %s", async (_title, search, expected) => {
      const user = await openPanel(EDITOR);
      await user.type(searchField(), search);

      expect(nameField(await openNewLabelEditor(user)).value).toBe(expected);
    });

    it("creates the label and puts it on the task with Enter, then clears the search", async () => {
      const user = await openPanel(EDITOR);
      await user.type(searchField(), "zebra");
      const form = await openNewLabelEditor(user);
      expect(document.activeElement).toBe(nameField(form));

      await user.clear(nameField(form));
      await user.type(nameField(form), "Chores{Enter}");

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: NEW_LABEL_ID,
            name: "Chores",
            color: GREEN,
          },
        },
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: NEW_LABEL_ID }],
        },
      ]);
      expect(screen.queryByRole("form")).toBeNull();
      expect(searchField().value).toBe("");
    });

    it("keeps the editor and what was typed when the host refuses the label", async () => {
      state.command.mockRejectedValueOnce(new Error("refused"));
      const user = await openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), "Chores{Enter}");

      expect(commands()).toHaveLength(1);
      expect(nameField(editorForm("New label")).value).toBe("Chores");
    });

    it("sends nothing when cancelled, and focus goes back to New label", async () => {
      const user = await openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Chores");

      await user.click(within(form).getByRole("button", { name: "Cancel" }));

      expect(screen.queryByRole("form")).toBeNull();
      expect(state.command).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "New label" }),
      );
    });
  });

  describe("editing a label", () => {
    it("opens in place of the row and renames and recolours it", async () => {
      const user = await openPanel(EDITOR);

      const form = await openLabelEditor(user, "Docs");

      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Docs" }),
      ).toBeNull();
      expect(form.previousElementSibling?.contains(ownRow("Bug"))).toBe(true);
      expect(form.nextElementSibling?.contains(ownRow("Backend"))).toBe(true);
      expect(nameField(form).value).toBe("Docs");
      expect(chosenColor(form)).toBe("Red");

      await user.clear(nameField(form));
      await user.type(nameField(form), "Guides");
      await user.click(colorRadio(form, "Purple"));
      await user.click(within(form).getByRole("button", { name: "Save" }));

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: "docs",
            name: "Guides",
            color: PURPLE,
          },
        },
      ]);
      expect(screen.queryByRole("form")).toBeNull();
      expect(document.activeElement).toBe(ownRow("Docs"));
    });

    it("just closes when saved unchanged", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.click(within(form).getByRole("button", { name: "Save" }));

      expect(state.command).not.toHaveBeenCalled();
      expect(screen.queryByRole("form")).toBeNull();
    });

    it("asks once before deleting, and Keep sends nothing", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.click(within(form).getByRole("button", { name: "Delete" }));

      expect(form.textContent).toContain("Delete “Docs” from every task?");
      expect(state.command).not.toHaveBeenCalled();
      await user.click(within(form).getByRole("button", { name: "Keep" }));
      expect(form.textContent).not.toContain("from every task?");
      expect(state.command).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(
        within(form).getByRole("button", { name: "Delete" }),
      );
    });

    it("deletes the label from the catalog once the question is answered Delete", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");
      await user.click(within(form).getByRole("button", { name: "Delete" }));

      await user.click(within(form).getByRole("button", { name: "Delete" }));

      expect(commands()).toEqual([
        { kind: "catalog", command: { operation: "delete", labelId: "docs" } },
      ]);
      expect(screen.queryByRole("form")).toBeNull();
    });
  });

  describe("names it refuses", () => {
    it.each([
      ["an empty name", "   ", "Give the label a name."],
      ["a system label's name", "Imported", SYSTEM_NAME_REFUSAL],
      ["a system label's name in capitals", "AUTOMATION", SYSTEM_NAME_REFUSAL],
      ["Factory, padded", "  factory ", SYSTEM_NAME_REFUSAL],
      [
        "a name the person uses, in other case",
        "bug",
        "You already have a label named “Bug”.",
      ],
    ] as const)("%s on a new label", async (_title, typed, message) => {
      const user = await openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), `${typed}{Enter}`);

      expect(within(form).getByRole("alert").textContent).toBe(message);
      expect(state.command).not.toHaveBeenCalled();
      expect(editorForm("New label")).toBe(form);
    });

    it("withdraws its refusal as soon as the name changes", async () => {
      const user = await openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "bug{Enter}");
      expect(within(form).getByRole("alert")).toBeTruthy();

      await user.type(nameField(form), "s");

      expect(within(form).queryByRole("alert")).toBeNull();
    });

    it("refuses renaming a label to another of the person's labels", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.clear(nameField(form));
      await user.type(nameField(form), "BACKEND{Enter}");

      expect(within(form).getByRole("alert").textContent).toBe(
        "You already have a label named “Backend”.",
      );
      expect(state.command).not.toHaveBeenCalled();
    });

    it("lets a label change the case of its own name", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.clear(nameField(form));
      await user.type(nameField(form), "DOCS{Enter}");

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: "docs",
            name: "DOCS",
            color: RED,
          },
        },
      ]);
    });
  });

  describe("system labels and labels from others", () => {
    function seedSharedImportedTask(): void {
      seedLabels(
        [
          BUG,
          ROADMAP,
          { ...ROADMAP, labelId: "elsewhere", name: "Elsewhere" },
          systemLabel("imported", "Imported"),
        ],
        [
          ROADMAP,
          systemLabel("imported", "Imported"),
          systemLabel("automation", "Automation"),
        ],
      );
      state.collaboratorRows.push({
        userId: "user-2",
        displayName: "Priya Shah",
      });
    }

    it("puts the system labels last, after the labels from others", async () => {
      seedSharedImportedTask();
      await openPanel(EDITOR);

      expect(groupNames()).toEqual(["Labels from others", "System labels"]);
      const newLabel = screen.getByRole("button", { name: "New label" });
      const [others, system] = screen.getAllByRole("group");
      expect(
        newLabel.compareDocumentPosition(others) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(
        others.compareDocumentPosition(system) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("shows Factory and a locked Imported there, and never Automation", async () => {
      seedSharedImportedTask();
      const user = await openPanel(EDITOR);
      const system = screen.getByRole("group", { name: "System labels" });
      const imported = within(system).getByRole("menuitemcheckbox", {
        name: "Imported",
      });

      expect(imported.getAttribute("aria-checked")).toBe("true");
      expect(imported.getAttribute("aria-disabled")).toBe("true");
      expect(
        screen.queryByRole("button", { name: "Edit Imported" }),
      ).toBeNull();
      await user.click(imported);
      expect(state.command).not.toHaveBeenCalled();
      expect(
        within(system).getByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeTruthy();
      expect(screen.queryByText("Automation")).toBeNull();
    });

    it("leaves Imported out of a task that does not carry it", async () => {
      seedLabels([BUG, systemLabel("imported", "Imported")], []);
      await openPanel(EDITOR);

      const system = screen.getByRole("group", { name: "System labels" });
      expect(within(system).getAllByRole("menuitemcheckbox")).toHaveLength(1);
      expect(
        within(system).getByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeTruthy();
    });

    it("makes the task a factory from Factory, and closes the menu as it always has", async () => {
      const user = await openPanel(EDITOR);

      await user.click(ownRow(/^Factory/));

      expect(state.setTaskKind).toHaveBeenCalledWith({
        hostId: "host-1",
        epicId: TASK_ID,
        kind: "factory",
        appearance: { color: "blue", mascot: null },
      });
      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("lists what others put on the task read-only, with the owner's name", async () => {
      seedSharedImportedTask();
      await openPanel(EDITOR);
      const others = screen.getByRole("group", { name: "Labels from others" });

      expect(within(others).getByText("Roadmap")).toBeTruthy();
      expect(within(others).getByText("Priya Shah")).toBeTruthy();
      expect(
        screen.queryByRole("menuitemcheckbox", { name: /Roadmap/ }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: "Edit Roadmap" })).toBeNull();
      // Another person's label that is not on this task is not listed.
      expect(screen.queryByText("Elsewhere")).toBeNull();
    });

    it("names an owner the task's people list lacks by their account", async () => {
      seedSharedImportedTask();
      state.collaboratorRows.length = 0;
      await openPanel(EDITOR);

      expect(screen.getByText("Shared · user-2")).toBeTruthy();
    });

    it("copies another person's label through the copy window, and closes the menu", async () => {
      seedSharedImportedTask();
      const user = await openPanel(EDITOR);

      await user.click(
        screen.getByRole("menuitem", { name: "Copy Roadmap to my labels" }),
      );

      expect(state.organization.openDialog).toHaveBeenCalledExactlyOnceWith({
        kind: "copy-label",
        taskId: TASK_ID,
        label: onTask(ROADMAP),
      });
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  describe("keyboard", () => {
    it("walks the field and the rows with Up and Down, skipping pencils, and wraps", async () => {
      seedLabels([BUG, DOCS, BACKEND, ROADMAP], [ROADMAP]);
      const user = await openPanel(EDITOR);
      searchField().focus();
      const seen: Array<string | null> = [];

      for (let step = 0; step < 7; step += 1) {
        seen.push(focused());
        await user.keyboard("{ArrowDown}");
      }

      expect(seen).toEqual([
        "Search labels",
        "Bug",
        "Docs",
        "Backend",
        "New label",
        "Copy Roadmap to my labels",
        "FactorySystem",
      ]);
      expect(focused()).toBe("Search labels");
      await user.keyboard("{ArrowUp}");
      expect(focused()).toBe("FactorySystem");
    });

    it("sends a character typed on a row to the search field", async () => {
      const user = await openPanel(EDITOR);
      searchField().focus();
      await user.keyboard("{ArrowDown}");
      expect(focused()).toBe("Bug");

      await user.keyboard("d");

      expect(document.activeElement).toBe(searchField());
      expect(searchField().value).toBe("d");
    });

    it("keeps Tab inside the panel, from its last control to its first and back", async () => {
      const user = await openPanel(EDITOR);
      screen.getByRole("button", { name: "New label" }).focus();

      await user.tab();
      expect(document.activeElement).toBe(searchField());

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "New label" }),
      );
    });

    it("reaches a label's pencil with Tab", async () => {
      const user = await openPanel(EDITOR);
      ownRow("Bug").focus();

      await user.tab();

      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Bug" }),
      );
    });

    it("offers the nine colours by name, Tab stops on the chosen one, and Left and Right choose", async () => {
      const user = await openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      expect(
        within(form)
          .getAllByRole("radio")
          .map((radio) => radio.getAttribute("aria-label")),
      ).toEqual(COLORS.map(([name]) => name));
      expect(
        within(form).getByRole("radiogroup", { name: "Label color" }),
      ).toBeTruthy();

      await user.tab();
      expect(document.activeElement).toBe(colorRadio(form, "Green"));

      await user.keyboard("{ArrowRight}");
      expect(chosenColor(form)).toBe("Pink");
      expect(document.activeElement).toBe(colorRadio(form, "Pink"));
      await user.keyboard("{ArrowLeft}{ArrowLeft}");
      expect(chosenColor(form)).toBe("Yellow");

      await user.click(colorRadio(form, "Gray"));
      await user.keyboard("{ArrowLeft}");
      expect(chosenColor(form)).toBe("Orange");
      await user.keyboard("{ArrowRight}");
      expect(chosenColor(form)).toBe("Gray");
    });

    it("steps back one level per Escape: the question, the editor, the panel, then the menu", async () => {
      const user = await openPanel(EDITOR);
      const form = await openLabelEditor(user, "Bug");
      await user.click(within(form).getByRole("button", { name: "Delete" }));
      expect(form.textContent).toContain("from every task?");

      await user.keyboard("{Escape}");
      expect(form.textContent).not.toContain("from every task?");
      expect(editorForm("Edit Bug")).toBe(form);
      expect(document.activeElement).toBe(
        within(form).getByRole("button", { name: "Delete" }),
      );

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("form")).toBeNull();
      expect(document.activeElement).toBe(ownRow("Bug"));
      expect(searchField()).toBeTruthy();

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole("menuitem", { name: "Labels" }),
      );

      await user.keyboard("{Escape}");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(state.command).not.toHaveBeenCalled();
    });

    it("steps back from the panel to Labels, not out of the menu, in the dropdown too", async () => {
      const user = await openDropdownPanel();
      searchField().focus();

      await user.keyboard("{Escape}");

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole("menuitem", { name: "Labels" }),
      );
    });

    it("creates a label with the keyboard alone, choosing its colour with the arrow keys", async () => {
      const user = await openPanel(EDITOR);
      searchField().focus();
      await user.keyboard("{ArrowUp}{ArrowUp}");
      expect(focused()).toBe("New label");

      await user.keyboard("{Enter}");
      await user.keyboard("Chores");
      await user.tab();
      await user.keyboard("{ArrowRight}{Enter}");

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: NEW_LABEL_ID,
            name: "Chores",
            color: PINK,
          },
        },
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: NEW_LABEL_ID }],
        },
      ]);
    });
  });

  describe("where the person may not change the task", () => {
    const READ_ONLY: MenuOptions = { canEdit: false, poolLabelFallback: false };

    it("shows the labels read-only: rows disabled, no pencils, no New label, Enter ticks nothing", async () => {
      seedLabels([BUG, DOCS, BACKEND], [BUG]);
      const user = await openPanel(READ_ONLY);

      for (const name of ["Bug", "Docs", "Backend"])
        expect(ownRow(name).hasAttribute("disabled")).toBe(true);
      expect(ownRow("Bug").getAttribute("aria-checked")).toBe("true");
      expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
      expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
      expect(ownRow(/^Factory/).textContent).toContain(
        "You can't edit this task.",
      );
      await user.type(searchField(), "docs{Enter}");
      expect(state.command).not.toHaveBeenCalled();
    });

    it("still copies another person's label", async () => {
      seedLabels([BUG, ROADMAP], [ROADMAP]);
      const user = await openPanel(READ_ONLY);

      await user.click(
        screen.getByRole("menuitem", { name: "Copy Roadmap to my labels" }),
      );

      expect(state.organization.openDialog).toHaveBeenCalledOnce();
    });

    it("cannot change or copy anything while the host does not take organization commands", async () => {
      seedLabels([BUG, ROADMAP], [ROADMAP]);
      state.organization.supported = false;
      await openPanel(EDITOR);

      expect(
        screen
          .getByRole("menuitem", { name: "Copy Roadmap to my labels" })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(ownRow("Bug").hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    });

    it("keeps a tab's labels read-only while a computer serves, even where the cloud lists the task", async () => {
      await openPanel({ canEdit: false, poolLabelFallback: true });

      expect(ownRow("Bug").hasAttribute("disabled")).toBe(true);
    });

    it("lets a tab edit the labels of a task the cloud lists, while the cloud serves", async () => {
      mountTestSelectionAuthority({
        hosts: [
          {
            hostId: "computer-offline",
            kind: "remote",
            teamOwned: false,
            route: "relay-refused",
          },
        ],
      });
      const user = await openPanel({ canEdit: false, poolLabelFallback: true });

      expect(ownRow("Bug").hasAttribute("disabled")).toBe(false);
      await user.click(ownRow("Bug"));
      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "bug" }],
        },
      ]);
    });
  });

  describe("the task menus", () => {
    it.each([
      ["right-click menu", () => openPanel(EDITOR)],
      ["dropdown", openDropdownPanel],
    ] as const)(
      'put no "Manage labels…" in the %s, only the panel',
      async (_title, open) => {
        await open();

        expect(searchField()).toBeTruthy();
        expect(
          screen.queryByRole("menuitem", { name: "Manage labels…" }),
        ).toBeNull();
      },
    );
  });
});

describe("the Labels sheet on a phone", () => {
  const sheet = {
    kind: "task-labels-sheet",
    taskId: TASK_ID,
    canEdit: true,
    poolLabelFallback: false,
    rightsUnknown: false,
    title: "Fix login",
  } as const satisfies OrganizationDialog;

  function renderSheet(dialog: OrganizationDialog): () => void {
    const onClose = vi.fn();
    render(<OrganizationDialogHost dialog={dialog} onClose={onClose} />);
    return onClose;
  }

  beforeEach(() => {
    state.mobile = true;
  });

  it("makes Labels one row of the right-click menu that asks for the sheet", async () => {
    const user = userEvent.setup();
    renderContextMenu({ canEdit: false, poolLabelFallback: true });

    const labels = screen.getByRole("menuitem", { name: "Labels" });
    expect(labels.getAttribute("aria-haspopup")).toBeNull();
    await user.click(labels);

    expect(state.organization.openDialog).toHaveBeenCalledExactlyOnceWith({
      kind: "task-labels-sheet",
      taskId: TASK_ID,
      canEdit: false,
      poolLabelFallback: true,
      rightsUnknown: false,
      title: "Fix login",
    });
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("does the same from the dropdown", async () => {
    const user = userEvent.setup();
    renderDropdown();
    await user.click(
      screen.getByRole("button", { name: "Organize Fix login" }),
    );

    await user.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(state.organization.openDialog).toHaveBeenCalledExactlyOnceWith({
      kind: "task-labels-sheet",
      taskId: TASK_ID,
      canEdit: true,
      poolLabelFallback: false,
      rightsUnknown: false,
      title: "Fix login",
    });
  });

  it("is titled Labels with the task's title, and its rows are checkboxes", () => {
    renderSheet(sheet);

    const dialog = screen.getByRole("dialog", { name: "Labels" });
    expect(within(dialog).getByText("Fix login")).toBeTruthy();
    expect(within(dialog).getByRole("checkbox", { name: "Bug" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    // A phone would raise its keyboard over the list.
    expect(document.activeElement).not.toBe(searchField());
  });

  it("ticks a label and stays open", async () => {
    const onClose = renderSheet(sheet);

    await userEvent
      .setup()
      .click(screen.getByRole("checkbox", { name: "Bug" }));

    expect(commands()).toEqual([
      {
        kind: "labels",
        taskId: TASK_ID,
        operations: [{ operation: "attach", labelId: "bug" }],
      },
    ]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes from Done", async () => {
    const onClose = renderSheet(sheet);

    await userEvent.setup().click(screen.getByRole("button", { name: "Done" }));

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes once a Factory press has switched the task's kind", async () => {
    const onClose = renderSheet(sheet);

    await userEvent
      .setup()
      .click(screen.getByRole("checkbox", { name: /^Factory/ }));

    expect(state.setTaskKind).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("steps back one level per Escape and closes at the last", async () => {
    const user = userEvent.setup();
    const onClose = renderSheet(sheet);
    await openLabelEditor(user, "Bug");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Bug" }),
    );

    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("gives focus back to the row whose menu opened it, once the menu item that asked has gone", async () => {
    function Harness() {
      const [dialog, setDialog] = useState<OrganizationDialog | null>(null);
      const [menuOpen, setMenuOpen] = useState(true);
      const [row, setRow] = useState<HTMLElement | null>(null);
      return (
        <>
          <button type="button" ref={setRow}>
            Task row
          </button>
          {menuOpen ? (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                setDialog(sheet);
              }}
            >
              Labels item
            </button>
          ) : null}
          <OrganizationDialogHost
            dialog={dialog}
            returnFocusTo={row}
            onClose={() => setDialog(null)}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByRole("button", { name: "Labels item" }));

    await user.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Task row" }),
    );
  });

  it("turns the sheet into the copy window when another person's label is copied", async () => {
    seedLabels([BUG, ROADMAP], [ROADMAP]);
    function Harness() {
      const [dialog, setDialog] = useState<OrganizationDialog | null>(sheet);
      state.organization.openDialog.mockImplementation(setDialog);
      return (
        <OrganizationDialogHost
          dialog={dialog}
          onClose={() => setDialog(null)}
        />
      );
    }
    render(<Harness />);

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Copy Roadmap to my labels" }));

    expect(
      screen.getByRole("dialog", { name: "Copy to my labels" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });

  it("is read-only for a task the person may not change", () => {
    renderSheet({ ...sheet, canEdit: false });

    expect(
      screen.getByRole("checkbox", { name: "Bug" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });
});

describe("the copy window a labels-from-others row opens", () => {
  it("copies the label into the person's own, under its own name", async () => {
    const onClose = vi.fn();
    render(
      <OrganizationDialogHost
        dialog={{
          kind: "copy-label",
          taskId: TASK_ID,
          label: onTask(ROADMAP),
        }}
        onClose={onClose}
      />,
    );
    expect(
      screen.getByRole("dialog", { name: "Copy to my labels" }),
    ).toBeTruthy();

    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Copy label" }));

    expect(commands()).toEqual([
      {
        kind: "catalog",
        command: {
          operation: "copy",
          taskId: TASK_ID,
          sourceOwnerId: "user-2",
          sourceLabelId: "roadmap",
          choice: { kind: "create", labelId: NEW_LABEL_ID, name: "Roadmap" },
        },
      },
    ]);
    expect(onClose).toHaveBeenCalledOnce();
  });
});
