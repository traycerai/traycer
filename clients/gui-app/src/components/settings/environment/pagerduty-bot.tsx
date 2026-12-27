import { use, type ComponentProps, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import type {
  ConnectorBotKey,
  ConnectorScopeCounts,
} from "@traycer/protocol/environment/connector-bot-settings";
import type { ConnectorUsageBot } from "@traycer/protocol/environment/connector-usage";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useConnectorCounts } from "@/hooks/bot-connectors/use-connector-counts-query";
import type { ConnectorReceivedFrom } from "@/hooks/bot-connectors/use-connector-received-query";
import { ALL_SCOPE } from "@/hooks/bot-triggers/bot-trigger-model";
import { useTriggerChanges } from "@/hooks/bot-triggers/use-trigger-changes";
import {
  askPagerDutyTestFailed,
  useAskPagerDutyTest,
  usePagerDutyTest,
} from "@/hooks/environment/use-pagerduty-test";
import { useMessageTime } from "@/lib/relative-time";
import type { AddedTrigger } from "./connector-added-bot";
import { ConnectorLine } from "./connector-list-row";
import { ReceivedList } from "./received-list";
import type { PausedBot } from "./use-paused-bot";
import { useUsageBotLinks } from "./use-usage-bot-links";

const TRY_AN_INCIDENT = "Show me a recent incident you could work on.";

/** How a bot is doing, beside its name. On a phone it has a line of its own. */
export function BotStanding(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex min-w-0 items-center gap-2 text-ui-sm text-muted-foreground empty:hidden max-sm:basis-full">
      {props.children}
    </div>
  );
}

/** What a person can press for a bot, last in its row. */
function BotActions(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="flex shrink-0 items-center gap-2 empty:hidden max-sm:basis-full max-sm:flex-wrap max-sm:justify-end">
      {props.children}
    </div>
  );
}

/**
 * Whether incidents reach a bot: its computer is off, the last one, or, before
 * the first, what became of PagerDuty's own test.
 */
function PagerDutyActivity(props: {
  readonly bot: ConnectorUsageBot;
  readonly environmentId: string;
  readonly installKey: string | null;
  /** Whether this person may ask for another test. */
  readonly canEdit: boolean;
}): ReactNode {
  const { bot, environmentId, installKey } = props;
  const off = botComputerOff(bot);
  if (off !== null) return off;
  if (bot.lastEvent)
    return installKey === null ? null : (
      <LastIncident
        bot={bot}
        at={bot.lastEvent.at}
        from={{ environmentId, provider: "pagerduty", installKey }}
        size="inline"
      />
    );
  // An older server says nothing of the last event, not that there was none.
  return bot.lastEvent === null ? (
    <PagerDutyTestLine environmentId={environmentId} canEdit={props.canEdit} />
  ) : null;
}

/** How a bot stands: paused, or whether incidents reach it. */
export function PagerDutyStanding(
  props: ComponentProps<typeof PagerDutyActivity> & {
    readonly pausing: Pick<PausedBot, "paused" | "failed" | "left">;
    /** Whether this person is offered to go on. */
    readonly mayResume: boolean;
  },
): ReactNode {
  const { pausing, mayResume, ...activity } = props;
  const { paused, failed, left } = pausing;
  if (paused)
    return failed && mayResume ? (
      <ConnectorLine tone="failed">Couldn't resume. Try again.</ConnectorLine>
    ) : (
      <ConnectorLine tone="plain">Paused</ConnectorLine>
    );
  if (left > 0)
    return (
      <ConnectorLine tone="failed">
        {`Couldn't resume ${left} ${left === 1 ? "trigger" : "triggers"}`}
      </ConnectorLine>
    );
  return <PagerDutyActivity {...activity} />;
}

export function ResumeBotButton(props: {
  readonly title: string;
  readonly resuming: boolean;
  readonly onPress: (button: HTMLButtonElement) => void;
}): ReactNode {
  const { title, resuming, onPress } = props;
  return (
    <Button
      type="button"
      size="sm"
      aria-label={`Resume ${title}`}
      // Not `disabled`, which would drop the focus until the answer.
      aria-disabled={resuming || undefined}
      aria-busy={resuming}
      className="aria-disabled:opacity-50"
      onClick={(event) => onPress(event.currentTarget)}
    >
      Resume
      {resuming ? <MutedAgentSpinner /> : null}
    </Button>
  );
}

/** When the last incident came, on the list of what the connection sent. */
export function LastIncident(props: {
  readonly bot: ConnectorUsageBot;
  readonly at: string;
  readonly from: ConnectorReceivedFrom;
  readonly size: "inline" | "inline-xs";
}): ReactNode {
  return (
    <ReceivedList bot={props.bot} from={props.from}>
      <Button type="button" variant="plain-link" size={props.size}>
        Last incident <MessageTime at={Date.parse(props.at)} />
        <ChevronRight aria-hidden />
      </Button>
    </ReceivedList>
  );
}

function botComputerOff({ computer }: ConnectorUsageBot): ReactNode {
  return computer !== undefined && computer.offSince !== null ? (
    <ComputerOff name={computer.name} since={Date.parse(computer.offSince)} />
  ) : null;
}

/** "Sam's Mac is off since 02:10": why a bot can't answer. */
export function ComputerOff(props: {
  readonly name: string;
  readonly since: number;
}): ReactNode {
  return (
    <ConnectorLine tone="waiting">
      {props.name} is off since <MessageTime at={props.since} />
    </ConnectorLine>
  );
}

