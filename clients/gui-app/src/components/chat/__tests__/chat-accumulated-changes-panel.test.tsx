import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccumulatedChangeRow } from "@/lib/chat/accumulated-change-rows";
import { ChatAccumulatedChangesPanel } from "@/components/chat/chat-accumulated-changes-panel";
import { ChatDockCompactStripProvider } from "@/components/chat/chat-dock-compact-strip";
import type { ChatDockSection } from "@/lib/chat/chat-dock-sections";
import {
  ChatDiffTargetContext,
  type ChatSnapshotDiffOpener,
} from "@/components/chat/chat-diff-target";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import { TooltipProvider } from "@/components/ui/tooltip";
import {
  disposeArtifactEpicSessions,
  PAGE_PROJECTION,
  withArtifactEpicSession,
} from "@/components/chat/segments/__tests__/artifact-epic-session";
import {
  CHAT_ARTIFACT_DND_TYPE,
  DIFF_TILE_DND_TYPE,
  type EpicCanvasDiffTileDragData,
  type EpicCanvasDragSourceData,
} from "@/components/epic-canvas/dnd/dnd";
import { makeSnapshotCumulativeBundleDiffTile } from "@/lib/chat/snapshot-diff-tile";
import { dragWithMouse } from "@/components/epic-canvas/dnd/__tests__/drag-gesture-test-support";
import { DragSurface } from "@/components/epic-canvas/dnd/__tests__/drag-surface-test-support";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import {
  expectFocusRingInset,
  expectScrollableDialogLayout,
} from "@/components/ui/__tests__/dialog-scroll-layout-assertions";

/**
 * The header's summary, read as text off its own marker.
 *
 * `getByText("2 files changed")` no longer finds it: the count is a
 * `<RollingNumber>` beside static words, and Testing Library's matcher joins
 * only an element's DIRECT text nodes. The sentence the user reads is
 * unchanged, which is what `textContent` sees - so this stays an assertion
 * about the rendered words rather than being weakened to a count prop.
 */
function summary(): HTMLElement {
  return screen.getByTestId("accumulated-changes-summary");
}

/**
 * One side of the header's `+N −N` total, read the same way and for the same
 * reason: the sign is static text beside a rolling number, so the tone span
 * that used to read `+5` now has only the `+` as a direct text node.
 */
function headerDelta(marker: string): string {
  const header = summary().parentElement;
  if (header === null) throw new Error("no accumulated-changes header");
  return header.querySelector(`[${marker}]`)?.textContent ?? "";
}

