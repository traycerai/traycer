import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isJiraTriggerKind,
  JIRA_APP_COPY,
  type JiraAppTrigger,
} from "@traycer/protocol/environment/connector-jira-app";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useBotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";

/** One stored binding of the bot's own app in Jira, which pauses as a whole. */
export interface JiraTriggerBinding {
  readonly bindingId: string;
  readonly paused: boolean;
  readonly updatedAt: string;
  readonly triggers: readonly JiraAppTrigger[];
}

export interface JiraTriggerBindings {
  readonly bindings: readonly JiraTriggerBinding[];
  /** Whether this server can turn one off without removing it. */
  readonly supportsPause: boolean;
}

/** The triggers a bot has through its own app in Jira, off ones included. */
export function useJiraAppTriggerBindings(
  bot: ConnectorBotKey,
  /** Null until the app's installation is known. */
  installKey: string | null,
): JiraTriggerBindings {
  const { data } = useBotConnectorBindings(bot);
  const own = (data?.bindings ?? []).flatMap((binding) => {
    if (binding.provider !== "jira" || binding.installKey !== installKey)
      return [];
    const kinds = binding.triggers
      .map(({ kind }) => kind)
      .filter(isJiraTriggerKind);
    return kinds.length === 0 ? [] : [{ binding, kinds }];
  });
  const { options } = useBotTriggerScopeOptions({
    bot,
    provider: "jira",
    installKey: installKey ?? "",
    scopeKind: "project",
    enabled: own.some(({ binding }) => binding.scopeKey !== ALL_SCOPE),
  });
  return {
    supportsPause: data?.supportsPause === true,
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
        triggers: kinds.map((kind) => ({ kind, place })),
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
    ({ paused, triggers }) => (paused ? [] : triggers),
  );
}
