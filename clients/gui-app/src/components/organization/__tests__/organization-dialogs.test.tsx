import {
  act,
  cleanup,
  fireEvent,
  render as renderUi,
  screen,
  waitFor,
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
import type { OrganizationDialog } from "@/components/organization/organization-dialogs";
import { OrganizationDialogHost } from "@/components/organization/organization-dialogs";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import {
  createRealSignInBinding,
  type RealSignInBinding,
} from "@/hooks/environment/__tests__/real-sign-in-binding";
import { useAuthStore, type EpicShareableTeam } from "@/stores/auth/auth-store";
import {
  OrganizationContext,
  type OrganizationContextValue,
} from "@/hooks/organization/organization-context";
import { organizationContextOf } from "@/__tests__/organization-label-fixtures";
import { toast } from "sonner";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { captureOrganizationDialogOpener } from "@/components/organization/organization-dialog-focus";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";

const state = vi.hoisted(() => {
  const view: OrganizationView = {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [{ taskId: "task-1", version: "0", color: null, icon: null }],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
  };
  return {
    view,
    command: vi.fn<(action: OrganizationAction) => Promise<void>>(() =>
      Promise.resolve(),
    ),
    openDialog: vi.fn<(dialog: OrganizationDialog) => void>(),
    createsTeamLabels: true,
  };
});

const bound = vi.hoisted(
  (): { binding: RealSignInBinding["binding"] | null } => ({ binding: null }),
);
vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  useHostBinding: () => bound.binding,
}));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
});

/** What the provider publishes, read from `state` at each render. */
function organizationValue(): OrganizationContextValue {
  return {
    ...organizationContextOf(undefined),
    readView: () => state.view,
    command: state.command,
    openDialog: state.openDialog,
    createsTeamLabels: state.createsTeamLabels,
  };
}

function withProviders(ui: ReactNode): ReactNode {
  return (
    <QueryClientProvider client={queryClient}>
      <OrganizationContext value={organizationValue()}>
        {ui}
      </OrganizationContext>
    </QueryClientProvider>
  );
}

function render(ui: ReactNode) {
  return renderUi(withProviders(ui));
}

vi.mock("@/components/layout/tabs/tab-appearance-menu", () => ({
  TabColorPicker: (props: {
    readonly color: string | null;
    readonly onChange: (color: string | null) => void;
  }) => (
    <button
      type="button"
      aria-label="Choose color"
      data-color={props.color ?? "default"}
      onClick={() => props.onChange("#445566")}
    >
      Choose color
    </button>
  ),
}));

vi.mock("@/lib/host", () => ({
  useHostClient: () => ({}),
}));

/** Traycer cloud serves while the only registered computer is offline. */
function serveFromCloudWithOfflineComputer(): void {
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
}

function resetOrganization(): void {
  state.command.mockReset();
  state.command.mockImplementation(() => Promise.resolve());
  state.openDialog.mockReset();
  state.createsTeamLabels = true;
  state.view.catalog = [];
  state.view.groups = {
    version: "0",
    groups: [],
    memberships: [],
  };
  state.view.appearances = [
    { taskId: "task-1", version: "0", color: null, icon: null },
  ];
  state.view.taskLabels = {};
}

function renderDialog(dialog: OrganizationDialog) {
  return render(<OrganizationDialogHost dialog={dialog} onClose={vi.fn()} />);
}

function FocusHarness(props: { readonly initialDialog: OrganizationDialog }) {
  const [dialog, setDialog] = useState<OrganizationDialog | null>(null);
  const [showOpener, setShowOpener] = useState(true);
  state.openDialog.mockImplementation((next) => setDialog(next));

  return (
    <>
      {showOpener ? (
        <button type="button" onClick={() => setDialog(props.initialDialog)}>
          Open organization
        </button>
      ) : null}
      <button type="button" onClick={() => setShowOpener(false)}>
        Remove opener
      </button>
      <OrganizationDialogHost dialog={dialog} onClose={() => setDialog(null)} />
    </>
  );
}

