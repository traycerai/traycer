import type { ConnectorPlaceRow } from "@traycer/protocol/environment/connector-places";
import { postsIn24h } from "@/components/chat/external-sender-label";
import type { PlacesProvider } from "@/hooks/bot-connectors/use-bot-places";
import {
  CHANNEL_LEVELS,
  LINEAR_LEVELS,
  type ServiceLevels,
} from "./listening-levels";
import { threadPlace } from "./listening-names";

/** How one service's list of what a bot hears speaks. */
export interface ListeningWords extends ServiceLevels {
  /** The panel's own title. Null: "Listening in <service>". */
  readonly title: string | null;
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

function counted({ posts }: ConnectorPlaceRow): string | null {
  return posts === null
    ? null
    : `${posts.count.toLocaleString()}${posts.more ? "+" : ""}`;
}

const CHANNEL_WORDS: ListeningWords = {
  title: null,
  ...CHANNEL_LEVELS,
  quotesThreads: true,
  unnamedThread: "a thread",
  traycerThread: "A Traycer thread",
  besideReceiver: (row) => {
    const inPlace = threadPlace(row);
    if (inPlace !== null) return `in ${inPlace}`;
    return row.posts === null ? null : postsIn24h(row.posts);
  },
  namesSetter: true,
  elsewhere: "Mentions, direct messages, threads it follows",
  elsewhereNamesBot: false,
  countsAll: true,
};

const LINEAR_WORDS: ListeningWords = {
  title: "Linear",
  ...LINEAR_LEVELS,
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
