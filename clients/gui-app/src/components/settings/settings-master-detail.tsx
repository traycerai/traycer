import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const RAIL_SIZES = {
  /** From `md` up, whatever is left for the detail. */
  default: {
    root: "md:flex-row",
    rail: "w-[clamp(10rem,28%,14rem)] md:flex",
    select: "md:hidden",
    detail: "",
  },
  /**
   * For items that carry a second line: a wider rail, and a detail column that
   * starts higher, so the first item's name and the open section's title share
   * a line. A page under 37.75rem keeps the select, whatever the window: beside
   * the rail there is no room for a row's name and its control. The width is
   * that of `settings-page`, the container a `SettingsPanelShell` with tabs is.
   * There the shell lets go of its height, and a `lines` tab row drops its
   * second lines, so a page is narrow or it is not.
   */
  lines: {
    root: "md:@min-[37.75rem]/settings-page:flex-row",
    rail: "w-[clamp(10rem,30%,15.5rem)] md:@min-[37.75rem]/settings-page:flex",
    select: "md:@min-[37.75rem]/settings-page:hidden",
    detail: "md:@min-[37.75rem]/settings-page:pt-3.5",
  },
} as const;

/**
 * The master-detail body a settings panel draws inside its shell card:
 * Settings ▸ Providers' layout, shared with Customization (H2).
 *
 * From `md` up a rail column sits beside the detail column, both filling the
 * card, so switching the selection never resizes the box and the detail - not
 * the settings surface - owns the scroll. Below `md` the rail collapses into a
 * full-width select stacked above the detail, and the settings surface
 * scrolls the lot: a phone has one scroll container already, and a pane that
 * scrolls inside a page that also scrolls is two gestures competing for one
 * flick.
 *
 * The detail column carries the horizontal padding rather than each row, so a
 * body that owns the scroll cancels it with `-mx-5 px-5` and puts its
 * scrollbar on the pane edge instead of five units inside it.
 */
export function SettingsMasterDetail(props: {
  /** The rail's landmark name. */
  readonly railLabel: string;
  /** The rail's contents, pointer widths only. */
  readonly rail: ReactNode;
  /**
   * The same selection where the rail is not drawn: below `md`, and in a card
   * its size is too wide for. Usually a `SettingsMasterSelect`.
   */
  readonly mobileSelect: ReactNode;
  /** Below `md`, hide the detail (kept mounted) while a list stands in for it. */
  readonly phoneDetailHidden: boolean;
  readonly railSize: keyof typeof RAIL_SIZES;
  readonly children: ReactNode;
}): ReactNode {
  const size = RAIL_SIZES[props.railSize];
  return (
    <div className={cn("flex flex-col md:h-full md:min-h-0", size.root)}>
      <div
        className={cn("shrink-0 border-b border-border/60 p-2", size.select)}
      >
        {props.mobileSelect}
      </div>
      {/* A share of the CARD, not of the window: the settings pane can be
          narrow in a wide window (the modal beside its own section rail), and
          a rail sized off the viewport took its full 14rem there and left the
          detail too narrow for a row's name. */}
      <nav
        aria-label={props.railLabel}
        className={cn(
          "hidden shrink-0 flex-col border-r border-border/60",
          size.rail,
        )}
      >
        {props.rail}
      </nav>
      <div
        className={cn(
          "flex min-w-0 flex-1 flex-col px-5 pt-5 md:min-h-0",
          size.detail,
          props.phoneDetailHidden && "max-md:hidden",
        )}
      >
        {props.children}
      </div>
    </div>
  );
}

/**
 * The detail column's head: what is selected, one line on what it is, and an
 * action for it at the trailing edge. Pinned from `md` up, above whatever the
 * detail scrolls.
 */
export function SettingsDetailHeader(props: {
  readonly title: string;
  /** A live badge beside the title, or `null`. */
  readonly badge: ReactNode;
  readonly description: string;
  /** Anything under the description (a provider's auth line), or `null`. */
  readonly footer: ReactNode;
  readonly action: ReactNode;
}): ReactNode {
  return (
    <div className="min-w-0 shrink-0">
      <div className="flex items-start justify-between gap-4">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="font-medium text-foreground">{props.title}</div>
          {props.badge}
        </div>
        {props.action}
      </div>
      <p className="text-ui-sm text-pretty text-muted-foreground">
        {props.description}
      </p>
      {props.footer}
    </div>
  );
}

