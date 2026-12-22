import { randomUUID } from "node:crypto";
import type { BrowserDialogAnsweredBy } from "@traycer/protocol/host/browser/contracts";
import { log } from "../../app/logger";

/**
 * Electron presents a page's `alert` and `confirm` from a private listener it
 * installs on every WebContents: `"-run-dialog"` receives
 * `(info, callback(success, userInput))` and shows a message box, and
 * `"-cancel-dialogs"` (emitted when Chromium cancels a page's dialogs, on
 * navigation or destruction) aborts the boxes it opened. The relay's crash
 * safety also rests on `"-ready-to-commit-navigation"`, emitted as a
 * navigation's commit goes to the page. Verified against the installed Electron by
 * `__tests__/native-dialog-relay-electron-shape.test.ts`; an Electron bump
 * that changes any of them fails that test.
 */
const RUN_DIALOG_EVENT = "-run-dialog";
const CANCEL_DIALOGS_EVENT = "-cancel-dialogs";
const NAVIGATION_STARTED_EVENT = "did-start-navigation";
/**
 * Electron's own, with `did-start-navigation`'s arguments: the navigation is
 * about to commit, and its commit waits for the page's open dialogs.
 */
const READY_TO_COMMIT_EVENT = "-ready-to-commit-navigation";
/** Ends of a main-frame commit's wait: committed, failed, stopped, crashed. */
const COMMITTED_EVENT = "did-navigate";
const PROVISIONAL_LOAD_FAILED_EVENT = "did-fail-provisional-load";
const STOPPED_LOADING_EVENT = "did-stop-loading";
const RENDERER_GONE_EVENT = "render-process-gone";

/** Electron's own is `async`, so what it returns may reject. */
type RunDialogListener = (...args: unknown[]) => unknown;

/** Listeners the relay adds to its source, by event. */
type ListenerTable = ReadonlyArray<readonly [string, RunDialogListener]>;

/** Gives the page its dialog's answer. */
type DialogAnswerer = (accepted: boolean, userInput: string) => void;

/** The emitter half of a WebContents the relay drives. */
export interface DialogEventSource {
  listeners(event: string): RunDialogListener[];
  on(event: string, listener: RunDialogListener): unknown;
  removeListener(event: string, listener: RunDialogListener): unknown;
  emit(event: string, ...args: unknown[]): boolean;
  isDestroyed(): boolean;
}

export function isDialogEventSource(value: object): value is DialogEventSource {
  return (
    "listeners" in value &&
    typeof value.listeners === "function" &&
    "on" in value &&
    typeof value.on === "function" &&
    "removeListener" in value &&
    typeof value.removeListener === "function" &&
    "emit" in value &&
    typeof value.emit === "function" &&
    "isDestroyed" in value &&
    typeof value.isDestroyed === "function"
  );
}

/** WebContents whose dialogs a relay presents, prompts included. */
const relayedSources = new WeakSet<object>();

/** Whether a page's `prompt()` in `sender` has a relay to show it. */
export function relaysPagePrompts(sender: object): boolean {
  return relayedSources.has(sender);
}

export type RelayedDialogType = "alert" | "confirm" | "prompt";

export interface RelayedDialog {
  readonly dialogId: string;
  readonly type: RelayedDialogType;
  readonly message: string;
  /** A prompt's default text; empty for the others. */
  readonly defaultPrompt: string;
  readonly url: string;
}

/** What a person answered; only a prompt's carries text. */
export interface DialogAnswer {
  readonly accepted: boolean;
  readonly userInput: string;
}

export interface NativeDialogRelayPort {
  /** A dialog opened; the host answers with its owner. */
  readonly opened: (dialog: RelayedDialog) => void;
  readonly closed: (
    dialogId: string,
    accepted: boolean,
    answeredBy: BrowserDialogAnsweredBy,
  ) => void;
  /** Shows the dialog on the desktop and resolves with the answer. */
  readonly present: (
    dialog: RelayedDialog,
    signal: AbortSignal,
  ) => Promise<DialogAnswer>;
  /** The dialog keeps guest input in the app, including a prompt handed to the desktop. */
  readonly inputHeldChanged: (held: boolean) => void;
}

/**
 * How long a dialog waits, undrawn, for the host to name its owner. Past it
 * the desktop presents it: a slow or gone host must not strand a page.
 */
