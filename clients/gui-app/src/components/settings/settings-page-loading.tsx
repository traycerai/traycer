import { use, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { cn } from "@/lib/utils";
import { SETTINGS_SECTIONS } from "@/lib/settings-sections";
import { SettingsSectionContext } from "./settings-section-context";

/**
 * The positioned ancestor is the whole dialog (including its title bar)
 * or the Settings tab. A panel embedded outside Settings stays in flow.
 */
export function SettingsPageLoading(props: {
  readonly children?: string;
  readonly testId?: string;
}): ReactNode {
  const section = use(SettingsSectionContext);
  const label =
    section === null
      ? undefined
      : SETTINGS_SECTIONS.find((item) => item.id === section)?.label;
  return (
    <div
      role="status"
      data-settings-loading
      data-testid={props.testId}
      className={cn(
        "pointer-events-none flex items-center justify-center text-center text-ui-sm",
        section === null ? "py-10" : "absolute inset-0",
      )}
    >
      <div className="relative flex justify-center text-primary">
        <AgentSpinningDots
          variant="ring"
          className={undefined}
          testId={undefined}
        />
        <span className="absolute top-full mt-3 whitespace-nowrap text-muted-foreground">
          {props.children ?? `Loading ${label?.toLowerCase() ?? "settings"}…`}
        </span>
      </div>
    </div>
  );
}
