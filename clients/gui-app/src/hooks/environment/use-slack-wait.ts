import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  writeChatService,
  type ChatServicePress,
} from "@/hooks/bot-connectors/use-bot-chat-services";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { slackServiceKey } from "@/hooks/environment/use-slack-service-query";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { useWriteSlot } from "@/hooks/use-write-slot";
import { botConnectorMutationKeys } from "@/lib/query-keys";

type EndOfWait = Extract<ChatServicePress["action"], "turned_down" | "dismiss">;

interface PressedWait {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bots: readonly ConnectorBotKey[];
}

async function endWaits(
  action: EndOfWait,
  { queryClient, viewer, bots }: PressedWait,
): Promise<void> {
  const writes = await Promise.allSettled(
    bots.map((bot) =>
      writeChatService(
        { provider: "slack", action },
        { queryClient, viewer, bot },
      ),
    ),
  );
  if (writes.some(({ status }) => status === "rejected"))
    throw new Error("A bot still waits");
}

export interface SlackWait {
  readonly pending: boolean;
  readonly end: (action: EndOfWait) => void;
}

/**
 * Ends the wait of `bots` for Slack's admins, or says that they turned it down.
 * The server keeps one wait for each bot. `onEnded` hears whether each of them
 * was ended.
 */
export function useSlackWait(
  environmentId: string,
  bots: readonly ConnectorBotKey[],
  onEnded: (all: boolean) => void,
): SlackWait {
  const queryClient = useQueryClient();
  const viewer = useBotConnectorViewer();
  const viewerId = useCloudChatViewerId();
  const slot = useWriteSlot<"wait">();
  const { mutateAsync } = usePressCapturedMutation<
    void,
    Error,
    EndOfWait,
    PressedWait
  >(() => ({ queryClient, viewer, bots }), {
    mutationKey: botConnectorMutationKeys.endSlackWait(viewer, environmentId),
    mutationFn: endWaits,
    onSettled: () =>
      queryClient.invalidateQueries({
        queryKey: slackServiceKey(environmentId, viewerId),
      }),
  });
  return {
    pending: slot.holder !== null,
    end: (action) => {
      const release = slot.take("wait");
      if (release === null) return;
      void mutateAsync(action)
        .then(
          () => onEnded(true),
          () => onEnded(false),
        )
        .finally(release);
    },
  };
}
