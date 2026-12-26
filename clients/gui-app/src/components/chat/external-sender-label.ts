import type {
  ExternalMessageNote,
  ExternalMessagePlace,
  OutsidePostCount,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import { formatAbsoluteDateTime, formatClockTime } from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { listeningWords } from "@/components/task-bots/bot-channels/listening/listening-words";
import {
  conversationName,
  conversationNumber,
  placeAndThread,
  placeName,
} from "@/components/task-bots/bot-channels/listening/listening-names";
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

/** The sender's own sanitized name, or `null` when the service gave none. */
export function externalSenderOwnName(
  sender: ExternalMessage["sender"],
): string | null {
  const displayName = connectorHeaderLabel(sender.displayName ?? "");
  return displayName.length > 0 ? displayName : null;
}

/** Whether a person wrote it: an app did not, nor did anyone an event names no one for. */
export function isOutsidePerson(sender: ExternalMessage["sender"]): boolean {
  return sender.standing !== "app" && externalSenderOwnName(sender) !== null;
}

/**
 * The name an external row shows: the sender's sanitized display name, or
 * "<Provider> · Event" when that name is blank.
 */
export function externalSenderName(sender: ExternalMessage["sender"]): string {
  const displayName = externalSenderOwnName(sender);
  if (displayName !== null) return displayName;
  const provider = connectorHeaderLabel(
    connectorProviderLabel(sender.provider),
  );
  return `${provider} · ${BOT_CONNECTION_COPY.event}`;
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

/** The service and what people call the event there, "Sentry · CHECKOUT-42". */
export function externalEventName(
  sender: ExternalMessage["sender"],
  event: ExternalEvent,
): string {
  const reference = connectorHeaderLabel(event.reference ?? "");
  return [
    connectorHeaderLabel(connectorProviderLabel(sender.provider)),
    reference.length > 0 ? reference : connectorHeaderLabel(event.title),
  ]
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** Whether a row draws what a trigger brought, which no person here wrote. */
export function drawsExternalEvent(message: ChatMessage): boolean {
  const external = message.externalMessage;
  return (
    external !== undefined &&
    (external.event !== undefined || external.sender.displayName === null)
  );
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

type NamedPlace = Pick<ExternalMessagePlace, "kind" | "name" | "thread">;

/** A place as a line beside its writer or a thread names it; "" where the service gave no name. */
export function outsidePlaceLabel(place: NamedPlace, provider: string): string {
  return place.kind === "direct"
    ? listeningWords(provider).direct
    : conversationName(connectorHeaderLabel(place.name), place.thread);
}

/** Where a message stands: its place, and its thread where threads have names. */
function messagePlaceLabel(place: HeardPlace, provider: string): string {
  const label = outsidePlaceLabel(place, provider);
  const { threadOf } = listeningWords(provider);
  return threadOf === null
    ? label
    : placeAndThread(
        label,
        connectorHeaderLabel(place.threadTitle ?? ""),
        threadOf,
      );
}

/** The writer and the place, "Priya Shah · #eng". */
export function externalWriterAndPlace(external: ExternalMessage): string {
  const { sender, place } = external;
  return [
    externalSenderName(sender),
    place === undefined ? "" : messagePlaceLabel(place, sender.provider),
  ]
    .filter((part) => part.length > 0)
    .join(" · ");
}

const NO_WRITE_ACCESS =
  /^No (write access to (?:this repository|\S+))\.(?: |$)/;

/**
 * What a row says about the writer. GitHub has a line about everyone's access,
 * which is for the bot: a row draws only the one that says "No write access".
 */
function writerDetail(sender: ExternalMessage["sender"]): string {
  const detail = connectorHeaderLabel(sender.detail ?? "");
  if (sender.provider !== "github") return detail;
  const access = NO_WRITE_ACCESS.exec(detail)?.[1];
  return access === undefined ? "" : `no ${access}`;
}

/** What follows the writer's name on a message's row: the place, then what the service says about the writer. */
export function externalHeadDetail(external: ExternalMessage): string {
  return [
    external.place === undefined
      ? ""
      : messagePlaceLabel(external.place, external.sender.provider),
    writerDetail(external.sender),
  ]
    .filter((part) => part.length > 0)
    .map((part) => ` · ${part}`)
    .join("");
}

/** Whether a row is one quiet line: a note with no words of a person's under it. */
export function isExternalNoteLine(message: ChatMessage): boolean {
  const note = message.externalMessage?.note;
  return note !== undefined && note.kind !== "edited";
}

/** A note as its row says it: who did it, where a person did, and the words after their name. */
export interface ExternalNoteSentence {
  readonly who: string | null;
  readonly words: string;
}

/** `content` is the message's own text, the whole line of a `told` note. */
export function externalNoteSentence(
  external: ExternalMessage,
  note: ExternalMessageNote,
  botName: string,
  content: string,
): ExternalNoteSentence {
  const { place } = external;
  const { provider } = external.sender;
  const who = externalSenderName(external.sender);
  switch (note.kind) {
    case "paused":
      return {
        who: null,
        words: `${connectorProviderLabel(provider)} paused messages from ${courierClockLabel(note.from)} to ${courierClockLabel(note.to)}. Mentions in between may be missing.`,
      };
    case "missed":
      return {
        who: null,
        words: `I lost ${connectorProviderLabel(external.sender.provider)} from ${courierClockLabel(note.from)} to ${courierClockLabel(note.to)}. I’m answering what I missed now.`,
      };
    case "given_back":
      return {
        who: null,
        words: `${heardPlaceFirst(place, provider)} is ${botName}’s again`,
      };
    case "told":
      return { who: null, words: content };
    case "edited":
      return { who, words: `edited ${messageIn(place, provider)}` };
    case "deleted":
      return { who, words: `deleted ${messageIn(place, provider)}` };
    case "reaction":
      return {
        who,
        words: note.removed
          ? `removed ${note.emoji} from ${botName}’s post${inPlace(place, provider)}`
          : `reacted ${note.emoji} to ${botName}’s post${inPlace(place, provider)}`,
      };
    case "press": {
      const label = connectorHeaderLabel(note.label);
      const button = label.length === 0 ? "a button" : `“${label}”`;
      return { who, words: `pressed ${button}${inPlace(place, provider)}` };
    }
    case "added":
      return {
        who,
        words: `added ${botName} to ${heardPlace(place, provider)}`,
      };
    case "removed":
      return {
        who,
        words: `removed ${botName} from ${heardPlace(place, provider)}`,
      };
    case "stopped":
      return { who, words: `stopped the thread${inPlace(place, provider)}` };
    case "level":
      return { who, words: levelWords(note, place, provider) };
  }
}

function levelWords(
  note: Extract<ExternalMessageNote, { readonly kind: "level" }>,
  place: ExternalMessagePlace | undefined,
  provider: string,
): string {
  return note.level === null
    ? `set ${heardPlace(place, provider)} back to the default`
    : `set ${heardPlace(place, provider)} to ${listeningWords(provider).levels[note.level]}`;
}

/** " in #eng", or nothing where the message names no place. */
function inPlace(place: HeardPlace | undefined, provider: string): string {
  if (place === undefined) return "";
  if (place.kind === "direct")
    return ` in a ${listeningWords(provider).direct}`;
  return ` in ${placeName(messagePlaceLabel(place, provider), place.kind)}`;
}

function messageIn(
  place: ExternalMessagePlace | undefined,
  provider: string,
): string {
  return place?.kind === "direct"
    ? listeningWords(provider).directMessage
    : `a message${inPlace(place, provider)}`;
}

/** What came in where a bot hears everything: "214 posts in 24 h". */
export function postsIn24h(posts: OutsidePostCount): string {
  const { count, more } = posts;
  if (count === 1 && !more) return "1 post in 24 h";
  return `${count.toLocaleString()}${more ? "+" : ""} posts in 24 h`;
}

type HeardPlace = NamedPlace & Pick<ExternalMessagePlace, "threadTitle">;

/** The place a level is set for: the thread by its first message, else the channel. */
export function heardPlace(
  place: HeardPlace | undefined,
  provider: string,
): string {
  if (place === undefined) return placeName("", null);
  if (place.thread !== null) {
    const title = connectorHeaderLabel(place.threadTitle ?? "");
    const within = inPlace({ ...place, threadTitle: null }, provider);
    if (title.length > 0) return `“${title}”${within}`;
    // Its number names the conversation; another thread has no name of its own.
    return conversationNumber(place.thread) === null
      ? `a thread${within}`
      : outsidePlaceLabel(place, provider);
  }
  return place.kind === "direct"
    ? `${listeningWords(provider).direct}s`
    : placeName(outsidePlaceLabel(place, provider), place.kind);
}

/** {@link heardPlace} where it begins its line. A name stays as it is written. */
export function heardPlaceFirst(
  place: HeardPlace | undefined,
  provider: string,
): string {
  const words = heardPlace(place, provider);
  return place !== undefined && words === outsidePlaceLabel(place, provider)
    ? words
    : capitalized(words);
}

export function capitalized(words: string): string {
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}
