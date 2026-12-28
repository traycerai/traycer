/**
 * Keeps one feed's held stretch where the asked position needs it: it sends the
 * reads, takes in what they and the live feed bring, and opens a second stretch
 * for a position that the first does not reach.
 *
 * Whose computer reads is decided elsewhere. This is given one turn after
 * another, and what it holds outlives them.
 */
import type { HostCommunicationGraphCloudFeedCursor } from "@traycer/protocol/host/epic/communication-graph";
import {
  HeldCardDemand,
  openStretch,
  placeOfStretchRow,
  stretchReads,
  stretchState,
  tookStretchPage,
  withChatKnowledgeChanged,
  withChatsRetry,
  withDeletedBelow,
  withLiveRows,
  withPage,
  withReadCancelled,
  withReadFailed,
  withReadStarted,
  withRetry,
  type HeldStretch,
  type StretchEdge,
  type StretchPlace,
  type StretchRead,
  type StretchRow,
  type StretchSide,
  type StretchState,
  type StretchTarget,
  type StretchView,
} from "@/lib/comm-graph/held-stretch";
import type { StretchPageAnswer } from "@/lib/comm-graph/held-stretch-page";

/** A position to hold the messages of. */
export type StretchPosition =
  | { readonly kind: "live" }
  /** The task's first message, whose place is not known until it is held. */
  | { readonly kind: "first" }
  | { readonly kind: "at"; readonly place: StretchPlace };

/** What the reader is given for as long as one computer's turn lasts. */
export interface StretchReaderTurn {
  readonly read: (
    read: StretchRead,
    signal: AbortSignal,
  ) => Promise<StretchPageAnswer>;
  /** Asks for the live feed from `liveCursor` on, in place of an earlier one. */
  readonly follow: () => void;
  /** This turn contributed a page to the reader's history or cards. */
  readonly onPageAccepted: () => void;
  /**
   * A page that is needed did not come, or could not be used. Told once: the
   * turn reads nothing more after it, unless too much comes in to be held and
   * the position is opened anew.
   */
  readonly onReadFailed: (error: unknown) => void;
}

interface StretchReaderNeeds {
  /** Messages to hold before and after a position, whose own may be missing. */
  readonly behind: number;
  readonly ahead: number;
  readonly isKnownChat: (chatId: string) => boolean;
}

/** A stretch, and the position it is held for. */
interface Holding {
  readonly cards: HeldCardDemand;
  stretch: HeldStretch;
  position: StretchPosition;
  toward: StretchSide | null;
}

interface ReadOut {
  readonly holding: Holding;
  readonly read: StretchRead;
  readonly abort: AbortController;
  readonly requestedAt: HostCommunicationGraphCloudFeedCursor | null;
  readonly retriedStale: boolean;
}

const BEFORE_EVERY_MESSAGE: StretchPlace = {
  capturedAt: 0,
  eventId: "00000000-0000-7000-8000-000000000000",
};

export class HeldStretchReader {
  private readonly needs: StretchReaderNeeds;
  private readonly onChange: () => void;
  private turn: StretchReaderTurn | null = null;
  private held: Holding;
  /** Opened for a position `held` does not reach, and in its place once ready. */
  private coming: Holding | null = null;
  private readonly out = new Set<ReadOut>();
  /** The opening pages, whose earliest snapshot sets the live starting point. */
  private readonly first = new Map<ReadOut, StretchPageAnswer | null>();
  private cursor: HostCommunicationGraphCloudFeedCursor | null = null;
  /** The applied position, including rows the stream has passed without a frame. */
  private asOf: HostCommunicationGraphCloudFeedCursor | null = null;
  private deletedBelow = Number.NEGATIVE_INFINITY;
  /** Whether this turn's live feed goes on from `liveCursor`. */
  private following = false;
  /** Whether this turn could not read a page that is needed. */
  private failed = false;

  constructor(
    position: StretchPosition,
    needs: StretchReaderNeeds,
    onChange: () => void,
  ) {
    this.needs = needs;
    this.onChange = onChange;
    this.held = holdingFor(position, null, this.deletedBelow);
  }

  /** Where the live feed goes on from. `null` until the first pages are in. */
  get liveCursor(): HostCommunicationGraphCloudFeedCursor | null {
    return this.first.size > 0 ? null : this.cursor;
  }

