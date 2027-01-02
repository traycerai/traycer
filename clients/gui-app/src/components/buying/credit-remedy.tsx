import type { ReactNode } from "react";
import { useBuyingOffer } from "@/hooks/buying/use-buying-offer";
import { ADD_CREDIT_ON_WEBSITE } from "@/lib/buying/buying-offer";

/**
 * A button that leads to buying credit, as far as this app may show it: the
 * button, the words that stand in for it, or nothing.
 */
export function CreditRemedy(props: {
  readonly children: ReactNode;
}): ReactNode {
  const offer = useBuyingOffer();
  if (offer === "link") return props.children;
  return offer === "words" ? (
    <span className="text-ui-xs text-muted-foreground">
      {ADD_CREDIT_ON_WEBSITE}
    </span>
  ) : null;
}
