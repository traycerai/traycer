import { Mail, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import type {
  PersonalArtifactShare,
  UpdateArtifactShareResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import { InviteCard } from "@/components/epic-canvas/panels/epic-sharing/invite-card";
import { useInviteQueue } from "@/components/epic-canvas/panels/epic-sharing/use-invite-queue";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useArtifactCommentTarget } from "@/hooks/epic/use-artifact-comment-target";
import type { ArtifactShareChange } from "@/hooks/epic/use-epic-update-artifact-share-mutation";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { inviteKey, type QueuedInvite } from "@/lib/epic-invites";
import { CopyShareLinkButton } from "./copy-share-link-button";

const NO_INVITE_KEYS: ReadonlySet<string> = new Set();

const emailInviteKey = (email: string): string =>
  inviteKey({ identifier: email, identifierType: "email" });

/** The task owner's controls: a public link, and people invited by email. */
export function PersonalArtifactShareControls(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly share: PersonalArtifactShare;
  /** Whether `share` may no longer be how the artifact is shared. */
  readonly locked: boolean;
  /** The change these controls are waiting for. */
  readonly pending: ArtifactShareChange | null;
  /** `null` where the change failed, which the person has been told. */
  readonly onChange: (
    change: ArtifactShareChange,
  ) => Promise<UpdateArtifactShareResponse | null>;
}) {
  const { epicId, artifactId, share, pending, onChange } = props;
  const target = useArtifactCommentTarget(artifactId, "file");
  // A moving task's sharing is read-only until the move ends.
  const moving = useTaskMoveFreeze(epicId) !== null;
  const locked = moving || props.locked;
  const sendInvites = async (
    queued: ReadonlyArray<QueuedInvite>,
  ): Promise<ReadonlySet<string>> => {
    const result = await onChange({
      addInvites: queued.map((invite) => invite.identifier),
    });
    if (result === null || result.audience === "none") return NO_INVITE_KEYS;
    const stored = new Set(
      result.invites.map(({ email }) => emailInviteKey(email)),
    );
    const invited = queued.map(inviteKey).filter((key) => stored.has(key));
    if (invited.length > 0)
      toast.success(
        invitedMessage(invited.length, result.invitesNotEmailed ?? 0),
      );
    return new Set(invited);
  };
  const inviteCardProps = useInviteQueue({
    identifiers: "email",
    invitedEmails: share.invites.map((invite) => invite.email),
    canInvite: !locked,
    isPending: pending?.addInvites !== undefined,
    onSend: sendInvites,
  });

  return (
    <>
      <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground">
        {target?.kind === "canvas"
          ? "Anyone you share with can see every page of this canvas and read its comments. Future changes appear automatically."
          : "Anyone you share with can read all available versions and comments, including older text you've since removed. Future changes appear automatically."}
      </p>
      {share.publicLinkAvailable ? (
        <PublicLinkControls
          url={share.publicUrl}
          locked={locked}
          pending={pending?.publicLink !== undefined}
          onChange={(publicLink) => void onChange({ publicLink })}
        />
      ) : null}
      <section className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-ui-sm font-medium text-foreground">
            Invite by email
          </h3>
          <p className="text-ui-xs text-muted-foreground">
            People sign in with the invited address to read it.
          </p>
        </div>
        <InviteCard {...inviteCardProps} />
        {share.invites.length === 0 ? null : (
          <>
            <ul
              aria-label="Invited people"
              className="flex flex-col divide-y divide-border/50"
            >
              {share.invites.map(({ email }) => (
                <InvitedRow
                  key={email}
                  email={email}
                  locked={locked}
                  removing={pending?.removeInvites?.includes(email) === true}
                  onRemove={() => void onChange({ removeInvites: [email] })}
                />
              ))}
            </ul>
            {share.url === undefined ? null : (
              <div className="flex flex-col items-start gap-2">
                <CopyShareLinkButton
                  url={share.url}
                  label="Copy link for invited people"
                  disabled={locked}
                />
                <p className="text-ui-xs text-muted-foreground">
                  Only the people invited here can open this link. They sign in
                  with the invited address.
                </p>
              </div>
            )}
          </>
        )}
      </section>
      {/* Nobody can comment on a file such as a spreadsheet, whatever is set. */}
      {target?.takesReaderComments === true ? (
        <ShareSwitch
          label="Comments"
          hint="Anyone signed in who opens the link can comment. Their comments reach this task's agents."
          checked={share.commentingEnabled}
          locked={locked}
          pending={typeof pending?.commentingEnabled === "boolean"}
          pendingTestId="artifact-share-comments-pending"
          onChange={(commentingEnabled) => void onChange({ commentingEnabled })}
        />
      ) : null}
    </>
  );
}

