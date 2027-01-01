import type { ReactNode } from "react";
import type { SettingsGroupDefinition } from "@/lib/settings-search/settings-definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

interface SettingsSubgroupProps {
  /** Share the search index definition so nested cards remain discoverable. */
  readonly group: SettingsGroupDefinition;
  /** Sits before the title - a provider's brand mark, or nothing. */
  readonly icon: ReactNode;
  /**
   * The switch that governs everything inside, on the title row itself. `null`
   * for a band that only groups its rows.
   */
  readonly control: ReactNode;
  /** Closing hides the rows without changing their settings. */
  readonly open: boolean;
  /**
   * Heading level, so nesting one subgroup inside another does not repeat a
   * level or skip one. `3` directly inside a `SettingsGroup`, `4` inside
   * another subgroup.
   */
  readonly level: 3 | 4;
  readonly dataTestId: string | undefined;
  readonly children: ReactNode;
}

// Keep a switch and its rows in one inset card. Indentation alone makes
// nested groups hard to distinguish, especially when a switch hides rows.
export function SettingsSubgroup(props: SettingsSubgroupProps): ReactNode {
  const compact = useSettingsDensity() === "compact";
  const Heading = props.level === 3 ? "h3" : "h4";
  const { description } = props.group;
  return (
    <div
      className={cn(
        "border-b border-border/40 last:border-b-0",
        compact ? "px-4 py-2.5" : "px-5 py-3.5",
      )}
    >
      <div
        data-testid={props.dataTestId}
        data-settings-anchor={props.group.anchor ?? undefined}
        // An alpha of the foreground rather than `bg-muted`: every preset
        // theme's dark variant collapses `--muted` onto the card it would sit
        // on, and this card sits on another card.
        className="overflow-hidden rounded-lg border border-border/60 bg-foreground/3"
      >
        <div
          className={cn(
            "flex flex-wrap items-start justify-between gap-x-6 gap-y-2",
            compact ? "px-3 py-2" : "px-4 py-3",
            props.open && "border-b border-border/40",
          )}
        >
          <div className="min-w-[50%] flex-1 space-y-1">
            <Heading className="flex items-center gap-2 font-medium text-foreground">
              {props.icon}
              {props.group.label}
            </Heading>
            {description === null ? null : (
              <p className="max-w-[72ch] text-pretty text-ui-sm text-muted-foreground">
                {description}
              </p>
            )}
          </div>
          {props.control === null ? null : (
            <div className="ml-auto flex max-w-full shrink-0 justify-end">
              {props.control}
            </div>
          )}
        </div>
        {props.open ? props.children : null}
      </div>
    </div>
  );
}
