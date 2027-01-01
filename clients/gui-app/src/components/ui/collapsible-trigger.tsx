import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Collapsible as CollapsiblePrimitive } from "radix-ui";

import { cn } from "@/lib/utils";

// Radix supplies no styling. Every disclosure needs a visible focus ring,
// so the base includes it and the color transition.
//
//   - `panel` — the header strip of a chat dock panel: a full-width row with a
//     hover fill.
//   - `quiet` — a disclosure inside running text (an activity group, a
//     resolved interview): no box, a muted label that comes up to foreground
//     on hover and on focus. Symmetric `px-1` keeps the glyph clear of
//     both rounded edges so it doesn't look clipped.
const collapsibleTriggerVariants = cva(
  "gap-2 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
  {
    variants: {
      variant: {
        default: "",
        // muted-fill-ok: the five panels using this sit on the chat dock's
        // bg-canvas, and --canvas never equals --muted.
        panel: "px-3 py-1.5 hover:bg-muted/50",
        quiet:
          "rounded-sm px-1 py-1 text-muted-foreground hover:text-foreground focus-visible:text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function CollapsibleTrigger({
  className,
  variant,
  ...props
}: ComponentProps<typeof CollapsiblePrimitive.CollapsibleTrigger> &
  VariantProps<typeof collapsibleTriggerVariants>) {
  return (
    <CollapsiblePrimitive.CollapsibleTrigger
      data-slot="collapsible-trigger"
      className={cn(collapsibleTriggerVariants({ variant }), className)}
      {...props}
    />
  );
}

export { CollapsibleTrigger };
