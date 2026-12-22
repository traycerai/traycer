import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The Hosts page's frame around its list and detail: one pane, the phone's
 * list-or-detail drill-down, or the desktop's list beside the detail.
 */
export function HostsPageLayout(props: {
  readonly showListPane: boolean;
  readonly isLocalPick: boolean;
  readonly isMobile: boolean;
  readonly mobileDetailOpen: boolean;
  readonly unresolved: boolean;
  readonly title: string;
  readonly description: ReactNode;
  readonly notices?: ReactNode;
  readonly headerAction: ReactNode | undefined;
  readonly mobileListNotice: ReactNode;
  readonly listPane: ReactNode;
  readonly detailPane: ReactNode;
  readonly onCloseMobileDetail: () => void;
}): ReactNode {
  if (!props.showListPane) {
    const pinned = !props.isMobile && !props.unresolved;
    return (
      <SettingsPanelShell
        title={props.title}
        description={props.description}
        scopeControl={props.notices}
        headerAction={props.headerAction}
        fillHeight={pinned}
        // An environment's page shows one pane until it lists a second host,
        // loading included; it keeps the two-pane width so it does not jump.
        wide={!props.isLocalPick && !props.isMobile}
        bodyClassName={cn(
          "overflow-visible rounded-none border-none bg-transparent",
          pinned && "flex flex-col",
        )}
      >
        {props.detailPane}
      </SettingsPanelShell>
    );
  }

  if (props.isMobile) {
    return (
      <SettingsPanelShell
        title={props.title}
        description={props.description}
        scopeControl={props.notices}
        headerAction={props.headerAction}
        fillHeight={false}
        bodyClassName={
          props.mobileDetailOpen
            ? "overflow-visible rounded-none border-none bg-transparent"
            : undefined
        }
      >
        {props.mobileDetailOpen ? (
          <div className="flex flex-col gap-3">
            <div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="hosts-mobile-back"
                onClick={props.onCloseMobileDetail}
              >
                <ArrowLeft aria-hidden />
                Hosts
              </Button>
            </div>
            {props.detailPane}
          </div>
        ) : (
          <div className="flex max-h-[70vh] min-h-80 flex-col">
            {props.mobileListNotice}
            {props.listPane}
          </div>
        )}
      </SettingsPanelShell>
    );
  }

  return (
    <SettingsPanelShell
      title={props.title}
      description={props.description}
      scopeControl={props.notices}
      headerAction={props.headerAction}
      fillHeight
      wide
    >
      <div
        data-testid="hosts-two-pane"
        className="flex h-full min-h-0 flex-row"
      >
        <nav
          aria-label="Hosts"
          className="flex min-h-0 w-[clamp(13rem,30%,17.5rem)] shrink-0 flex-col border-r border-border/60"
        >
          {props.listPane}
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col p-4">
          {props.detailPane}
        </div>
      </div>
    </SettingsPanelShell>
  );
}
