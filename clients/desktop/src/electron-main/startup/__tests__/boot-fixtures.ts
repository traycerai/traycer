import { EventEmitter } from "node:events";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type {
  QuitDecision,
  UnsyncedEditsSnapshot,
} from "../../../ipc-contracts/app-lifecycle-types";
import type { HostQuitDecision } from "../../../ipc-contracts/host-quit-types";
import type { CloseToTrayManagedWindow } from "../../windows/close-to-tray";

/** What a native `close` listener receives. */
export interface CloseEvent {
  defaultPrevented: boolean;
  preventDefault(): void;
}

export interface SentToWindow {
  readonly channel: string;
  readonly payload: unknown;
}

type Listener = (...args: unknown[]) => void;

/**
 * The BrowserWindow surface the real boot, the real window registry, the real
 * bridge and the real close-to-tray read. `close()` behaves like Electron's:
 * the `close` listeners run first and the window goes away only if none of
 * them called `preventDefault()`.
 */
export class BootWindow implements CloseToTrayManagedWindow {
  readonly sent: SentToWindow[] = [];
  private readonly sendListeners = new Set<(message: SentToWindow) => void>();
  readonly webContents: {
    readonly id: number;
    send(channel: string, payload: unknown): void;
    isDestroyed(): boolean;
    on(event: string, listener: Listener): void;
    once(event: string, listener: Listener): void;
    removeListener(event: string, listener: Listener): void;
  };
  closeCalls = 0;
  private readonly emitter = new EventEmitter();
  private destroyed = false;
  private visible = true;
  private focused = false;
  private minimized = false;

  constructor(
    readonly windowId: string,
    webContentsId: number,
  ) {
    this.webContents = {
      id: webContentsId,
      send: (channel, payload) => {
        const message = { channel, payload };
        this.sent.push(message);
        for (const listener of this.sendListeners) listener(message);
      },
      isDestroyed: () => this.destroyed,
      on: (event, listener) => {
        this.emitter.on(`wc:${event}`, listener);
      },
      once: (event, listener) => {
        this.emitter.once(`wc:${event}`, listener);
      },
      removeListener: (event, listener) => {
        this.emitter.removeListener(`wc:${event}`, listener);
      },
    };
  }

  onSend(listener: (message: SentToWindow) => void): void {
    this.sendListeners.add(listener);
  }

  messagesOn(channel: string): readonly SentToWindow[] {
    return this.sent.filter((message) => message.channel === channel);
  }

  on(event: string, listener: Listener): void {
    this.emitter.on(event, listener);
  }
  once(event: string, listener: Listener): void {
    this.emitter.once(event, listener);
  }
  off(event: string, listener: Listener): void {
    this.emitter.off(event, listener);
  }
  close(): void {
    this.closeCalls += 1;
    const event: CloseEvent = {
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
    };
    this.emitter.emit("close", event);
    if (event.defaultPrevented) return;
    this.destroy();
  }
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.emitter.emit("closed");
  }
  hide(): void {
    this.visible = false;
    this.emitter.emit("hide");
  }
  show(): void {
    this.visible = true;
    this.emitter.emit("show");
  }
  focus(): void {
    this.focused = true;
    this.emitter.emit("focus");
  }
  /** What the OS does to every other window when one takes focus. */
  blur(): void {
    this.focused = false;
  }
  restore(): void {
    this.minimized = false;
  }
  minimize(): void {
    this.minimized = true;
  }
  maximize(): void {}
  unmaximize(): void {}
  getTitle(): string {
    return "";
  }
  isMaximized(): boolean {
    return false;
  }
  isMinimized(): boolean {
    return this.minimized;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  isFocused(): boolean {
    return this.focused;
  }
  isVisible(): boolean {
    return this.visible;
  }
}

export type Invoke = (
  channel: string,
  window: BootWindow,
  ...args: unknown[]
) => Promise<unknown>;

/**
 * "hold" leaves the question unanswered until the test answers it.
 */
export type QuitAnswer = QuitDecision | "hold";

/**
 * One window's renderer, speaking the same channels the shipped one does
 * (`QuitInterceptBridge`): it pushes the rows its own Open-Epic registry holds,
 * answers main's fresh-snapshot query from them, and answers the quit question
 * the way the shipped bridge does - a registry holding nothing answers
 * `proceed` at once; one holding words shows the dialog, which the person
 * answers (scripted by `answer`).
 */
