import type { MacSetupTask } from "../sandbox-setup-script-box";
import { type SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import { SandboxSetupSettingsSection } from "../sandbox-setup-settings";
import { useSandboxSetupTab } from "@/hooks/sandbox-setup/use-sandbox-setup-tab";

export const environmentId = "setup-environment";

/** Stands for the page: it holds the drafts, with or without the section. */
export function SettingsPage(props: {
  readonly shown: boolean;
  readonly macTask?: MacSetupTask;
  readonly onNewTask: Readonly<
    Record<SandboxSetupBuild["os"], (() => void) | null>
  >;
}) {
  const setup = useSandboxSetupTab(environmentId);
  return props.shown ? (
    <SandboxSetupSettingsSection
      environmentId={environmentId}
      setup={setup}
      macTask={props.macTask ?? null}
      onNewTask={props.onNewTask}
      beforeFixOpen={null}
    />
  ) : null;
}
