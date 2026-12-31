import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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
        <div
          className="ProseMirror"
          data-composer-editor=""
          data-testid="editor"
        >
          <p data-testid="first" />
          <p data-testid="last" />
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

  it("reads no layout in a draw that has nothing to do with it", () => {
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

  it("updates on scroll, on a resize of any paragraph while the editor is at its cap, and as it is turned off and on", () => {
    const view = render(<Harness enabled={false} tick={0} showEditor />);
    const editor = screen.getByTestId("editor");
    const first = screen.getByTestId("first");
    const last = screen.getByTestId("last");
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

    const observer = ControllableResizeObserver.instances.at(-1);
    expect(observer?.observed).toEqual(new Set([frame, editor, first, last]));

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

    // Another font can wrap the last paragraph alone, and the editor keeps its
    // capped size.
    metrics.scrollHeight = 90;
    metrics.scrollTop = 0;
    act(() => {
      observer?.trigger(last);
    });
    expect(frame.dataset.overflows).toBe("false");
    expect(frame.dataset.fade).toBe("none");

    // Disabling clears output immediately without reading layout on render.
    metrics.scrollHeight = 240;
    act(() => {
      observer?.trigger(first);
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

  it("follows an editor that arrives after the frame, and the paragraphs that come and go in it", async () => {
    const view = render(<Harness enabled tick={0} showEditor={false} />);
    const frame = screen.getByTestId("frame");
    expect(frame.dataset.overflows).toBe("false");

    view.rerender(<Harness enabled tick={1} showEditor />);
    const editor = screen.getByTestId("editor");
    attachMetrics(editor, {
      scrollHeight: 200,
      clientHeight: 100,
      scrollTop: 0,
    });
    await waitFor(() => expect(frame.dataset.fade).toBe("bottom"));
    const observer = ControllableResizeObserver.instances.at(-1);
    const observed = (): ReadonlySet<Element> | undefined => observer?.observed;
    const first = screen.getByTestId("first");
    const last = screen.getByTestId("last");
    expect(observed()).toEqual(new Set([frame, editor, first, last]));

    const added = document.createElement("p");
    editor.append(added);
    await waitFor(() =>
      expect(observed()).toEqual(new Set([frame, editor, first, last, added])),
    );
    added.remove();
    await waitFor(() =>
      expect(observed()).toEqual(new Set([frame, editor, first, last])),
    );
  });

  it("draws the new fade after an observer younger than its own was told of the text", async () => {
    render(<Harness enabled tick={0} showEditor />);
    const frame = screen.getByTestId("frame");
    const editor = screen.getByTestId("editor");
    const metrics = attachMetrics(editor, {
      scrollHeight: 100,
      clientHeight: 100,
      scrollTop: 0,
    });
    // ProseMirror's own, when the editor was made after the frame.
    const fadeAsToldOfText: Array<string | undefined> = [];
    const younger = new MutationObserver(() => {
      fadeAsToldOfText.push(frame.dataset.fade);
    });
    younger.observe(editor, { characterData: true, subtree: true });

    const text = document.createTextNode("One line");
    screen.getByTestId("last").append(text);
    metrics.scrollHeight = 240;
    text.data = "A longer text";
    await waitFor(() => expect(frame.dataset.fade).toBe("bottom"));
    younger.disconnect();
    expect(fadeAsToldOfText).toEqual(["none"]);
  });
});
