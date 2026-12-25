import type { WebFrameMain } from "electron";
import {
  InputAnswers,
  type AskedDocument,
} from "@traycer/protocol/host/browser/input-answers";
import type { BrowserViewWebContents } from "../browser-view-port";

/** How often the tab's frames are looked at while an input has no answer. */
const LOOK_MS = 50;

/** Chromium's `net::ERR_ABORTED`: the load was cancelled, its document stays. */
const ERR_ABORTED = -3;

type InputWebContents = Pick<
  BrowserViewWebContents,
  "mainFrame" | "on" | "off"
>;

/**
 * Tells `InputAnswers` which of the tab's documents went. The debugger does not
 * hear of every one: an embedded page of another process can take one of its
 * own away, or end, without an event.
 */
export class UnansweredInput {
  private readonly webContents: InputWebContents;
  private answers = newAnswers(() => this.askDocuments());
  /** The tab's frames as of the last look. */
  private frames: readonly WebFrameMain[] = [];
  private unanswered = 0;
  /** One for each question a frame has not answered. */
  private readonly questions = new Set<() => void>();
  private nextLook: NodeJS.Timeout | null = null;

  /** Both events name the frame's kind fifth. */
  private readonly onNavigated = (...args: readonly unknown[]): void => {
    this.answers.documentWent(args[4] === true ? "page" : "embedded");
  };

  /** Told as an error page takes the document's place, and as a load is cancelled. */
  private readonly onLoadFailed = (...args: readonly unknown[]): void => {
    if (args[1] !== ERR_ABORTED) this.onNavigated(...args);
  };

  constructor(webContents: InputWebContents) {
    this.webContents = webContents;
    webContents.on("did-frame-navigate", this.onNavigated);
    webContents.on("did-fail-provisional-load", this.onLoadFailed);
  }

  dispose(): void {
    this.webContents.off("did-frame-navigate", this.onNavigated);
    this.webContents.off("did-fail-provisional-load", this.onLoadFailed);
    this.stopLooking();
  }

  /** The commands of the attachment that ended are answered. */
  reset(): void {
    this.answers = newAnswers(() => this.askDocuments());
  }

  /** Settles as the input `send` sends does, or once Chromium has lost it. */
  async settled(send: () => Promise<unknown>): Promise<unknown> {
    this.look();
    const { answers } = this;
    this.unanswered += 1;
    this.nextLook ??= setTimeout(this.lookAgain, LOOK_MS);
    try {
      await answers.settled(send());
      return {};
    } finally {
      this.unanswered -= 1;
      if (this.unanswered === 0) this.stopLooking();
    }
  }

  private stopLooking(): void {
    if (this.nextLook === null) return;
    clearTimeout(this.nextLook);
    this.nextLook = null;
  }

  private readonly lookAgain = (): void => {
    this.nextLook = setTimeout(this.lookAgain, LOOK_MS);
    this.look();
  };

  private look(): void {
    const isOneGone = this.frames.some((frame) => frame.isDestroyed());
    this.frames = this.framesNow();
    for (const endIfGone of this.questions) endIfGone();
    if (isOneGone) this.answers.documentWent("embedded");
  }

  /** Electron lists no frames of a tab that is gone, or whose page crashed. */
  private framesNow(): readonly WebFrameMain[] {
    try {
      return this.webContents.mainFrame?.framesInSubtree ?? [];
    } catch {
      return this.frames.filter((frame) => !frame.isDestroyed());
    }
  }

  private askDocuments(): readonly AskedDocument[] {
    return this.framesNow().map((frame) => {
      const document = documentOf(frame);
      const isGone = (): boolean => documentOf(frame) !== document;
      return { answered: this.ask(frame, isGone), nextAwaited: isGone };
    });
  }

  /** Electron never answers for a document that goes while it is asked. */
  private async ask(frame: WebFrameMain, isGone: () => boolean): Promise<void> {
    const gone = Promise.withResolvers<void>();
    const endIfGone = (): void => {
      if (isGone()) gone.resolve();
    };
    this.questions.add(endIfGone);
    try {
      await Promise.race([frame.executeJavaScript("0"), gone.promise]);
    } catch {
      // It is gone, or runs no scripts: either way it has no input left.
    } finally {
      this.questions.delete(endIfGone);
    }
  }
}

/** Names the document's host; null once the frame is gone. */
function documentOf(frame: WebFrameMain): string | null {
  try {
    return frame.frameToken;
  } catch {
    return null;
  }
}

function newAnswers(
  askDocuments: () => readonly AskedDocument[],
): InputAnswers {
  return new InputAnswers({
    now: () => performance.now(),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    askDocuments,
  });
}
