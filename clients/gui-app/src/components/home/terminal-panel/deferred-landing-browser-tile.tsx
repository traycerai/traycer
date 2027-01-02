import type { ComponentProps, ReactNode } from "react";
import { TileErrorBoundary } from "@/components/epic-canvas/renderers/tile-error-boundary";
import { landingBrowserTile } from "@/components/late-parts";
import type { LandingBrowserTile } from "./landing-browser-tile";

/**
 * The Start Page's panel starts with the app, and few people open a browser in
 * it. A tab that cannot load leaves the panel's other tabs as they are.
 */
export function DeferredLandingBrowserTile(
  props: ComponentProps<typeof LandingBrowserTile>,
): ReactNode {
  const { instanceId } = props.tab;
  return (
    <TileErrorBoundary instanceId={instanceId} resetKey={instanceId}>
      <landingBrowserTile.Component {...props} />
    </TileErrorBoundary>
  );
}
