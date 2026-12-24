import { useState, type ReactNode } from "react";
import {
  useSandboxSetupVersionAction,
  type SandboxSetupRefusal,
  type SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import type { AskSandboxSetupBot } from "@/hooks/sandbox-setup/use-ask-bot-to-fix-setup";
import { useSandboxSetupEnvironment } from "@/hooks/sandbox-setup/use-sandbox-setup-environment";
import {
  isSandboxSetupOn,
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import { useSetupTime } from "@/hooks/sandbox-setup/use-setup-time";
import type {
  SandboxSetupProposalRead,
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupTarget,
  SandboxSetupVersion,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import { SandboxSetupError, SandboxSetupRefused } from "./sandbox-setup-cards";
import {
  SandboxSetupCardFooter,
  type SandboxSetupFooterAction,
  type SandboxSetupFooterActions,
} from "./sandbox-setup-card-footer";
import {
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  sandboxSetupStaleNote,
  sandboxSetupVersionName,
  setupFixPrompt,
  setupUpdatePrompt,
  type SandboxSetupCheck,
} from "./sandbox-setup-card-model";
import { SandboxSetupPastVersion } from "./sandbox-setup-past-version";
import { SavedSandboxSetup } from "./sandbox-setup-saved-setup";
import {
  SandboxSetupFailingBadge,
  SandboxSetupNotRunBadge,
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
} from "./sandbox-setup-version-card";
import { useSandboxSetupSaveFacts } from "./use-sandbox-setup-save-facts";

interface SandboxSetupProposalCardProps {
  readonly environmentId: string;
  readonly versionId: string;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly source:
    | {
        readonly kind: "review";
        readonly settings: SandboxSetupSettings;
        /** Given by Settings' own dialog, which a decision closes. */
        readonly onDecided: (() => void) | undefined;
      }
    | {
        readonly kind: "transcript";
        /** The way to ask the bot that wrote it, where there is one. */
        readonly askFor:
          | ((target: SandboxSetupTarget) => AskSandboxSetupBot | undefined)
          | undefined;
      };
}

export function SandboxSetupProposalCard(props: SandboxSetupProposalCardProps) {
  const { environmentId, versionId, source } = props;
  const query = useSandboxSetupVersion(environmentId, versionId);
  const read = query.data;
  // The last answer stands through a failed read: "no setup here" keeps the
  // card away, "on" keeps it drawn with the failure beside it. A stamped
  // card is drawn only under an "on" answer; a review is opened from
  // settings that said on, so its first failure shows.
  if (read === undefined || read === null || !isSandboxSetupOn(read))
    return read === undefined && source.kind === "review" && query.isError ? (
      <SandboxSetupError operation="load" />
    ) : null;
  if (source.kind === "transcript")
    return (
      <TranscriptProposalCard
        {...props}
        read={read}
        versionFailed={query.isError}
      />
    );
  return (
    <ReadProposalCard
      {...props}
      read={read}
      settings={source.settings}
      readFailed={query.isError}
    />
  );
}

/**
 * Drawn once the version read has said setup is on, so it always draws: the
 * card from the settings answer, or its head alone while that answer is
 * missing or disagrees.
 */
function TranscriptProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly versionFailed: boolean;
  },
) {
  const settings = useSandboxSetupSettings({
    environmentId: props.environmentId,
    os: props.read.version.os,
  });
  const readFailed = props.versionFailed || settings.isError;
  if (
    settings.data !== undefined &&
    settings.data !== null &&
    isSandboxSetupOn(settings.data)
  )
    return (
      <ReadProposalCard
        {...props}
        settings={settings.data}
        readFailed={readFailed}
      />
    );
  return (
    <>
      <SandboxSetupVersionCard
        environmentId={props.environmentId}
        repositories={props.repositories}
        version={null}
        versionNumber={props.read.version.versionNumber}
        badge={null}
        note={null}
        message={null}
        lastRow={null}
        past={false}
        footer={null}
      />
      {readFailed ? <SandboxSetupError operation="load" /> : null}
    </>
  );
}

function ReadProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly settings: SandboxSetupSettings;
    /** A read behind this card failed after its last answer: one error line. */
    readonly readFailed: boolean;
  },
) {
  const { environmentId, read, source, settings } = props;
  const failure = props.readFailed ? (
    <SandboxSetupError operation="load" />
  ) : null;
  if (!settings.setup.enabled) return failure;
  const { version, setup } = read;
  const evidence = "content" in version ? version : null;
  const repositories =
    source.kind === "review" &&
    evidence !== null &&
    evidence.proposalRepositories.length > 0
      ? evidence.proposalRepositories
      : props.repositories;
  if (source.kind === "review" && repositories.length === 0) return failure;
  if (version.state === "discarded" || version.replacedBy !== undefined)
    return (
      <>
        <SandboxSetupPastVersion
          environmentId={environmentId}
          version={version}
          evidence={evidence}
          repositories={repositories}
          turnOnCount={setup.turnOnCount}
          undoable={source.kind === "transcript"}
        />
        {failure}
      </>
    );
  if (version.state === "approved")
    return (
      <SavedSandboxSetup
        environmentId={environmentId}
        version={version}
        evidence={evidence}
        repositories={repositories}
        settings={settings}
        ask={askOf(source, { environmentId, os: version.os })}
        readFailed={props.readFailed}
      />
    );
  if (version.state === "ready" && source.kind === "review") return failure;
  return (
    <>
      <SandboxSetupProposalDecision
        {...props}
        repositories={repositories}
        view={version}
        evidence={evidence}
        canEdit={settings.canEdit}
        approved={settings.approved}
        expectedState={version.state}
        turnOnCount={setup.turnOnCount}
        decidable={setup.turnOnCount === settings.setup.turnOnCount}
        inUseId={settings.running?.versionId ?? null}
      />
      {failure}
    </>
  );
}