  /**
   * How far the feed has come: it brings nothing from before that any more.
   * `null` until it is known where it goes on from.
   */
  get appliedThrough(): HostCommunicationGraphCloudFeedCursor | null {
    return this.asOf;
  }

  /** A required page in this turn failed. Starting over clears it. */
  get pageFailed(): boolean {
    return this.failed;
  }

  /** The stretch last settled on. */
  get stretch(): HeldStretch {
    return this.held.stretch;
  }

  /** Edges of the read in progress, even before a picture can be drawn. */
  get requestedEdges(): {
    older: StretchEdge["kind"];
    newer: StretchEdge["kind"];
  } {
    const { older, newer } = this.wanted().stretch;
    return { older: older.kind, newer: newer.kind };
  }

  /** Whether the messages of the asked position are held. */
  isReady(): boolean {
    const holding = this.wanted();
    return (
      this.reaches(holding, holding.position) &&
      this.stateOf(holding) === "ready"
    );
  }

  /** Makes the stretch of the asked position the one that `stretch` gives. */
  settle(): void {
    if (this.coming === null) return;
    this.cancelReads(this.held);
    this.held = this.coming;
    this.coming = null;
  }

  ask(position: StretchPosition, toward: StretchSide | null): void {
    const holding = this.holdings().find(
      (candidate) =>
        isSamePosition(candidate.position, position) ||
        this.reaches(candidate, position),
    );
    if (holding === undefined) {
      if (this.coming !== null) this.cancelReads(this.coming);
      // The old picture stays during a seek. Its outstanding reads give way
      // so each direction has at most one request, for the new position.
      this.cancelReads(this.held);
      this.coming = holdingFor(position, toward, this.deletedBelow);
    } else {
      holding.position = position;
      holding.toward = toward;
      if (holding === this.held && this.coming !== null) {
        this.cancelReads(this.coming);
        this.coming = null;
      }
    }
    this.readOn();
  }

  beginTurn(turn: StretchReaderTurn): () => void {
    this.endTurn();
    this.turn = turn;
    this.failed = false;
    for (const holding of this.holdings()) {
      holding.stretch = withRetry(holding.stretch);
    }
    this.readOn();
    return () => {
      if (this.turn === turn) this.endTurn();
    };
  }

  /** What is still out is not waited for, and the next turn asks again. */
  endTurn(): void {
    this.turn = null;
    this.following = false;
    for (const { abort, holding, read } of this.out) {
      abort.abort();
      holding.stretch = withReadFailed(holding.stretch, read);
    }
    this.out.clear();
    this.first.clear();
  }

  /** Rows of the live feed, which has come to `cursor` with them. */
  takeRows(
    rows: ReadonlyArray<StretchRow>,
    cursor: HostCommunicationGraphCloudFeedCursor | null,
  ): void {
    // A feed that another is about to take the place of has no say any more.
    if (!this.following) return;
    this.advanceCursor(cursor);
    if (rows.length === 0) return;
    for (const holding of this.holdings()) {
      holding.stretch = withLiveRows(
        // A new row can name a chat whose entry could not be read before.
        withChatsRetry(holding.stretch),
        rows,
        this.viewOf(holding),
      );
    }
    if (this.holdings().some(({ stretch }) => stretch.restart)) {
      this.startOver();
      return;
    }
    this.readOn();
  }

  /** The server has accounted for the snapshot's entire arrival version. */
  caughtUp(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
    headVersion: number,
  ): void {
    if (!this.following) return;
    this.advanceCursor(cursor);
    this.advanceAsOf({
      ingestVersion: headVersion,
      eventId: "ffffffff-ffff-7fff-bfff-ffffffffffff",
    });
  }

  private advanceCursor(
    cursor: HostCommunicationGraphCloudFeedCursor | null,
  ): void {
    if (cursor === null) return;
    if (this.cursor === null || isEarlier(this.cursor, cursor))
      this.cursor = cursor;
    this.advanceAsOf(cursor);
  }

  private advanceAsOf(cursor: HostCommunicationGraphCloudFeedCursor): void {
    if (this.asOf === null || isEarlier(this.asOf, cursor)) this.asOf = cursor;
  }

