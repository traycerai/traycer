import type { ComponentProps, ReactNode } from "react";
import { ActionToastContent } from "@/components/layout/bridges/action-toast-content";
import { useOffersBehindSettings } from "@/lib/toast/offers-behind-settings";

/**
 * An offer nobody asked for. While Settings is on screen its whole card is
 * hidden (`sonner.css`), so it covers no control there. That neither answers
 * nor dismisses it: it stands again afterwards.
 */
export function OfferToastContent(
  props: ComponentProps<typeof ActionToastContent>,
): ReactNode {
  const behind = useOffersBehindSettings((state) => state.behind);
  return (
    <div data-offer-behind={behind}>
      <ActionToastContent {...props} />
    </div>
  );
}