describe("<ChatAccumulatedChangesPanel />", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("opens a cumulative bundle tile from Review all", () => {
    const reviewAll = vi.fn();
    const cumulativeBundle = vi.fn(() => ({
      onClick: reviewAll,
      dragData: null,
    }));

    renderPanel({
      changes: [
        fileChange("/repo/src/app.ts"),
        fileChange("/repo/src/other.ts"),
      ],
      activeTurnStatus: null,
      opener: {
        segment: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulative: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle,
      },
    });

    fireEvent.click(screen.getByRole("button", { name: "Review all changes" }));

    expect(cumulativeBundle).toHaveBeenCalledWith([
      "/repo/src/app.ts",
      "/repo/src/other.ts",
    ]);
    expect(reviewAll).toHaveBeenCalledTimes(1);
  });

  it("opens an active-turn row through the SEGMENT tile, not the cumulative one", () => {
    // The active turn's own row is the client's view of a file no host version
    // names yet: `digest: null`, and absent from both host arrays. Cumulative
    // resolution addresses a file by digest or by the inline change array, so
    // it can resolve neither - the tile it opened could only ever say
    // source-unavailable. The edit's `file_change` blocks ARE hydrated (the row
    // is on screen because they are), so it opens on those instead.
    const segment = vi.fn(() => ({
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      dragData: null,
    }));
    const cumulative = vi.fn(() => ({
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      dragData: null,
    }));

    renderPanel({
      changes: [liveChange("/repo/src/streaming.ts")],
      activeTurnStatus: "running",
      opener: {
        segment,
        cumulative,
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      },
    });
    fireEvent.click(summary());

    expect(segment).toHaveBeenCalledWith({
      filePath: "/repo/src/streaming.ts",
      sourceBlockIds: ["block-1"],
      beforeHash: "a".repeat(64),
      afterHash: "b".repeat(64),
    });
    expect(cumulative).not.toHaveBeenCalled();
  });

  it("opens a host row through the cumulative tile", () => {
    // The other side of the same branch: a row a host version names resolves
    // through the cumulative surface, which is the only one that can show the
    // whole-chat before→after the panel is about.
    const segment = vi.fn(() => ({
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      dragData: null,
    }));
    const cumulative = vi.fn(() => ({
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      dragData: null,
    }));

    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: {
        segment,
        cumulative,
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      },
    });
    fireEvent.click(summary());

    expect(cumulative).toHaveBeenCalledWith("/repo/src/app.ts");
    expect(segment).not.toHaveBeenCalled();
  });

  it("hides Review all when no diff target is available", () => {
    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: null,
    });

    expect(
      screen.queryByRole("button", { name: "Review all changes" }),
    ).toBeNull();
  });

  it("hides Review all while a turn is in progress", () => {
    const cumulativeBundle = vi.fn(() => ({
      onClick: vi.fn(),
      dragData: null,
    }));

    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: "running",
      opener: {
        segment: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulative: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle,
      },
    });

    expect(
      screen.queryByRole("button", { name: "Review all changes" }),
    ).toBeNull();
    expect(cumulativeBundle).not.toHaveBeenCalled();
  });

  it("shows an active-turn row's live magnitude in the header total", () => {
    // A file the running turn created has no host version yet, so its row is
    // the client's own and its counts are the per-edit magnitudes summed across
    // the turn. The header must show those rather than nothing.
    renderPanel({
      changes: [
        streamingChange("/repo/src/app.ts", { additions: 5, deletions: 2 }),
      ],
      activeTurnStatus: "running",
      opener: null,
    });

    expect(headerDelta("data-diff-additions")).toBe("+5");
    expect(headerDelta("data-diff-deletions")).toBe("−2");
  });

  it("omits an uncountable row from the header total rather than adding zero", () => {
    // `counts: null` is "no diff to count" (`diffSource: "none"`), which is a
    // different statement from `{0, 0}`. It must not drag the total to nothing
    // when a countable row is sitting beside it.
    renderPanel({
      changes: [
        fileChange("/repo/src/app.ts"),
        {
          ...fileChange("/repo/NOTES"),
          diffSource: "none",
          counts: null,
          hasContents: false,
        },
      ],
      activeTurnStatus: null,
      opener: null,
    });

    expect(summary().textContent).toBe("2 files changed");
    expect(headerDelta("data-diff-additions")).toBe("+1");
    expect(headerDelta("data-diff-deletions")).toBe("−1");
  });

  // The header carries TOTALS that move several times while a turn writes, and
  // it is one line, so a roll there is the whole of what a roll is for. The
  // per-file rows below it are the other half of that decision and print
  // plain text (`FileChangeHeader`, or `DiffLineDeltas` with `rolling={false}`
  // on an artifact row): a turn touching twelve files would roll twelve rows
  // at once, which is the same failure this repo already recorded and fixed
  // for the chip's attention ring.
  //
  // jsdom cannot see the roll itself - the number renders as plain text
  // wherever it cannot animate - so what is read here is the structure only
  // the rolling call site produces: a number inside an element of its own
  // rather than a bare text node beside the word. The digits actually
  // travelling is the browser driver's claim.
  it("rolls the header's count and its totals", () => {
    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: null,
    });

    expect(summary().textContent).toBe("1 file changed");
    expect(summary().childElementCount).toBe(1);
    const header = summary().parentElement;
    const additions = header?.querySelector("[data-diff-additions]");
    expect(additions?.childElementCount).toBe(1);
    expect(additions?.textContent).toBe("+1");
  });
});

/**
 * On the windowed line the summaries arrive as chunks while the snapshot states
 * the total up front, so the list is a PREFIX until they all land. "Undo all"
 * reverts the host's whole set regardless, so neither the header nor the
 * artifact opt-out may be counted off the rows on screen.
 */
