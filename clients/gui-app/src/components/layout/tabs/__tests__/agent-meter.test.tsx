import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { TabBodySelectedContext } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { PaneVisibilityContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  SideTabMeter,
  type SideTabLiveAgents,
} from "../side-strip/agent-meter";
import type { RailBadgeKind } from "../side-strip/rail-badge-kind";
import {
  NO_LIVE_AGENTS,
  useSideTabLiveAgents,
} from "../side-strip/side-tab-live-agents";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import { resetStatusAnimationClockForTests } from "@/lib/animation/status-animation-clock";
import {
  __resetDocumentVisibilitySubscribersForTests,
  setDesktopWindowOnScreen,
} from "@/lib/dom/document-visibility";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  __resetAgentActivityStoreForTests,
  __setAgentActivityStateForTests,
  __setHostAgentActivityHealthForTests,
  TEST_LOCAL_ACTIVITY_HOST_ID,
} from "@/stores/agent-activity-store";

// `useSideTabLiveAgents` reads `useAccountActivityCoverage`, which asks the
// host directory (via `useHostBinding()`) for the account's known hosts. This
// suite has no `HostRuntimeProvider`, so the binding is `null` - an unsettled
// fleet - throughout.
vi.mock("@/lib/host", () => ({
  useHostBinding: () => null,
}));

afterEach(() => {
  cleanup();
  resetStatusAnimationClockForTests();
  useThemeLibraryStore.setState({ panelAnimations: true });
  __resetAgentActivityStoreForTests();
});

function agents(
  turn: number,
  background: number,
  coverage: AgentActivityCoverage,
): SideTabLiveAgents {
  return { turn, background, coverage };
}

function meter(): HTMLElement {
  return screen.getByTestId("side-tab-meter");
}

function pipKinds(root: HTMLElement): ReadonlyArray<string | undefined> {
  return Array.from(root.querySelectorAll("[data-pip]")).map(
    (el) => (el as HTMLElement).dataset.pip,
  );
}

