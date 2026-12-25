import type { ReactNode } from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import type { TeamPageHarness } from "@/components/settings/environment/__tests__/team-configuration-test-support";
import { useHostsRunningConfigurationRead } from "@/components/settings/environment/use-hosts-running-configuration";
import { SettingsPanelForSection } from "@/components/settings/settings-modal-content";
import { SettingsEnvironmentPickPersistLifecycleBridge } from "@/providers/settings-environment-pick-persist-lifecycle-bridge";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { loadSettingsCode } from "@/components/settings/__tests__/settings-code-fixture";

await loadSettingsCode();

/** Reads the team's members while the person is elsewhere. */
function TeamMembersSeed(props: { readonly environmentId: string }): ReactNode {
  const { membership } = useHostsRunningConfigurationRead(
    { kind: "team", environmentId: props.environmentId },
    true,
  );
  return (
    <span data-testid="team-members-seed">
      {membership.state}:{membership.hosts.map((host) => host.hostId).join()}
    </span>
  );
}

/**
 * The Settings page the way the app mounts it: the window's persistence
 * (`bridge`), a standing read of the team's members (`seedTeam`), and one
 * section's panel (`section`), each present or not.
 */
export function HostPageTree(props: {
  readonly harness: TeamPageHarness;
  readonly section: SettingsSectionId | null;
  readonly seedTeam: string | null;
  readonly bridge: boolean;
}): ReactNode {
  const { harness } = props;
  return (
    <harness.Wrapper>
      <RunnerHostProvider runnerHost={harness.runnerHost}>
        <TooltipProvider>
          {props.bridge ? (
            <SettingsEnvironmentPickPersistLifecycleBridge />
          ) : null}
          {props.seedTeam === null ? null : (
            <TeamMembersSeed environmentId={props.seedTeam} />
          )}
          {props.section === null ? null : (
            <SettingsPanelForSection section={props.section} />
          )}
        </TooltipProvider>
      </RunnerHostProvider>
    </harness.Wrapper>
  );
}
