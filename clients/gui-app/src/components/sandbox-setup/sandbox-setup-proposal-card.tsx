import { useState, type ReactNode } from "react";
import {
  useSandboxSetupVersionAction,
  type SandboxSetupRefusal,
  type SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import { useSandboxSetupEnvironment } from "@/hooks/sandbox-setup/use-sandbox-setup-environment";
import {
  knownSandboxSetupFailureKind,
  sandboxSetupVersionBuild,
  type SandboxSetupBuild,
} from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
  isSandboxSetupOn,
  useSandboxSetupBuilds,
  useSandboxSetupIdentity,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type {
  SandboxSetupProposalRead,
  SandboxSetupRepository,
  SandboxSetupSettings,
  SandboxSetupTarget,
  SandboxSetupVersion,
  SandboxSetupVersionStatus,
} from "./sandbox-setup-account";
import { SandboxSetupError, SandboxSetupRefused } from "./sandbox-setup-cards";
import { SandboxSetupBuildControls } from "./sandbox-setup-build-controls";
import {
  SandboxSetupCardFooter,
  type SandboxSetupFooterAction,
  type SandboxSetupFooterActions,
} from "./sandbox-setup-card-footer";
import {
  sandboxSetupChecksNotRun,
  sandboxSetupFailingChecks,
  setupFixPrompt,
  setupUpdatePrompt,
  type SandboxSetupCheck,
} from "./sandbox-setup-card-model";
import { SandboxSetupSettledLine } from "./sandbox-setup-settled-line";
import {
  SandboxSetupFailingBadge,
  SandboxSetupNotRunBadge,
  SandboxSetupVersionBadge,
  SandboxSetupVersionCard,
  type SandboxSetupVersionPill,
} from "./sandbox-setup-version-card";

/**
 * Asks the bot for `prompt`, and says whether its chat took it: a prompt that
 * opens a new chat instead is not taken here.
 */
export type AskSandboxSetupBot = (prompt: string) => boolean;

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
        badge={null}
        note={null}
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
  if (version.state === "approved")
    return (
      <ApprovedSandboxSetup
        environmentId={environmentId}
        version={version}
        evidence={evidence}
        repositories={repositories}
        isCurrentApproval={settings.approved?.versionId === version.versionId}
        readFailed={props.readFailed}
      />
    );
  if (version.state === "discarded")
    return (
      <>
        <SandboxSetupSettledLine
          outcome={version.replaced ? "replaced" : "discarded"}
          repositories={repositories}
          details={null}
        />
        {failure}
      </>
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
        expectedState={version.state}
        turnOnCount={setup.turnOnCount}
        decidable={setup.turnOnCount === settings.setup.turnOnCount}
      />
      {failure}
    </>
  );
}

function ApprovedSandboxSetup(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  readonly evidence: SandboxSetupVersion | null;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly isCurrentApproval: boolean;
  readonly readFailed: boolean;
}) {
  const { environmentId, version, evidence, isCurrentApproval } = props;
  const builds = useSandboxSetupBuilds(environmentId, true);
  // No builds answer (loading, or no such route): the card without a build pill.
  const known = builds.data ?? null;
  const build =
    known === null ? undefined : sandboxSetupVersionBuild(known, version);
  const missingBuildPill =
    known !== null && isCurrentApproval ? "building" : null;
  const pill = build === undefined ? missingBuildPill : buildPill(build);
  const failedBuild =
    build !== undefined && pill === "failed" ? build : undefined;
  const canFix = isCurrentApproval && failedBuild?.failureKind === "script";
  return (
    <>
      <SandboxSetupSettledLine
        outcome="saved"
        repositories={props.repositories}
        details={
          evidence === null && pill === null ? null : (
            <SavedSetupCard
              environmentId={environmentId}
              repositories={props.repositories}
              version={evidence}
              pill={pill}
              failedBuild={failedBuild}
              canFix={canFix}
            />
          )
        }
      />
      {props.readFailed || builds.isError ? (
        <SandboxSetupError operation="load" />
      ) : null}
    </>
  );
}

