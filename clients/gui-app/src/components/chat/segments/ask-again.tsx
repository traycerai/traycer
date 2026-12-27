import { use } from "react";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useBotConnectorViewer } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostMutation } from "@/hooks/host/use-host-query";
import { useHostMethodSchemaVersion } from "@/hooks/host/use-host-supports-method";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { botConnectorMutationKeys } from "@/lib/query-keys";
import { REQUEST_PROPOSAL_TARGET } from "./request-look";
import {
  TriggerProposalContext,
  type TriggerProposalSession,
} from "./trigger-proposal-context";
import {
  proposalDismissRequest,
  proposalReopenFeedback,
  useProposalDismiss,
} from "./use-proposal-dismiss";

function AskAgain({ reopen }: { readonly reopen: () => Promise<unknown> }) {
  const { holder, take } = useWriteSlot<"reopen">();
  const pending = holder !== null;
  const press = () => {
    const release = take("reopen");
    if (release === null) return;
    // A second dismissal can reach the transcript before it draws the open row.
    // Release on settlement even if this button never unmounts.
    void reopen()
      .catch(() => undefined)
      .finally(release);
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={REQUEST_PROPOSAL_TARGET}
      disabled={pending}
      onClick={press}
    >
      Ask again
      {pending ? (
        <AgentSpinningDots
          className={undefined}
          testId="ask-again-pending"
          variant={undefined}
          tone="inherit"
        />
      ) : null}
    </Button>
  );
}

export function AskConnectorAgain({ blockId }: { readonly blockId: string }) {
  const session = useChatTileSession();
  const version = useHostMethodSchemaVersion(
    session?.hostId ?? null,
    "chat.connectorProposal",
  );
  const { hostCanDismiss, dismissMutation } = useProposalDismiss(
    session,
    blockId,
  );
  if (!session || !hostCanDismiss || version?.major !== 1 || version.minor < 2)
    return null;
  return (
    <AskAgain
      reopen={() =>
        dismissMutation.mutateAsync({
          ...proposalDismissRequest(session, blockId),
          action: "reopen",
        })
      }
    />
  );
}

export function AskTriggerAgain({ blockId }: { readonly blockId: string }) {
  const session = use(TriggerProposalContext);
  const version = useHostMethodSchemaVersion(
    session?.hostId ?? null,
    "chat.triggerProposal",
  );
  if (
    !session?.canEdit ||
    session.publishedCopy ||
    version?.major !== 1 ||
    version.minor < 2
  )
    return null;
  return <ReopenTrigger session={session} blockId={blockId} />;
}

function ReopenTrigger({
  session,
  blockId,
}: {
  readonly session: TriggerProposalSession;
  readonly blockId: string;
}) {
  const { bot, hostId } = session;
  const viewer = useBotConnectorViewer();
  const client = useHostClientForHostId(hostId);
  const mutation = useHostMutation({
    client,
    method: "chat.triggerProposal",
    mapVariables: (request: ChatTriggerProposalRequest) => request,
    options: {
      mutationKey: botConnectorMutationKeys.proposal(viewer, bot, blockId),
      ...proposalReopenFeedback,
    },
  });
  if (!client || !viewer.ready || session.connecting) return null;
  return (
    <AskAgain
      reopen={() =>
        mutation.mutateAsync({
          epicId: bot.taskId,
          chatId: bot.botChatId,
          blockId,
          action: "reopen",
        })
      }
    />
  );
}
