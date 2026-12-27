import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { v4 as uuidv4 } from "uuid";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  liveSignIn,
  type BotConnectorSignIn,
} from "@/hooks/bot-connectors/bot-connector-settings-client";
import {
  refreshBotConnectorReads,
  sendBotConnectorCall,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  ALL_SCOPE,
  createBindingWrite,
  type TriggerDraft,
} from "@/hooks/bot-triggers/bot-trigger-model";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { botConnectorQueryKeys } from "@/lib/query-keys";

export interface NewTrigger {
  readonly bot: ConnectorBotKey;
  readonly provider: ConnectorProviderId;
  readonly installKey: string;
  readonly mayAdd: () => boolean;
  readonly triggers: readonly TriggerDraft[];
}

/** Adds a trigger to a bot, with no form. Answers its id. */
export function useAddTrigger(): UseMutationResult<string, Error, NewTrigger> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<
    string,
    Error,
    NewTrigger,
    BotConnectorSignIn | null
  >(() => liveSignIn(viewer.client, viewer.signIn), {
    mutationFn: (trigger, origin) =>
      sendNewTrigger(queryClient, viewer, trigger, origin),
  });
}

async function sendNewTrigger(
  queryClient: QueryClient,
  viewer: BotConnectorViewer,
  { bot, mayAdd, ...trigger }: NewTrigger,
  origin: BotConnectorSignIn | null,
): Promise<string> {
  const write =
    origin === null
      ? null
      : createBindingWrite({
          ...trigger,
          id: uuidv4(),
          bot,
          viewerUserId: origin.identity,
          scopeKey: ALL_SCOPE,
          now: new Date().toISOString(),
        });
  if (write === null || origin === null || !mayAdd())
    throw new Error("trigger not sent");
  try {
    const { binding } = await sendBotConnectorCall(
      viewer.client,
      { op: "bindings.create", binding: write },
      origin,
    );
    return binding.id;
  } catch (error) {
    // Only the id we sent proves it is ours to undo. Another person may
    // have added a trigger with exactly the same filters.
    const list = await sendBotConnectorCall(
      viewer.client,
      { op: "bindings.list", bot },
      origin,
    );
    if (list.bindings.some(({ id }) => id === write.id)) return write.id;
    throw error;
  } finally {
    void refreshBotConnectorReads(queryClient, {
      queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    });
  }
}
