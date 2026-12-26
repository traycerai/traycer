import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeleteTasksRequest } from "@/components/epics/use-delete-tasks-summary";
import { MobileHistoryDeleteSheet } from "@/components/epics/mobile/mobile-history-delete-sheet";
import { historyTask } from "./history-item-fixture";

vi.mock("@/hooks/host/use-host-directory-list-query", () => ({
  useHostDirectoryList: () => ({ data: [] }),
}));

afterEach(cleanup);

const REQUEST: DeleteTasksRequest = {
  ids: ["a"],
  tasks: [{ item: historyTask("a", "Alpha", {}), deletingHostId: null }],
  fromSelectAll: false,
  worktreeHostId: null,
};

function sheet(isChecking: boolean) {
  return (
    <MobileHistoryDeleteSheet
      pending={{
        request: REQUEST,
        worktrees: {
          candidates: [],
          isChecking,
          isPathChecked: () => false,
          onCheckPaths: () => undefined,
        },
      }}
      onClose={() => undefined}
      onConfirm={() => undefined}
    />
  );
}

describe("<MobileHistoryDeleteSheet />", () => {
  it("holds Delete back until the worktrees are known", () => {
    const { rerender } = render(sheet(true));
    const confirm = screen.getByRole("button", { name: "Delete task" });
    expect(confirm.hasAttribute("disabled")).toBe(true);

    rerender(sheet(false));

    expect(confirm.hasAttribute("disabled")).toBe(false);
  });
});