export class FakeRenderer {
  rows: UnsyncedEditsSnapshot = [];
  answer: QuitAnswer = "userCancelled";
  /**
   * A renderer that never answers main's fresh-snapshot query (frozen, or
   * busy): main falls back to the rows it last received by ambient push.
   */
  suppressFreshReply = false;
  readonly quitQuestions: string[] = [];
  /** The `kind` each question carried, `null` for one that carried none. */
  readonly quitKinds: Array<string | null> = [];
  /** What the update confirmation shown in this window carried. */
  readonly installPrompts: Array<{
    readonly epics: unknown;
    readonly otherWindowsUnknown: unknown;
  }> = [];
  /** How the person answers the update confirmation ("hold" leaves it open). */
  installAnswer: QuitAnswer = "userCancelled";
  /** The person's answers, recorded once main has them. */
  readonly answers: QuitDecision[] = [];
  /** The Epics each quit question named, in the order they were asked. */
  readonly quitEpicIds: string[][] = [];
  /**
   * Words the person types the instant after main's next fresh-snapshot query
   * was answered: that answer is the old rows, every later read finds these.
   * Consumed by the one query.
   */
  typeAfterFreshReply: UnsyncedEditsSnapshot | null = null;
  /**
   * Words the person types the instant they answer the next quit question:
   * every read after the answer finds these. Consumed by the one answer.
   */
  typeAfterAnswer: UnsyncedEditsSnapshot | null = null;
  /**
   * A renderer that takes part in the exit fence: it says so with every
   * fresh-snapshot answer and, asked to seal, answers with the fence it holds.
   */
  fenceCapable = true;
  /** Fences this renderer holds, until main releases them. */
  readonly heldFences = new Set<string>();
  /** The work each fresh answer carried, and whether it was given under a fence. */
  readonly freshReads: Array<{
    readonly fenced: boolean;
    readonly epicIds: readonly string[];
  }> = [];
  /**
   * Words delivered the instant after the answer that sealed the window (the
   * fresh answer to a query that carried a fence): an update that was on its
   * way - an active composition, an async editor action - and no fence on an
   * input event stops. Consumed by the one answer.
   */
  typeAfterSealReply: UnsyncedEditsSnapshot | null = null;
  /**
   * A fence-capable renderer that refuses an update delivered while it holds a
   * fence, as the shipped one's body-edit admission does: the update is not
   * applied, so the rows stay what the seal answered.
   */
  refuseEditsWhileFenced = false;
  /** The updates this renderer refused, in the order they were delivered. */
  readonly refusedEdits: UnsyncedEditsSnapshot[] = [];
  /** A renderer that has stopped answering anything main sends it. */
  wedged = false;
  private readonly held: string[] = [];

  constructor(
    readonly window: BootWindow,
    private readonly invoke: Invoke,
  ) {
    window.onSend((message) => {
      this.receive(message);
    });
  }

  /** Quit questions this window acknowledged and has not been answered. */
  get heldCount(): number {
    return this.held.length;
  }

  holdsWords(): boolean {
    return this.rows.some((row) => row.isDirty);
  }

  /** The ambient push a mounted renderer makes; also marks the window ready. */
  async push(rows: UnsyncedEditsSnapshot): Promise<void> {
    this.rows = rows;
    await this.invoke(
      RunnerHostInvoke.setUnsyncedEditsSnapshot,
      this.window,
      rows,
    );
  }

  /** The person's answer to the question still held open. */
  async answerHeld(decision: QuitDecision): Promise<void> {
    const requestId = this.held.shift();
    if (requestId === undefined) throw new Error("no held quit question");
    await this.respond(requestId, decision);
  }

  private async respond(
    requestId: string,
    decision: QuitDecision,
  ): Promise<void> {
    const typed = this.typeAfterAnswer;
    this.typeAfterAnswer = null;
    if (typed !== null) this.rows = typed;
    await this.invoke(RunnerHostInvoke.respondToQuitRequest, this.window, {
      requestId,
      decision,
    });
    if (typed !== null) await this.push(typed);
    this.answers.push(decision);
  }

