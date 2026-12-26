import { PendingLaunch } from "@/components/host/host-boot-surface";
import { useEffect, type ReactNode } from "react";
import { useTabSurfaceActivity } from "@/components/layout/tab-surface-activity-hooks";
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
      {!loaded && visible && focused ? (
        <PendingLaunch
          key={JSON.stringify([props.epicId, props.tabId])}
          target={props}
          fallback={<DelayedRoutePendingScreen />}
        />
      ) : (
        <PagePendingScreen loaded={loaded} />
      )}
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
  return props.loaded || !visible ? null : <DelayedRoutePendingScreen />;
}
