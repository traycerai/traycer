import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useComposerEditorOverflow } from "@/components/home/composer/use-composer-editor-overflow";

interface EditorMetrics {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  scrollHeightReads: number;
  clientHeightReads: number;
}

class ControllableResizeObserver {
  static instances: ControllableResizeObserver[] = [];
  readonly observed = new Set<Element>();
  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ControllableResizeObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }

  trigger(target: Element): void {
    if (!this.observed.has(target)) return;
    this.callback([], this);
  }
}

function attachMetrics(
  editor: HTMLElement,
  initial: {
    readonly scrollHeight: number;
    readonly clientHeight: number;
    readonly scrollTop: number;
  },
): EditorMetrics {
  const metrics: EditorMetrics = {
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    scrollTop: initial.scrollTop,
    scrollHeightReads: 0,
    clientHeightReads: 0,
  };
  Object.defineProperty(editor, "scrollHeight", {
    configurable: true,
    get() {
      metrics.scrollHeightReads += 1;
      return metrics.scrollHeight;
    },
  });
  Object.defineProperty(editor, "clientHeight", {
    configurable: true,
    get() {
      metrics.clientHeightReads += 1;
      return metrics.clientHeight;
    },
  });
  Object.defineProperty(editor, "scrollTop", {
    configurable: true,
    get() {
      return metrics.scrollTop;
    },
    set(value: number) {
      metrics.scrollTop = value;
    },
  });
  return metrics;
}

function Harness(props: {
  readonly enabled: boolean;
  readonly tick: number;
  readonly showEditor: boolean;
}) {
  const { ref, overflows, scrollFade } = useComposerEditorOverflow(
    props.enabled,
  );
  return (
    <div
      ref={ref}
      data-testid="frame"
      data-tick={String(props.tick)}
      data-overflows={String(overflows)}
      data-fade={scrollFade}
    >
      {props.showEditor ? (
        <div data-composer-editor="" data-testid="editor">
          <div className="ProseMirror" data-testid="content" />
        </div>
      ) : null}
    </div>
  );
}

describe("useComposerEditorOverflow", () => {
  const originalResizeObserver = globalThis.ResizeObserver;

  beforeEach(() => {
    ControllableResizeObserver.instances = [];
    globalThis.ResizeObserver = ControllableResizeObserver;
  });

  afterEach(() => {
    cleanup();
    globalThis.ResizeObserver = originalResizeObserver;
    vi.restoreAllMocks();
  });

  it("reads layout once on mount and zero times during unrelated re-renders", () => {
    const view = render(<Harness enabled tick={0} showEditor />);
    const editor = screen.getByTestId("editor");
    const metrics = attachMetrics(editor, {
      scrollHeight: 240,
      clientHeight: 100,
      scrollTop: 0,
    });

    // Trigger an initial observer pass with the instrumented editor metrics.
    act(() => {
      for (const observer of ControllableResizeObserver.instances) {
        observer.trigger(editor);
      }
    });
    const frame = screen.getByTestId("frame");
    expect(frame.dataset.overflows).toBe("true");
    expect(frame.dataset.fade).toBe("bottom");

    const readsBefore = metrics.scrollHeightReads + metrics.clientHeightReads;
    for (let tick = 1; tick <= 5; tick += 1) {
      view.rerender(<Harness enabled tick={tick} showEditor />);
    }
    const readsAfter = metrics.scrollHeightReads + metrics.clientHeightReads;
    expect(readsAfter).toBe(readsBefore);
  });

  it("updates on scroll, inner content resize while editor is capped, and enabled transitions", () => {
    const view = render(<Harness enabled={false} tick={0} showEditor />);
    const editor = screen.getByTestId("editor");
    const content = screen.getByTestId("content");
    const metrics = attachMetrics(editor, {
      scrollHeight: 240,
      clientHeight: 100,
      scrollTop: 0,
    });

    // Enabling seeds synchronously in layout before paint (frame 1 exact).
    view.rerender(<Harness enabled tick={1} showEditor />);
    const frame = screen.getByTestId("frame");
    expect(frame.dataset.overflows).toBe("true");
    expect(frame.dataset.fade).toBe("bottom");

    // Both editor and its inner scroll content child are observed.
    const observer = ControllableResizeObserver.instances.at(-1);
    expect(observer?.observed.has(frame)).toBe(true);
    expect(observer?.observed.has(editor)).toBe(true);
    expect(observer?.observed.has(content)).toBe(true);

    // Scrolling updates fade direction.
    metrics.scrollTop = 40;
    act(() => {
      editor.dispatchEvent(new Event("scroll"));
    });
    expect(frame.dataset.fade).toBe("both");

    metrics.scrollTop = 140;
    act(() => {
      editor.dispatchEvent(new Event("scroll"));
    });
    expect(frame.dataset.fade).toBe("top");

    // Inner content resizing while outer editor clientHeight stays capped
    // (e.g., uiFontSize / theme change) updates overflow mask.
    metrics.scrollHeight = 90;
    metrics.scrollTop = 0;
    act(() => {
      observer?.trigger(content);
    });
    expect(frame.dataset.overflows).toBe("false");
    expect(frame.dataset.fade).toBe("none");

    // Disabling clears output immediately without reading layout on render.
    metrics.scrollHeight = 240;
    act(() => {
      observer?.trigger(content);
    });
    expect(frame.dataset.overflows).toBe("true");

    const readsBeforeDisable =
      metrics.scrollHeightReads + metrics.clientHeightReads;
    view.rerender(<Harness enabled={false} tick={2} showEditor />);
    expect(frame.dataset.overflows).toBe("false");
    expect(frame.dataset.fade).toBe("none");
    expect(metrics.scrollHeightReads + metrics.clientHeightReads).toBe(
      readsBeforeDisable,
    );
  });

  it("tracks an editor that mounts late via MutationObserver", async () => {
    const view = render(<Harness enabled tick={0} showEditor={false} />);
    const frame = screen.getByTestId("frame");
    expect(frame.dataset.overflows).toBe("false");

    view.rerender(<Harness enabled tick={1} showEditor />);
    const editor = screen.getByTestId("editor");
    const content = screen.getByTestId("content");
    attachMetrics(editor, {
      scrollHeight: 200,
      clientHeight: 100,
      scrollTop: 0,
    });
    // Flush MutationObserver microtask after late editor insertion.
    await act(async () => {
      await Promise.resolve();
    });
    const observer = ControllableResizeObserver.instances.at(-1);
    expect(observer?.observed.has(editor)).toBe(true);
    expect(observer?.observed.has(content)).toBe(true);
    expect(frame.dataset.overflows).toBe("true");
    expect(frame.dataset.fade).toBe("bottom");
  });
});