  refreshKnownChats(
    mayHaveChanged: ((chatId: string) => boolean) | null,
  ): void {
    for (const holding of this.holdings()) {
      holding.stretch = withChatKnowledgeChanged(
        holding.stretch,
        this.viewOf(holding),
        mayHaveChanged,
      );
    }
    this.readOn();
  }

  deleteBelow(version: number): boolean {
    if (version <= this.deletedBelow) return false;
    this.deletedBelow = version;
    for (const holding of this.holdings()) {
      holding.stretch = withDeletedBelow(holding.stretch, version);
    }
    this.readOn();
    return true;
  }

  /**
   * Lets everything go and opens the asked position anew, with a live feed from
   * there. What came in the meantime is too much to hold and is read by pages.
   */
  private startOver(): void {
    const { position, toward } = this.wanted();
    for (const holding of this.holdings()) this.cancelReads(holding);
    this.coming = null;
    this.cursor = null;
    this.asOf = null;
    this.following = false;
    this.failed = false;
    this.held = holdingFor(position, toward, this.deletedBelow);
    this.readOn();
  }

  private holdings(): ReadonlyArray<Holding> {
    return this.coming === null ? [this.held] : [this.held, this.coming];
  }

  /** The one that is held for the asked position. */
  private wanted(): Holding {
    return this.coming ?? this.held;
  }

  private cancelReads(holding: Holding): void {
    for (const out of this.out) {
      if (out.holding !== holding) continue;
      out.abort.abort();
      this.out.delete(out);
      this.first.delete(out);
      holding.stretch = withReadCancelled(holding.stretch, out.read);
    }
  }

  private viewOf({ position, toward, stretch, cards }: Holding): StretchView {
    const { ahead, behind, isKnownChat } = this.needs;
    const first = position.kind === "first" ? stretch.rows[0] : undefined;
    return {
      position:
        first === undefined ? placeOf(position) : placeOfStretchRow(first),
      toward,
      behind,
      ahead,
      isKnownChat,
      cards,
    };
  }

  private stateOf(holding: Holding): StretchState {
    return stretchState(holding.stretch, this.viewOf(holding));
  }

  /** Whether a stretch goes on to `position` without a jump. */
  private reaches(holding: Holding, position: StretchPosition): boolean {
    const { newer, older } = holding.stretch;
    switch (position.kind) {
      case "live":
        return newer.kind === "end";
      case "first":
        return older.kind === "end";
      case "at":
        return (
          isPlaced(older) &&
          isPlaced(newer) &&
          this.stateOf({ ...holding, position }) !== "outside"
        );
    }
  }

  private joinLiveFeed(turn: StretchReaderTurn): void {
    if (this.following || this.liveCursor === null) return;
    this.following = true;
    turn.follow();
  }

  /** Joins the live feed as soon as that can be, and starts what is to be read. */
  private readOn(): void {
    const { turn } = this;
    if (turn === null) return;
    this.joinLiveFeed(turn);
    if (this.turn !== turn || this.failed) return;
    const holding = this.wanted();
    if (this.stateOf(holding) === "failed") {
      this.failRequiredRead(turn, null);
      return;
    }
    for (const read of stretchReads(holding.stretch, this.viewOf(holding))) {
      if (
        Array.from(this.out).some(
          (pending) => pending.read.direction === read.direction,
        )
      ) {
        continue;
      }
      this.startRead(holding, read, turn, false);
    }
  }

  private startRead(
    holding: Holding,
    read: StretchRead,
    turn: StretchReaderTurn,
    retriedStale: boolean,
  ): void {
    holding.stretch = withReadStarted(holding.stretch, read);
    const out: ReadOut = {
      holding,
      read,
      abort: new AbortController(),
      requestedAt: this.asOf,
      retriedStale,
    };
    this.out.add(out);
    if (this.cursor === null) this.first.set(out, null);
    turn.read(read, out.abort.signal).then(
      (answer) => this.takePage(out, answer),
      (error: unknown) => this.takeFailure(out, error),
    );
  }

  private takePage(out: ReadOut, answer: StretchPageAnswer): void {
    if (!this.out.has(out)) return;
    const { requestedAt, holding, read, retriedStale } = out;
    if (requestedAt !== null && isEarlier(answer.resumeCursor, requestedAt)) {
      const { turn } = this;
      if (retriedStale || turn === null || this.failed) {
        this.takeFailure(
          out,
          new Error("Graph page predates the applied feed"),
        );
        return;
      }
      this.out.delete(out);
      holding.stretch = withReadCancelled(holding.stretch, read);
      this.startRead(holding, read, turn, true);
      return;
    }
    if (this.first.has(out)) {
      this.first.set(out, answer);
      if (!this.takeOpeningPages()) return;
    } else {
      this.acceptPage(out, answer);
    }
    this.readOn();
    this.onChange();
  }