interface SettingsMasterOption<Value extends string> {
  readonly value: Value;
  readonly label: string;
  /** Drawn before the label, in the list and in the closed trigger alike. */
  readonly icon: ReactNode;
  /** After the label (the layout page's changed dot), or `null`. */
  readonly trailing: ReactNode;
  /** What is inside, in a few words under the label, or `null`. */
  readonly detail: string | null;
}

/**
 * One item of the master list, in the rail and in its select alike: the icon,
 * the label with what trails it, and what is inside on a second line, muted
 * while the item is at rest. A picked, highlighted or pointed-at item is filled
 * with the accent, which the muted ink is not legible on in every theme.
 *
 * The closed select shows the first line only. Radix copies the picked option
 * into its trigger, so the second line hides itself there.
 */
export function SettingsMasterItem(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly trailing: ReactNode;
  readonly detail: string | null;
  /** What trails the label stands at a rail item's end, and by an option's name. */
  readonly place: "rail" | "option";
  /**
   * The detail's id, for a rail item it describes. An option passes none: the
   * copy in the trigger would repeat it.
   */
  readonly detailId: string | undefined;
}): ReactNode {
  const inRail = props.place === "rail";
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 items-start",
        inRail ? "gap-2.5" : "gap-2",
      )}
    >
      <span className="flex h-lh shrink-0 items-center">{props.icon}</span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "flex min-w-0 items-start",
            inRail ? "gap-2.5" : "gap-2",
          )}
        >
          <span
            className={cn(
              "min-w-0",
              inRail ? "flex-1 wrap-break-word" : "truncate",
            )}
          >
            {props.label}
          </span>
          {props.trailing === null ? null : (
            <span className="flex h-lh shrink-0 items-center">
              {props.trailing}
            </span>
          )}
        </span>
        {props.detail === null ? null : (
          <span
            id={props.detailId}
            // On the accent fill, halfway from the name's ink to the muted one:
            // the muted ink is not legible there in every theme. A highlighted
            // option repaints all that is in it by itself.
            className="text-ui-xs text-balance text-muted-foreground in-data-[slot=select-value]:hidden in-[[role=tab]:is(:hover,[aria-selected=true])]:text-[color-mix(in_srgb,var(--accent-foreground),var(--muted-foreground))]"
          >
            {props.detail}
          </span>
        )}
      </span>
    </span>
  );
}

/**
 * The rail's phone presentation: one select over the same options. The icon
 * rides the closed trigger too, because `SelectItem` portals the selected
 * item's text - icon included - into it.
 */
export function SettingsMasterSelect<Value extends string>(props: {
  readonly label: string;
  readonly value: Value;
  readonly options: ReadonlyArray<SettingsMasterOption<Value>>;
  readonly onSelect: (value: Value) => void;
}): ReactNode {
  const options = props.options.map((option) => (
    <SelectItem
      key={option.value}
      value={option.value}
      // Typing finds an option by its label, not by its second line.
      textValue={option.label}
      align={option.detail === null ? "center" : "start"}
    >
      <SettingsMasterItem
        icon={option.icon}
        label={option.label}
        trailing={option.trailing}
        detail={option.detail}
        place="option"
        detailId={undefined}
      />
    </SelectItem>
  ));
  const lines = props.options.some((option) => option.detail !== null);
  return (
    <Select
      value={props.value}
      onValueChange={(value) => {
        // Resolved through the options rather than asserting the select's
        // string back into `Value`.
        const match = props.options.find((option) => option.value === value);
        if (match !== undefined) props.onSelect(match.value);
      }}
    >
      <SelectTrigger aria-label={props.label} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <div className={cn(lines && "p-1")}>{options}</div>
      </SelectContent>
    </Select>
  );
}