export const DIALOG_OWNER_VERDICT_TIMEOUT_MS = 2_000;

/**
 * A dialog no box could be shown for tries again on its own, first after
 * this long and then twice as long each time up to the cap, until a box
 * shows, someone answers or the page cancels: nothing else may come along to
 * present it.
 */
export const DIALOG_PRESENT_RETRY_MS = 1_000;
export const DIALOG_PRESENT_RETRY_MAX_MS = 30_000;

/**
 * `desktop-held-prompt`: the desktop card takes the keyboard from the
 * remote dialog's catcher. Keep input there until the card is answered.
 *
 * `unpresented`: the desktop owns it, but no box is up - no presentation
 * could be shown yet. It stays open and presentable.
 */
type DialogStage =
  | "awaiting-owner"
  | "remote"
  | "desktop"
  | "desktop-held-prompt"
  | "unpresented";

interface HeldDialog {
  readonly dialog: RelayedDialog;
  /** Electron's own `info` for it, for handing it back to Electron's box. */
  readonly info: unknown;
  readonly answer: DialogAnswerer;
  stage: DialogStage;
  /** Failed presentations so far, which paces the next retry. */
  failures: number;
  /** The verdict timeout while awaiting an owner, else a pending retry. */
  timer: NodeJS.Timeout | null;
  presentation: AbortController | null;
}

/** An alert or confirm Electron's own box shows, the relay holding no id for it. */
interface PassedThroughDialog {
  readonly type: Exclude<RelayedDialogType, "prompt">;
  readonly info: unknown;
  readonly answer: DialogAnswerer;
  /**
   * Electron's listener settles once its box is gone, so the relay can tell
   * that a box it closed answered nothing and hold the dialog in its place.
   */
  endObserved: boolean;
}

/** A box Electron's own listener shows for the guest, from its start until it is gone. */
interface ElectronBox {
  /** The held dialog it presents as the desktop's fallback; null when passed through. */
  readonly held: HeldDialog | null;
  /** `-cancel-dialogs` aborted it: it is closing, and Electron drops its answer. */
  aborted: boolean;
}

/**
 * One guest's JS dialogs, in place of Electron's own `-run-dialog` listener.
 *
 * A page's dialog goes to whoever controls the tab. Engaged, while a remote
 * device may own their answer, a dialog is reported to the host and held
 * undrawn until the host names its owner. A remote owner answers through the
 * host; the desktop owner (by verdict, by timeout, or when the remote owner
 * goes) gets the desktop's own presentation, which is closed when a remote
 * answer lands first or a remote device takes control. Nothing is ever
 * auto-dismissed: when the desktop cannot show an alert or confirm,
 * Electron's own listener presents it instead, and a remote answer or owner
 * closes that box too. Disengaged, an open dialog moves to the desktop
 * presentation, and a later alert or confirm goes straight to Electron's
 * listener. A capture that starts reports every open dialog again: a held one
 * under its own id, and one Electron's box shows once the relay has closed
 * that box and holds it instead. Until then the page waits on a box the host
 * was not told of. Electron shows one box per guest at a time, from its start
 * until it is gone: while one shows or closes, a later dialog is held and
 * presented on the desktop instead.
 *
 * Electron's listener refuses every `prompt`, so a prompt is always presented
 * here, engaged or not, and one that cannot be shown yet is tried again.
 *
 * A main-frame navigation dismisses the open dialogs, as a browser does,
 * those Electron's own box shows included: when it starts, and again when it
 * is ready to commit, for one the old page opened meanwhile; one the old page
 * opens while the commit waits is dismissed as it opens. A dialog left open
 * with the commit waiting behind it aborts the whole process when a CDP
 * session leaves the page (Electron 42.11.12).
 *
 * Installing swaps only when exactly one built-in listener is present - the
 * shape verified for this Electron. Otherwise the guest keeps Electron's own
 * dialogs.
 */
