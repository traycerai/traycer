/**
 * Docs: see ../SETTINGS.md (Host ▸ Overview).
 * Update that file whenever this settings surface changes.
 */
import { useId, type ReactNode } from "react";
import { Power } from "lucide-react";
import {
  OsServiceRegisterButton,
  type OsServiceSectionProps,
} from "@/components/settings/panels/host-overview-os-service-section";
import {
  osServiceNeedsRegistering,
  type OsServiceConfirms,
} from "@/components/settings/panels/use-os-service-confirms";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

/**
 * Overview ▸ Needs attention: what is wrong with this host, with the one thing
 * that fixes it. Absent while nothing is.
 */
export function HostOverviewAttention(props: {
  readonly hostName: string;
  readonly isLocalMachine: boolean;
  readonly isSandbox: boolean;
  readonly service: OsServiceSectionProps | null;
  readonly serviceConfirms: OsServiceConfirms;
}): ReactNode {
  const { hostName, service } = props;
  const headingId = useId();
  const compact = useSettingsDensity() === "compact";
  if (!osServiceNeedsRegistering(service)) return null;
  let title = `Traycer won't start when you sign in to ${hostName}`;
  if (props.isLocalMachine) title = "Traycer won't start when you sign in";
  if (props.isSandbox) title = "Traycer won't start by itself on this sandbox";
  return (
    <section aria-labelledby={headingId} data-testid="host-overview-attention">
      <h3
        id={headingId}
        className={cn(
          "px-1 font-semibold text-ui-xs text-muted-foreground",
          compact ? "mb-1" : "mb-1.5",
        )}
      >
        Needs attention
      </h3>
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/30 bg-warning/10 text-ui-sm",
          compact ? "px-4 py-2.5" : "px-5 py-3",
        )}
      >
        <Power
          aria-hidden
          className="size-4 shrink-0 self-start text-warning-foreground"
        />
        <span className="min-w-1/2 flex-1 wrap-anywhere">
          {title}
          <span className="block text-ui-xs text-muted-foreground">
            The background service isn't registered.
          </span>
        </span>
        <OsServiceRegisterButton
          section={service}
          confirms={props.serviceConfirms}
        />
      </div>
    </section>
  );
}
