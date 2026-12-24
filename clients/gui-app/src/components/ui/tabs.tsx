import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Tabs as TabsPrimitive } from "radix-ui";

import { CONTROL_TRANSITION } from "@/components/ui/control-transition";
import { cn } from "@/lib/utils";

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-[orientation=horizontal]:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-0.75 text-muted-foreground group-data-[orientation=vertical]/tabs:h-fit group-data-[orientation=vertical]/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-foreground/8",
        scope:
          "relative grid max-w-full shrink-0 grid-cols-[1fr_2fr_3fr] rounded-lg bg-foreground/4 p-0.5",
        // The RULE the strip sits on is part of this variant, not the
        // caller's. Every one of the four `line` lists in the app drew it by
        // hand and they disagreed - `border-border/60` three times and
        // `border-border` once, `pb-1.5` twice and `pb-2` once - while
        // `rounded-none` and `px-0` were restates of what the variant already
        // implies. A `line` list is a strip above a rule; a `default` one is a
        // filled track.
        line: "gap-1 rounded-none border-b border-border/60 bg-transparent px-0 pb-1.5",
        // Tabs in one row with other controls, on a rule the whole row draws.
        // Its triggers take the `row` variant.
        row: "items-stretch justify-start gap-5 rounded-none bg-transparent p-0",
      },
      size: {
        scope: "h-8",
        default: "group-data-[orientation=horizontal]/tabs:h-8",
        sm: "group-data-[orientation=horizontal]/tabs:h-7",
        // A row of icon tabs in a narrow column, drawn as the sidebar rail
        // draws its panels: one tile per tab, from the leading edge, and the
        // row stays on one line, its tiles giving up width before it wraps.
        // Its triggers take the `icon` variant.
        icon: "w-full flex-nowrap justify-start px-2",
        // Tabs as wide as their labels, from the leading edge, in a strip no
        // wider than the pane. A roomy page stays compact; labels that do not
        // fit one line wrap, and the strip grows with those rows so a count is
        // not clipped under the rule.
        wrap: "h-auto max-w-full min-w-0 flex-wrap justify-start",
        row: "h-10 min-w-0",
        // Tabs that say what they hold, each with its `detail` under its
        // label, in a `TabsRow`. A narrow row tightens the gap, then drops
        // the details, all of them at once. The rule is as long as the ROW, so
        // it runs on under an action beside the tabs: drawn in the list's own
        // bottom border, which is one list wide.
        lines:
          "relative h-auto max-w-full min-w-0 flex-wrap items-start justify-start gap-4 border-transparent after:absolute after:-bottom-px after:left-0 after:h-px after:w-[calc(100cqw)] after:bg-border/60 @max-3xl/tabs-row:gap-2 @max-[37.75rem]/tabs-row:gap-1",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * The row a `lines` list stands in: the strip, then what acts on the open tab,
 * on a line of its own where the two do not fit one. The list measures itself
 * by this row, so a `lines` list needs one around it.
 */
function TabsRow({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="tabs-row"
      className={cn(
        "@container/tabs-row flex flex-wrap items-center gap-2",
        className,
      )}
      {...props}
    />
  );
}

function TabsList({
  className,
  variant = "default",
  size = "default",
  indicatorIndex,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.List> &
  VariantProps<typeof tabsListVariants> & {
    readonly indicatorIndex?: number;
  }) {
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      data-size={size}
      className={cn(tabsListVariants({ variant, size }), className)}
      {...props}
    >
      {variant === "scope" ? (
        <span
          aria-hidden="true"
          data-slot="tabs-indicator"
          className="pointer-events-none absolute inset-y-0.5 left-0.5 rounded-md bg-foreground/12 transition-[transform,width] duration-160 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          // All has no badge; give Tasks and Messages room for their counts.
          // The 1:2:3 columns keep the indicator geometry entirely in CSS.
          style={{
            width: `calc((100% - 4px) * ${((indicatorIndex ?? 0) + 1) / 6})`,
            transform: `translateX(${(indicatorIndex ?? 0) * 50}%)`,
          }}
        />
      ) : null}
      {children}
    </TabsPrimitive.List>
  );
}

/**
 * The rail's tile, in an `icon` list: quiet until pointed at or chosen. A
 * chosen tile takes no fill; its caller draws the rail's own underline inside
 * it. Its own class string, as `scope`'s is, so a plain tab carries none of
 * the tile's states for a surface restyling plain tabs to undo.
 */
const ICON_TRIGGER_CLASS = `relative inline-flex h-9 min-w-6 flex-[0_1_2.25rem] items-center justify-center rounded-md border border-transparent p-0 text-muted-foreground ${CONTROL_TRANSITION} hover:bg-foreground/5 hover:text-foreground active:press-scrim focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 data-[state=active]:text-foreground data-[state=active]:hover:bg-transparent [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`;

/**
 * A tab in a `row` list: its underline lies on the rule of the row around it.
 * Chosen is read off `aria-selected`, not `data-state`, which a tooltip around
 * the trigger overwrites with its own. The underline is `::before`: on a phone
 * `::after` is the tab's touch area.
 */
const ROW_TRIGGER_CLASS = `relative inline-flex h-full max-w-48 min-w-0 shrink-0 items-center rounded-sm text-ui-sm font-medium whitespace-nowrap text-muted-foreground ${CONTROL_TRANSITION} before:absolute before:inset-x-0 before:-bottom-px before:h-0.5 before:bg-foreground before:opacity-0 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-selected:font-semibold aria-selected:text-foreground aria-selected:before:opacity-100`;

function TabsTrigger({
  className,
  variant,
  detail,
  children,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Trigger> & {
  readonly variant?: "scope" | "icon" | "row";
  /** What the tab holds, in a few words under its label. For a `lines` list. */
  readonly detail?: React.ReactNode;
}) {
  const detailId = React.useId();
  const detailed = detail !== undefined;
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      aria-describedby={detailed ? detailId : undefined}
      className={cn(
        variant === "icon" ? ICON_TRIGGER_CLASS : null,
        variant === "row" ? ROW_TRIGGER_CLASS : null,
        variant === "scope"
          ? "relative z-1 inline-flex min-h-7 min-w-0 items-center justify-center gap-1 rounded-md px-2 py-1 text-ui-xs whitespace-nowrap text-muted-foreground transition-colors duration-120 hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-1 focus-visible:outline-ring data-[state=active]:font-semibold data-[state=active]:text-foreground"
          : null,
        variant === undefined
          ? cn(
              `relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-ui-sm font-medium whitespace-nowrap text-foreground/60 ${CONTROL_TRANSITION} group-data-[orientation=vertical]/tabs:w-full group-data-[orientation=vertical]/tabs:justify-start hover:text-foreground active:press-scrim focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-1 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 dark:text-muted-foreground dark:hover:text-foreground group-data-[variant=default]/tabs-list:data-[state=active]:shadow-sm group-data-[variant=line]/tabs-list:data-[state=active]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`,
              "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:border-transparent dark:group-data-[variant=line]/tabs-list:data-[state=active]:bg-transparent",
              "data-[state=active]:bg-background data-[state=active]:text-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground",
              "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-[orientation=horizontal]/tabs:after:inset-x-0 group-data-[orientation=horizontal]/tabs:after:-bottom-1.25 group-data-[orientation=horizontal]/tabs:after:h-0.5 group-data-[orientation=vertical]/tabs:after:inset-y-0 group-data-[orientation=vertical]/tabs:after:-right-1 group-data-[orientation=vertical]/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-[state=active]:after:opacity-100",
              // The compact strip, read off the LIST so a tab bar cannot be half one
              // size and half the other. Five triggers across three surfaces wrote
              // `text-ui-xs`, two of them with `px-2.5 py-0` beside it.
              "group-data-[size=sm]/tabs-list:px-2.5 group-data-[size=sm]/tabs-list:py-0 group-data-[size=sm]/tabs-list:text-ui-xs",
              // A wrapping strip sizes to its labels. flex-1 would shrink
              // them onto one line instead of wrapping, and the full-height
              // trigger would stretch each wrapped row to the whole strip.
              "group-data-[size=wrap]/tabs-list:h-auto group-data-[size=wrap]/tabs-list:flex-none",
              "group-data-[size=lines]/tabs-list:h-auto group-data-[size=lines]/tabs-list:flex-none group-data-[size=lines]/tabs-list:flex-col group-data-[size=lines]/tabs-list:items-start group-data-[size=lines]/tabs-list:gap-0",
            )
          : null,
        className,
      )}
      {...props}
    >
      {detailed ? (
        <>
          <span>{children}</span>
          <span
            id={detailId}
            // Kept out of the tab's name, and of the panel's that is named by
            // it, so both stay short: the detail is the tab's description.
            aria-hidden
            className="text-ui-xs font-normal text-muted-foreground @max-[37.75rem]/tabs-row:hidden"
          >
            {detail}
          </span>
        </>
      ) : (
        children
      )}
    </TabsPrimitive.Trigger>
  );
}

function TabsContent({
  className,
  ...props
}: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return (
    <TabsPrimitive.Content
      data-slot="tabs-content"
      className={cn("flex-1 text-ui-sm outline-none", className)}
      {...props}
    />
  );
}

export { Tabs, TabsRow, TabsList, TabsTrigger, TabsContent };
