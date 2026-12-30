import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { isWebApp } from "@/lib/mobile-app";
import { cn } from "@/lib/utils";

// Three independent axes, each one a treatment call sites were writing by hand
// before `shadcn/no-restyle` counted them:
//
//   - `variant="bare"` — the field is drawn by something ELSE (an
//     `<InputGroup>`, a find bar's own chrome), so the input contributes the
//     caret and nothing visual. It is the exact class set `input-group-input`
//     and the two find bars were repeating.
//   - `variant="inset"` — the field sits inside a bot bubble (an agent's
//     request), and takes the corner concentric with the bubble's.
//   - `variant="title"` — a heading that can be edited in place: plain text,
//     level with what is under it, until it is pointed at or focused.
//   - `size` — this app's fields come in one HEIGHT and three type steps. The
//     base is `text-ui md:text-ui-sm`, a step larger in the phone layout; `sm`
//     opts out of it deliberately (a dialog whose whole form is compact), and
//     `xs` is the toolbar field. All follow the person's text size, so what
//     keeps an iPhone's browser from zooming in on a focused field is the 16px
//     floor in `index.css`.
//   - `font="mono"` — the VALUE is code: a path, an env var, a branch name, an
//     API key. Orthogonal to both of the above, which is why it is its own
//     axis rather than a `mono` variant.
const inputVariants = cva(
  "w-full min-w-0 rounded-md border border-input bg-transparent transition-colors outline-none read-only:text-ellipsis file:inline-flex file:h-6 file:border-0 file:bg-transparent file:text-ui-sm file:font-medium file:text-foreground placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-input/50 disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:bg-input/30 dark:disabled:bg-input/80 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40",
  {
    variants: {
      variant: {
        default: "",
        bare: "rounded-none border-0 bg-transparent ring-0 focus-visible:ring-0 disabled:bg-transparent aria-invalid:ring-0 dark:bg-transparent dark:disabled:bg-transparent",
        inset: "rounded-sm",
        // A cell of a table of fields: the table draws the lines, so the
        // field's own states are drawn inside its edge. A struck-out cell
        // strikes its text, which an input does not inherit.
        cell: "in-data-struck:line-through rounded-none border-0 bg-transparent focus-visible:ring-0 focus-visible:inset-ring-2 focus-visible:inset-ring-ring disabled:bg-transparent aria-invalid:ring-0 aria-invalid:inset-ring-1 aria-invalid:inset-ring-destructive dark:bg-transparent dark:disabled:bg-transparent",
        title:
          "-ml-2.5 border-transparent bg-transparent font-medium not-read-only:hover:border-input dark:bg-transparent",
      },
      size: {
        default: "h-8 px-2.5 py-1 text-ui md:text-ui-sm",
        sm: "h-8 px-2.5 py-1 text-ui-sm",
        xs: "h-7 px-1.5 py-1 text-ui-xs",
      },
      font: {
        sans: "",
        mono: "font-mono",
      },
    },
    defaultVariants: { variant: "default", size: "default", font: "sans" },
  },
);

// In a browser tab a password manager offers to save whatever is typed in a
// password field. This app has no password sign-in: these fields hold API keys
// and other secrets, so the three marks ask each manager to stay out.
const SECRET_FIELD_MARKS = {
  "data-1p-ignore": "",
  "data-lpignore": "true",
  "data-bwignore": "",
};

function Input({
  className,
  type,
  variant,
  size,
  font,
  ...props
}: Omit<React.ComponentProps<"input">, "size"> &
  VariantProps<typeof inputVariants>) {
  return (
    <input
      type={type}
      data-slot="input"
      className={cn(inputVariants({ variant, size, font }), className)}
      {...(type === "password" && isWebApp() ? SECRET_FIELD_MARKS : undefined)}
      {...props}
    />
  );
}

export { Input };
