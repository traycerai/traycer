import {
  startEnvironmentListClock,
  advanceEnvironmentTime,
} from "@/hooks/environment/__tests__/environment-list-test-clock";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  mountSignedInTeamPage,
  poolSource,
  resetTeamPageHarness,
  teamEnvironmentList,
  teamPageSignedIn,
} from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { TaskMoveSubmenu } from "../task-move-submenu";

vi.mock("@/hooks/task-move/use-task-move-calls", () => ({
  useTaskMoveAvailable: (taskId: string | null) => taskId !== null,
}));

afterEach(() => {
  cleanup();
  resetTeamPageHarness();
});

it("enables Move to… after the environment list recovers in the open menu", async () => {
  const page = mountSignedInTeamPage(poolSource("admin"), {
    "environment.list": () => teamEnvironmentList("editor"),
  });
  await teamPageSignedIn();
  startEnvironmentListClock();
  const reads = vi
    .spyOn(page.auth, "listEnvironments")
    .mockRejectedValueOnce(new Error("offline"));
  render(
    <page.Wrapper>
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger>Menu</DropdownMenuTrigger>
        <DropdownMenuContent>
          <TaskMoveSubmenu
            taskId="task-1"
            title="Checkout latency"
            source={{ teamId: null, permissionRole: "owner" }}
            dropdown
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </page.Wrapper>,
  );
  await advanceEnvironmentTime(29_999);
  expect(reads).toHaveBeenCalledTimes(1);
  expect(
    screen.getByTestId("task-move-menu").getAttribute("aria-disabled"),
  ).toBe("true");
  await advanceEnvironmentTime(1_000);
  expect(
    screen.getByTestId("task-move-menu").getAttribute("aria-disabled"),
  ).not.toBe("true");
});
