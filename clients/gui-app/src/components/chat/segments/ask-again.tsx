import { use } from "react";
import { toast } from "sonner";
import type { ChatTriggerProposalRequest } from "@traycer/protocol/host/chat/trigger-proposal";
import { useChatTileSession } from "@/components/chat/chat-tile-session-context";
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
  useProposalDismiss,
} from "./use-proposal-dismiss";

/** Wait for the transcript to replace the dismissed row, as on another screen. */
function AskAgain({ reopen }: { readonly reopen: () => Promise<boolean> }) {
  const { holder, take } = useWriteSlot<"reopen">();
  const press = () => {
    const release = take("reopen");
    if (release === null) return;
    void reopen()
      .catch(() => false)
      .then((opened) => {
        if (!opened) {
          release();
          toast.error("Couldn’t reopen this request");
        }
      });
  };
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={REQUEST_PROPOSAL_TARGET}
      aria-disabled={holder !== null}
      onClick={press}
    >
      Ask again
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
      reopen={async () => {
        const response = await dismissMutation.mutateAsync({
          ...proposalDismissRequest(session, blockId),
          action: "reopen",
        });
        return response.kind === "proposal" && !response.proposal.dismissed;
      }}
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
    },
  });
  if (!client || !viewer.ready || session.connecting) return null;
  return (
    <AskAgain
      reopen={async () => {
        const response = await mutation.mutateAsync({
          epicId: bot.taskId,
          chatId: bot.botChatId,
          blockId,
          action: "reopen",
        });
        return response.kind === "proposal" && !response.proposal.dismissed;
      }}
    />
  );
}
