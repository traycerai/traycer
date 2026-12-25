import {
  CHAT_FIND_INDEX_MAX_PAGES,
  FULLY_LOADED_TRANSCRIPT,
  olderChatFindIndexHits,
  type ChatFindIndexHit,
  type ChatFindSearch,
  type ChatFindTranscriptPlacement,
} from "@/components/chat/chat-find-index";
import {
  CHAT_FIND_MAX_QUERY_CHARS,
  type ChatFindCorpus,
  type ChatFindResponse,
} from "@traycer/protocol/host/chat-find/schemas";
import type { WorkPlace } from "../segments/work/find";
import type { LoadedMatch } from "./item-text";
import { NOTHING_FOUND, type FindResult, type Toward } from "./store";

/** The shortest text the host is asked for. */
const MIN_HOST_QUERY = 2;
/** How long a read message may take to be drawn before find moves on. */
const DRAW_MS = 1500;

export interface FindSource {
  /** What the list draws that holds the text, oldest first. */
  loaded(search: ChatFindSearch): readonly LoadedMatch[];
  /** Where older messages sit. Null when the whole chat is loaded. */
  placement(): ChatFindTranscriptPlacement | null;
  readonly corpus: ChatFindCorpus;
  /** One page of older messages holding the text. Null when it cannot ask. */
  readonly page:
    | ((
        search: ChatFindSearch,
        cursor: string | null,
        signal: AbortSignal,
      ) => Promise<ChatFindResponse>)
    | null;
  show(key: string, place: WorkPlace | null): void;
  /** Loads a message and scrolls to it. False when the chat has lost it. */
  goTo(messageId: string): Promise<boolean>;
  publish(result: FindResult): void;
}

interface Stop {
  readonly id: string;
  /** The item to land on, or null while the message is not loaded. */
  readonly key: string | null;
  readonly place: WorkPlace | null;
  readonly records: readonly string[];
  readonly order: number;
}

const NO_SEARCH: ChatFindSearch = { query: "", matchCase: false };

/**
 * Finds a text in one open chat. What the list draws is searched here. The
 * computer names older messages that hold the text, and stepping onto one
 * loads it. A message that turns out not to show the text is passed over.
 */
export class Finder {
  private wanted = NO_SEARCH;
  private hits: readonly ChatFindIndexHit[] = [];
  private cursor: string | null = null;
  private pages = 0;
  private reading: AbortController | null = null;
  private readonly dropped = new Set<string>();
  /** Newest first. */
  private stops: readonly Stop[] = [];
  private current: string | null = null;
  /** The older message being opened. */
  private opening: {
    readonly messageId: string;
    readonly toward: Toward;
    drawn: ReturnType<typeof setTimeout> | null;
  } | null = null;
  /** A step that waits for the next page. */
  private waiting: Toward | null = null;

  constructor(private readonly source: FindSource) {}

  search(query: string, matchCase: boolean): void {
    if (query === this.wanted.query && matchCase === this.wanted.matchCase)
      return;
    this.reset();
    this.wanted = { query, matchCase };
    if (query.trim() === "") {
      this.source.publish(NOTHING_FOUND);
      return;
    }
    this.waiting = "older";
    this.readPage();
    this.refresh();
  }

  /** Call when the list draws something else. */
  refresh(): void {
    if (this.wanted.query.trim() === "") return;
    this.reread();
    const { opening } = this;
    if (opening?.drawn) this.landOn(opening.messageId, opening.toward);
    if (this.waiting !== null && this.opening === null) this.advance();
    this.publish();
  }

  step(toward: Toward): void {
    if (this.wanted.query.trim() === "") return;
    this.endOpening();
    this.waiting = toward;
    this.advance();
    this.publish();
  }

  close(): void {
    this.reset();
  }

  private reset(): void {
    this.wanted = NO_SEARCH;
    this.reading?.abort();
    this.reading = null;
    this.endOpening();
    this.dropped.clear();
    this.hits = [];
    this.cursor = null;
    this.pages = 0;
    this.stops = [];
    this.current = null;
    this.waiting = null;
  }

  private endOpening(): void {
    if (this.opening?.drawn) clearTimeout(this.opening.drawn);
    this.opening = null;
  }

  private get more(): boolean {
    return (
      this.reading !== null ||
      (this.cursor !== null && this.pages < CHAT_FIND_INDEX_MAX_PAGES)
    );
  }

  /** Takes the waiting step from the match on screen. */
  private advance(): void {
    const toward = this.waiting;
    if (toward === null) return;
    const from = this.stops.findIndex(({ id }) => id === this.current);
    this.moveTo(from < 0 ? 0 : from + (toward === "older" ? 1 : -1), toward);
  }

