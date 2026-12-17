import { cn } from "@/lib/utils";

/** A reference can identify something even when the viewer cannot open it. */
export const REFERENCE_CHIP =
  "inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/10 px-1.5 py-0.5 align-baseline text-ui-sm font-medium text-primary";

export const REFERENCE_CHIP_BUTTON = cn(
  REFERENCE_CHIP,
  "mx-0.25 max-w-[min(26rem,80vw)] transition-colors hover:bg-primary/15 hover:text-primary focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
);