function DropdownFocusHarness() {
  const [dialog, setDialog] = useState<OrganizationDialog | null>(null);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button">Open menu</button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuItem
          onSelect={() => {
            setReturnFocusTo(captureOrganizationDialogOpener());
            setDialog({ kind: "labels", taskId: "task-1", canEdit: false });
          }}
        >
          Open organization
        </DropdownMenuItem>
      </DropdownMenuContent>
      <OrganizationDialogHost
        dialog={dialog}
        returnFocusTo={returnFocusTo}
        onClose={() => setDialog(null)}
      />
    </DropdownMenu>
  );
}

function ContextFocusHarness() {
  const [dialog, setDialog] = useState<OrganizationDialog | null>(null);
  const [returnFocusTo, setReturnFocusTo] = useState<HTMLElement | null>(null);

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div data-testid="context-row">
          <button type="button">Row control</button>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          onSelect={() => {
            setReturnFocusTo(captureOrganizationDialogOpener());
            setDialog({ kind: "labels", taskId: "task-1", canEdit: false });
          }}
        >
          Labels
        </ContextMenuItem>
      </ContextMenuContent>
      <OrganizationDialogHost
        dialog={dialog}
        returnFocusTo={returnFocusTo}
        onClose={() => setDialog(null)}
      />
    </ContextMenu>
  );
}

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

afterEach(() => {
  cleanup();
  bound.binding = null;
  useAuthStore.getState().setSignedOut();
  vi.unstubAllGlobals();
  queryClient.clear();
  resetOrganization();
});

