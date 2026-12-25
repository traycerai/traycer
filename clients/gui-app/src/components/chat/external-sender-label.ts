import type {
  ExternalMessageNote,
  ExternalMessagePlace,
  ListeningLevel,
  OutsidePlace,
  OutsidePostCount,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import type { ChatMessage } from "@/stores/composer/chat-store";
import { BOT_CONNECTION_COPY } from "@/components/task-bots/bot-connections-copy";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";

type SlackMessage = NonNullable<ChatMessage["slackMessage"]>;
type ExternalMessage = NonNullable<ChatMessage["externalMessage"]>;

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

/** What a bot can hear in a place, as the app names each level. */
export const LISTENING_LEVEL_LABEL: Readonly<Record<ListeningLevel, string>> = {
  mentions: "Mentions",
  replies: "People’s replies",
  everything: "Everything",
};

/** A place as a line beside its writer or a thread names it; "" where the service gave no name. */
export function outsidePlaceLabel(
  place: Pick<OutsidePlace, "kind" | "name">,
): string {
  return place.kind === "direct"
    ? "direct message"
    : connectorHeaderLabel(place.name);
}

/** The writer and the place, "Priya Shah · #eng". */
export function externalWriterAndPlace(external: ExternalMessage): string {
  const { sender, place } = external;
  return [
    externalSenderName(sender),
    place === undefined ? "" : outsidePlaceLabel(place),
  ]
    .filter((part) => part.length > 0)
    .join(" · ");
}

/** What follows the writer's name on a message's row: the place, then the service's line about the writer. */
export function externalHeadDetail(external: ExternalMessage): string {
  return [
    external.place === undefined ? "" : outsidePlaceLabel(external.place),
    connectorHeaderLabel(external.sender.detail ?? ""),
  ]
    .filter((part) => part.length > 0)
    .map((part) => ` · ${part}`)
    .join("");
}

/** The notes with a sentence of their own. `held` is drawn as the message its `content` is. */
export type DrawnExternalNote = Exclude<
  ExternalMessageNote,
  { readonly kind: "held" }
>;

/** What happened in a place, where a row is no message somebody wrote. */
export function drawnExternalNote(
  external: ExternalMessage,
): DrawnExternalNote | null {
  const { note } = external;
  return note === undefined || note.kind === "held" ? null : note;
}

/** Whether a row is one quiet line: a note with no words of a person's under it. */
export function isExternalNoteLine(message: ChatMessage): boolean {
  if (message.externalMessage === undefined) return false;
  const note = drawnExternalNote(message.externalMessage);
  return note !== null && note.kind !== "edited";
}

/** A note as its row says it: who did it, where a person did, and the words after their name. */
export interface ExternalNoteSentence {
  readonly who: string | null;
  readonly words: string;
}

/** `content` is the message's own text, the whole line of a `told` note. */
export function externalNoteSentence(
  external: ExternalMessage,
  note: DrawnExternalNote,
  botName: string,
  content: string,
): ExternalNoteSentence {
  const { place } = external;
  const who = externalSenderName(external.sender);
  switch (note.kind) {
    case "paused":
      return {
        who: null,
        words: `${connectorProviderLabel(external.sender.provider)} paused messages from ${courierClockLabel(note.from)} to ${courierClockLabel(note.to)}. Mentions in between may be missing.`,
      };
    case "given_back":
      return {
        who: null,
        words: `${heardPlace(place)} is ${botName}’s again`,
      };
    case "told":
      return { who: null, words: content };
    case "edited":
      return { who, words: `edited ${messageIn(place)}` };
    case "deleted":
      return { who, words: `deleted ${messageIn(place)}` };
    case "reaction":
      return {
        who,
        words: note.removed
          ? `removed ${note.emoji} from ${botName}’s post${inPlace(place)}`
          : `reacted ${note.emoji} to ${botName}’s post${inPlace(place)}`,
      };
    case "press":
      return {
        who,
        words: `pressed “${connectorHeaderLabel(note.label)}”${inPlace(place)}`,
      };
    case "added":
      return { who, words: `added ${botName} to ${heardPlace(place)}` };
    case "removed":
      return { who, words: `removed ${botName} from ${heardPlace(place)}` };
    case "stopped":
      return { who, words: `stopped the thread${inPlace(place)}` };
    case "level":
      return { who, words: levelWords(note, place) };
  }
}

function levelWords(
  note: Extract<ExternalMessageNote, { readonly kind: "level" }>,
  place: ExternalMessagePlace | undefined,
): string {
  return note.level === null
    ? `set ${heardPlace(place)} back to the default`
    : `set ${heardPlace(place)} to ${LISTENING_LEVEL_LABEL[note.level]}`;
}

/** " in #eng", or nothing for a place without a name. */
function inPlace(
  place: Pick<OutsidePlace, "kind" | "name"> | undefined,
): string {
  if (place === undefined) return "";
  if (place.kind === "direct") return " in a direct message";
  const name = outsidePlaceLabel(place);
  return name.length === 0 ? "" : ` in ${name}`;
}

function messageIn(place: ExternalMessagePlace | undefined): string {
  return place?.kind === "direct"
    ? "a direct message"
    : `a message${inPlace(place)}`;
}

/** What came in where a bot hears everything: "214 posts in 24 h". */
export function postsIn24h(posts: OutsidePostCount): string {
  const { count, more } = posts;
  if (count === 1 && !more) return "1 post in 24 h";
  return `${count.toLocaleString()}${more ? "+" : ""} posts in 24 h`;
}

/** The place a level is set for: the thread by its first message, else the channel. */
export function heardPlace(
  place:
    | Pick<ExternalMessagePlace, "kind" | "name" | "thread" | "threadTitle">
    | undefined,
): string {
  if (place === undefined) return "a place";
  if (place.thread !== null && place.threadTitle !== null) {
    return `“${connectorHeaderLabel(place.threadTitle)}”${inPlace(place)}`;
  }
  if (place.kind === "direct") return "direct messages";
  const name = outsidePlaceLabel(place);
  return name.length === 0 ? "a place" : name;
}
