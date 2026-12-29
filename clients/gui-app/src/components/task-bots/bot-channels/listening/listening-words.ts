import type { PlaceLevel } from "@traycer/protocol/environment/connector-places";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

type LevelNames = Readonly<Record<Exclude<PlaceLevel, "off">, string>>;

/** How the app speaks of one chat service: its places, and what a bot hears there. */
export interface ListeningWords {
  /** Heads the panel of the places. */
  readonly title: string;
  /** A place's levels. */
  readonly levels: LevelNames;
  readonly threadLevels: LevelNames;
  /** What the bot hears where nobody set a level. */
  readonly unset: string;
  readonly places: string;
  readonly search: { readonly placeholder: string; readonly label: string };
  /** A conversation with one person. */
  readonly direct: string;
  /** One message of it. */
  readonly directMessage: string;
  /** Between a place and the chat it was given to. */
  readonly givenTo: string;
  /**
   * Between a place and a thread of it, where threads have names. Null where a
   * thread is known by the words that began it.
   */
  readonly threadOf: string | null;
  /** A thread's title is its first message, so it is quoted. */
  readonly quotesThreads: boolean;
  /** A thread the service gave no title. */
  readonly unnamedThread: string;
  /** The thread of the bot's that gets what a thread there brings. */
  readonly receiverThread: string;
  /**
   * What a row says after its receiver. `posts`: where a thread is, else what
   * came in, with who set the level on a line of its own. `setter`: who set the
   * level, as one line has no room for a count as well. `today`: what came in.
   */
  readonly beside: "posts" | "setter" | "today";
  /** The last row names the bot, as the rows over it name their receivers. */
  readonly unsetNamesBot: boolean;
  /** Under the places: how many there are in all, and the way to them. */
  readonly countsAll: boolean;
}

const LEVELS: LevelNames = {
  everything: "Everything",
  replies: "People’s replies",
  mentions: "Mentions",
};

const COMMON: Omit<ListeningWords, "title"> = {
  levels: LEVELS,
  threadLevels: LEVELS,
  unset: "Mentions, direct messages, threads it follows",
  places: "Channels",
  search: { placeholder: "Search", label: "Search channels and threads" },
  direct: "direct message",
  directMessage: "a direct message",
  givenTo: "→",
  threadOf: null,
  quotesThreads: true,
  unnamedThread: "a thread",
  receiverThread: "A Traycer thread",
  beside: "posts",
  unsetNamesBot: false,
  countsAll: true,
};

const TELEGRAM_LEVELS: LevelNames = {
  everything: "All messages",
  replies: "Every reply",
  mentions: "Mentions only",
};

const TELEGRAM: ListeningWords = {
  ...COMMON,
  title: "Telegram",
  levels: TELEGRAM_LEVELS,
  threadLevels: TELEGRAM_LEVELS,
  unset: "Mentions, direct messages, replies",
  places: "Groups",
  search: { placeholder: "Search groups", label: "Search groups" },
  direct: "private chat",
  directMessage: "a message in a private chat",
  givenTo: "›",
  threadOf: "›",
  receiverThread: "Its own thread",
  beside: "setter",
};

const LINEAR: ListeningWords = {
  ...COMMON,
  title: "Linear",
  levels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions and replies",
  },
  threadLevels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions only",
  },
  unset: "Mentions and replies",
  quotesThreads: false,
  unnamedThread: "an issue",
  receiverThread: "Its own thread",
  beside: "today",
  unsetNamesBot: true,
  countsAll: false,
};

/** Jira's boards title the panel by the service. */
const JIRA: ListeningWords = {
  ...COMMON,
  title: "Jira",
  quotesThreads: false,
  receiverThread: "Its own thread",
};

export function listeningWords(provider: string): ListeningWords {
  switch (provider) {
    case "telegram":
      return TELEGRAM;
    case "jira":
      return JIRA;
    case "linear":
      return LINEAR;
    default:
      return {
        ...COMMON,
        title: `Listening in ${connectorProviderLabel(provider)}`,
      };
  }
}

/** A place's or a thread's level, as its service says it. */
export function levelLabel(
  provider: string,
  at: { readonly thread: string | null },
  level: PlaceLevel,
): string {
  if (level === "off") return "Off";
  const { levels, threadLevels } = listeningWords(provider);
  return (at.thread === null ? levels : threadLevels)[level];
}
