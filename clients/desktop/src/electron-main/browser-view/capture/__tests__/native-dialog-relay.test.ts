import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("../../../app/logger", () => ({
  log: { info: vi.fn(), warn: vi.fn() },
}));
import { log } from "../../../app/logger";
import {
  DIALOG_PRESENT_RETRY_MAX_MS,
  DIALOG_PRESENT_RETRY_MS,
  DIALOG_OWNER_VERDICT_TIMEOUT_MS,
  NativeDialogRelay,
  relaysPagePrompts,
  type DialogAnswer,
  type DialogEventSource,
  type NativeDialogRelayPort,
} from "../native-dialog-relay";

type Listener = (...args: unknown[]) => unknown;
class DialogSource implements DialogEventSource {
  readonly events = new Map<string, Listener[]>();
  readonly emitted: string[] = [];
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
  emit(event: string, ...args: unknown[]): boolean {
    this.emitted.push(event);
    const listeners = this.listeners(event);
    for (const listener of listeners) listener(...args);
    return listeners.length > 0;
  }
}

/** One box Electron's own listener shows. */
interface BuiltinDialogCall {
  readonly info: unknown;
  /** The person presses a button on the box. */
  readonly answer: (accepted: unknown, userInput: unknown) => void;
  /** Electron's listener, which settles once the box is gone. */
  readonly promise: Promise<void>;
  /** The box closes unanswered. */
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
  open: boolean;
  /** `-cancel-dialogs` aborted it while it was open. */
  aborted: boolean;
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
    dialogId: string;
    signal: AbortSignal;
    promise: Promise<DialogAnswer>;
    resolve: (accepted: boolean) => void;
    answer: (answer: DialogAnswer) => void;
    reject: (cause: unknown) => void;
  }>;
  readonly inputHeld: boolean[];
  readonly builtin: Listener;
  readonly builtinCalls: BuiltinDialogCall[];
  readonly electronCancel: Listener;
  readonly port: NativeDialogRelayPort;
}

function setup(listenerCount: number): DialogHarness {
  const source = new DialogSource();
  const builtinCalls: BuiltinDialogCall[] = [];
  const builtin: Listener = (...args) => {
    const [info, callback] = args;
    if (typeof callback !== "function") return;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const call: BuiltinDialogCall = {
      info,
      answer: (accepted, userInput) => {
        // Electron drops an aborted box's answer.
        if (!call.aborted) callback(accepted, userInput);
        call.open = false;
        resolve();
      },
      promise,
      resolve: () => {
        call.open = false;
        resolve();
      },
      reject: (cause) => {
        call.open = false;
        reject(cause);
      },
      open: true,
      aborted: false,
    };
    builtinCalls.push(call);
    return promise;
  };
  for (let i = 0; i < listenerCount; i += 1) source.on("-run-dialog", builtin);
  // Electron's own: it aborts every box it shows for the guest, each of which
  // then closes when the platform gets to it.
  const electronCancel: Listener = () => {
    for (const call of builtinCalls) {
      if (call.open) call.aborted = true;
    }
  };
  source.on("-cancel-dialogs", electronCancel);
  const opened: Array<{
    dialogId: string;
    type: string;
    message: string;
    url: string;
  }> = [];
  const closed: Array<{ dialogId: string; accepted: boolean; owner: string }> =
    [];
  const presentations: Array<{
    dialogId: string;
    signal: AbortSignal;
    promise: Promise<DialogAnswer>;
    resolve: (accepted: boolean) => void;
    answer: (answer: DialogAnswer) => void;
    reject: (cause: unknown) => void;
  }> = [];
  const inputHeld: boolean[] = [];
  const port: NativeDialogRelayPort = {
    inputHeldChanged: (held) => inputHeld.push(held),
    opened: (dialog) => opened.push(dialog),
    closed: (dialogId, accepted, owner) =>
      closed.push({ dialogId, accepted, owner }),
    present: (dialog, signal) => {
      const { promise, resolve, reject } =
        Promise.withResolvers<DialogAnswer>();
      presentations.push({
        dialogId: dialog.dialogId,
        signal,
        promise,
        resolve: (accepted) => resolve({ accepted, userInput: "" }),
        answer: resolve,
        reject,
      });
      return promise;
    },
  };
  const relay = new NativeDialogRelay(
    source,
    port,
    () => "https://example.test/page",
  );
  return {
    source,
    relay,
    opened,
    closed,
    presentations,
    inputHeld,
    builtin,
    builtinCalls,
    electronCancel,
    port,
  };
}

function emitDialog(
  h: DialogHarness,
  type: string,
  message: string,
  info: unknown | undefined,
) {
  const answers: unknown[][] = [];
  h.source.emit(
    "-run-dialog",
    info ?? { dialogType: type, messageText: message },
    (...args: unknown[]) => answers.push(args),
  );
  return answers;
}

async function failDesktopPresentation(h: DialogHarness, dialogId: string) {
  h.relay.setOwner(dialogId, "desktop");
  await rejectDesktopPresentation(h, 0);
  expect(h.builtinCalls).toHaveLength(1);
}

async function rejectDesktopPresentation(
  h: DialogHarness,
  index: number,
): Promise<void> {
  const presentation = h.presentations[index];
  if (presentation === undefined)
    throw new Error("expected desktop presentation to be pending");
  const warningsBefore = vi.mocked(log.warn).mock.calls.length;
  presentation.reject(new Error("fixture presentation failure"));
  await presentation.promise.catch(() => undefined);
  expect(vi.mocked(log.warn)).toHaveBeenCalledTimes(warningsBefore + 1);
}

async function rejectBuiltinPresentation(
  h: DialogHarness,
  index: number,
): Promise<void> {
  const builtin = h.builtinCalls[index];
  if (builtin === undefined)
    throw new Error("expected built-in presentation to be pending");
  const warningsBefore = vi.mocked(log.warn).mock.calls.length;
  builtin.reject(new Error("fixture built-in presentation failure"));
  await builtin.promise.catch(() => undefined);
  expect(vi.mocked(log.warn)).toHaveBeenCalledTimes(warningsBefore + 1);
}

