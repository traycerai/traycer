import type { ReactNode } from "react";
import { HowTraycerHandlesThis } from "./how-traycer-handles-this";
import { RoleGrant } from "@/components/settings/members/role-grant";
import {
  ACCEPT_LABEL,
  ROLE_LABELS,
  acceptSeatCopy,
} from "@/components/settings/members/copy";
import type { TeamRole } from "@/components/settings/members/types";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";

export function InviteAcceptGrant(props: {
  readonly scoped?: boolean;
  readonly role: TeamRole;
  readonly noticeText: string;
  readonly paidPlan: boolean;
  readonly accepting: boolean;
  readonly onAccept: (() => void) | null;
}): ReactNode {
  return (
    <div className="flex flex-col gap-3" data-testid="invite-accept-grant">
      {props.scoped ? (
        <>
          <p className="text-ui-sm">
            Your team role is {ROLE_LABELS[props.role]}.
          </p>
          <p className="max-w-[72ch] text-ui-sm">
            Uses the team's credits. Your name and email are visible to the
            team's members. Your actions are attributed to you in status,
            history and notifications that the reader is authorized to see.
          </p>
          <HowTraycerHandlesThis noticeText={props.noticeText} />
        </>
      ) : (
        <RoleGrant role={props.role} noticeText={props.noticeText} />
      )}
      <p
        className="max-w-[72ch] text-ui-sm text-muted-foreground"
        data-testid="invite-accept-seats"
      >
        {acceptSeatCopy(props.paidPlan)}
      </p>
      <Button
        type="button"
        onClick={props.onAccept ?? undefined}
        disabled={props.accepting || !props.onAccept}
        data-testid="invite-accept"
      >
        {props.accepting ? (
          <AgentSpinningDots
            className={undefined}
            testId="invite-accept-busy"
            variant={undefined}
            tone="inherit"
          />
        ) : null}
        {ACCEPT_LABEL}
      </Button>
    </div>
  );
}