  private receive(message: SentToWindow): void {
    if (this.wedged) return;
    if (message.channel === RunnerHostEvent.releaseUnsyncedExitFence) {
      if (typeof message.payload === "string") {
        this.heldFences.delete(message.payload);
      }
      return;
    }
    const payload = message.payload;
    if (payload === null || typeof payload !== "object") return;
    const requestId: unknown = Reflect.get(payload, "requestId");
    if (typeof requestId !== "string") return;
    if (message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot) {
      if (this.suppressFreshReply) return;
      const fenceId: unknown = Reflect.get(payload, "fenceId");
      const sealing = this.fenceCapable && typeof fenceId === "string";
      if (sealing) this.heldFences.add(fenceId);
      void Promise.resolve().then(async () => {
        const snapshot = this.rows;
        this.freshReads.push({
          fenced: sealing,
          epicIds: snapshot.map(({ epicId }) => epicId),
        });
        const sealTyped = sealing ? this.typeAfterSealReply : null;
        if (sealTyped !== null) this.typeAfterSealReply = null;
        const refused = sealTyped !== null && this.refuseEditsWhileFenced;
        if (refused) this.refusedEdits.push(sealTyped);
        const typed = refused ? null : (sealTyped ?? this.typeAfterFreshReply);
        if (sealTyped === null) this.typeAfterFreshReply = null;
        if (typed !== null) this.rows = typed;
        await this.invoke(
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
          this.window,
          {
            requestId,
            snapshot,
            ...(this.fenceCapable ? { supportsExitFence: true } : {}),
            ...(sealing ? { heldFenceId: fenceId } : {}),
          },
        );
        if (typed !== null) await this.push(typed);
      });
      return;
    }
    if (message.channel === RunnerHostEvent.appUpdateInstallRequested) {
      this.installPrompts.push({
        epics: Reflect.get(payload, "epics"),
        otherWindowsUnknown: Reflect.get(payload, "otherWindowsUnknown"),
      });
      void Promise.resolve().then(async () => {
        await this.invoke(
          RunnerHostInvoke.acknowledgeQuitRequest,
          this.window,
          requestId,
        );
        if (this.installAnswer === "hold") return;
        await this.respond(requestId, this.installAnswer);
      });
      return;
    }
    if (message.channel !== RunnerHostEvent.quitRequested) return;
    this.quitQuestions.push(requestId);
    const asked: unknown = Reflect.get(payload, "snapshot");
    this.quitEpicIds.push(
      Array.isArray(asked)
        ? asked.flatMap((row: unknown) => {
            const epicId: unknown =
              row !== null && typeof row === "object"
                ? Reflect.get(row, "epicId")
                : undefined;
            return typeof epicId === "string" ? [epicId] : [];
          })
        : [],
    );
    const kind: unknown = Reflect.get(payload, "kind");
    this.quitKinds.push(typeof kind === "string" ? kind : null);
    void Promise.resolve().then(async () => {
      await this.invoke(
        RunnerHostInvoke.acknowledgeQuitRequest,
        this.window,
        requestId,
      );
      if (!this.holdsWords()) {
        await this.respond(requestId, "proceed");
        return;
      }
      if (this.answer === "hold") {
        this.held.push(requestId);
        return;
      }
      await this.respond(requestId, this.answer);
    });
  }
}

/** What the host quit modal shows the person, and how they answer it. */
export class FakeHostQuitModal {
  readonly requests: string[] = [];

  constructor(
    readonly window: BootWindow,
    private readonly invoke: Invoke,
  ) {
    window.onSend((message) => {
      if (message.channel !== RunnerHostEvent.hostQuitRequest) return;
      const payload = message.payload;
      if (payload === null || typeof payload !== "object") return;
      const requestId: unknown = Reflect.get(payload, "requestId");
      if (typeof requestId !== "string") return;
      this.requests.push(requestId);
      void Promise.resolve().then(() =>
        this.invoke(RunnerHostInvoke.hostQuitAcknowledge, window, requestId),
      );
    });
  }

  /** The modal reports its subscription; main may now ask this window. */
  listen(): Promise<unknown> {
    return this.invoke(RunnerHostInvoke.hostQuitListening, this.window, true);
  }

  /** The person's answer to the question still on screen. */
  answer(decision: HostQuitDecision): Promise<unknown> {
    const requestId = this.requests.at(-1);
    if (requestId === undefined) throw new Error("no host quit question");
    return this.invoke(RunnerHostInvoke.hostQuitRespond, this.window, {
      requestId,
      decision,
    });
  }
}
