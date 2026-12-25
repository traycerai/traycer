import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import {
  isJiraTriggerKind,
  JIRA_APP_COPY,
  type JiraAppTrigger,
} from "@traycer/protocol/environment/connector-jira-app";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { useBotConnectorBindings } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useBotTriggerScopeOptions } from "@/hooks/bot-triggers/use-bot-connector-options";

/** The running triggers a bot has through its own app in Jira. */
export function useJiraAppTriggers(
  bot: ConnectorBotKey,
  installKey: string,
): readonly JiraAppTrigger[] {
  const { data } = useBotConnectorBindings(bot);
  const triggers = (data?.bindings ?? [])
    .filter(
      (binding) =>
        binding.provider === "jira" &&
        binding.installKey === installKey &&
        !binding.paused,
    )
    .flatMap((binding) =>
      binding.triggers
        .filter(({ kind }) => isJiraTriggerKind(kind))
        .map(({ kind }) => ({ kind, scopeKey: binding.scopeKey })),
    );
  const { options } = useBotTriggerScopeOptions({
    bot,
    provider: "jira",
    installKey,
    scopeKind: "project",
    enabled: triggers.some(({ scopeKey }) => scopeKey !== ALL_SCOPE),
  });
  return triggers.map(({ kind, scopeKey }) => ({
    kind,
    place:
      scopeKey === ALL_SCOPE
        ? JIRA_APP_COPY.allProjects
        : (options.find(({ key }) => key === scopeKey)?.label ?? null),
  }));
}
