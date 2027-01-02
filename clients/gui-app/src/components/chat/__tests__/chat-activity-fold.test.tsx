import {
  StrictMode,
  Suspense,
  startTransition,
  use as usePromise,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  assistantRowId,
  assistantSliceRowId,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { useLiveActivityWindowMounted } from "../segments/live-activity-window-mount";
import { FoldClock, driveWindowClose } from "../activity-fold-motion";
import { ActivityFoldScope } from "@/components/chat/activity-fold-scope";
import {
  useActivityFold,
  type Scope,
} from "@/components/chat/chat-activity-fold";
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
        <div data-testid="activity-live-window" data-shown={String(shown)} />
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
        <div data-testid="activity-live-window" data-shown={String(shown)} />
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
  readonly onExit: Scope["onExit"];
  readonly turnId?: string | null;
  readonly holdArrival?: Scope["holdArrival"];
  readonly strict?: boolean;
  readonly suspend?: Promise<void>;
  readonly children?: ReactNode;
}

function Harness({
  rowId,
  active,
  collapsed,
  canFollow = true,
  turnId = TURN,
  holdArrival,
  onExit,
  strict = false,
  suspend,
  children,
}: HarnessProps) {
  const scope = (
    <ActivityFoldScope
      turnId={turnId}
      holdArrival={holdArrival}
      scroller={() =>
        document.querySelector<HTMLElement>(`[data-scroller="${TURN}"]`)
      }
      canFollow={() => canFollow}
      canWait={() => canFollow}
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

describe("steered motion time", () => {
  it.each([30, 60, 120])("keeps the 300 ms duration at %i Hz", (hz) => {
    const clock = new FoldClock();
    for (let i = 0; i <= hz * 0.3; i++) {
      const now = (i * 1000) / hz;
      expect(clock.tick(now, true)).toBeCloseTo(now);
      expect(clock.tick(now, true)).toBeCloseTo(now);
    }
  });

  it("discards a stall and never charges synchronous or suspended frames", () => {
    const clock = new FoldClock();
    expect(clock.tick(10, true)).toBe(0);
    expect(clock.tick(235, true)).toBeCloseTo(33.4);
    expect(clock.tick(undefined, true)).toBeCloseTo(33.4);
    expect(clock.tick(251, true)).toBeCloseTo(49.4);
    clock.suspend();
    expect(clock.tick(900, true)).toBeCloseTo(49.4);
    expect(clock.tick(916, true)).toBeCloseTo(65.4);
  });

  it.each(["reader", "replacement", "placement", "cancel"])(
    "finishes once after the pending placement ends by %s",
    async (reason) => {
      const controller = new AbortController();
      const finish = vi.fn();
      const { promise, resolve, reject } = Promise.withResolvers<void>();
      const transition = {
        transitionProperty: "grid-template-rows",
        effect: { getComputedTiming: () => ({ endTime: 300 }) },
        pause: vi.fn(),
        playState: "paused",
        currentTime: 0,
        finished: promise,
        cancel: vi.fn(),
        finish: vi.fn(() => {
          transition.playState = "finished";
          resolve();
        }),
      };
      render(
        <>
          <div data-row-key="row" data-message-id="original">
            <div data-testid="grid" data-shown="false" />
          </div>
          <div
            data-testid="steer"
            data-row-key="message"
            data-steered-after="original"
          />
        </>,
      );
      const grid = screen.getByTestId("grid");
      Object.defineProperty(grid, "getAnimations", {
        value: () => [transition],
      });
      const steer = screen.getByTestId("steer");
      let top = 12;
      let following = true;
      vi.spyOn(steer, "getBoundingClientRect").mockImplementation(
        () => new DOMRect(0, top, 40, 20),
      );
      driveWindowClose(
        grid,
        { controller, steer, canWait: () => following },
        finish,
      );
      if (reason === "cancel") {
        // A DOM reorder can cancel the transition before its first step.
        // The next row still occupies the old position until the list measures.
        transition.playState = "idle";
        reject(new Error("row moved"));
        await advanceLegendListFrames(2);
        expect(finish).not.toHaveBeenCalled();
        top = 0;
        await advanceLegendListFrames(1);
        expect(finish).toHaveBeenCalledOnce();
        expect(transition.finish).not.toHaveBeenCalled();
        controller.abort();
        expect(finish).toHaveBeenCalledOnce();
        return;
      }
      await advanceLegendListFrames(4);
      const first = transition.currentTime;
      expect(first).toBeGreaterThan(0);
      await advanceLegendListFrames(4);
      expect(transition.currentTime).toBe(first);
      if (reason === "reader") following = false;
      if (reason === "replacement") steer.dataset.steeredAfter = "new";
      if (reason === "placement") top = 0.5;
      await advanceLegendListFrames(1);
      expect(transition.currentTime - first).toBeCloseTo(16);
      await advanceLegendListFrames(24);
      expect(transition.finish).toHaveBeenCalledOnce();
      expect(finish).toHaveBeenCalledOnce();
      controller.abort();
      expect(finish).toHaveBeenCalledOnce();
    },
  );

  it("keeps both mount readers until completion and ignores stale completion after reopening", async () => {
    const first = Promise.withResolvers<void>();
    const next = Promise.withResolvers<void>();
    const closing = {
      current: {
        controller: new AbortController(),
        steer: document.createElement("div"),
        canWait: () => true,
        done: first.promise,
      },
    };
    function Readers({ shown }: { readonly shown: boolean }) {
      const header = useLiveActivityWindowMounted(shown, closing);
      const content = useLiveActivityWindowMounted(shown, closing);
      const ordinary = useLiveActivityWindowMounted(shown, undefined);
      return (
        <output>{[header, content, ordinary].map(Number).join("")}</output>
      );
    }
    const view = render(<Readers shown />);
    view.rerender(<Readers shown={false} />);
    await advanceLegendListFrames(25);
    expect(view.container.textContent).toBe("110");
    view.rerender(<Readers shown />);
    closing.current.done = next.promise;
    view.rerender(<Readers shown={false} />);
    await act(async () => {
      first.resolve();
      await first.promise;
    });
    expect(view.container.textContent).toBe("111");
    await act(async () => {
      next.resolve();
      await next.promise;
    });
    expect(view.container.textContent).toBe("001");
  });

  it("ends a hidden grid without another frame or a late second finish", async () => {
    const controller = new AbortController();
    const grid = document.createElement("div");
    grid.dataset.shown = "false";
    const finish = vi.fn();
    const cancel = vi.fn();
    const pause = vi.fn();
    const { promise, resolve } = Promise.withResolvers<void>();
    Object.defineProperty(grid, "getAnimations", {
      value: () => [
        {
          transitionProperty: "grid-template-rows",
          effect: { getComputedTiming: () => ({ endTime: 300 }) },
          pause,
          cancel,
          playState: "paused",
          finished: promise,
        },
      ],
    });
    driveWindowClose(
      grid,
      { controller, steer: grid, canWait: () => true },
      finish,
    );
    expect(pause).toHaveBeenCalledOnce();
    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    expect(finish).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalledOnce();
    controller.abort();
    resolve();
    await promise;
    expect(finish).toHaveBeenCalledOnce();
  });
});

describe("a steered active group's temporary row carry", () => {
  it.each([null, "another-turn", TURN, "active-successor"])(
    "finishes the staged exit once when the scope becomes %s before reveal",
    async (turnId) => {
      setLayoutBoxes(() => 100);
      const finish = vi.fn();
      let reveal: (() => void) | undefined;
      const onExit: Scope["onExit"] = (_, carried, exit) => {
        expect(carried).toBe(true);
        reveal = exit.reveal;
        return finish;
      };
      const props = { collapsed: true, holdArrival: () => () => {}, onExit };
      const { rerender, unmount } = render(
        <Harness {...props} rowId={UNSPLIT_ROW} active />,
      );
      const split = { ...props, rowId: SPLIT_ROW, active: false };
      rerender(<Harness {...split} />);
      expect(reveal).toBeDefined();
      const successor = turnId === "active-successor";
      rerender(<Harness {...split} turnId={turnId} active={successor} />);
      act(() => {
        reveal?.();
      });
      await advanceLegendListFrames(5);
      expect(screen.getByTestId("fold-shown").textContent).toBe(
        String(successor),
      );
      expect(finish).toHaveBeenCalledTimes(1);
      unmount();
      expect(finish).toHaveBeenCalledTimes(1);
    },
  );

  it("drains a cancelled staged transition once even after the original group unmounts", async () => {
    setLayoutBoxes(() => 100);
    const finish = vi.fn();
    let cancel = () => {};
    const finished = new Promise<void>((_, reject) => {
      cancel = () => reject(new Error("transition cancelled"));
    });
    const onExit: Scope["onExit"] = (_, carried, exit) => {
      expect(carried).toBe(true);
      Object.defineProperty(exit.grid, "getAnimations", {
        value: () => [
          {
            transitionProperty: "grid-template-rows",
            finished,
            effect: { getComputedTiming: () => ({ endTime: 300 }) },
            pause: vi.fn(),
          },
        ],
      });
      exit.reveal?.();
      return finish;
    };
    const props = { collapsed: true, holdArrival: () => () => {}, onExit };
    const { rerender, unmount } = render(
      <Harness {...props} rowId={UNSPLIT_ROW} active />,
    );
    rerender(<Harness {...props} rowId={SPLIT_ROW} active={false} />);
    unmount();
    expect(finish).toHaveBeenCalledTimes(1);
    cancel();
    await Promise.resolve();
    await advanceLegendListFrames(2);
    expect(finish).toHaveBeenCalledTimes(1);
  });

  it("lifts a hold if parent layout removes the row before the carried render", () => {
    setLayoutBoxes(() => 100);
    const lift = vi.fn();
    const holdArrival = vi.fn(() => lift);
    const onExit = vi.fn(() => () => {});
    function RowContainer({
      split,
      onRangeChange,
    }: {
      split: boolean;
      onRangeChange: (visible: boolean) => void;
    }) {
      useLayoutEffect(() => {
        if (split) onRangeChange(false);
      }, [split, onRangeChange]);
      return (
        <Harness
          rowId={split ? SPLIT_ROW : UNSPLIT_ROW}
          active={!split}
          collapsed
          holdArrival={holdArrival}
          onExit={onExit}
        />
      );
    }
    function Parent({ split }: { split: boolean }) {
      const [visible, setVisible] = useState(true);
      return visible ? (
        <RowContainer split={split} onRangeChange={setVisible} />
      ) : null;
    }
    const { rerender } = render(<Parent split={false} />);
    rerender(<Parent split />);
    expect(holdArrival).toHaveBeenCalledTimes(1);
    expect(onExit).not.toHaveBeenCalled();
    expect(lift).toHaveBeenCalledTimes(1);
  });

  it("releases an armed hold when the split unmounts before an exit can start", async () => {
    setLayoutBoxes(() => 100);
    const lift = vi.fn();
    const onExit = vi.fn(() => () => {});
    const props = {
      collapsed: true,
      holdArrival: () => {
        screen.getByTestId("steer-row").removeAttribute("data-steered-after");
        return lift;
      },
      onExit,
    };
    const { rerender, unmount } = render(
      <Harness {...props} rowId={UNSPLIT_ROW} active />,
    );
    rerender(<Harness {...props} rowId={SPLIT_ROW} active={false} />);
    unmount();
    await advanceLegendListFrames(2);
    expect(onExit).not.toHaveBeenCalled();
    expect(lift).toHaveBeenCalledTimes(1);
  });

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
                canWait={() => true}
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
