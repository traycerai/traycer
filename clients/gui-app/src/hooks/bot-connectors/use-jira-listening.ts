import { currentMentionRows } from "@/components/task-bots/bot-channels/use-bot-mentions";
import { triggerServiceUnread } from "@/hooks/bot-triggers/bindings-cache";
import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  refreshBotConnectorReads,
  sendBotConnectorRead,
  useBotConnectorViewer,
  type BotConnectorViewer,
} from "@/hooks/bot-connectors/bot-connector-settings-read";
import type { JiraTriggerBinding } from "@/hooks/bot-connectors/use-jira-app-triggers";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  botConnectorMutationKeys,
  botConnectorQueryKeys,
} from "@/lib/query-keys";

interface Pressed {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly binding: JiraTriggerBinding;
}

async function savePaused(
  paused: boolean,
  { queryClient, viewer, bot, binding }: Pressed,
): Promise<void> {
  if (triggerServiceUnread(queryClient, viewer, bot, "jira"))
    throw new Error("Jira triggers unread");
  try {
    await sendBotConnectorRead(viewer, {
      op: "bindings.state",
      write: {
        ...bot,
        bindingId: binding.bindingId,
        paused,
        updatedAt: binding.updatedAt,
      },
    });
  } finally {
    // Held until the list shows it, so the choice never flicks back. A
    // refused or unanswered save shows what is stored.
    await refreshBotConnectorReads(queryClient, {
      queryKey: botConnectorQueryKeys.bindings(viewer, bot),
    });
  }
}

/** Turns one of the bot's triggers in Jira on or off, at once. */
export function useJiraTriggerPause(
  bot: ConnectorBotKey,
  binding: JiraTriggerBinding,
): UseMutationResult<void, Error, boolean> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<void, Error, boolean, Pressed>(
    () => ({ queryClient, viewer, bot, binding }),
    {
      mutationKey: botConnectorMutationKeys.pauseJiraTrigger(
        viewer,
        bot,
        binding.bindingId,
      ),
      mutationFn: savePaused,
    },
  );
}

/** The projects the bot's own app answers in. */
export function useJiraWhereSave(
  bot: ConnectorBotKey,
  /** Null until the app's installation is known. */
  installKey: string | null,
): UseMutationResult<void, Error, readonly string[]> {
  const viewer = useBotConnectorViewer();
  const queryClient = useQueryClient();
  return usePressCapturedMutation<void, Error, readonly string[], PressedWhere>(
    () => ({ queryClient, viewer, bot, installKey }),
    {
      mutationKey: botConnectorMutationKeys.saveJiraWhere(viewer, bot),
      mutationFn: saveWhere,
    },
  );
}

interface PressedWhere {
  readonly queryClient: QueryClient;
  readonly viewer: BotConnectorViewer;
  readonly bot: ConnectorBotKey;
  readonly installKey: string | null;
}

async function saveWhere(
  scopeKeys: readonly string[],
  { queryClient, viewer, bot, installKey }: PressedWhere,
): Promise<void> {
  const jira = currentMentionRows(queryClient, viewer, bot).find(
    ({ provider }) => provider === "jira",
  );
  if (
    installKey === null ||
    !jira?.installs.some((install) => install.installKey === installKey)
  )
    throw new Error("Jira projects unavailable");
  try {
    await sendBotConnectorRead(viewer, {
      op: "mentions.update",
      write: {
        ...bot,
        provider: "jira",
        installKey,
        scopeKeys: [...scopeKeys],
      },
    });
  } finally {
    await refreshBotConnectorReads(queryClient, {
      queryKey: botConnectorQueryKeys.mentions(viewer, bot),
    });
  }
}
