import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  TaskEnvironmentContext,
  type TaskHome,
  type TaskDirectory,
} from "@/components/environments/task-environment-context";
import { useTaskMoveDialogStore } from "@/stores/task-move/task-move-dialog-store";

interface Team {
  readonly teamId: string;
  readonly environmentId: string;
  readonly name: string;
}

const harness = vi.hoisted(() => ({
  teams: {
    targets: [] as Team[],
    adminOf: new Set<string>(),
    known: false,
  },
  available: null as boolean | null,
  asked: [] as Array<string | null>,
}));

vi.mock("@/hooks/task-move/use-task-move-teams", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/task-move/use-task-move-teams")
  >()),
  useTaskMoveTeams: () => harness.teams,
}));
vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveAvailable: (taskId: string | null) => {
    harness.asked.push(taskId);
    return harness.available;
  },
}));

const { TaskMoveSubmenu } = await import("../task-move-submenu");

const ACME: Team = {
  teamId: "team-acme",
  environmentId: "env-acme",
  name: "Acme",
};
const NORTH: Team = {
  teamId: "team-north",
  environmentId: "env-north",
  name: "Northwind",
};

async function openMenu(source: {
  teamId: string | null;
  permissionRole: "owner" | "editor" | null;
  directory?: TaskDirectory;
}): Promise<void> {
  const user = userEvent.setup();
  render(
    <TaskEnvironmentContext value={source.directory ?? null}>
      <DropdownMenu>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <TaskMoveSubmenu
            taskId="task-1"
            title="Checkout latency"
            source={{
              teamId: source.teamId,
              permissionRole: source.permissionRole,
            }}
            dropdown
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </TaskEnvironmentContext>,
  );
  await user.click(screen.getByText("Menu"));
}

beforeEach(() => {
  harness.teams = { targets: [ACME, NORTH], adminOf: new Set(), known: true };
  harness.available = true;
  harness.asked = [];
  useTaskMoveDialogStore.setState(
    useTaskMoveDialogStore.getInitialState(),
    true,
  );
});

afterEach(() => {
  cleanup();
  useTaskMoveDialogStore.getState().reset();
});

