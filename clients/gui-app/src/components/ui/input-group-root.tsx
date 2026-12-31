import type { ComponentProps } from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// A softer fill and larger radius distinguish `search` filters from form
// fields. The base has no shadow and `InputGroupAddon` supplies `pl-2`
// for `inline-start`.
const inputGroupVariants = cva(
  "group/input-group relative m-0 flex h-8 w-full min-w-0 items-center rounded-md border border-input p-0 transition-colors outline-none in-data-[slot=combobox-content]:focus-within:border-inherit in-data-[slot=combobox-content]:focus-within:ring-0 has-disabled:bg-input/50 has-disabled:opacity-50 has-[[data-slot=input-group-control]:focus-visible]:border-ring has-[[data-slot=input-group-control]:focus-visible]:ring-3 has-[[data-slot=input-group-control]:focus-visible]:ring-ring/50 has-[[data-slot][aria-invalid=true]]:border-destructive has-[[data-slot][aria-invalid=true]]:ring-3 has-[[data-slot][aria-invalid=true]]:ring-destructive/20 has-[>[data-align=block-end]]:h-auto has-[>[data-align=block-end]]:flex-col has-[>[data-align=block-start]]:h-auto has-[>[data-align=block-start]]:flex-col has-[>textarea]:h-auto dark:bg-input/30 dark:has-disabled:bg-input/80 dark:has-[[data-slot][aria-invalid=true]]:ring-destructive/40 has-[>[data-align=block-end]]:[&>input]:pt-3 has-[>[data-align=block-start]]:[&>input]:pb-3 has-[>[data-align=inline-end]]:[&>input]:pr-1.5 has-[>[data-align=inline-start]]:[&>input]:pl-1.5",
  {
    variants: {
      variant: {
        default: "",
        search: "rounded-lg border-input/40 bg-input/25",
        // `Input`'s own `cell`, for a cell with a button in it.
        cell: "rounded-none border-0 has-disabled:bg-transparent has-[[data-slot=input-group-control]:focus-visible]:ring-0 has-[[data-slot=input-group-control]:focus-visible]:inset-ring-2 has-[[data-slot=input-group-control]:focus-visible]:inset-ring-ring has-[[data-slot][aria-invalid=true]]:ring-0 has-[[data-slot][aria-invalid=true]]:inset-ring-1 has-[[data-slot][aria-invalid=true]]:inset-ring-destructive dark:bg-transparent dark:has-disabled:bg-transparent",
        // A filter box inside a panel HEADER: no border of its own, because
        // the header already has one, and a fill that comes up on focus.
        filter:
          "border-transparent bg-muted/25 shadow-none focus-within:bg-muted/35",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function InputGroup({
  className,
  variant,
  ...props
}: ComponentProps<"fieldset"> & VariantProps<typeof inputGroupVariants>) {
  return (
    <fieldset
      data-slot="input-group"
      className={cn(inputGroupVariants({ variant }), className)}
      {...props}
    />
  );
}

export { InputGroup };