describe("SideTabMeter", () => {
  it("draws no pips and no accessible name for an empty task", () => {
    render(
      <SideTabMeter agents={NO_LIVE_AGENTS} attention={null} size="tile" />,
    );
    const root = meter();
    expect(root.querySelectorAll("[data-pip]")).toHaveLength(0);
    expect(root.getAttribute("role")).toBeNull();
    expect(root.getAttribute("aria-label")).toBeNull();
    expect(screen.queryByTestId("side-tab-meter-more")).toBeNull();
  });

  it("draws one breathing pip for a single running agent", () => {
    render(
      <SideTabMeter
        agents={agents(1, 0, "covered")}
        attention={null}
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn"]);
    const pip = root.querySelector("[data-pip]");
    expect(pip?.getAttribute("data-breathing")).toBe("true");
    expect(root.getAttribute("role")).toBe("img");
  });

  it("draws all four pips at exactly the cap, with no +N", () => {
    render(
      <SideTabMeter
        agents={agents(4, 0, "covered")}
        attention={null}
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn", "turn", "turn", "turn"]);
    expect(screen.queryByTestId("side-tab-meter-more")).toBeNull();
  });

  it("caps at four pips and folds the rest into +N", () => {
    render(
      <SideTabMeter
        agents={agents(6, 0, "covered")}
        attention={null}
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn", "turn", "turn", "turn"]);
    expect(screen.getByTestId("side-tab-meter-more").textContent).toBe("+2");
  });

  it("orders turn pips before background pips", () => {
    render(
      <SideTabMeter
        agents={agents(2, 2, "covered")}
        attention={null}
        size="tile"
      />,
    );
    expect(pipKinds(meter())).toEqual([
      "turn",
      "turn",
      "background",
      "background",
    ]);
  });

  it("places the attention pip after the agent pips and is never itself cut", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "covered")}
        attention="approval"
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn", "turn", "background", "waiting"]);
    expect(screen.queryByTestId("side-tab-meter-more")).toBeNull();
  });

  it("keeps the attention pip when agents are capped: 6 agents + waiting -> 3 agent pips, waiting, +3", () => {
    render(
      <SideTabMeter
        agents={agents(6, 0, "covered")}
        attention="approval"
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn", "turn", "turn", "waiting"]);
    expect(screen.getByTestId("side-tab-meter-more").textContent).toBe("+3");
  });

  it.each([
    ["approval", "waiting"],
    ["reply", "waiting"],
    ["failed", "failed"],
  ] as const)("maps the %s badge to the %s pip colour", (badge, pip) => {
    render(
      <SideTabMeter agents={NO_LIVE_AGENTS} attention={badge} size="tile" />,
    );
    expect(pipKinds(meter())).toEqual([pip]);
    expect(pipKinds(meter())).not.toContain("unread");
  });

  it("breathes turn pips only while motion is enabled", () => {
    useThemeLibraryStore.setState({
      panelAnimations: false,
    });
    render(
      <SideTabMeter
        agents={agents(2, 1, "covered")}
        attention={null}
        size="tile"
      />,
    );
    const pips = Array.from(meter().querySelectorAll("[data-pip]"));
    for (const pip of pips) {
      expect((pip as HTMLElement).dataset.breathing).toBeUndefined();
    }
  });

  it("never marks a background or attention pip as breathing", () => {
    render(
      <SideTabMeter
        agents={agents(1, 1, "covered")}
        attention="failed"
        size="tile"
      />,
    );
    const pips = Array.from(meter().querySelectorAll("[data-pip]"));
    const byKind = new Map(
      pips.map((pip) => [
        (pip as HTMLElement).dataset.pip,
        (pip as HTMLElement).dataset.breathing,
      ]),
    );
    expect(byKind.get("turn")).toBe("true");
    expect(byKind.get("background")).toBeUndefined();
    expect(byKind.get("failed")).toBeUndefined();
  });
});

describe("SideTabMeter accessible label", () => {
  it("joins running, background and attention parts", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "covered")}
        attention="approval"
        size="tile"
      />,
    );
    expect(meter().getAttribute("aria-label")).toBe(
      "2 running, 1 background, waiting for your approval",
    );
  });

  it("names a reply wait distinctly from an approval wait", () => {
    render(
      <SideTabMeter agents={NO_LIVE_AGENTS} attention="reply" size="tile" />,
    );
    expect(meter().getAttribute("aria-label")).toBe("waiting for your reply");
  });

  it("omits a zero tier", () => {
    render(
      <SideTabMeter
        agents={agents(3, 0, "covered")}
        attention={null}
        size="tile"
      />,
    );
    expect(meter().getAttribute("aria-label")).toBe("3 running");
    cleanup();

    render(
      <SideTabMeter
        agents={agents(0, 2, "covered")}
        attention={null}
        size="tile"
      />,
    );
    expect(meter().getAttribute("aria-label")).toBe("2 background");
  });
});

// `size` only picks class tables in `agent-meter.tsx`; the floor logic below
// is the same for both, so one size carries it.
describe("SideTabMeter floor (F8 round 3: R1-A1, the meter carries coverage)", () => {
  it("draws the floor marker under unserved but not under covered, same counts", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "covered")}
        attention={null}
        size="tile"
      />,
    );
    expect(screen.queryByTestId("side-tab-meter-floor")).toBeNull();
    cleanup();

    render(
      <SideTabMeter
        agents={agents(2, 1, "unserved")}
        attention={null}
        size="tile"
      />,
    );
    expect(screen.getByTestId("side-tab-meter-floor")).not.toBeNull();
  });

  it("appends '+' to the label under unserved and not under covered, same counts", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "covered")}
        attention={null}
        size="tile"
      />,
    );
    expect(meter().getAttribute("aria-label")).toBe("2 running, 1 background");
    cleanup();

    render(
      <SideTabMeter
        agents={agents(2, 1, "unserved")}
        attention={null}
        size="tile"
      />,
    );
    expect(meter().getAttribute("aria-label")).toBe(
      "2+ running, 1+ background",
    );
  });

  it("treats indeterminate coverage like covered - no floor marker, plain label", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "indeterminate")}
        attention={null}
        size="tile"
      />,
    );
    expect(screen.queryByTestId("side-tab-meter-floor")).toBeNull();
    expect(meter().getAttribute("aria-label")).toBe("2 running, 1 background");
  });

  it("draws no floor marker under unserved coverage with zero agents", () => {
    render(
      <SideTabMeter
        agents={agents(0, 0, "unserved")}
        attention={null}
        size="tile"
      />,
    );
    expect(screen.queryByTestId("side-tab-meter-floor")).toBeNull();
  });

  it("still draws and announces the attention pip under unserved coverage", () => {
    render(
      <SideTabMeter
        agents={agents(2, 1, "unserved")}
        attention="approval"
        size="tile"
      />,
    );
    const root = meter();
    expect(pipKinds(root)).toEqual(["turn", "turn", "background", "waiting"]);
    expect(root.getAttribute("aria-label")).toBe(
      "2+ running, 1+ background, waiting for your approval",
    );
  });
});