describe("<ChatAccumulatedChangesPanel /> partial summary set", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("counts the host's whole set in the header, not the rows delivered", () => {
    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: null,
      undeliveredChangeCount: 6,
    });

    expect(summary().textContent).toBe("7 files changed");
  });

  it("renders while the count is known and no summary has arrived", () => {
    // The panel hides itself on an empty set. It must not do that when the
    // snapshot has already said there are files - it would flash out and back.
    renderPanel({
      changes: [],
      activeTurnStatus: null,
      opener: null,
      undeliveredChangeCount: 4,
    });

    expect(screen.getByTestId("accumulated-changes-panel")).not.toBeNull();
    expect(summary().textContent).toBe("4 files changed");
  });

  it("withholds Review all on an OVERSHOOT, which the undelivered count reads as 0", () => {
    // The case `undeliveredChangeCount` structurally cannot report. A revert
    // lowers the host's authoritative total while the client still holds the
    // previous summary array - the replacement index-0 chunk was dropped - so
    // the delivered set is LONGER than the count and the clamp turns that into
    // `0`. Read as "complete", this action captures reverted, stale paths into
    // a durable bundle during the watchdog recovery window.
    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: {
        segment: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulative: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      },
      undeliveredChangeCount: 0,
      accumulatedSetComplete: false,
    });

    expect(screen.queryByTestId("accumulated-review-all")).toBeNull();
  });

  it("offers Review all once the set agrees with the host's count", () => {
    // The bound: the gate must not be permanently closed by the new predicate.
    renderPanel({
      changes: [fileChange("/repo/src/app.ts")],
      activeTurnStatus: null,
      opener: {
        segment: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulative: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        text: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        hash: () => ({
          onClick: vi.fn(),
          onDoubleClick: vi.fn(),
          dragData: null,
        }),
        cumulativeBundle: () => ({ onClick: vi.fn(), dragData: null }),
      },
      undeliveredChangeCount: 0,
      accumulatedSetComplete: true,
    });

    expect(screen.queryByTestId("accumulated-review-all")).not.toBeNull();
  });

  it("does not claim nothing is revertible while the host holds undelivered files", async () => {
    // The panel mounts on the COUNT, so it can render with an empty delivered
    // prefix. `hasUndoable` read only the delivered rows, so in that state the
    // button was disabled under "Nothing here can be reverted." while "Undo
    // all" would in fact revert every file the host holds - and the artifact
    // opt-out beside it was already treating the same non-zero value as "the
    // set is a prefix". Two controls, one state, opposite claims.
    renderPanel({
      changes: [],
      activeTurnStatus: null,
      opener: null,
      undeliveredChangeCount: 4,
    });

    // The control stays DISABLED - no delivered row is undoable, and the
    // undelivered count is not evidence that any of them will be: it includes
    // denied and binary changes too. What must not survive is the CLAIM.
    expect(await undoAllTooltipText()).toBe(
      "Still loading the full list of changes.",
    );
  });

  it("makes the stronger claim only once the set has settled", async () => {
    renderPanel({
      changes: [{ ...fileChange("/repo/src/app.ts"), undoable: false }],
      activeTurnStatus: null,
      opener: null,
      undeliveredChangeCount: 0,
    });

    expect(await undoAllTooltipText()).toBe("Nothing here can be reverted.");
  });

  it("drops the artifact count from Undo all while the set is a prefix", () => {
    renderPanel({
      changes: [
        {
          ...fileChange("/repo/artifacts/a/index.md"),
          artifact: { artifactId: "a1", kind: "spec", title: "Spec" },
        },
      ],
      activeTurnStatus: null,
      opener: null,
      undeliveredChangeCount: 3,
    });

    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    const dialog = screen.getByTestId("undo-all-dialog");
    const body = expectScrollableDialogLayout(dialog);
    expectFocusRingInset(body, ["-m-1", "px-6", "pt-1", "pb-6"]);
    // The opt-out still appears - it defaults to CHECKED, so hiding it would
    // revert artifacts with nothing having offered the choice - but without a
    // number, which would be counted off one row out of four.
    expect(screen.getByTestId("revert-artifacts-checkbox")).not.toBeNull();
    expect(dialog.textContent).not.toMatch(/also revert \d+ artifact/i);
  });

  describe("with three files of one canvas", () => {
    const canvasPaths = [
      "/repo/artifacts/board/canvas.json",
      "/repo/artifacts/board/notes.md",
      "/repo/artifacts/board/assets/logo.svg",
    ];
    const canvasChanges = canvasPaths.map((filePath, index) => ({
      ...fileChange(filePath),
      artifact: { artifactId: "c1", kind: "canvas", title: "Board" },
      counts: { additions: index + 1, deletions: 1 },
    })) satisfies ReadonlyArray<AccumulatedChangeRow>;

    function renderCanvasPanel(accumulatedSetComplete: boolean) {
      const restore = {
        ...baseRestore(canvasChanges, null),
        accumulatedSetComplete,
      };
      render(
        <TooltipProvider delayDuration={0}>
          <ChatDiffTargetContext.Provider value={null}>
            <ChatAccumulatedChangesPanel
              restore={restore}
              separated={false}
              scrollRegionMaxHeightClass="max-h-96"
            />
          </ChatDiffTargetContext.Provider>
        </TooltipProvider>,
      );
      fireEvent.click(summary());
      return restore;
    }

    it("shows one row with the summed counts that expands to its files", () => {
      renderCanvasPanel(true);

      const toggle = screen.getByRole("button", { name: "Show changed files" });
      expect(screen.getByText("3 files")).not.toBeNull();
      expect(screen.getByText("Board")).not.toBeNull();
      expect(toggle.parentElement?.textContent).toBe(
        "Updated·Board3 files+6−3",
      );
      expect(
        screen.queryAllByRole("button", { name: /^Undo changes to \// }),
      ).toHaveLength(0);

      fireEvent.click(toggle);

      expect(
        screen.getByRole("button", { name: "Hide changed files" }),
      ).not.toBeNull();
      for (const filePath of canvasPaths) {
        expect(
          screen.getByRole("button", { name: `Undo changes to ${filePath}` }),
        ).not.toBeNull();
      }
    });

    it("reverts every file of the artifact from its own Undo", () => {
      const restore = renderCanvasPanel(true);

      fireEvent.click(
        screen.getByRole("button", { name: "Undo changes to Board" }),
      );

      expect(restore.revertFileChanges).toHaveBeenCalledTimes(1);
      expect(restore.revertFileChanges).toHaveBeenCalledWith(
        null,
        canvasPaths,
        true,
      );
    });

    it("disables the artifact's Undo, not a file's, while the list is still loading", () => {
      renderCanvasPanel(false);

      fireEvent.click(
        screen.getByRole("button", { name: "Show changed files" }),
      );

      expect(
        screen
          .getByRole("button", { name: "Undo changes to Board" })
          .hasAttribute("disabled"),
      ).toBe(true);
      expect(
        screen
          .getByRole("button", {
            name: `Undo changes to ${canvasPaths[0]}`,
          })
          .hasAttribute("disabled"),
      ).toBe(false);
    });

    it("counts the artifact once in the Undo all opt-out", () => {
      renderCanvasPanel(true);

      fireEvent.click(screen.getByRole("button", { name: "Undo all changes" }));

      expect(screen.getByTestId("undo-all-dialog").textContent).toContain(
        "Also revert 1 artifact",
      );
    });
  });
});

