import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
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
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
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
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SideTabAccent } from "@/components/layout/tabs/side-strip/side-tab-row";
import {
  OrganizationContext,
  useTaskLabelColors,
  type OrganizationCommandAction,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { organizationViewSource } from "@/__tests__/organization-view-source";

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

interface TabRights {
  readonly canEdit: boolean;
  readonly rightsUnknown: boolean;
  readonly isFetching: boolean;
}

const state = vi.hoisted(() => {
  const tabRightsListeners = new Set<() => void>();
  let tabRights: TabRights = {
    canEdit: false,
    rightsUnknown: false,
    isFetching: false,
  };
  return {
    supported: true,
    command: vi.fn<(action: OrganizationCommandAction) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    openDialog: vi.fn<(dialog: OrganizationDialog) => void>(),
    register: vi.fn(
      (_key: string, _taskIds: readonly string[]) => () => undefined,
    ),
    collaboratorRows: [] as Array<{
      readonly userId: string;
      readonly displayName: string;
    }>,
    mobile: false,
    setTaskKind: vi.fn<(request: unknown) => Promise<void>>(),
    /** What a press on the command row beside the task's rows would run. */
    closeTab: vi.fn<() => void>(),
    /** A tab's rights to its task, as the sheet reads them while it is open. */
    tabRights: {
      read: (): TabRights => tabRights,
      subscribe: (listener: () => void): (() => void) => {
        tabRightsListeners.add(listener);
        return () => {
          tabRightsListeners.delete(listener);
        };
      },
      set: (next: TabRights): void => {
        tabRights = next;
        for (const listener of tabRightsListeners) listener();
      },
    },
  };
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

vi.mock("@/hooks/epics/use-epic-collaborators-query", () => ({
  useEpicCollaboratorsQuery: () => ({
    data: { flatRows: state.collaboratorRows },
  }),
}));

vi.mock("@/hooks/ui/use-mobile-viewport", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => state.mobile,
}));

// The tab's own lookup of its task is covered with the tab's menu
// (tab-appearance-menu.test.tsx); the sheet only has to read what it says.
vi.mock("@/components/layout/tabs/tab-task-rights", async () => {
  const { useSyncExternalStore } = await import("react");
  return {
    useTabTaskRights: () =>
      useSyncExternalStore(state.tabRights.subscribe, state.tabRights.read),
  };
});

// The Type menu is the real one. The task list and the computer it reads a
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

/** Inert: nothing in the panel sends a request through the client itself. */
const organizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {},
  }),
});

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