describe("useSideTabLiveAgents", () => {
  it("splits an epic's working set into turn and background counts", () => {
    __setAgentActivityStateForTests(
      {
        "epic-1": {
          working: ["a", "b", "c"],
          turn: ["a", "b"],
        },
      },
      "local",
      "connected",
    );
    const { result } = renderHook(() => useSideTabLiveAgents("epic-1"));
    // `useAccountActivityCoverage` reads the host directory through
    // `useHostBinding()`, which is `null` with no `HostRuntimeProvider`
    // ancestor (the default this bare `renderHook` gives it) - an unsettled
    // fleet, so `selectKnownHostsActivityCoverage` reads "indeterminate"
    // regardless of what this slice's own union says.
    expect(result.current).toEqual({
      turn: 2,
      background: 1,
      coverage: "indeterminate",
    });
  });

  it("is NO_LIVE_AGENTS (plus coverage) for a null or unknown epic", () => {
    const { result: nullEpic } = renderHook(() => useSideTabLiveAgents(null));
    expect(nullEpic.current).toEqual({
      ...NO_LIVE_AGENTS,
      coverage: "indeterminate",
    });

    const { result: unknown } = renderHook(() =>
      useSideTabLiveAgents("epic-unknown"),
    );
    expect(unknown.current).toEqual({
      ...NO_LIVE_AGENTS,
      coverage: "indeterminate",
    });
  });

  it("carries covered coverage through when the plane spans every host - the fleet shortcut needs no directory", () => {
    __setHostAgentActivityHealthForTests(TEST_LOCAL_ACTIVITY_HOST_ID, {
      connectionStatus: "open",
      servedBy: "cloud",
      cloudSyncStatus: "connected",
      stateFrameSeenThisEpoch: true,
    });
    const { result } = renderHook(() => useSideTabLiveAgents("epic-unknown"));
    expect(result.current).toEqual({
      turn: 0,
      background: 0,
      coverage: "covered",
    });
  });
});