// Layout ▸ Composer folding (L-142): while this section's pill is the open
// one the panel is ATTACHED - no collapsible header, rows on screen, and its
// header actions portalled to the pill row. Outside a strip provider (every
// existing mount) the panel keeps its ordinary collapsed-by-default row.
describe("<ChatAccumulatedChangesPanel /> attached to the open pill", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  function renderAttached(openSection: ChatDockSection | null) {
    return render(
      <TooltipProvider delayDuration={0}>
        <ChatDiffTargetContext.Provider value={null}>
          <ChatDockCompactStripProvider
            value={{
              chips: [],
              openSection,
              panelId: "dock-panel-1",
              onToggle: vi.fn(),
            }}
          >
            <ChatAccumulatedChangesPanel
              restore={baseRestore([fileChange("/repo/src/app.ts")], null)}
              separated={false}
              scrollRegionMaxHeightClass="max-h-96"
            />
          </ChatDockCompactStripProvider>
        </ChatDiffTargetContext.Provider>
      </TooltipProvider>,
    );
  }

  it("shows its rows with no collapsible header when its pill is open", () => {
    renderAttached("filesChanged");

    expect(
      screen.getByRole("button", {
        name: "Undo changes to /repo/src/app.ts",
      }),
    ).not.toBeNull();
    // The pill IS the header: no trigger, no chevron, nothing to collapse.
    expect(screen.queryByTestId("accumulated-changes-panel")).toBeNull();
    expect(screen.getByTestId("chat-dock-attached-panel")).not.toBeNull();
  });

  it("draws its ordinary collapsed row when another section's pill is open", () => {
    renderAttached("background");

    expect(screen.getByTestId("accumulated-changes-panel")).not.toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Undo changes to /repo/src/app.ts",
      }),
    ).toBeNull();
  });

  it("stays collapsed with no strip provider", () => {
    render(
      <TooltipProvider delayDuration={0}>
        <ChatDiffTargetContext.Provider value={null}>
          <ChatAccumulatedChangesPanel
            restore={baseRestore([fileChange("/repo/src/app.ts")], null)}
            separated={false}
            scrollRegionMaxHeightClass="max-h-96"
          />
        </ChatDiffTargetContext.Provider>
      </TooltipProvider>,
    );

    expect(
      screen.queryByRole("button", {
        name: "Undo changes to /repo/src/app.ts",
      }),
    ).toBeNull();
  });
});

