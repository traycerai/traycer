import { TriggerOverlap } from "./trigger-overlap";
import {
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import { Bot, Pencil, Trash2 } from "lucide-react";
import type {
  ConnectorBindingDetails,
  ConnectorBotKey,
} from "@traycer/protocol/environment/connector-bot-settings";
import { PROJECT_OFF_NOTE } from "@/components/task-bots/bot-channels/gitlab/gitlab-channel-model";
import {
  PagerDutyTriggerLines,
  PagerDutyTriggerTry,
} from "@/components/task-bots/bot-triggers/pagerduty-trigger-lines";
import { FailedLine } from "@/components/task-bots/bot-triggers/read-lines";
import { TriggerInstruction } from "@/components/task-bots/bot-triggers/trigger-instruction";
import { TriggerServiceMark } from "@/components/task-bots/bot-triggers/trigger-service-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  canPauseBinding,
  removalOf,
  serviceLabels,
  setByHand,
  type BotTriggerServiceAdvertisement,
} from "@/hooks/bot-triggers/bot-trigger-model";
import {
  placeId,
  placeLabel,
} from "@/hooks/bot-triggers/shared-trigger-places";
import type { ListedTrigger } from "@/hooks/bot-triggers/use-listed-triggers";
import type { TriggerChange } from "@/hooks/bot-triggers/use-trigger-changes";
import { useTriggerText } from "@/hooks/bot-triggers/use-trigger-text";
import { useCollaboratorDisplayName } from "@/hooks/epics/use-collaborator-display-name";
import { displayTitle } from "@/lib/display-title";
import { useRegisteredEpicLiveAgents } from "@/lib/epic-selectors";
import { cn } from "@/lib/utils";

interface TriggerRowProps {
  readonly bot: ConnectorBotKey;
  /** The bot's computer. */
  readonly hostId: string;
  readonly item: ListedTrigger;
  readonly service: BotTriggerServiceAdvertisement;
  /** Whether it can be paused and edited, not only removed. */
  readonly live: boolean;
  readonly unread: boolean;
  /** Whether the list is on the screen, so what it says is worth reading. */
  readonly shown: boolean;
  /** Keeps out the reads of the names. */
  readonly namesHeld: boolean;
  readonly supportsPause: boolean;
  readonly projectOff: boolean;
  /** The row says what there is, with nothing to press. */
  readonly readOnly: boolean;
  readonly disabled: boolean;
  /** The controls stand under the words, as wide as a finger needs. */
  readonly stacked: boolean;
  readonly onChange: (change: TriggerChange) => void;
  readonly onEdit: () => void;
  /** The row had the focus, and is about to go. */
  readonly onFocusLost: () => void;
}

/** A switch is drawn smaller than a finger; what it takes a press on isn't. */
const SWITCH_FINGER_AREA =
  "relative pointer-coarse:after:absolute pointer-coarse:after:top-1/2 pointer-coarse:after:left-1/2 pointer-coarse:after:size-11 pointer-coarse:after:-translate-x-1/2 pointer-coarse:after:-translate-y-1/2";

/** Before the first descriptor arrives, only the stored binding can label this row. */
export function UnreadTriggerRow({
  item,
}: {
  readonly item: ListedTrigger;
}): ReactNode {
  const { binding } = item;
  const id = placeId(binding.scopeKey);
  const place =
    binding.provider === "pagerduty" && id !== null
      ? placeLabel("service", id, binding.scopeName ?? undefined)
      : binding.scopeName?.trim() || binding.scopeKey;
  return (
    <li className="flex min-w-0 items-center gap-3 p-3">
      <TriggerServiceMark provider={binding.provider} />
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm">
          {connectorProviderLabel(binding.provider)}
          <Receiver taskId={binding.taskId} chatId={headingReceiver(binding)} />
        </span>
        <span className="text-ui-xs wrap-anywhere text-muted-foreground">
          {binding.triggers.map(({ kind }) => kind).join(", ")} · {place}
        </span>
        <Standing item={item} gone={null} />
      </div>
    </li>
  );
}

