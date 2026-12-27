import type { ReactNode } from "react";
import { Cloud, Laptop, Users } from "lucide-react";
import type { SettingsRowDefinition } from "@/lib/settings-search/settings-definitions";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/**
 * One line of the Overview's first card: an icon and a name, then what is so
 * and its verbs. The value goes under the name only when it doesn't fit.
 */
export function HostOverviewRow(props: {
  readonly row: SettingsRowDefinition;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const compact = useSettingsDensity() === "compact";
  return (
    <div
      data-settings-anchor={props.row.anchor ?? undefined}
      data-settings-row
      className={cn(
        "flex min-w-0 items-center gap-3 text-ui-sm",
        compact ? "px-4 py-2.5" : "px-5 py-3.5",
      )}
    >
      {props.icon}
      <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
        <span className="font-medium text-foreground">{props.row.label}</span>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5 text-muted-foreground">
          {props.children}
        </div>
      </div>
    </div>
  );
}

const ENVIRONMENT_ICONS = { local: Laptop, personal: Cloud, team: Users };

export function EnvironmentKindIcon(props: {
  readonly kind: keyof typeof ENVIRONMENT_ICONS;
}): ReactNode {
  const Icon = ENVIRONMENT_ICONS[props.kind];
  return <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />;
}