describe("organization dialogs", () => {
  it("keeps a non-tab labels dialog read-only while the pool serves", () => {
    state.view.taskLabels = { "task-1": { labels: [], removed: [] } };
    serveFromCloudWithOfflineComputer();
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: false });
    expect(screen.getByText("You can view this task's labels.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("restores focus to a persistent dropdown trigger after its item opens a dialog", async () => {
    const user = userEvent.setup();
    render(<DropdownFocusHarness />);
    const trigger = screen.getByRole("button", { name: "Open menu" });
    await user.click(trigger);
    await user.click(
      screen.getByRole("menuitem", { name: "Open organization" }),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("restores focus to a row control after a context-menu item opens a dialog", async () => {
    render(<ContextFocusHarness />);
    const row = screen.getByTestId("context-row");
    const rowControl = screen.getByRole("button", { name: "Row control" });
    rowControl.focus();
    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByRole("menuitem", { name: "Labels" }));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(document.activeElement).toBe(rowControl));
  });

  it("returns focus to an external opener after Escape", async () => {
    render(
      <FocusHarness
        initialDialog={{ kind: "labels", taskId: "task-1", canEdit: false }}
      />,
    );
    const opener = screen.getByRole("button", { name: "Open organization" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("preserves the opener through label management and its editor", async () => {
    state.view.taskLabels = {
      "task-1": { labels: [], removed: [] },
    };
    render(<FocusHarness initialDialog={{ kind: "manage-labels" }} />);
    const opener = screen.getByRole("button", { name: "Open organization" });
    opener.focus();
    fireEvent.click(opener);
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Manage Labels" }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Create label" }));
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Create label" }),
      ).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Manage Labels" }),
      ).toBeTruthy(),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("does not restore focus to an opener removed while the dialog is open", async () => {
    render(
      <FocusHarness
        initialDialog={{ kind: "labels", taskId: "task-1", canEdit: false }}
      />,
    );
    const opener = screen.getByRole("button", { name: "Open organization" });
    const removeOpener = screen.getByRole("button", { name: "Remove opener" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(removeOpener);
    expect(opener.isConnected).toBe(false);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    await waitFor(() => expect(document.activeElement).toBe(document.body));
  });

  it("shows a viewer a label their catalogs do not hold, with nothing to change it", () => {
    state.view.taskLabels = {
      "task-1": {
        catalogOwnerId: "team-1",
        labels: [
          appliedLabel(
            label({ ownerId: "team-1", labelId: "label-2", name: "Roadmap" }),
          ),
        ],
        removed: [],
      },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: false });

    expect(screen.getByText("Roadmap")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Options for Roadmap" }),
    ).toBeNull();
  });

  it("does not treat an optimistic create-and-apply catalog entry as a duplicate", async () => {
    const user = userEvent.setup();
    state.view.taskLabels = {
      "task-1": { labels: [], removed: [] },
    };
    let resolveAttach: (() => void) | undefined;
    state.command.mockImplementation((action) => {
      if (action.kind === "catalog" && action.command.operation === "create") {
        state.view.catalog = [
          ...state.view.catalog,
          label({
            ownerId: "user-1",
            labelId: action.command.labelId,
            name: action.command.name,
          }),
        ];
        return Promise.resolve();
      }
      if (action.kind === "labels") {
        return new Promise<void>((resolve) => {
          resolveAttach = resolve;
        });
      }
      return Promise.resolve();
    });
    const onClose = vi.fn();
    const dialog = { kind: "labels" as const, taskId: "task-1", canEdit: true };
    const rendered = render(
      <OrganizationDialogHost dialog={dialog} onClose={onClose} />,
    );

    await user.click(screen.getByRole("button", { name: "Create label" }));
    await user.type(screen.getByLabelText("Name"), "Fresh label");
    await user.click(screen.getByRole("button", { name: "Create and apply" }));
    await waitFor(() => expect(resolveAttach).toBeDefined());
    const createAndApply = screen.getByRole("button", {
      name: "Create and apply",
    });
    if (!(createAndApply instanceof HTMLButtonElement))
      throw new Error("Expected Create and apply to be a native button");
    expect(createAndApply.disabled).toBe(true);
    await user.click(createAndApply);
    expect(state.command).toHaveBeenCalledTimes(2);

    rendered.rerender(
      withProviders(
        <OrganizationDialogHost dialog={dialog} onClose={onClose} />,
      ),
    );
    expect(screen.queryByText(/already exists/)).toBeNull();

    const resolve = resolveAttach;
    if (resolve === undefined) {
      throw new Error("Expected the attach command to remain pending");
    }
    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.queryByLabelText("Name")).toBeNull());
    expect(screen.getByRole("button", { name: "Create label" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sends no attach once the sign-in ended while the label's catalog command was held", async () => {
    const signIn = await createRealSignInBinding();
    try {
      bound.binding = signIn.binding;
      const user = userEvent.setup();
      state.view.taskLabels = {
        "task-1": { labels: [], removed: [] },
      };
      const heldCreate = Promise.withResolvers<void>();
      state.command.mockImplementation((action) =>
        action.kind === "catalog" ? heldCreate.promise : Promise.resolve(),
      );
      const onClose = vi.fn();
      render(
        <OrganizationDialogHost
          dialog={{ kind: "labels", taskId: "task-1", canEdit: true }}
          onClose={onClose}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Create label" }));
      await user.type(screen.getByLabelText("Name"), "Fresh label");
      await user.click(
        screen.getByRole("button", { name: "Create and apply" }),
      );
      await waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));

      await signIn.switchTo("user-b");
      heldCreate.resolve();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));

      expect(state.command).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      signIn.dispose();
    }
  });

  it("reports the refused label attachment to the same account", async () => {
    const signIn = await createRealSignInBinding();
    const failure = vi.spyOn(toast, "error");
    try {
      bound.binding = signIn.binding;
      const user = userEvent.setup();
      state.view.taskLabels = { "task-1": { labels: [], removed: [] } };
      const heldCreate = Promise.withResolvers<void>();
      state.command.mockReturnValueOnce(heldCreate.promise);
      render(
        <OrganizationDialogHost
          dialog={{ kind: "labels", taskId: "task-1", canEdit: true }}
          onClose={vi.fn()}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Create label" }));
      await user.type(screen.getByLabelText("Name"), "Fresh label");
      await user.click(
        screen.getByRole("button", { name: "Create and apply" }),
      );
      await waitFor(() => expect(state.command).toHaveBeenCalledTimes(1));
      await signIn.reenter();
      heldCreate.resolve();
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(state.command).toHaveBeenCalledTimes(1);
      expect(failure).toHaveBeenCalledWith(
        "Couldn't save organization changes.",
      );
    } finally {
      failure.mockRestore();
      signIn.dispose();
    }
  });

  it("does not report an ended label command already handled by its provider", async () => {
    const failure = vi.spyOn(toast, "error");
    try {
      const error = new SettingsSaveSignInEndedError(
        "organization.command",
        { shows: () => true, hold: () => undefined },
        null,
        null,
      );
      state.command.mockRejectedValueOnce(error);
      const user = userEvent.setup();
      render(
        <OrganizationDialogHost
          dialog={{ kind: "labels", taskId: "task-1", canEdit: true }}
          onClose={vi.fn()}
        />,
      );
      await user.click(screen.getByRole("button", { name: "Create label" }));
      await user.type(screen.getByLabelText("Name"), "Fresh label");
      await user.click(
        screen.getByRole("button", { name: "Create and apply" }),
      );
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(state.command).toHaveBeenCalledTimes(1);
      expect(failure).not.toHaveBeenCalled();
    } finally {
      failure.mockRestore();
    }
  });

  it("blocks a case-insensitive duplicate when creating a label", async () => {
    const user = userEvent.setup();
    state.view.catalog = [
      label({ ownerId: "user-1", labelId: "existing", name: "Existing" }),
    ];
    state.view.taskLabels = {
      "task-1": { labels: [], removed: [] },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

    await user.click(screen.getByRole("button", { name: "Create label" }));
    await user.type(screen.getByLabelText("Name"), " existing ");

    expect(screen.getByText(/already exists/)).toBeTruthy();
    expect(
      screen
        .getByRole("button", { name: "Create and apply" })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(state.command).not.toHaveBeenCalled();
  });

  it("tells names that differ only by an emoji apart when creating a label, and still blocks one that differs by case and accents", async () => {
    const user = userEvent.setup();
    state.view.catalog = [
      label({ ownerId: "user-1", labelId: "existing", name: "Café 🦋" }),
    ];
    state.view.taskLabels = {
      "task-1": { labels: [], removed: [] },
    };
    renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });
    await user.click(screen.getByRole("button", { name: "Create label" }));
    const name = screen.getByLabelText("Name");
    const createButton = screen.getByRole("button", {
      name: "Create and apply",
    });

    await user.type(name, "CAFE 🐼");

    expect(screen.queryByText(/already exists/)).toBeNull();
    expect(createButton.hasAttribute("disabled")).toBe(false);

    await user.clear(name);
    await user.type(name, "CAFE 🦋");

    expect(screen.getByText(/already exists/)).toBeTruthy();
    expect(createButton.hasAttribute("disabled")).toBe(true);
  });

  describe("editing a label", () => {
    async function openLabelEditor(name: string): Promise<UserEvent> {
      const user = userEvent.setup();
      renderDialog({ kind: "manage-labels" });
      await user.click(
        screen.getByRole("button", { name: `Options for ${name}` }),
      );
      await user.click(screen.getByRole("menuitem", { name: "Edit label" }));
      return user;
    }

    it("keeps the next label's draft when a cancelled editor finishes saving", async () => {
      state.view.catalog = [
        label({ ownerId: "user-1", labelId: "docs", name: "Docs" }),
        label({ ownerId: "user-1", labelId: "review", name: "Review" }),
      ];
      const pending = Promise.withResolvers<void>();
      state.command.mockReturnValueOnce(pending.promise);
      const user = await openLabelEditor("Docs");
      await user.click(screen.getByRole("button", { name: "Choose color" }));
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(state.command).toHaveBeenCalledOnce());

      await user.click(screen.getByRole("button", { name: "Cancel" }));
      await user.click(
        screen.getByRole("button", { name: "Options for Review" }),
      );
      await user.click(screen.getByRole("menuitem", { name: "Edit label" }));
      await user.type(screen.getByLabelText("Name"), " later");

      await act(async () => {
        pending.resolve();
        await pending.promise;
      });
      await waitFor(() => expect(queryClient.isMutating()).toBe(0));
      expect(screen.getByDisplayValue("Review later")).toBeTruthy();
    });

    it("allows a custom label named Factory", async () => {
      state.view.catalog = [
        label({ ownerId: "user-1", labelId: "factory", name: "Factory" }),
      ];
      const user = await openLabelEditor("Factory");

      await user.click(screen.getByRole("button", { name: "Choose color" }));
      await user.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
      expect(state.command.mock.calls[0]?.[0]).toEqual({
        kind: "catalog",
        command: {
          operation: "update",
          labelId: "factory",
          name: "Factory",
          color: "#445566",
        },
      });
    });

    it("allows another label to be renamed to Factory", async () => {
      state.view.catalog = [
        label({ ownerId: "user-1", labelId: "docs", name: "Docs" }),
      ];
      const user = await openLabelEditor("Docs");

      await user.clear(screen.getByLabelText("Name"));
      await user.type(screen.getByLabelText("Name"), "Factory");
      await user.click(screen.getByRole("button", { name: "Save" }));
      await waitFor(() => expect(state.command).toHaveBeenCalledOnce());
      expect(state.command.mock.calls[0]?.[0]).toMatchObject({
        kind: "catalog",
        command: { operation: "update", labelId: "docs", name: "Factory" },
      });
    });
  });

  it("shows a viewer every label on the task with no owner caption, and no group an older host still sends", () => {
    const names = [
      "QA Beta 0923 — Long label for overflow verification",
      "QA Beta 0923 — Second long label for overflow verification",
    ];
    state.view.groups = {
      version: "0",
      groups: [
        {
          groupId: "group-long",
          name: "A group name that remains complete",
          color: "#445566",
          position: 0,
        },
      ],
      memberships: [{ taskId: "task-1", groupId: "group-long", position: 0 }],
    };
    state.view.taskLabels = {
      "task-1": {
        labels: names.map((name) =>
          appliedLabel(label({ ownerId: "user-1", labelId: name, name })),
        ),
        removed: [],
      },
    };

    renderDialog({ kind: "labels", taskId: "task-1", canEdit: false });

    expect(
      screen.getByRole("heading", { name: "Task organization" }),
    ).toBeTruthy();
    expect(screen.queryByLabelText("Group")).toBeNull();
    expect(screen.getByLabelText("Labels").textContent).toBe(names.join(""));
    expect(screen.getByPlaceholderText("Search labels…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Create label" })).toBeNull();
    expect(state.command).not.toHaveBeenCalled();
  });

  describe("one catalog per task", () => {
    const MINE = label({ ownerId: "user-1", labelId: "mine", name: "Mine" });
    const TEAM_BUG = label({
      ownerId: "team-1",
      labelId: "team-bug",
      name: "Bug",
    });
    const ELSEWHERE = label({
      ownerId: "team-9",
      labelId: "elsewhere",
      name: "Ops",
    });
    const NEW_LABEL_ID = "00000000-0000-4000-8000-000000000001";

    function team(teamId: string, slug: string): EpicShareableTeam {
      return { teamId, slug, avatarUrl: null };
    }

    function joinTeams(teams: readonly EpicShareableTeam[]): void {
      useAuthStore.setState({ shareableTeams: teams });
    }

    function teamTask(catalog: readonly LabelDefinition[]): void {
      state.view.catalog = [...catalog];
      state.view.taskLabels = {
        "task-1": { catalogOwnerId: "team-1", labels: [], removed: [] },
      };
    }

    function headings(): readonly (string | null)[] {
      return screen
        .queryAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent);
    }

    function commands(): readonly OrganizationAction[] {
      return state.command.mock.calls.map(([action]) => action);
    }

    beforeEach(() => {
      const randomUuid = vi
        .spyOn(crypto, "randomUUID")
        .mockReturnValue(NEW_LABEL_ID);
      onTestFinished(() => {
        randomUuid.mockRestore();
      });
    });

    it("lists the team's catalog alone on a team's task", () => {
      teamTask([MINE, TEAM_BUG, ELSEWHERE]);
      renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

      expect(screen.getAllByRole("checkbox")).toHaveLength(1);
      expect(screen.getByRole("checkbox", { name: "Bug" })).toBeTruthy();
      expect(headings()).toEqual([]);
    });

    it("creates a team task's label in the team's catalog, then attaches it", async () => {
      const user = userEvent.setup();
      teamTask([TEAM_BUG]);
      renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

      await user.click(screen.getByRole("button", { name: "Create label" }));
      await user.type(screen.getByLabelText("Name"), "Fresh");
      await user.click(
        screen.getByRole("button", { name: "Create and apply" }),
      );

      await waitFor(() => expect(commands()).toHaveLength(2));
      expect(commands()).toMatchObject([
        {
          kind: "catalog",
          command: {
            operation: "create",
            labelId: NEW_LABEL_ID,
            name: "Fresh",
            ownerId: "team-1",
          },
        },
        {
          kind: "labels",
          taskId: "task-1",
          operations: [{ operation: "attach", labelId: NEW_LABEL_ID }],
        },
      ]);
    });

    it("takes a name another catalog holds, and refuses one the task's catalog holds", async () => {
      const user = userEvent.setup();
      teamTask([MINE, TEAM_BUG]);
      renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });
      await user.click(screen.getByRole("button", { name: "Create label" }));
      const name = screen.getByLabelText("Name");

      await user.type(name, "mine");
      expect(screen.queryByText(/already exists/)).toBeNull();

      await user.clear(name);
      await user.type(name, "bug");
      expect(
        screen.getByText("A label named “Bug” already exists."),
      ).toBeTruthy();
    });

    it.each([
      {
        who: "a member of the team",
        member: true,
        createsTeamLabels: true,
        offered: true,
      },
      {
        who: "a member on a host that cannot create a team's label",
        member: true,
        createsTeamLabels: false,
        offered: false,
      },
      {
        who: "someone outside the team",
        member: false,
        createsTeamLabels: true,
        offered: false,
      },
    ])(
      "offers Create label on a team's task with no label yet to $who: $offered",
      ({ member, createsTeamLabels, offered }) => {
        state.createsTeamLabels = createsTeamLabels;
        joinTeams(member ? [team("team-1", "Acme")] : []);
        teamTask([]);

        renderDialog({ kind: "labels", taskId: "task-1", canEdit: true });

        expect(
          screen.queryByRole("button", { name: "Create label" }) !== null,
        ).toBe(offered);
      },
    );

    it.each([
      { createsTeamLabels: true, named: ["Beta", "Acme"] },
      { createsTeamLabels: false, named: ["Acme"] },
    ])(
      "heads Manage Labels by catalog, keeping an empty team only where its labels can be created ($createsTeamLabels)",
      ({ createsTeamLabels, named }) => {
        state.createsTeamLabels = createsTeamLabels;
        joinTeams([team("team-2", "Beta"), team("team-1", "Acme")]);
        state.view.catalog = [ELSEWHERE, TEAM_BUG, MINE];

        renderDialog({ kind: "manage-labels" });

        expect(headings()).toEqual(["Your labels", ...named, "Team labels"]);
      },
    );

    it("leaves out of a Manage Labels search the catalogs with no match", async () => {
      const user = userEvent.setup();
      joinTeams([team("team-1", "Acme")]);
      state.view.catalog = [MINE, TEAM_BUG];
      renderDialog({ kind: "manage-labels" });

      await user.type(
        screen.getByRole("searchbox", { name: "Search labels" }),
        "bug",
      );
      expect(headings()).toEqual(["Acme"]);

      await user.type(
        screen.getByRole("searchbox", { name: "Search labels" }),
        "zz",
      );
      expect(headings()).toEqual([]);
      expect(screen.getByText("No matching labels")).toBeTruthy();
    });

    it("creates in the catalog chosen under Add to, refusing only that catalog's names", async () => {
      const user = userEvent.setup();
      joinTeams([team("team-1", "Acme")]);
      state.view.catalog = [MINE, TEAM_BUG];
      renderDialog({ kind: "manage-labels" });
      await user.click(screen.getByRole("button", { name: "Create label" }));

      await user.type(screen.getByLabelText("Name"), "Mine");
      expect(
        screen.getByText("A label named “Mine” already exists."),
      ).toBeTruthy();
      await user.click(screen.getByRole("combobox", { name: "Add to" }));
      await user.click(screen.getByRole("option", { name: "Acme" }));
      expect(screen.queryByText(/already exists/)).toBeNull();
      await user.click(screen.getByRole("button", { name: "Create label" }));

      await waitFor(() => expect(commands()).toHaveLength(1));
      expect(commands()[0]).toMatchObject({
        kind: "catalog",
        command: { operation: "create", name: "Mine", ownerId: "team-1" },
      });
    });

    it("offers no catalog choice where only the person's own can be created in", async () => {
      const user = userEvent.setup();
      state.createsTeamLabels = false;
      joinTeams([team("team-1", "Acme")]);
      state.view.catalog = [MINE, TEAM_BUG];
      renderDialog({ kind: "manage-labels" });

      await user.click(screen.getByRole("button", { name: "Create label" }));

      expect(screen.getByLabelText("Name")).toBeTruthy();
      expect(screen.queryByRole("combobox", { name: "Add to" })).toBeNull();
    });
  });
});
