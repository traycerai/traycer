import type { ReactNode } from "react";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";

/** The Skills page's title, line and action, over whatever it shows. */
export function SkillsPageShell(props: {
  /** Whose agents: null while the page does not know the environment. */
  readonly environment: SkillsPickEnvironment | null;
  readonly actions: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  const { environment } = props;
  return (
    <SettingsPanelShell
      title="Skills"
      description={
        environment === null
          ? undefined
          : `Instructions that ${environment.personal ? "your agents" : `agents in ${environment.name}`} pick up when a task calls for them.`
      }
      headerAction={props.actions}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-4">{props.children}</div>
    </SettingsPanelShell>
  );
}
