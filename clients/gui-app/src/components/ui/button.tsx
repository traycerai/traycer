import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { Slot } from "radix-ui";

import { CONTROL_TRANSITION } from "@/components/ui/control-transition";
import { cn } from "@/lib/utils";

/**
 * "This control is ON", in every ARIA spelling that can say it.
 *
 * `aria-pressed` is a toggle button, `aria-expanded` a disclosure,
 * `aria-checked` a `role="checkbox"` button, `aria-selected` a
 * `role="option"` row. They are one state to the person looking at the
 * screen, so they are one fill here. Only the first two were listed, which is
 * why a checkbox-role toggle and a picker row each painted
 * `bg-foreground/8` by hand instead - the list being short was the whole
 * reason.
 *
 * `aria-[checked=mixed]` is spelled out because Tailwind's `aria-checked:`
 * matches `"true"` only, and a partially-selected toggle is on.
 *
 * The fill is a foreground alpha, not `bg-accent` or `bg-muted`: a button is
 * mounted wherever its caller lives, and both of those collapse into the
 * surface on a dialog, popover or card in every preset dark theme. See the
 * raised-surface rule in AGENTS.md.
 *
 * Dark mode has its own, stronger fill: the bordered variants paint
 * `dark:bg-input/30` (white at about 4.5%), which outranks a plain
 * `aria-pressed:` utility, so an ON outline button in dark looked exactly
 * like its OFF siblings (the personal bot's question card, T121), and even
 * applied, 8% over 4.5% is no state. The `dark:aria-*:` compounds win the
 * cascade and paint a fill a person can see.
 */
const ON_STATE =
  "aria-expanded:bg-foreground/8 aria-expanded:text-foreground aria-pressed:bg-foreground/8 aria-pressed:text-foreground aria-checked:bg-foreground/8 aria-checked:text-foreground aria-[checked=mixed]:bg-foreground/8 aria-[checked=mixed]:text-foreground aria-selected:bg-foreground/8 aria-selected:text-foreground dark:aria-expanded:bg-foreground/15 dark:aria-pressed:bg-foreground/15 dark:aria-checked:bg-foreground/15 dark:aria-[checked=mixed]:bg-foreground/15 dark:aria-selected:bg-foreground/15";

/**
 * Press feedback is the shared `active:press-scrim`, never a per-variant
 * `active:bg-*`. `hover:` is media-gated to hover-capable pointers,
 * so without a press state a control is visually inert for a finger's entire
 * press - but the press state cannot be a color, because the color is not the
 * variant's to choose. Call sites override `hover:bg-*` freely, and `cn()`
 * merges their token over the variant's - but a variant `active:bg-*` has
 * nothing to merge against, so it survives and the control presses into a color
 * it never hovers. The scrim tints whatever color is actually there instead of
 * asserting one; see its definition in `index.css`.
 *
 * `aria-disabled:active:bg-none` on the base suppresses it for controls that
 * stay pointer-reactive on purpose (a disabled-looking control must not answer
 * a press); its attribute selector outranks the scrim's, so the suppression is
 * decided by specificity rather than by emit order. Natively `disabled` ones
 * need no such guard - `disabled:pointer-events-none` below means they never
 * match `:active` at all. The scrim itself is opted into per variant, not put
 * on the base, for the same reason: `link` must not carry it, and a base token
 * could only be cancelled by another `active:` utility of equal specificity,
 * which would leave the outcome to stylesheet order.
 */
const DEFAULT_BUTTON_SIZE =
  "h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2";

const INPUT_GROUP_BUTTON_SIZE = cn(
  DEFAULT_BUTTON_SIZE,
  "flex items-center gap-2 text-ui-sm shadow-none",
);