interface ProposalDecisionProps extends SandboxSetupProposalCardProps {
  readonly view: SandboxSetupVersionStatus;
  readonly evidence: SandboxSetupVersion | null;
  readonly canEdit: boolean;
  /** The setup that is saved now. */
  readonly approved: SandboxSetupSettings["approved"];
  readonly expectedState: "ready" | "sent";
  /** The version read's generation, the one a decision is submitted at. */
  readonly turnOnCount: number;
  /**
   * Whether the Settings read is at that generation too. Each read polls on
   * its own, so after setup is turned off and on they can disagree for a
   * poll; a decision is offered only once they agree, whichever answered
   * first, and the pill never reads the Settings generation.
   */
  readonly decidable: boolean;
  /** The version running sandboxes have now, if any. */
  readonly inUseId: string | null;
}

function SandboxSetupProposalDecision(props: ProposalDecisionProps) {
  const { environmentId, view, evidence } = props;
  const action = useSandboxSetupVersionAction(
    environmentId,
    props.versionId,
    props.turnOnCount,
  );
  const mine = props.canEdit && evidence !== null;
  const standing = proposalStanding({
    current: view.current,
    refused: cardPress(action).refusal?.code ?? null,
    sent: props.expectedState === "sent",
    // A sent proposal is decided where it is reviewed, not where it was made.
    decidesHere: props.source.kind === "review" && mine,
  });
  const changed = standing === "changed";
  const stale = useStaleReason(changed ? evidence : null, props.approved);
  const failing =
    evidence === null ? [] : sandboxSetupFailingChecks(evidence.content);
  return (
    <SandboxSetupVersionCard
      environmentId={environmentId}
      repositories={props.repositories}
      version={evidence}
      versionNumber={view.versionNumber}
      badge={
        <DecisionBadge
          standing={standing}
          failing={failing.length}
          notRun={
            evidence === null
              ? 0
              : sandboxSetupChecksNotRun(evidence.content).length
          }
          mine={mine}
        />
      }
      note={
        changed
          ? (stale?.note ??
            "The setup changed since this was written, so it cannot be saved as it is.")
          : null
      }
      message={null}
      past={false}
      lastRow={null}
      footer={
        <ProposalFooter
          {...props}
          changed={changed}
          savedByViewer={stale?.byViewer === true}
          failing={failing}
        />
      }
    />
  );
}

