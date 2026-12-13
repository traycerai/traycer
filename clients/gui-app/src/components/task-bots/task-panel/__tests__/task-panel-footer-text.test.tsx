import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TaskPanelView } from "@/stores/task-bots/task-panel-store";
import { useTaskPanelStore } from "@/stores/task-bots/task-panel-store";
import { useTaskPanelFooterText } from "../task-panel-footer-text";

vi.mock("@/components/task-bots/listed-task", () => ({
  useListedTask: () => ({ row: null }),
}));
vi.mock("@/hooks/ui/use-mobile-viewport", () => ({
  useIsMobileViewport: () => true,
}));

function footer(view: TaskPanelView): string | null {
  return renderHook(() => useTaskPanelFooterText("epic", "tab", view)).result
    .current;
}

describe("useTaskPanelFooterText", () => {
  it("says nothing under the Artifacts tree, which the desktop column draws without a line", () => {
    expect(footer("artifacts")).toBeNull();
  });

  it("still explains a flat list's rows", () => {
    expect(footer("skills")).toBe(
      "What every bot in this task knows how to do. Choose one to read or change it.",
    );
  });

  it.each([
    ["mine", "Threads you started."],
    ["all", "Every thread in this task."],
  ] as const)("says what the Threads filter %s lists", (filter, text) => {
    useTaskPanelStore.getState().setThreadFilter("tab", filter);

    expect(footer("threads")).toBe(text);
  });
});
