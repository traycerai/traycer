import { EnumSelect } from "@/components/settings/settings-enum-select";
import type { JoinedEnvironment } from "@/components/environments/environment-view";

export type EnvironmentRole = JoinedEnvironment["role"];
const roles = { Editor: "Editor", Viewer: "Viewer" };
export interface EnvironmentMember {
  readonly id: string;
  readonly name: string;
  readonly role: EnvironmentRole;
}
export function RoleSelect(props: {
  readonly name: string;
  readonly role: EnvironmentRole;
  readonly onChange: (role: EnvironmentRole) => void;
}) {
  return (
    <EnumSelect
      ariaLabel={`Role for ${props.name}`}
      value={props.role}
      labels={roles}
      isValue={(value): value is EnvironmentRole =>
        value === "Editor" || value === "Viewer"
      }
      onValueChange={props.onChange}
    />
  );
}
