/** How long an answer that was on its way as a document went may still take. */
const LATE_ANSWER_MS = 50;
/** How long a document is asked whose frame waits for the next one. */
const SILENT_DOCUMENT_MS = 1_000;

/** How many answers tell how slow the page is. */
const RECENT_ANSWERS = 10;
/** The longest a slow page is given before it is asked. */
const LONGEST_PATIENCE_MS = 1_000;

/** The page's own document, or one embedded in it. */
type GoneDocument = "page" | "embedded";

/** A document that was asked whether it is through with its input. */
export interface AskedDocument {
  /** Settles once it answered or went. Never rejects. */
  readonly answered: Promise<void>;
  /**
   * Whether its frame, or one around it, waits for its next document. Chromium
   * holds back the question until that comes.
   */
  readonly nextAwaited: () => boolean;
}

type DocumentWent = (which: GoneDocument) => void;

/** A question to every document, and the commands that wait on its answers. */
interface Question {
  readonly at: number;
  readonly askers: Set<DocumentWent>;
  readonly over: Promise<void>;
}

/**
 * Tells an input command Chromium never answers from one it answers late. It
 * may never answer one that was on its way to a document that goes, or was sent
 * a moment after.
 */
export class InputAnswers {
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => () => void;
  private readonly askDocuments: () => readonly AskedDocument[];
  /** When a document of each kind last went. */
  private readonly lastGone = new Map<GoneDocument, number>();
  /** The commands without an answer, each told when a document goes. */
  private readonly unanswered = new Set<DocumentWent>();
  /** How long each of the page's last answers took. */
  private tookMs: readonly number[] = [];
  /** The last question to the documents, which later commands join. */
  private question: Question | null = null;

  constructor(deps: {
    readonly now: () => number;
    readonly setTimer: (fn: () => void, ms: number) => () => void;
    /** Asks every document the page has now, embedded ones too. */
    readonly askDocuments: () => readonly AskedDocument[];
  }) {
    this.now = deps.now;
    this.setTimer = deps.setTimer;
    this.askDocuments = deps.askDocuments;
  }

  /** A new document took a document's place, or its frame was taken away. */
  documentWent(which: GoneDocument): void {
    this.lastGone.set(which, this.now());
    if (which === "page") this.tookMs = [];
    for (const went of this.unanswered) went(which);
  }

  /**
   * Settles as `command`, sent just now, does, or once it is lost. What still
   * waits soon after the page's own document went is. An embedded one leaves
   * the rest of the page as it was, documents too busy to answer yet among it,
   * so then every document has to be through with its input first.
   */
  async settled(command: Promise<unknown>): Promise<void> {
    const sentAt = this.now();
    const answered = (): void => {
      this.tookMs = [...this.tookMs, this.now() - sentAt].slice(
        -RECENT_ANSWERS,
      );
    };
    void command.then(answered, answered);
    const lost = Promise.withResolvers<void>();
    const timers = new Map<GoneDocument, () => void>();
    const went: DocumentWent = (which) => {
      if (timers.has(which)) return;
      const wentAt = this.now();
      const cancel = this.setTimer(
        () => {
          if (which === "page") lost.resolve();
          else void this.documentsAreThrough(wentAt, went).then(lost.resolve);
        },
        which === "page" ? LATE_ANSWER_MS : this.patienceMs(),
      );
      timers.set(which, cancel);
    };
    this.unanswered.add(went);
    for (const [which, at] of this.lastGone)
      if (this.now() - at < LATE_ANSWER_MS) went(which);
    try {
      await Promise.race([command, lost.promise]);
    } finally {
      this.unanswered.delete(went);
      for (const cancel of timers.values()) cancel();
    }
  }

  /**
   * How long a command may take before the documents are asked. The question
   * takes a busy page's time from its input, so a page that was slow just now
   * is given twice as long as it took. One that has answered nothing yet may
   * still be loading, and is given the longest.
   */
  private patienceMs(): number {
    if (this.tookMs.length === 0) return LONGEST_PATIENCE_MS;
    return Math.min(
      LONGEST_PATIENCE_MS,
      Math.max(LATE_ANSWER_MS, 2 * Math.max(...this.tookMs)),
    );
  }

  /** Settles once a question asked after `since` is over. */
  private documentsAreThrough(
    since: number,
    asker: DocumentWent,
  ): Promise<void> {
    if (this.question !== null && this.question.at > since) {
      this.question.askers.add(asker);
      return this.question.over;
    }
    const at = this.now();
    const askers = new Set([asker]);
    const over = this.documentsAnswerThrice(at, askers);
    this.question = { at, askers, over };
    return over;
  }

  /**
   * Chromium holds a wheel step or a move for the next frame it draws, and the
   * time after the first round is for that frame. A busy document can answer
   * the second in the same gap as it takes the input. The third is for that
   * input's own answer.
   */
  private async documentsAnswerThrice(
    askedAt: number,
    askers: ReadonlySet<DocumentWent>,
  ): Promise<void> {
    await this.documentsAnswer(askedAt);
    for (let round = 2; round <= 3; round += 1) {
      await this.lateAnswerTime();
      if (![...askers].some((asker) => this.unanswered.has(asker))) {
        // Asking on would only take the page's time from its input.
        if (this.question?.askers === askers) this.question = null;
        return;
      }
      await this.documentsAnswer(askedAt);
    }
  }

  private lateAnswerTime(): Promise<void> {
    return new Promise((resolve) => {
      this.setTimer(resolve, LATE_ANSWER_MS);
    });
  }

  private async documentsAnswer(askedAt: number): Promise<void> {
    await Promise.all(
      this.askDocuments().map((asked) => this.isThrough(asked, askedAt)),
    );
  }

  /** A busy document is waited for, one that can't answer only so long. */
  private async isThrough(
    asked: AskedDocument,
    askedAt: number,
  ): Promise<void> {
    const silent = Promise.withResolvers<void>();
    const look = (): void => {
      if (asked.nextAwaited()) silent.resolve();
      else cancel = this.setTimer(look, SILENT_DOCUMENT_MS);
    };
    let cancel = this.setTimer(
      look,
      Math.max(0, askedAt + SILENT_DOCUMENT_MS - this.now()),
    );
    await Promise.race([asked.answered, silent.promise]);
    cancel();
  }
}
