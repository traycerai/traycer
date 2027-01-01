import type { ReactNode } from "react";
import type { SettingsGroupDefinition } from "@/lib/settings-search/settings-definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

interface SettingsGroupProps {
  /**
   * Share label and anchor with the search index. Highlight the bordered card
   * alone so the heading and its gutter stay outside the flash.
   */
  readonly group: SettingsGroupDefinition;
  /** Hide the label when the page heading already names the group. */
  readonly showTitle: boolean;
  /** Optional status beside the title, separate from its searchable label. */
  readonly titleStatus?: ReactNode;
  readonly tone: "default" | "danger";
  readonly dataTestId: string | undefined;
  readonly children: ReactNode;
  /**
   * Stretch the section and card so a child can scroll in the remaining height.
   * Otherwise size to content.
   */
  readonly fill: boolean;
}

/**
 * Keep the label outside the card so it cannot be mistaken for a setting.
 * Danger groups use the same layout with a red tint.
 */
export function SettingsGroup(props: SettingsGroupProps): ReactNode {
  const { group, showTitle, titleStatus, tone, dataTestId, children, fill } =
    props;
  const compact = useSettingsDensity() === "compact";
  return (
    <section
      data-testid={dataTestId}
      className={cn(fill && "flex h-full min-h-0 flex-col")}
    >
      {showTitle ? (
        <h2
          className={cn(
            "px-1 font-semibold text-ui-xs text-muted-foreground",
            compact ? "mb-1" : "mb-1.5",
            tone === "danger" && "text-destructive/80",
            fill && "shrink-0",
            titleStatus !== undefined && "flex flex-wrap items-center gap-2",
          )}
        >
          {group.label}
          {titleStatus}
        </h2>
      ) : null}
      <div
        data-settings-anchor={group.anchor ?? undefined}
        className={cn(
          // `hidden` would anchor sticky children to a card that never scrolls.
          // Use `clip` to keep rounded corners without a new scrollport.
          "overflow-clip rounded-lg border border-border/60 bg-card/40",
          tone === "danger" && "border-destructive/30 bg-destructive/5",
          fill && "min-h-0 flex-1",
        )}
      >
        {children}
      </div>
    </section>
  );
}