export class NativeDialogRelay {
  private readonly source: DialogEventSource;
  private readonly port: NativeDialogRelayPort;
  private readonly pageUrl: () => string;
  private builtin: RunDialogListener | null = null;
  private engaged = false;
  private readonly held = new Map<string, HeldDialog>();
  /**
   * The alert or confirm handed to Electron's own listener while disengaged;
   * there is one at most, since it takes Electron's box slot.
   */
  private passedThrough: PassedThroughDialog | null = null;
  /**
   * Disposed with a passed-through dialog still open: the listeners that
   * end it when the old page's dialogs are gone, until its box ends.
   */
  private abandonFence: ListenerTable = [];
  /** The guest's one Electron box slot (see `presentWithElectron`). */
  private electronBox: ElectronBox | null = null;
  private inputHeld = false;
  /** This relay is closing Electron's box itself, not the page cancelling. */
  private closingElectronBox = false;
  /** Every open dialog is being dismissed: none waits to be shown. */
  private dismissingAll = false;
  /**
   * A main-frame commit went to the page and waits for it: a dialog the old
   * page opens now would hold it, so it is dismissed as it opens.
   */
  private commitWaiting = false;
  private readonly onRunDialog = (...args: unknown[]): void => {
    this.handleRunDialog(args);
  };
  private readonly onCancelDialogs = (): void => {
    if (this.electronBox !== null) this.electronBox.aborted = true;
    if (this.closingElectronBox) return;
    // Electron's boxes close unanswered too: the page waits for none of them.
    this.passedThrough = null;
    this.cancelAll();
  };
  private readonly onNavigationStarted = (...args: unknown[]): void => {
    if (leavesPage(args)) this.dismissForNavigation();
  };
  private readonly onReadyToCommit = (...args: unknown[]): void => {
    if (!leavesPage(args)) return;
    this.commitWaiting = true;
    this.dismissForNavigation();
  };
  private readonly onCommitWaitEnded = (): void => {
    this.commitWaiting = false;
  };
  private readonly onProvisionalLoadFailed = (...args: unknown[]): void => {
    const [, , , , isMainFrame] = args;
    if (isMainFrame === true) this.commitWaiting = false;
  };
  /** Every listener the relay adds besides its `-run-dialog` one. */
  private readonly pageListeners: ListenerTable = [
    [CANCEL_DIALOGS_EVENT, this.onCancelDialogs],
    [NAVIGATION_STARTED_EVENT, this.onNavigationStarted],
    [READY_TO_COMMIT_EVENT, this.onReadyToCommit],
    [COMMITTED_EVENT, this.onCommitWaitEnded],
    [PROVISIONAL_LOAD_FAILED_EVENT, this.onProvisionalLoadFailed],
    [STOPPED_LOADING_EVENT, this.onCommitWaitEnded],
    [RENDERER_GONE_EVENT, this.onCommitWaitEnded],
  ];

  constructor(
    source: DialogEventSource,
    port: NativeDialogRelayPort,
    pageUrl: () => string,
  ) {
    this.source = source;
    this.port = port;
    this.pageUrl = pageUrl;
  }

  get hasOpenDialog(): boolean {
    return (
      this.held.size !== 0 ||
      this.passedThrough !== null ||
      this.electronBox !== null
    );
  }

  get isEngaged(): boolean {
    return this.engaged;
  }

  /**
   * Engaged, false while the page waits on a dialog the host was never told
   * of: one Electron's own box shows, until the relay has closed that box and
   * holds the dialog. Every held dialog is reported while engaged.
   */
  get ownsOpenDialogs(): boolean {
    return this.passedThrough === null;
  }

  /** Answers whether the relay stands in for Electron's listener. */
  install(): boolean {
    if (this.builtin !== null) return true;
    if (this.source.isDestroyed()) return false;
    const listeners = this.source.listeners(RUN_DIALOG_EVENT);
    const [builtin] = listeners;
    if (builtin === undefined || listeners.length !== 1) {
      log.warn("[native-capture] dialog relay unavailable", {
        listeners: listeners.length,
      });
      return false;
    }
    this.builtin = builtin;
    this.source.removeListener(RUN_DIALOG_EVENT, builtin);
    this.source.on(RUN_DIALOG_EVENT, this.onRunDialog);
    this.listen(this.pageListeners);
    relayedSources.add(this.source);
    return true;
  }

