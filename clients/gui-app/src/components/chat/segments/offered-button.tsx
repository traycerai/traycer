import type { ComponentProps, ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { Offer } from "./answer-offer";

/**
 * An answer on a request card. It has its place from the first draw: disabled
 * while the app reads whether it is offered, and out of sight once it is not.
 * So no answer ever lands where a person is about to press another.
 */
export function OfferedButton({
  offer,
  disabled,
  className,
  ...button
}: ComponentProps<typeof Button> & { readonly offer: Offer }): ReactNode {
  const gone = offer === "gone";
  return (
    <Button
      {...button}
      type="button"
      className={cn(className, gone && "invisible")}
      aria-hidden={gone ? true : undefined}
      disabled={disabled === true || offer !== "ready"}
    />
  );
}
