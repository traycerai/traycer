import { useState, type ReactNode } from "react";
import {
  CANCEL_LABEL,
  DONE_LABEL,
  INVITE_LABEL,
  inviteDialogLead,
  inviteEmailLabel,
  INVITE_FAILED,
  inviteForbiddenRefusal,
  inviteRoleLabel,
  inviteRoleLine,
  inviteSentBody,
  inviteSentLabel,
  ROLE_LABELS,
  seatLimitRefusal,
} from "@/components/settings/members/copy";
import { RoleChangeDialog } from "@/components/settings/members/role-change-dialog";
import type {
  MembersInviteOutcome,
  TeamRole,
} from "@/components/settings/members/types";
import { isTeamRole } from "@/components/settings/members/types";
import { EnumSelect } from "@/components/settings/settings-enum-select";
import { SettingsRowDescriptionContext } from "@/components/settings/settings-row-description";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** The role line, which the Role picker names as its description. */
const ROLE_LINE_ID = "members-invite-role-line";
const ROLE_COMMON_LINE_ID = "members-invite-role-common-line";

type InviteDialogPhase =
  | { readonly kind: "form"; readonly email: string; readonly role: TeamRole }
  | {
      readonly kind: "sent";
      readonly email: string;
      readonly role: TeamRole;
    }
  | { readonly kind: "refused"; readonly message: string };

function emailLooksValid(value: string): boolean {
  const trimmed = value.trim();
  const at = trimmed.indexOf("@");
  if (at <= 0) return false;
  const domain = trimmed.slice(at + 1);
  return (
    domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".")
  );
}

function refusalMessage(
  outcome: Extract<
    MembersInviteOutcome,
    { outcome: "forbidden" } | { outcome: "seat_limit" } | { outcome: "failed" }
  >,
): string {
  if (outcome.outcome === "seat_limit") return seatLimitRefusal();
  if (outcome.outcome === "failed") return INVITE_FAILED;
  return inviteForbiddenRefusal();
}

/**
 * The line under the title: the lead on the form, what happens next once
 * sent, nothing on a refusal, whose own line says it.
 */
function inviteDialogDescription(
  phase: InviteDialogPhase,
  teamName: string,
): string | null {
  if (phase.kind === "form") return inviteDialogLead();
  if (phase.kind === "sent") {
    return inviteSentBody(phase.email, teamName, phase.role);
  }
  return null;
}

/**
 * Admin invite: email with the seat sentence under it (`seatLine`, read
 * before Invite), then role (Editor by default) with a line saying what the
 * picked role may do. Inviting someone as an admin asks first, in the same
 * confirm as making a member one.
 */
