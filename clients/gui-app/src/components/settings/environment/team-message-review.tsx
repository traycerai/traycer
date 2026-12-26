import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { useId, useState, type ReactNode } from "react";
import {
  ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES,
  environmentA2aScreeningGuideSchema,
  type EnvironmentA2aScreeningMode,
  type EnvironmentA2aScreeningPolicy,
  type EnvironmentA2aScreeningPolicyChange,
  type EnvironmentA2aScreeningPolicyPutResponse,
} from "@traycer/protocol/host/environment/configuration-contracts";
import {
  SettingsSegmentedControl,
  type SettingsSegmentedOption,
} from "@/components/settings/controls/settings-segmented-control";
import { Button } from "@/components/ui/button";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useVerifiedSession } from "@/hooks/auth/use-verified-session";
import {
  autoSelectable,
  putStandingLoss,
  useA2aScreeningPolicyMutation,
  useA2aScreeningPolicyQuery,
  useA2aScreeningStatusQuery,
} from "@/hooks/environment/team/use-a2a-screening-policy-query";
import { useArtifactSharingPolicyQuery } from "@/hooks/environment/team/use-artifact-sharing-policy-query";
import { useBoundedRead } from "@/hooks/environment/team/use-bounded-read";
import { environmentReadData } from "@/hooks/environment/environment-read-data";
import { InlineReviewQueue } from "@/components/a2a-review/a2a-review-queue-dialog";
import { useConfigurationSource } from "./configuration-source";
import { ConfigurationConflict } from "./configuration-conflict";
import {
  SwitchToAutoDialog,
  TeamArtifactSharing,
} from "./team-artifact-sharing";
import { ConfigurationReadFailed } from "./team-read-failed";
import { useConfigurationName } from "./team-pick-label";

/**
 * Human review and Auto. Auto can't be newly chosen while it isn't
 * selectable; a saved Auto stays chosen until the person switches away.
 */
function modeOptions(
  mode: EnvironmentA2aScreeningMode,
  canChooseAuto: boolean,
): ReadonlyArray<SettingsSegmentedOption<EnvironmentA2aScreeningMode>> {
  return [
    { value: "human", label: "Human review" },
    {
      value: "auto",
      label: "Auto",
      disabled: !canChooseAuto && mode !== "auto",
    },
  ];
}

const MODE_DESCRIPTION: Readonly<Record<EnvironmentA2aScreeningMode, string>> =
  {
    human:
      "Admins approve or reject messages from other environments before the bot sees them.",
    auto: "Auto checks messages from other environments, counting toward your team's usual AI usage. Admins review any message Auto flags, is unsure about, or can't check.",
  };

const utf8 = new TextEncoder();

/**
 * A team's review queue and its policy
 * editor, for current Admins with a verified session. The editor belongs to
 * one session in one environment: a sign-out, another account, the
 * same account signed in again, a regained cloud verdict, or another
 * environment starts it with nothing from before, and a write still in flight
 * answers nothing into it. The session's own reads, polls and token
 * refreshes keep it.
 */
export function TeamMessageReview(): ReactNode {
  const source = useConfigurationSource();
  const session = useVerifiedSession();
  if (source.kind !== "pool" || source.configuration !== "team")
    return (
      <SettingsPanelShell
        title="Message review"
        description="Choose a team to review its messages."
      >
        {null}
      </SettingsPanelShell>
    );
  if (session === null) return null;
  if (source.effectiveRole !== "admin")
    return (
      <SettingsPanelShell
        title="Message review"
        description="Only team admins can review messages."
      >
        {null}
      </SettingsPanelShell>
    );
  return (
    <MessageReviewBlock
      key={JSON.stringify([session, source.environmentId])}
      environmentId={source.environmentId}
      session={session}
    />
  );
}

/** Saved instructions as one read showed them: their policy's revision and text. */
interface SavedInstructions {
  readonly revision: string;
  readonly guide: string | null;
}

/**
 * Unsaved instructions and the saved ones they were begun from. A change
 * begun from saved instructions sends {@link revisionFrom} them, so another
 * Admin's change to the instructions is refused (`stale`) instead of
 * overwritten, and a change to the mode alone refuses nothing.
 */
interface InstructionsDraft {
  readonly text: string;
  readonly base: SavedInstructions;
}

