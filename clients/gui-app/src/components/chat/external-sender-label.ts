import { formatAbsoluteDateTime, formatClockTime } from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";

type SlackMessage = NonNullable<ChatMessage["slackMessage"]>;
type ExternalMessage = NonNullable<ChatMessage["externalMessage"]>;
export type ExternalEvent = NonNullable<ExternalMessage["event"]>;

/** The name a Slack message's row shows. */
export function slackSenderName({ author }: SlackMessage): string {
  const displayName = author.displayName?.trim() ?? "";
  return displayName.length > 0 ? displayName : "Slack user";
}

/** The files a Slack message's row says were left behind. */
export function omittedSlackFileNames({ omitted }: SlackMessage): string {
  return omitted.map((file) => file.fileName).join(", ");
}

/**
 * The name an external row shows: the sender's sanitized display name, or
 * "<Provider> · Event" when that name is blank.
 */
export function externalSenderName(sender: ExternalMessage["sender"]): string {
  const displayName = connectorHeaderLabel(sender.displayName ?? "");
  if (displayName.length > 0) return displayName;
  const provider = connectorHeaderLabel(
    connectorProviderLabel(sender.provider),
  );
  return `${provider} · ${BOT_CONNECTION_COPY.event}`;
}

/**
 * Who a thread's first message says started it from outside Traycer: the
 * service for an event, else the person who wrote it. `null` when it names
 * nobody, or a person wrote it in Traycer.
 */
export function outsideStarterName(first: ChatMessage | null): string | null {
  const external = first?.externalMessage;
  if (external === undefined)
    return (
      connectorHeaderLabel(first?.slackMessage?.author.displayName ?? "") ||
      null
    );
  const { sender, event } = external;
  const writer = event === undefined ? sender.displayName : null;
  return (
    connectorHeaderLabel(writer ?? connectorProviderLabel(sender.provider)) ||
    null
  );
}

/** The event a row draws as its card. Any other outside message has its text. */
export function drawnExternalEvent(message: ChatMessage): ExternalEvent | null {
  const event = message.externalMessage?.event;
  return event === undefined ||
    event.batch !== null ||
    connectorHeaderLabel(event.title).length === 0
    ? null
    : event;
}

/**
 * The line a row draws for several events told in one message, "4 issues ·
 * 9:10 AM to 11:40 AM", which opens to the message's text. `null` for any
 * other message.
 */
export function externalBatchLine(message: ChatMessage): string | null {
  const event = message.externalMessage?.event;
  if (event === undefined || event.batch === null) return null;
  const title = connectorHeaderLabel(event.title);
  return title.length === 0
    ? null
    : `${title} · ${timeSpan(event.batch.firstAt, event.batch.lastAt)}`;
}

function timeSpan(firstAt: number, lastAt: number): string {
  const oneDay =
    new Date(firstAt).toDateString() === new Date(lastAt).toDateString();
  const format = oneDay ? formatClockTime : formatAbsoluteDateTime;
  const [first, last] = [format(firstAt), format(lastAt)];
  return first === last ? first : `${first} to ${last}`;
}

/** The two lines an event's card shows, each on one line of plain text. */
export function externalEventLines(event: ExternalEvent): {
  readonly title: string;
  readonly facts: string;
} {
  return {
    title: connectorHeaderLabel(event.title),
    facts: event.facts
      .map(connectorHeaderLabel)
      .filter((fact) => fact.length > 0)
      .join(" · "),
  };
}
