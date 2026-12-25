import { useId, type ReactNode } from "react";
import { Webhook } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";
import { connectorCatalogueIdForProvider } from "@traycer/protocol/environment/connector-catalogue";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { BotRulesListChoice } from "@/hooks/bot-connectors/use-bot-rules-list-choice";
import { countBotRules } from "@/lib/task-bots/bot-rules-copy";

/**
 * What an archive or a delete removes from the services that reach the bot,
 * with "Don't ask again" under it. Nothing while there is nothing to list,
 * and nothing for a person who ticked that box here before.
 */
export function BotRulesList(props: {
  readonly rules: readonly ConnectorInUseItem[];
  readonly choice: BotRulesListChoice;
  readonly disabled: boolean;
}): ReactNode {
  const checkboxId = useId();
  const { choice, rules } = props;
  if (choice.hidden || rules.length === 0) return null;
  return (
    <>
      <ul
        aria-label="Removed for good"
        data-testid="bot-rules-list"
        className="flex max-h-60 min-w-0 flex-col divide-y divide-border/60 overflow-y-auto rounded-lg border border-border/60"
      >
        {listedLines(rules).map((line) => (
          <li
            key={line.key}
            className="flex min-w-0 items-center gap-2 px-3 py-2 text-foreground"
          >
            <RuleMark provider={line.provider} />
            <span className="min-w-0 flex-1 wrap-anywhere">{line.title}</span>
            {line.detail === null ? null : (
              <span className="min-w-0 text-muted-foreground wrap-anywhere">
                {line.detail}
              </span>
            )}
          </li>
        ))}
      </ul>
      <div className="flex items-center gap-2">
        <Checkbox
          id={checkboxId}
          checked={choice.dontAsk}
          disabled={props.disabled}
          onCheckedChange={(value) => choice.setDontAsk(value === true)}
        />
        <Label htmlFor={checkboxId} variant="muted">
          Don&apos;t ask again
        </Label>
      </div>
    </>
  );
}

interface RuleLine {
  readonly key: string;
  readonly provider: ConnectorProviderId;
  readonly title: string;
  readonly detail: string | null;
}

/**
 * One line for each rule, by its name. Jira's draw differently: the name of the
 * bot's own app stands beside "Jira", and its other rules are one counted line.
 */
function listedLines(rules: readonly ConnectorInUseItem[]): RuleLine[] {
  const jiraTriggers = rules.filter(
    (rule) => rule.provider === "jira" && rule.ownApp !== true,
  );
  const lines = rules
    .filter((rule) => !jiraTriggers.includes(rule))
    .map((rule, index): RuleLine => {
      const key = rule.bindingId ?? `${rule.provider}:${String(index)}`;
      const { provider, name } = rule;
      return provider === "jira"
        ? {
            key,
            provider,
            title: connectorProviderLabel(provider),
            detail: name,
          }
        : { key, provider, title: name, detail: null };
    });
  if (jiraTriggers.length === 0) return lines;
  return [
    ...lines,
    {
      key: "jira:triggers",
      provider: "jira",
      title: countBotRules(jiraTriggers),
      detail: connectorProviderLabel("jira"),
    },
  ];
}

function RuleMark(props: {
  readonly provider: ConnectorProviderId;
}): ReactNode {
  const { provider } = props;
  return (
    <span
      role="img"
      aria-label={connectorProviderLabel(provider)}
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {provider === "webhook" ? (
        <Webhook className="size-4 text-muted-foreground" aria-hidden />
      ) : (
        <span aria-hidden className="contents">
          <ConnectorMarkImage
            // Jira has its own mark, though its connector is Atlassian's.
            id={
              provider === "jira"
                ? provider
                : (connectorCatalogueIdForProvider(provider) ?? provider)
            }
            className="size-4"
            fallback={<ExternalProviderMark provider={provider} />}
          />
        </span>
      )}
    </span>
  );
}