/** The revision a change begun from `base` sends against `policy`. */
function revisionFrom(
  policy: EnvironmentA2aScreeningPolicy,
  base: SavedInstructions,
): string {
  return policy.guide === base.guide ? policy.revision : base.revision;
}

/**
 * The draft after an edit to `text`. Text back at the saved instructions ends
 * it, so the field follows the next read again.
 */
function editedDraft(
  policy: EnvironmentA2aScreeningPolicy,
  draft: InstructionsDraft | null,
  text: string,
): InstructionsDraft | null {
  if (text === (policy.guide ?? "")) return null;
  if (draft !== null) return { ...draft, text };
  return { text, base: { revision: policy.revision, guide: policy.guide } };
}

type WriteIssue = "invalid" | "unavailable" | null;

/**
 * The editor's own state, gone with the editor when its origin loses
 * standing. `answered` is the policy the last write answered, shown until a
 * read is as new; `unsaved` is the person's text a `stale` answer kept from
 * being re-sent, shown beside the field to copy.
 */
interface ReviewState {
  readonly answered: EnvironmentA2aScreeningPolicy | null;
  readonly draft: InstructionsDraft | null;
  readonly conflict: boolean;
  readonly unsaved: string | null;
  readonly issue: WriteIssue;
}

const INITIAL_REVIEW_STATE: ReviewState = {
  answered: null,
  draft: null,
  conflict: false,
  unsaved: null,
  issue: null,
};

/** The later of two reads of the policy; its revision only moves forward. */
function newerPolicy(
  read: EnvironmentA2aScreeningPolicy,
  answered: EnvironmentA2aScreeningPolicy | null,
): EnvironmentA2aScreeningPolicy {
  return answered !== null && BigInt(answered.revision) > BigInt(read.revision)
    ? answered
    : read;
}

/** A write's answer other than `forbidden`, which always loses standing. */
type AdmittedAnswer = Exclude<
  EnvironmentA2aScreeningPolicyPutResponse,
  { readonly outcome: "forbidden" }
>;

/**
 * The state after a write's answer that kept standing. A saved change to the
 * instructions ends the draft. A `stale` instructions save shows the policy as
 * it stands and keeps the sent text to copy, never re-sent; a `stale` reset or
 * mode change keeps the draft.
 */
function afterAnswer(
  state: ReviewState,
  change: EnvironmentA2aScreeningPolicyChange,
  answer: AdmittedAnswer,
): ReviewState {
  switch (answer.outcome) {
    case "saved":
      return change.kind === "mode"
        ? { ...state, answered: answer.policy }
        : { ...state, answered: answer.policy, draft: null, unsaved: null };
    case "stale":
      return change.kind === "guide"
        ? {
            ...state,
            answered: answer.current,
            conflict: true,
            draft: null,
            unsaved: change.guide,
          }
        : { ...state, answered: answer.current, conflict: true };
    case "refused":
      return {
        ...state,
        issue: answer.reason === "invalid" ? "invalid" : "unavailable",
      };
  }
}

/** What the instructions field shows, and what a save of it sends. */
interface InstructionsView {
  readonly text: string;
  readonly revision: string;
  readonly tooLong: boolean;
  readonly canSave: boolean;
}

function instructionsView(
  policy: EnvironmentA2aScreeningPolicy,
  draft: InstructionsDraft | null,
): InstructionsView {
  const saved = policy.guide ?? "";
  if (draft === null)
    return {
      text: saved,
      revision: policy.revision,
      tooLong: false,
      canSave: false,
    };
  return {
    text: draft.text,
    revision: revisionFrom(policy, draft.base),
    tooLong:
      utf8.encode(draft.text).byteLength >
      ENVIRONMENT_A2A_SCREENING_GUIDE_MAX_BYTES,
    canSave:
      draft.text !== saved &&
      environmentA2aScreeningGuideSchema.safeParse(draft.text).success,
  };
}

const UNAVAILABLE = "Message review is unavailable right now.";
const AUTO_UNAVAILABLE = "Auto isn't available to turn on right now.";

/**
 * One origin's read and what it shows. The editor, and with it every draft,
 * kept text, notice, confirmation and write in flight, exists only while the
 * origin holds a policy, and belongs to one standing generation: a loss of
 * standing replaces the policy and unmounts it, and only a later read that
 * answers brings an editor back, a new one, from the server alone. A lost 403
 * hides the block.
 */
