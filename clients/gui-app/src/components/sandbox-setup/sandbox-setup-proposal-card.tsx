import {
  useSandboxSetupVersionAction,
  type SandboxSetupVersionIntent,
} from "@/hooks/sandbox-setup/use-sandbox-setup-actions";
import type { SandboxSetupBuild } from "@traycer-clients/shared/platform/sandbox-setup-builds";
import {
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
  // An answer of "no setup here" stands through a failed poll after it.
  if (read === null || read?.setup.enabled === false) return null;
  // A stamped card has no setup answer until this read lands, so a failure
  // before it shows nothing; a review is opened from settings that said on.
  if (read === undefined && source.kind === "transcript") return null;
  if (query.isError) return <SandboxSetupError operation="load" />;
  if (read === undefined) return null;
  if (source.kind === "transcript")
    return <TranscriptProposalCard {...props} read={read} />;
  return <ReadProposalCard {...props} read={read} settings={source.settings} />;
}

function TranscriptProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
  },
) {
  const settings = useSandboxSetupSettings({
    environmentId: props.environmentId,
    os: props.read.version.os,
  });
  if (settings.data === null || settings.data?.setup.enabled === false)
    return null;
  if (settings.isError) return <SandboxSetupError operation="load" />;
  if (settings.data === undefined) return null;
  return <ReadProposalCard {...props} settings={settings.data} />;
}

function ReadProposalCard(
  props: SandboxSetupProposalCardProps & {
    readonly read: SandboxSetupProposalRead;
    readonly settings: SandboxSetupSettings;
  },
) {
  const { environmentId, read, source, settings } = props;
  if (!settings.setup.enabled) return null;
  const { version, setup } = read;
  const evidence = "content" in version ? version : null;
  const repositories =
    source.kind === "review" &&
    evidence !== null &&
    evidence.proposalRepositories.length > 0
      ? evidence.proposalRepositories
      : props.repositories;
  if (repositories.length === 0) return null;
  if (version.state === "approved")
    return (
      <ApprovedSandboxSetup
        environmentId={environmentId}
        version={version}
        repositories={repositories}
        turnOnCount={settings.setup.turnOnCount}
        isCurrentApproval={settings.approved?.versionId === version.versionId}
      />
    );
  if (version.state === "discarded")
    return (
      <SandboxSetupVersionCard
        repositories={repositories}
        version={null}
        pill={version.replaced ? "replaced" : "discarded"}
        actions={null}
      />
    );
  if (
    version.state === "ready" &&
    (source.kind === "review" || evidence === null)
  )
    return null;
  return (
    <SandboxSetupProposalDecision
      {...props}
      repositories={repositories}
      view={version}
      evidence={evidence}
      canEdit={settings.canEdit}
      expectedState={version.state}
      turnOnCount={setup.turnOnCount}
    />
  );
}

function ApprovedSandboxSetup(props: {
  readonly environmentId: string;
  readonly version: SandboxSetupVersionStatus;
  readonly repositories: readonly SandboxSetupRepository[];
  readonly turnOnCount: number;
  readonly isCurrentApproval: boolean;
}) {
  const {
    environmentId,
    version,
    repositories,
    turnOnCount,
    isCurrentApproval,
  } = props;
  const builds = useSandboxSetupBuilds(environmentId, true);
  if (builds.isError) return <SandboxSetupError operation="load" />;
  if (builds.data === undefined || builds.data === null) return null;
  const build = builds.data.find(
    (entry) =>
      entry.versionId === version.versionId &&
      entry.os === version.os &&
      entry.turnOnCount === turnOnCount,
  );
  const missingBuildPill = isCurrentApproval ? "building" : null;
  const pill = build === undefined ? missingBuildPill : buildPill(build);
  const failedBuild =
    build?.state === "failed" &&
    (build.failureKind === "script" || build.failureKind === "platform")
      ? build
      : undefined;
  const canFix = isCurrentApproval && failedBuild?.failureKind === "script";
  return (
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
      switch (build.failureKind) {
        case "script":
        case "platform":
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
    readonly turnOnCount: number;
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
    changed,
    pending,
    pendingAction,
    decide,
    update,
  } = input;
  return {
    pending,
    pendingAction,
    onSave: editable && !changed ? () => decide("approve") : undefined,
    onSend: !editable && ready && !changed ? () => decide("send") : undefined,
    onDiscard: mayDiscard ? () => decide("discard") : undefined,
    onUpdate: changed ? update : undefined,
  };
}
