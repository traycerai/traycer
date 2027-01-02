import type { Discovery } from "@traycer/protocol/environment/environment-operations";
import type { JoinedEnvironment } from "@/components/environments/environment-view";
import {
  negotiated,
  type DirectoryIdentity,
} from "@/hooks/environment/scoped-authn";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { OutsideEditorAppointment } from "../members/outside-editor-appointment";
import { RequestAccess } from "../members/invitation-result";
import { useTeamSeat } from "../members/people-service";
import { EnvironmentOptions } from "./environment-options";
import type { SettingsDirectory } from "./settings-picker-context";

export function JoinedActions({
  identity,
  picker,
  home,
  onDelete,
}: {
  identity: DirectoryIdentity;
  picker: SettingsDirectory;
  home: JoinedEnvironment;
  onDelete: (() => void) | null;
}) {
  function select(section: "members" | "host") {
    if (picker.selected?.id === home.id || picker.onSelect(home.id))
      navigateToSettingsSection(section);
  }
  const members =
    !home.personal &&
    home.capabilities.includes("readPeople") &&
    negotiated(identity, "scoped.environment.members");
  return (
    <EnvironmentOptions
      home={home}
      onDelete={onDelete}
      onSettings={() => select("host")}
      onMembers={members ? () => select("members") : null}
    />
  );
}

export function OutsidePeople({
  identity,
  teamId,
  rows,
}: {
  identity: DirectoryIdentity;
  teamId: string;
  rows: readonly Discovery[];
}) {
  const scope = useTeamSeat(identity, teamId);
  if (!scope) return null;
  return (
    <>
      {rows.map((row) => (
        <div
          role="group"
          aria-label={row.name}
          key={row.environmentId}
          className="min-w-0 text-ui-sm wrap-anywhere"
        >
          <RequestAccess scope={scope} row={row} omitted={false} />
          <OutsideEditorAppointment teamId={teamId} entry={row} />
        </div>
      ))}
    </>
  );
}