function canReadOverlap(props: TriggerRowProps) {
  // The task server filters overlap names independently of connector editing rights.
  return props.live && props.shown && !props.projectOff && !props.item.removed;
}

/** One trigger of a bot, with what a press can do to it. */
export function TriggerRow(props: TriggerRowProps): ReactNode {
  const { bot, item, service, live, stacked } = props;
  const { binding, removed } = item;
  const { provider, account, serviceName } = serviceLabels(service);
  const read = live && props.shown;
  const { lines, gone } = useTriggerText({
    bot,
    binding,
    descriptor: service.descriptor,
    read: read && !props.namesHeld,
  });
  const row = useRef<HTMLLIElement>(null);
  useFocusKept(row, removed, props.onFocusLost);
  return (
    <li
      ref={row}
      className={cn(
        "flex min-w-0 items-center gap-3 p-3",
        stacked && "flex-wrap",
      )}
    >
      <TriggerServiceMark provider={binding.provider} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5 text-ui-sm">
          <span className="shrink-0 font-medium">{provider}</span>
          {account === "" ? null : (
            <span className="min-w-0 truncate text-muted-foreground">
              {account}
            </span>
          )}
          <Receiver taskId={binding.taskId} chatId={headingReceiver(binding)} />
        </span>
        {lines.map((line) => (
          <span
            key={line}
            className={cn(
              "text-ui-xs wrap-anywhere text-muted-foreground",
              removed && "line-through",
            )}
          >
            {line}
          </span>
        ))}
        <TriggerInstruction text={binding.instruction} removed={removed} />
        <TriggerOverlap binding={binding} enabled={canReadOverlap(props)} />
        {binding.provider === "pagerduty" && !removed ? (
          <PagerDutyTriggerLines
            binding={binding}
            hostId={props.hostId}
            read={read}
          />
        ) : null}
        {props.projectOff && !removed ? (
          <span className="text-ui-xs text-muted-foreground">
            {PROJECT_OFF_NOTE}
          </span>
        ) : null}
        <Standing item={item} gone={props.unread ? null : gone} />
        {item.failed ? (
          <FailedLine text="Couldn't save" className="text-ui-xs" />
        ) : null}
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 pointer-coarse:gap-3",
          stacked && "w-full justify-end gap-3",
          // Four controls have to fit the narrowest phone.
          stacked &&
            binding.provider === "pagerduty" &&
            "gap-2 pointer-coarse:gap-2",
        )}
      >
        {item.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
        {props.readOnly ? null : (
          <Controls {...props} name={[serviceName, ...lines].join(", ")} />
        )}
      </div>
    </li>
  );
}

function Controls(
  props: TriggerRowProps & {
    /** What a screen reader calls this trigger. */
    readonly name: string;
  },
): ReactNode {
  const { item, service, live, name, disabled, onChange } = props;
  const { binding, removed, pending } = item;
  const { id, paused, provider } = binding;
  const read = live && props.shown;
  if (removed)
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="pointer-coarse:min-h-11"
        aria-label={`Undo: ${name}`}
        aria-busy={pending}
        disabled={disabled}
        data-trigger-focus
        onClick={() => onChange({ op: "undo", provider, bindingIds: [id] })}
      >
        Undo
      </Button>
    );
  const removal = removalOf(binding, service.descriptor);
  // Keeping the mentions rewrites the trigger, which takes a live service.
  const removable = removal !== null && (removal.keep === null || live);
  return (
    <>
      {provider === "pagerduty" ? (
        <PagerDutyTriggerTry
          binding={binding}
          hostId={props.hostId}
          read={read}
          disabled={disabled}
        />
      ) : null}
      {live &&
      props.supportsPause &&
      canPauseBinding(service, binding.triggers) ? (
        <Switch
          className={SWITCH_FINGER_AREA}
          aria-label={name}
          aria-busy={pending}
          checked={!paused}
          disabled={disabled}
          onCheckedChange={(on) =>
            onChange({ op: on ? "resume" : "pause", bindingIds: [id] })
          }
        />
      ) : null}
      {live && setByHand(provider) ? (
        <Button
          type="button"
          size="icon-sm-touch"
          variant="ghost"
          disabled={disabled}
          aria-label={`Edit ${name}`}
          data-trigger-edit={id}
          onClick={props.onEdit}
        >
          <Pencil aria-hidden />
        </Button>
      ) : null}
      <Button
        type="button"
        size="icon-sm-touch"
        variant="ghost"
        disabled={disabled || !removable}
        aria-busy={pending}
        aria-label={`Remove ${name}`}
        data-testid={`bot-trigger-remove-${id}`}
        data-trigger-focus
        onClick={() => {
          if (removal !== null)
            onChange({ op: "remove", bindingId: id, keep: removal.keep });
        }}
      >
        <Trash2 aria-hidden />
      </Button>
    </>
  );
}

