import type { ReactNode } from "react";
import type { ToolCallSandboxSetupProposalStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import {
  isSandboxSetupOn,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { SandboxSetupTarget } from "./sandbox-setup-account";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";

const updatePrompt = "The setup changed. Update this proposal.";
type UpdateFor = (target: SandboxSetupTarget) => (() => void) | undefined;

interface StampedSetupProps {
  readonly stamp: ToolCallSandboxSetupProposalStamp;
  readonly nextStepActions: NextStepActionHandler | null;
  readonly findUnitId: string;
  /** The ordinary row this call draws as while setup has not answered on. */
  readonly toolRow: ReactNode;
}

export function StampedSandboxSetupProposal(props: StampedSetupProps) {
  const epicId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const transcript = useMaybeChatTranscript();
  if (epicId === null || transcript === null)
    return <ProposalTranscriptRow {...props} updateFor={undefined} />;
  return (
    <TaskProposalTranscriptRow
      {...props}
      epicId={epicId}
      hostId={transcript.hostId}
    />
  );
}

function TaskProposalTranscriptRow(
  props: StampedSetupProps & {
    readonly epicId: string;
    readonly hostId: string;
  },
) {
  const { nextStepActions, stamp } = props;
  const state = useChatSandboxState(
    props.epicId,
    props.hostId,
    nextStepActions?.canSend === true,
  );
  const gone =
    state.kind === "destroyed" ||
    state.kind === "released" ||
    (state.kind === "moving" && state.state === "destroyed");
  const open = useOpenSandboxSetupDraft(
    gone ? stamp.environmentId : null,
    null,
  );
  let updateFor: UpdateFor | undefined;
  if (gone)
    updateFor = ({ os }) => {
      const start = open(os);
      return start === null ? undefined : () => start(updatePrompt, null, null);
    };
  else if (nextStepActions?.canSend === true)
    updateFor = () => () => {
      nextStepActions.onSend({ id: stamp.versionId, prompt: updatePrompt });
    };
  return <ProposalTranscriptRow {...props} updateFor={updateFor} />;
}

function ProposalTranscriptRow(
  props: StampedSetupProps & {
    readonly updateFor: UpdateFor | undefined;
  },
) {
  const { environmentId, versionId } = props.stamp;
  const version = useSandboxSetupVersion(environmentId, versionId);
  const read = version.data;
  const os =
    read !== undefined && read !== null && isSandboxSetupOn(read)
      ? read.version.os
      : null;
  const settings = useSandboxSetupSettings(
    os === null ? null : { environmentId, os },
  );
  // One drawing at the call's place: the card once the account service has
  // said setup is on, the ordinary tool row before that and after a later
  // answer of off or no such route. A failed read keeps the last answer.
  const on =
    os !== null &&
    (settings.data === undefined || isSandboxSetupOn(settings.data));
  if (!on) return props.toolRow;
  // The card paints live setup state rather than the transcript's text, so
  // find indexes none of it (`toolSegmentSearchText`) and skips all of it.
  return (
    <div data-chat-find-unit={props.findUnitId}>
      <div data-find-skip className="contents">
        <SandboxSetupProposalCard
          {...props.stamp}
          source={{ kind: "transcript", updateFor: props.updateFor }}
        />
      </div>
    </div>
  );
}
