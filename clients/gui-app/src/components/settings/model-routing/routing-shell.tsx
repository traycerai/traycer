import type { ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";

/** The Model routing page's title and card. */
export function RoutingShell(props: {
  readonly description: string | undefined;
  readonly children: ReactNode;
}): ReactNode {
  const phone = useIsMobileViewport();
  return (
    <SettingsPanelShell
      title="Model routing"
      description={props.description}
      // As on Providers: the card fills the pane and its lists scroll inside
      // it. A phone has one scroll container already.
      fillHeight={!phone}
      bodyClassName="has-[[data-settings-loading]]:border-transparent has-[[data-settings-loading]]:bg-transparent"
    >
      {props.children}
    </SettingsPanelShell>
  );
}