function MessageReviewBlock(props: {
  readonly environmentId: string;
  readonly session: string;
}): ReactNode {
  const { environmentId, session } = props;
  const query = useA2aScreeningPolicyQuery(environmentId, session);
  const read = useBoundedRead(query);
  // Only an enabled read's own answer for this origin.
  const held = query.isEnabled ? environmentReadData(query) : undefined;
  // Asked for the generation the held policy was published in, and not before.
  const status = useA2aScreeningStatusQuery(
    environmentId,
    session,
    held?.standing === "held" ? held.generation : null,
  );
  if (held?.standing === "lost" && held.reason === "forbidden") return null;
  let body: ReactNode = <MutedAgentSpinner />;
  if (held?.standing === "held")
    body = (
      <MessageReviewEditor
        key={held.generation}
        environmentId={environmentId}
        session={session}
        generation={held.generation}
        read={held.policy}
        canChooseAuto={autoSelectable(status)}
      />
    );
  else if (held?.standing === "lost")
    body = (
      <p role="status" className="text-ui-sm text-muted-foreground">
        {UNAVAILABLE}
      </p>
    );
  else if (read.failed)
    body = (
      <ConfigurationReadFailed page="message review" onRetry={read.retry} />
    );
  return (
    <SettingsPanelShell
      title="Message review"
      wide
      bodyClassName="flex flex-col gap-5 overflow-visible rounded-none border-none bg-transparent"
    >
      <div className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card/40 p-4 @container">
        {body}
      </div>
      {held?.standing === "held" ? (
        <div className="flex flex-col gap-4 rounded-xl border border-border/60 bg-card/40 p-4">
          <TeamArtifactSharing environmentId={environmentId} />
        </div>
      ) : null}
      <InlineReviewQueue environmentId={environmentId} />
    </SettingsPanelShell>
  );
}