describe("TaskMoveSubmenu", () => {
  it("withholds owner-based moves when a named task's placement is missing", async () => {
    await openMenu({
      teamId: null,
      permissionRole: "owner",
      directory: { joined: [], byTask: new Map() },
    });
    expect(screen.queryByText("Move to…")).toBeNull();
  });
  const personal: TaskHome = {
    id: "env-personal",
    ownerId: "user-me",
    owner: "Personal",
    name: "Default",
    personal: true,
    isDefault: true,
    ownerCount: 1,
    generation: "1",
    everyone: false,
    role: "Editor",
    capabilities: ["read", "moveTaskOut", "moveTaskIn", "useComputer"],
  };
  const acme: TaskHome = {
    ...personal,
    id: ACME.environmentId,
    ownerId: ACME.teamId,
    owner: ACME.name,
    personal: false,
  };

  it("keeps the released team overview for an unstamped task in the owner's Personal Default", async () => {
    await openMenu({
      teamId: null,
      permissionRole: "owner",
      directory: {
        joined: [
          personal,
          acme,
          {
            ...acme,
            id: NORTH.environmentId,
            ownerId: NORTH.teamId,
            role: "Viewer",
          },
        ],
        byTask: new Map(),
      },
    });
    await userEvent.setup().click(screen.getByText("Move to…"));
    expect(screen.queryByText("Northwind")).toBeNull();
    fireEvent.click(screen.getByRole("menuitem", { name: "Acme" }));
    expect(useTaskMoveDialogStore.getState().target).toEqual({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: ACME.environmentId,
      teamName: ACME.name,
    });
  });

  it.each(["unstamped", "stamped"] as const)(
    "routes %s tasks between team Defaults through the Admin menu",
    async (placement) => {
      harness.teams.adminOf.add(ACME.teamId);
      const north = {
        ...acme,
        id: NORTH.environmentId,
        ownerId: NORTH.teamId,
        owner: NORTH.name,
      };
      const stamped = placement === "stamped";
      await openMenu({
        teamId: ACME.teamId,
        permissionRole: "editor",
        directory: {
          joined: [acme, north],
          byTask: new Map(stamped ? [["task-1", acme]] : []),
        },
      });
      await userEvent.setup().click(screen.getByText("Move to…"));
      fireEvent.click(screen.getByRole("menuitem", { name: NORTH.name }));
      expect(useTaskMoveDialogStore.getState().target).toEqual({
        taskId: "task-1",
        taskTitle: "Checkout latency",
        environmentId: north.id,
        teamName: north.owner,
        ...(stamped ? { sourceEnvironmentId: acme.id } : {}),
      });
    },
  );

  it("opens a scoped review without an invitation when the source Admin picks Personal", async () => {
    harness.teams.adminOf.add(ACME.teamId);
    await openMenu({
      teamId: ACME.teamId,
      permissionRole: "editor",
      directory: {
        joined: [personal, acme],
        byTask: new Map([["task-1", acme]]),
      },
    });
    await userEvent.setup().click(screen.getByText("Move to…"));
    fireEvent.click(screen.getByRole("menuitem", { name: "Personal" }));
    expect(useTaskMoveDialogStore.getState().target).toMatchObject({
      sourceEnvironmentId: acme.id,
      environmentId: personal.id,
      personalDestinationId: personal.id,
    });
    expect(useTaskMoveDialogStore.getState().requestTarget).toBeNull();
  });

  it("moves from Acme Default to another environment of Acme by its exact id", async () => {
    const source: TaskHome = {
      id: ACME.environmentId,
      ownerId: ACME.teamId,
      owner: ACME.name,
      name: "Default",
      personal: false,
      isDefault: true,
      ownerCount: 3,
      generation: "1",
      everyone: true,
      role: "Editor",
      capabilities: ["read", "moveTaskOut"],
    };
    const production: TaskHome = {
      ...source,
      id: "env-production",
      name: "Production",
      isDefault: false,
      capabilities: ["read", "moveTaskIn", "useComputer"],
    };
    const lab: TaskHome = {
      ...production,
      id: "env-lab",
      name: "Lab",
      role: "Viewer",
      capabilities: ["read"],
    };
    await openMenu({
      teamId: ACME.teamId,
      permissionRole: "editor",
      directory: {
        joined: [source, production, lab],
        byTask: new Map([["task-1", source]]),
      },
    });
    await userEvent.setup().click(screen.getByText("Move to…"));
    expect(
      screen.queryByRole("menuitem", { name: "Acme / Default" }),
    ).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Acme / Lab" })).toBeNull();
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Acme / Production" }),
    );
    expect(useTaskMoveDialogStore.getState().target).toMatchObject({
      taskId: "task-1",
      sourceEnvironmentId: ACME.environmentId,
      environmentId: "env-production",
    });
  });

  it("lists every team the person may move their own task to, and opens the overview for the picked one", async () => {
    await openMenu({ teamId: null, permissionRole: "owner" });
    const user = userEvent.setup();
    await user.click(screen.getByText("Move to…"));
    expect(await screen.findByText("Acme")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Northwind" }));
    expect(useTaskMoveDialogStore.getState().target).toEqual({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-north",
      teamName: "Northwind",
    });
  });

  it.each(["context", "dropdown"] as const)(
    "puts Personal first and omits the owning team in the %s menu for its admin",
    async (menu) => {
      harness.teams.adminOf.add(ACME.teamId);
      const source = { teamId: ACME.teamId, permissionRole: "editor" } as const;
      if (menu === "context") {
        render(
          <ContextMenu>
            <ContextMenuTrigger>Menu</ContextMenuTrigger>
            <ContextMenuContent>
              <TaskMoveSubmenu
                taskId="task-1"
                title="Checkout latency"
                source={source}
                dropdown={false}
              />
            </ContextMenuContent>
          </ContextMenu>,
        );
        fireEvent.contextMenu(screen.getByText("Menu"));
      } else {
        await openMenu(source);
      }
      await userEvent.setup().click(screen.getByText("Move to…"));
      const personal = screen.getByRole("menuitem", {
        name: "Personal",
      });
      const items = personal.closest('[role="menu"]')?.children;
      expect(
        Array.from(items ?? [], (item) => item.textContent).filter(Boolean),
      ).toEqual(["You", "Personal", "Teams", "Northwind", "A person…"]);
    },
  );

  it.each([
    ["an editor of the owning team", ["team-other"]],
    ["a task whose row gives no role", []],
  ] as const)("is absent for %s", async (_name, admins) => {
    harness.teams = {
      targets: [ACME, NORTH],
      adminOf: new Set(admins),
      known: true,
    };
    await openMenu({
      teamId: "team-acme",
      permissionRole: admins.length === 0 ? null : "editor",
    });
    expect(screen.queryByText("Move to…")).toBeNull();
  });

  it("is absent for a person who does not own the task, and when the server does not offer moves", async () => {
    await openMenu({ teamId: null, permissionRole: "editor" });
    expect(screen.queryByText("Move to…")).toBeNull();
    cleanup();

    harness.available = false;
    await openMenu({ teamId: null, permissionRole: "owner" });
    expect(screen.queryByText("Move to…")).toBeNull();
  });

  it("opens the member picker only for the owning team's admin, even without other teams", async () => {
    harness.teams = {
      targets: [ACME, NORTH],
      adminOf: new Set(["team-acme"]),
      known: true,
    };
    await openMenu({ teamId: "team-acme", permissionRole: "editor" });
    const user = userEvent.setup();
    await user.click(screen.getByText("Move to…"));
    expect(
      await screen.findByRole("menuitem", { name: "Northwind" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "A person…" }));
    expect(useTaskMoveDialogStore.getState().requestTarget).toEqual({
      taskId: "task-1",
      taskTitle: "Checkout latency",
      environmentId: "env-acme",
      teamName: "Acme",
    });
    cleanup();

    // A person's own task, and an Admin whose only team is the owning one.
    await openMenu({ teamId: null, permissionRole: "owner" });
    await user.click(screen.getByText("Move to…"));
    await screen.findByRole("menuitem", { name: "Acme" });
    expect(screen.queryByRole("menuitem", { name: "Personal" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "A person…" })).toBeNull();
    cleanup();

    harness.teams = {
      targets: [ACME],
      adminOf: new Set(["team-acme"]),
      known: true,
    };
    await openMenu({ teamId: "team-acme", permissionRole: "editor" });
    await user.click(screen.getByText("Move to…"));
    expect(
      await screen.findByRole("menuitem", { name: "A person…" }),
    ).toBeTruthy();
    expect(screen.queryByText("Teams")).toBeNull();
  });

  it("stands disabled, not missing, while the seats and the server's answer load", async () => {
    harness.teams = { targets: [], adminOf: new Set(), known: false };
    harness.available = null;
    await openMenu({ teamId: null, permissionRole: "owner" });
    const trigger = screen.getByTestId("task-move-menu");
    expect(trigger.getAttribute("aria-disabled") ?? "").toBe("true");
    expect(new Set(harness.asked)).toEqual(new Set([null]));
  });
});
