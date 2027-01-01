import {
  StrictMode,
  Suspense,
  startTransition,
  use as usePromise,
  useState,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantRowId,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { ActivityFoldScope } from "@/components/chat/activity-fold-scope";
import { useActivityFold } from "@/components/chat/chat-activity-fold";
import {
  advanceLegendListFrames,
  installLegendListTestClock,
} from "./legend-list-test-environment";

const TURN = "fold-turn";
const GROUP = "fold-group";
const UNSPLIT_ROW = assistantRowId(TURN);
const SPLIT_ROW = assistantSliceRowId(TURN, 0, true);

interface ExitRecord {
  readonly row: HTMLElement;
  released: number;
}

interface RowProps {
  readonly rowId: string;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly suspend?: Promise<void>;
}

interface TileGroupProps {
  readonly tileId: string;
  readonly rowId: string;
  readonly active: boolean;
}

function FoldRow({ rowId, active, collapsed }: Omit<RowProps, "suspend">) {
  const { attach, shown } = useActivityFold(GROUP, active, collapsed);
  return (
    <div data-row-key={rowId} data-message-id={rowId} data-testid="fold-row">
      <div ref={attach} data-testid="fold-group">
        <div data-testid="activity-live-window" />
      </div>
      <output data-testid="fold-shown">{String(shown)}</output>
    </div>
  );
}

function SuspendedFoldRow({ suspend }: { readonly suspend: Promise<void> }) {
  usePromise(suspend);
  return null;
}

function TileGroup({ tileId, rowId, active }: TileGroupProps) {
  const { attach, shown } = useActivityFold(GROUP, active, true);
  return (
    <div data-row-key={rowId} data-message-id={rowId}>
      <div ref={attach} data-testid="fold-group">
        <div data-testid="activity-live-window" />
      </div>
      <output data-testid={`shown-${tileId}`}>{String(shown)}</output>
    </div>
  );
}

interface HarnessProps {
  readonly rowId: string;
  readonly active: boolean;
  readonly collapsed: boolean;
  readonly canFollow?: boolean;
  readonly onExit: (row: HTMLElement) => () => void;
  readonly strict?: boolean;
  readonly suspend?: Promise<void>;
  readonly children?: ReactNode;
}

function Harness({
  rowId,
  active,
  collapsed,
  canFollow = true,
  onExit,
  strict = false,
  suspend,
  children,
}: HarnessProps) {
  const scope = (
    <ActivityFoldScope
      turnId={TURN}
      scroller={() =>
        document.querySelector<HTMLElement>(`[data-scroller="${TURN}"]`)
      }
      canFollow={() => canFollow}
      onExit={onExit}
    >
      <div data-testid="scroller" data-scroller={TURN}>
        <FoldRow
          key={rowId}
          rowId={rowId}
          active={active}
          collapsed={collapsed}
        />
        {suspend ? <SuspendedFoldRow suspend={suspend} /> : null}
        <div data-steered-after={SPLIT_ROW} data-testid="steer-row" />
      </div>
      {children}
    </ActivityFoldScope>
  );
  return strict ? <StrictMode>{scope}</StrictMode> : scope;
}

function setLayoutBoxes(groupTop: () => number): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement): DOMRect {
      if (this.dataset.testid === "scroller")
        return new DOMRect(0, 0, 500, 400);
      if (this.dataset.testid?.startsWith("steer-row"))
        return new DOMRect(0, 180, 300, 30);
      if (this.dataset.testid === "fold-group")
        return new DOMRect(0, groupTop(), 300, 40);
      return new DOMRect(0, 0, 300, 20);
    },
  );
}