describe("<ChatAccumulatedChangesPanel /> dragging an artifact's title", () => {
  afterEach(() => {
    cleanup();
    disposeArtifactEpicSessions();
  });

  it.each([
    {
      outcome: "drags the artifact from a task's view tab",
      viewTabId: "view-1",
      carried: [
        [
          {
            kind: CHAT_ARTIFACT_DND_TYPE,
            epicId: "epic-1",
            viewTabId: "view-1",
            artifact: {
              id: "page-1",
              type: "html",
              name: "Checkout",
              hostId: "host-1",
            },
          },
        ],
      ],
      cursor: "cursor-grab",
    },
    {
      outcome: "does not drag with no owning view tab",
      viewTabId: null,
      carried: [],
      cursor: "cursor-pointer",
    },
  ])("$outcome", ({ viewTabId, carried, cursor }) => {
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    const page: AccumulatedChangeRow = {
      ...fileChange("/repo/artifacts/checkout.html"),
      artifact: { artifactId: "page-1", kind: "html", title: "Checkout" },
    };
    render(
      <DragSurface onDrag={onDrag}>
        <EpicViewTabContext value={viewTabId}>
          {withArtifactEpicSession(
            [{ ...PAGE_PROJECTION, layout: "file" }],
            <TooltipProvider delayDuration={0}>
              <ChatDiffTargetContext.Provider value={null}>
                <ChatAccumulatedChangesPanel
                  restore={baseRestore([page], null)}
                  separated={false}
                  scrollRegionMaxHeightClass="max-h-96"
                />
              </ChatDiffTargetContext.Provider>
            </TooltipProvider>,
          )}
        </EpicViewTabContext>
      </DragSurface>,
    );
    fireEvent.click(summary());
    const title = screen.getByRole("button", { name: "Checkout" });
    expect(title.classList).toContain(cursor);

    dragWithMouse(title, document.body);

    expect(onDrag.mock.calls).toEqual(carried);
  });
});

