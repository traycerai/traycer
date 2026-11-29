import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DIALOG_OWNER_VERDICT_TIMEOUT_MS,
  NativeDialogRelay,
  type DialogEventSource,
  type NativeDialogRelayPort,
} from "../native-dialog-relay";

type Listener = (...args: unknown[]) => void;
class DialogSource implements DialogEventSource {
  readonly events = new Map<string, Listener[]>();
  destroyed = false;
  listenerCount(event: string): number {
    return this.events.get(event)?.length ?? 0;
  }
  listeners(event: string): Listener[] {
    return [...(this.events.get(event) ?? [])];
  }
  on(event: string, listener: Listener): this {
    this.events.set(event, [...(this.events.get(event) ?? []), listener]);
    return this;
  }
  removeListener(event: string, listener: Listener): this {
    this.events.set(
      event,
      (this.events.get(event) ?? []).filter((item) => item !== listener),
    );
    return this;
  }
  isDestroyed(): boolean {
    return this.destroyed;
  }
  emit(event: string, ...args: unknown[]): void {
    for (const listener of this.listeners(event)) listener(...args);
  }
}

interface DialogHarness {
  readonly source: DialogSource;
  readonly relay: NativeDialogRelay;
  readonly opened: Array<{
    dialogId: string;
    type: string;
    message: string;
    url: string;
  }>;
  readonly closed: Array<{
    dialogId: string;
    accepted: boolean;
    owner: string;
  }>;
  readonly presentations: Array<{
    signal: AbortSignal;
    resolve: (answer: boolean) => void;
  }>;
  readonly builtin: Listener;
}

function setup(listenerCount: number): DialogHarness {
  const source = new DialogSource();
  const builtin: Listener = () => undefined;
  for (let i = 0; i < listenerCount; i += 1) source.on("-run-dialog", builtin);
  const opened: Array<{
    dialogId: string;
    type: string;
    message: string;
    url: string;
  }> = [];
  const closed: Array<{ dialogId: string; accepted: boolean; owner: string }> =
    [];
  const presentations: Array<{
    signal: AbortSignal;
    resolve: (answer: boolean) => void;
  }> = [];
  const port: NativeDialogRelayPort = {
    opened: (dialog) => opened.push(dialog),
    closed: (dialogId, accepted, owner) =>
      closed.push({ dialogId, accepted, owner }),
    present: (_dialog, signal) =>
      new Promise((resolve) => presentations.push({ signal, resolve })),
  };
  const relay = new NativeDialogRelay(
    source,
    port,
    () => "https://example.test/page",
  );
  return { source, relay, opened, closed, presentations, builtin };
}

function emitDialog(h: DialogHarness, type: string, message: string) {
  const answers: unknown[][] = [];
  h.source.emit(
    "-run-dialog",
    { dialogType: type, messageText: message },
    (...args: unknown[]) => answers.push(args),
  );
  return answers;
}

afterEach(() => vi.useRealTimers());

describe("NativeDialogRelay", () => {
  it("refuses to engage unless exactly one built-in listener is present", () => {
    expect(setup(0).relay.engage()).toBe(false);
    expect(setup(2).relay.engage()).toBe(false);
  });

  it("answers unsupported prompt dialogs immediately without reporting them", () => {
    const h = setup(1);
    expect(h.relay.engage()).toBe(true);
    const answers = emitDialog(h, "prompt", "prompt");
    expect(answers).toEqual([[false, ""]]);
    expect(h.opened).toEqual([]);
  });

  it("reports a dialog and holds it until the desktop owner presents it", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "confirm", "Continue?");
    const dialog = h.opened[0];
    expect(dialog).toMatchObject({
      type: "confirm",
      message: "Continue?",
      url: "https://example.test/page",
    });
    expect(h.presentations).toHaveLength(0);
    h.relay.setOwner(dialog?.dialogId ?? "", "desktop");
    expect(h.presentations).toHaveLength(1);
  });

  it("resolves a remote answer and aborts an already shown desktop box", () => {
    const h = setup(1);
    h.relay.engage();
    const callbackAnswer = emitDialog(h, "confirm", "hello");
    const dialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(dialogId, "desktop");
    const shownBox = h.presentations[0];
    expect(h.relay.answer(dialogId, true, "ok")).toBe(true);
    expect(shownBox?.signal.aborted).toBe(true);
    expect(callbackAnswer).toEqual([[true, "ok"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "host" }]);
  });

  it("reports a desktop presentation answer as desktop", async () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello");
    const dialog = h.opened[0];
    h.relay.setOwner(dialog?.dialogId ?? "", "desktop");
    h.presentations[0]?.resolve(false);
    await Promise.resolve();
    expect(h.closed).toEqual([
      { dialogId: dialog?.dialogId, accepted: false, owner: "desktop" },
    ]);
  });

  it("presents on desktop after an unanswered owner verdict timeout", () => {
    vi.useFakeTimers();
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello");
    vi.advanceTimersByTime(1_999);
    expect(h.presentations).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(h.presentations).toHaveLength(1);
    expect(h.presentations[0]?.signal.aborted).toBe(false);
  });

  it("keeps a remote-owned dialog unanswered beyond the verdict timeout until answered", () => {
    vi.useFakeTimers();
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "alert", "hello");
    const dialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(dialogId, "remote");
    vi.advanceTimersByTime(DIALOG_OWNER_VERDICT_TIMEOUT_MS * 3);
    expect(h.presentations).toEqual([]);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([]);
    expect(h.relay.answer(dialogId, true, "remote answer")).toBe(true);
    expect(answers).toEqual([[true, "remote answer"]]);
  });

  it("settles a pending dialog only when Chromium cancels its dialogs", () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "alert", "hello");
    h.source.emit("-cancel-dialogs");
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([
      { dialogId: h.opened[0]?.dialogId, accepted: false, owner: "page" },
    ]);
  });

  it("moves pending dialogs to desktop presentation when disengaged", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello");
    h.relay.disengage();
    expect(h.presentations).toHaveLength(1);
    expect(h.presentations[0]?.signal.aborted).toBe(false);
  });

  it("restores the original built-in listener after disengaged dialogs close", async () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello");
    h.relay.disengage();
    expect(h.source.listeners("-run-dialog")).not.toEqual([h.builtin]);
    h.presentations[0]?.resolve(true);
    await Promise.resolve();
    expect(h.source.listeners("-run-dialog")).toEqual([h.builtin]);
    expect(h.source.listenerCount("-cancel-dialogs")).toBe(0);
  });
});
