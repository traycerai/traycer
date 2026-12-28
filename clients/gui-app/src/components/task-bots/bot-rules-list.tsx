import { useId, type ReactNode } from "react";
import { Webhook } from "lucide-react";
import type { ConnectorProviderId } from "@traycer/protocol/environment/connector-bindings";
import type { ConnectorBotKey } from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorInUseItem } from "@traycer/protocol/environment/connector-in-use";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import { RemovedItemWords } from "@/components/task-bots/removed-item-words";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import type { BotRulesListChoice } from "@/hooks/bot-connectors/use-bot-rules-list-choice";
import { countOf, staysInTelegram } from "@/lib/task-bots/bot-rules-copy";

/** Deletion always includes chat history. Archive lists only threads and workers. */
export function BotGroupLine(props: {
  readonly includesHistory?: boolean;
  readonly label: string;
  readonly threads: number;
  readonly workers: number;
}): ReactNode {
  const { threads, workers } = props;
  if (!props.includesHistory && threads + workers === 0) return null;
  return (
    <div className="flex min-w-0 items-center justify-between gap-2.5">
      <span className="shrink-0 text-muted-foreground">{props.label}</span>
      <span className="min-w-0 text-right">
        {[
          ...(props.includesHistory ? ["Chat history"] : []),
          ...(threads > 0 ? [countOf(threads, "thread")] : []),
          ...(workers > 0 ? [countOf(workers, "worker")] : []),
        ].join(", ")}
      </span>
    </div>
  );
}

/**
 * What an archive or a delete removes from the services that reach the bot,
 * and what stays there.
 */
export function BotRulesList(props: {
  readonly bot: ConnectorBotKey | null;
  readonly rules: readonly ConnectorInUseItem[];
}): ReactNode {
  const { bot, rules } = props;
  if (bot === null || rules.length === 0) return null;
  const channels = oneOfEach(rules.filter(({ kind }) => kind === "channel"));
  const triggers = rules.filter(({ kind }) => kind === "trigger");
  return (
    <div data-testid="bot-rules-list" className="flex min-w-0 flex-col gap-2.5">
      <span className="font-medium">Removed for good</span>
      <RemovedGroup bot={bot} title="Channels" items={channels} />
      <RemovedGroup bot={bot} title="Triggers" items={triggers} />
      {staysInTelegram(rules).map((line) => (
        <p key={line} className="wrap-anywhere text-muted-foreground">
          {line}
        </p>
      ))}
    </div>
  );
}

/**
 * A name chosen for several places is one channel, with a rule for each. Slack
 * and Jira can have two: the shared connection's and an app of the bot's own.
 */
function oneOfEach(
  channels: readonly ConnectorInUseItem[],
): readonly ConnectorInUseItem[] {
  return [
    ...new Map(channels.map((item) => [channelKey(item), item])).values(),
  ];
}

function channelKey({ provider, name, ownApp }: ConnectorInUseItem): string {
  if (provider === "slack") return `slack:${name}`;
  return ownApp === true ? `${provider}:own` : provider;
}

function RemovedGroup(props: {
  readonly bot: ConnectorBotKey;
  readonly title: string;
  readonly items: readonly ConnectorInUseItem[];
}): ReactNode {
  const titleId = useId();
  if (props.items.length === 0) return null;
  return (
    <>
      <span
        id={titleId}
        className="text-ui-xs font-semibold text-muted-foreground"
      >
        {props.title}
      </span>
      <ul
        aria-labelledby={titleId}
        className="flex min-w-0 flex-col divide-y divide-border/60 rounded-lg border border-border/60"
      >
        {props.items.map((item) => (
          <li
            key={item.bindingId ?? `${item.provider}:${item.name}`}
            className="flex min-h-12 min-w-0 items-center gap-3 px-3 py-1.5"
          >
            <RemovedMark provider={item.provider} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span>{connectorProviderLabel(item.provider)}</span>
              <RemovedItemWords bot={props.bot} item={item} />
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function RemovedMark(props: {
  readonly provider: ConnectorProviderId;
}): ReactNode {
  return props.provider === "webhook" ? (
    <span
      aria-hidden
      className="flex size-7 shrink-0 items-center justify-center rounded-md bg-foreground/6"
    >
      <Webhook className="size-4 text-muted-foreground" />
    </span>
  ) : (
    <TriggerServiceMark provider={props.provider} />
  );
}

/** "Don't ask again": ticked, the next press does it without the window. */
export function DontAskAgain(props: {
  readonly choice: BotRulesListChoice;
  readonly disabled: boolean;
}): ReactNode {
  const checkboxId = useId();
  const { choice } = props;
  return (
    <div className="flex min-h-7.5 items-center gap-2.5 pointer-coarse:min-h-11">
      <Checkbox
        id={checkboxId}
        checked={choice.dontAsk}
        disabled={props.disabled}
        onCheckedChange={(value) => choice.setDontAsk(value === true)}
      />
      <Label htmlFor={checkboxId} className="pointer-coarse:min-h-11">
        Don&apos;t ask again
      </Label>
    </div>
  );
}
