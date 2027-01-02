import type { ReactNode } from "react";
import { CONNECTOR_LIST_COPY } from "@traycer/protocol/environment/connector-list";
import { SANDBOXES } from "@/components/settings/environment/sandboxes-page.definitions";
import { TeamReadFailed } from "@/components/settings/environment/team-read-failed";
import {
  unshownTeamLine,
  useAskedAccount,
} from "@/components/settings/environment/use-asked-account";
import { useRereadEnvironmentList } from "@/components/settings/environment/use-listed-team";
import { USAGE } from "@/components/settings/panels/usage-settings.definitions";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import {
  useSettingsScopeStore,
  type AskedPage,
} from "@/stores/settings/settings-scope-store";

/** Each page's title, and what a line calls what it shows of a team. */
const PAGES = {
  "mcp-servers": { title: CONNECTOR_LIST_COPY.title, shows: "connectors" },
  usage: { title: USAGE.page.label, shows: "usage" },
  sandboxes: { title: SANDBOXES.page.label, shows: "sandboxes" },
} satisfies Record<AskedPage["section"], object>;

/**
 * A page, once the picker is on the account its address asked for. Until then
 * it waits, or says what is wrong with that account: nothing of another account
 * shows in its place.
 */
export function AskedAccountPageOr(props: {
  readonly section: AskedPage["section"];
  readonly children: ReactNode;
}): ReactNode {
  const { section } = props;
  const { asked, team, picked } = useAskedAccount(
    useSettingsScopeStore((state) =>
      state.asked?.section === section ? state.asked.account : null,
    ),
  );
  const rereadList = useRereadEnvironmentList();
  if (asked === null || picked) return props.children;
  if (
    team === null ||
    team.listed.state === "loading" ||
    team.listed.state === "listed"
  )
    return <SettingsPageLoading />;
  const { title, shows } = PAGES[section];
  return (
    <SettingsPanelShell
      title={title}
      bodyClassName="overflow-visible rounded-none border-none bg-transparent"
    >
      <TeamReadFailed
        message={unshownTeamLine(
          team,
          true,
          (name) => `Couldn't read ${name}'s ${shows}.`,
        )}
        onRetry={() => void rereadList()}
      />
    </SettingsPanelShell>
  );
}
