import { type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { assistantTaskIdFor } from "@traycer/protocol/host/epic/assistant-task";
import { TaskOrganizationMenu } from "@/components/organization/task-organization-menu";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { ListedTask } from "../listed-task";
import { TaskTypeMenu } from "../task-type-menu";
import { useTaskKindControl } from "../use-task-kind-control";

const fixture = vi.hoisted(() => ({
  listed: null as ListedTask | null,
  mobile: false,
  canEdit: true,
  mutateAsync: vi.fn<() => Promise<void>>(),
}));

vi.mock("../listed-task", () => ({
  useListedTask: () => fixture.listed,
  useNextFactoryBadgeColor: () => "green",
}));
vi.mock("../new-conversation-actions", () => ({
  useListedTaskFactoryBadgeColor: () => null,
}));
vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostSupportsMethod: () => true,
}));
vi.mock("@/hooks/epic/use-epic-set-task-kind-mutation", () => ({
  useEpicSetTaskKind: () => ({ mutateAsync: fixture.mutateAsync }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => fixture.mobile,
}));
// The task menu's avatar sheet entry reads a computer of its own; these
// cases are about Type.
vi.mock("@/components/task-bots/task-avatar-sheet-menu", () => ({
  TaskAvatarSheetMenu: () => null,
}));

function taskListed(overrides: Partial<ListedTask> | undefined): ListedTask {
  return {
    row: {
      id: "task-1",
      taskType: "epic",
      title: "task-1",
      recentAt: 1,
      kind: "task",
      badgeColor: null,
      ownerEnvironmentId: undefined,
      accessType: "direct",
      permissionRole: "owner",
      permissionUserId: "viewer",
      organizationId: undefined,
      creatorId: "viewer",
      homeLocal: false,
      localHostId: null,
      draft: false,
    },
    keptLocally: false,
    reading: false,
    failed: false,
    hostId: "host-a",
    ...overrides,
  };
}

function Mount(): ReactNode {
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Open</DropdownMenuTrigger>
      <DropdownMenuContent>
        <TaskTypeMenu taskId="task-1" canEdit={fixture.canEdit} dropdown />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ControlProbe(): ReactNode {
  const control = useTaskKindControl("task-1", true);
  return (
    <div>
      <button
        data-testid="kind-control"
        disabled={control.disabled}
        onClick={() => control.selectKind("factory")}
      >
        Make factory
      </button>
      <button
        data-testid="kind-control-task"
        disabled={control.disabled}
        onClick={() => control.selectKind("task")}
      >
        Make task
      </button>
    </div>
  );
}

async function openType(): Promise<void> {
  await screen.findByTestId("task-type-trigger-task-1");
}

beforeEach(() => {
  fixture.listed = taskListed(undefined);
  fixture.mobile = false;
  fixture.canEdit = true;
  fixture.mutateAsync.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

describe("TaskTypeMenu", () => {
  it("renders without an OrganizationProvider", async () => {
    render(<Mount />);
    await openType();
    expect(screen.getByTestId("task-type-trigger-task-1")).toBeTruthy();
  });

  it.each([
    ["another task", "task-1", true],
    ["the assistant task", assistantTaskIdFor("viewer"), false],
  ])(
    "offers Type in a task's menu everywhere but the assistant task: %s",
    (_task, taskId, offered) => {
      useAuthStore.setState({
        contextMetadata: { userId: "viewer", username: "viewer" },
      });
      render(
        <DropdownMenu defaultOpen>
          <DropdownMenuTrigger>Open</DropdownMenuTrigger>
          <DropdownMenuContent>
            <TaskOrganizationMenu
              taskId={taskId}
              canEdit
              title="Task"
              dropdown
              includeType
              rightsUnknown={false}
            />
          </DropdownMenuContent>
        </DropdownMenu>,
      );

      expect(screen.queryByTestId(`task-type-trigger-${taskId}`) !== null).toBe(
        offered,
      );
    },
  );

  it("keeps the control disabled while a fresh task read is pending and after a failed read", async () => {
    fixture.listed = taskListed({ reading: true });
    render(<Mount />);
    await openType();
    fireEvent.pointerMove(screen.getByTestId("task-type-trigger-task-1"), {
      pointerType: "mouse",
    });
    fireEvent.click(screen.getByTestId("task-type-trigger-task-1"));
    await screen.findByTestId("task-type-option-factory-task-1");
    expect(screen.getByText("Checking this task…")).toBeTruthy();
    expect(
      screen
        .getByTestId("task-type-option-factory-task-1")
        .hasAttribute("data-disabled"),
    ).toBe(true);
    cleanup();

    fixture.listed = taskListed({
      reading: false,
      failed: true,
    });
    render(<Mount />);
    await openType();
    fireEvent.pointerMove(screen.getByTestId("task-type-trigger-task-1"), {
      pointerType: "mouse",
    });
    await screen.findByTestId("task-type-option-factory-task-1");
    expect(screen.queryByText("Checking this task…")).toBeNull();
    expect(screen.getByText("This task couldn't be read.")).toBeTruthy();
    expect(
      screen
        .getByTestId("task-type-option-factory-task-1")
        .hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("disables the control for a row the person cannot edit", async () => {
    fixture.canEdit = false;
    render(<Mount />);
    await openType();
    fireEvent.click(screen.getByTestId("task-type-trigger-task-1"));
    const factory = await screen.findByTestId(
      "task-type-option-factory-task-1",
    );
    expect(screen.getByText("You can't edit this task.")).toBeTruthy();
    expect(factory.hasAttribute("data-disabled")).toBe(true);
  });

  it("does not write when selecting the already active kind", async () => {
    render(<Mount />);
    await openType();
    fireEvent.pointerMove(screen.getByTestId("task-type-trigger-task-1"), {
      pointerType: "mouse",
    });
    fireEvent.click(await screen.findByTestId("task-type-option-task-task-1"));
    expect(fixture.mutateAsync).not.toHaveBeenCalled();
  });

  it("keeps the write locked until the read-back catches up", async () => {
    fixture.listed = taskListed({ hostId: "host-readback" });
    let finish: (() => void) | undefined;
    fixture.mutateAsync.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const view = render(<ControlProbe />);
    fireEvent.click(screen.getByTestId("kind-control"));
    await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
    expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
      true,
    );
    // The write has settled, but the computer still answers "task".
    await act(async () => {
      finish?.();
      await Promise.resolve();
    });
    view.rerender(<ControlProbe />);
    expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
      true,
    );
    fireEvent.click(screen.getByTestId("kind-control"));
    expect(fixture.mutateAsync).toHaveBeenCalledOnce();

    const readBackRow = taskListed(undefined).row;
    if (readBackRow === null) throw new Error("task fixture has no row");
    fixture.listed = taskListed({
      hostId: "host-readback",
      row: { ...readBackRow, kind: "factory" },
    });
    view.rerender(<ControlProbe />);
    await waitFor(() => {
      expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
        false,
      );
    });
  });

  it("releases the write lock after a failed kind mutation", async () => {
    fixture.listed = taskListed({ hostId: "host-error" });
    fixture.mutateAsync.mockRejectedValue(new Error("write failed"));
    render(<ControlProbe />);
    fireEvent.click(screen.getByTestId("kind-control"));
    await waitFor(() => expect(fixture.mutateAsync).toHaveBeenCalledOnce());
    await waitFor(() => {
      expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
        false,
      );
    });
  });

  it("shows a flat radio group on mobile", async () => {
    fixture.mobile = true;
    render(<Mount />);
    expect(
      await screen.findByTestId("task-type-option-task-task-1"),
    ).toBeTruthy();
    expect(screen.queryByTestId("task-type-trigger-task-1")).toBeNull();
  });

  it("keys read-back timers to each write token so Factory -> Task -> Factory within 15s cannot unlock the third write early", async () => {
    vi.useFakeTimers();
    try {
      const baseRow = taskListed(undefined).row;
      if (baseRow === null) throw new Error("task fixture has no row");
      fixture.listed = taskListed({
        hostId: "host-token",
        row: { ...baseRow, kind: "task" },
      });
      let resolveThird: (() => void) | undefined;
      fixture.mutateAsync
        .mockResolvedValueOnce(undefined)
        .mockResolvedValueOnce(undefined)
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveThird = resolve;
            }),
        );

      const view = render(<ControlProbe />);

      // 1. Task -> Factory catches up before the first timer advance.
      fireEvent.click(screen.getByTestId("kind-control"));
      await act(async () => {
        await Promise.resolve();
      });
      fixture.listed = taskListed({
        hostId: "host-token",
        row: { ...baseRow, kind: "factory" },
      });
      view.rerender(<ControlProbe />);
      expect(
        screen.getByTestId("kind-control-task").hasAttribute("disabled"),
      ).toBe(false);

      // 2. Factory -> Task at t = 2s (caught up).
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      fireEvent.click(screen.getByTestId("kind-control-task"));
      await act(async () => {
        await Promise.resolve();
      });
      fixture.listed = taskListed({
        hostId: "host-token",
        row: { ...baseRow, kind: "task" },
      });
      view.rerender(<ControlProbe />);
      expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
        false,
      );

      // 3. Task -> Factory at t = 14s (still in flight when t = 15s passes!).
      act(() => {
        vi.advanceTimersByTime(12_000);
      });
      fireEvent.click(screen.getByTestId("kind-control"));
      expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
        true,
      );

      // Advance past the first write's 15s mark (t = 16s): third write MUST stay locked!
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(screen.getByTestId("kind-control").hasAttribute("disabled")).toBe(
        true,
      );

      resolveThird?.();
      await act(async () => {
        await Promise.resolve();
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