  /** Neither side of an opening can choose the arrival position by itself. */
  private takeOpeningPages(): boolean {
    const opening = [...this.first].flatMap(([out, answer]) =>
      answer === null ? [] : [{ out, answer }],
    );
    if (opening.length === 0 || opening.length !== this.first.size)
      return false;
    this.first.clear();
    opening.sort(({ answer: a }, { answer: b }) => {
      if (isEarlier(a.resumeCursor, b.resumeCursor)) return -1;
      return isEarlier(b.resumeCursor, a.resumeCursor) ? 1 : 0;
    });
    for (const { out, answer } of opening) this.acceptPage(out, answer);
    return true;
  }

  private acceptPage(
    out: ReadOut,
    { page, resumeCursor }: StretchPageAnswer,
  ): void {
    this.out.delete(out);
    const { holding, read } = out;
    const before = holding.stretch;
    const through = this.asOf ?? resumeCursor;
    const rows = page.rows.filter((row) => !isEarlier(through, row));
    holding.stretch = withPage(
      before,
      read,
      { ...page, rows },
      this.viewOf(holding),
    );
    if (!tookStretchPage(before, holding.stretch, read)) return;
    this.turn?.onPageAccepted();
    if (this.cursor === null) this.advanceCursor(resumeCursor);
  }

  private takeFailure(out: ReadOut, error: unknown): void {
    if (!this.out.delete(out)) return;
    this.first.delete(out);
    const { holding, read } = out;
    holding.stretch = withReadFailed(holding.stretch, read);
    const { turn } = this;
    if (turn === null) return;
    // An opening with a required failure cannot publish the other direction
    // by itself. Cancel it even if its answer is already waiting here.
    if (this.cursor === null && this.stateOf(this.wanted()) === "failed") {
      this.failRequiredRead(turn, error);
      return;
    }
    if (this.takeOpeningPages()) this.onChange();
    this.joinLiveFeed(turn);
    if (this.turn !== turn) return;
    // Read ahead or for a chat's entry, and the picture still stands.
    if (!this.failed && this.stateOf(this.wanted()) === "failed") {
      this.failRequiredRead(turn, error);
      return;
    }
    this.readOn();
  }

  private failRequiredRead(turn: StretchReaderTurn, error: unknown): void {
    this.failed = true;
    if (this.cursor === null) this.endTurn();
    turn.onReadFailed(error);
  }
}

function holdingFor(
  position: StretchPosition,
  toward: StretchSide | null,
  deletedBelow: number,
): Holding {
  return {
    stretch: withDeletedBelow(openStretch(targetOf(position)), deletedBelow),
    cards: new HeldCardDemand(),
    position,
    toward,
  };
}

function targetOf(position: StretchPosition): StretchTarget {
  switch (position.kind) {
    case "live":
      return { kind: "head" };
    case "first":
      return { kind: "first" };
    case "at":
      return { kind: "around", place: position.place };
  }
}

function placeOf(position: StretchPosition): StretchPlace | null {
  switch (position.kind) {
    case "live":
      return null;
    case "first":
      return BEFORE_EVERY_MESSAGE;
    case "at":
      return position.place;
  }
}

/** Whether an edge says where it is. One that nothing was read from does not. */
function isPlaced(edge: StretchEdge): boolean {
  return edge.kind === "end" || edge.from !== null;
}

function isSamePosition(a: StretchPosition, b: StretchPosition): boolean {
  if (a.kind !== "at" || b.kind !== "at") return a.kind === b.kind;
  return (
    a.place.capturedAt === b.place.capturedAt &&
    a.place.eventId === b.place.eventId
  );
}

function isEarlier(
  a: HostCommunicationGraphCloudFeedCursor,
  b: HostCommunicationGraphCloudFeedCursor,
): boolean {
  if (a.ingestVersion !== b.ingestVersion) {
    return a.ingestVersion < b.ingestVersion;
  }
  return a.eventId < b.eventId;
}