  /** Goes to that match, or first asks for the page it would be on. */
  private moveTo(index: number, toward: Toward): void {
    if (index >= this.stops.length && this.more) {
      this.waiting = toward;
      this.readPage();
      return;
    }
    this.waiting = null;
    const stop = this.stops.at(index % Math.max(this.stops.length, 1));
    if (stop !== undefined) this.go(stop, toward);
  }

  private go(stop: Stop, toward: Toward): void {
    this.current = stop.id;
    if (stop.key !== null) {
      this.source.show(stop.key, stop.place);
      return;
    }
    const [messageId] = stop.records;
    const opening: NonNullable<typeof this.opening> = {
      messageId,
      toward,
      drawn: null,
    };
    this.opening = opening;
    void this.source.goTo(messageId).then(
      (found) => {
        if (this.opening !== opening) return;
        if (!found) {
          this.drop(messageId, toward);
          return;
        }
        opening.drawn = setTimeout(() => this.drop(messageId, toward), DRAW_MS);
        this.refresh();
      },
      () => {
        if (this.opening !== opening) return;
        this.endOpening();
        this.publish();
      },
    );
  }

  /** Moves from the older message to the item that shows its text. */
  private landOn(messageId: string, toward: Toward): void {
    const shown = this.stops.filter(
      ({ key, records }) => key !== null && records.includes(messageId),
    );
    const stop = toward === "older" ? shown.at(0) : shown.at(-1);
    if (stop === undefined) return;
    this.endOpening();
    this.go(stop, toward);
  }

  /** Passes over a message that does not show the text after all. */
  private drop(messageId: string, toward: Toward): void {
    this.endOpening();
    const from = this.stops.findIndex(({ id }) => id === this.current);
    this.dropped.add(messageId);
    this.reread();
    this.current = this.stops.at(Math.max(from - 1, 0))?.id ?? null;
    this.moveTo(toward === "older" ? from : from - 1, toward);
    this.publish();
  }

  private readPage(): void {
    const { page } = this.source;
    const { wanted, cursor } = this;
    const { query } = wanted;
    if (
      this.reading !== null ||
      page === null ||
      this.source.placement() === null ||
      (this.pages > 0 && cursor === null) ||
      query.trim().length < MIN_HOST_QUERY ||
      query.length > CHAT_FIND_MAX_QUERY_CHARS
    )
      return;
    const reading = new AbortController();
    this.reading = reading;
    const settle = (answer: ChatFindResponse | null) => {
      if (this.reading !== reading) return;
      this.reading = null;
      this.pages += 1;
      this.cursor = answer?.nextCursor ?? null;
      if (answer !== null) this.hits = [...this.hits, ...answer.hits];
      this.refresh();
    };
    page(wanted, cursor, reading.signal).then(settle, () => settle(null));
  }

  /** Reads the matches again, staying on the message that is on screen. */
  private reread(): void {
    const on = this.stops.find(({ id }) => id === this.current);
    this.stops = this.read();
    if (on === undefined || this.stops.some(({ id }) => id === on.id)) return;
    this.current =
      this.stops.find(({ records }) =>
        records.some((record) => on.records.includes(record)),
      )?.id ?? null;
  }

  private read(): readonly Stop[] {
    const { wanted: search } = this;
    const loaded = this.source
      .loaded(search)
      .map(({ key, records, ordinal, place }): Stop => ({
        id: key,
        key,
        place,
        records,
        order: ordinal ?? Number.POSITIVE_INFINITY,
      }));
    const shown = new Set(loaded.flatMap(({ records }) => records));
    const older = olderChatFindIndexHits({
      answer: {
        kind: "ready",
        search,
        corpus: this.source.corpus,
        hits: this.hits,
        pages: this.pages,
        more: this.cursor !== null,
        loadingMore: this.reading !== null,
      },
      search,
      placement: this.source.placement() ?? FULLY_LOADED_TRANSCRIPT,
    })
      .filter(
        ({ messageId }) =>
          !shown.has(messageId) && !this.dropped.has(messageId),
      )
      .map(({ messageId, sortKey }): Stop => ({
        id: `older:${messageId}`,
        key: null,
        place: null,
        records: [messageId],
        order: sortKey,
      }));
    // Both lists are oldest first, and the sort keeps ties in that order.
    return [...older, ...loaded]
      .sort((left, right) =>
        left.order === right.order ? 0 : left.order - right.order,
      )
      .reverse();
  }

  private publish(): void {
    const at = this.stops.findIndex(({ id }) => id === this.current);
    this.source.publish({
      at: at < 0 ? null : at + 1,
      key: at < 0 ? null : this.stops[at].key,
      count: this.stops.length,
      more: this.more,
      searching:
        this.opening !== null ||
        (this.reading !== null &&
          (this.stops.length === 0 || this.waiting !== null)),
    });
  }
}
