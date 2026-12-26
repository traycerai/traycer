import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { TaskEntranceLayer } from "@/components/layout/task-entrance-layer";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";
import {
  PendingTask,
  clearTaskReservations,
  taskReservationsSnapshot,
} from "@/stores/home/pending-task";
import {
  sendingBeginInput,
  textDocument,
} from "@/stores/home/__tests__/sending-draft-fixture";
import {
  startTaskEntrance,
  useTaskEntrance,
  type SentBox,
} from "@/stores/home/task-entrance";

class ControlledAnimation extends EventTarget implements Animation {
  effect: AnimationEffect | null = null;
  timeline: AnimationTimeline | null = null;
  currentTime: CSSNumberish | null = 0;
  startTime: CSSNumberish | null = null;
  id = "controlled-animation";
  playbackRate = 1;
  playState: AnimationPlayState = "running";
  replaceState: AnimationReplaceState = "active";
  overallProgress: number | null = 0;
  pending = false;
  oncancel: Animation["oncancel"] = null;
  onfinish: Animation["onfinish"] = null;
  onremove: Animation["onremove"] = null;
  readonly finished: Promise<Animation>;
  readonly ready: Promise<Animation>;
  private resolveFinished: ((animation: Animation) => void) | null = null;

  constructor() {
    super();
    this.finished = new Promise<Animation>((resolve) => {
      this.resolveFinished = resolve;
    });
    this.ready = Promise.resolve(this);
  }

  cancel(): void {
    this.playState = "idle";
    this.resolveFinished?.(this);
  }

  commitStyles(): void {}

  finish(): void {
    this.playState = "finished";
    this.resolveFinished?.(this);
  }

  pause(): void {
    this.playState = "paused";
  }

  play(): void {
    this.playState = "running";
  }

  persist(): void {}

  reverse(): void {
    this.playState = "running";
  }

  updatePlaybackRate(rate: number): void {
    this.playbackRate = rate;
  }
}

const controlledAnimations: ControlledAnimation[] = [];
let originalAnimateDescriptor: PropertyDescriptor | undefined;

function makeEntrance(sent: SentBox | null): string {
  const pending = new PendingTask("draft", () => undefined);
  expect(pending.begin(sendingBeginInput(textDocument("sent")))).toBe(true);
  const reservation = taskReservationsSnapshot().get("draft");
  if (reservation === undefined) throw new Error("expected task reservation");
  startTaskEntrance("draft", sent);
  return reservation.tabId;
}

function EntranceProbe() {
  const entrance = useTaskEntrance();
  return (
    <output data-testid="entrance-state">{entrance?.tabId ?? "empty"}</output>
  );
}

function taskSurface(tabId: string) {
  return (
    <div data-epic-surface={tabId} data-surface-ref={`epic:${tabId}`}>
      <div data-epic-content-pane />
      <div data-epic-sidebar-panel />
    </div>
  );
}

function sentBox(): SentBox {
  return {
    box: new DOMRect(20, 30, 100, 40),
    surface: new DOMRect(0, 0, 500, 500),
  };
}

function installLayoutRects(): void {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.getAttribute("data-testid") === "task-entrance")
        return new DOMRect(0, 0, 500, 500);
      if (this.hasAttribute("data-epic-content-pane"))
        return new DOMRect(0, 0, 300, 500);
      if (this.hasAttribute("data-epic-sidebar-panel"))
        return new DOMRect(300, 0, 200, 500);
      if (this.hasAttribute("data-epic-surface"))
        return new DOMRect(0, 0, 500, 500);
      return new DOMRect(0, 0, 0, 0);
    },
  );
}

describe("TaskEntranceLayer", () => {
  beforeEach(() => {
    window.localStorage.clear();
    controlledAnimations.length = 0;
    originalAnimateDescriptor = Object.getOwnPropertyDescriptor(
      Element.prototype,
      "animate",
    );
    useThemeLibraryStore.setState({
      panelAnimations: true,
      panelAnimationDuration: 100,
    });
    Object.defineProperty(Element.prototype, "animate", {
      configurable: true,
      value: vi.fn<Element["animate"]>(() => {
        const animation = new ControlledAnimation();
        controlledAnimations.push(animation);
        return animation;
      }),
    });
  });

  afterEach(() => {
    cleanup();
    clearTaskReservations();
    if (originalAnimateDescriptor === undefined) {
      Reflect.deleteProperty(Element.prototype, "animate");
    } else {
      Object.defineProperty(
        Element.prototype,
        "animate",
        originalAnimateDescriptor,
      );
    }
  });

  it("leaves list-opened and restored or synced task tabs without a layer", () => {
    const { queryByTestId } = render(<TaskEntranceLayer frontTabId="task" />);
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(controlledAnimations).toHaveLength(0);
  });

  it("consumes a note for a task outside the front and does not replay it when focused", () => {
    const tabId = makeEntrance(null);
    const { queryByTestId, rerender, getByTestId } = render(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId="another-task" />
        <EntranceProbe />
      </>,
    );
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(getByTestId("entrance-state").textContent).toBe("empty");

    rerender(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId={tabId} />
        <EntranceProbe />
      </>,
    );
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(controlledAnimations).toHaveLength(0);
  });

  it("cancels a playing entrance when its task leaves the front and does not replay it", () => {
    installLayoutRects();
    const tabId = makeEntrance(sentBox());
    const { queryByTestId, rerender } = render(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId={tabId} />
      </>,
    );
    expect(queryByTestId("task-entrance")).not.toBeNull();
    expect(controlledAnimations).toHaveLength(3);

    rerender(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId="another-task" />
      </>,
    );
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(
      controlledAnimations.every((animation) => animation.playState === "idle"),
    ).toBe(true);

    rerender(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId={tabId} />
      </>,
    );
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(controlledAnimations).toHaveLength(3);
  });

  it.each([
    ["Panel animations off", false, 100],
    ["Panel animation duration zero", true, 0],
  ])("leaves no layer when %s", (_label, enabled, duration) => {
    useThemeLibraryStore.setState({
      panelAnimations: enabled,
      panelAnimationDuration: duration,
    });
    const tabId = makeEntrance(null);
    const { queryByTestId, getByTestId } = render(
      <>
        {taskSurface(tabId)}
        <TaskEntranceLayer frontTabId={tabId} />
        <EntranceProbe />
      </>,
    );
    expect(queryByTestId("task-entrance")).toBeNull();
    expect(getByTestId("entrance-state").textContent).toBe("empty");
    expect(controlledAnimations).toHaveLength(0);
  });
});
