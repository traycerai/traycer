import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import { ChatDockWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-lower-surfaces";
import { ComposerWorkspaceRow } from "@/components/home/composer/composer-workspace-mode-row";
import { TooltipProvider } from "@/components/ui/tooltip";

// Chips belong above the composer. Keep the picker isolated and clip
// horizontally so touch targets can extend above and below the row.
function renderRow() {
  return render(
    <TooltipProvider delayDuration={0}>
      <ChatDockCompactStripProvider
        value={{
          chips: [
            {
              section: "activeAgents",
              glyph: "activeAgents",
              hotspotRef: () => undefined,
              working: false,
              text: "2",
              lineDeltas: null,
              awake: false,
              label: "Workers. 2 running.",
              detail: "2 running",
              pulseToken: null,
            },
          ],
          openSection: null,
          panelId: "dock-panel-1",
          onToggle: vi.fn(),
        }}
      >
        <ComposerWorkspaceRow
          workspaceControls={
            <ChatDockWorkspaceControls
              hostWorkspaceSelector={
                <div data-testid="picker-stub">picker</div>
              }
              usageChip={<div data-testid="usage-chip-stub">usage</div>}
            />
          }
        />
      </ChatDockCompactStripProvider>
    </TooltipProvider>,
  );
}

describe("composer workspace row chip placement", () => {
  afterEach(() => {
    cleanup();
  });

  it("keeps the picker alone in its cell, ahead of the context-usage cluster", () => {
    renderRow();

    const picker = screen.getByTestId("picker-stub");
    const usage = screen.getByTestId("usage-chip-stub");

    expect(screen.queryByTestId("chat-dock-compact-strip")).toBeNull();
    expect(picker.parentElement?.childElementCount).toBe(1);
    expect(
      picker.compareDocumentPosition(usage) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Usage needs a sibling cell so the pinned breakdown can span the row.
    const cell = picker.parentElement?.parentElement;
    expect(cell).not.toBe(usage.parentElement);
    expect(usage.parentElement).toBe(cell?.parentElement);
    // The row clips across only, so a touch hit area can reach above and below.
    const rowClasses = usage.parentElement?.classList;
    expect(rowClasses?.contains("overflow-x-clip")).toBe(true);
    expect(rowClasses?.contains("overflow-hidden")).toBe(false);
  });
});
