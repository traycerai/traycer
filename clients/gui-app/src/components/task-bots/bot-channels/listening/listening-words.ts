import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import type { ListeningLevel } from "@traycer/protocol/persistence/epic/outside-conversation";
import type { PlacesProvider } from "@/hooks/bot-connectors/use-bot-places";
import { threadPlace } from "./listening-names";

type LevelLabels = Readonly<Record<ListeningLevel, string>>;

/** How one service's list of what a bot hears speaks. */
export interface ListeningWords {
  /** The panel's own title. Null: "Listening in <service>". */
  readonly title: string | null;
  readonly placeLevels: LevelLabels;
  readonly threadLevels: LevelLabels;
  /** A thread's title is its first message, so it is quoted. */
  readonly quotesThreads: boolean;
  /** A thread the service gave no title. */
  readonly unnamedThread: string;
  /** The receiver of a thread that has a Traycer thread of its own. */
  readonly traycerThread: string;
  /** What a row shows after its receiver. */
  readonly besideReceiver: (row: ConnectorPlaceRow) => string | null;
  /** A row says who set its level. */
  readonly namesSetter: boolean;
  /** What the bot hears wherever nobody set a level. */
  readonly elsewhere: string;
  /** The last row names the bot, as the rows over it name their receivers. */
  readonly elsewhereNamesBot: boolean;
  /** Under the places: how many there are in all, and the way to them. */
  readonly countsAll: boolean;
}

const CHANNEL_LEVELS: LevelLabels = {
  everything: "Everything",
  replies: "People’s replies",
  mentions: "Mentions",
};

function counted({ posts }: ConnectorPlaceRow): string | null {
  return posts === null
    ? null
    : `${posts.count.toLocaleString()}${posts.more ? "+" : ""}`;
}

const CHANNEL_WORDS: ListeningWords = {
  title: null,
  placeLevels: CHANNEL_LEVELS,
  threadLevels: CHANNEL_LEVELS,
  quotesThreads: true,
  unnamedThread: "a thread",
  traycerThread: "A Traycer thread",
  besideReceiver: (row) => {
    const inPlace = threadPlace(row);
    if (inPlace !== null) return `in ${inPlace}`;
    const posts = counted(row);
    if (posts === null) return null;
    return `${posts} ${posts === "1" ? "post" : "posts"} in 24 h`;
  },
  namesSetter: true,
  elsewhere: "Mentions, direct messages, threads it follows",
  elsewhereNamesBot: false,
  countsAll: true,
};

const LINEAR_WORDS: ListeningWords = {
  title: "Linear",
  placeLevels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions and replies",
  },
  threadLevels: {
    everything: "All comments",
    replies: "Every reply",
    mentions: "Mentions only",
  },
  quotesThreads: false,
  unnamedThread: "an issue",
  traycerThread: "Its own thread",
  besideReceiver: (row) => {
    const posts = counted(row);
    return posts === null ? null : `${posts} today`;
  },
  namesSetter: false,
  elsewhere: "Mentions and replies",
  elsewhereNamesBot: true,
  countsAll: false,
};

export function listeningWords(provider: PlacesProvider): ListeningWords {
  return provider === "linear" ? LINEAR_WORDS : CHANNEL_WORDS;
}

/** A place's or a thread's level, as its service says it. */
export function levelLabel(
  words: ListeningWords,
  row: Pick<ConnectorPlaceRow, "thread">,
  level: ListeningLevel,
): string {
  return (row.thread === null ? words.placeLevels : words.threadLevels)[level];
}