describe("<ChatAccumulatedChangesPanel /> dragging Review all", () => {
  afterEach(cleanup);

  const REVIEW_ALL_DRAG: EpicCanvasDiffTileDragData = {
    kind: DIFF_TILE_DND_TYPE,
    epicId: "epic-1",
    viewTabId: "view-1",
    tile: makeSnapshotCumulativeBundleDiffTile({
      hostId: "host-1",
      chatId: "chat-1",
      filePaths: ["/repo/src/app.ts"],
    }),
  };

  function renderReviewAll(dragData: EpicCanvasDiffTileDragData | null) {
    const onClick = vi.fn();
    const onDrag = vi.fn<(source: EpicCanvasDragSourceData | null) => void>();
    const row = () => ({
      onClick: vi.fn(),
      onDoubleClick: vi.fn(),
      dragData: null,
    });
    render(
      <DragSurface onDrag={onDrag}>
        {panelTree({
          changes: [fileChange("/repo/src/app.ts")],
          activeTurnStatus: null,
          opener: {
            segment: row,
            cumulative: row,
            hash: row,
            text: row,
            cumulativeBundle: () => ({ onClick, dragData }),
          },
        })}
      </DragSurface>,
    );
    const button = screen.getByRole("button", { name: "Review all changes" });
    return { onClick, onDrag, button };
  }

  it("drags the tile its click opens, without opening it", () => {
    const { onClick, onDrag, button } = renderReviewAll(REVIEW_ALL_DRAG);
    expect(button.classList).toContain("cursor-grab");

    dragWithMouse(button, button);

    expect(onDrag.mock.calls).toEqual([[REVIEW_ALL_DRAG]]);
    expect(onClick).not.toHaveBeenCalled();
  });

  it("opens on Enter and Space instead of starting a drag", async () => {
    const user = userEvent.setup();
    const { onClick, onDrag, button } = renderReviewAll(REVIEW_ALL_DRAG);
    act(() => button.focus());

    await user.keyboard("[Enter]");
    await user.keyboard("[Space]");

    expect(onClick).toHaveBeenCalledTimes(2);
    expect(onDrag).not.toHaveBeenCalled();
  });

  it("neither drags nor shows a grab cursor with no drag payload", () => {
    const { onDrag, button } = renderReviewAll(null);

    dragWithMouse(button, document.body);

    expect(onDrag).not.toHaveBeenCalled();
    expect(button.classList).not.toContain("cursor-grab");
  });
});

/**
 * The Undo-all tooltip's text.
 *
 * Radix mounts tooltip content only while open, so the label cannot be read
 * from the resting DOM - the trigger has to be focused first. The harness
 * already provides `delayDuration={0}`, so no timers are involved.
 */
async function undoAllTooltipText(): Promise<string> {
  fireEvent.focus(screen.getByTestId("accumulated-undo-all"));
  const tip = await screen.findByRole("tooltip");
  return tip.textContent;
}

interface PanelInput {
  readonly changes: ReadonlyArray<AccumulatedChangeRow>;
  readonly activeTurnStatus: ChatRestoreContextValue["activeTurnStatus"];
  readonly opener: ChatSnapshotDiffOpener | null;
  readonly undeliveredChangeCount?: number;
  readonly accumulatedSetComplete?: boolean;
}

function renderPanel(input: PanelInput) {
  return render(panelTree(input));
}

function panelTree(input: PanelInput) {
  return (
    <TooltipProvider delayDuration={0}>
      <ChatDiffTargetContext.Provider value={input.opener}>
        <ChatAccumulatedChangesPanel
          restore={{
            ...baseRestore(input.changes, input.activeTurnStatus),
            undeliveredChangeCount: input.undeliveredChangeCount ?? 0,
            // Mirrors the real relationship for the ordinary case - a prefix is
            // incomplete - while letting a test drive the OVERSHOOT, where the
            // count clamps to 0 and only this flag can tell the difference.
            accumulatedSetComplete:
              input.accumulatedSetComplete ??
              (input.undeliveredChangeCount ?? 0) === 0,
          }}
          separated={false}
          scrollRegionMaxHeightClass="max-h-96"
        />
      </ChatDiffTargetContext.Provider>
    </TooltipProvider>
  );
}

function baseRestore(
  changes: ReadonlyArray<AccumulatedChangeRow>,
  activeTurnStatus: ChatRestoreContextValue["activeTurnStatus"],
): ChatRestoreContextValue {
  return {
    accessRole: "owner",
    activeHostId: "host-1",
    activeTurnStatus,
    accumulatedSetComplete: true,
    localSnapshotsClearedAt: null,
    restore: null,
    restoreActionPending: false,
    restoreCheckpoint: vi.fn().mockReturnValue(null),
    accumulatedFileChanges: changes,
    undeliveredChangeCount: 0,
    revertFileChanges: vi.fn().mockReturnValue(null),
  };
}

