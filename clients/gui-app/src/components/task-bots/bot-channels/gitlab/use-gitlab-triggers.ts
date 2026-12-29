import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorTriggerDescriptors } from "@traycer/protocol/environment/connector-trigger-descriptors";
import type { UseQueryResult } from "@tanstack/react-query";
import { serviceUnread } from "@/hooks/bot-connectors/service-unread";
import { useBotTriggerDescriptorsQuery } from "@/hooks/bot-connectors/use-bot-trigger-descriptors-query";
import {
  ALL_SCOPE,
  shownLabel,
  unnamedPlace,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import {
  ALL_PROJECTS,
  gitlabPlaceLabel,
  type GitlabConnection,
} from "./gitlab-channel-model";

export interface GitlabTrigger extends Pick<
  ConnectorBindingDetails,
  "id" | "paused" | "updatedAt"
> {
  readonly label: string;
  readonly place: string;
  /** The chat this trigger starts, or null for the bot itself. */
  readonly receiverChatId: string | null;
}

export interface GitlabTriggers {
  readonly rows: readonly GitlabTrigger[];
  /** Whether `rows` are the bot's: unread, there are none to show. */
  readonly read: "done" | "reading" | "failed";
  readonly retryRead: () => void;
  readonly supportsPause: boolean;
}

/** What starts the bot on GitLab without its name, as its Triggers tab lists it. */
export function useGitlabTriggers(
  bot: ConnectorBotKey,
  connection: GitlabConnection | null,
): GitlabTriggers {
  return gitlabTriggersOf(
    useBotConnectorBindings(bot),
    useBotTriggerDescriptorsQuery(bot, true),
    connection,
  );
}

/** {@link useGitlabTriggers} for a bot whose two lists were read elsewhere. */
export function gitlabTriggersOf(
  bindings: UseQueryResult<BotBindingsList>,
  descriptors: UseQueryResult<ConnectorTriggerDescriptors>,
  connection: GitlabConnection | null,
): GitlabTriggers {
  const { data, isError, isFetching, refetch } = bindings;
  if (serviceUnread(descriptors.data, "gitlab")) {
    return {
      rows: [],
      read: descriptors.isFetching ? "reading" : "failed",
      supportsPause: false,
      retryRead: () => {
        void descriptors.refetch();
        if (data === undefined && isError) void refetch();
      },
    };
  }
  const events =
    descriptors.data?.providers.find(({ provider }) => provider === "gitlab")
      ?.bindingSchema.triggers ?? [];
  const rows = (data?.bindings ?? []).flatMap((binding) => {
    if (binding.provider !== "gitlab") return [];
    const { id, paused, updatedAt, scopeKey, scopeName } = binding;
    const labels = binding.triggers.flatMap(({ kind }) => {
      const event = events.find((item) => item.kind === kind);
      if (event?.addressesBot === true) return [];
      return [event?.label ?? kind];
    });
    if (labels.length === 0) return [];
    const place =
      scopeKey === ALL_SCOPE
        ? ALL_PROJECTS
        : shownLabel(
            gitlabPlaceLabel(connection, scopeKey) ?? "",
            shownLabel(scopeName ?? "", unnamedPlace("gitlab", scopeKey)),
          );
    return [
      {
        id,
        paused,
        updatedAt,
        label: labels.join(", "),
        place,
        receiverChatId: binding.receiverChatId ?? null,
      },
    ];
  });
  const unread = isError && !isFetching ? "failed" : "reading";
  // Until the descriptors are read, a trigger on the bot's name counts too.
  const known = descriptors.isLoading ? "reading" : "done";
  return {
    rows,
    read: data === undefined ? unread : known,
    retryRead: () => void refetch(),
    supportsPause: data?.supportsPause === true,
  };
}
