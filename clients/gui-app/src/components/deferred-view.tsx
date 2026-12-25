import type { ComponentType, ReactNode } from "react";
import { DeferredViewFailure } from "@/components/deferred-view-failure";
import { DelayedRoutePendingScreen } from "@/components/loading/route-pending-screen";
import { deferredCode, type DeferredComponent } from "@/lib/deferred-component";

export interface DeferredView<
  Props extends object,
> extends DeferredComponent<Props> {
  /** Whether the code is here, so that a render draws the view at once. */
  readonly isLoaded: () => boolean;
  /** As `DeferredCode.retry`. */
  readonly retry: () => void;
}

/**
 * A `deferredComponent` whose load stays inside the view. Where the view
 * belongs, a slow load shows the app's loading screen, and a failed one says so
 * and offers to load again. Everything around it goes on. An error of the
 * loaded view itself is thrown as from any component.
 *
 * `name` starts that sentence: "Settings", "This page".
 */
export function deferredView<Props extends object>(
  name: string,
  load: () => Promise<ComponentType<Props>>,
): DeferredView<Props> {
  const { useCode, preload, isLoaded, retry } = deferredCode(load);
  const Component = (props: Props): ReactNode => {
    const { component: View, failure } = useCode();
    if (failure !== null) {
      return (
        <DeferredViewFailure name={name} failure={failure} onRetry={retry} />
      );
    }
    return View === null ? <DelayedRoutePendingScreen /> : <View {...props} />;
  };
  return { Component, preload, isLoaded, retry };
}