function invitedMessage(invited: number, notEmailed: number): string {
  const people = invited === 1 ? "1 person" : `${invited} people`;
  if (notEmailed === 0) return `Invited ${people}`;
  if (invited === 1)
    return "Invited 1 person. They weren't emailed because of today's email limit.";
  return notEmailed === 1
    ? `Invited ${people}. 1 of them wasn't emailed because of today's email limit.`
    : `Invited ${people}. ${notEmailed} of them weren't emailed because of today's email limit.`;
}

function PublicLinkControls(props: {
  readonly url: string | null;
  readonly locked: boolean;
  readonly pending: boolean;
  readonly onChange: (change: "on" | "off" | "rotate") => void;
}) {
  const { url, locked, pending, onChange } = props;
  const [confirmReplace, setConfirmReplace] = useState(false);
  // What the person was asked about is no longer known to be the live link.
  if (confirmReplace && locked) setConfirmReplace(false);
  return (
    <section className="flex flex-col gap-3">
      <ShareSwitch
        label="Public link"
        hint={
          url === null
            ? "Anyone with the link can read it without signing in."
            : "Anyone with the link can read it without signing in. Turning this off stops the link for good."
        }
        checked={url !== null}
        locked={locked}
        pending={pending}
        pendingTestId="artifact-share-link-pending"
        onChange={(on) => onChange(on ? "on" : "off")}
      />
      {url === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <CopyShareLinkButton
            key={url}
            url={url}
            label="Copy public link"
            disabled={locked}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={locked}
            onClick={() => setConfirmReplace(true)}
          >
            Replace link
          </Button>
        </div>
      )}
      <ConfirmDestructiveDialog
        blockedReason={null}
        open={confirmReplace}
        onOpenChange={setConfirmReplace}
        title="Replace link?"
        description="The current link stops working for everyone who has it."
        cascadeSummary={null}
        actionLabel="Replace"
        isPending={false}
        onConfirm={() => {
          setConfirmReplace(false);
          onChange("rotate");
        }}
      />
    </section>
  );
}

function ShareSwitch(props: {
  readonly label: string;
  readonly hint: string;
  readonly checked: boolean;
  readonly locked: boolean;
  readonly pending: boolean;
  readonly pendingTestId: string;
  readonly onChange: (on: boolean) => void;
}) {
  const switchId = useId();
  const hintId = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Label htmlFor={switchId}>{props.label}</Label>
        <p id={hintId} className="text-ui-xs text-muted-foreground">
          {props.hint}
        </p>
      </div>
      <span className="flex shrink-0 items-center gap-2">
        {props.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={props.pendingTestId}
            variant={undefined}
            tone="muted"
          />
        ) : null}
        <Switch
          id={switchId}
          aria-describedby={hintId}
          checked={props.checked}
          disabled={props.locked}
          onCheckedChange={props.onChange}
        />
      </span>
    </div>
  );
}

function InvitedRow(props: {
  readonly email: string;
  readonly locked: boolean;
  readonly removing: boolean;
  readonly onRemove: () => void;
}) {
  const { email, locked, removing, onRemove } = props;
  return (
    <li className="flex items-center gap-2 py-1.5 first:pt-0 last:pb-0">
      <Mail
        aria-hidden="true"
        className="size-3.5 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground">
        {email}
      </span>
      <Button
        type="button"
        variant="muted-destructive"
        size="icon-sm"
        disabled={locked}
        aria-label={`Remove ${email}`}
        onClick={onRemove}
      >
        {removing ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
            tone="muted"
          />
        ) : (
          <X />
        )}
      </Button>
    </li>
  );
}
