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

/**
 * What an archive or a delete removes from the services that reach the bot,
 * and what stays there, with "Don't ask again" under it. Nothing while there is nothing to list,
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
        {rules.map((rule, index) => (
          <li
            key={rule.bindingId ?? `${rule.provider}:${String(index)}`}
            className="flex min-w-0 items-center gap-2 px-3 py-2 text-foreground"
          >
            <RuleMark provider={rule.provider} />
            <span className="min-w-0 wrap-anywhere">{rule.name}</span>
          </li>
        ))}
      </ul>
      {rules.map(({ stays }) =>
        stays === undefined ? null : (
          <p key={stays} className="wrap-anywhere text-muted-foreground">
            {`@${stays} stays in your Telegram until you delete it there.`}
          </p>
        ),
      )}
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
            id={connectorCatalogueIdForProvider(provider) ?? provider}
            className="size-4"
            fallback={<ExternalProviderMark provider={provider} />}
          />
        </span>
      )}
    </span>
  );
}
