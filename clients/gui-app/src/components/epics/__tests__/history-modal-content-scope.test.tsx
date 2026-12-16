import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { HistoryScope } from "@/lib/history-scope";

vi.mock("@/components/epics/epics-list-panel", () => ({
  EpicsListPanel: (props: {
    readonly scope: HistoryScope;
    readonly onScopeChange: (scope: HistoryScope) => void;
  }) => (
    <div data-testid="history-list-probe" data-scope={props.scope}>
      <button type="button" onClick={() => props.onScopeChange("messages")}>
        pick messages
      </button>
      <button type="button" onClick={() => props.onScopeChange("tasks")}>
        pick tasks
      </button>
    </div>
  ),
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

import { HistoryModalContent } from "@/components/epics/history-modal-content";

describe("<HistoryModalContent /> scope", () => {
  afterEach(() => {
    cleanup();
  });

  it("publishes the dialog's popover surface, not the frame's background, for sticky headers", () => {
    render(<HistoryModalContent onSelectEpic={() => undefined} />);
    const wrapper = screen.getByTestId("history-list-probe").parentElement;
    if (wrapper === null) throw new Error("no modal content wrapper");

    expect(wrapper.className).toContain("[--history-surface:var(--popover)]");
    expect(wrapper.className).not.toContain("var(--background)");
  });

  it("hands the panel the scope it owns and follows the panel's requests", () => {
    render(<HistoryModalContent onSelectEpic={() => undefined} />);
    const probe = screen.getByTestId("history-list-probe");
    expect(probe.dataset.scope).toBe("all");

    fireEvent.click(screen.getByRole("button", { name: "pick messages" }));

    expect(screen.getByTestId("history-list-probe").dataset.scope).toBe(
      "messages",
    );
  });
});
