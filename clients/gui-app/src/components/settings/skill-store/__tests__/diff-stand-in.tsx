import { useEffect, type ReactNode } from "react";

/**
 * Stands in for `@pierre/diffs`' renderer, which paints into a shadow root on
 * workers that jsdom cannot read. It shows the unified patch the page built, so
 * a test sees which lines each side lost or gained, and like the real one it
 * tells `onDrawn` once that is on screen.
 */
export function DiffStandIn(props: {
  readonly patch: string;
  readonly onDrawn?: () => void;
}): ReactNode {
  const { onDrawn } = props;
  useEffect(() => {
    onDrawn?.();
  }, [onDrawn]);
  return <pre data-testid="diff-patch">{props.patch}</pre>;
}

export function DiffFrameStandIn(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <div>{props.children}</div>;
}
