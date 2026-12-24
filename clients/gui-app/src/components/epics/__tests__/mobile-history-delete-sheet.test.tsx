import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DELETE_TASKS_DESCRIPTION,
  summarizeTaskDelete,
} from "@/components/epics/delete-tasks-summary";
import { MobileHistoryDeleteSheet } from "@/components/epics/mobile/mobile-history-delete-sheet";

afterEach(cleanup);

describe("<MobileHistoryDeleteSheet />", () => {
  it("names the task, and keeps Delete and Cancel apart", () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    render(
      <MobileHistoryDeleteSheet
        open
        onOpenChange={onOpenChange}
        summary={summarizeTaskDelete({
          ids: ["task-1"],
          facts: [
            {
              id: "task-1",
              title: "Ship it",
              kinds: new Set(),
              agents: { kind: "stop" },
            },
          ],
        })}
        onConfirm={onConfirm}
      >
        {null}
      </MobileHistoryDeleteSheet>,
    );
    expect(
      screen.getByRole("alertdialog", {
        name: 'Delete "Ship it"?',
        description: DELETE_TASKS_DESCRIPTION,
      }),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onConfirm).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Delete task" }));

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
