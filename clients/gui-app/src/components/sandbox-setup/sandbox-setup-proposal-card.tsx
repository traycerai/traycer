import {
  useSandboxSetupVersionAction,
  type SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import {
  knownSandboxSetupFailureKind,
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
import { SandboxSetupError } from "./sandbox-setup-cards";
import { SandboxSetupBuildControls } from "./sandbox-setup-build-controls";
import {
  SandboxSetupVersionCard,
  type SandboxSetupVersionPill,
} from "./sandbox-setup-version-card";

interface SandboxSetupProposalCardProps {
  readonly environmentId: string;
  readonly versionId: string;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly source:
    | {
        readonly kind: "review";
        readonly settings: SandboxSetupSettings;
        readonly onDecided: (() => void) | undefined;
      }
    | {
        readonly kind: "transcript";
        readonly updateFor:
          | ((target: SandboxSetupTarget) => (() => void) | undefined)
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
        repositories={props.repositories}
        version={null}
        pill={null}
        actions={null}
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
        repositories={repositories}
        turnOnCount={settings.setup.turnOnCount}
        isCurrentApproval={settings.approved?.versionId === version.versionId}
        readFailed={props.readFailed}
      />
    );
  if (version.state === "discarded")
    return (
      <>
        <SandboxSetupVersionCard
          repositories={repositories}
          version={null}
          pill={version.replaced ? "replaced" : "discarded"}
          actions={null}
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
  readonly repositories: readonly SandboxSetupRepository[];
  readonly turnOnCount: number;
  readonly isCurrentApproval: boolean;
  readonly readFailed: boolean;
}) {
  const {
    environmentId,
    version,
    repositories,
    turnOnCount,
    isCurrentApproval,
  } = props;
  const builds = useSandboxSetupBuilds(environmentId, true);
  // No builds answer (loading, or no such route): the card without a build pill.
  const known = builds.data ?? null;
  const build = known?.find(
    (entry) =>
      entry.versionId === version.versionId &&
      entry.os === version.os &&
      entry.turnOnCount === turnOnCount,
  );
  const missingBuildPill =
    known !== null && isCurrentApproval ? "building" : null;
  const pill = build === undefined ? missingBuildPill : buildPill(build);
  const failureKind =
    build?.state === "failed"
      ? knownSandboxSetupFailureKind(build.failureKind)
      : undefined;
  // A kind this app does not know is an ordinary failure: its log opens too.
  const failedBuild =
    failureKind === "script" ||
    failureKind === "platform" ||
    failureKind === null
      ? build
      : undefined;
  const canFix = isCurrentApproval && failedBuild?.failureKind === "script";
  return (
    <>
      <SandboxSetupVersionCard
        repositories={repositories}
        version={null}
        pill={pill}
        actions={null}
        buildControls={
          failedBuild === undefined ? undefined : (
            <SandboxSetupBuildControls
              environmentId={environmentId}
              build={failedBuild}
              canFix={canFix}
              beforeFixOpen={null}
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
  const action = useSandboxSetupVersionAction(
    environmentId,
    versionId,
    turnOnCount,
  );
  const refused = action.data?.kind === "refused" ? action.data.code : null;
  const isTranscript = source.kind === "transcript";
  const changed = !view.current || refused === "setup_out_of_date";
  const waiting =
    refused === "setup_waiting" ||
    (expectedState === "sent" &&
      (isTranscript || !props.canEdit || evidence === null));
  let pill: SandboxSetupVersionPill | null = null;
  if (changed) pill = "changed";
  else if (waiting) pill = "waiting";
  const mayDiscard = canDiscardProposal(
    expectedState,
    props.canEdit,
    isTranscript ? view.sender?.userId : undefined,
    userId,
  );
  let updateFor:
    | ((target: SandboxSetupTarget) => (() => void) | undefined)
    | undefined;
  let onDecided: (() => void) | undefined;
  if (isTranscript) updateFor = source.updateFor;
  else onDecided = source.onDecided;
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
      ? null
      : proposalActions({
          editable: props.canEdit,
          ready: expectedState === "ready",
          mayDiscard,
          decidable: props.decidable,
          changed,
          pending: action.isPending,
          pendingAction: action.pendingAction,
          decide,
          update: updateFor?.({ environmentId, os: view.os }),
        });
  return (
    <>
      <SandboxSetupVersionCard
        repositories={props.repositories}
        version={evidence}
        pill={pill}
        actions={actions}
      />
      {action.isError ? <SandboxSetupError operation="save" /> : null}
    </>
  );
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
  readonly pending: boolean;
  readonly pendingAction: SandboxSetupVersionIntent | undefined;
  readonly decide: (intent: SandboxSetupVersionIntent) => void;
  readonly update: (() => void) | undefined;
}) {
  const {
    editable,
    ready,
    mayDiscard,
    decidable,
    changed,
    pending,
    pendingAction,
    decide,
    update,
  } = input;
  const offered = decidable && !changed;
  return {
    pending,
    pendingAction,
    onSave: editable && offered ? () => decide("approve") : undefined,
    onSend: !editable && ready && offered ? () => decide("send") : undefined,
    onDiscard: mayDiscard && decidable ? () => decide("discard") : undefined,
    onUpdate: changed ? update : undefined,
  };
}