function recordExit(exits: ExitRecord[]) {
  return (row: HTMLElement): (() => void) => {
    const record = { row, released: 0 };
    exits.push(record);
    return () => {
      record.released += 1;
    };
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

beforeEach(() => {
  installLegendListTestClock();
});

describe("a steered active group's temporary row carry", () => {
  it("carries only the committed visible split in StrictMode and releases its exit once", async () => {
    setLayoutBoxes(() => 100);
    const exits: ExitRecord[] = [];
    const onExit = recordExit(exits);
    const { rerender } = render(
      <Harness rowId={UNSPLIT_ROW} active collapsed strict onExit={onExit} />,
    );

    rerender(
      <Harness
        rowId={SPLIT_ROW}
        active={false}
        collapsed
        strict
        onExit={onExit}
      />,
    );

    expect(screen.getByTestId("fold-shown").textContent).toBe("true");
    expect(exits).toHaveLength(0);
    await advanceLegendListFrames(2);
    expect(exits).toHaveLength(1);
    expect(screen.getByTestId("fold-shown").textContent).toBe("false");
    expect(exits[0].released).toBe(1);
  });

  it.each([true, false])(
    "uses the last committed visibility (%s) while the split shell is offscreen",
    async (visible) => {
      let top = visible ? 100 : 500;
      setLayoutBoxes(() => top);
      const exits: ExitRecord[] = [];
      const onExit = recordExit(exits);
      const { rerender } = render(
        <Harness rowId={UNSPLIT_ROW} active collapsed onExit={onExit} />,
      );
      top = 500;
      rerender(
        <Harness rowId={SPLIT_ROW} active={false} collapsed onExit={onExit} />,
      );
      expect(screen.getByTestId("fold-shown").textContent).toBe(
        String(visible),
      );
      expect(exits).toHaveLength(0);
      top = 100;
      await advanceLegendListFrames(2);
      expect(exits).toHaveLength(visible ? 1 : 0);
      if (visible) {
        expect(exits[0].row).toBe(screen.getByTestId("steer-row"));
        expect(exits[0].released).toBe(1);
      }
    },
  );

  it("does not carry a row from an abandoned suspended render", async () => {
    setLayoutBoxes(() => 100);
    const exits: ExitRecord[] = [];
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    function Scene() {
      const [split, setSplit] = useState(false);
      const [suspended, setSuspended] = useState(false);
      return (
        <>
          <button
            onClick={() => {
              setSuspended(true);
              startTransition(() => setSplit(true));
            }}
          >
            split
          </button>
          <button onClick={() => setSuspended(false)}>resume</button>
          <button
            onClick={() => {
              setSplit(false);
              setSuspended(false);
            }}
          >
            reset
          </button>
          <Suspense fallback={<div data-testid="suspended">Loading</div>}>
            <Harness
              rowId={split ? SPLIT_ROW : UNSPLIT_ROW}
              active={!split}
              collapsed
              onExit={recordExit(exits)}
              suspend={split && suspended ? pending : undefined}
            />
          </Suspense>
        </>
      );
    }
    render(<Scene />);

    await act(async () => {
      screen.getByRole("button", { name: "split" }).click();
      await Promise.resolve();
    });
    expect(exits).toHaveLength(0);
    expect(screen.getByTestId("fold-row").dataset.rowKey).toBe(UNSPLIT_ROW);
    act(() => screen.getByRole("button", { name: "reset" }).click());
    expect(exits).toHaveLength(0);
    expect(screen.getByTestId("fold-row").dataset.rowKey).toBe(UNSPLIT_ROW);

    await act(async () => {
      screen.getByRole("button", { name: "split" }).click();
      await Promise.resolve();
    });

    await act(async () => {
      resolve();
      await pending;
      screen.getByRole("button", { name: "resume" }).click();
    });
    await advanceLegendListFrames(2);
    expect(exits).toHaveLength(1);
    expect(screen.getByTestId("fold-shown").textContent).toBe("false");
  });

  it("does not reuse a carry after the owning scope remounts", async () => {
    setLayoutBoxes(() => 100);
    const exits: ExitRecord[] = [];
    const { unmount } = render(
      <Harness
        rowId={UNSPLIT_ROW}
        active
        collapsed
        onExit={recordExit(exits)}
      />,
    );
    unmount();
    render(
      <Harness
        rowId={SPLIT_ROW}
        active={false}
        collapsed
        onExit={recordExit(exits)}
      />,
    );

    await advanceLegendListFrames(2);
    expect(exits).toHaveLength(0);
    expect(screen.getByTestId("fold-shown").textContent).toBe("false");
  });

  it("keeps two scrollers' carries independent", async () => {
    setLayoutBoxes(() => 100);
    const first: ExitRecord[] = [];
    const second: ExitRecord[] = [];
    function TwoTiles({ split }: { readonly split: boolean }) {
      return (
        <>
          {[
            {
              turnId: TURN,
              tileId: "tile-0",
              exits: first,
              placeSteerBefore: false,
            },
            {
              turnId: TURN,
              tileId: "tile-1",
              exits: second,
              placeSteerBefore: true,
            },
          ].map((tile) => {
            const { turnId: tileTurn, tileId, exits, placeSteerBefore } = tile;
            const rowId = split
              ? assistantSliceRowId(tileTurn, 0, true)
              : assistantRowId(tileTurn);
            const steer = (
              <div
                data-steered-after={assistantSliceRowId(tileTurn, 0, true)}
                data-testid={`steer-row-${tileTurn}`}
              />
            );
            return (
              <ActivityFoldScope
                key={tileId}
                turnId={tileTurn}
                scroller={() =>
                  document.querySelector<HTMLElement>(
                    `[data-scroller="${tileId}"]`,
                  )
                }
                canFollow={() => true}
                onExit={recordExit(exits)}
              >
                <div data-testid="scroller" data-scroller={tileId}>
                  {placeSteerBefore ? steer : null}
                  <TileGroup
                    key={rowId}
                    tileId={tileId}
                    rowId={rowId}
                    active={!split}
                  />
                  {!placeSteerBefore ? steer : null}
                </div>
              </ActivityFoldScope>
            );
          })}
        </>
      );
    }
    const { rerender } = render(<TwoTiles split={false} />);
    rerender(<TwoTiles split />);
    await advanceLegendListFrames(2);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(
      first[0].row.closest("[data-scroller]")?.getAttribute("data-scroller"),
    ).toBe("tile-0");
    expect(
      second[0].row.closest("[data-scroller]")?.getAttribute("data-scroller"),
    ).toBe("tile-1");
  });

  it("does not open a carry after manual scrolling or Find navigation takes ownership", () => {
    setLayoutBoxes(() => 100);
    const exits: ExitRecord[] = [];
    const { rerender } = render(
      <Harness
        rowId={UNSPLIT_ROW}
        active
        collapsed
        onExit={recordExit(exits)}
      />,
    );
    rerender(
      <Harness
        rowId={SPLIT_ROW}
        active={false}
        collapsed
        canFollow={false}
        onExit={recordExit(exits)}
      />,
    );
    expect(exits).toHaveLength(0);
    expect(screen.getByTestId("fold-shown").textContent).toBe("false");
  });

  it("finishes immediately when reduced motion leaves no exit animation", async () => {
    setLayoutBoxes(() => 100);
    const exits: ExitRecord[] = [];
    const { rerender } = render(
      <Harness
        rowId={UNSPLIT_ROW}
        active
        collapsed
        onExit={recordExit(exits)}
      />,
    );
    rerender(
      <Harness
        rowId={SPLIT_ROW}
        active={false}
        collapsed
        onExit={recordExit(exits)}
      />,
    );
    await advanceLegendListFrames(2);
    expect(exits).toHaveLength(1);
    expect(exits[0].released).toBe(1);
  });
});
