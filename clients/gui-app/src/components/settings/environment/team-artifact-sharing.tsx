import { useId, useState, type ReactNode } from "react";
import type { EnvironmentArtifactSharingPolicy } from "@traycer/protocol/host/environment/configuration-contracts";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import {
  useArtifactSharingPolicyMutation,
  useArtifactSharingPolicyQuery,
} from "@/hooks/environment/team/use-artifact-sharing-policy-query";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { ConfigurationConflict } from "./configuration-conflict";
import { ConfigurationReadFailed } from "./team-read-failed";

const BLOCKED_BY_REVIEW =
  "Sharing is off while every incoming message is reviewed.";

/** A team's artifact sharing switch, for a current Admin. */
export function TeamArtifactSharing(props: {
  readonly environmentId: string;
}): ReactNode {
  const query = useArtifactSharingPolicyQuery(props.environmentId);
  const read = useBoundedRead(query);
  const policy = environmentReadData(query);
  if (policy !== undefined)
    return (
      <ArtifactSharingSwitch
        environmentId={props.environmentId}
        policy={policy}
      />
    );
  if (read.failed)
    return (
      <ConfigurationReadFailed
        page="artifact sharing setting"
        onRetry={read.retry}
      />
    );
  return <MutedAgentSpinner />;
}

/** The switch shows whether sharing is allowed now, so Human review draws it off. */
function ArtifactSharingSwitch(props: {
  readonly environmentId: string;
  readonly policy: EnvironmentArtifactSharingPolicy;
}): ReactNode {
  const { environmentId, policy } = props;
  const mutation = useArtifactSharingPolicyMutation();
  const [confirming, setConfirming] = useState(false);
  const switchId = useId();
  const descriptionId = useId();
  const blocked = policy.verdict.reason === "human-review";
  const pending = mutation.isPending;
  const outcome = mutation.data?.outcome;

  const save = (enabled: boolean): void => {
    mutation.mutate(
      { environmentId, revision: policy.revision, enabled },
      { onSuccess: () => setConfirming(false) },
    );
  };

  return (
    <>
      {outcome === "stale" ? <ConfigurationConflict changedBy={null} /> : null}
      <div className="flex items-start justify-between gap-6">
        <div className="flex min-w-0 flex-col gap-2">
          <Label htmlFor={switchId}>Artifact sharing</Label>
          <div
            id={descriptionId}
            className="flex flex-col gap-2 text-ui-xs text-muted-foreground"
          >
            <p>
              Team admins and editors can share an artifact outside the team by
              public link or email invitation. Turning this off pauses existing
              links and invitations.
            </p>
            {blocked ? <p>{BLOCKED_BY_REVIEW}</p> : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {pending ? <MutedAgentSpinner /> : null}
          <Switch
            id={switchId}
            aria-describedby={descriptionId}
            checked={policy.verdict.allowed}
            disabled={blocked || pending}
            onCheckedChange={(enabled) => {
              if (enabled) setConfirming(true);
              else save(false);
            }}
          />
        </div>
      </div>
      {outcome === "forbidden" || outcome === "refused" ? (
        <p role="status" className="text-ui-sm text-muted-foreground">
          This change couldn't be saved.
        </p>
      ) : null}
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title="Turn on artifact sharing?"
        description="Existing links and invitations will work again, and will show versions and comments added meanwhile."
        cascadeSummary={null}
        actionLabel="Turn on"
        isPending={pending}
        blockedReason={blocked ? BLOCKED_BY_REVIEW : null}
        onConfirm={() => save(true)}
      />
    </>
  );
}

/**
 * Asked before Auto replaces Human review, which lifts its block on sharing.
 */
export function SwitchToAutoDialog(props: {
  readonly open: boolean;
  /** Whether the sharing setting was read, rather than unknown. */
  readonly sharingKnown: boolean;
  readonly isPending: boolean;
  readonly blockedReason: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  return (
    <ConfirmDestructiveDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title="Switch to Auto?"
      description={
        props.sharingKnown
          ? "This also turns artifact sharing back on. Existing links and invitations will work again, and will show versions and comments added meanwhile."
          : "If artifact sharing is on, existing links and invitations will work again, and will show versions and comments added meanwhile."
      }
      cascadeSummary={null}
      actionLabel="Switch to Auto"
      isPending={props.isPending}
      blockedReason={props.blockedReason}
      onConfirm={props.onConfirm}
    />
  );
}