/** A label another person put on the task. */
function otherPersonsLabel(
  ownerId: string,
  labelId: string,
  name: string,
): LabelDefinition {
  return {
    ownerId,
    labelId,
    kind: "custom",
    systemKey: null,
    name,
    color: CYAN,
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
const ROADMAP = otherPersonsLabel("user-2", "roadmap", "Roadmap");

/**
 * The organization view with `catalog`, and the labels on the task: `null`
 * for a task with no entry, as the host has none for a task still on its
 * owner's computer.
 */
function viewOf(
  catalog: readonly LabelDefinition[],
  onTheTask: readonly LabelDefinition[] | null,
): OrganizationView {
  return {
    catalog: [...catalog],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels:
      onTheTask === null
        ? {}
        : { [TASK_ID]: { labels: onTheTask.map(onTask), removed: [] } },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
}

/** The view as the host holds it once it has taken `action`. */
function viewAfter(
  view: OrganizationView,
  action: OrganizationCommandAction,
): OrganizationView {
  if (action.kind === "catalog") {
    const { command } = action;
    if (command.operation === "create")
      return {
        ...view,
        catalog: [
          ...view.catalog,
          ownLabel(command.labelId, command.name, command.color),
        ],
      };
    if (command.operation === "update")
      return {
        ...view,
        catalog: view.catalog.map((label) =>
          label.labelId === command.labelId
            ? { ...label, name: command.name, color: command.color }
            : label,
        ),
      };
    if (command.operation === "delete")
      return {
        ...view,
        catalog: view.catalog.filter(
          (label) => label.labelId !== command.labelId,
        ),
        taskLabels: Object.fromEntries(
          Object.entries(view.taskLabels).map(([taskId, entry]) => [
            taskId,
            {
              ...entry,
              labels: entry.labels.filter(
                (label) => label.labelId !== command.labelId,
              ),
            },
          ]),
        ),
      };
    return view;
  }
  const entry = view.taskLabels[action.taskId] ?? { labels: [], removed: [] };
  let labels = entry.labels;
  for (const operation of action.operations) {
    if (operation.operation === "attach") {
      const label = view.catalog.find(
        (candidate) => candidate.labelId === operation.labelId,
      );
      if (label !== undefined) labels = [...labels, onTask(label)];
    } else
      labels = labels.filter(
        (label) =>
          label.ownerId !== operation.ownerId ||
          label.labelId !== operation.labelId,
      );
  }
  return {
    ...view,
    taskLabels: { ...view.taskLabels, [action.taskId]: { ...entry, labels } },
  };
}

let viewSource = organizationViewSource(viewOf([], []));

/** Publishes `view` as the host's next frame, through the subscription the panel reads. */
function publish(view: OrganizationView): void {
  act(() => {
    viewSource.publish(view);
  });
}

/** The labels the person can see, and which of them are on the task. */
function seedLabels(
  catalog: readonly LabelDefinition[],
  onTheTask: readonly LabelDefinition[] | null,
): void {
  viewSource.publish(viewOf(catalog, onTheTask));
}

/** Every command the panel sends is taken by the host, and shown in the next view. */
function hostTakesCommands(): void {
  state.command.mockImplementation((action) => {
    const current = viewSource.readView();
    if (current !== undefined) viewSource.publish(viewAfter(current, action));
    return Promise.resolve();
  });
}

/** A command that stays out until the returned function lets it through. */
function holdNextCommand(): () => Promise<void> {
  let release: () => void = () => undefined;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  state.command.mockImplementationOnce(() => held);
  return async () => {
    await act(async () => {
      release();
      await held;
    });
  };
}

function organizationValue(): OrganizationContextValue {
  return {
    client: organizationClient,
    supported: state.supported,
    hostSupport: true,
    userId: "user-1",
    readView: viewSource.readView,
    subscribeView: viewSource.subscribeView,
    register: state.register,
    openDialog: (dialog) => state.openDialog(dialog),
    command: (action) => state.command(action),
    refresh: () => Promise.resolve(undefined),
  };
}

/** What the provider does with `openDialog`: the real host shows the dialog. */
function DialogShell(props: {
  readonly initial: OrganizationDialog | null;
  readonly children: ReactNode;
}) {
  const [dialog, setDialog] = useState<OrganizationDialog | null>(
    props.initial,
  );
  state.openDialog.mockImplementation(setDialog);
  return (
    <>
      {props.children}
      <OrganizationDialogHost dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

/** The task's sidebar bar, drawn from the same organization view the panel reads. */
function TaskRowBar() {
  return (
    <SideTabAccent variant="expanded" colors={useTaskLabelColors(TASK_ID)} />
  );
}

function render(ui: ReactNode, initial: OrganizationDialog | null) {
  return renderUi(
    <QueryClientProvider client={queryClient}>
      <OrganizationContext value={organizationValue()}>
        <DialogShell initial={initial}>{ui}</DialogShell>
      </OrganizationContext>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  state.command.mockReset();
  state.command.mockImplementation(() => Promise.resolve());
  state.openDialog.mockReset();
  state.supported = true;
  state.setTaskKind.mockReset();
  state.closeTab.mockReset();
  // A refused write settles the Type menu at once, so no pressed state
  // outlives the case that pressed it.
  state.setTaskKind.mockImplementation(() =>
    Promise.reject(new Error("refused")),
  );
  state.mobile = false;
  state.collaboratorRows.length = 0;
  state.tabRights.set({
    canEdit: false,
    rightsUnknown: false,
    isFetching: false,
  });
  viewSource = organizationViewSource(viewOf([BUG, DOCS, BACKEND], []));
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
  vi.unstubAllGlobals();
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
          includeType
          rightsUnknown={false}
        />
        <ContextMenuItem onSelect={() => state.closeTab()}>
          Close Tab
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>,
    null,
  );
  fireEvent.contextMenu(screen.getByRole("button", { name: "Task row" }));
}

function renderDropdown(): void {
  render(
    <TaskOrganizationDropdown
      taskId={TASK_ID}
      canEdit
      title="Fix login"
      moveSource={{ teamId: null, permissionRole: "owner" }}
    />,
    null,
  );
}

/**
 * The task's right-click menu with its Labels panel open. It is opened by a
 * click that sends no pointer events: jsdom has no layout for Radix's pointer
 * grace to follow, so a pointer that travelled from the Labels row into the
 * panel would be read as leaving the submenu (the pointer cases below lay the
 * menu out themselves).
 */
function openPanel(options: MenuOptions): UserEvent {
  const user = userEvent.setup();
  renderContextMenu(options);
  fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
  return user;
}

/** The "⋯" dropdown, which a task's header and a History row use, with Labels open. */
async function openDropdownPanel(): Promise<UserEvent> {
  const user = userEvent.setup();
  renderDropdown();
  await user.click(screen.getByRole("button", { name: "Organize Fix login" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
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

/** The names of the person's own labels, in the order the panel lists them. */
function listedNames(): readonly (string | null)[] {
  return [...document.querySelectorAll("[data-label-id]")].map(
    (row) => row.textContent,
  );
}

function commands(): readonly OrganizationCommandAction[] {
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
  it("explains an empty label list and updates when a label arrives", () => {
    publish({ ...viewOf([], []), ready: false });
    openPanel(EDITOR);
    expect(screen.queryByText("No labels yet")).toBeNull();
    publish({ ...viewOf([], []), authenticationRequired: true });
    expect(screen.queryByText("No labels yet")).toBeNull();
    publish(viewOf([], []));
    expect(screen.getByText("No labels yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New label" })).toBeTruthy();
    publish(viewOf([BUG], []));
    expect(screen.queryByText("No labels yet")).toBeNull();
    expect(ownRow("Bug")).toBeTruthy();
  });

  describe("opening it", () => {
    /**
     * A clock only the test moves, as the panel hands focus to its search
     * field on a timer and Radix opens a hovered submenu on another.
     */
    function useClock(): UserEvent {
      vi.useFakeTimers();
      // Testing Library drains its waits through the clock of `jest`, which
      // is how it tells a fake clock from a real one; this one is vitest's.
      vi.stubGlobal("jest", { advanceTimersByTime: vi.advanceTimersByTime });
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
      expect(
        screen.queryByRole("textbox", { name: "Search labels" }),
      ).toBeNull();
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
      expect(
        screen.queryByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeNull();
    });
  });

  describe("a row of the menu beside the panel taking focus, as Radix gives it to a row the pointer rests on", () => {
    it("keeps the panel, the draft and the keyboard of a label being edited", async () => {
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Chor");

      screen.getByRole("menuitem", { name: "Close Tab" }).focus();

      expect(editorForm("New label")).toBe(form);
      expect(document.activeElement).toBe(nameField(form));
      expect(nameField(form).value).toBe("Chor");
    });

    it("lets the typing go on and Enter create the label instead of running the row", async () => {
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Park");

      screen.getByRole("menuitem", { name: "Close Tab" }).focus();
      await user.keyboard("ed draft{Enter}");

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: NEW_LABEL_ID,
            name: "Parked draft",
            color: GREEN,
          },
        },
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: NEW_LABEL_ID }],
        },
      ]);
      expect(state.closeTab).not.toHaveBeenCalled();
      expect(screen.queryByRole("form")).toBeNull();
      expect(searchField()).toBeTruthy();
    });

    it("closes the panel, not the whole menu, on an Escape pressed while no label is being edited", () => {
      openPanel(EDITOR);

      screen.getByRole("menuitem", { name: "Close Tab" }).focus();
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Escape",
      });

      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getByRole("menu")).toBeTruthy();
      expect(document.activeElement).toBe(
        screen.getByRole("menuitem", { name: "Labels" }),
      );
    });
  });

  describe("search", () => {
    it("only filters: it hides what does not match, ignoring case, and creates nothing", async () => {
      const user = openPanel(EDITOR);

      await user.type(searchField(), "BAC");

      expect(listedNames()).toEqual(["Backend"]);
      expect(state.command).not.toHaveBeenCalled();
    });

    it("ticks the first match on Enter, keeps the menu open, and clears the field", async () => {
      hostTakesCommands();
      const user = openPanel(EDITOR);

      await user.type(searchField(), "b{Enter}");

      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "backend" }],
        },
      ]);
      expect(screen.getByRole("menu", { name: /Labels/ })).toBeTruthy();
      expect(searchField().value).toBe("");
      expect(ownRow("Backend").getAttribute("aria-checked")).toBe("true");
    });

    it("unticks a first match that is already on the task", async () => {
      hostTakesCommands();
      seedLabels([BUG, DOCS, BACKEND], [BUG]);
      const user = openPanel(EDITOR);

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
      expect(ownRow("Bug").getAttribute("aria-checked")).toBe("false");
    });

    it("says no label matches and creates nothing on Enter", async () => {
      const user = openPanel(EDITOR);

      await user.type(searchField(), "zebra{Enter}");

      expect(screen.getByRole("status").textContent).toContain(
        "No labels match “zebra”",
      );
      expect(listedNames()).toEqual([]);
      expect(state.command).not.toHaveBeenCalled();
    });

    it("filters labels from others and system labels with the same search", async () => {
      seedLabels(
        [BUG, ROADMAP],
        [ROADMAP, systemLabel("imported", "Imported")],
      );
      const user = openPanel(EDITOR);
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

    it("highlights no first match, and ticks nothing on Enter, while a label is being edited", async () => {
      const user = openPanel(EDITOR);
      await user.type(searchField(), "b");
      expect(document.querySelector("[data-active]")).not.toBeNull();

      await openNewLabelEditor(user);
      expect(document.querySelector("[data-active]")).toBeNull();
      await user.click(searchField());
      await user.keyboard("{Enter}");

      expect(state.command).not.toHaveBeenCalled();
    });

    it("leaves the keys of an input method's composition to it", async () => {
      const user = openPanel(EDITOR);
      await user.type(searchField(), "b");

      fireEvent.keyDown(searchField(), { key: "Enter", isComposing: true });
      // Safari reports the Enter that confirms composed text only by its key code.
      fireEvent.keyDown(searchField(), { key: "Enter", keyCode: 229 });
      fireEvent.keyDown(searchField(), { key: "ArrowDown", isComposing: true });

      expect(document.activeElement).toBe(searchField());
      // A press that ticked would reach the host a moment later.
      await user.click(searchField());
      expect(state.command).not.toHaveBeenCalled();
    });
  });

  describe("the order of the list", () => {
    it("lists the person's labels by name, ignoring case, whatever order the host sends them", () => {
      seedLabels(
        [
          ownLabel("c", "cherry", BLUE),
          ownLabel("b", "Banana", RED),
          ownLabel("a", "apple", YELLOW),
        ],
        [],
      );
      openPanel(EDITOR);

      expect(listedNames()).toEqual(["apple", "Banana", "cherry"]);
    });

    it("puts a new label in its place at once, and leaves it there when the host's copy lands", async () => {
      hostTakesCommands();
      seedLabels([BACKEND, DOCS], []);
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), "Chores{Enter}");

      expect(listedNames()).toEqual(["Backend", "Chores", "Docs"]);
    });

    it("lists labels from others by owner id, then by name, whatever their display names, and the sidebar bar draws them in that order", () => {
      // Priya Shah's account id sorts before Alex Kim's, and her name after.
      const priyasAlpha = {
        ...otherPersonsLabel("user-2", "alpha", "Alpha"),
        color: RED,
      };
      const priyasRoadmap = { ...ROADMAP, color: GREEN };
      const alexsZeta = {
        ...otherPersonsLabel("user-3", "zeta", "Zeta"),
        color: YELLOW,
      };
      seedLabels([BUG], [priyasRoadmap, alexsZeta, priyasAlpha]);
      state.collaboratorRows.push(
        { userId: "user-2", displayName: "Priya Shah" },
        { userId: "user-3", displayName: "Alex Kim" },
      );
      openPanel(EDITOR);
      render(<TaskRowBar />, null);

      expect(
        within(screen.getByRole("group", { name: "Labels from others" }))
          .getAllByRole("menuitem")
          .map((row) => row.getAttribute("aria-label")),
      ).toEqual([
        "Copy Alpha from Priya Shah to my labels",
        "Copy Roadmap from Priya Shah to my labels",
        "Copy Zeta from Alex Kim to my labels",
      ]);
      expect(
        Array.from(
          screen
            .getByTestId("side-tab-accent")
            .querySelectorAll<HTMLElement>("[data-accent-piece]"),
          (piece) => piece.style.getPropertyValue("--side-tab-accent"),
        ),
      ).toEqual([RED, GREEN, YELLOW]);
    });

    it("tells two people's labels of one name apart by their owner", () => {
      seedLabels(
        [BUG],
        [
          otherPersonsLabel("user-2", "urgent-2", "Urgent"),
          otherPersonsLabel("user-3", "urgent-3", "Urgent"),
        ],
      );
      state.collaboratorRows.push(
        { userId: "user-2", displayName: "Priya Shah" },
        { userId: "user-3", displayName: "Alex Kim" },
      );
      openPanel(EDITOR);

      expect(
        screen.getByRole("menuitem", {
          name: "Copy Urgent from Priya Shah to my labels",
        }),
      ).not.toBe(
        screen.getByRole("menuitem", {
          name: "Copy Urgent from Alex Kim to my labels",
        }),
      );
    });
  });

  describe("ticking", () => {
    it("ticks a label and shows it ticked once the host has taken it", async () => {
      hostTakesCommands();
      const user = openPanel(EDITOR);
      expect(ownRow("Bug").getAttribute("aria-checked")).toBe("false");

      await user.click(ownRow("Bug"));

      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "bug" }],
        },
      ]);
      expect(screen.getByRole("menu", { name: /Labels/ })).toBeTruthy();
      expect(ownRow("Bug").getAttribute("aria-checked")).toBe("true");
    });

    it("lets another label be ticked while one is on its way, and only the one on its way refuses presses", async () => {
      const release = holdNextCommand();
      const user = openPanel(EDITOR);

      await user.click(ownRow("Bug"));
      await user.click(ownRow("Docs"));
      await user.click(ownRow("Bug"));

      expect(commands()).toEqual([
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "bug" }],
        },
        {
          kind: "labels",
          taskId: TASK_ID,
          operations: [{ operation: "attach", labelId: "docs" }],
        },
      ]);
      expect(ownRow("Bug").getAttribute("aria-disabled")).toBe("true");
      expect(ownRow("Docs").getAttribute("aria-disabled")).toBeNull();

      await release();
      await waitFor(() =>
        expect(ownRow("Bug").getAttribute("aria-disabled")).toBeNull(),
      );
    });
  });

  describe("ticking, filtering out and back", () => {
    it("keeps a tick on its way waiting after its row was filtered out and back", async () => {
      const release = holdNextCommand();
      const user = openPanel(EDITOR);
      await user.click(ownRow("Bug"));

      await user.type(searchField(), "doc");
      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Bug" }),
      ).toBeNull();
      await user.clear(searchField());
      await user.click(ownRow("Bug"));

      expect(ownRow("Bug").getAttribute("aria-disabled")).toBe("true");
      expect(commands()).toHaveLength(1);
      await release();
      await waitFor(() =>
        expect(ownRow("Bug").getAttribute("aria-disabled")).toBeNull(),
      );
      await user.click(ownRow("Bug"));
      expect(commands()).toHaveLength(2);
    });
  });

  describe("New label", () => {
    it("holds the editor still while its save is on its way, so what was saved is what it shows", async () => {
      const release = holdNextCommand();
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Chores");
      await user.click(within(form).getByRole("button", { name: "Create" }));
      expect(commands()).toHaveLength(1);

      await user.type(nameField(form), "X");
      await user.click(colorRadio(form, "Pink"));

      expect(nameField(form).readOnly).toBe(true);
      expect(nameField(form).value).toBe("Chores");
      expect(chosenColor(form)).toBe("Green");
      await release();
      await waitFor(() => expect(screen.queryByRole("form")).toBeNull());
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
    });

    it("holds the new label's row while its attach is on its way, and lets it be pressed once it answered", async () => {
      let releaseAttach: () => void = () => undefined;
      const attachHeld = new Promise<void>((resolve) => {
        releaseAttach = resolve;
      });
      state.command.mockImplementation(async (action) => {
        if (action.kind === "labels") await attachHeld;
        const current = viewSource.readView();
        if (current !== undefined)
          viewSource.publish(viewAfter(current, action));
      });
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Chores{Enter}");
      // The catalog shows the new row before the attach has answered.
      expect(ownRow("Chores").getAttribute("aria-checked")).toBe("false");
      expect(commands()).toHaveLength(2);

      await user.click(ownRow("Chores"));

      expect(ownRow("Chores").getAttribute("aria-disabled")).toBe("true");
      expect(commands()).toHaveLength(2);
      await act(async () => {
        releaseAttach();
        await attachHeld;
      });
      await waitFor(() =>
        expect(ownRow("Chores").getAttribute("aria-disabled")).toBeNull(),
      );
      expect(ownRow("Chores").getAttribute("aria-checked")).toBe("true");
      await user.click(ownRow("Chores"));
      expect(commands()).toHaveLength(3);
    });

    it("opens an editor under the list on the next colour the person has not used", async () => {
      const user = openPanel(EDITOR);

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
      const user = openPanel(EDITOR);

      expect(chosenColor(await openNewLabelEditor(user))).toBe(expected);
    });

    it.each([
      ["what was searched when nothing matched", "  zebra ", "zebra"],
      ["empty when something matched", "bug", ""],
    ] as const)("starts its name as %s", async (_title, search, expected) => {
      const user = openPanel(EDITOR);
      await user.type(searchField(), search);

      expect(nameField(await openNewLabelEditor(user)).value).toBe(expected);
    });

    it("creates the label and puts it on the task with Enter, shows it ticked, and clears the search", async () => {
      hostTakesCommands();
      const user = openPanel(EDITOR);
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
      expect(ownRow("Chores").getAttribute("aria-checked")).toBe("true");
    });

    it("keeps the editor and what was typed when the host refuses the label", async () => {
      state.command.mockRejectedValueOnce(new Error("refused"));
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), "Chores{Enter}");

      expect(commands()).toHaveLength(1);
      expect(nameField(editorForm("New label")).value).toBe("Chores");
    });

    it("closes the editor and leaves the new label unticked when only its attach is refused", async () => {
      state.command.mockImplementation((action) => {
        if (action.kind === "labels") return Promise.reject(new Error("no"));
        const current = viewSource.readView();
        if (current !== undefined)
          viewSource.publish(viewAfter(current, action));
        return Promise.resolve();
      });
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), "Chores{Enter}");

      expect(commands()).toHaveLength(2);
      expect(screen.queryByRole("form")).toBeNull();
      expect(ownRow("Chores").getAttribute("aria-checked")).toBe("false");
    });

    it("sends nothing when cancelled, and focus goes back to New label", async () => {
      const user = openPanel(EDITOR);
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
    it("names the edit control on hover", async () => {
      const user = openPanel(EDITOR);
      await user.hover(screen.getByRole("button", { name: "Edit Bug" }));
      expect(
        await screen.findByRole("tooltip", { name: "Edit Bug" }),
      ).toBeTruthy();
    });

    it("opens in place of the row and renames and recolours it", async () => {
      hostTakesCommands();
      const user = openPanel(EDITOR);

      const form = await openLabelEditor(user, "Bug");

      expect(
        screen.queryByRole("menuitemcheckbox", { name: "Bug" }),
      ).toBeNull();
      expect(form.previousElementSibling?.contains(ownRow("Backend"))).toBe(
        true,
      );
      expect(form.nextElementSibling?.contains(ownRow("Docs"))).toBe(true);
      expect(nameField(form).value).toBe("Bug");
      expect(chosenColor(form)).toBe("Blue");

      await user.clear(nameField(form));
      await user.type(nameField(form), "Defect");
      await user.click(colorRadio(form, "Purple"));
      await user.click(within(form).getByRole("button", { name: "Save" }));

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: "bug",
            name: "Defect",
            color: PURPLE,
          },
        },
      ]);
      expect(screen.queryByRole("form")).toBeNull();
      expect(document.activeElement).toBe(ownRow("Defect"));
    });

    it("just closes when saved unchanged", async () => {
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.click(within(form).getByRole("button", { name: "Save" }));

      expect(state.command).not.toHaveBeenCalled();
      expect(screen.queryByRole("form")).toBeNull();
    });

    it("asks once before deleting, and Keep sends nothing", async () => {
      const user = openPanel(EDITOR);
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

    it("deletes the label once the question is answered Delete, and the list drops it", async () => {
      hostTakesCommands();
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");
      await user.click(within(form).getByRole("button", { name: "Delete" }));

      await user.click(within(form).getByRole("button", { name: "Delete" }));

      expect(commands()).toEqual([
        { kind: "catalog", command: { operation: "delete", labelId: "docs" } },
      ]);
      expect(screen.queryByRole("form")).toBeNull();
      expect(listedNames()).toEqual(["Backend", "Bug"]);
    });

    it("sends nothing while the delete question is open, whatever is pressed in the editor", async () => {
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");
      await user.click(within(form).getByRole("button", { name: "Delete" }));

      await user.click(colorRadio(form, "Purple"));
      await user.keyboard("{Enter}");
      fireEvent.submit(form);

      expect(state.command).not.toHaveBeenCalled();
    });

    it("closes the editor, and hands the search its focus, when the label goes before its delete is answered", async () => {
      const release = holdNextCommand();
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");
      await user.click(within(form).getByRole("button", { name: "Delete" }));
      await user.click(within(form).getByRole("button", { name: "Delete" }));
      expect(commands()).toHaveLength(1);

      publish(viewOf([BUG, BACKEND], []));

      expect(screen.queryByRole("form")).toBeNull();
      expect(document.activeElement).toBe(searchField());
      await release();
      await user.type(searchField(), "zebra");
      expect(screen.getByRole("status").textContent).toContain(
        "No labels match “zebra”",
      );
    });
  });

  describe("names it refuses", () => {
    it.each([
      ["an empty name", "   ", "Give the label a name."],
      ["a system label's name", "Imported", SYSTEM_NAME_REFUSAL],
      ["a system label's name in capitals", "AUTOMATION", SYSTEM_NAME_REFUSAL],
      [
        "a name the person uses, in other case",
        "bug",
        "You already have a label named “Bug”.",
      ],
      [
        "a name the person uses, with an accent",
        "BÜG",
        "You already have a label named “Bug”.",
      ],
      ["a system label's name with an accent", "ÍMPORTED", SYSTEM_NAME_REFUSAL],
    ] as const)("%s on a new label", async (_title, typed, message) => {
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);

      await user.type(nameField(form), `${typed}{Enter}`);

      expect(within(form).getByRole("alert").textContent).toBe(message);
      expect(state.command).not.toHaveBeenCalled();
      expect(editorForm("New label")).toBe(form);
    });

    describe("beside labels named with an emoji", () => {
      beforeEach(() => {
        seedLabels(
          [ownLabel("butterfly", "🦋", BLUE), ownLabel("bug", "🐛 bugs", RED)],
          [],
        );
      });

      it.each([["🐼"], ["🚀 bugs"]])(
        "takes %s, which differs from them by an emoji only",
        async (typed) => {
          hostTakesCommands();
          const user = openPanel(EDITOR);
          const form = await openNewLabelEditor(user);

          await user.type(nameField(form), `${typed}{Enter}`);

          expect(commands()[0]).toMatchObject({
            kind: "catalog",
            command: { operation: "create", name: typed },
          });
          expect(screen.queryByRole("alert")).toBeNull();
        },
      );

      it("refuses 🐛 BUGS, which differs from theirs by case only", async () => {
        const user = openPanel(EDITOR);
        const form = await openNewLabelEditor(user);

        await user.type(nameField(form), "🐛 BUGS{Enter}");

        expect(within(form).getByRole("alert").textContent).toBe(
          "You already have a label named “🐛 bugs”.",
        );
        expect(state.command).not.toHaveBeenCalled();
      });
    });

    it("withdraws its refusal as soon as the name changes", async () => {
      const user = openPanel(EDITOR);
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "bug{Enter}");
      expect(within(form).getByRole("alert")).toBeTruthy();

      await user.type(nameField(form), "s");

      expect(within(form).queryByRole("alert")).toBeNull();
    });

    it("refuses renaming a label to another of the person's labels", async () => {
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.clear(nameField(form));
      await user.type(nameField(form), "BACKEND{Enter}");

      expect(within(form).getByRole("alert").textContent).toBe(
        "You already have a label named “Backend”.",
      );
      expect(state.command).not.toHaveBeenCalled();
    });

    it("allows renaming a custom label to Factory", async () => {
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Docs");

      await user.clear(nameField(form));
      await user.type(nameField(form), "Factory{Enter}");

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: "docs",
            name: "Factory",
            color: RED,
          },
        },
      ]);
    });

    it("lets a label that already has a system label's name keep it through a recolour", async () => {
      seedLabels([ownLabel("factory", "Factory", BLUE), DOCS], []);
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Factory");

      await user.click(colorRadio(form, "Red"));
      await user.click(within(form).getByRole("button", { name: "Save" }));

      expect(commands()).toEqual([
        {
          kind: "catalog",
          command: {
            operation: "update",
            labelId: "factory",
            name: "Factory",
            color: RED,
          },
        },
      ]);
    });

    it("lets a label change the case of its own name", async () => {
      const user = openPanel(EDITOR);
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
          otherPersonsLabel("user-2", "elsewhere", "Elsewhere"),
          systemLabel("imported", "Imported"),
          systemLabel("automation", "Automation"),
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

    it("puts the system labels last, after the labels from others", () => {
      seedSharedImportedTask();
      openPanel(EDITOR);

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

    it("shows Imported there and never Factory", async () => {
      seedSharedImportedTask();
      const user = openPanel(EDITOR);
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
        screen.queryByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeNull();
    });

    it("leaves Imported out of a task that does not carry it", () => {
      seedLabels([BUG, systemLabel("imported", "Imported")], []);
      openPanel(EDITOR);
      expect(screen.queryByRole("group", { name: "System labels" })).toBeNull();
    });

    it("lists what others put on the task read-only, with the owner's name", () => {
      seedSharedImportedTask();
      openPanel(EDITOR);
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

    it("names an owner the task's people list lacks by their account", () => {
      seedSharedImportedTask();
      state.collaboratorRows.length = 0;
      openPanel(EDITOR);

      expect(
        screen.getByRole("menuitem", {
          name: "Copy Roadmap from Shared · user-2 to my labels",
        }),
      ).toBeTruthy();
    });

    it("copies another person's label through the copy window, and closes the menu", async () => {
      seedSharedImportedTask();
      const user = openPanel(EDITOR);

      await user.click(
        screen.getByRole("menuitem", {
          name: "Copy Roadmap from Priya Shah to my labels",
        }),
      );

      expect(state.openDialog).toHaveBeenCalledExactlyOnceWith({
        kind: "copy-label",
        taskId: TASK_ID,
        label: onTask(ROADMAP),
      });
      expect(screen.queryByRole("menu")).toBeNull();
      expect(
        screen.getByRole("dialog", { name: "Copy to my labels" }),
      ).toBeTruthy();
    });
  });

  describe("keyboard", () => {
    it("walks the field and the rows with Up and Down, skipping pencils, and wraps", async () => {
      seedLabels([BUG, DOCS, BACKEND, ROADMAP], [ROADMAP]);
      state.collaboratorRows.push({
        userId: "user-2",
        displayName: "Priya Shah",
      });
      const user = openPanel(EDITOR);
      searchField().focus();
      const seen: Array<string | null> = [];

      for (let step = 0; step < 6; step += 1) {
        seen.push(focused());
        await user.keyboard("{ArrowDown}");
      }

      expect(seen).toEqual([
        "Search labels",
        "Backend",
        "Bug",
        "Docs",
        "New label",
        "Copy Roadmap from Priya Shah to my labels",
      ]);
      expect(focused()).toBe("Search labels");
      await user.keyboard("{ArrowUp}");
      expect(focused()).toBe("Copy Roadmap from Priya Shah to my labels");
    });

    it("sends a character typed on a row to the search field", async () => {
      const user = openPanel(EDITOR);
      searchField().focus();
      await user.keyboard("{ArrowDown}");
      expect(focused()).toBe("Backend");

      await user.keyboard("d");

      expect(document.activeElement).toBe(searchField());
      expect(searchField().value).toBe("d");
    });

    it("keeps Tab inside the panel, from its last control to its first and back", async () => {
      const user = openPanel(EDITOR);
      screen.getByRole("button", { name: "New label" }).focus();

      await user.tab();
      expect(document.activeElement).toBe(searchField());

      await user.tab({ shift: true });
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "New label" }),
      );
    });

    it("reaches a label's pencil with Tab", async () => {
      const user = openPanel(EDITOR);
      ownRow("Bug").focus();

      await user.tab();

      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Bug" }),
      );
    });

    it("offers the nine colours by name, Tab stops on the chosen one, and Left and Right choose", async () => {
      const user = openPanel(EDITOR);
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
      const user = openPanel(EDITOR);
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

    it("closes the editor, not the panel, on an Escape pressed on a row of the list", async () => {
      const user = openPanel(EDITOR);
      await openLabelEditor(user, "Bug");
      ownRow("Docs").focus();

      await user.keyboard("{Escape}");

      expect(screen.queryByRole("form")).toBeNull();
      expect(searchField()).toBeTruthy();
    });

    it("closes the delete question, not the editor, on an Escape pressed on a row of the list", async () => {
      const user = openPanel(EDITOR);
      const form = await openLabelEditor(user, "Bug");
      await user.click(within(form).getByRole("button", { name: "Delete" }));
      ownRow("Docs").focus();

      await user.keyboard("{Escape}");

      expect(form.textContent).not.toContain("from every task?");
      expect(editorForm("Edit Bug")).toBe(form);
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
      const user = openPanel(EDITOR);
      searchField().focus();
      await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}");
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
      const user = openPanel(READ_ONLY);

      for (const name of ["Backend", "Bug", "Docs"])
        expect(ownRow(name).hasAttribute("disabled")).toBe(true);
      expect(ownRow("Bug").getAttribute("aria-checked")).toBe("true");
      expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
      expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
      expect(
        screen.queryByRole("menuitemcheckbox", { name: /^Factory/ }),
      ).toBeNull();
      await user.type(searchField(), "docs{Enter}");
      expect(state.command).not.toHaveBeenCalled();
    });

    it("still copies another person's label", async () => {
      seedLabels([BUG, ROADMAP], [ROADMAP]);
      const user = openPanel(READ_ONLY);

      await user.click(
        screen.getByRole("menuitem", {
          name: /^Copy Roadmap from .* to my labels$/,
        }),
      );

      expect(state.openDialog).toHaveBeenCalledOnce();
    });

    it("cannot change or copy anything while the host does not take organization commands", () => {
      seedLabels([BUG, ROADMAP], [ROADMAP]);
      state.supported = false;
      openPanel(EDITOR);

      expect(
        screen
          .getByRole("menuitem", {
            name: /^Copy Roadmap from .* to my labels$/,
          })
          .getAttribute("aria-disabled"),
      ).toBe("true");
      expect(ownRow("Bug").hasAttribute("disabled")).toBe(true);
      expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    });

    it("keeps a tab's labels read-only while a computer serves, even where the cloud lists the task", () => {
      openPanel({ canEdit: false, poolLabelFallback: true });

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
      const user = openPanel({ canEdit: false, poolLabelFallback: true });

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

  describe("a cloud-served tab's task, as its label entry arrives", () => {
    it("holds the labels read-only until the entry is published, then lets one be ticked", async () => {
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
      seedLabels([BUG, DOCS, BACKEND], null);
      const user = openPanel({ canEdit: false, poolLabelFallback: true });
      expect(ownRow("Bug").hasAttribute("disabled")).toBe(true);

      publish(viewOf([BUG, DOCS, BACKEND], []));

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

  describe("a task with no label entry yet", () => {
    it("gives focus to a row's pencil, not to nothing, when its editor closes on a row that cannot be ticked yet", async () => {
      seedLabels([BUG, DOCS, BACKEND], null);
      const user = openPanel(EDITOR);
      await openLabelEditor(user, "Bug");

      await user.keyboard("{Escape}");

      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Edit Bug" }),
      );
    });

    it("offers its own editor New label and the pencils, and holds ticking until the entry exists", async () => {
      seedLabels([BUG, DOCS, BACKEND], null);
      const user = openPanel(EDITOR);

      expect(ownRow("Bug").hasAttribute("disabled")).toBe(true);
      expect(screen.getByRole("button", { name: "Edit Bug" })).toBeTruthy();
      const form = await openNewLabelEditor(user);
      await user.type(nameField(form), "Chores{Enter}");

      expect(commands().map((action) => action.kind)).toEqual([
        "catalog",
        "labels",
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
    title: "Fix login",
    rights: { kind: "row", canEdit: true },
  } as const satisfies OrganizationDialog;

  beforeEach(() => {
    state.mobile = true;
  });

  it("opens from the Labels row of the right-click menu, which is no submenu there", async () => {
    const user = userEvent.setup();
    renderContextMenu(EDITOR);

    const labels = screen.getByRole("menuitem", { name: "Labels" });
    expect(labels.getAttribute("aria-haspopup")).toBeNull();
    await user.click(labels);

    const dialog = screen.getByRole("dialog", { name: "Labels" });
    expect(within(dialog).getByText("Fix login")).toBeTruthy();
    expect(within(dialog).getByRole("checkbox", { name: "Bug" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Done" })).toBeTruthy();
    // A phone would raise its keyboard over the list.
    expect(document.activeElement).not.toBe(searchField());
  });

  it("opens from the dropdown too", async () => {
    const user = userEvent.setup();
    renderDropdown();
    await user.click(
      screen.getByRole("button", { name: "Organize Fix login" }),
    );

    await user.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(screen.getByRole("dialog", { name: "Labels" })).toBeTruthy();
  });

  it("is read-only for a row the person may not change", async () => {
    const user = userEvent.setup();
    renderContextMenu({ canEdit: false, poolLabelFallback: false });

    await user.click(screen.getByRole("menuitem", { name: "Labels" }));

    expect(
      screen.getByRole("checkbox", { name: "Bug" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Edit / })).toBeNull();
  });

  it("reads a tab's rights while it is open: New label and the ticks arrive with them", async () => {
    const user = userEvent.setup();
    renderContextMenu({ canEdit: false, poolLabelFallback: true });
    await user.click(screen.getByRole("menuitem", { name: "Labels" }));
    expect(screen.queryByRole("button", { name: "New label" })).toBeNull();
    expect(
      screen.getByRole("checkbox", { name: "Bug" }).hasAttribute("disabled"),
    ).toBe(true);

    act(() => {
      state.tabRights.set({
        canEdit: true,
        rightsUnknown: false,
        isFetching: false,
      });
    });

    expect(screen.getByRole("button", { name: "New label" })).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Bug" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("closes an editor that is open when the tab's rights go", async () => {
    state.tabRights.set({
      canEdit: true,
      rightsUnknown: false,
      isFetching: false,
    });
    const user = userEvent.setup();
    renderContextMenu({ canEdit: false, poolLabelFallback: true });
    await user.click(screen.getByRole("menuitem", { name: "Labels" }));
    await openLabelEditor(user, "Bug");

    act(() => {
      state.tabRights.set({
        canEdit: false,
        rightsUnknown: false,
        isFetching: false,
      });
    });

    expect(screen.queryByRole("form")).toBeNull();
  });

  it("ticks a label and stays open", async () => {
    hostTakesCommands();
    render(null, sheet);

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
    expect(screen.getByRole("dialog", { name: "Labels" })).toBeTruthy();
    expect(
      screen
        .getByRole("checkbox", { name: "Bug" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("closes from Done", async () => {
    render(null, sheet);

    await userEvent.setup().click(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("steps back one level per Escape and closes at the last", async () => {
    const user = userEvent.setup();
    render(null, sheet);
    await openLabelEditor(user, "Bug");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Labels" })).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("checkbox", { name: "Bug" }),
    );

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("steps back from an Escape pressed on Done: the open editor closes first, then the sheet", async () => {
    const user = userEvent.setup();
    render(null, sheet);
    await openLabelEditor(user, "Bug");
    screen.getByRole("button", { name: "Done" }).focus();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Labels" })).toBeTruthy();

    screen.getByRole("button", { name: "Done" }).focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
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
    render(<Harness />, null);
    await user.click(screen.getByRole("button", { name: "Labels item" }));

    await user.click(screen.getByRole("button", { name: "Done" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Task row" }),
    );
  });

  it("turns the sheet into the copy window when another person's label is copied", async () => {
    seedLabels([BUG, ROADMAP], [ROADMAP]);
    render(null, sheet);

    await userEvent.setup().click(
      screen.getByRole("button", {
        name: /^Copy Roadmap from .* to my labels$/,
      }),
    );

    expect(
      screen.getByRole("dialog", { name: "Copy to my labels" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  });
});

describe("the copy window a labels-from-others row opens", () => {
  it("copies the label into the person's own, under its own name", async () => {
    render(null, {
      kind: "copy-label",
      taskId: TASK_ID,
      label: onTask(ROADMAP),
    });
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
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
