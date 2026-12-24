import type { ReactNode } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";

/**
 * Marker every card of this family carries (`data-surface`), so a test can
 * prove a surface is drawn THROUGH this component rather than merely
 * resembling it. The family's whole guarantee is that its members share one
 * geometry by construction; a class-list comparison would pin the current
 * spelling of that geometry, this pins the construction. Its own attribute
 * rather than `data-slot`, which is the primitive's (`card`) and is what its
 * styling keys on.
 */
export const HOST_BOOT_CARD_SURFACE = "host-boot-card";

/**
 * The one shape every pre-app host surface wears when it needs an answer: the
 * gate's terminal cards and the window narrator's startup card. A launch that is
 * only waiting draws the bare mark instead (`HostBootSurface`).
 *
 * They are different React trees and one can replace another, so sharing the
 * geometry here is what keeps the card from changing shape as it does.
 *
 * `pointer-events-auto` is unconditional and inert everywhere but one place:
 * the narrator's startup layer is `pointer-events-none` so toasts and the gate
 * frame's header stay clickable through it, and this card is what re-enables
 * itself inside that layer. Stating it here rather than at that one call site
 * keeps the card a self-contained thing to drop into any layer.
 */
export function HostBootCard(props: {
  readonly children: ReactNode;
  readonly testId: string | null;
  /**
   * Extra `data-*` markers for the card element (a narration's variant and
   * cause, for tests and for a screenshot's provenance). `{}` when none.
   */
  readonly dataset: Readonly<Record<`data-${string}`, string>>;
  /**
   * Caps the card at ITS LAYER's height and scrolls it inside, for a card
   * drawn in a FIXED layer that cannot grow the page. A card in the gate frame
   * sits in a `min-h-svh` column that scrolls as a whole, so it passes `false`; the narrator's startup layer passes `true`,
   * because a failed face with the bootstrap log open can outgrow a small
   * window.
   *
   * `max-h-full`, against the layer - NOT a viewport unit. The layer starts
   * below the app header, so it is shorter than the viewport, and a cap
   * written in `svh` can exceed the space that actually exists: at the
   * supported 300% zoom on the 600px minimum window the CSS viewport is
   * ~200px, the layer ~160px, and an `85svh` card of 170px centred in it
   * overlapped the header and the window's bottom edge with its scrollable
   * controls clipped. A percentage of the layer's own content box cannot.
   * (Resolvable because the layer is a definite-height FLEX container - see
   * `StartupLayer` for why the layer is flex and not grid.)
   */
  readonly viewportCapped: boolean;
}): ReactNode {
  const testIdProps =
    props.testId === null ? {} : { "data-testid": props.testId };
  return (
    <Card
      {...props.dataset}
      // The roomy size, because this card is a calm centred surface with one
      // short line in it - `default`'s 16px vertical inset reads as cramped
      // here. It replaces the `py-6` the content used to add on top of that,
      // which was the same request made as a restyle.
      size="lg"
      {...testIdProps}
      data-surface={HOST_BOOT_CARD_SURFACE}
      role="status"
      aria-live="polite"
      className={cn(
        "pointer-events-auto w-full max-w-sm shadow-sm",
        props.viewportCapped ? "max-h-full overflow-y-auto" : null,
      )}
    >
      {/* Centred, and narrow: a wide box with a left-aligned line leaves most of
          the card empty to the right. */}
      <CardContent className="flex flex-col items-center gap-4 text-center">
        {props.children}
      </CardContent>
    </Card>
  );
}