const buttonVariants = cva(
  `group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-ui-sm font-medium whitespace-nowrap ${CONTROL_TRANSITION} outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-disabled:active:bg-none aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4`,
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground active:press-scrim [a]:hover:bg-primary/80",
        // Foreground alphas per `ui/skeleton.tsx`: a button is mounted
        // wherever its caller lives, and on a dialog/popover/card surface
        // `bg-muted` is the surface's own value in every preset dark theme
        // (and in the flat light presets), so these states used to leave no
        // feedback at all there.
        //
        // The two weights are the ones this already had, not new ones:
        // hover was the weaker `bg-muted/50` in dark, expanded the solid
        // `bg-muted`. `/5` reproduces that dark hover weight almost exactly
        // (1.111 against its 1.109, averaged over the preset darks) while
        // taking the popover case from 1.000 - identical to the surface - up
        // to a visible 1.087. The `dark:*-input/*` fills stay: `--input`
        // never collapses.
        //
        // Soft-disabled (`aria-disabled`, which keeps it focusable for the
        // tooltip that says why), it keeps its resting fill under the
        // pointer, so it reads as off rather than as something to press;
        // keyboard focus still draws its ring. The attribute outranks the
        // hover fill, and the `dark:` twin outranks the dark one.
        outline: `border-border bg-background hover:bg-foreground/5 hover:text-foreground active:press-scrim dark:border-input dark:bg-input/30 dark:hover:bg-input/50 aria-disabled:hover:bg-background dark:aria-disabled:hover:bg-input/30 ${ON_STATE}`,
        // `outline`'s border with a translucent fill: a clickable ROW sitting
        // over other rows scrolling underneath it (session import's
        // already-imported task), where `outline`'s opaque `bg-background`
        // would occlude them. A row naming what is open beside it
        // (`aria-current`) takes the on state too.
        "card-row": `border-border bg-background/60 hover:bg-foreground/5 hover:text-foreground active:press-scrim dark:border-input dark:bg-input/30 dark:hover:bg-input/50 ${ON_STATE} aria-[current=true]:border-foreground/20 aria-[current=true]:bg-foreground/8 aria-[current=true]:text-foreground dark:aria-[current=true]:bg-foreground/15`,
        // A list row naming what is open beside it (`aria-current`), drawn on
        // only where the two share the width (`@2xl`): on a narrow page the
        // list stands alone, with nothing open.
        "pane-row":
          "hover:bg-foreground/5 hover:text-foreground active:press-scrim @2xl:aria-[current=true]:bg-foreground/8 @2xl:aria-[current=true]:text-foreground dark:@2xl:aria-[current=true]:bg-foreground/15",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-secondary/80 active:press-scrim aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        // Same two weights as `outline` above, and for the same reason: the
        // `dark:hover:bg-muted/50` this carried existed because `--muted`
        // lands differently per mode, which a foreground alpha is symmetric
        // across - so the weight moves into the base `hover:` rather than
        // needing a `dark:` twin, and hover stays quieter than the pressed
        // and expanded states exactly as it was.
        ghost: `hover:bg-foreground/5 hover:text-foreground active:press-scrim ${ON_STATE}`,
        // `ghost` for a menu row that opens a place: the row of the place the
        // person is in (`aria-current="page"`) takes the on state.
        "nav-row": `hover:bg-foreground/5 hover:text-foreground active:press-scrim aria-[current=page]:bg-foreground/8 aria-[current=page]:text-foreground dark:aria-[current=page]:bg-foreground/15`,
        // `ghost` with a quiet label: the toolbar / row-action button that
        // recedes until you point at it. This was written out at ~150 call
        // sites as `variant="ghost" className="text-muted-foreground
        // hover:text-foreground"`, which is why it is a variant now.
        muted: `text-muted-foreground hover:bg-foreground/5 hover:text-foreground active:press-scrim ${ON_STATE}`,
        // `outline`'s box with `muted`'s label. The two axes are independent -
        // a border is not a text colour - so a bordered toolbar button with a
        // quiet label had no way to say itself, and five call sites wrote
        // `variant="outline" className="text-muted-foreground"` instead.
        "muted-outline": `border-border bg-background text-muted-foreground hover:bg-foreground/5 hover:text-foreground active:press-scrim dark:border-input dark:bg-input/30 dark:hover:bg-input/50 ${ON_STATE}`,
        // One of a row of look-alike choices (the mascot colours): `outline`
        // whose pressed one also draws its border in the accent, because the
        // ON fill alone does not single one tile out of seven that differ
        // only in a small glyph's colour.
        swatch: `border-border bg-background hover:bg-foreground/5 hover:text-foreground active:press-scrim aria-pressed:border-primary dark:border-input dark:bg-input/30 dark:hover:bg-input/50 dark:aria-pressed:border-primary ${ON_STATE}`,
        // The two quiet destructive shapes, distinct from `destructive`
        // below, which carries a resting tint. `destructive-ghost` announces
        // the danger at rest (Delete, Remove, next to what it destroys);
        // `muted-destructive` stays quiet until pointed at (a row's trailing
        // remove affordance, where a red glyph in every row would be noise).
        "destructive-ghost":
          "text-destructive hover:bg-destructive/10 hover:text-destructive active:press-scrim",
        "muted-destructive":
          "text-muted-foreground hover:bg-destructive/10 hover:text-destructive active:press-scrim",
        // The other three status roles, same shape as `destructive-ghost` and
        // the same recipe AGENTS.md gives for the four of them: the role's
        // foreground on no fill, tinting with the role on hover. A status
        // button is a button whose ROLE is the status - "Re-run the failed
        // script", "Update available" - not a button that happens to sit next
        // to one, which takes no colour at all.
        "warning-ghost":
          "text-warning-foreground hover:bg-warning/15 active:press-scrim",
        "success-ghost":
          "text-success-foreground hover:bg-success/15 active:press-scrim",
        "info-ghost":
          "text-info-foreground hover:bg-info/15 active:press-scrim",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 active:press-scrim focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40",
        // A control ON a solid status fill (the layout editor's Customizing
        // tab): the fill's own label colour, quieter at rest.
        "on-fill":
          "text-current opacity-70 hover:bg-current/15 hover:opacity-100 active:press-scrim",
        // A place on a routing card's route line that is ALSO the control
        // that changes it: the destination a countdown is heading for, or the
        // "Choose another model…" chip beside a wait. Outlined like the static
        // `RouteChip` it sits next to (`ui/route-chip.tsx`), so the route
        // reads as two places, and tinted with the primary so the one that
        // opens a picker is told apart from the one that does not. Its icon
        // slot takes the harness glyph and its trailing slot a chevron
        // (`data-icon="inline-end"`); the `route-chip` size carries both.
        "route-chip":
          "border-primary/40 bg-primary/10 text-foreground hover:bg-primary/15 active:press-scrim aria-expanded:bg-primary/20",
        // Clickable overline heading; the focus/hover affordance stays a button.
        "section-label":
          "text-overline font-semibold tracking-wide text-muted-foreground uppercase hover:bg-foreground/5 hover:text-foreground active:press-scrim",
        // The one variant with no scrim: a link has no box to tint, so a
        // rectangle blooming behind the text reads as a rendering fault rather
        // than a press. The underline it already uses for hover is the feedback.
        link: "text-primary underline-offset-4 hover:underline active:underline",
        // `link` in the surrounding text's own colour, for a name in a line
        // that also opens what it names (a skill in the Needs approval
        // strip), where the primary would lift the name out of its line. The
        // hover underline says it can be followed.
        "plain-link":
          "text-current underline-offset-4 hover:underline active:underline",
        // A small action beside a field's label or its problem: quiet next to
        // what it belongs to, and underlined at rest, because nothing else
        // there says it can be pressed.
        "quiet-link":
          "font-normal text-muted-foreground underline underline-offset-3 hover:text-foreground",
        // `plain-link` in a list of names and figures, at the list's own
        // weight. A finger has no hover to find it by, so touch keeps the
        // underline at rest.
        "name-link":
          "font-normal text-current underline-offset-4 decoration-foreground/35 hover:underline focus-visible:underline active:underline pointer-coarse:underline",
        // `name-link` for the one thing a list or card is about: a work
        // item's title, a count that opens what it counts. Underlined at rest
        // on every pointer.
        underlined:
          "font-normal text-current underline decoration-foreground/35 underline-offset-4 hover:decoration-current",
        // A word of a heading that changes what is under it (a chart's "Cost
        // per day by harness"): the heading's own weight, underlined at rest.
        "title-word":
          "text-current underline decoration-foreground/35 underline-offset-4 hover:decoration-current aria-expanded:decoration-current",
        // The `warning` status pill as a control: a count that needs someone
        // and opens what it counts. Quiet neighbours are what make it stand
        // out, so nothing else on its surface takes a fill.
        warning:
          "border-warning/30 bg-warning/10 text-warning-foreground hover:bg-warning/20 active:press-scrim",
      },
      size: {
        default: DEFAULT_BUTTON_SIZE,
        // A 44 CSS pixel floor holds even when the app scales its root font.
        "default-touch": cn(DEFAULT_BUTTON_SIZE, "pointer-coarse:min-h-[44px]"),
        // Two lines, start-aligned: a label, and under it what else a press
        // changes.
        "two-line":
          "h-auto min-h-8 gap-1.5 px-2.5 py-1.5 text-left pointer-coarse:min-h-[44px]",
        xs: "h-6 gap-1 rounded-sm px-2 text-ui-xs in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        // One option of a segmented control: `xs` with the side padding
        // trimmed, so a three-option control and its row's label share one
        // line in the layout inspector.
        segment: "h-6 gap-1 rounded-sm px-1.5 text-ui-xs",
        // A filter chip in a short row of them, at body weight: one choice of
        // a toggle group over the list beneath it.
        pill: "h-6 gap-1 rounded-full px-2.5 text-ui-xs font-normal",
        // `pill` for a finger: one chip of a row that scrolls sideways, cut
        // short rather than filling the screen with one long name.
        chip: "h-8.5 max-w-60 gap-1.5 rounded-full px-3 text-ui-sm font-normal",
        // An icon that opens into words beside it (the chat's view eye):
        // round at rest, a pill while the words show. No gap, because the
        // words' own margin opens the space and animates with them.
        "icon-pill": "h-6 gap-0 rounded-full px-1.25",
        sm: "h-7 gap-1 rounded-sm px-2.5 text-ui-sm in-data-[slot=button-group]:rounded-md has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        // No box at all: a control that sits INSIDE a line of text (a `link`
        // variant inside a sentence, the inline "Report issue" action). Every
        // other size reserves a height and horizontal padding, which pushes
        // the surrounding text apart; these two reserve neither, so the
        // control's box is exactly its glyphs. `-xs` is the same thing one
        // step down the type ramp, mirroring `icon` / `icon-xs`.
        inline: "h-auto gap-1 p-0",
        "inline-xs":
          "h-auto gap-1 p-0 text-ui-xs [&_svg:not([class*='size-'])]:size-3",
        // A `quiet-link` beside a field's label or line. The padding above and
        // below is the room to press it.
        "field-link": "h-auto gap-1 px-0 py-1 text-[0.8125rem]/4.75",
        // `inline-xs` for a label that is a SENTENCE: a transcript notice's
        // title-and-message toggle, which must wrap on a narrow tile rather
        // than run off it. Body weight and start-aligned, because it reads as
        // the line of text it is, with no box of its own. `whitespace-normal`
        // alone does not wrap it: the base keeps every button `shrink-0` at
        // its intrinsic width, so this size gives that back (`min-w-0
        // max-w-full shrink`, as `section-label` does) and the sentence wraps
        // at the tile's edge instead of running past it.
        "inline-xs-wrap":
          "h-auto min-w-0 max-w-full shrink gap-1 p-0 text-left text-ui-xs font-normal whitespace-normal [&_svg:not([class*='size-'])]:size-3",
        // `inline` for a card's headline number, which opens what it counts.
        "inline-figure": "h-auto p-0 text-title-lg font-semibold tabular-nums",
        "input-xs": cn(
          INPUT_GROUP_BUTTON_SIZE,
          "h-6 gap-1 rounded-xs px-1.5 [&>svg:not([class*='size-'])]:size-3.5",
        ),
        "input-sm": INPUT_GROUP_BUTTON_SIZE,
        "input-icon-xs": cn(
          INPUT_GROUP_BUTTON_SIZE,
          "size-6 rounded-xs p-0 has-[>svg]:p-0",
        ),
        "input-icon-sm": cn(
          INPUT_GROUP_BUTTON_SIZE,
          "size-8 p-0 has-[>svg]:p-0",
        ),
        icon: "size-8",
        "icon-xs":
          "size-6 rounded-sm in-data-[slot=button-group]:rounded-md [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7 rounded-sm in-data-[slot=button-group]:rounded-md",
        // `icon-xs` in a tree row a finger uses: the 24px box stays, and its
        // hit area reaches 6px to each side, the room it has beside the row's
        // other control, and 1px above and below, short of the row's edges:
        // rows sit at fractional positions at some font sizes, and a hit area
        // as tall as its row can reach into the next. The pseudo's insets
        // start inside the base's 1px border, hence the extra pixel.
        "icon-xs-row":
          "size-6 rounded-sm before:absolute before:inset-x-[calc(-0.375rem_-_1px)] before:-inset-y-0.5 before:content-[''] [&_svg:not([class*='size-'])]:size-3",
        // Keep the compact glyph while giving mobile and coarse-pointer
        // actions a full 44px interactive target.
        "icon-sm-touch":
          "size-7 rounded-sm max-md:min-h-[44px] max-md:min-w-[44px] pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px] in-data-[slot=button-group]:rounded-md",
        // An arrow in the phone's pill on the message box: the pill's height
        // and a finger's width. The hit area reaches a finger's height up
        // over the conversation, as far as the surface it stands on does, and never
        // down into the box.
        "icon-line-touch":
          "relative h-7 min-w-[44px] rounded-none before:absolute before:inset-x-0 before:bottom-0 before:min-h-[44px] before:content-['']",
        "icon-lg": "size-9",
        // `icon-sm`'s glyph in a box a finger can find: the phone header's
        // hamburger, where a near miss used to land on the title beside it.
        // The header row's full height rather than 44px, because the row is
        // 40px tall; the mobile shell's coarse-pointer slop adds the vertical
        // rest without moving anything.
        "icon-touch": "size-10 rounded-sm",
        // A round control floating over content rather than sitting in a bar:
        // the always-visible actions button a page row wears on a coarse
        // pointer, a 30px circle.
        "icon-round": "size-7.5 rounded-full",
        // The vertical strip's nav controls (Notifications, All tasks), as a
        // Button: `nav-tile` is the collapsed rail's 32px tile, `nav-row` the
        // expanded strip's 32px row. The row's padding is 1px short of the
        // nav row's 8px because the base's transparent border sits inside the
        // box, so the icon and label land where a nav row's do.
        "nav-tile": "size-8 rounded-lg",
        "nav-row": "h-8 justify-start gap-2 rounded-lg px-1.75",
        "section-label":
          "h-8 min-w-0 max-w-full shrink justify-start gap-1.5 px-1",
        // A full-width clickable ROW instead of a centered control: content
        // left-aligns and the box grows to fit it rather than clipping to a
        // fixed height.
        "card-row":
          "h-auto min-w-0 justify-start gap-3 rounded-xl px-4 py-3 text-left",
        // The last row of a table of fields, which adds one more.
        "table-foot":
          "h-auto w-full justify-start rounded-none px-2.5 py-2 text-[0.8125rem]/4.75 focus-visible:ring-inset",
        // `card-row` drawn as a chip under a message: the thread a bot's
        // conversation opened from it, two short lines in a tighter box.
        "thread-chip":
          "h-auto min-w-0 justify-start gap-3 rounded-lg px-3 py-2 text-left",
        // One lettered choice among the flat rows of a question card: no box
        // of its own, as tall as its letter key needs, wrapping a long choice.
        "option-row":
          "h-auto min-h-10 min-w-0 justify-start gap-3 p-1.5 text-left text-ui font-normal whitespace-normal",
        // The route chip's box: `RouteChip`'s geometry (`ui/route-chip.tsx`),
        // so a trigger chip and a static one line up on the same route line.
        // It WRAPS rather than truncating - the part of a destination that
        // would be cut off is the part that changes - so it drops the fixed
        // height and `whitespace-nowrap` every other size keeps, and body
        // weight, because the chip's segments set their own emphasis. The
        // segments are separate flex items, so wrapping takes `flex-wrap`
        // (text wrapping cannot move an item to a new line) and `shrink`
        // (the base's `shrink-0` would hold the chip at its one-line width),
        // exactly as the static chip wraps.
        "route-chip":
          "h-auto min-h-7 min-w-0 max-w-full shrink flex-wrap justify-start gap-1.5 rounded-lg px-2.5 py-1 text-left text-ui-sm font-normal whitespace-normal has-data-[icon=inline-end]:pr-2 [&_svg:not([class*='size-'])]:size-3.5",
        // A quiet activity row of a conversation, as the Detailed view's
        // activity rows are drawn (`chat/segments/segment-row.tsx`): a muted
        // one-line label at the text size of its neighbours, left-aligned and
        // no taller than its line. The bot view's lines lay one under their
        // words, so it is their hover and their click.
        "activity-row":
          "h-auto min-w-0 max-w-full shrink justify-start gap-2 rounded-sm px-1 py-1 text-left text-ui-sm font-normal",
        // How many things a list row holds, opening them under it: `default`
        // that gives its padding back to the row's text in a narrow list.
        "row-count": cn(DEFAULT_BUTTON_SIZE, "@max-[560px]:px-1.5"),
        // A multiline disclosure spanning one row of a divided settings list.
        "disclosure-row":
          "h-auto min-h-11 min-w-0 items-start justify-start gap-3 rounded-none px-4 py-4 text-left whitespace-normal",
        // One action row of a phone bottom sheet: comfortable touch height,
        // centred label, and an inset keyboard ring that never clips at edges.
        "sheet-row":
          "h-auto min-h-12 min-w-0 items-center justify-start gap-3 rounded-none px-5 py-3 text-left text-ui font-normal whitespace-normal focus-visible:ring-inset",
        // Text actions that must remain comfortable to tap on a phone.
        touch:
          "h-auto min-h-11 min-w-0 max-w-full gap-1.5 px-2 py-2 text-ui-xs whitespace-normal",
        // One action inside a phone's floating Material selection pill.
        "touch-pill":
          "h-auto min-h-10 min-w-0 max-w-full gap-1.5 rounded-full px-3.5 py-1.5 text-ui-sm font-normal whitespace-normal",
        // One action inside iOS's floating selection capsule: 44px touch
        // target with rounded-full ends and Safari-proportioned label padding.
        "touch-callout":
          "h-auto min-h-11 min-w-0 max-w-full gap-1.5 rounded-full px-3.5 py-2 text-ui-sm font-normal whitespace-normal",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Button({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  retainEnabledAppearance = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /** Keep a known action's normal tone while its first session is opening. */
    retainEnabledAppearance?: boolean;
  }) {
  const Comp = asChild ? Slot.Root : "button";

  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-retain-enabled-appearance={retainEnabledAppearance || undefined}
      className={cn(
        buttonVariants({ variant, size, className }),
        retainEnabledAppearance &&
          "disabled:opacity-100 aria-disabled:opacity-100",
      )}
      {...props}
    />
  );
}

export { Button };
