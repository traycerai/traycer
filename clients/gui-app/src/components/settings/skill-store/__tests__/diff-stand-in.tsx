import type { ReactNode } from "react";

/**
 * Stands in for `@pierre/diffs`' renderer, which paints into a shadow root on
 * workers that jsdom cannot read. It shows the unified patch the page built, so
 * a test sees which lines each side lost or gained.
 */
export function DiffStandIn(props: { readonly patch: string }): ReactNode {
  return <pre data-testid="diff-patch">{props.patch}</pre>;
}

export function DiffFrameStandIn(props: {
  readonly children: ReactNode;
}): ReactNode {
  return <div>{props.children}</div>;
}
