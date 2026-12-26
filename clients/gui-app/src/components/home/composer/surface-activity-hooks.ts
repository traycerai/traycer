import { use, useContext, useDeferredValue } from "react";
import {
  ListsAskedApartContext,
  SurfaceActivityContext,
} from "@/components/home/composer/surface-activity-context-internal";
import type { QueryActivityOptions } from "@/hooks/harnesses/use-gui-harness-catalog";

/** See `SurfaceActivityProvider`. Defaults to `true` with no provider. */
export function useSurfaceActivity(): boolean {
  return useContext(SurfaceActivityContext);
}

/**
 * How a composer reads a host list while `active`: it asks and follows, or
 * only follows where `ChatComposerListReads` asks for it. A list read this way
 * must be asked there too, or a chat never gets it.
 */
export function useListActivity(active: boolean): QueryActivityOptions {
  const askedApart = use(ListsAskedApartContext);
  return { enabled: active && !askedApart, subscribed: active };
}

/**
 * `active`, but it turns on at a lower priority than the switch that shows the
 * surface. It turns off in the very draw that hides the surface, so a provider
 * or folder that changes at that moment is not asked for behind the screen.
 */
export function useDeferredStart(active: boolean): boolean {
  const started = useDeferredValue(active);
  return active && started;
}
