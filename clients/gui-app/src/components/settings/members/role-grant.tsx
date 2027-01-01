import type { ReactNode } from "react";
import { HowTraycerHandlesThis } from "@/components/settings/members/how-traycer-handles-this";
import {
  roleGrantCommon,
  roleGrantPrefix,
} from "@/components/settings/members/copy";
import type { TeamRole } from "@/components/settings/members/types";

/** Show the role and common grant terms before invitation acceptance. */
export function RoleGrant(props: {
  readonly role: TeamRole;
  readonly noticeText: string;
}): ReactNode {
  return (
    <div className="flex flex-col gap-2" data-testid="role-grant">
      <p className="max-w-[72ch] text-ui-sm" data-testid="role-grant-prefix">
        {roleGrantPrefix(props.role)}
      </p>
      <p className="max-w-[72ch] text-ui-sm" data-testid="role-grant-common">
        {roleGrantCommon()}
      </p>
      <HowTraycerHandlesThis noticeText={props.noticeText} />
    </div>
  );
}
