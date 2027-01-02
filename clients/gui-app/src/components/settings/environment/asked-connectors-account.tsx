import type { ReactNode } from "react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { connectorsReadFailed } from "@/components/settings/environment/mcp-skills-copy";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  unshownTeamLine,
  useAskedAccount,
} from "@/components/settings/environment/use-asked-account";
import { useRereadEnvironmentList } from "@/components/settings/environment/use-listed-team";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { useSettingsScopeStore } from "@/stores/settings/settings-scope-store";

/**
 * The Connectors page, once the picker is on the account its address asked for.
 * Until then it waits, or says what is wrong with that account: no connector of
 * another account shows in its place.
 */
export function AskedConnectorsAccountOr(props: {
  readonly children: ReactNode;
}): ReactNode {
  const { asked, team, picked } = useAskedAccount(
    useSettingsScopeStore((state) => state.connectors?.account ?? null),
  );
  const rereadList = useRereadEnvironmentList();
  if (asked === null || picked) return props.children;
  if (
    team === null ||
    team.listed.state === "loading" ||
    team.listed.state === "listed"
  )
    return <SettingsPageLoading />;
  return (
    <SettingsPanelShell
      title={CONNECTOR_LIST_COPY.title}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <TeamReadFailed
        message={unshownTeamLine(team, true, connectorsReadFailed)}
        onRetry={() => void rereadList()}
      />
    </SettingsPanelShell>
  );
}
