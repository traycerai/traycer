import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// The same three axes as `Input`, and for the same measured reasons - see the
// note at the top of `input.tsx`. `bare` additionally cancels the resize grip
// and carries the `py-2` an embedded control needs to sit on the group's
// centre line, because a bare textarea only ever appears inside a box drawn by
// something else.
const textareaVariants = cva(
  "field-sizing-content flex min-h-16 w-full rounded-md border border-input bg-transparent transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
  {
    variants: {
      variant: {
        default: "",
        bare: "resize-none rounded-none border-0 bg-transparent py-2 ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent",
      },
      size: {
        default: "px-2.5 py-2 text-ui md:text-ui-sm",
        sm: "px-2.5 py-2 text-ui-sm",
        xs: "px-2 py-1.5 text-ui-xs",
        // As tall as an `Input` until its text wraps, for a field that takes
        // one long line.
        line: "min-h-8 resize-none overflow-hidden px-2.5 py-1.25 text-ui wrap-anywhere md:text-ui-sm",
        // Match the editor's Appearance code size for long documents
        // (`--text-code-sm`, default 12px). Keep size independent of
        // `font="mono"` so short fields can use `sm` or `xs`.
        code: "px-2.5 py-2 text-code-sm",
      },
      font: {
        sans: "",
        mono: "font-mono",
      },
    },
    defaultVariants: { variant: "default", size: "default", font: "sans" },
  },
);

function Textarea({
  className,
  variant,
  size,
  font,
  ...props
}: React.ComponentProps<"textarea"> & VariantProps<typeof textareaVariants>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(textareaVariants({ variant, size, font }), className)}
      {...props}
    />
  );
}

export { Textarea };
