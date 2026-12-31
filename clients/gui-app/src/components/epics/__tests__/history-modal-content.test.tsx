import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("@/components/epics/epics-list-panel", () => ({
  EpicsListPanel: () => <div data-testid="history-list-probe" />,
}));
vi.mock("@/hooks/ui/use-coarse-pointer", () => ({
  useCoarsePointer: () => false,
}));

import { HistoryModalContent } from "@/components/epics/history-modal-content";

describe("<HistoryModalContent />", () => {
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
});
