import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  canChangeNames,
  canChangeSentence,
} from "@/hooks/environment/team/can-change-names";
import { useEnvironmentMembersList } from "@/hooks/environment/use-environment-members-list";
import { navigateToSettingsSection } from "@/lib/settings-navigation";

/** Who can change `what`, for someone who only reads it. */
export function SandboxEditorsLine(props: {
  readonly environmentId: string;
  readonly what: string;
  readonly testId: string;
}): ReactNode {
  const members = useEnvironmentMembersList(props.environmentId, true);
  const names = canChangeNames(members);
  let description: string;
  if (members.isPending) description = "Loading editors and admins…";
  else if (members.isError)
    description = `Couldn't read who can change ${props.what}.`;
  else description = canChangeSentence(names, props.what);
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <p
        className="text-ui-sm text-muted-foreground wrap-anywhere"
        data-testid={props.testId}
      >
        {description}
      </p>
      {members.isError ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={members.retry}
        >
          Retry members
        </Button>
      ) : null}
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={() => navigateToSettingsSection("members")}
      >
        Members
      </Button>
    </div>
  );
}
