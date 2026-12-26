import { Mail, X } from "lucide-react";
import { useId, useState } from "react";
import { toast } from "sonner";
import type {
  PersonalArtifactShare,
  UpdateArtifactShareRequest,
} from "@traycer/protocol/host/epic/unary-schemas";
import { InviteCard } from "@/components/epic-canvas/panels/epic-sharing/invite-card";
import { useInviteQueue } from "@/components/epic-canvas/panels/epic-sharing/use-invite-queue";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { useEpicUpdateArtifactShare } from "@/hooks/epic/use-epic-update-artifact-share-mutation";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import { inviteKey, type QueuedInvite } from "@/lib/epic-invites";
import { CopyShareLinkButton } from "./copy-share-link-button";

type ArtifactShareChange = Partial<
  Omit<UpdateArtifactShareRequest, "epicId" | "artifactId">
>;

const NO_INVITE_KEYS: ReadonlySet<string> = new Set();

/** The task owner's controls: a public link, and people invited by email. */
export function PersonalArtifactShareControls(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly share: PersonalArtifactShare;
}) {
  const { epicId, artifactId, share } = props;
  // A moving task's sharing is read-only until the move ends.
  const moving = useTaskMoveFreeze(epicId) !== null;
  const update = useEpicUpdateArtifactShare();
  const pending = update.isPending ? update.variables : null;
  const changeOf = (
    change: ArtifactShareChange,
  ): UpdateArtifactShareRequest => ({
    epicId,
    artifactId,
    publicLink: null,
    commentingEnabled: null,
    addInvites: [],
    removeInvites: [],
    ...change,
  });
  const sendInvites = async (
    queued: ReadonlyArray<QueuedInvite>,
  ): Promise<ReadonlySet<string>> => {
    try {
      await update.mutateAsync(
        changeOf({ addInvites: queued.map((invite) => invite.identifier) }),
      );
    } catch {
      return NO_INVITE_KEYS;
    }
    toast.success(
      queued.length === 1
        ? "Invited 1 person"
        : `Invited ${queued.length} people`,
    );
    return new Set(queued.map(inviteKey));
  };
  const locked = moving || update.isPending;
  const inviteCardProps = useInviteQueue({
    identifiers: "email",
    invitedEmails: share.invites.map((invite) => invite.email),
    canInvite: !locked,
    isPending: pending !== null && pending.addInvites.length > 0,
    onSend: sendInvites,
  });

  return (
    <>
      <p className="rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-xs text-warning-foreground">
        Anyone you share with can read all available versions and comments,
        including older text you&apos;ve since removed. Future changes appear
        automatically.
      </p>
      {share.publicLinkAvailable ? (
        <PublicLinkControls
          url={share.publicUrl}
          locked={locked}
          pending={pending !== null && pending.publicLink !== null}
          onChange={(publicLink) => update.mutate(changeOf({ publicLink }))}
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
          <ul
            aria-label="Invited people"
            className="flex flex-col divide-y divide-border/50"
          >
            {share.invites.map(({ email }) => (
              <InvitedRow
                key={email}
                email={email}
                locked={locked}
                removing={pending?.removeInvites.includes(email) === true}
                onRemove={() =>
                  update.mutate(changeOf({ removeInvites: [email] }))
                }
              />
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function PublicLinkControls(props: {
  readonly url: string | null;
  readonly locked: boolean;
  readonly pending: boolean;
  readonly onChange: (change: "on" | "off" | "rotate") => void;
}) {
  const { url, locked, pending, onChange } = props;
  const switchId = useId();
  const hintId = useId();
  const [confirmReplace, setConfirmReplace] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Label htmlFor={switchId}>Public link</Label>
          <p id={hintId} className="text-ui-xs text-muted-foreground">
            {url === null
              ? "Anyone with the link can read it without signing in."
              : "Anyone with the link can read it without signing in. Turning this off stops the link for good."}
          </p>
        </div>
        <span className="flex shrink-0 items-center gap-2">
          {pending ? (
            <AgentSpinningDots
              className={undefined}
              testId="artifact-share-link-pending"
              variant={undefined}
              tone="muted"
            />
          ) : null}
          <Switch
            id={switchId}
            aria-describedby={hintId}
            checked={url !== null}
            disabled={locked}
            onCheckedChange={(on) => onChange(on ? "on" : "off")}
          />
        </span>
      </div>
      {url === null ? null : (
        <div className="flex flex-wrap items-center gap-2">
          <CopyShareLinkButton key={url} url={url} />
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