/** What was saved, read-only, with how its image is doing. */
function SavedSetupCard(props: {
  readonly environmentId: string;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly version: SandboxSetupVersion | null;
  readonly pill: SandboxSetupVersionPill | null;
  readonly failedBuild: SandboxSetupBuild | undefined;
  readonly canFix: boolean;
}) {
  const { environmentId, pill, failedBuild } = props;
  return (
    <SandboxSetupVersionCard
      environmentId={environmentId}
      repositories={props.repositories}
      version={props.version}
      badge={pill === null ? null : <SandboxSetupVersionBadge pill={pill} />}
      note={null}
      footer={
        failedBuild === undefined ? null : (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <SandboxSetupBuildControls
              environmentId={environmentId}
              build={failedBuild}
              canFix={props.canFix}
              beforeFixOpen={null}
            />
          </div>
        )
      }
    />
  );
}

function buildPill(build: SandboxSetupBuild): SandboxSetupVersionPill | null {
  switch (build.state) {
    case "queued":
    case "running":
      return "building";
    case "built":
    case "nothing-new":
      return "built";
    case "failed":
      switch (knownSandboxSetupFailureKind(build.failureKind)) {
        // `null` is a kind this app does not know: an ordinary failure.
        case "script":
        case "platform":
        case null:
          return "failed";
        case "replaced":
          return "replaced";
        case "stopped":
          return null;
      }
  }
}

function SandboxSetupProposalDecision(
  props: SandboxSetupProposalCardProps & {
    readonly view: SandboxSetupVersionStatus;
    readonly evidence: SandboxSetupVersion | null;
    readonly canEdit: boolean;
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
  },
) {
  const {
    environmentId,
    versionId,
    turnOnCount,
    view,
    evidence,
    source,
    expectedState,
  } = props;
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
  const mine = props.canEdit && evidence !== null;
  const standing = proposalStanding({
    current: view.current,
    refused: action.refusal?.code ?? null,
    sent: expectedState === "sent",
    // A sent proposal is decided where it is reviewed, not where it was made.
    decidesHere: !isTranscript && mine,
  });
  const changed = standing === "changed";
  const failing =
    evidence === null ? [] : sandboxSetupFailingChecks(evidence.content);
  const mayDiscard = canDiscardProposal(
    expectedState,
    props.canEdit,
    isTranscript ? view.sender?.userId : undefined,
    userId,
  );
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
  const actions =
    evidence === null
      ? noActions
      : proposalActions({
          editable: props.canEdit,
          ready: expectedState === "ready",
          mayDiscard,
          decidable: props.decidable,
          changed,
          failing,
          pending: action.isPending,
          pendingAction: action.pendingAction,
          decide,
          ask,
          asked,
          openSetup: onDecided === undefined ? openSetup : null,
        });
  return (
    <SandboxSetupVersionCard
      environmentId={environmentId}
      repositories={props.repositories}
      version={evidence}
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
          ? "The setup changed since this was written, so it cannot be saved as it is."
          : null
      }
      footer={
        <SandboxSetupCardFooter
          actions={actions}
          message={decisionFailure(action.refusal, action.isError)}
        />
      }
    />
  );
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
  const ask =
    source.kind === "transcript" ? source.askFor?.(target) : undefined;
  return {
    ask: ask === undefined ? undefined : (prompt) => setAsked(ask(prompt)),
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

const noActions: SandboxSetupFooterActions = {
  primary: null,
  secondary: null,
  discard: null,
};

function decisionFailure(
  refusal: SandboxSetupRefusal | null,
  failed: boolean,
): ReactNode {
  if (refusal !== null) return <SandboxSetupRefused {...refusal} />;
  return failed ? <SandboxSetupError operation="save" /> : null;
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
              label: "See what they saved",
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