function ProposalFooter(
  props: ProposalDecisionProps & {
    readonly changed: boolean;
    /** The setup that made this one stale is the viewer's own. */
    readonly savedByViewer: boolean;
    readonly failing: readonly SandboxSetupCheck[];
  },
) {
  const { environmentId, versionId, turnOnCount, view, evidence } = props;
  const { source, expectedState, changed } = props;
  const { userId } = useSandboxSetupIdentity();
  const { openSetup } = useSandboxSetupEnvironment(environmentId);
  const action = useSandboxSetupVersionAction(
    environmentId,
    versionId,
    turnOnCount,
  );
  const { ask, asked } = useAskSetupBot(source, {
    environmentId,
    os: view.os,
  });
  const isTranscript = source.kind === "transcript";
  const onDecided = isTranscript ? undefined : source.onDecided;
  const decide = (intent: SandboxSetupVersionIntent) => {
    action.mutate(
      { action: intent, versionId, turnOnCount, expectedState },
      {
        onSuccess: (outcome) => {
          if (outcome.kind === "approved" || outcome.kind === "discarded")
            onDecided?.();
        },
      },
    );
  };
  const offered = isOffered({
    changed,
    decidable: props.decidable,
    editable: props.canEdit,
    ready: expectedState === "ready",
  });
  const onSave = useSandboxSetupSaveFacts({
    environmentId,
    os: view.os,
    proposed: offered ? evidence : null,
    inUseId: props.inUseId,
    saves: props.canEdit,
  });
  const actions =
    evidence === null
      ? noActions
      : proposalActions({
          editable: props.canEdit,
          ready: expectedState === "ready",
          mayDiscard: canDiscardProposal(
            expectedState,
            props.canEdit,
            isTranscript ? view.sender?.userId : undefined,
            userId,
          ),
          decidable: props.decidable,
          changed,
          failing: props.failing,
          pending: action.isPending,
          pendingAction: action.pendingAction,
          decide,
          ask,
          asked,
          openSetup: onDecided === undefined ? openSetup : null,
          savedByViewer: props.savedByViewer,
        });
  return (
    <SandboxSetupCardFooter
      actions={actions}
      message={decisionFailure(cardPress(action))}
      onSave={onSave}
    />
  );
}

/**
 * Who saved the setup that made `stale` stale, and when; `null` where that is
 * not known, or for a proposal written before versions were counted.
 */
function useStaleReason(
  stale: SandboxSetupVersion | null,
  approved: SandboxSetupSettings["approved"],
): { readonly note: string; readonly byViewer: boolean } | null {
  const { userId } = useSandboxSetupIdentity();
  const name = sandboxSetupVersionName(stale?.versionNumber);
  const saved =
    stale === null || stale.baseVersionId === approved?.versionId
      ? null
      : approved;
  const when = useSetupTime(saved?.approvedAt);
  if (stale === null || name === null || saved === null || when === null)
    return null;
  const { approver } = saved;
  const byViewer = approver !== null && approver.userId === userId;
  return {
    note: sandboxSetupStaleNote({
      name,
      savedBy: byViewer ? "You" : (approver?.displayName ?? "Someone"),
      when,
      compares: stale.baseScript !== null,
    }),
    byViewer,
  };
}

function askOf(
  source: SandboxSetupProposalCardProps["source"],
  target: SandboxSetupTarget,
): AskSandboxSetupBot | undefined {
  return source.kind === "transcript" ? source.askFor?.(target) : undefined;
}

/** Asks the bot once: a second press while it works would only repeat it. */
function useAskSetupBot(
  source: SandboxSetupProposalCardProps["source"],
  target: SandboxSetupTarget,
): {
  readonly ask: ((prompt: string) => void) | undefined;
  readonly asked: boolean;
} {
  const [asked, setAsked] = useState(false);
  const ask = askOf(source, target);
  return {
    ask:
      ask === undefined
        ? undefined
        : (prompt) => setAsked(ask.send(prompt, null) === "taken"),
    asked,
  };
}

/** What stands between a proposal and its decision, or `null` for nothing. */
type ProposalStanding = "changed" | "waiting" | null;

function proposalStanding(input: {
  readonly current: boolean;
  readonly refused: string | null;
  readonly sent: boolean;
  readonly decidesHere: boolean;
}): ProposalStanding {
  if (!input.current || input.refused === "setup_out_of_date") return "changed";
  if (input.refused === "setup_waiting") return "waiting";
  return input.sent && !input.decidesHere ? "waiting" : null;
}