/** A confirm on Electron's fallback box that a remote device then takes. */
async function remoteTakesFallback(h: DialogHarness) {
  h.relay.engage();
  const answers = emitDialog(h, "confirm", "Sure?", undefined);
  const dialogId = h.opened[0]?.dialogId ?? "";
  await failDesktopPresentation(h, dialogId);
  h.relay.setOwner(dialogId, "remote");
  return { answers, dialogId };
}

async function pendingRetry() {
  const h = setup(1);
  h.relay.engage();
  const answers = emitDialog(h, "confirm", "Retry this dialog", undefined);
  const dialogId = h.opened[0]?.dialogId ?? "";
  await failDesktopPresentation(h, dialogId);
  await rejectBuiltinPresentation(h, 0);
  return { h, answers, dialogId };
}

afterEach(() => vi.useRealTimers());

describe("NativeDialogRelay", () => {
  it("refuses to engage unless exactly one built-in listener is present", () => {
    expect(setup(0).relay.engage()).toBe(false);
    expect(setup(2).relay.engage()).toBe(false);
  });

  it("tracks a pass-through alert until Electron answers it", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "alert", "Hello", undefined);

    expect(h.relay.ownsOpenDialogs).toBe(false);
    expect(h.builtinCalls).toHaveLength(1);

    h.builtinCalls[0]?.answer(true, "Electron's answer");

    expect(h.relay.ownsOpenDialogs).toBe(true);
    expect(answers).toEqual([[true, "Electron's answer"]]);
  });

  it("clears a pass-through alert when Chromium cancels dialogs", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "alert", "Navigating", undefined);

    expect(h.relay.ownsOpenDialogs).toBe(false);
    h.source.emit("-cancel-dialogs");

    expect(h.relay.ownsOpenDialogs).toBe(true);
    expect(answers).toEqual([]);
  });

  it("counts a pass-through alert open while its aborted box stays up, though a later dialog is answered remotely, and holds it once the box ends", async () => {
    const h = setup(1);
    h.relay.install();
    const passThroughAnswers = emitDialog(
      h,
      "alert",
      "Already open",
      undefined,
    );

    h.relay.engage();
    expect(h.builtinCalls[0]?.aborted).toBe(true);
    const remoteAnswers = emitDialog(h, "confirm", "Fallback", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(dialogId, "desktop");
    await rejectDesktopPresentation(h, 0);

    expect(h.builtinCalls).toHaveLength(1);
    expect(h.relay.answer(dialogId, true, null)).toBe(true);
    expect(remoteAnswers).toEqual([[true, ""]]);
    expect(h.relay.ownsOpenDialogs).toBe(false);

    h.builtinCalls[0]?.answer(true, "");
    await h.builtinCalls[0]?.promise;

    expect(passThroughAnswers).toEqual([]);
    expect(h.opened).toMatchObject([
      { dialogId },
      { type: "alert", message: "Already open" },
    ]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
  });

  it("closes the box Electron shows for an alert from before a capture, and announces the alert once it closes", async () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "alert", "Opened in the gap", undefined);

    h.relay.engage();
    expect(h.builtinCalls[0]?.aborted).toBe(true);
    expect(h.relay.ownsOpenDialogs).toBe(false);
    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;

    expect(h.opened).toMatchObject([
      { type: "alert", message: "Opened in the gap" },
    ]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([]);
    const dialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(dialogId, "remote");
    expect(h.relay.answer(dialogId, true, null)).toBe(true);
    expect(answers).toEqual([[true, ""]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "host" }]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
  });

  it("dismisses an alert from before a capture when the page navigates while its box closes", async () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "alert", "Opened in the gap", undefined);
    h.relay.engage();

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);
    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;

    expect(answers).toEqual([[false, ""]]);
    expect(h.opened).toEqual([]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
  });

  it("gives an alert from before a capture and a later confirm both to the remote owner, and both to a desktop takeover", async () => {
    const h = setup(1);
    h.relay.install();
    const alertAnswers = emitDialog(h, "alert", "Opened in the gap", undefined);
    h.relay.engage();
    const confirmAnswers = emitDialog(h, "confirm", "Later", undefined);
    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;
    expect(h.opened.map(({ type }) => type)).toEqual(["confirm", "alert"]);
    const ids = h.opened.map(({ dialogId }) => dialogId);
    for (const dialogId of ids) h.relay.setOwner(dialogId, "remote");
    expect(h.builtinCalls).toHaveLength(1);
    expect(h.builtinCalls[0]?.aborted).toBe(true);
    expect(h.presentations).toEqual([]);

    for (const dialogId of ids) h.relay.setOwner(dialogId, "desktop");

    expect(h.presentations.map(({ dialogId }) => dialogId)).toEqual(ids);
    h.presentations[0]?.resolve(false);
    h.presentations[1]?.resolve(true);
    await h.presentations[1]?.promise;
    expect(alertAnswers).toEqual([[true, ""]]);
    expect(confirmAnswers).toEqual([[false, ""]]);
    expect(h.builtinCalls).toHaveLength(1);
  });

  it("gives the page an answer Electron's listener makes before it returns", () => {
    const h = setup(1);
    h.source.removeListener("-run-dialog", h.builtin);
    h.source.on("-run-dialog", async (_info, callback) => {
      if (typeof callback === "function") callback(false, "");
    });
    h.relay.install();

    const answers = emitDialog(h, "alert", "Dialogs are off", undefined);

    expect(answers).toEqual([[false, ""]]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
  });

  it("dismisses a pass-through alert whose box Electron fails to show", async () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "alert", "Presentation failed", undefined);

    expect(h.relay.ownsOpenDialogs).toBe(false);
    await rejectBuiltinPresentation(h, 0);

    expect(answers).toEqual([[false, ""]]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
  });

  it("keeps an engaged alert held by the relay without a pass-through box", () => {
    const h = setup(1);
    h.relay.install();
    h.relay.engage();
    emitDialog(h, "alert", "Remote-owned", undefined);

    expect(h.relay.ownsOpenDialogs).toBe(true);
    expect(h.opened).toMatchObject([
      { type: "alert", message: "Remote-owned" },
    ]);
    expect(h.builtinCalls).toEqual([]);
  });

  it("offers prompts only for the WebContents it is installed on", () => {
    const failed = setup(2);
    failed.relay.install();
    const h = setup(1);
    expect(relaysPagePrompts(h.source)).toBe(false);

    h.relay.install();

    expect(relaysPagePrompts(h.source)).toBe(true);
    expect(relaysPagePrompts(failed.source)).toBe(false);
  });

  it("gives a disposed guest's dialogs and prompts back to Electron", () => {
    const h = setup(1);
    h.relay.install();

    h.relay.dispose();

    expect(relaysPagePrompts(h.source)).toBe(false);
    expect(h.source.listeners("-run-dialog")).toEqual([h.builtin]);
    expect(h.source.listeners("-cancel-dialogs")).toEqual([h.electronCancel]);
    expect(h.source.listeners("did-start-navigation")).toEqual([]);
    const next = new NativeDialogRelay(h.source, h.port, () => "");
    expect(next.install()).toBe(true);
  });

  const PROMPT = {
    dialogType: "prompt",
    messageText: "Name?",
    defaultPromptText: "Ada",
  };

  it("reports a prompt with its default text and gives the page the remote answer", () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);
    expect(h.opened).toMatchObject([
      { type: "prompt", message: "Name?", defaultPrompt: "Ada" },
    ]);

    h.relay.setOwner(h.opened[0]?.dialogId ?? "", "remote");
    h.relay.answer(h.opened[0]?.dialogId ?? "", true, "Grace");

    expect(answers).toEqual([[true, "Grace"]]);
    expect(h.presentations).toEqual([]);
  });

  it("shows a prompt on the desktop and gives the page the person's text, engaged or not", async () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);
    expect(h.opened).toEqual([]);

    h.presentations[0]?.answer({ accepted: true, userInput: "Grace" });
    await vi.waitFor(() => expect(answers).toEqual([[true, "Grace"]]));
    expect(h.builtinCalls).toEqual([]);
  });

  it("moves a prompt already open on the desktop to a remote device that takes control, and back", async () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);
    const card = h.presentations[0];

    h.relay.engage();
    const dialogId = h.opened[0]?.dialogId ?? "";
    expect(h.opened).toMatchObject([
      { type: "prompt", message: "Name?", defaultPrompt: "Ada" },
    ]);
    expect(card?.signal.aborted).toBe(false);

    h.relay.setOwner(dialogId, "remote");
    expect(card?.signal.aborted).toBe(true);
    expect(h.inputHeld).toEqual([true]);

    h.relay.setOwner(dialogId, "desktop");
    expect(h.presentations).toHaveLength(2);
    expect(h.inputHeld).toEqual([true]);
    h.relay.setOwner(dialogId, "remote");
    h.relay.answer(dialogId, true, "Grace");

    expect(h.inputHeld).toEqual([true, false]);
    expect(answers).toEqual([[true, "Grace"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "host" }]);
  });

  it("releases the keyboard hold after the desktop answers the prompt it took over", async () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);
    const dialogId = h.opened[0]?.dialogId ?? "";

    h.relay.setOwner(dialogId, "remote");
    h.relay.setOwner(dialogId, "desktop");
    h.presentations[0]?.answer({ accepted: true, userInput: "Grace" });

    await vi.waitFor(() => expect(answers).toEqual([[true, "Grace"]]));
    expect(h.inputHeld).toEqual([true, false]);
    expect(h.presentations[0]?.signal.aborted).toBe(true);
  });

  it("keeps a prompt on the desktop when an owner verdict comes after the capture ended", () => {
    const h = setup(1);
    h.relay.install();
    emitDialog(h, "prompt", "Name?", PROMPT);
    h.relay.engage();
    const dialogId = h.opened[0]?.dialogId ?? "";

    h.relay.disengage();
    h.relay.setOwner(dialogId, "remote");

    expect(h.presentations[0]?.signal.aborted).toBe(false);
    expect(h.inputHeld).toEqual([]);
  });

  it.each(["alert", "confirm"])(
    "moves a desktop %s to a remote device that takes control, and back when the desktop takes over",
    async (type) => {
      const h = setup(1);
      h.relay.engage();
      const answers = emitDialog(h, type, "Sure?", undefined);
      const dialogId = h.opened[0]?.dialogId ?? "";
      h.relay.setOwner(dialogId, "desktop");
      const box = h.presentations[0];

      h.relay.setOwner(dialogId, "remote");
      expect(box?.signal.aborted).toBe(true);
      expect(h.inputHeld).toEqual([true]);

      h.relay.setOwner(dialogId, "desktop");
      expect(h.presentations).toHaveLength(2);
      expect(h.inputHeld).toEqual([true, false]);
      h.presentations[1]?.resolve(true);
      await h.presentations[1]?.promise;
      expect(answers).toEqual([[true, ""]]);
      expect(h.closed).toEqual([
        { dialogId, accepted: true, owner: "desktop" },
      ]);
    },
  );

  it("closes Electron's fallback box for a dialog a remote device takes, and shows it again on the desktop when the capture ends", async () => {
    const h = setup(1);
    const { answers } = await remoteTakesFallback(h);

    expect(h.builtinCalls[0]?.aborted).toBe(true);
    expect(h.inputHeld).toEqual([true]);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([]);
    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;

    h.relay.disengage();

    expect(h.inputHeld).toEqual([true, false]);
    expect(h.presentations).toHaveLength(2);
    h.presentations[1]?.resolve(true);
    await h.presentations[1]?.promise;
    expect(answers).toEqual([[true, ""]]);
  });

  it.each<{
    readonly back: string;
    readonly run: (h: DialogHarness, dialogId: string) => void;
  }>([
    {
      back: "the desktop takes over",
      run: (h, dialogId) => h.relay.setOwner(dialogId, "desktop"),
    },
    { back: "the capture ends", run: (h) => h.relay.disengage() },
  ])(
    "shows no second Electron box while the one a remote device took is closing, when $back and the desktop's box fails",
    async ({ run }) => {
      const h = setup(1);
      const { dialogId } = await remoteTakesFallback(h);

      run(h, dialogId);
      await rejectDesktopPresentation(h, 1);

      expect(h.builtinCalls).toHaveLength(1);
      h.builtinCalls[0]?.resolve();
      await h.builtinCalls[0]?.promise;
      expect(h.presentations).toHaveLength(3);
      expect(h.presentations[2]?.dialogId).toBe(dialogId);
    },
  );

  it("keeps a remote-owned dialog off the desktop when its moved fallback box fails late, and frees Electron's slot", async () => {
    vi.useFakeTimers();
    const h = setup(1);
    const { answers, dialogId } = await remoteTakesFallback(h);

    h.builtinCalls[0]?.reject(new Error("fixture late failure"));
    await h.builtinCalls[0]?.promise.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS);

    expect(h.presentations).toHaveLength(1);
    expect(h.inputHeld).toEqual([true]);
    h.relay.setOwner(dialogId, "desktop");
    await rejectDesktopPresentation(h, 1);
    expect(h.builtinCalls).toHaveLength(2);
    h.builtinCalls[1]?.answer(true, "");
    expect(answers).toEqual([[true, ""]]);
  });

  it.each<{ readonly gap: string; readonly run: (h: DialogHarness) => void }>([
    { gap: "is up", run: () => undefined },
    {
      gap: "is closing after a capture began and ended",
      run: (h) => {
        h.relay.engage();
        h.relay.disengage();
      },
    },
  ])(
    "shows a second alert on the desktop while Electron's box for the first $gap",
    async ({ run }) => {
      const h = setup(1);
      h.relay.install();
      emitDialog(h, "alert", "First", undefined);
      run(h);

      const secondAnswers = emitDialog(h, "alert", "Second", undefined);

      expect(h.builtinCalls).toHaveLength(1);
      expect(h.presentations).toHaveLength(1);
      h.presentations[0]?.resolve(true);
      await h.presentations[0]?.promise;
      expect(secondAnswers).toEqual([[true, ""]]);
    },
  );

  it.each<{
    readonly meanwhile: string;
    readonly run: (h: DialogHarness) => void;
  }>([
    { meanwhile: "nothing else happens", run: () => undefined },
    {
      meanwhile: "a subframe's navigation is ready to commit",
      run: (h) =>
        h.source.emit(
          "-ready-to-commit-navigation",
          {},
          "https://a.test/frame",
          false,
          false,
        ),
    },
    {
      meanwhile: "the page only started a navigation",
      run: (h) =>
        h.source.emit(
          "did-start-navigation",
          {},
          "https://a.test/",
          false,
          true,
        ),
    },
  ])(
    "hands an alert whose box closes after the relay is gone back to Electron's own listener when $meanwhile",
    async ({ run }) => {
      const h = setup(1);
      h.relay.install();
      const answers = emitDialog(h, "alert", "Opened in the gap", undefined);
      h.relay.engage();
      h.relay.dispose();

      run(h);
      h.builtinCalls[0]?.resolve();
      await h.builtinCalls[0]?.promise;

      expect(h.builtinCalls[1]?.info).toBe(h.builtinCalls[0]?.info);
      h.builtinCalls[1]?.answer(true, "");
      expect(answers).toEqual([[true, ""]]);
      expect(h.opened).toEqual([]);
    },
  );

  it.each<{
    readonly abandon: string;
    readonly run: (h: DialogHarness) => void;
    readonly answered: unknown[][];
  }>([
    {
      abandon: "Chromium cancels its dialogs",
      run: (h) => h.source.emit("-cancel-dialogs"),
      answered: [],
    },
    {
      abandon: "the page's navigation is ready to commit",
      run: (h) =>
        h.source.emit(
          "-ready-to-commit-navigation",
          {},
          "https://a.test/",
          false,
          true,
        ),
      answered: [[false, ""]],
    },
  ])(
    "shows nothing again for an alert whose box closes after the relay is gone, when $abandon first",
    async ({ run, answered }) => {
      const h = setup(1);
      h.relay.install();
      const answers = emitDialog(h, "alert", "Opened in the gap", undefined);
      h.relay.engage();
      h.relay.dispose();

      run(h);
      h.builtinCalls[0]?.resolve();
      await h.builtinCalls[0]?.promise;

      expect(h.builtinCalls).toHaveLength(1);
      expect(answers).toEqual(answered);
      expect(h.source.listeners("-cancel-dialogs")).toEqual([h.electronCancel]);
      expect(h.source.listeners("-ready-to-commit-navigation")).toEqual([]);
    },
  );

  it("drops an alert whose box closes after the relay and its guest are gone", async () => {
    const h = setup(1);
    h.relay.install();
    emitDialog(h, "alert", "Opened in the gap", undefined);
    h.relay.engage();
    h.relay.dispose();
    h.source.destroyed = true;

    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;

    expect(h.builtinCalls).toHaveLength(1);
  });

  it("tries a prompt again that could not be shown, and never hands it to Electron", async () => {
    vi.useFakeTimers();
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);

    await rejectDesktopPresentation(h, 0);
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS);

    expect(h.builtinCalls).toEqual([]);
    expect(answers).toEqual([]);
    expect(h.presentations).toHaveLength(2);
  });

  it("leaves alerts and confirms to Electron until a remote device may answer them", () => {
    const h = setup(1);
    h.relay.install();

    const answers = emitDialog(h, "confirm", "Sure?", undefined);
    expect(h.builtinCalls).toHaveLength(1);
    h.builtinCalls[0]?.answer(true, "");
    expect(answers).toEqual([[true, ""]]);

    h.relay.engage();
    emitDialog(h, "confirm", "Sure?", undefined);
    expect(h.builtinCalls).toHaveLength(1);
    expect(h.opened).toHaveLength(1);
  });

  it("leaves an open Electron box answering its page once the relay is disposed", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "confirm", "Still here?", undefined);
    expect(h.builtinCalls).toHaveLength(1);

    h.relay.dispose();
    h.source.emit(
      "-ready-to-commit-navigation",
      {},
      "https://a.test/",
      false,
      true,
    );
    h.builtinCalls[0]?.answer(true, "");

    expect(answers).toEqual([[true, ""]]);
  });

  it("dismisses a dialog Electron's box shows when the page navigates, and ignores the box's late answer", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "confirm", "Leave?", undefined);
    expect(h.builtinCalls).toHaveLength(1);

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([[false, ""]]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
    expect(h.opened).toEqual([]);
    expect(h.closed).toEqual([]);

    // Electron's real callback throws when called a second time.
    h.builtinCalls[0]?.answer(true, "");
    expect(answers).toEqual([[false, ""]]);
  });

  it("keeps an answered passed-through callback settled when navigation starts", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "confirm", "Already answered?", undefined);
    h.builtinCalls[0]?.answer(true, "");

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([[true, ""]]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(0);
  });

  it.each([
    { path: "passed-through", engaged: false, electronBoxesClosed: 1 },
    {
      path: "held while awaiting an owner",
      engaged: true,
      electronBoxesClosed: 0,
    },
  ])(
    "dismisses a dialog that opens during navigation when it is ready to commit ($path)",
    ({ engaged, electronBoxesClosed }) => {
      const h = setup(1);
      h.relay.install();
      if (engaged) h.relay.engage();

      h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);
      const answers = emitDialog(h, "confirm", "Leave?", undefined);

      h.source.emit(
        "-ready-to-commit-navigation",
        {},
        "https://a.test/",
        false,
        true,
      );

      expect(answers).toEqual([[false, ""]]);
      expect(
        h.source.emitted.filter((event) => event === "-cancel-dialogs"),
      ).toHaveLength(electronBoxesClosed);
      if (engaged) {
        expect(h.closed).toEqual([
          {
            dialogId: h.opened[0]?.dialogId,
            accepted: false,
            owner: "page",
          },
        ]);
      } else {
        expect(h.opened).toEqual([]);
        expect(h.closed).toEqual([]);
      }
    },
  );

  it.each([
    { path: "passed-through", engaged: false },
    { path: "held while awaiting an owner", engaged: true },
  ])(
    "answers a dialog that opens after navigation is ready to commit without presenting it ($path)",
    ({ engaged }) => {
      const h = setup(1);
      h.relay.install();
      if (engaged) h.relay.engage();

      h.source.emit(
        "-ready-to-commit-navigation",
        {},
        "https://a.test/",
        false,
        true,
      );
      const answers = emitDialog(h, "confirm", "Commit is waiting", undefined);

      expect(answers).toEqual([[false, ""]]);
      expect(h.builtinCalls).toEqual([]);
      expect(h.presentations).toEqual([]);
      expect(h.opened).toEqual([]);
      expect(h.closed).toEqual([]);
    },
  );

  it.each([
    {
      event: "did-navigate",
      resolve: (h: DialogHarness) =>
        h.source.emit("did-navigate", {}, "https://a.test/", 200, "OK"),
    },
    {
      event: "did-fail-provisional-load",
      resolve: (h: DialogHarness) =>
        h.source.emit(
          "did-fail-provisional-load",
          {},
          -3,
          "ERR_ABORTED",
          "https://a.test/",
          true,
          1,
          2,
        ),
    },
    {
      event: "did-stop-loading",
      resolve: (h: DialogHarness) => h.source.emit("did-stop-loading"),
    },
    {
      event: "render-process-gone",
      resolve: (h: DialogHarness) => h.source.emit("render-process-gone", {}),
    },
  ])(
    "returns passed-through dialogs to Electron after $event resolves the navigation window",
    ({ resolve }) => {
      const h = setup(1);
      h.relay.install();
      h.source.emit(
        "-ready-to-commit-navigation",
        {},
        "https://a.test/",
        false,
        true,
      );

      resolve(h);
      const answers = emitDialog(h, "confirm", "After navigation", undefined);

      expect(h.builtinCalls).toHaveLength(1);
      expect(answers).toEqual([]);
    },
  );

  it("keeps the navigation window through a subframe provisional-load failure", () => {
    const h = setup(1);
    h.relay.install();
    h.source.emit(
      "-ready-to-commit-navigation",
      {},
      "https://a.test/",
      false,
      true,
    );
    h.source.emit(
      "did-fail-provisional-load",
      {},
      -3,
      "ERR_ABORTED",
      "https://a.test/frame",
      false,
      1,
      2,
    );

    const answers = emitDialog(h, "confirm", "Still waiting", undefined);

    expect(answers).toEqual([[false, ""]]);
    expect(h.builtinCalls).toEqual([]);
    expect(h.presentations).toEqual([]);
    expect(h.opened).toEqual([]);
    expect(h.closed).toEqual([]);
  });

  it.each([
    { navigation: "a subframe's", isInPlace: false, isMainFrame: false },
    { navigation: "an in-page", isInPlace: true, isMainFrame: true },
  ])(
    "does not open a navigation window for $navigation ready-to-commit",
    ({ isInPlace, isMainFrame }) => {
      const h = setup(1);
      h.relay.install();
      h.source.emit(
        "-ready-to-commit-navigation",
        {},
        "https://a.test/#x",
        isInPlace,
        isMainFrame,
      );

      const answers = emitDialog(
        h,
        "confirm",
        "After non-navigation",
        undefined,
      );

      expect(h.builtinCalls).toHaveLength(1);
      expect(answers).toEqual([]);
    },
  );

  it("reports a dialog and holds it until the desktop owner presents it", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "confirm", "Continue?", undefined);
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
    const callbackAnswer = emitDialog(h, "confirm", "hello", undefined);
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
    emitDialog(h, "alert", "hello", undefined);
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
    emitDialog(h, "alert", "hello", undefined);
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
    const answers = emitDialog(h, "alert", "hello", undefined);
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
    const answers = emitDialog(h, "alert", "hello", undefined);
    h.source.emit("-cancel-dialogs");
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([
      { dialogId: h.opened[0]?.dialogId, accepted: false, owner: "page" },
    ]);
  });

  it.each<{
    readonly end: string;
    readonly run: (h: DialogHarness, dialogId: string) => void;
  }>([
    {
      end: "the desktop becomes its owner",
      run: (h, dialogId) => h.relay.setOwner(dialogId, "desktop"),
    },
    {
      end: "the remote owner answers",
      run: (h, dialogId) => h.relay.answer(dialogId, true, null),
    },
    {
      end: "the page cancels it",
      run: (h) => h.source.emit("-cancel-dialogs"),
    },
    { end: "the last viewer leaves", run: (h) => h.relay.disengage() },
    { end: "the guest goes", run: (h) => h.relay.dispose() },
  ])("reports a dialog remotely held until $end", ({ run }) => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "confirm", "Held?", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    expect(h.inputHeld).toEqual([]);

    h.relay.setOwner(dialogId, "remote");
    expect(h.inputHeld).toEqual([true]);

    run(h, dialogId);
    expect(h.inputHeld).toEqual([true, false]);
  });

  it("reports a remote hold until the last of several dialogs leaves the remote owner", () => {
    const h = setup(1);
    h.relay.engage();
    for (const message of ["first", "second", "third"]) {
      emitDialog(h, "confirm", message, undefined);
    }
    const [first, second, third] = h.opened.map(({ dialogId }) => dialogId);

    h.relay.setOwner(first, "remote");
    h.relay.setOwner(second, "remote");
    h.relay.setOwner(third, "desktop");
    h.relay.answer(first, true, null);
    h.presentations[0]?.resolve(true);
    expect(h.inputHeld).toEqual([true]);

    h.relay.setOwner(second, "desktop");
    expect(h.inputHeld).toEqual([true, false]);
  });

  it("reports nothing held remotely for a dialog the desktop owns from the start", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "confirm", "Yours?", undefined);

    h.relay.setOwner(h.opened[0]?.dialogId ?? "", "desktop");
    h.presentations[0]?.resolve(true);

    expect(h.inputHeld).toEqual([]);
  });

  it("moves pending dialogs to desktop presentation when disengaged", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello", undefined);
    h.relay.disengage();
    expect(h.presentations).toHaveLength(1);
    expect(h.presentations[0]?.signal.aborted).toBe(false);
  });

  it("gives later dialogs back to Electron once disengaged, while one is still open", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "hello", undefined);
    h.relay.disengage();

    emitDialog(h, "alert", "later", undefined);

    expect(h.presentations).toHaveLength(1);
    expect(h.builtinCalls).toHaveLength(1);
  });

  it("keeps a dialog opened once disengaged out of Electron's box while a fallback holds it", async () => {
    const h = setup(1);
    h.relay.engage();
    const fallbackAnswers = emitDialog(h, "confirm", "Fallback", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, dialogId);
    h.relay.disengage();

    const laterAnswers = emitDialog(h, "alert", "Later", undefined);

    expect(h.builtinCalls).toHaveLength(1);
    expect(h.presentations).toHaveLength(2);
    expect(h.relay.answer(dialogId, true, null)).toBe(true);
    expect(fallbackAnswers).toEqual([[true, ""]]);
    expect(laterAnswers).toEqual([]);

    h.relay.engage();
    expect(h.opened).toMatchObject([{ dialogId }, { message: "Later" }]);
    expect(h.relay.ownsOpenDialogs).toBe(true);

    h.presentations[1]?.resolve(true);
    await h.presentations[1]?.promise;
    expect(laterAnswers).toEqual([[true, ""]]);
  });

  it("announces a system box the desktop still shows from an earlier capture again, under its own id", () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "alert", "Shown on the desktop", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(dialogId, "desktop");
    h.relay.disengage();

    h.relay.engage();

    expect(h.opened.map((dialog) => dialog.dialogId)).toEqual([
      dialogId,
      dialogId,
    ]);
    expect(h.relay.ownsOpenDialogs).toBe(true);
    expect(h.presentations[0]?.signal.aborted).toBe(false);
  });

  it("hands a failed desktop presentation to Electron with its original info and waits for the callback", async () => {
    const h = setup(1);
    h.relay.engage();
    const info = { dialogType: "confirm", messageText: "Use original info" };
    const answers = emitDialog(h, "confirm", "Use original info", info);
    const dialogId = h.opened[0]?.dialogId ?? "";

    await failDesktopPresentation(h, dialogId);

    expect(h.builtinCalls[0]?.info).toBe(info);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([]);

    h.builtinCalls[0]?.answer(true, "desktop answer");
    expect(answers).toEqual([[true, "desktop answer"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "desktop" }]);
  });

  it("lets a remote answer close Electron's box without reporting a page cancellation", async () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(
      h,
      "confirm",
      "Remote can still answer",
      undefined,
    );
    const dialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, dialogId);

    const secondAnswers = emitDialog(
      h,
      "alert",
      "Keep this one pending",
      undefined,
    );
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "remote");

    expect(h.relay.answer(dialogId, true, "remote answer")).toBe(true);
    expect(answers).toEqual([[true, "remote answer"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "host" }]);
    expect(secondAnswers).toEqual([]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
  });

  it.each([
    { held: "awaiting an owner", own: () => undefined },
    {
      held: "by a remote owner",
      own: (h: DialogHarness, id: string) => h.relay.setOwner(id, "remote"),
    },
    {
      held: "on the desktop",
      own: (h: DialogHarness, id: string) => h.relay.setOwner(id, "desktop"),
    },
  ])("dismisses a dialog held $held when the page navigates", ({ own }) => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "confirm", "Leave?", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    own(h, dialogId);

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([[false, ""]]);
    expect(h.closed).toEqual([{ dialogId, accepted: false, owner: "page" }]);
    expect(h.presentations.every(({ signal }) => signal.aborted)).toBe(true);
    expect(h.inputHeld.at(-1) ?? false).toBe(false);
  });

  it("closes Electron's box for a dialog dismissed by a navigation", async () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "confirm", "Leave?", undefined);
    await failDesktopPresentation(h, h.opened[0]?.dialogId ?? "");

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([[false, ""]]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
  });

  it("shows no waiting dialog on its way out when a navigation dismisses them all", async () => {
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "First", undefined);
    await failDesktopPresentation(h, h.opened[0]?.dialogId ?? "");
    const secondAnswers = emitDialog(h, "alert", "Second", undefined);
    h.relay.setOwner(h.opened[1]?.dialogId ?? "", "desktop");
    await rejectDesktopPresentation(h, 1);

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(firstAnswers).toEqual([[false, ""]]);
    expect(secondAnswers).toEqual([[false, ""]]);
    expect(h.presentations).toHaveLength(2);
    expect(h.builtinCalls).toHaveLength(1);
  });

  it.each([
    { navigation: "a subframe's", inPlace: false, mainFrame: false },
    { navigation: "an in-page", inPlace: true, mainFrame: true },
  ])(
    "keeps a held dialog open through $navigation navigation",
    ({ inPlace, mainFrame }) => {
      const h = setup(1);
      h.relay.engage();
      const answers = emitDialog(h, "confirm", "Stay?", undefined);

      h.source.emit(
        "did-start-navigation",
        {},
        "https://a.test/#x",
        inPlace,
        mainFrame,
      );

      expect(answers).toEqual([]);
      expect(h.closed).toEqual([]);
    },
  );

  it.each([
    {
      navigation: "a subframe's",
      event: "did-start-navigation",
      inPlace: false,
      mainFrame: false,
    },
    {
      navigation: "an in-page",
      event: "did-start-navigation",
      inPlace: true,
      mainFrame: true,
    },
    {
      navigation: "a subframe's ready-to-commit",
      event: "-ready-to-commit-navigation",
      inPlace: false,
      mainFrame: false,
    },
    {
      navigation: "an in-page ready-to-commit",
      event: "-ready-to-commit-navigation",
      inPlace: true,
      mainFrame: true,
    },
  ])(
    "keeps a passed-through dialog open through $navigation navigation",
    ({ event, inPlace, mainFrame }) => {
      const h = setup(1);
      h.relay.install();
      const answers = emitDialog(h, "confirm", "Stay?", undefined);

      h.source.emit(event, {}, "https://a.test/#x", inPlace, mainFrame);

      expect(answers).toEqual([]);
      expect(
        h.source.emitted.filter((event) => event === "-cancel-dialogs"),
      ).toHaveLength(0);
      expect(h.opened).toEqual([]);
      expect(h.closed).toEqual([]);
    },
  );

  it("does not answer or cancel a passed-through dialog Chromium already canceled", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "confirm", "Canceled by page", undefined);

    h.source.emit("-cancel-dialogs");
    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
    expect(h.opened).toEqual([]);
    expect(h.closed).toEqual([]);
  });

  it("waits for a passed-through Electron box to close before handing off a failed desktop dialog", async () => {
    const h = setup(1);
    h.relay.install();
    emitDialog(h, "confirm", "First", undefined);
    h.relay.engage();
    emitDialog(h, "confirm", "Second", undefined);
    const secondDialogId = h.opened[0]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 0);

    expect(h.builtinCalls).toHaveLength(1);
    h.builtinCalls[0]?.resolve();
    await h.builtinCalls[0]?.promise;

    expect(h.presentations).toHaveLength(2);
    expect(h.presentations[1]?.dialogId).toBe(secondDialogId);
  });

  it("dismisses a prompt shown on the desktop when the page navigates", () => {
    const h = setup(1);
    h.relay.install();
    const answers = emitDialog(h, "prompt", "Name?", PROMPT);

    h.source.emit("did-start-navigation", {}, "https://a.test/", false, true);

    expect(answers).toEqual([[false, ""]]);
    expect(h.presentations[0]?.signal.aborted).toBe(true);
  });

  it("rejects a late remote answer after Electron's desktop callback wins", async () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "confirm", "Desktop wins", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, dialogId);

    h.builtinCalls[0]?.answer(false, "desktop declined");

    expect(answers).toEqual([[false, "desktop declined"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: false, owner: "desktop" }]);
    expect(h.relay.answer(dialogId, true, "late remote answer")).toBe(false);
    expect(h.closed).toHaveLength(1);
    expect(h.source.emitted).not.toContain("-cancel-dialogs");
  });

  it("keeps the dialog held when Electron's fallback promise rejects", async () => {
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "confirm", "Fallback can retry", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, dialogId);

    await rejectBuiltinPresentation(h, 0);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([]);

    h.relay.setOwner(dialogId, "desktop");
    expect(h.presentations).toHaveLength(2);
    expect(h.presentations[1]?.dialogId).toBe(dialogId);
  });

  it("retries double presentation failures with a growing delay capped at 30000 ms", async () => {
    vi.useFakeTimers();
    const h = setup(1);
    h.relay.engage();
    const answers = emitDialog(h, "confirm", "Retry with backoff", undefined);
    const dialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, dialogId);

    const delays = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000];
    for (const [failureIndex, delay] of delays.entries()) {
      await rejectBuiltinPresentation(h, failureIndex);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(h.presentations).toHaveLength(failureIndex + 1);
      await vi.advanceTimersByTimeAsync(1);
      expect(h.presentations).toHaveLength(failureIndex + 2);
      expect(h.presentations.at(-1)?.dialogId).toBe(dialogId);
      await rejectDesktopPresentation(h, failureIndex + 1);
      expect(h.builtinCalls).toHaveLength(failureIndex + 2);
    }
    expect(delays.at(-1)).toBe(DIALOG_PRESENT_RETRY_MAX_MS);
    expect(delays[0]).toBe(DIALOG_PRESENT_RETRY_MS);
    expect(answers).toEqual([]);
  });

  it("presents a slot waiter immediately and retries the failed dialog after 1000 ms", async () => {
    vi.useFakeTimers();
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "First retry", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    emitDialog(h, "alert", "Wait for Electron's slot", undefined);
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);
    expect(h.presentations).toHaveLength(2);

    await rejectBuiltinPresentation(h, 0);
    expect(h.presentations).toHaveLength(3);
    expect(h.presentations[2]?.dialogId).toBe(secondDialogId);
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS - 1);
    expect(h.presentations).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.presentations).toHaveLength(4);
    expect(h.presentations[3]?.dialogId).toBe(firstDialogId);
    expect(firstAnswers).toEqual([]);
  });

  it("clears a presentation retry when a remote owner answers", async () => {
    vi.useFakeTimers();
    const { h, answers, dialogId } = await pendingRetry();

    expect(h.relay.answer(dialogId, true, "remote answer")).toBe(true);
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS);

    expect(h.presentations).toHaveLength(1);
    expect(answers).toEqual([[true, "remote answer"]]);
    expect(h.closed).toEqual([{ dialogId, accepted: true, owner: "host" }]);
  });

  it("clears a presentation retry when Chromium cancels dialogs", async () => {
    vi.useFakeTimers();
    const { h, answers } = await pendingRetry();

    h.source.emit("-cancel-dialogs");
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS);

    expect(h.presentations).toHaveLength(1);
    expect(answers).toEqual([]);
    expect(h.closed).toEqual([
      { dialogId: h.opened[0]?.dialogId, accepted: false, owner: "page" },
    ]);
  });

  it("clears a presentation retry when the relay is disposed", async () => {
    vi.useFakeTimers();
    const { h } = await pendingRetry();

    h.relay.dispose();
    await vi.advanceTimersByTimeAsync(DIALOG_PRESENT_RETRY_MS);

    expect(h.presentations).toHaveLength(1);
  });

  it("waits for the built-in slot before presenting a second failed dialog", async () => {
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "First", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    const secondAnswers = emitDialog(h, "alert", "Second", undefined);
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);

    expect(h.builtinCalls).toHaveLength(1);
    expect(firstAnswers).toEqual([]);
    expect(secondAnswers).toEqual([]);
    h.builtinCalls[0]?.answer(true, "first answered");

    expect(firstAnswers).toEqual([[true, "first answered"]]);
    expect(h.closed).toEqual([
      { dialogId: firstDialogId, accepted: true, owner: "desktop" },
    ]);
    expect(h.presentations).toHaveLength(3);
    expect(h.presentations[2]?.dialogId).toBe(secondDialogId);
  });

  it("presents the next waiting dialog after a remote answer closes Electron's box", async () => {
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "Box is visible", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    const secondAnswers = emitDialog(h, "alert", "Waiting for box", undefined);
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);
    expect(h.builtinCalls).toHaveLength(1);

    expect(h.relay.answer(firstDialogId, true, "remote answer")).toBe(true);

    expect(firstAnswers).toEqual([[true, "remote answer"]]);
    expect(secondAnswers).toEqual([]);
    expect(h.closed).toEqual([
      { dialogId: firstDialogId, accepted: true, owner: "host" },
    ]);
    expect(
      h.source.emitted.filter((event) => event === "-cancel-dialogs"),
    ).toHaveLength(1);
    expect(h.presentations).toHaveLength(3);
    expect(h.presentations[2]?.dialogId).toBe(secondDialogId);
  });

  it("presents every timerless waiter when Electron's dialog settles", async () => {
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "Electron slot", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    emitDialog(h, "alert", "Second waits", undefined);
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);

    const thirdAnswers = emitDialog(h, "alert", "Third waits", undefined);
    const thirdDialogId = h.opened[2]?.dialogId ?? "";
    h.relay.setOwner(thirdDialogId, "desktop");
    await rejectDesktopPresentation(h, 2);
    expect(h.builtinCalls).toHaveLength(1);

    h.builtinCalls[0]?.answer(true, "Electron accepted");

    expect(firstAnswers).toEqual([[true, "Electron accepted"]]);
    expect(
      h.presentations.slice(3).map((presentation) => presentation.dialogId),
    ).toEqual([secondDialogId, thirdDialogId]);
    h.presentations[3]?.resolve(true);
    await vi.waitFor(() =>
      expect(h.closed).toContainEqual({
        dialogId: secondDialogId,
        accepted: true,
        owner: "desktop",
      }),
    );
    expect(thirdAnswers).toEqual([]);
    h.presentations[4]?.resolve(false);
    await vi.waitFor(() =>
      expect(h.closed).toContainEqual({
        dialogId: thirdDialogId,
        accepted: false,
        owner: "desktop",
      }),
    );
  });

  it("wakes a slot waiter when another custom dialog settles", async () => {
    const h = setup(1);
    h.relay.engage();
    const firstAnswers = emitDialog(h, "confirm", "Electron slot", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    emitDialog(h, "alert", "Waiting for a custom answer", undefined);
    const waitingDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(waitingDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);

    emitDialog(h, "alert", "Custom box can answer", undefined);
    const customDialogId = h.opened[2]?.dialogId ?? "";
    h.relay.setOwner(customDialogId, "desktop");
    expect(h.presentations[2]?.dialogId).toBe(customDialogId);
    h.presentations[2]?.resolve(true);
    await vi.waitFor(() =>
      expect(h.closed).toContainEqual({
        dialogId: customDialogId,
        accepted: true,
        owner: "desktop",
      }),
    );

    expect(h.presentations[3]?.dialogId).toBe(waitingDialogId);
    h.presentations[3]?.resolve(false);
    h.builtinCalls[0]?.answer(false, "Electron declined");
    await vi.waitFor(() =>
      expect(h.closed).toContainEqual({
        dialogId: waitingDialogId,
        accepted: false,
        owner: "desktop",
      }),
    );
    expect(firstAnswers).toEqual([[false, "Electron declined"]]);
  });

  it("lets a remote answer settle an unpresented dialog without emitting cancel", async () => {
    const h = setup(1);
    h.relay.engage();
    emitDialog(h, "confirm", "Box is visible", undefined);
    const firstDialogId = h.opened[0]?.dialogId ?? "";
    await failDesktopPresentation(h, firstDialogId);

    const secondAnswers = emitDialog(h, "alert", "Not in a box", undefined);
    const secondDialogId = h.opened[1]?.dialogId ?? "";
    h.relay.setOwner(secondDialogId, "desktop");
    await rejectDesktopPresentation(h, 1);
    expect(h.builtinCalls).toHaveLength(1);

    expect(h.relay.answer(secondDialogId, false, null)).toBe(true);

    expect(secondAnswers).toEqual([[false, ""]]);
    expect(h.closed).toEqual([
      { dialogId: secondDialogId, accepted: false, owner: "host" },
    ]);
    expect(h.source.emitted).not.toContain("-cancel-dialogs");
  });
});