  /**
   * Answers whether the host now names the owner of this guest's dialogs.
   * Every dialog already open is reported too, so that it can move to a
   * remote device that controls the tab: a held one under its own id, and
   * one Electron's box shows once that box is closed (`passedThroughEnded`).
   * A box whose end Electron would not report stays up and unreported. A
   * guest's box is parented, so Electron can close it; one that stayed up
   * anyway would drop the person's answer, and the relay would ask again.
   */
  engage(): boolean {
    if (this.engaged) return true;
    this.engaged = this.install();
    if (!this.engaged) return false;
    for (const held of Array.from(this.held.values())) {
      this.port.opened(held.dialog);
    }
    if (this.passedThrough?.endObserved === true) this.closeElectronBoxes();
    return true;
  }

  /** No remote viewer is left: open dialogs come to the desktop. */
  disengage(): void {
    if (!this.engaged) return;
    this.engaged = false;
    for (const held of Array.from(this.held.values()))
      this.presentOnDesktop(held);
  }

  /** The host named the dialog's owner. */
  setOwner(dialogId: string, owner: "desktop" | "remote"): void {
    const held = this.held.get(dialogId);
    if (held === undefined) return;
    if (owner === "desktop") {
      this.presentOnDesktop(held);
      return;
    }
    // With no capture left, no remote device can be shown it.
    if (!this.engaged || held.stage === "remote") return;
    this.clearTimer(held);
    held.presentation?.abort();
    held.presentation = null;
    held.stage = "remote";
    this.syncInputHold();
    if (this.showsElectronBox(held)) this.closeElectronBoxes();
  }

  /** The remote owner's answer; false when that dialog is no longer open. */
  answer(
    dialogId: string,
    accept: boolean,
    promptText: string | null,
  ): boolean {
    const held = this.held.get(dialogId);
    if (held === undefined) return false;
    const electronBox = this.showsElectronBox(held);
    this.settle(held, accept, promptText ?? "", "host");
    if (electronBox) this.closeElectronBoxes();
    return true;
  }

  /**
   * The guest is gone: open dialogs end unanswered, and Electron's own
   * listener is back. A box Electron still shows answers its page.
   */
  dispose(): void {
    this.cancelAll();
    this.engaged = false;
    relayedSources.delete(this.source);
    const { builtin } = this;
    if (builtin === null) return;
    this.builtin = null;
    if (this.source.isDestroyed()) return;
    this.source.removeListener(RUN_DIALOG_EVENT, this.onRunDialog);
    this.unlisten(this.pageListeners);
    this.source.on(RUN_DIALOG_EVENT, builtin);
    const { passedThrough } = this;
    // Only a box whose end Electron reports can show it again.
    if (passedThrough === null || !passedThrough.endObserved) return;
    // Chromium cancelled the dialog itself: nobody answers it, and a box
    // that ends unanswered shows it nowhere again.
    const abandon = (): void => {
      this.passedThrough = null;
      this.liftAbandonFence();
    };
    this.abandonFence = [[CANCEL_DIALOGS_EVENT, abandon]];
    // The old page is leaving, and its commit waits on the dialog. A box
    // still up answers it; one the relay already closed never will, so the
    // page has it dismissed, as a live relay's navigation does. A navigation
    // that has only started may never commit, and leaves the dialog alone.
    if (this.electronBox?.aborted === true) {
      const onReadyToCommit = (...args: unknown[]): void => {
        if (leavesPage(args))
          this.answerPassedThrough(passedThrough, false, "");
      };
      this.abandonFence = [
        ...this.abandonFence,
        [READY_TO_COMMIT_EVENT, onReadyToCommit],
      ];
    }
    this.listen(this.abandonFence);
  }

  private liftAbandonFence(): void {
    const fence = this.abandonFence;
    this.abandonFence = [];
    if (!this.source.isDestroyed()) this.unlisten(fence);
  }

  private listen(listeners: ListenerTable): void {
    for (const [event, listener] of listeners) this.source.on(event, listener);
  }

  private unlisten(listeners: ListenerTable): void {
    for (const [event, listener] of listeners) {
      this.source.removeListener(event, listener);
    }
  }

  private handleRunDialog(args: readonly unknown[]): void {
    const [info, callback] = args;
    if (typeof callback !== "function") return;
    const answer: DialogAnswerer = (accepted, userInput) => {
      callback(accepted, userInput);
    };
    const type = readDialogType(info);
    if (type === null || this.commitWaiting) {
      answer(false, "");
      return;
    }
    if (!this.engaged && type !== "prompt" && this.electronBox === null) {
      this.passToElectron({
        type,
        info,
        answer,
        endObserved: false,
      });
      return;
    }
    this.hold(type, info, answer);
  }

