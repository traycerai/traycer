import type { ReactNode } from "react";
import {
  DEFAULT_FACTORY_DASHBOARD_TABS,
  type FactoryDashboardTab,
} from "@traycer/protocol/host/factory-dashboard";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";

// British for "Overview, Work and Usage", with no comma before "and".
const LIST = new Intl.ListFormat("en-GB", { type: "conjunction" });

/** Says which tabs a reset of the whole row brings back, and which it removes. */
export function DashboardResetDialog(props: {
  readonly open: boolean;
  readonly tabs: readonly FactoryDashboardTab[];
  readonly pending: boolean;
  readonly returnFocusTo: HTMLElement | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const builtIn = LIST.format(
    DEFAULT_FACTORY_DASHBOARD_TABS.map((tab) => tab.title),
  );
  const own = props.tabs.filter((tab) => !tab.builtIn).map((tab) => tab.title);
  const brings = `Brings back ${builtIn} as they are in a new task`;
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      returnFocusTo={props.returnFocusTo}
      title="Reset all tabs to default?"
      description={
        own.length === 0
          ? `${brings}.`
          : `${brings}, and removes ${LIST.format(own)}. To get ${own.length === 1 ? own[0] : "these tabs"} back later, ask an agent.`
      }
      cascadeSummary={null}
      actionLabel="Reset all tabs"
      isPending={props.pending}
      blockedReason={null}
      onConfirm={props.onConfirm}
    />
  );
}
