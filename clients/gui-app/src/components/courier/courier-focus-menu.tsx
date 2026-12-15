import type { ComponentProps, ReactNode } from "react";
import { createPortal } from "react-dom";
import type {
  CourierFocusMenu,
  CourierFocusSlot,
} from "@/components/courier/use-courier-focus-menu";
import {
  COURIER_REACTION_EMOJI,
  courierReactionName,
  type CourierReactionEmoji,
} from "@/components/courier/courier-reactions";
import { cn } from "@/lib/utils";

/** The slot of a bubble action, by the name it is given. */
function slotOf(label: string): CourierFocusSlot {
  switch (label) {
    case "Reply":
      return "reply";
    case "Create thread":
    case "Open thread":
      return "thread";
    case "Copy text":
      return "copy";
    case "Edit":
      return "edit";
    case "Message details":
      return "details";
    default:
      return "other";
  }
}

const ROW = cn(
  "flex h-11 w-full shrink-0 items-center gap-3 rounded-xl px-3 text-left text-ui-md leading-none text-foreground outline-none select-none",
  "[&_svg]:size-4.5 [&_svg]:shrink-0 [&_svg]:stroke-[1.75] [&_svg]:text-muted-foreground",
  "active:bg-foreground/8 focus-visible:bg-foreground/8",
);

/**
 * A row of the focus menu: a 44px target naming its action beside its icon.
 * Whatever a trigger around it gives it (a popover's handlers, ref and
 * state) lands on the row itself.
 */
export function CourierFocusMenuRow(
  props: Omit<ComponentProps<"button">, "type" | "role"> & {
    readonly label: string;
  },
): ReactNode {
  const { label, children, className, ...rest } = props;
  return (
    <button
      {...rest}
      type="button"
      role="menuitem"
      // Named by its action alone: an icon given to it may carry words of its
      // own for another line (the folded capsule's Reply), hidden here.
      aria-label={label}
      tabIndex={-1}
      data-courier-focus-item=""
      className={cn(ROW, className)}
    >
      {children}
      <span className="min-w-0 truncate">{label}</span>
    </button>
  );
}

/**
 * A bubble action drawn in the focus menu: its row, in its slot, which takes
 * the action and closes the overlay in one tap. `icon` is the action's own
 * icon, as its button draws it.
 */
export function CourierFocusMenuItem(props: {
  readonly menu: CourierFocusMenu;
  readonly label: string;
  readonly onSelect: () => void;
  readonly icon: ReactNode;
}): ReactNode {
  const { menu, label, onSelect } = props;
  const row = menu.rows.get(slotOf(label));
  if (row === undefined) return null;
  return createPortal(
    <CourierFocusMenuRow
      label={label}
      onClick={() => {
        onSelect();
        menu.done();
      }}
    >
      {props.icon}
    </CourierFocusMenuRow>,
    row,
  );
}

/** `node` drawn in the focus menu's `slot`. */
export function CourierFocusSlotPortal(props: {
  readonly menu: CourierFocusMenu;
  readonly slot: CourierFocusSlot;
  readonly children: ReactNode;
}): ReactNode {
  const row = props.menu.rows.get(props.slot);
  return row === undefined ? null : createPortal(props.children, row);
}

/**
 * The six reactions in the pill over the tapped message, 44px targets, the
 * one the person gave pressed. A tap gives that reaction, or takes it back
 * on the pressed one, and closes the overlay.
 */
export function CourierFocusReactions(props: {
  readonly menu: CourierFocusMenu;
  readonly current: CourierReactionEmoji | null;
  readonly onPick: (emoji: CourierReactionEmoji | null) => void;
}): ReactNode {
  const { menu, current, onPick } = props;
  return createPortal(
    COURIER_REACTION_EMOJI.map((emoji) => (
      <button
        key={emoji}
        type="button"
        tabIndex={-1}
        aria-label={capitalized(courierReactionName(emoji))}
        aria-pressed={emoji === current}
        data-courier-focus-emoji=""
        onClick={() => {
          onPick(emoji === current ? null : emoji);
          menu.done();
        }}
        className="grid size-11 shrink-0 place-items-center rounded-full text-2xl leading-none outline-none select-none aria-pressed:bg-foreground/8 active:bg-foreground/12 focus-visible:bg-foreground/12"
      >
        <span aria-hidden>{emoji}</span>
      </button>
    )),
    menu.pill,
  );
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