export function InviteDialog(props: {
  readonly open: boolean;
  readonly teamName: string;
  readonly busy: boolean;
  /** Shown under the address while the form is open; it reads the seats itself. */
  readonly seatLine: ReactNode;
  readonly onOpenChange: (open: boolean) => void;
  readonly onInvite: (input: {
    readonly email: string;
    readonly role: TeamRole;
  }) => Promise<MembersInviteOutcome>;
}): ReactNode {
  const [phase, setPhase] = useState<InviteDialogPhase>({
    kind: "form",
    email: "",
    role: "editor",
  });

  const [sendFailed, setSendFailed] = useState(false);
  const [adminAsk, setAdminAsk] = useState<"closed" | "open" | "sending">(
    "closed",
  );
  // Its own copy, so the question stays whole while it closes.
  const [askedEmail, setAskedEmail] = useState("");

  const reset = (): void => {
    setAdminAsk("closed");
    setSendFailed(false);
    setPhase({ kind: "form", email: "", role: "editor" });
  };

  const close = (open: boolean): void => {
    if (!open) reset();
    props.onOpenChange(open);
  };

  const submit = (confirmedAdmin: boolean): void => {
    if (phase.kind !== "form") return;
    const email = phase.email.trim();
    if (!emailLooksValid(email)) return;
    const role = phase.role;
    if (role === "admin" && !confirmedAdmin) {
      setAskedEmail(email);
      setAdminAsk("open");
      return;
    }
    setSendFailed(false);
    if (confirmedAdmin) setAdminAsk("sending");
    void props.onInvite({ email, role }).then((outcome) => {
      setAdminAsk("closed");
      if (outcome.outcome === "sent") {
        setPhase({ kind: "sent", email, role });
        return;
      }
      if (outcome.outcome === "failed") {
        setSendFailed(true);
        return;
      }
      setPhase({
        kind: "refused",
        message: refusalMessage(outcome),
      });
    });
  };

  return (
    <Dialog open={props.open} onOpenChange={close}>
      <DialogContent
        className="sm:max-w-lg"
        data-testid="members-invite-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {phase.kind === "sent"
              ? inviteSentLabel()
              : `Invite to ${props.teamName}`}
          </DialogTitle>
          <DialogDescription data-testid="members-invite-description">
            {inviteDialogDescription(phase, props.teamName)}
          </DialogDescription>
        </DialogHeader>
        {phase.kind === "form" ? (
          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="members-invite-email">{inviteEmailLabel()}</Label>
              <Input
                id="members-invite-email"
                type="email"
                value={phase.email}
                autoComplete="off"
                data-testid="members-invite-email"
                onChange={(event) => {
                  setPhase({
                    kind: "form",
                    email: event.target.value,
                    role: phase.role,
                  });
                }}
              />
              {props.seatLine}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label>{inviteRoleLabel()}</Label>
              <SettingsRowDescriptionContext.Provider
                value={`${ROLE_LINE_ID} ${ROLE_COMMON_LINE_ID}`}
              >
                <EnumSelect
                  labels={ROLE_LABELS}
                  value={phase.role}
                  isValue={isTeamRole}
                  onValueChange={(role) => {
                    setPhase({ kind: "form", email: phase.email, role });
                  }}
                  ariaLabel={inviteRoleLabel()}
                />
              </SettingsRowDescriptionContext.Provider>
              <p
                id={ROLE_LINE_ID}
                className="max-w-[72ch] text-ui-xs text-muted-foreground"
                data-testid="members-invite-role-line"
              >
                {inviteRoleLine(phase.role)}
              </p>
              <p
                id={ROLE_COMMON_LINE_ID}
                className="max-w-[72ch] text-ui-xs text-muted-foreground"
              >
                All members can use team credits and connected services, and
                stop or permanently delete team sandboxes.
              </p>
            </div>
          </div>
        ) : null}
        {phase.kind === "refused" || (phase.kind === "form" && sendFailed) ? (
          <p
            className="max-w-[72ch] text-ui-sm text-destructive"
            data-testid="members-invite-refusal"
            role="status"
          >
            {phase.kind === "refused" ? phase.message : INVITE_FAILED}
          </p>
        ) : null}
        <DialogFooter>
          {phase.kind === "form" ? (
            <>
              <Button
                type="button"
                variant="outline"
                onClick={() => close(false)}
              >
                {CANCEL_LABEL}
              </Button>
              <Button
                type="button"
                onClick={() => submit(false)}
                disabled={props.busy || !emailLooksValid(phase.email)}
                data-testid="members-invite-submit"
              >
                {props.busy ? (
                  <AgentSpinningDots
                    className={undefined}
                    testId="members-invite-busy"
                    variant={undefined}
                    tone="inherit"
                  />
                ) : null}
                {sendFailed ? "Retry" : INVITE_LABEL}
              </Button>
            </>
          ) : (
            <Button
              type="button"
              onClick={() => close(false)}
              data-testid="members-invite-done"
            >
              {DONE_LABEL}
            </Button>
          )}
        </DialogFooter>
        <RoleChangeDialog
          open={adminAsk !== "closed"}
          asked={{ kind: "invite-admin", email: askedEmail }}
          teamName={props.teamName}
          sending={adminAsk === "sending"}
          busy={props.busy}
          blockedReason={null}
          onOpenChange={(open) => {
            if (!open) setAdminAsk("closed");
          }}
          onConfirm={() => submit(true)}
        />
      </DialogContent>
    </Dialog>
  );
}
