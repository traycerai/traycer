import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetStatusAnimationClockForTests } from "@/lib/animation/status-animation-clock";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { visibleSpinnerFrames } from "./visible-spinner-frames";

beforeEach(() => {
  vi.useFakeTimers();
  resetStatusAnimationClockForTests();
});

afterEach(() => {
  cleanup();
  resetStatusAnimationClockForTests();
  vi.useRealTimers();
});

function advanceClock(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/**
 * Which frame shows, and when, is what a box writing each glyph into one text
 * node did too: those cases hold the spinner to that. "changes frames by
 * restyling alone" is the one that tells the two apart. Layout, painted pixels
 * and copied text are `browser-tests/agent-spinner-frames.spec.ts`'s.
 */
describe("AgentSpinningDots", () => {
  it("shows the first frame on mount and the second once 80 ms have passed", () => {
    render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="dots"
      />,
    );
    const node = screen.getByTestId("spinner");
    // AGENT_SPINNER_PRESETS.dots.frames[0], intervalMs 80.
    expect(visibleSpinnerFrames(node)).toEqual(["⠋"]);

    advanceClock(79);
    expect(visibleSpinnerFrames(node)).toEqual(["⠋"]);

    advanceClock(1);
    expect(visibleSpinnerFrames(node)).toEqual(["⠙"]);
  });

  it("shows the static preset's one glyph, which has no frame interval", () => {
    render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="static"
      />,
    );
    // AGENT_SPINNER_PRESETS.static.frames[0], intervalMs 0.
    expect(visibleSpinnerFrames(screen.getByTestId("spinner"))).toEqual(["⠿"]);
  });

  it("changes frames by restyling alone: no node or text changes under the box, and one frame visible at every step", () => {
    render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="dots"
      />,
    );
    const node = screen.getByTestId("spinner");
    const observer = new MutationObserver(() => undefined);
    observer.observe(node, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });

    const seen: string[][] = [];
    const mutations: MutationRecord[] = [];
    // Eleven frame changes: the whole cycle and the wrap back to its start.
    for (let step = 0; step < 11; step += 1) {
      advanceClock(80);
      mutations.push(...observer.takeRecords());
      // Read after taking the records: the read adds nothing under the box.
      seen.push(visibleSpinnerFrames(node));
    }
    observer.disconnect();

    expect(seen).toEqual(
      ["⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏", "⠋", "⠙"].map((frame) => [
        frame,
      ]),
    );
    expect(
      new Set(
        mutations.map((record) => `${record.type}:${record.attributeName}`),
      ),
    ).toEqual(new Set(["attributes:style"]));
  });

  it("holds a slow preset's frame until the first clock tick at or after each multiple of its interval", () => {
    render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="checkerboard"
      />,
    );
    const node = screen.getByTestId("spinner");
    expect(visibleSpinnerFrames(node)).toEqual(["⢕⢕⢕"]);

    // checkerboard's intervalMs is 250 and the clock ticks every 40 ms, so its
    // frames change at 280 and 520.
    advanceClock(279);
    expect(visibleSpinnerFrames(node)).toEqual(["⢕⢕⢕"]);
    advanceClock(1);
    expect(visibleSpinnerFrames(node)).toEqual(["⡪⡪⡪"]);
    advanceClock(239);
    expect(visibleSpinnerFrames(node)).toEqual(["⡪⡪⡪"]);
    advanceClock(1);
    expect(visibleSpinnerFrames(node)).toEqual(["⢊⠔⡡"]);
  });

  it("shows exactly the new preset's current frame after the variant changes", () => {
    const { rerender } = render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="dots"
      />,
    );
    const node = screen.getByTestId("spinner");
    advanceClock(400);
    expect(visibleSpinnerFrames(node)).toEqual(["⠴"]);

    rerender(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="checkerboard"
      />,
    );
    // 400 ms is one 250 ms interval in.
    expect(visibleSpinnerFrames(node)).toEqual(["⡪⡪⡪"]);

    advanceClock(120);
    expect(visibleSpinnerFrames(node)).toEqual(["⢊⠔⡡"]);
  });

  it("stays hidden under an ancestor with visibility: hidden, through frame changes, and shows its current frame once the ancestor does", () => {
    function Wrapped(props: { readonly hidden: boolean }) {
      return (
        <div style={{ visibility: props.hidden ? "hidden" : "visible" }}>
          <AgentSpinningDots
            className={undefined}
            testId="spinner"
            variant="dots"
          />
        </div>
      );
    }
    const { rerender } = render(<Wrapped hidden />);
    const node = screen.getByTestId("spinner");
    expect(visibleSpinnerFrames(node)).toEqual([]);
    advanceClock(80);
    expect(visibleSpinnerFrames(node)).toEqual([]);

    rerender(<Wrapped hidden={false} />);
    expect(visibleSpinnerFrames(node)).toEqual(["⠙"]);
  });

  it("renders WorkingDots for the typing variant, with inline opacity written pre-paint", () => {
    render(
      <AgentSpinningDots
        className={undefined}
        testId="spinner"
        variant="typing"
      />,
    );
    const node = screen.getByTestId("spinner");
    const dots = node.querySelectorAll<HTMLSpanElement>(":scope > span");
    expect(dots.length).toBe(3);
    dots.forEach((dot) => {
      expect(dot.style.opacity).not.toBe("");
    });
  });

  it("shares one timer across multiple spinners on screen", () => {
    render(
      <>
        <AgentSpinningDots
          className={undefined}
          testId="spinner-1"
          variant="dots"
        />
        <AgentSpinningDots
          className={undefined}
          testId="spinner-2"
          variant="dots2"
        />
      </>,
    );
    expect(vi.getTimerCount()).toBe(1);
  });

  it("holds the first frame with no timer inside a hidden keep-alive pane, and starts ticking once the pane shows", () => {
    const { rerender } = render(
      <PaneVisibilityContext.Provider value={false}>
        <AgentSpinningDots
          className={undefined}
          testId="spinner"
          variant="dots"
        />
      </PaneVisibilityContext.Provider>,
    );
    const node = screen.getByTestId("spinner");
    expect(visibleSpinnerFrames(node)).toEqual(["⠋"]);
    expect(vi.getTimerCount()).toBe(0);
    advanceClock(160);
    expect(visibleSpinnerFrames(node)).toEqual(["⠋"]);

    rerender(
      <PaneVisibilityContext.Provider value>
        <AgentSpinningDots
          className={undefined}
          testId="spinner"
          variant="dots"
        />
      </PaneVisibilityContext.Provider>,
    );
    expect(vi.getTimerCount()).toBe(1);
    advanceClock(80);
    expect(visibleSpinnerFrames(node)).toEqual(["⠙"]);
  });

  it("holds its glyph with no ticks in an unselected tab body, and resumes on the shared clock's current frame when selected", () => {
    function Pair(props: { readonly lateSelected: boolean }) {
      return (
        <>
          <AgentSpinningDots
            className={undefined}
            testId="always"
            variant="dots"
          />
          <TabBodySelectedContext.Provider value={props.lateSelected}>
            <AgentSpinningDots
              className={undefined}
              testId="late"
              variant="dots"
            />
          </TabBodySelectedContext.Provider>
        </>
      );
    }
    const { rerender } = render(<Pair lateSelected={false} />);
    const always = screen.getByTestId("always");
    const late = screen.getByTestId("late");
    expect(visibleSpinnerFrames(late)).toEqual(["⠋"]);

    // The selected spinner keeps the shared clock moving: 240 ms is three
    // 80 ms frames in.
    advanceClock(240);
    expect(visibleSpinnerFrames(always)).toEqual(["⠸"]);
    expect(visibleSpinnerFrames(late)).toEqual(["⠋"]);

    rerender(<Pair lateSelected />);
    // Resumes in phase at once, not from its first frame.
    expect(visibleSpinnerFrames(late)).toEqual(["⠸"]);
    advanceClock(80);
    expect(visibleSpinnerFrames(always)).toEqual(["⠼"]);
    expect(visibleSpinnerFrames(late)).toEqual(["⠼"]);
  });

  it("takes no timer at all when its only spinner sits in an unselected tab body", () => {
    render(
      <TabBodySelectedContext.Provider value={false}>
        <AgentSpinningDots
          className={undefined}
          testId="spinner"
          variant="dots"
        />
      </TabBodySelectedContext.Provider>,
    );
    expect(vi.getTimerCount()).toBe(0);
    advanceClock(240);
    expect(visibleSpinnerFrames(screen.getByTestId("spinner"))).toEqual(["⠋"]);
  });
});
