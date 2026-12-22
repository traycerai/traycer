import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { domMax, LazyMotion, visualElementStore } from "motion/react";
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
  const projection = visualElementStore.get(element)?.projection as
    | ProjectionNode
    | undefined;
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

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    window.requestAnimationFrame(() => resolve());
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("motion-dom shared layout release patch", () => {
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
    await nextFrame();

    for (let cycle = 0; cycle < 3; cycle += 1) {
      width.mockReturnValue(initialWidth + cycle + 1);
      window.dispatchEvent(new Event("resize"));
      await waitFor(() => {
        expect(root.updateBlockedByResize).toBe(true);
      });

      const previousMountCount = mounted.length;
      view.rerender(null);
      expect(mounted[previousMountCount - 1].resumeFrom).toBeUndefined();

      await waitFor(() => {
        expect(root.updateBlockedByResize).toBe(false);
      });
      view.rerender(<Row onMount={(node) => mounted.push(node)} />);
      expect(mounted[previousMountCount].resumeFrom).toBe(
        mounted[previousMountCount - 1],
      );
      expect(mounted[previousMountCount].root).toBe(root);
      // The mount's own update has to run before the next resize blocks it.
      await nextFrame();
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
      await waitFor(() => {
        expect(root.sharedNodes.has(LAYOUT_ID)).toBe(false);
      });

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
});
