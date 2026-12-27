import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isJiraTriggerKind,
  JIRA_APP_COPY,
  type JiraAppTrigger,
} from "@traycer/protocol/environment/connector-jira-app";
import { isBotConnectorOutage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import {
  useBotConnectorBindings,
  type BotBindingsList,
} from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useBotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";

/** One stored binding of the bot's own app in Jira, which pauses as a whole. */
export interface JiraTriggerBinding {
  readonly bindingId: string;
  readonly paused: boolean;
  readonly updatedAt: string;
  /** The thread or worker that gets what it brings; null for the bot itself. */
  readonly receiverChatId: string | null;
  /** One binding is one trigger, however many kinds of event it sends. */
  readonly trigger: JiraAppTrigger;
}

export interface JiraTriggerBindings {
  readonly bindings: readonly JiraTriggerBinding[];
  /** Whether this server can turn one off without removing it. */
  readonly supportsPause: boolean;
  /** Whether the server has said which there are. */
  readonly answered: boolean;
  /** It couldn't, and may on another try. */
  readonly failed: boolean;
  readonly fetching: boolean;
  readonly retry: () => void;
}

/** The same project names are needed before opening a removal from Connectors. */
export function useJiraTriggerProjects(
  bot: ConnectorBotKey,
  installKey: string | null,
  data: BotBindingsList | undefined,
) {
  const own = (data?.bindings ?? []).flatMap((binding) => {
    if (binding.provider !== "jira" || binding.installKey !== installKey)
      return [];
    const kinds = binding.triggers
      .map(({ kind }) => kind)
      .filter(isJiraTriggerKind);
    return kinds.length === 0 ? [] : [{ binding, kinds }];
  });
  const projects = useBotTriggerScopeOptions({
    bot,
    provider: "jira",
    installKey: installKey ?? "",
    scopeKind: "project",
    enabled: own.some(({ binding }) => binding.scopeKey !== ALL_SCOPE),
  });
  return { own, projects };
}

/** The triggers a bot has through its own app in Jira, off ones included. */
export function useJiraAppTriggerBindings(
  bot: ConnectorBotKey,
  /** Null until the app's installation is known. */
  installKey: string | null,
): JiraTriggerBindings {
  const { data, error, isError, isFetching, refetch } =
    useBotConnectorBindings(bot);
  const {
    own,
    projects: { options },
  } = useJiraTriggerProjects(bot, installKey, data);
  return {
    supportsPause: data?.supportsPause === true,
    answered: data !== undefined,
    failed: data === undefined && isError && isBotConnectorOutage(error),
    fetching: isFetching,
    retry: () => void refetch(),
    bindings: own.map(({ binding, kinds }) => {
      const place =
        binding.scopeKey === ALL_SCOPE
          ? JIRA_APP_COPY.allProjects
          : (options.find(({ key }) => key === binding.scopeKey)?.label ??
            null);
      return {
        bindingId: binding.id,
        paused: binding.paused,
        updatedAt: binding.updatedAt,
        receiverChatId: binding.receiverChatId ?? null,
        trigger: { kinds, place },
      };
    }),
  };
}

/** The running triggers a bot has through its own app in Jira. */
export function useJiraAppTriggers(
  bot: ConnectorBotKey,
  installKey: string,
): readonly JiraAppTrigger[] {
  return useJiraAppTriggerBindings(bot, installKey).bindings.flatMap(
    ({ paused, trigger }) => (paused ? [] : [trigger]),
  );
}