/** Whether Save or Send is on offer: discarding a proposal sets nothing off. */
function isOffered(input: {
  readonly changed: boolean;
  readonly decidable: boolean;
  readonly editable: boolean;
  readonly ready: boolean;
}): boolean {
  return !input.changed && input.decidable && (input.editable || input.ready);
}

const noActions: SandboxSetupFooterActions = {
  primary: null,
  secondary: null,
  discard: null,
};

interface CardPress {
  readonly refusal: SandboxSetupRefusal | null;
  readonly isError: boolean;
}

/**
 * What became of the last press made on this card. The version's line shares
 * the state of its actions, and says itself what became of an Undo.
 */
function cardPress(
  action: CardPress & {
    readonly lastAction: SandboxSetupVersionIntent | undefined;
  },
): CardPress {
  return action.lastAction === "restore"
    ? { refusal: null, isError: false }
    : action;
}

function decisionFailure({ refusal, isError }: CardPress): ReactNode {
  if (refusal !== null) return <SandboxSetupRefused {...refusal} />;
  return isError ? <SandboxSetupError operation="save" /> : null;
}

function DecisionBadge(props: {
  readonly standing: ProposalStanding;
  readonly failing: number;
  readonly notRun: number;
  /** Whether the viewer is the one to decide. */
  readonly mine: boolean;
}) {
  if (props.standing !== null)
    return <SandboxSetupVersionBadge pill={props.standing} />;
  if (props.failing > 0)
    return <SandboxSetupFailingBadge count={props.failing} />;
  if (props.notRun > 0) return <SandboxSetupNotRunBadge count={props.notRun} />;
  return props.mine ? <SandboxSetupVersionBadge pill="decide" /> : null;
}

function canDiscardProposal(
  expectedState: "ready" | "sent",
  canEdit: boolean,
  senderId: string | undefined,
  viewerId: string | null,
): boolean {
  return (
    expectedState === "ready" ||
    canEdit ||
    (viewerId !== null && senderId === viewerId)
  );
}

function proposalActions(input: {
  readonly editable: boolean;
  readonly ready: boolean;
  readonly mayDiscard: boolean;
  readonly decidable: boolean;
  readonly changed: boolean;
  readonly failing: readonly SandboxSetupCheck[];
  readonly pending: boolean;
  readonly pendingAction: SandboxSetupVersionIntent | undefined;
  readonly decide: (intent: SandboxSetupVersionIntent) => void;
  readonly ask: ((prompt: string) => void) | undefined;
  /** The bot has been asked, and one message is enough. */
  readonly asked: boolean;
  readonly openSetup: (() => void) | null;
  readonly savedByViewer: boolean;
}): SandboxSetupFooterActions {
  const { changed, failing, pending, ask, openSetup } = input;
  const decision = (
    label: string,
    intent: SandboxSetupVersionIntent,
  ): SandboxSetupFooterAction => ({
    label,
    onPress: () => input.decide(intent),
    working: input.pendingAction === intent,
    disabled: pending,
  });
  const askFor = (
    label: string,
    prompt: string,
  ): SandboxSetupFooterAction | null =>
    ask === undefined
      ? null
      : {
          label,
          onPress: () => ask(prompt),
          working: false,
          disabled: pending || input.asked,
        };
  const discard =
    input.mayDiscard && input.decidable ? decision("Discard", "discard") : null;
  if (changed)
    return {
      primary: askFor("Ask the bot to update", setupUpdatePrompt),
      secondary:
        openSetup === null
          ? null
          : {
              label: input.savedByViewer
                ? "See what you saved"
                : "See what they saved",
              onPress: openSetup,
              working: false,
              disabled: false,
            },
      discard,
    };
  if (!input.decidable || !(input.editable || input.ready))
    return { primary: null, secondary: null, discard };
  if (failing.length === 0)
    return {
      primary: input.editable
        ? decision("Save", "approve")
        : decision("Send", "send"),
      secondary: null,
      discard,
    };
  return {
    primary: askFor("Ask the bot to fix", setupFixPrompt(failing)),
    secondary: input.editable
      ? decision("Save anyway", "approve")
      : decision("Send", "send"),
    discard,
  };
}
