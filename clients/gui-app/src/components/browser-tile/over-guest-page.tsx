import { useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  browserGuestOverlay,
  subscribeBrowserGuestOverlays,
} from "@/lib/browser-view/guest/persistent-browser-guest-host";

/**
 * Draws its children in the layer over the guest's page: anywhere in the tile
 * they would be under the page. While the guest is not mounted nothing covers
 * the tile, so they draw in place. The layer passes the pointer through to the
 * page, so children that take it say so.
 */
export function OverGuestPage(props: {
  readonly registrationId: string;
  readonly children: ReactNode;
}): ReactNode {
  const overlay = useSyncExternalStore(subscribeBrowserGuestOverlays, () =>
    browserGuestOverlay(props.registrationId),
  );
  if (overlay === null) return props.children;
  return createPortal(props.children, overlay);
}