  /** The relay keeps the dialog: reported while engaged, else on the desktop. */
  private hold(
    type: RelayedDialogType,
    info: unknown,
    answer: DialogAnswerer,
  ): void {
    const dialog: RelayedDialog = {
      dialogId: randomUUID(),
      type,
      message: readText(info, "messageText"),
      defaultPrompt:
        type === "prompt" ? readText(info, "defaultPromptText") : "",
      url: this.pageUrl(),
    };
    const held: HeldDialog = {
      dialog,
      info,
      answer,
      stage: "awaiting-owner",
      failures: 0,
      timer: null,
      presentation: null,
    };
    this.held.set(dialog.dialogId, held);
    if (!this.engaged) {
      this.presentOnDesktop(held);
      return;
    }
    held.timer = setTimeout(() => {
      held.timer = null;
      if (held.stage === "awaiting-owner") this.presentOnDesktop(held);
    }, DIALOG_OWNER_VERDICT_TIMEOUT_MS);
    this.port.opened(dialog);
  }

  /**
   * No remote device may answer this one: Electron's own box shows it. The
   * page takes the box's answer, or a navigation's dismissal, whichever comes
   * first; a navigation then closes the box, and the box's late answer goes
   * nowhere. A box Electron fails to show dismisses its dialog.
   */
  private passToElectron(passedThrough: PassedThroughDialog): void {
    const { builtin } = this;
    if (builtin === null) return;
    this.passedThrough = passedThrough;
    const { shown } = this.showElectronBox(
      builtin,
      passedThrough.info,
      null,
      (accepted, userInput) => {
        this.answerPassedThrough(passedThrough, accepted, userInput);
      },
    );
    if (shown === null) return;
    passedThrough.endObserved = true;
    shown.then(
      () => {
        this.passedThroughEnded(passedThrough);
      },
      (error: unknown) => {
        if (this.passedThrough !== passedThrough) return;
        // No box will answer it and nothing retries it: the page would wait
        // forever.
        log.warn("[native-capture] dialog presentation by Electron failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        this.answerPassedThrough(passedThrough, false, "");
      },
    );
  }

  /** The box's answer, or a dismissal, reaches the page at most once. */
  private answerPassedThrough(
    passedThrough: PassedThroughDialog,
    accepted: boolean,
    userInput: string,
  ): void {
    if (this.passedThrough !== passedThrough) return;
    this.passedThrough = null;
    this.liftAbandonFence();
    if (!this.source.isDestroyed()) passedThrough.answer(accepted, userInput);
  }

  /**
   * Electron's box ended. One that answered nothing was closed by the relay
   * (a page's cancel forgets its dialogs first): the page still waits, so
   * the relay holds the dialog in the box's place - or, once the relay is
   * gone, whatever listens for the guest's dialogs now shows it again,
   * unless the old page's dialogs were cancelled or it began leaving meanwhile.
   */
  private passedThroughEnded(passedThrough: PassedThroughDialog): void {
    if (this.passedThrough !== passedThrough) return;
    this.passedThrough = null;
    this.liftAbandonFence();
    if (this.source.isDestroyed()) return;
    if (this.builtin === null) {
      const shown = this.source.emit(
        RUN_DIALOG_EVENT,
        passedThrough.info,
        fromElectron(passedThrough.answer),
      );
      // Nothing listens to show it: the page must not wait forever.
      if (!shown) passedThrough.answer(false, "");
      return;
    }
    this.hold(passedThrough.type, passedThrough.info, passedThrough.answer);
  }

  /**
   * Electron's own listener shows `info` in the guest's one box slot, taken
   * until the box answers or the listener settles. `shown` is null when the
   * listener does not tell when its box ends.
   */
  private showElectronBox(
    builtin: RunDialogListener,
    info: unknown,
    held: HeldDialog | null,
    answered: DialogAnswerer,
  ): {
    readonly box: ElectronBox;
    readonly shown: PromiseLike<unknown> | null;
  } {
    const box: ElectronBox = { held, aborted: false };
    this.electronBox = box;
    const shown = builtin(
      info,
      fromElectron((accepted, userInput) => {
        this.releaseElectronBox(box);
        answered(accepted, userInput);
      }),
    );
    if (!isPromiseLike(shown)) return { box, shown: null };
    const release = (): void => {
      this.releaseElectronBox(box);
    };
    shown.then(release, release);
    return { box, shown };
  }

  private showsElectronBox(held: HeldDialog): boolean {
    const box = this.electronBox;
    return box !== null && box.held === held && !box.aborted;
  }

  /** The box is gone: the slot is free, and a dialog waiting for it may show now. */
  private releaseElectronBox(box: ElectronBox): void {
    if (this.electronBox !== box) return;
    this.electronBox = null;
    if (!this.dismissingAll) this.presentWaiting();
  }

  private presentOnDesktop(held: HeldDialog): void {
    if (
      held.stage === "desktop" ||
      held.stage === "desktop-held-prompt" ||
      !this.held.has(held.dialog.dialogId)
    ) {
      return;
    }
    this.clearTimer(held);
    // Focusing the guest as the card opens can complete after the card takes focus.
    held.stage =
      held.stage === "remote" && held.dialog.type === "prompt"
        ? "desktop-held-prompt"
        : "desktop";
    this.syncInputHold();
    const presentation = new AbortController();
    held.presentation = presentation;
    void this.port
      .present(held.dialog, presentation.signal)
      .then(({ accepted, userInput }) => {
        if (presentation.signal.aborted) return;
        this.settle(held, accepted, userInput, "desktop");
      })
      .catch((error: unknown) => {
        if (presentation.signal.aborted) return;
        log.warn("[native-capture] dialog presentation failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        this.presentWithElectron(held);
      });
  }

  /**
   * The desktop's box could not be shown. The page still waits for a person,
   * so Electron's own listener shows its box, and its answer is the desktop's.
   *
   * One at a time per guest: a remote answer closes Electron's box with
   * `-cancel-dialogs`, which aborts every box Electron shows for the guest,
   * so a second would be closed unanswered. The slot is held from the box's
   * start until it answers or Electron's listener settles, an aborted box
   * still closing included, for a passed-through dialog and a fallback alike.
   * A dialog that cannot be shown - the slot is taken, there is no listener,
   * or Electron's box fails too - stays open and `unpresented`: answering for the person would be worse
   * than a page that waits. The next desktop verdict, the end of the
   * capture, or the slot coming free presents it again, and a remote answer
   * still settles it.
   *
   * Electron cannot abort a box with no parent window on macOS, so a remote
   * answer closes this box only when it is parented, as a guest's is.
   */
  private presentWithElectron(held: HeldDialog): void {
    if (this.held.get(held.dialog.dialogId) !== held) return;
    held.presentation = null;
    held.stage = "unpresented";
    this.syncInputHold();
    const { builtin } = this;
    if (
      builtin === null ||
      held.dialog.type === "prompt" ||
      this.source.isDestroyed()
    ) {
      this.retryLater(held);
      return;
    }
    // Waits for the slot without a timer: the slot coming free presents it.
    if (this.electronBox !== null) return;
    held.stage = "desktop";
    const { box, shown } = this.showElectronBox(
      builtin,
      held.info,
      held,
      (accepted, userInput) => {
        this.settle(held, accepted, userInput, "desktop");
      },
    );
    if (shown === null) return;
    shown.then(
      () => undefined,
      (error: unknown) => {
        // A box the relay closed belongs to a dialog answered or moved since.
        if (box.aborted || this.held.get(held.dialog.dialogId) !== held) {
          return;
        }
        log.warn("[native-capture] dialog fallback presentation failed", {
          error: error instanceof Error ? error.name : "unknown",
        });
        held.stage = "unpresented";
        this.retryLater(held);
      },
    );
  }

  /** Neither box could be shown: try again after a pause that grows. */
  private retryLater(held: HeldDialog): void {
    this.clearTimer(held);
    const delay = Math.min(
      DIALOG_PRESENT_RETRY_MAX_MS,
      DIALOG_PRESENT_RETRY_MS * 2 ** held.failures,
    );
    held.failures += 1;
    held.timer = setTimeout(() => {
      held.timer = null;
      if (held.stage === "unpresented") this.presentOnDesktop(held);
    }, delay);
  }

  /**
   * A dialog settled or Electron's slot came free: every dialog waiting for
   * the slot tries for a box again. Its own box may show this time, and the
   * slot takes the first that needs it. One waiting on its own retry keeps
   * to that pace.
   */
  private presentWaiting(): void {
    for (const held of Array.from(this.held.values())) {
      if (held.stage === "unpresented" && held.timer === null) {
        this.presentOnDesktop(held);
      }
    }
  }

  private settle(
    held: HeldDialog,
    accepted: boolean,
    userInput: string,
    answeredBy: BrowserDialogAnsweredBy,
  ): void {
    if (this.held.get(held.dialog.dialogId) !== held) return;
    this.held.delete(held.dialog.dialogId);
    this.clearTimer(held);
    held.presentation?.abort();
    held.presentation = null;
    if (!this.source.isDestroyed()) held.answer(accepted, userInput);
    this.port.closed(held.dialog.dialogId, accepted, answeredBy);
    this.syncInputHold();
    // Only Electron's boxes answer to the `-cancel-dialogs` a remote answer
    // emits after this, and a waiter reaches Electron's box only once its own
    // fails, later, so waking the waiters here cannot put one in its way.
    if (!this.dismissingAll) this.presentWaiting();
  }

  /**
   * Aborts every box Electron's own listener shows for the guest. Each is the
   * fallback of one held dialog (see `presentWithElectron`) or a passed-through
   * one, never both; its page has its answer already, or the relay holds the
   * dialog in its place (`setOwner`, `passedThroughEnded`).
   */
  private closeElectronBoxes(): void {
    if (this.source.isDestroyed()) return;
    this.closingElectronBox = true;
    try {
      this.source.emit(CANCEL_DIALOGS_EVENT);
    } finally {
      this.closingElectronBox = false;
    }
  }

  /** The page is leaving: its dialogs are answered as dismissed. */
  private dismissForNavigation(): void {
    const open = Array.from(this.held.values());
    const { passedThrough } = this;
    const electronBox = this.electronBox?.aborted === false;
    this.dismissingAll = true;
    try {
      for (const held of open) this.settle(held, false, "", "page");
      if (passedThrough !== null) {
        this.answerPassedThrough(passedThrough, false, "");
      }
    } finally {
      this.dismissingAll = false;
    }
    if (electronBox) this.closeElectronBoxes();
  }

  /** Chromium cancelled the page's dialogs: nobody answered them. */
  private cancelAll(): void {
    for (const held of Array.from(this.held.values())) {
      this.held.delete(held.dialog.dialogId);
      this.clearTimer(held);
      held.presentation?.abort();
      held.presentation = null;
      this.port.closed(held.dialog.dialogId, false, "page");
    }
    this.syncInputHold();
  }

  private syncInputHold(): void {
    const held = Array.from(this.held.values()).some(
      ({ stage }) => stage === "remote" || stage === "desktop-held-prompt",
    );
    if (held === this.inputHeld) return;
    this.inputHeld = held;
    this.port.inputHeldChanged(held);
  }

  private clearTimer(held: HeldDialog): void {
    if (held.timer !== null) clearTimeout(held.timer);
    held.timer = null;
  }
}

/** A navigation's arguments name a main-frame, cross-document one. */
function leavesPage(args: readonly unknown[]): boolean {
  const [, , isInPlace, isMainFrame] = args;
  return isMainFrame === true && isInPlace !== true;
}

function readDialogType(info: unknown): RelayedDialogType | null {
  if (typeof info !== "object" || info === null || !("dialogType" in info)) {
    return null;
  }
  const type = info.dialogType;
  return type === "alert" || type === "confirm" || type === "prompt"
    ? type
    : null;
}

function readText(info: unknown, field: string): string {
  if (typeof info !== "object" || info === null) return "";
  const text: unknown = Reflect.get(info, field);
  return typeof text === "string" ? text : "";
}

/** Reads Electron's callback arguments as an answer. */
function fromElectron(
  answer: DialogAnswerer,
): (accepted: unknown, userInput: unknown) => void {
  return (accepted, userInput) => {
    answer(accepted === true, typeof userInput === "string" ? userInput : "");
  };
}

function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    "then" in value &&
    typeof value.then === "function"
  );
}