function fileChange(filePath: string): AccumulatedChangeRow {
  return {
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    reason: "snapshot",
    undoable: true,
    artifact: null,
    counts: { additions: 1, deletions: 1 },
    hasContents: true,
    // A host row on the pre-windowed line: its contents rode the snapshot, so
    // there is no version to quote and nothing to fetch.
    digest: null,
    liveDiff: null,
  };
}

/**
 * The client's own row for a file the ACTIVE turn is writing - what
 * `activeTurnRow` produces. No host version names it, so it carries the
 * block-addressed `liveDiff` its segment tile opens on.
 */
function liveChange(filePath: string): AccumulatedChangeRow {
  return {
    ...fileChange(filePath),
    liveDiff: {
      sourceBlockIds: ["block-1"],
      beforeHash: "a".repeat(64),
      afterHash: "b".repeat(64),
    },
  };
}

function streamingChange(
  filePath: string,
  counts: AccumulatedChangeRow["counts"],
): AccumulatedChangeRow {
  return {
    filePath,
    operation: "edit",
    diffSource: "snapshot",
    reason: "snapshot",
    undoable: true,
    artifact: null,
    counts,
    hasContents: true,
    digest: null,
    liveDiff: null,
  };
}

describe("checking for later edits before Undo", () => {
  afterEach(cleanup);
  const changed = { changes: [{ filePath: "notes/a.md", artifact: null }] };
  const clear = { changes: [] };
  function checkedPanel(
    previewUndo: NonNullable<ChatRestoreContextValue["previewUndo"]>,
  ) {
    const restore = baseRestore(
      [fileChange("notes/a.md"), fileChange("notes/b.md")],
      null,
    );
    render(
      <TooltipProvider delayDuration={0}>
        <ChatAccumulatedChangesPanel
          restore={{ ...restore, previewUndo }}
          separated={false}
        />
      </TooltipProvider>,
    );
    return restore.revertFileChanges;
  }

  it("renews the question for a newly affected file, then submits everything once", async () => {
    const next = {
      changes: [
        { filePath: "notes/a.md", artifact: null },
        { filePath: "notes/b.md", artifact: null },
      ],
    };
    const preview = vi
      .fn()
      .mockResolvedValueOnce(changed)
      .mockResolvedValue(next);
    const undo = checkedPanel(preview);
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    await screen.findByText("1 file changed after the agent’s last edit.");
    const confirm = screen.getByTestId("undo-all-confirm");
    await act(async () => {
      fireEvent.click(confirm);
      await Promise.resolve();
    });
    expect(
      screen.getByText("2 files changed after the agent’s last edit."),
    ).toBeDefined();
    expect(screen.getByText("These later changes will be lost.")).toBeDefined();
    expect(undo).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.click(confirm);
      await Promise.resolve();
    });
    expect(undo).toHaveBeenCalledExactlyOnceWith(null, null, true);
  });

  it("does not submit after another restore closes the gate during confirmation", async () => {
    const check = Promise.withResolvers<typeof changed>();
    const previewUndo = vi
      .fn()
      .mockResolvedValueOnce(changed)
      .mockReturnValue(check.promise);
    const restore = baseRestore([fileChange("notes/a.md")], null);
    const panel = (blocked: boolean) => (
      <TooltipProvider delayDuration={0}>
        <ChatAccumulatedChangesPanel
          restore={{ ...restore, previewUndo, restoreActionPending: blocked }}
          separated={false}
        />
      </TooltipProvider>
    );
    const view = render(panel(false));
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    await screen.findByText("1 file changed after the agent’s last edit.");
    fireEvent.click(screen.getByTestId("undo-all-confirm"));
    expect(screen.getByTestId("undo-confirm-spinner")).toBeDefined();
    view.rerender(panel(true));
    await act(async () => {
      check.resolve(changed);
      await check.promise;
    });
    expect(restore.revertFileChanges).not.toHaveBeenCalled();
  });

  it("does not submit when Cancel wins a pending comparison", async () => {
    const check = Promise.withResolvers<typeof changed>();
    const undo = checkedPanel(
      vi.fn().mockResolvedValueOnce(changed).mockReturnValue(check.promise),
    );
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    await screen.findByText("1 file changed after the agent’s last edit.");
    fireEvent.click(screen.getByTestId("undo-all-confirm"));
    fireEvent.click(screen.getByTestId("undo-all-cancel"));
    await act(async () => {
      check.resolve(changed);
      await check.promise;
    });
    expect(undo).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "asks only when the selected file changed (%s)",
    async (differs) => {
      const preview = vi.fn().mockResolvedValue(differs ? changed : clear);
      const undo = checkedPanel(preview);
      fireEvent.click(screen.getByTestId("accumulated-changes-summary"));
      await act(async () => {
        fireEvent.click(
          screen.getByRole("button", { name: "Undo changes to notes/a.md" }),
        );
        await Promise.resolve();
      });
      if (differs) {
        expect(undo).not.toHaveBeenCalled();
        await act(async () => {
          fireEvent.click(screen.getByTestId("undo-all-confirm"));
          await Promise.resolve();
        });
      }
      expect(preview).toHaveBeenCalledTimes(differs ? 2 : 1);
      expect(undo).toHaveBeenCalledExactlyOnceWith(null, ["notes/a.md"], true);
    },
  );

  it("does not ask again for the same file while a watcher changes it", async () => {
    const undo = checkedPanel(
      vi
        .fn()
        .mockResolvedValueOnce(changed)
        .mockResolvedValue({
          changes: changed.changes.map((change) => ({ ...change })),
        }),
    );
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    await screen.findByText("1 file changed after the agent’s last edit.");
    await act(async () => {
      await Promise.resolve();
      fireEvent.click(screen.getByTestId("undo-all-confirm"));
    });
    expect(undo).toHaveBeenCalledExactlyOnceWith(null, null, true);
  });

  it("allows Undo all when both reads fail", async () => {
    const undo = checkedPanel(vi.fn().mockRejectedValue(new Error("offline")));
    await act(async () => {
      await Promise.resolve();
      fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    });
    await act(async () => {
      await Promise.resolve();
      fireEvent.click(screen.getByTestId("undo-all-confirm"));
    });
    expect(undo).toHaveBeenCalledExactlyOnceWith(null, null, true);
  });

  it("marks the selected file pending and keeps its request when a second row is pressed", async () => {
    const check = Promise.withResolvers<typeof clear>();
    const undo = checkedPanel(vi.fn().mockReturnValue(check.promise));
    fireEvent.click(summary());
    fireEvent.click(
      screen.getByRole("button", { name: "Undo changes to notes/a.md" }),
    );
    expect(screen.getAllByTestId("undo-row-spinner")).toHaveLength(1);
    fireEvent.click(
      screen.getByRole("button", { name: "Undo changes to notes/b.md" }),
    );
    await act(async () => {
      await Promise.resolve();
      check.reject(new Error("timeout"));
    });
    expect(screen.queryByTestId("undo-row-spinner")).toBeNull();
    expect(undo).toHaveBeenCalledExactlyOnceWith(null, ["notes/a.md"], true);
  });

  it("uses the current task page title in place of an internal file path", async () => {
    const path = "/artifacts/page/index.md";
    const previewUndo = vi.fn().mockResolvedValue({
      changes: [
        {
          filePath: path,
          artifact: {
            artifactId: "page-1",
            kind: "html",
            title: "Old title",
          },
        },
      ],
    });
    const restore = baseRestore([fileChange(path)], null);
    render(
      withArtifactEpicSession(
        [PAGE_PROJECTION],
        <TooltipProvider delayDuration={0}>
          <ChatAccumulatedChangesPanel
            restore={{ ...restore, previewUndo }}
            separated={false}
          />
        </TooltipProvider>,
      ),
    );
    fireEvent.click(screen.getByTestId("accumulated-undo-all"));
    const list = await screen.findByRole("list", {
      name: "Files with later changes",
    });
    expect(list.textContent).toBe("Checkout");
    disposeArtifactEpicSessions();
  });
});
