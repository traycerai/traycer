import { assistantRowTurnKey } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import { isLinesOnly } from "@/components/courier/courier-lines";
import type { ChatMessage } from "@/stores/composer/chat-store";

type Rows = ReadonlyArray<ChatMessage>;

/** The chat's rows with how they got there, as `useChatAnnouncements` asks. */
export interface Watched {
  readonly messages: Rows;
  readonly baselineEpoch: number;
  readonly hydrationSequence: number;
}

/** Where the rows came from: a new connection, or a read of older ones. */
export interface Origin {
  readonly epoch: number;
  readonly hydration: number;
}

const writing = (row: ChatMessage) =>
  row.completedAt === null && row.showCompletionFooter !== false;

/** Whether nothing ended between two draws: at most a reply grew. */
function onlyGrew(before: Rows, after: Rows): boolean {
  return (
    before.length === after.length &&
    after.every((row, index) => {
      const old = before[index];
      return old === row || (old.id === row.id && writing(old) && writing(row));
    })
  );
}

interface Seen extends Origin {
  readonly messages: Rows;
  readonly reconnected: boolean;
  readonly hydrated: boolean;
}

/**
 * Keeps the same rows until one of them ends or their origin changes, so a
 * streaming reply is not read again for every word.
 */
export class ReplyWatch {
  private seen: Seen | null = null;
  private held: Watched = {
    messages: [],
    baselineEpoch: 0,
    hydrationSequence: 0,
  };

  read(messages: Rows, { epoch, hydration }: Origin): Watched {
    const { seen, held } = this;
    if (
      seen !== null &&
      seen.messages === messages &&
      seen.epoch === epoch &&
      seen.hydration === hydration
    )
      return held;
    const reconnected = seen !== null && seen.epoch !== epoch;
    const hydrated = seen !== null && seen.hydration !== hydration;
    this.seen = { messages, epoch, hydration, reconnected, hydrated };
    // The list draws rows a moment after the session has them, so an origin
    // that changed counts for the draw it is first seen with and the next one.
    // The first rows of a list that had none are what the chat opened with.
    const based =
      seen === null ||
      seen.messages.length === 0 ||
      reconnected ||
      seen.reconnected;
    const loaded = hydrated || seen?.hydrated === true;
    if (!based && !loaded && onlyGrew(held.messages, messages)) return held;
    this.held = {
      messages,
      baselineEpoch: held.baselineEpoch + (based ? 1 : 0),
      hydrationSequence: held.hydrationSequence + (loaded ? 1 : 0),
    };
    return this.held;
  }
}

/**
 * The rows without the turns that told the person nothing: those whose every
 * row is only lines naming the chats messaged or the documents changed.
 */
export function withoutSilentTurns(rows: Rows): Rows {
  const turnOf = ({ id }: ChatMessage) => assistantRowTurnKey(id) ?? id;
  const silent = (row: ChatMessage) =>
    row.role === "assistant" && isLinesOnly(row.segments);
  if (!rows.some(silent)) return rows;
  const replied = new Set(
    rows.filter((row) => row.role === "assistant" && !silent(row)).map(turnOf),
  );
  return rows.filter((row) => !silent(row) || replied.has(turnOf(row)));
}
