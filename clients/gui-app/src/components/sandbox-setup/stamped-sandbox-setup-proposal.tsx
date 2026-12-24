import type { ToolCallSandboxSetupProposalStamp } from "@traycer/protocol/persistence/epic/content-blocks";
import { toast } from "sonner";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useChatSendOffReason } from "@/components/chat/chat-send-off-reason-context";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import { useChatSandboxState } from "@/hooks/sandboxes/use-chat-sandbox-state";
import type { AskSandboxSetupBot } from "@/hooks/sandbox-setup/use-ask-bot-to-fix-setup";
import { useOpenSandboxSetupDraft } from "@/hooks/sandbox-setup/use-open-sandbox-setup-draft";
import {
  isSandboxSetupOn,
  useSandboxSetupSettings,
  useSandboxSetupVersion,
} from "@/hooks/sandbox-setup/use-sandbox-setup-reads";
import type { NextStepActionHandler } from "@/components/chat/segments/next-steps-action-group";
import type { SandboxSetupTarget } from "./sandbox-setup-account";
import { SandboxSetupProposalCard } from "./sandbox-setup-proposal-card";

type AskFor = (target: SandboxSetupTarget) => AskSandboxSetupBot | undefined;

interface StampedSetupProps {
  readonly stamp: ToolCallSandboxSetupProposalStamp;
  readonly nextStepActions: NextStepActionHandler | null;
  readonly findUnitId: string;
}

export function StampedSandboxSetupProposal(props: StampedSetupProps) {
  const epicId = useMaybeOpenEpicHandle()?.epicId ?? null;
  const transcript = useMaybeChatTranscript();
  if (epicId === null || transcript === null)
    return <ProposalTranscriptRow {...props} askFor={undefined} />;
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
  const offReason = useChatSendOffReason();
  let askFor: AskFor | undefined;
  if (gone)
    askFor = ({ os }) => {
      const start = open(os);
      if (start === null) return undefined;
      return {
        chatHostId: null,
        offReason: null,
        send: (prompt, log) => {
          start(prompt, null, log);
          return "elsewhere";
        },
      };
    };
  else if (
    nextStepActions !== null &&
    (nextStepActions.canSend || offReason !== null)
  )
    askFor = () => ({
      chatHostId: props.hostId,
      offReason,
      send: (prompt, log) => {
        // An ask pressed before the install began goes out once its log is
        // stored, which may be after.
        if (offReason !== null) {
          toast(offReason);
          return "refused";
        }
        const sent = nextStepActions.onSend({
          id: stamp.versionId,
          prompt,
          file: log?.attrs,
        });
        if (typeof sent === "boolean") return sent ? "taken" : "refused";
        return sent.then((confirmed) => (confirmed ? "taken" : "elsewhere"));
      },
    });
  return <ProposalTranscriptRow {...props} askFor={askFor} />;
}

function ProposalTranscriptRow(
  props: StampedSetupProps & {
    readonly askFor: AskFor | undefined;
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
  // Once the version read says setup is on, the settings read decides, in
  // three states. An answer of on draws the card. A read still pending, or an
  // answer of off or no such route, draws nothing. A read that failed with no
  // answer yet draws the card's head with its "Could not load setup." line,
  // which tells the person why they cannot save, and turns into the card or
  // into nothing with the next poll's answer. A failed later read keeps the
  // last answer. Never a tool row: the host writes this block itself beside
  // the agent's own call. In a transcript written before it did, the stamp
  // sat on the agent's own call, which then draws only the card, by decision.
  const settingsFailed = settings.data === undefined && settings.isError;
  const on = os !== null && (isSandboxSetupOn(settings.data) || settingsFailed);
  if (!on) return null;
  // The card paints live setup state rather than the transcript's text, so
  // find indexes none of it (`toolSegmentSearchText`) and skips all of it.
  return (
    <div data-chat-find-unit={props.findUnitId}>
      <div data-find-skip className="contents">
        <SandboxSetupProposalCard
          {...props.stamp}
          source={{ kind: "transcript", askFor: props.askFor }}
        />
      </div>
    </div>
  );
}