describe("SideTabMeter main-driven 20 Hz breathing pulse", () => {
  function setDocumentHidden(hidden: boolean): void {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (hidden ? "hidden" : "visible"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  function stubReducedMotionWithListener(initialMatches: boolean): {
    readonly setMatches: (matches: boolean) => void;
    readonly fireChange: () => void;
  } {
    let matches = initialMatches;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      get matches(): boolean {
        return query === "(prefers-reduced-motion: reduce)" ? matches : false;
      },
      media: query,
      onchange: null,
      addEventListener: (type: string, listener: () => void) => {
        if (type === "change") listeners.add(listener);
      },
      removeEventListener: (type: string, listener: () => void) => {
        if (type === "change") listeners.delete(listener);
      },
      dispatchEvent: () => false,
    }));
    return {
      setMatches: (next) => {
        matches = next;
      },
      fireChange: () => {
        for (const listener of listeners) listener();
      },
    };
  }

  function installFakeIntersectionObserver(): {
    readonly observed: ReadonlySet<Element>;
    report(element: Element, isIntersecting: boolean): void;
  } {
    const observed = new Set<Element>();
    const callbacks: Array<(entries: IntersectionObserverEntry[]) => void> = [];
    class FakeIntersectionObserver {
      constructor(callback: (entries: IntersectionObserverEntry[]) => void) {
        callbacks.push(callback);
      }
      observe(element: Element): void {
        observed.add(element);
      }
      unobserve(element: Element): void {
        observed.delete(element);
      }
      disconnect(): void {
        observed.clear();
      }
    }
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    return {
      observed,
      report: (element, isIntersecting) => {
        const callback = callbacks.at(-1);
        if (callback === undefined) {
          throw new Error("expected a shared IntersectionObserver");
        }
        const rect = element.getBoundingClientRect();
        act(() => {
          callback([
            {
              target: element,
              isIntersecting,
              intersectionRatio: isIntersecting ? 1 : 0,
              boundingClientRect: rect,
              intersectionRect: rect,
              rootBounds: null,
              time: 0,
            },
          ]);
        });
      },
    };
  }

  function turnPips(root: HTMLElement): HTMLElement[] {
    return Array.from(root.querySelectorAll<HTMLElement>('[data-pip="turn"]'));
  }

  afterEach(() => {
    cleanup();
    resetStatusAnimationClockForTests();
    setDocumentHidden(false);
    setDesktopWindowOnScreen(true);
    __resetDocumentVisibilitySubscribersForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("samples the 1.6 s ease-in-out pulse every 50 ms on one shared timer with steps <= 0.07, 250 ms stagger, and no compositor CSS rule", () => {
    vi.useFakeTimers();
    const indexCss = readFileSync(
      path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        "..",
        "..",
        "..",
        "..",
        "index.css",
      ),
      "utf8",
    );
    const cssWithoutComments = indexCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(cssWithoutComments).toContain("@keyframes side-strip-waiting-pulse");
    expect(cssWithoutComments).not.toContain(
      "@keyframes side-strip-pip-breathe",
    );
    expect(cssWithoutComments).not.toMatch(
      /\[data-pip\]\[data-breathing="true"\][^}]*animation:/,
    );

    render(
      <div>
        <SideTabMeter
          agents={agents(4, 0, "covered")}
          attention={null}
          size="row"
        />
        <SideTabMeter
          agents={agents(2, 1, "covered")}
          attention="approval"
          size="tile"
        />
      </div>,
    );

    const meters = screen.getAllByTestId("side-tab-meter");
    const fourPips = turnPips(meters[0]);
    expect(fourPips).toHaveLength(4);
    // Six breathing turn pips across two meters still share ONE 20 Hz timer.
    expect(vi.getTimerCount()).toBe(1);

    for (const pip of fourPips) {
      expect(pip.style.getPropertyValue("--pip-delay")).toBe("");
      expect(pip.style.opacity).not.toBe("");
    }
    const initial = fourPips.map((pip) => Number(pip.style.opacity));
    // Staggered 250 ms apart from mount: all four slots carry distinct phases.
    expect(new Set(initial).size).toBe(4);
    expect(initial[0]).toBeCloseTo(0.35, 4);

    // Held for the full 50 ms: 49 ms moves nothing.
    act(() => {
      vi.advanceTimersByTime(49);
    });
    expect(fourPips.map((pip) => Number(pip.style.opacity))).toEqual(initial);

    // Step through a full 1.6 s cycle (32 x 50 ms) and check bounds, peak,
    // stagger identity (slot k at t + k*250 equals slot 0 at t), and step <= 0.07.
    const history: number[][] = [initial];
    act(() => {
      vi.advanceTimersByTime(1);
    });
    history.push(fourPips.map((pip) => Number(pip.style.opacity)));
    for (let step = 2; step <= 32; step += 1) {
      act(() => {
        vi.advanceTimersByTime(50);
      });
      history.push(fourPips.map((pip) => Number(pip.style.opacity)));
    }

    for (let step = 0; step < 32; step += 1) {
      const prev = history[step];
      const next = history[step + 1];
      for (let slot = 0; slot < 4; slot += 1) {
        expect(prev[slot]).toBeGreaterThanOrEqual(0.35);
        expect(prev[slot]).toBeLessThanOrEqual(1);
        expect(Math.abs(next[slot] - prev[slot])).toBeLessThanOrEqual(0.07);
      }
      // 250 ms stagger = 5 ticks of 50 ms: slot k matches slot 0 shifted by k * 5 ticks.
      for (let slot = 1; slot < 4; slot += 1) {
        const delayedStep = (step + slot * 5) % 32;
        expect(history[delayedStep][slot]).toBeCloseTo(prev[0], 4);
      }
    }
    // Halfway (800 ms = step 16) slot 0 hits peak 1; full cycle (1600 ms = step 32) returns to 0.35.
    expect(history[16][0]).toBeCloseTo(1, 4);
    expect(history[32][0]).toBeCloseTo(0.35, 4);
  });

  it("holds still during a main-thread stall and resumes on the logical clock with no jump or catch-up burst", () => {
    vi.useFakeTimers();
    render(
      <SideTabMeter
        agents={agents(1, 0, "covered")}
        attention={null}
        size="row"
      />,
    );
    const pip = turnPips(meter())[0];

    // Advance to 350 ms (approaching the steepest slope at 400 ms).
    act(() => {
      vi.advanceTimersByTime(350);
    });
    const beforeStall = Number(pip.style.opacity);
    expect(beforeStall).toBeGreaterThan(0.55);
    expect(beforeStall).toBeLessThan(0.68);

    // Simulate a 337 ms main-thread stall before the due 50 ms timer runs.
    const timerNow = performance.now.bind(performance);
    const stallMs = 337;
    vi.spyOn(performance, "now").mockImplementation(() => timerNow() + stallMs);

    act(() => {
      vi.advanceTimersToNextTimer();
    });
    const firstAfterStall = Number(pip.style.opacity);
    // Resumes at logical 400 ms (one normal <= 0.07 step), never jumping ~0.35+ to wall-clock 737 ms.
    expect(firstAfterStall - beforeStall).toBeGreaterThan(0.04);
    expect(firstAfterStall - beforeStall).toBeLessThanOrEqual(0.07);

    // Re-anchors to the 50 ms grid slot it ran in (50 - 337 % 50 = 13 ms to the
    // next boundary, never a 0 ms catch-up burst), then ticks every 50 ms.
    const resumedAt = performance.now();
    act(() => {
      vi.advanceTimersToNextTimer();
    });
    expect(performance.now() - resumedAt).toBe(50 - (337 % 50));
    const secondAfterStall = Number(pip.style.opacity);
    expect(secondAfterStall - firstAfterStall).toBeGreaterThan(0.04);
    expect(secondAfterStall - firstAfterStall).toBeLessThanOrEqual(0.07);

    const alignedAt = performance.now();
    act(() => {
      vi.advanceTimersToNextTimer();
    });
    expect(performance.now() - alignedAt).toBe(50);
    const thirdAfterStall = Number(pip.style.opacity);
    expect(thirdAfterStall - secondAfterStall).toBeGreaterThan(0.04);
    expect(thirdAfterStall - secondAfterStall).toBeLessThanOrEqual(0.07);
  });

  it("stops redrawing when hidden or off screen, and clears inline opacity when idle, flipped in place, pane/tab-hidden, or motion-off", () => {
    vi.useFakeTimers();
    const reduced = stubReducedMotionWithListener(false);
    const io = installFakeIntersectionObserver();

    function renderMeter(options: {
      readonly agents: SideTabLiveAgents;
      readonly attention: Exclude<RailBadgeKind, "unread"> | null;
      readonly paneVisible?: boolean;
      readonly tabSelected?: boolean;
    }) {
      return (
        <PaneVisibilityContext.Provider value={options.paneVisible ?? true}>
          <TabBodySelectedContext.Provider value={options.tabSelected ?? true}>
            <SideTabMeter
              agents={options.agents}
              attention={options.attention}
              size="row"
            />
          </TabBodySelectedContext.Provider>
        </PaneVisibilityContext.Provider>
      );
    }

    const { rerender } = render(
      renderMeter({ agents: agents(2, 0, "covered"), attention: null }),
    );
    const initialPips = Array.from(
      meter().querySelectorAll<HTMLElement>("[data-pip]"),
    );
    expect(initialPips).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(1);

    act(() => {
      vi.advanceTimersByTime(250);
    });
    const slot0At250 = initialPips[0].style.opacity;
    expect(slot0At250).not.toBe("");
    expect(initialPips[1].style.opacity).not.toBe("");

    // Slot 1 changes in place (`key={pip.slot}`) from turn to background while
    // slot 0 keeps running: slot 1 clears its inline opacity and slot 0 keeps its phase.
    rerender(
      renderMeter({ agents: agents(1, 1, "covered"), attention: "approval" }),
    );
    const afterDemote = Array.from(
      meter().querySelectorAll<HTMLElement>("[data-pip]"),
    );
    expect(afterDemote[1]).toBe(initialPips[1]);
    expect(afterDemote[1].dataset.pip).toBe("background");
    expect(afterDemote[1].style.opacity).toBe("");
    expect(afterDemote[2].dataset.pip).toBe("waiting");
    expect(afterDemote[2].style.opacity).toBe("");
    expect(afterDemote[0].style.opacity).toBe(slot0At250);
    expect(vi.getTimerCount()).toBe(1);

    // Off-screen via IntersectionObserver: timer stops and opacity holds frozen until re-entry.
    io.report(afterDemote[0], false);
    expect(vi.getTimerCount()).toBe(0);
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(afterDemote[0].style.opacity).toBe(slot0At250);
    io.report(afterDemote[0], true);
    expect(vi.getTimerCount()).toBe(1);

    // Document hidden & desktop window off-screen each pause the timer (holding last opacity).
    setDocumentHidden(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(afterDemote[0].style.opacity).toBe(slot0At250);
    setDocumentHidden(false);
    expect(vi.getTimerCount()).toBe(1);

    setDesktopWindowOnScreen(false);
    expect(vi.getTimerCount()).toBe(0);
    expect(afterDemote[0].style.opacity).toBe(slot0At250);
    setDesktopWindowOnScreen(true);
    expect(vi.getTimerCount()).toBe(1);

    // App panelAnimations switch toggled off mid-run clears inline opacity and stops timer.
    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: false });
    });
    expect(afterDemote[0].style.opacity).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    act(() => {
      useThemeLibraryStore.setState({ panelAnimations: true });
    });
    expect(afterDemote[0].style.opacity).not.toBe("");
    expect(vi.getTimerCount()).toBe(1);

    // OS prefers-reduced-motion toggled on mid-run clears inline opacity and stops timer.
    reduced.setMatches(true);
    act(() => {
      reduced.fireChange();
    });
    expect(afterDemote[0].style.opacity).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    reduced.setMatches(false);
    act(() => {
      reduced.fireChange();
    });
    expect(afterDemote[0].style.opacity).not.toBe("");
    expect(vi.getTimerCount()).toBe(1);

    // Hiding the keep-alive pane in place keeps the same DOM node, clears opacity, and stops ticking.
    rerender(
      renderMeter({
        agents: agents(1, 0, "covered"),
        attention: null,
        paneVisible: false,
      }),
    );
    expect(turnPips(meter())[0]).toBe(afterDemote[0]);
    expect(meter().querySelectorAll("[data-breathing]")).toHaveLength(0);
    expect(afterDemote[0].style.opacity).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    // Restoring pane visibility resumes on the same node, then deselecting the tab body clears in place.
    rerender(
      renderMeter({
        agents: agents(1, 0, "covered"),
        attention: null,
        paneVisible: true,
        tabSelected: true,
      }),
    );
    expect(turnPips(meter())[0]).toBe(afterDemote[0]);
    expect(afterDemote[0].style.opacity).not.toBe("");
    expect(vi.getTimerCount()).toBe(1);

    rerender(
      renderMeter({
        agents: agents(1, 0, "covered"),
        attention: null,
        paneVisible: true,
        tabSelected: false,
      }),
    );
    expect(turnPips(meter())[0]).toBe(afterDemote[0]);
    expect(afterDemote[0].style.opacity).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    // Back to visible, then idle (0 turn agents): timer stops and remaining pip has empty opacity.
    rerender(
      renderMeter({
        agents: agents(1, 0, "covered"),
        attention: null,
        paneVisible: true,
        tabSelected: true,
      }),
    );
    expect(turnPips(meter())[0]).toBe(afterDemote[0]);
    expect(afterDemote[0].style.opacity).not.toBe("");
    expect(vi.getTimerCount()).toBe(1);

    rerender(renderMeter({ agents: agents(0, 1, "covered"), attention: null }));
    expect(vi.getTimerCount()).toBe(0);
    expect(
      meter().querySelector<HTMLElement>('[data-pip="background"]')?.style
        .opacity,
    ).toBe("");
  });
});
