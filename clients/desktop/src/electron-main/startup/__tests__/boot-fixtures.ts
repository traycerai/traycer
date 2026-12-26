import { EventEmitter } from "node:events";
import {
  RunnerHostEvent,
  RunnerHostInvoke,
} from "../../../ipc-contracts/ipc-channels";
import type {
  QuitDecision,
  UnsyncedEditsSnapshot,
} from "../../../ipc-contracts/app-lifecycle-types";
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
    isCrashed(): boolean;
    on(event: string, listener: Listener): void;
    once(event: string, listener: Listener): void;
    off(event: string, listener: Listener): void;
    removeListener(event: string, listener: Listener): void;
  };
  closeCalls = 0;
  private readonly emitter = new EventEmitter();
  private destroyed = false;
  private crashed = false;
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
      isCrashed: () => this.crashed,
      on: (event, listener) => {
        this.emitter.on(`wc:${event}`, listener);
      },
      once: (event, listener) => {
        this.emitter.once(`wc:${event}`, listener);
      },
      off: (event, listener) => {
        this.emitter.off(`wc:${event}`, listener);
      },
      removeListener: (event, listener) => {
        this.emitter.removeListener(`wc:${event}`, listener);
      },
    };
  }

  /** The renderer dies; its window stays open and registered. */
  crashRenderer(): void {
    this.crashed = true;
    this.emitWebContents("render-process-gone");
  }

  emitWebContents(event: string, ...args: unknown[]): void {
    this.emitter.emit(`wc:${event}`, ...args);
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
    this.emitter.emit("wc:destroyed");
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
  /** When true, ignores refresh messages so tests can simulate IPC crossing. */
  dropRefreshes = false;
  /** The `aggregated` flag each quit question carried. */
  readonly quitAggregated: boolean[] = [];
  /** The latest snapshotRevision received per quit question requestId. */
  private readonly quitSnapshotRevisionByRequest = new Map<string, number>();
  /** Request ids withdrawn by main via `quitRequestWithdrawn`. */
  readonly withdrawnRequestIds: string[] = [];
  /** What the update confirmation shown in this window carried. */
  readonly installPrompts: Array<{
    readonly epics: unknown;
  }> = [];
  /** How the person answers the update confirmation ("hold" leaves it open). */
  installAnswer: QuitAnswer = "userCancelled";
  /** The person's answers, recorded once main has them. */
  readonly answers: QuitDecision[] = [];
  /** The Epics each quit question named, in the order they were asked. */
  readonly quitEpicIds: string[][] = [];
  /** The work each fresh answer carried, and whether the query was review-only. */
  readonly freshReads: Array<{
    readonly reviewOnly: boolean;
    readonly epicIds: readonly string[];
  }> = [];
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
    const snapshotRevision =
      this.quitSnapshotRevisionByRequest.get(requestId) ?? 0;
    await this.invoke(RunnerHostInvoke.respondToQuitRequest, this.window, {
      requestId,
      decision,
      ...(snapshotRevision > 0 ? { snapshotRevision } : {}),
    });
    this.answers.push(decision);
  }

  private receive(message: SentToWindow): void {
    if (this.wedged) return;
    const payload = message.payload;
    if (payload === null || typeof payload !== "object") return;
    const requestId: unknown = Reflect.get(payload, "requestId");
    if (typeof requestId !== "string") return;
    if (message.channel === RunnerHostEvent.quitRequestWithdrawn) {
      this.withdrawnRequestIds.push(requestId);
      const index = this.held.indexOf(requestId);
      if (index !== -1) this.held.splice(index, 1);
      return;
    }
    if (message.channel === RunnerHostEvent.getFreshUnsyncedSnapshot) {
      if (this.suppressFreshReply) return;
      const reviewOnly = Reflect.get(payload, "reviewOnly") === true;
      void Promise.resolve().then(async () => {
        const snapshot = this.rows;
        this.freshReads.push({
          reviewOnly,
          epicIds: snapshot.map(({ epicId }) => epicId),
        });
        await this.invoke(
          RunnerHostInvoke.freshUnsyncedSnapshotResponse,
          this.window,
          {
            requestId,
            snapshot,
          },
        );
      });
      return;
    }
    if (message.channel === RunnerHostEvent.appUpdateInstallRequested) {
      this.installPrompts.push({
        epics: Reflect.get(payload, "epics"),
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
    const isRefresh = Reflect.get(payload, "refresh") === true;
    if (isRefresh && this.dropRefreshes) return;
    const rawRevision: unknown = Reflect.get(payload, "snapshotRevision");
    const snapshotRevision =
      typeof rawRevision === "number" &&
      Number.isInteger(rawRevision) &&
      rawRevision >= 0
        ? rawRevision
        : 0;
    const asked: unknown = Reflect.get(payload, "snapshot");
    const epicIds = Array.isArray(asked)
      ? asked.flatMap((row: unknown) => {
          const epicId: unknown =
            row !== null && typeof row === "object"
              ? Reflect.get(row, "epicId")
              : undefined;
          return typeof epicId === "string" ? [epicId] : [];
        })
      : [];
    const existingIndex = this.quitQuestions.indexOf(requestId);
    if (existingIndex !== -1) {
      this.quitEpicIds[existingIndex] = epicIds;
      this.quitSnapshotRevisionByRequest.set(requestId, snapshotRevision);
      return;
    }
    this.quitQuestions.push(requestId);
    this.quitEpicIds.push(epicIds);
    this.quitSnapshotRevisionByRequest.set(requestId, snapshotRevision);
    const aggregated = Reflect.get(payload, "aggregated") === true;
    this.quitAggregated.push(aggregated);
    void Promise.resolve().then(async () => {
      await this.invoke(
        RunnerHostInvoke.acknowledgeQuitRequest,
        this.window,
        requestId,
      );
      if (!aggregated && !this.holdsWords()) {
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
