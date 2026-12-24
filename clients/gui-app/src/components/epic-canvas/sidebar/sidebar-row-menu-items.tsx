import { Fragment, type ReactNode } from "react";
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";

interface SidebarRowMenuTestIds {
  readonly dropdown: string;
  readonly context: string;
}

interface SidebarRowMenuItemEntry {
  readonly kind: "item";
  readonly id: string;
  readonly label: string;
  readonly icon: ReactNode;
  readonly disabled: boolean;
  /**
   * Why this entry is unavailable, shown on hover. `null` for every entry whose
   * disabled state is self-explanatory from context (a viewer cannot mutate
   * anything, so every entry greys out at once) - a tooltip is worth its noise
   * only when ONE entry is greyed out among enabled siblings and the reason is
   * not on screen.
   *
   * Independent of `disabled` on purpose: an entry may be disabled with no
   * explanation, but a reason attached to an ENABLED entry would be a lie, so
   * callers must clear this when they clear `disabled`.
   */
  readonly disabledTooltip: string | null;
  readonly variant: "default" | "destructive";
  readonly testIds: SidebarRowMenuTestIds;
  readonly onSelect: () => void;
}

interface SidebarRowMenuSeparatorEntry {
  readonly kind: "separator";
  readonly id: string;
}

export type SidebarRowMenuEntry =
  | {
      readonly kind: "submenu";
      readonly id: string;
      readonly render: (surface: "dropdown" | "context") => ReactNode;
    }
  | SidebarRowMenuItemEntry
  | SidebarRowMenuSeparatorEntry;

export function SidebarDropdownMenuItems(props: {
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
}) {
  return props.entries.map((entry) => {
    if (entry.kind === "separator") {
      return <DropdownMenuSeparator key={entry.id} />;
    }
    if (entry.kind === "submenu") {
      return <Fragment key={entry.id}>{entry.render("dropdown")}</Fragment>;
    }
    return (
      <DropdownMenuItem
        key={entry.id}
        {...itemStateProps(entry)}
        variant={entry.variant}
        data-testid={entry.testIds.dropdown}
        onSelect={entry.onSelect}
      >
        {entry.icon}
        {entry.label}
      </DropdownMenuItem>
    );
  });
}

export function SidebarContextMenuItems(props: {
  readonly entries: ReadonlyArray<SidebarRowMenuEntry>;
}) {
  return props.entries.map((entry) => {
    if (entry.kind === "separator") {
      return <ContextMenuSeparator key={entry.id} />;
    }
    if (entry.kind === "submenu") {
      return <Fragment key={entry.id}>{entry.render("context")}</Fragment>;
    }
    return (
      <ContextMenuItem
        key={entry.id}
        {...itemStateProps(entry)}
        variant={entry.variant}
        data-testid={entry.testIds.context}
        onSelect={entry.onSelect}
      >
        {entry.icon}
        {entry.label}
      </ContextMenuItem>
    );
  });
}

/**
 * An entry off with a reason stays reachable and says it. One off without (a
 * transient in-flight mutation) is simply disabled: there is nothing to read,
 * and it settles on its own.
 */
function itemStateProps(entry: SidebarRowMenuItemEntry): {
  readonly disabled: boolean;
  readonly disabledReason: string | null;
} {
  const reason = entry.disabled ? entry.disabledTooltip : null;
  return {
    disabled: entry.disabled && reason === null,
    disabledReason: reason,
  };
}