export function MessageTime(props: { readonly at: number }): ReactNode {
  return useMessageTime(props.at);
}

function PagerDutyTestLine(props: {
  readonly environmentId: string;
  readonly canEdit: boolean;
}): ReactNode {
  const read = usePagerDutyTest(props.environmentId);
  const ask = useAskPagerDutyTest(props.environmentId);
  if (read === null) return null;
  const { connection, test } = read;
  if (test.kind === "arrived")
    return (
      <ConnectorLine tone="done">
        PagerDuty test arrived <MessageTime at={test.at} />
      </ConnectorLine>
    );
  const waiting = test.kind === "waiting";
  const asking = ask.isPending || (waiting && ask.isSuccess);
  // The first test is on its way, which nobody here asked for.
  if (waiting && !asking) return null;
  return (
    <>
      <ConnectorLine tone="failed">
        {askPagerDutyTestFailed(ask.error) ?? "PagerDuty test didn't arrive"}
      </ConnectorLine>
      {props.canEdit ? (
        <Button
          type="button"
          size="sm"
          disabled={asking}
          onClick={() => ask.mutate(connection)}
        >
          Try again
          {asking ? <MutedAgentSpinner /> : null}
        </Button>
      ) : null}
    </>
  );
}

/** "31 incidents, 4 high". Null while any part of it isn't known. */
function weekText(counts: ConnectorScopeCounts | undefined): string | null {
  const levels = counts?.byLevel ?? null;
  if (counts === undefined || levels === null) return null;
  const numbers = Object.values(levels);
  if (numbers.length === 0 || numbers.includes(null)) return null;
  const all = numbers.reduce<number>((sum, count) => sum + (count ?? 0), 0);
  if (all === 0) return "no incidents";
  // PagerDuty stopped counting, so what is known of each level is no total.
  if (counts.orMore?.includes("byLevel"))
    return `${all.toLocaleString()} or more incidents`;
  const total = `${all.toLocaleString()} ${all === 1 ? "incident" : "incidents"}`;
  return levels.high ? `${total}, ${levels.high.toLocaleString()} high` : total;
}

/** What the newly added trigger would have brought. */
export function PagerDutyWeek(props: {
  readonly serviceId: string | null;
  readonly bot: ConnectorUsageBot;
  readonly installKey: string;
}): ReactNode {
  const { taskId, botOwnerKey, botChatId } = props.bot;
  const { data } = useConnectorCounts(
    { taskId, botOwnerKey, botChatId },
    {
      provider: "pagerduty",
      installKey: props.installKey,
      scopeKeys: [ALL_SCOPE],
      ...(props.serviceId === null ? {} : { serviceIds: [props.serviceId] }),
      want: "levels",
    },
    true,
  );
  const week = weekText(data?.[0]);
  return week === null ? null : `Last 7 days: ${week}`;
}

/** Opens the bot's chat with the ask in its message box, for the person to send. */
export function TryIncidentButton(props: {
  readonly bot: ConnectorBotKey;
  readonly variant: ComponentProps<typeof Button>["variant"];
  readonly className: string | undefined;
  readonly disabled: boolean;
}): ReactNode {
  const { bot, variant, className, disabled } = props;
  const { draft } = useUsageBotLinks();
  const leave = use(LeaveBotSettingsContext);
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      className={className}
      disabled={disabled}
      onClick={(event) =>
        leave(() => draft(bot, TRY_AN_INCIDENT), event.currentTarget)
      }
    >
      Try an incident
    </Button>
  );
}

/** What a person can do with a bot they just gave PagerDuty to. */
export function AddedBotActions(props: {
  readonly bot: ConnectorUsageBot;
  readonly added: AddedTrigger;
  /** The person moved on: the row is an ordinary one again. */
  readonly onDone: () => void;
}): ReactNode {
  const { bot, added, onDone } = props;
  const { editing, edit } = useUsageBotLinks();
  const { applyTriggerChange, pending, failed } = useTriggerChanges({
    taskId: bot.taskId,
    botOwnerKey: bot.botOwnerKey,
    botChatId: bot.botChatId,
  });
  const { bindingId } = added;
  const undoing = pending.has(bindingId);
  const undo = async (): Promise<void> => {
    const answer = await applyTriggerChange({
      op: "remove",
      bindingId,
      keep: null,
    });
    if (answer?.saved) onDone();
  };
  const actions = (
    <>
      <BotStanding>
        {failed.has(bindingId) ? (
          <ConnectorLine tone="failed">Couldn't undo. Try again.</ConnectorLine>
        ) : (
          <ConnectorLine tone="done">Added</ConnectorLine>
        )}
      </BotStanding>
      <BotActions>
        <TryIncidentButton
          bot={bot}
          variant="default"
          className={undefined}
          disabled={undoing}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          aria-label={`Edit ${bot.title}`}
          disabled={editing || undoing}
          onClick={(event) => {
            edit(bot, "triggers", event.currentTarget, {
              kind: "trigger",
              bindingId,
            });
            onDone();
          }}
        >
          Edit
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={undoing}
          onClick={() => void undo()}
        >
          Undo
          {undoing ? <MutedAgentSpinner /> : null}
        </Button>
      </BotActions>
    </>
  );
  const off = botComputerOff(bot);
  return off === null ? (
    actions
  ) : (
    <div className="flex min-w-0 flex-col items-end gap-1.5 max-sm:basis-full max-sm:items-stretch">
      <div className="flex min-w-0 items-center gap-2 max-sm:flex-wrap">
        {actions}
      </div>
      <BotStanding>{off}</BotStanding>
    </div>
  );
}
