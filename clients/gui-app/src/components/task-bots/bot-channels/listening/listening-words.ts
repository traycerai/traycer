import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import { connectorProviderLabel } from "@traycer/protocol/environment/connector-provider-labels";

/** How the app speaks of one chat service: its places, and what a bot hears there. */
export interface ListeningWords {
  /** Heads the panel of the places. */
  readonly title: string;
  readonly levels: Readonly<Record<ListeningLevel, string>>;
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
  /** The thread of the bot's that gets what a thread there brings. */
  readonly receiverThread: string;
}

const COMMON: Omit<ListeningWords, "title"> = {
  levels: {
    everything: "Everything",
    replies: "People’s replies",
    mentions: "Mentions",
  },
  unset: "Mentions, direct messages, threads it follows",
  places: "Channels",
  search: { placeholder: "Search", label: "Search channels and threads" },
  direct: "direct message",
  directMessage: "a direct message",
  givenTo: "→",
  threadOf: null,
  receiverThread: "A Traycer thread",
};

const TELEGRAM: ListeningWords = {
  title: "Telegram",
  levels: {
    everything: "All messages",
    replies: "Every reply",
    mentions: "Mentions only",
  },
  unset: "Mentions, direct messages, replies",
  places: "Groups",
  search: { placeholder: "Search groups", label: "Search groups" },
  direct: "private chat",
  directMessage: "a message in a private chat",
  givenTo: "›",
  threadOf: "›",
  receiverThread: "Its own thread",
};

/** Jira's boards title the panel by the service. */
const JIRA: ListeningWords = {
  ...COMMON,
  title: "Jira",
  receiverThread: "Its own thread",
};

export function listeningWords(provider: string): ListeningWords {
  if (provider === "telegram") return TELEGRAM;
  if (provider === "jira") return JIRA;
  return {
    ...COMMON,
    title: `Listening in ${connectorProviderLabel(provider)}`,
  };
}