/** How the trigger stands: removed, broken, paused, or else who made it. */
function Standing(props: {
  readonly item: ListedTrigger;
  readonly gone: string | null;
}): ReactNode {
  const { item, gone } = props;
  const { binding, removed } = item;
  const author = useCollaboratorDisplayName(
    binding.taskId,
    binding.createdByUserId,
  );
  if (gone !== null && !removed)
    return <FailedLine text={gone} className="text-ui-xs" />;
  return (
    <span
      role="status"
      className="text-ui-xs wrap-anywhere text-muted-foreground"
    >
      {standingOf(item, author)}
    </span>
  );
}

function standingOf(
  { binding, removed }: ListedTrigger,
  author: string | null,
): string {
  if (removed) return "Removed";
  if (binding.paused) return "Paused";
  // Its row says when an incident last came instead.
  if (binding.provider === "pagerduty") return "";
  const origin = binding.origin === "chat" ? "From chat" : "By hand";
  return author === null ? origin : `${origin} · ${author}`;
}

/** The chat a row's heading names. PagerDuty's lines link to theirs instead. */
function headingReceiver(binding: ConnectorBindingDetails): string | null {
  const { provider, receiverChatId, botChatId } = binding;
  return provider === "pagerduty" || receiverChatId === botChatId
    ? null
    : (receiverChatId ?? null);
}

/** The agent of the bot that gets the events, where that isn't the bot. */
function Receiver(props: {
  readonly taskId: string;
  readonly chatId: string | null;
}): ReactNode {
  const { taskId, chatId } = props;
  // None for the bot itself, or for a chat this task doesn't hold.
  const agent =
    useRegisteredEpicLiveAgents(
      chatId === null ? [] : [{ epicId: taskId, agentId: chatId }],
    ).at(0) ?? null;
  if (agent === null) return null;
  return (
    <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
      <span aria-hidden>→</span>
      <span className="sr-only">to</span>
      <Bot aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">
        {displayTitle(agent.title ?? "", agent.titleKind)}
      </span>
    </span>
  );
}

/**
 * Remove and Undo take each other's place, and the focus with it. A row that
 * goes hands it on while it still has it.
 */
function useFocusKept(
  row: RefObject<HTMLElement | null>,
  removed: boolean,
  onFocusLost: () => void,
): void {
  const handOn = useEffectEvent(onFocusLost);
  useLayoutEffect(() => {
    const node = row.current;
    return () => {
      if (node?.contains(document.activeElement) === true) handOn();
    };
  }, [row]);
  const seen = useRef(removed);
  useLayoutEffect(() => {
    if (seen.current === removed) return;
    seen.current = removed;
    const { activeElement } = document;
    if (activeElement !== null && activeElement !== document.body) return;
    row.current
      ?.querySelector<HTMLButtonElement>("button[data-trigger-focus]")
      ?.focus();
  }, [row, removed]);
}
