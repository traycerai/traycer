import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ChatDockCompactStrip,
  ChatDockCompactStripProvider,
  type ChatDockCompactChipModel,
} from "@/components/chat/chat-dock-compact-strip";
import { CourierWorkerSegments } from "@/components/courier/courier-working-line";
import { courierWorkerLists } from "@/components/courier/__tests__/courier-workers-fixture";
import { TooltipProvider } from "@/components/ui/tooltip";

const EPIC_ID = "epic-joined-pill";
const CHAT_ID = "chat-joined-pill";

function sectionChip(
  section: ChatDockCompactChipModel["section"],
  text: string,
  label: string,
): ChatDockCompactChipModel {
  return {
    section,
    glyph: section,
    hotspotRef: null,
    working: false,
    lineDeltas: null,
    awake: false,
    text,
    label,
    detail: label,
    pulseToken: null,
  };
}

function renderJoinedPill(input: {
  readonly working: number;
  readonly failed: number;
  readonly chips: ReadonlyArray<ChatDockCompactChipModel>;
}) {
  const workers = courierWorkerLists({
    working: input.working,
    waiting: 0,
    failed: input.failed,
  });
  const hasWorkers = workers.working.length > 0 || workers.failed.length > 0;
  return render(
    <TooltipProvider delayDuration={0}>
      <ChatDockCompactStripProvider
        value={{
          chips: input.chips,
          openSection: null,
          panelId: "dock-panel-1",
          onToggle: vi.fn(),
        }}
      >
        <ChatDockCompactStrip
          leadSegments={
            hasWorkers ? (
              <CourierWorkerSegments
                epicId={EPIC_ID}
                chatId={CHAT_ID}
                workers={workers}
                shownList={null}
                listId="worker-list-1"
              />
            ) : null
          }
          join="composer"
          snapshotLoaded
          onSettled={() => undefined}
        />
      </ChatDockCompactStripProvider>
    </TooltipProvider>,
  );
}

describe("joined chat dock pill", () => {
  afterEach(() => {
    cleanup();
  });

  it("draws worker and section segments inside one pill with their accessible names", () => {
    renderJoinedPill({
      working: 2,
      failed: 1,
      chips: [
        sectionChip("filesChanged", "3", "Changed files. 3 files changed."),
        sectionChip("background", "1", "Background tasks. 1 task running."),
      ],
    });

    const strips = screen.getAllByTestId("chat-dock-compact-strip");
    expect(strips).toHaveLength(1);
    const pill = strips[0];
    expect(pill.getAttribute("data-dock-pill")).toBe("composer");

    const segments = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "button[data-chat-dock-chip]",
      ),
    ];
    expect(segments.map((node) => node.getAttribute("data-testid"))).toEqual([
      "courier-workers-chip",
      "courier-failed-workers-chip",
      "chat-dock-chip-filesChanged",
      "chat-dock-chip-background",
    ]);
    for (const segment of segments) {
      expect(pill.contains(segment)).toBe(true);
      expect(segment.hasAttribute("data-chip-segment")).toBe(true);
    }

    expect(
      screen.getByTestId("courier-workers-chip").getAttribute("aria-label"),
    ).toBe("2 working");
    expect(
      screen
        .getByTestId("courier-failed-workers-chip")
        .getAttribute("aria-label"),
    ).toBe("1 failed");
    expect(
      screen
        .getByTestId("chat-dock-chip-filesChanged")
        .getAttribute("aria-label"),
    ).toBe("Changed files. 3 files changed.");
    expect(
      screen
        .getByTestId("chat-dock-chip-background")
        .getAttribute("aria-label"),
    ).toBe("Background tasks. 1 task running.");
  });

  it("omits worker segments at zero and omits the pill when no segment is shown", () => {
    renderJoinedPill({
      working: 0,
      failed: 0,
      chips: [
        sectionChip("filesChanged", "2", "Changed files. 2 files changed."),
      ],
    });

    const pill = screen.getByTestId("chat-dock-compact-strip");
    expect(screen.queryByTestId("courier-workers-chip")).toBeNull();
    expect(screen.queryByTestId("courier-failed-workers-chip")).toBeNull();
    expect(
      pill.contains(screen.getByTestId("chat-dock-chip-filesChanged")),
    ).toBe(true);
    cleanup();

    renderJoinedPill({ working: 0, failed: 0, chips: [] });
    expect(screen.queryByTestId("chat-dock-compact-strip")).toBeNull();
    cleanup();

    renderJoinedPill({ working: 3, failed: 0, chips: [] });
    const workersOnlyPill = screen.getByTestId("chat-dock-compact-strip");
    const workingChip = screen.getByTestId("courier-workers-chip");
    expect(workersOnlyPill.contains(workingChip)).toBe(true);
    expect(workingChip.getAttribute("aria-label")).toBe("3 working");
    expect(screen.queryByTestId("courier-failed-workers-chip")).toBeNull();
  });
});