function MessageReviewEditor(props: {
  readonly environmentId: string;
  readonly session: string;
  /** The origin's standing generation this editor was mounted in. */
  readonly generation: number;
  readonly read: EnvironmentA2aScreeningPolicy;
  /** Whether Auto can be newly chosen right now. */
  readonly canChooseAuto: boolean;
}): ReactNode {
  const { environmentId } = props;
  const mutation = useA2aScreeningPolicyMutation(
    environmentId,
    props.session,
    props.generation,
  );
  const teamName = useConfigurationName();
  const [state, setState] = useState<ReviewState>(INITIAL_REVIEW_STATE);
  // The saved instructions the open Reset confirmation would remove.
  const [resetting, setResetting] = useState<SavedInstructions | null>(null);
  const [confirmingAuto, setConfirmingAuto] = useState(false);
  const sharing = useArtifactSharingPolicyQuery(environmentId);
  const policy = newerPolicy(props.read, state.answered);
  const view = instructionsView(policy, state.draft);
  const pending = mutation.isPending;
  const savingInstructions =
    pending && mutation.variables.change.kind === "guide";

  const send = (
    revision: string,
    change: EnvironmentA2aScreeningPolicyChange,
  ): void => {
    setState((current) => ({ ...current, conflict: false, issue: null }));
    mutation.mutate(
      { environmentId, revision, change },
      {
        onSuccess: (answer) => {
          setResetting(null);
          setConfirmingAuto(false);
          // A loss of standing retired the origin when the write completed,
          // which unmounts this editor.
          if (
            answer.outcome === "forbidden" ||
            putStandingLoss(answer) !== null
          )
            return;
          setState((current) => afterAnswer(current, change, answer));
        },
      },
    );
  };

  const chooseMode = (mode: EnvironmentA2aScreeningMode): void => {
    // Only a current read that says sharing is off settles that Auto brings no
    // link back; one a failed refresh left behind does not.
    const sharingOff = sharing.isSuccess && !sharing.data.enabled;
    if (mode === "auto" && policy.mode === "human" && !sharingOff)
      setConfirmingAuto(true);
    else send(policy.revision, { kind: "mode", mode });
  };

  return (
    <>
      {state.conflict ? <ConfigurationConflict changedBy={null} /> : null}
      <div className="grid gap-4 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-2">
          <SettingsSegmentedControl
            value={policy.mode}
            options={modeOptions(policy.mode, props.canChooseAuto)}
            ariaLabel="Message review"
            disabled={pending}
            onChange={chooseMode}
          />
          {pending && mutation.variables.change.kind === "mode" ? (
            <span
              role="status"
              className="flex items-center gap-1 text-ui-xs text-muted-foreground"
            >
              <MutedAgentSpinner />
              Saving review mode…
            </span>
          ) : null}
          <p className="text-ui-xs text-muted-foreground">
            {MODE_DESCRIPTION[policy.mode]}
          </p>
          {props.canChooseAuto ? null : (
            <p className="text-ui-xs text-muted-foreground">
              {AUTO_UNAVAILABLE}
            </p>
          )}
        </div>
        <InstructionsField
          view={view}
          pending={pending}
          saving={savingInstructions}
          canReset={policy.guide !== null}
          onChange={(text) =>
            setState((current) => ({
              ...current,
              draft: editedDraft(policy, current.draft, text),
            }))
          }
          onSave={() =>
            send(view.revision, { kind: "guide", guide: view.text })
          }
          onReset={() =>
            setResetting({ revision: policy.revision, guide: policy.guide })
          }
        />
      </div>
      <UnsavedInstructions text={state.unsaved} />
      {state.issue === null ? null : (
        <p role="status" className="text-ui-sm text-muted-foreground">
          {state.issue === "invalid"
            ? "This change couldn't be saved."
            : UNAVAILABLE}
        </p>
      )}
      <ConfirmDestructiveDialog
        open={resetting !== null}
        onOpenChange={(open) => {
          if (!open) setResetting(null);
        }}
        title="Reset the judge instructions?"
        description={`This removes ${teamName}'s judge instructions. Auto then follows only its own rules.`}
        cascadeSummary={null}
        actionLabel="Reset"
        isPending={pending}
        blockedReason={null}
        onConfirm={() => {
          // Sent against what the confirmation named: another Admin's change
          // to the instructions since it opened makes the reset `stale`.
          if (resetting !== null)
            send(revisionFrom(policy, resetting), { kind: "reset_guide" });
        }}
      />
      <SwitchToAutoDialog
        open={confirmingAuto}
        sharingKnown={sharing.isSuccess}
        isPending={pending}
        blockedReason={props.canChooseAuto ? null : AUTO_UNAVAILABLE}
        onOpenChange={setConfirmingAuto}
        onConfirm={() => send(policy.revision, { kind: "mode", mode: "auto" })}
      />
    </>
  );
}

function InstructionsField(props: {
  readonly view: InstructionsView;
  readonly pending: boolean;
  /** An instructions save is in flight. */
  readonly saving: boolean;
  /** Instructions are saved, so there is something to reset. */
  readonly canReset: boolean;
  readonly onChange: (text: string) => void;
  readonly onSave: () => void;
  readonly onReset: () => void;
}): ReactNode {
  const { view, pending } = props;
  const fieldId = useId();
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={fieldId}>Judge instructions</Label>
      <p className="text-ui-xs text-muted-foreground">
        Optional. Auto follows these on top of its own rules.
      </p>
      <Textarea
        id={fieldId}
        value={view.text}
        disabled={pending}
        aria-invalid={view.tooLong || undefined}
        data-testid="team-message-review-instructions"
        onChange={(event) => props.onChange(event.target.value)}
      />
      {view.tooLong ? (
        <p role="status" className="text-ui-xs text-destructive">
          Instructions can be up to 16 KB.
        </p>
      ) : null}
      <div className="flex justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={pending || !props.canReset}
          onClick={props.onReset}
        >
          Reset
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={!view.canSave || pending}
          onClick={props.onSave}
        >
          Save{props.saving ? <MutedAgentSpinner /> : null}
        </Button>
      </div>
    </div>
  );
}

/** The text a `stale` instructions save kept from being re-sent, to copy. */
function UnsavedInstructions(props: {
  readonly text: string | null;
}): ReactNode {
  const fieldId = useId();
  if (props.text === null) return null;
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={fieldId}>Your unsaved instructions</Label>
      <Textarea
        id={fieldId}
        value={props.text}
        readOnly
        data-testid="team-message-review-unsaved"
      />
    </div>
  );
}
