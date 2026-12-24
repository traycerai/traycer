import type { ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { InfoTip } from "./info-tip";

/** The Skills page's title, line and action, over whatever it shows. */
export function SkillsPageShell(props: {
  readonly description?: string | null;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <SettingsPanelShell
      title="Skills"
      description={props.description ?? undefined}
      titleInfo={
        <InfoTip
          label="Instructions agents follow for a kind of task."
          mark="info"
          side="bottom"
        />
      }
      headerAction={props.actions}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-4">{props.children}</div>
    </SettingsPanelShell>
  );
}
