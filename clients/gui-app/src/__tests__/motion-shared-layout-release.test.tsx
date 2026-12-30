import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  domMax,
  frame,
  frameData,
  LazyMotion,
  MotionGlobalConfig,
  visualElementStore,
} from "motion/react";
import * as m from "motion/react-m";

type ProjectionNode = {
  readonly root: ProjectionRoot;
  readonly resumeFrom: ProjectionNode | undefined;
};

type ProjectionRoot = {
  readonly instance: Window | undefined;
  readonly sharedNodes: Map<string, NodeStack>;
  readonly updateBlockedByResize: boolean;
};

type NodeStack = {
  readonly members: readonly ProjectionNode[];
  readonly lead: ProjectionNode | undefined;
};

const LAYOUT_ID = "notification-row";

function projectionFor(element: HTMLElement): ProjectionNode {
  const visual = visualElementStore.get(element) as
    | { readonly projection?: ProjectionNode }
    | undefined;
  const projection = visual?.projection;
  if (!projection) throw new Error("Motion did not create a projection node");
  return projection;
}

function Row(props: { readonly onMount: (node: ProjectionNode) => void }) {
  return (
    <LazyMotion features={domMax}>
      <m.li
        layout="position"
        layoutId={LAYOUT_ID}
        ref={(element) => {
          if (element) props.onMount(projectionFor(element));
        }}
      >
        Notification
      </m.li>
    </LazyMotion>
  );
}

/** Motion holds updates for this long after the window's width changes. */
const RESIZE_HOLD_MS = 250;

/** Moves Motion's own clock and runs its next frame to the end. */
function motionFrame(elapsedMs: number): Promise<void> {
  frameData.timestamp += elapsedMs;
  return new Promise((resolve) => {
    frame.postRender(() => resolve());
  });
}

beforeEach(() => {
  MotionGlobalConfig.useManualTiming = true;
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  MotionGlobalConfig.useManualTiming = false;
});

describe("motion-dom shared layout release", () => {
  it("clears a closed row's resume chain while resize blocks layout updates", async () => {
    const resizeListener = vi.spyOn(window, "addEventListener");
    const width = vi.spyOn(window, "innerWidth", "get");
    const initialWidth = window.innerWidth;
    const mounted: ProjectionNode[] = [];
    const view = render(<Row onMount={(node) => mounted.push(node)} />);
    const root = mounted[0].root;

    expect(root.instance).toBe(window);
    expect(resizeListener.mock.calls.some(([type]) => type === "resize")).toBe(
      true,
    );
    await motionFrame(16);

    for (let cycle = 0; cycle < 3; cycle += 1) {
      width.mockReturnValue(initialWidth + cycle + 1);
      window.dispatchEvent(new Event("resize"));
      expect(root.updateBlockedByResize).toBe(true);

      const previousMountCount = mounted.length;
      view.rerender(null);
      expect(mounted[previousMountCount - 1].resumeFrom).toBeUndefined();

      await motionFrame(RESIZE_HOLD_MS);
      expect(root.updateBlockedByResize).toBe(false);
      view.rerender(<Row onMount={(node) => mounted.push(node)} />);
      expect(mounted[previousMountCount].resumeFrom).toBe(
        mounted[previousMountCount - 1],
      );
      expect(mounted[previousMountCount].root).toBe(root);
      // The mount's own update has to run before the next resize blocks it.
      await motionFrame(16);
    }
  });

  it("releases a closed row stack before the next opening", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 120, 32),
    );
    const mounted: ProjectionNode[] = [];
    const view = render(<Row onMount={(node) => mounted.push(node)} />);
    const root = mounted[0].root;

    for (let cycle = 0; cycle < 3; cycle += 1) {
      view.rerender(null);
      await motionFrame(16);
      expect(root.sharedNodes.has(LAYOUT_ID)).toBe(false);

      const previousMountCount = mounted.length;
      view.rerender(<Row onMount={(node) => mounted.push(node)} />);
      const reopened = mounted[previousMountCount];
      expect(reopened.resumeFrom).toBeUndefined();
      expect(reopened.root).toBe(root);
    }
  });

  it("hands off a shared layout to a replacement in the same commit", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 120, 32),
    );
    const mounted: ProjectionNode[] = [];
    const view = render(<Row onMount={(node) => mounted.push(node)} />);
    const previous = mounted[0];
    let replacement: ProjectionNode | undefined;

    view.rerender(
      <LazyMotion features={domMax}>
        <m.li
          key="replacement"
          layout="position"
          layoutId={LAYOUT_ID}
          ref={(element) => {
            if (element) replacement = projectionFor(element);
          }}
        >
          Notification
        </m.li>
      </LazyMotion>,
    );

    expect(replacement?.resumeFrom).toBe(previous);
  });

  it("retains only the last row across rapid replacements during resize", async () => {
    const mounted: ProjectionNode[] = [];
    const onMount = (node: ProjectionNode) => mounted.push(node);
    const view = render(<Row key="A" onMount={onMount} />);
    const [a] = mounted;
    await motionFrame(16);

    vi.spyOn(window, "innerWidth", "get").mockReturnValue(
      window.innerWidth + 1,
    );
    window.dispatchEvent(new Event("resize"));
    expect(a.root.updateBlockedByResize).toBe(true);

    // Two commits before the next frame, while Motion cannot clear snapshots.
    view.rerender(<Row key="B" onMount={onMount} />);
    const b = mounted[1];
    expect(b.resumeFrom).toBe(a);
    view.rerender(<Row key="C" onMount={onMount} />);
    const c = mounted[2];
    expect(c.resumeFrom).toBe(b);
    expect(b.resumeFrom).toBeUndefined();

    await motionFrame(RESIZE_HOLD_MS);
  });
});
