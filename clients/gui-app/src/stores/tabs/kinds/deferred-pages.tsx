import { useEffect, type ReactNode } from "react";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
import { HoldLaunchCover } from "@/lib/launch/launch-cover";
import { DelayedRoutePendingScreen } from "@/components/loading/route-pending-screen";
import {
  draftSurfaceProvider,
  epicSurface,
  landingDraftSurface,
} from "@/stores/tabs/kinds/surface-code";

export function EpicPage(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const loaded = epicSurface.useLoaded();
  const { visible, focused } = useTabSurfaceActivity();
  return (
    <>
      {/* The pending screen is silent, and the task cannot say it is loading
          until its code is here. */}
      {!loaded && visible && focused ? (
        <span role="status" className="sr-only">
          Loading task…
        </span>
      ) : null}
      <PagePendingScreen loaded={loaded} />
      <epicSurface.Component epicId={props.epicId} tabId={props.tabId} />
    </>
  );
}

export function DraftPage(props: { readonly draftId: string }): ReactNode {
  const providerLoaded = draftSurfaceProvider.useLoaded();
  const surfaceLoaded = landingDraftSurface.useLoaded();
  const loaded = providerLoaded && surfaceLoaded;
  // A mount ahead of the warm-up loads both halves at once rather than the
  // surface only after the provider; a failed load reaches the boundary
  // through the surface's own render.
  useEffect(() => {
    landingDraftSurface.preload().catch(() => undefined);
  }, []);
  return (
    <>
      <PagePendingScreen loaded={loaded} />
      <draftSurfaceProvider.Component draftId={props.draftId}>
        <landingDraftSurface.Component />
      </draftSurfaceProvider.Component>
    </>
  );
}

/**
 * A `deferredComponent` never suspends, so the tab host's `Suspense` fallback
 * does not come for these pages. As with the fallback, a hidden tab's delay
 * starts when the person opens the tab.
 */
function PagePendingScreen(props: { readonly loaded: boolean }): ReactNode {
  const { visible } = useTabSurfaceActivity();
  if (props.loaded || !visible) return null;
  return (
    <>
      <HoldLaunchCover />
      <DelayedRoutePendingScreen />
    </>
  );
}
