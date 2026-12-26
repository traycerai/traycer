import type {
  ExternalMessageNote,
  ExternalMessagePlace,
  OutsidePostCount,
  TriedEvent,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  courierClockLabel,
  courierClockLabelSince,
} from "@/components/courier/courier-time-label";
import {
  formatAbsoluteDateTime,
  formatClockTime,
  hasRenderableMessageTime,
} from "@/lib/relative-time";
import type { ChatMessage } from "@/stores/composer/chat-store";
import {
  levelLabel,
  listeningWords,
} from "@/components/task-bots/bot-channels/listening/listening-words";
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
import { triedEventOf } from "@traycer/protocol/host/courier/tried-event";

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

/**
 * The send time the row shows. An external message shows the vendor's
 * `occurredAt`; `at` stays the admission-ordered anchor.
 */
export function userMessageShownSentAt(message: ChatMessage): number {
  return (
    message.externalMessage?.occurredAt ?? message.sentAt ?? message.createdAt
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

/** The past event a person's own message has the bot try, drawn as its card. */
export function drawnTriedEvent(message: ChatMessage): TriedEvent | null {
  const tried =
    message.role === "user" &&
    message.agentSenderInfo === null &&
    message.externalMessage === undefined &&
    message.slackMessage === undefined
      ? triedEventOf(message.structuredContent)
      : null;
  return tried === null || connectorHeaderLabel(tried.title).length === 0
    ? null
    : tried;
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

/**
 * The service and what people call the event there, "Sentry · CHECKOUT-42". An
 * incident goes by what it is about, "PagerDuty · search".
 */
export function externalEventName(
  sender: ExternalMessage["sender"],
  event: ExternalEvent,
): string {
  const about = sender.provider === "pagerduty" ? incidentService(event) : null;
  return [
    connectorProviderLabel(sender.provider),
    about ??
      (connectorHeaderLabel(event.reference ?? "") ||
        connectorHeaderLabel(event.title)),
  ]
    .map(connectorHeaderLabel)
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** An incident's urgency, as a computer words it. */
const INCIDENT_URGENCIES: ReadonlySet<string> = new Set(["High", "Low"]);

/**
 * The PagerDuty service an incident is of. Its facts say what happened, then
 * the urgency, then the service; either of those two can be missing.
 */
export function incidentService({ facts }: ExternalEvent): string | null {
  const [, ...known] = facts;
  const last = known.at(-1);
  if (
    last === undefined ||
    (known.length === 1 && INCIDENT_URGENCIES.has(last))
  )
    return null;
  return connectorHeaderLabel(last) || null;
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
export interface ExternalEventLines {
  readonly title: string;
  readonly facts: string;
}

/**
 * An incident is read by when it began, so PagerDuty's facts hold the time
 * and its card needs none beside them.
 */
export function eventFactsHoldTime(sender: ExternalMessage["sender"]): boolean {
  return sender.provider === "pagerduty";
}

/** What happened, as an event's card says it first: "Incident resolved". */
export function externalEventKind({ facts }: ExternalEvent): string {
  return facts.length === 0 ? "" : facts[0];
}

/**
 * What the service has told of an event since `at`, when it happened, without
 * a message of its own. `null` when that is nothing newer.
 */
export function eventStateSince(
  { state }: ExternalEvent,
  at: number,
): NonNullable<ExternalEvent["state"]> | null {
  return state !== undefined &&
    state.at > at &&
    hasRenderableMessageTime(state.at)
    ? state
    : null;
}

/** "Resolved at 14:40", or "" when nothing newer than the event is known. */
export function eventStateWords(event: ExternalEvent, at: number): string {
  const state = eventStateSince(event, at);
  return state === null
    ? ""
    : `${state.resolved ? "Resolved" : "Reopened"} at ${courierClockLabelSince(state.at, at)}`;
}

export function externalEventLines(
  sender: ExternalMessage["sender"],
  event: ExternalEvent,
  at: number,
): ExternalEventLines {
  return {
    title: connectorHeaderLabel(event.title),
    facts: factsLine(
      eventFactsHoldTime(sender) &&
        event.facts.length > 0 &&
        hasRenderableMessageTime(at)
        ? [
            externalEventKind(event),
            courierClockLabel(at),
            eventStateWords(event, at),
            ...event.facts.slice(1),
          ]
        : event.facts,
    ),
  };
}

export function factsLine(facts: ReadonlyArray<string>): string {
  return facts
    .map(connectorHeaderLabel)
    .filter((fact) => fact.length > 0)
    .join(" · ");
}

type NamedPlace = Pick<ExternalMessagePlace, "kind" | "name" | "thread">;

/** A place as a line beside its writer or a thread names it; "" where the service gave no name. */
export function outsidePlaceLabel(place: NamedPlace, provider: string): string {
  return place.kind === "direct"
    ? listeningWords(provider).direct
    : conversationName(
        connectorHeaderLabel(place.name),
        provider === "github" ? place.thread : null,
      );
}

/** A thread's short name where its service has one, "KAN-9"; "" otherwise. */
function threadReferenceLabel(place: ExternalMessagePlace): string {
  return connectorHeaderLabel(place.threadReference ?? place.threadKey ?? "");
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

const GITLAB_THREAD = /^([!#]\d+)(?:#note_\d+)?$/;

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

/**
 * The merge request or issue a thread in GitLab is, "!42" or "#7", also from a
 * comment on it. `null` elsewhere: other services' ids say nothing to a person.
 */
export function threadNumber(
  provider: string,
  thread: string | null,
): string | null {
  return provider === "gitlab"
    ? (GITLAB_THREAD.exec(thread ?? "")?.[1] ?? null)
    : null;
}

/** What a message's row says after the writer's name, in its order. */
export interface ExternalHead {
  readonly place: string;
  readonly isReference: boolean;
  /** Beside the place: one project has many. */
  readonly number: string | null;
  /** The service's line about the writer. */
  readonly detail: string;
}

function afterDot(part: string): string {
  return part.length === 0 ? "" : ` · ${part}`;
}

export function externalHead({ sender, place }: ExternalMessage): ExternalHead {
  const reference = place === undefined ? "" : threadReferenceLabel(place);
  const name =
    place === undefined
      ? ""
      : reference || messagePlaceLabel(place, sender.provider);
  return {
    place: afterDot(name),
    isReference: reference.length > 0,
    number:
      place === undefined || reference.length > 0 || name.length === 0
        ? null
        : threadNumber(sender.provider, place.thread),
    detail: afterDot(writerDetail(sender)),
  };
}

/** The writer and the place, "Priya Shah · #eng", and the place's number. */
export function externalWriterAndPlace(
  external: ExternalMessage,
): Pick<ExternalHead, "number"> & { readonly label: string } {
  const { place, number } = externalHead(external);
  return { label: `${externalSenderName(external.sender)}${place}`, number };
}

/** The whole head of a message's row, as one text. */
export function externalHeadText(external: ExternalMessage): string {
  const { label, number } = externalWriterAndPlace(external);
  return `${label}${number === null ? "" : ` ${number}`}${externalHead(external).detail}`;
}

/** Whether a row is one quiet line: a note with no words of a person's under it. */
export function isExternalNoteLine(message: ChatMessage): boolean {
  const note = message.externalMessage?.note;
  return note !== undefined && note.kind !== "edited";
}

/**
 * Whether a note tells what became of a connection the bot hears a service
 * through. The bot says it, in a bubble of its own.
 */
export function isConnectionNote(message: ChatMessage): boolean {
  const kind = message.externalMessage?.note?.kind;
  return kind === "events_ended" || kind === "account_changed";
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
    case "events_ended":
      return { who: null, words: eventsEndedWords(external.sender, note) };
    case "account_changed":
      return { who: null, words: accountChangedWords(external.sender, note) };
    case "told":
      return { who: null, words: content };
    case "edited":
      return { who, words: `edited ${messageIn(place, provider)}` };
    case "deleted":
      return { who, words: `deleted ${messageIn(place, provider)}` };
    case "reaction":
      return {
        who,
        words: reactionWords(note, botName, inThread(place, provider)),
      };
    case "press": {
      const label = connectorHeaderLabel(note.label);
      const button = label.length === 0 ? "a button" : `“${label}”`;
      return { who, words: `pressed ${button}${inThread(place, provider)}` };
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
      return { who, words: `stopped the thread${inThread(place, provider)}` };
    case "level":
      return { who, words: levelWords(note, place, provider) };
  }
}

function reactionWords(
  note: Extract<ExternalMessageNote, { readonly kind: "reaction" }>,
  botName: string,
  where: string,
): string {
  const post = `${botName}’s post${where}`;
  return note.removed
    ? `removed ${note.emoji} from ${post}`
    : `reacted ${note.emoji} to ${post}`;
}

function eventsEndedWords(
  sender: ExternalMessage["sender"],
  { reason }: Extract<ExternalMessageNote, { readonly kind: "events_ended" }>,
): string {
  const service = connectorHeaderLabel(connectorProviderLabel(sender.provider));
  switch (reason) {
    case "access_ended":
      return `I can’t see new incidents until someone reconnects ${service}.`;
    case "webhook_off":
      return `Someone switched off Traycer’s webhook in ${service}, so I can’t see new incidents.`;
    case "webhook_deleted":
      return `Someone deleted Traycer’s webhook in ${service}, so I can’t see new incidents.`;
    case "disconnected":
      return `${externalSenderOwnName(sender) ?? "Someone"} disconnected ${service}, so I can’t see new incidents.`;
  }
}

/** The service names an account when it connects, and can have failed to. */
function accountChangedWords(
  sender: ExternalMessage["sender"],
  note: Extract<ExternalMessageNote, { readonly kind: "account_changed" }>,
): string {
  const service = connectorHeaderLabel(connectorProviderLabel(sender.provider));
  const [from, to] = [note.from, note.to].map(connectorHeaderLabel);
  const now = `${service} is now connected to ${to || "another account"}.`;
  return from.length === 0 ? now : `${now} I was watching ${from}.`;
}

function levelWords(
  note: Extract<ExternalMessageNote, { readonly kind: "level" }>,
  place: ExternalMessagePlace | undefined,
  provider: string,
): string {
  const heard = heardPlace(place, provider);
  return note.level === null
    ? `set ${heard} back to the default`
    : `set ${heard} to ${levelLabel(provider, { thread: place?.thread ?? null }, note.level)}`;
}

/** " in #eng", or nothing where the message names no place. */
function inPlace(place: HeardPlace | undefined, provider: string): string {
  if (place === undefined) return "";
  if (place.kind === "direct")
    return ` in a ${listeningWords(provider).direct}`;
  return ` in ${placeName(messagePlaceLabel(place, provider), place.kind)}`;
}

/**
 * Where a line about one message or thread says it was: the thread's short name,
 * " in KAN-12", where its service has one, else the place.
 */
function inThread(
  place: ExternalMessagePlace | undefined,
  provider: string,
): string {
  const reference = place === undefined ? "" : threadReferenceLabel(place);
  return reference.length > 0 ? ` in ${reference}` : inPlace(place, provider);
}

function messageIn(
  place: ExternalMessagePlace | undefined,
  provider: string,
): string {
  return place?.kind === "direct"
    ? listeningWords(provider).directMessage
    : `a message${inThread(place, provider)}`;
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
    return provider !== "github" || conversationNumber(place.thread) === null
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
