import { FIELD_SAMPLE as sample } from "./input-event-fixtures";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserCdpTextEditOperation } from "@traycer/protocol/host/browser/cdp-contracts";
import type { BrowserCdpInputCommand } from "../browser-view-agent-focus";
import {
  BROWSER_FIELD_READER_BINDING,
  BROWSER_FIELD_READER_OBSERVE,
  BROWSER_FIELD_READER_SOURCE,
  BROWSER_FIELD_READER_START,
  BROWSER_FIELD_READER_STOP,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";
import * as inputTurn from "../browser-input-turn";
import { BrowserFieldObserver } from "../browser-field-observer";
import type { BrowserFieldSubscription } from "../browser-field-observer";
import type { BrowserDebugSession } from "../../debug/browser-debug-session";
import { createHarness } from "../../debug/__tests__/browser-debug-session-test-support";
import type { FakeDebugger } from "../../debug/__tests__/browser-debug-session-test-support";

const logger = vi.hoisted(() => ({ entries: [] as string[] }));

vi.mock("../../../app/logger", () => ({
  log: {
    info: (...args: unknown[]) => logger.entries.push(JSON.stringify(args)),
    warn: (...args: unknown[]) => logger.entries.push(JSON.stringify(args)),
  },
  describeLogError: (error: unknown) => String(error),
}));

const ROOT_TARGET = { kind: "root" } as const;
const require = createRequire(import.meta.url);
const runFile = promisify(execFile);
const successfulStopResponse = { result: { type: "undefined" } } as const;
const MOUSE_PRESS: BrowserCdpInputCommand = {
  kind: "cdpDispatchPointerEvent",
  type: "mousePressed",
  x: 1,
  y: 2,
  button: "left",
  buttons: 1,
  modifiers: 0,
  clickCount: 1,
  deltaX: null,
  deltaY: null,
  frameDocument: null,
};
const TOUCH_START: BrowserCdpInputCommand = {
  kind: "cdpDispatchTouchEvent",
  type: "touchStart",
  touchPoints: [{ x: 1, y: 2, id: 0 }],
  modifiers: null,
  timestamp: null,
  frameDocument: null,
};

function keyCommand(type: "keyDown" | "keyUp"): BrowserCdpInputCommand {
  return {
    kind: "cdpDispatchKeyEvent",
    type,
    key: "Delete",
    code: "Delete",
    text: null,
    modifiers: 0,
    unmodifiedText: null,
    windowsVirtualKeyCode: 46,
    location: 0,
    isKeypad: false,
    autoRepeat: false,
    commands: [],
  };
}

function composingEdit(
  targetToken: string,
  text: string,
): Extract<BrowserCdpTextEditOperation, { kind: "edit" }> {
  return {
    kind: "edit",
    documentToken: "document-1",
    targetToken,
    deleteBefore: 0,
    deleteAfter: 0,
    replaceComposing: true,
    expectedSelection: null,
    text,
    composing: true,
  };
}

interface SubscribedReader {
  readonly ready: Promise<boolean>;
  readonly samples: BrowserFieldReaderSample[];
  readonly observationGenerations: number[];
  readonly readinessNotifications: boolean[];
  readonly subscription: BrowserFieldSubscription;
  waitForSamples(count: number): Promise<void>;
}

function subscribe(observer: BrowserFieldObserver): SubscribedReader {
  const samples: BrowserFieldReaderSample[] = [];
  const observationGenerations: number[] = [];
  const readinessNotifications: boolean[] = [];
  const sampleWaiters: Array<() => void> = [];
  let resolveReady!: (supported: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  const subscription = observer.subscribe(
    (nextSample, observationGeneration) => {
      samples.push(nextSample);
      observationGenerations.push(observationGeneration);
      for (const resolve of sampleWaiters.splice(0)) resolve();
    },
    (supported) => {
      readinessNotifications.push(supported);
      resolveReady(supported);
    },
  );
  return {
    ready,
    samples,
    observationGenerations,
    readinessNotifications,
    subscription,
    waitForSamples: async (count) => {
      while (samples.length < count)
        await new Promise<void>((resolve) => sampleWaiters.push(resolve));
    },
  };
}

function setup(executionContextId: number) {
  const harness = createHarness();
  harness.webContents.debugger.responses.set("Page.getFrameTree", {
    frameTree: { frame: { id: "main-frame" } },
  });
  harness.webContents.debugger.responses.set("Page.createIsolatedWorld", {
    executionContextId,
  });
  harness.webContents.debugger.responses.set("Runtime.evaluate", {
    result: { value: sample },
  });
  harness.webContents.debugger.responses.set(
    `Runtime.evaluate:${BROWSER_FIELD_READER_STOP}`,
    successfulStopResponse,
  );
  return { ...harness, observer: new BrowserFieldObserver(harness.session) };
}

type ReportedField = {
  readonly session: BrowserDebugSession;
  readonly observer: BrowserFieldObserver;
  readonly reader: SubscribedReader;
  readonly page: FakeDebugger;
  readonly field: FieldModel;
};

/** Settles with `"pending"` after the work already queued has run, never on a clock. */
async function answeredAtOnce<T>(answer: Promise<T>): Promise<T | "pending"> {
  return Promise.race([
    answer,
    new Promise<"pending">((resolve) => {
      setTimeout(() => resolve("pending"), 0);
    }),
  ]);
}

/** A quiet reader answers every field command at once as a changed target, with no sample. */
async function expectFieldCommandsRefused(h: {
  readonly session: BrowserDebugSession;
}): Promise<void> {
  const operations = [
    {
      kind: "edit",
      documentToken: sample.documentToken,
      targetToken: sample.targetToken ?? "",
      deleteBefore: 0,
      deleteAfter: 0,
      replaceComposing: false,
      expectedSelection: null,
      text: "x",
      composing: false,
    },
    {
      kind: "read",
      documentToken: sample.documentToken,
      targetToken: sample.targetToken ?? "",
    },
    {
      kind: "select",
      documentToken: sample.documentToken,
      targetToken: sample.targetToken ?? "",
      selectionStart: 0,
      selectionEnd: 1,
    },
  ] as const;
  for (const operation of operations) {
    await expect(
      answeredAtOnce(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation,
        }),
      ),
    ).resolves.toEqual({
      kind: "cdpApplyTextEdit",
      ok: true,
      outcome: "target-changed",
      sample: null,
    });
  }
}

function emitSample(
  debuggerSession: FakeDebugger,
  executionContextId: number,
  fieldSample: BrowserFieldReaderSample,
): void {
  debuggerSession.emitMessage(
    "Runtime.bindingCalled",
    {
      name: BROWSER_FIELD_READER_BINDING,
      executionContextId,
      payload: JSON.stringify(fieldSample),
    },
    undefined,
  );
}

interface FieldModel {
  /** Off for a page that reports nothing by itself. */
  reporting: boolean;
  /** The page changes the field by itself, and reports it. */
  show(change: Partial<BrowserFieldReaderSample>): void;
  /** A report that does not change the field. */
  stale(change: Partial<BrowserFieldReaderSample>): void;
}

/** `field` with `text` where `from` to `to` were, and the caret behind it. */
function spliced(
  field: BrowserFieldReaderSample,
  from: number,
  to: number,
  text: string,
): BrowserFieldReaderSample {
  const next = field.text.slice(0, from) + text + field.text.slice(to);
  const caret = from + text.length;
  const { composingStart, composingEnd } = field;
  return {
    ...field,
    text: next,
    selectionStart: caret,
    selectionEnd: caret,
    composingStart:
      composingStart === null ? null : Math.min(composingStart, next.length),
    composingEnd:
      composingEnd === null ? null : Math.min(composingEnd, next.length),
  };
}

/**
 * What one input command leaves in the field, or `null` for a command that
 * puts no text there. Keys that take a composition back leave the page showing
 * it, as in Chromium.
 */
function typedInto(
  field: BrowserFieldReaderSample,
  method: string,
  params: Record<string, unknown>,
): BrowserFieldReaderSample | null {
  const { selectionStart: start, selectionEnd: end } = field;
  const from = field.composingStart ?? start;
  const to = field.composingEnd ?? end;
  const text = String(params.text);
  switch (method) {
    case "Input.insertText":
      return {
        ...spliced(field, from, to, text),
        composingStart: null,
        composingEnd: null,
      };
    case "Input.imeSetComposition":
      return {
        ...spliced(field, from, to, text),
        composingStart: text === "" ? null : from,
        composingEnd: text === "" ? null : from + text.length,
      };
    case "Input.dispatchKeyEvent": {
      if (params.type === "char") return spliced(field, start, end, text);
      if (params.type !== "rawKeyDown") return null;
      if (start !== end) return spliced(field, start, end, "");
      if (params.key === "Backspace")
        return spliced(field, Math.max(start - 1, 0), end, "");
      return params.key === "Delete"
        ? spliced(field, start, end + 1, "")
        : null;
    }
    default:
      return null;
  }
}

/**
 * The page's side of a field with "hi yo" in it and the caret before "yo": it
 * takes the input, answers an observation with what it holds, and reports each
 * change by itself.
 */
function fieldModel(
  page: FakeDebugger,
  executionContextId: number,
): FieldModel {
  let field: BrowserFieldReaderSample = {
    ...sample,
    text: "hi yo",
    selectionStart: 3,
    selectionEnd: 3,
  };
  let sampleSeq = 0;
  function report(shown: BrowserFieldReaderSample): void {
    sampleSeq += 1;
    emitSample(page, executionContextId, { ...shown, sampleSeq });
  }
  const model: FieldModel = {
    reporting: true,
    show: (change) => {
      field = { ...field, ...change };
      report(field);
    },
    stale: (change) => report({ ...field, ...change }),
  };
  page.onSendCommand = ({ method, params }) => {
    if (params.expression === BROWSER_FIELD_READER_OBSERVE) {
      sampleSeq += 1;
      page.responses.set(`Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`, {
        result: { value: { ...field, sampleSeq } },
      });
      return;
    }
    const next = typedInto(field, method, params);
    if (next === null) return;
    field = next;
    if (model.reporting) report(field);
  };
  return model;
}

/** A field command answered as applied, with `text` in the field. */
function appliedWith(text: string) {
  return {
    kind: "cdpApplyTextEdit",
    ok: true,
    outcome: "applied",
    sample: expect.objectContaining({ text }),
  };
}

function runtimeExpressionCount(
  commands: readonly { method: string; params: Record<string, unknown> }[],
  expression: string,
): number {
  return commands.filter(
    (command) =>
      command.method === "Runtime.evaluate" &&
      command.params.expression === expression,
  ).length;
}

function hasMonotonicSampleSequence(
  samples: readonly BrowserFieldReaderSample[],
): boolean {
  let previous = -1;
  for (const fieldSample of samples) {
    if (fieldSample.sampleSeq < previous) return false;
    previous = fieldSample.sampleSeq;
  }
  return true;
}

const letter: Extract<BrowserCdpTextEditOperation, { kind: "edit" }> = {
  kind: "edit",
  documentToken: "document-1",
  targetToken: "target-1",
  deleteBefore: 0,
  deleteAfter: 0,
  replaceComposing: false,
  expectedSelection: null,
  text: "a",
  composing: false,
};
const deletion = { ...letter, deleteBefore: 1 };
const select = {
  kind: "select",
  documentToken: "document-1",
  targetToken: "target-1",
  selectionStart: 0,
  selectionEnd: 1,
} as const;
const sentUnasked = {
  kind: "cdpApplyTextEdit",
  ok: true,
  outcome: "applied",
  sample: null,
} as const;
const refusedUnsent = {
  kind: "cdpApplyTextEdit",
  ok: true,
  outcome: "target-changed",
  sample: null,
  compositionNotSent: true,
} as const;

function useFakeClock(): void {
  vi.useFakeTimers({
    toFake: [
      "Date",
      "setTimeout",
      "clearTimeout",
      "setImmediate",
      "performance",
    ],
  });
}

/** Lets the clock reach `ms`, then runs the one turn the app waits after its timer. */
async function passAndTurn(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await vi.advanceTimersToNextTimerAsync();
}

function applyToField(
  h: { readonly session: BrowserDebugSession },
  operation: BrowserCdpTextEditOperation,
) {
  return h.session.dispatch(ROOT_TARGET, {
    kind: "cdpApplyTextEdit",
    operation,
  });
}

function insertedTexts(debuggerSession: FakeDebugger): unknown[] {
  return debuggerSession.commands
    .filter((command) => command.method === "Input.insertText")
    .map((command) => command.params.text);
}

/** What went to the page to put text there or take it away, in order, from `from` on. */
function textInput(debuggerSession: FakeDebugger, from: number): string[] {
  return debuggerSession.commands.slice(from).flatMap(({ method, params }) => {
    switch (method) {
      case "Input.insertText":
        return [`insert:${String(params.text)}`];
      case "Input.imeSetComposition":
        return [`compose:${String(params.text)}`];
      case "Input.dispatchKeyEvent":
        return [`${String(params.type)}:${String(params.key)}`];
      default:
        return [];
    }
  });
}

const BACKSPACE = ["rawKeyDown:Backspace", "keyUp:Backspace"];

function typed(text: string): string[] {
  return [...text].map((character) => `char:${character}`);
}

/** Every expression sent to the page that names `call`, in order. */
function sentCalls(debuggerSession: FakeDebugger, call: string): string[] {
  return debuggerSession.commands
    .filter((command) => command.method === "Runtime.evaluate")
    .map((command) => String(command.params.expression))
    .filter((expression) =>
      expression.includes(`traycerFieldReader?.${call}(`),
    );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BrowserFieldObserver", () => {
  it.skipIf(process.platform === "linux" && !process.env.DISPLAY)(
    "commits and composes selected text atomically in Chromium without firing page key handlers",
    async () => {
      const executable: unknown = require("electron");
      if (typeof executable !== "string")
        throw new Error("Missing Electron binary");
      const directory = await mkdtemp(join(tmpdir(), "traycer-field-edit-"));
      try {
        const script = `
          const { app, BrowserWindow } = require("electron");
          app.setPath("userData", __dirname);
          app.whenReady().then(async () => {
            const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
            await window.loadURL("data:text/html," + encodeURIComponent('<input id="a"><input id="b"><script>window.keydowns=0;document.getElementById("a").addEventListener("keydown",()=>{window.keydowns+=1;document.getElementById("b").focus()})<\\/script>'));
            const contents = window.webContents;
            contents.debugger.attach("1.3");
            await contents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
            const reset = () => contents.executeJavaScript('(()=>{const a=document.getElementById("a"),b=document.getElementById("b");a.value="hello world";b.value="other";window.keydowns=0;a.focus();a.setSelectionRange(6,11);return true})()');
            const read = () => contents.executeJavaScript('({ value:document.getElementById("a").value, otherValue:document.getElementById("b").value, focus:document.activeElement.id, keydowns:window.keydowns })');
            await reset();
            await contents.debugger.sendCommand("Input.dispatchKeyEvent", { type: "keyDown", key: "Backspace", code: "Backspace", windowsVirtualKeyCode: 8 });
            const keyHandler = await read();
            await reset();
            await contents.debugger.sendCommand("Input.insertText", { text: "earth" });
            const committed = await read();
            await reset();
            await contents.debugger.sendCommand("Input.imeSetComposition", { text: "earth", selectionStart: 5, selectionEnd: 5 });
            const composing = await read();
            await reset();
            await contents.debugger.sendCommand("Input.imeSetComposition", { text: "abc", selectionStart: 3, selectionEnd: 3 });
            await contents.debugger.sendCommand("Input.imeSetComposition", { text: "def", selectionStart: 3, selectionEnd: 3 });
            await contents.debugger.sendCommand("Input.insertText", { text: "ghi" });
            const activeComposition = await read();
            await reset();
            await contents.debugger.sendCommand("Input.imeSetComposition", { text: "abc", selectionStart: 3, selectionEnd: 3 });
            await contents.debugger.sendCommand("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
            const cancelledComposition = await read();
            contents.debugger.detach();
            window.destroy();
            process.stdout.write("RESULT " + JSON.stringify({ keyHandler, committed, composing, activeComposition, cancelledComposition }) + "\\n", () => app.exit(0));
          }).catch((error) => { console.error(error); app.exit(1); });
        `;
        const scriptPath = join(directory, "field-edit.cjs");
        await writeFile(scriptPath, script);
        const { stdout } = await runFile(executable, [scriptPath], {
          timeout: 20_000,
        });
        const resultLine = stdout
          .split("\n")
          .find((line) => line.startsWith("RESULT "));
        if (resultLine === undefined)
          throw new Error("Missing Electron field edit result");
        const result: unknown = JSON.parse(resultLine.slice("RESULT ".length));
        expect(result).toEqual({
          keyHandler: {
            value: "hello world",
            otherValue: "othe",
            focus: "b",
            keydowns: 1,
          },
          committed: {
            value: "hello earth",
            otherValue: "other",
            focus: "a",
            keydowns: 0,
          },
          composing: {
            value: "hello earth",
            otherValue: "other",
            focus: "a",
            keydowns: 0,
          },
          activeComposition: {
            value: "hello ghi",
            otherValue: "other",
            focus: "a",
            keydowns: 0,
          },
          cancelledComposition: {
            value: "hello ",
            otherValue: "other",
            focus: "a",
            keydowns: 0,
          },
        });
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    25_000,
  );

  it("keeps each capture's sample sequence monotonic across binding and a delayed read", async () => {
    const h = setup(40);
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
    let deferredReadPending = false;
    try {
      await expect(Promise.all([first.ready, second.ready])).resolves.toEqual([
        true,
        true,
      ]);
      expect(
        h.webContents.debugger.commands.filter(
          (command) => command.method === "Runtime.addBinding",
        ),
      ).toHaveLength(1);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_SOURCE,
        ),
      ).toBe(1);

      first.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      await first.waitForSamples(1);
      expect(first.samples).toEqual([sample]);
      expect(first.observationGenerations).toEqual([1]);
      emitSample(h.webContents.debugger, 40, { ...sample, sampleSeq: 1 });
      expect(first.samples).toEqual([sample, { ...sample, sampleSeq: 1 }]);
      expect(second.samples).toEqual([]);

      const readsBeforeRepeat = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.deferResponse("Runtime.evaluate", undefined);
      deferredReadPending = true;
      first.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeRepeat,
      );
      emitSample(h.webContents.debugger, 40, {
        ...sample,
        sampleSeq: 2,
        text: "newer binding snapshot",
      });
      expect(first.samples.at(-1)?.sampleSeq).toBe(2);
      expect(second.samples).toEqual([]);

      second.subscription.setEnabled(true, 1);
      const delayedSnapshot = { ...sample, sampleSeq: 1, text: "delayed read" };
      const freshSnapshot = {
        ...sample,
        sampleSeq: 3,
        text: "fresh snapshot for second capture",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: freshSnapshot } },
      );
      h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {
        result: { value: delayedSnapshot },
      });
      deferredReadPending = false;
      expect(second.samples).toEqual([]);
      expect(first.samples.at(-1)?.sampleSeq).toBe(2);
      expect(hasMonotonicSampleSequence(first.samples)).toBe(true);
      expect(hasMonotonicSampleSequence(second.samples)).toBe(true);

      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) >
          readsBeforeRepeat + 1,
      );
      await second.waitForSamples(1);
      expect(second.samples).toEqual([freshSnapshot]);
      expect(first.samples.at(-1)).toEqual(freshSnapshot);
      expect(hasMonotonicSampleSequence(first.samples)).toBe(true);
      expect(hasMonotonicSampleSequence(second.samples)).toBe(true);

      const newestSnapshot = {
        ...sample,
        sampleSeq: 4,
        text: "newest binding",
      };
      emitSample(h.webContents.debugger, 40, newestSnapshot);
      expect(first.samples.at(-1)).toEqual(newestSnapshot);
      expect(second.samples.at(-1)).toEqual(newestSnapshot);

      const readsBeforeToggle = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.deferResponse("Runtime.evaluate", undefined);
      deferredReadPending = true;
      second.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeToggle,
      );
      second.subscription.setEnabled(false, 1);
      second.subscription.setEnabled(true, 2);
      const afterReenable = {
        ...sample,
        sampleSeq: 5,
        text: "snapshot after re-enable",
      };
      h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {
        result: { value: newestSnapshot },
      });
      deferredReadPending = false;
      expect(second.samples.at(-1)).toEqual(newestSnapshot);
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: afterReenable } },
      );
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) >
          readsBeforeToggle + 1,
      );
      await second.waitForSamples(3);
      expect(second.samples.at(-1)).toEqual(afterReenable);
      expect(hasMonotonicSampleSequence(second.samples)).toBe(true);
      expect(second.observationGenerations).toEqual([1, 1, 2]);
    } finally {
      if (deferredReadPending) {
        h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {
          result: { value: sample },
        });
      }
      first.subscription.release();
      second.subscription.release();
      h.session.dispose();
    }
  });

  it("serializes overlapping direct CDP edits through their prepared range and read", async () => {
    const h = setup(60);
    const reader = subscribe(h.observer);
    let releaseSecondHandler: () => void = () => {};
    const secondHandlerEntered = new Promise<void>((resolve) => {
      releaseSecondHandler = resolve;
    });
    let handlerCalls = 0;
    let deferredMatchesPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler((operation, ensureAllowed, withFocus) => {
        handlerCalls += 1;
        if (handlerCalls === 2) releaseSecondHandler();
        return h.observer.apply(operation, ensureAllowed, withFocus);
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: sample } },
      );
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
      );
      deferredMatchesPending = true;

      const firstCommand = h.webContents.debugger.commands.length;
      const firstEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "first edit",
          composing: false,
        },
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(firstCommand)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          ),
      );

      const secondEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 3,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "second edit",
          composing: false,
        },
      });
      await secondHandlerEntered;

      const whileFirstMatchIsPending =
        h.webContents.debugger.commands.slice(firstCommand);
      expect(whileFirstMatchIsPending).toHaveLength(2);
      expect(
        whileFirstMatchIsPending.map((command) =>
          String(command.params.expression),
        ),
      ).toEqual([
        expect.stringContaining('"deleteBefore":1'),
        expect.stringContaining('"requirePrepared":true'),
      ]);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
        { result: { value: true } },
      );
      deferredMatchesPending = false;
      const applied = {
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample,
      };
      await expect(Promise.all([firstEdit, secondEdit])).resolves.toEqual([
        applied,
        applied,
      ]);

      const commands = h.webContents.debugger.commands.slice(firstCommand);
      const expressions = commands
        .filter((command) => command.method === "Runtime.evaluate")
        .map((command) => String(command.params.expression));
      const preparations = expressions.filter((expression) =>
        expression.includes("prepareEdit("),
      );
      expect(preparations).toHaveLength(2);
      expect(preparations[0]).toContain('"deleteBefore":1');
      expect(preparations[1]).toContain('"deleteBefore":3');
      expect(
        commands.map((command) => {
          if (command.method === "Input.insertText") {
            return `insert:${String(command.params.text)}`;
          }
          const expression = String(command.params.expression);
          if (expression.includes("prepareEdit(")) return "prepare";
          if (expression.includes("matches(")) return "matches";
          return "read";
        }),
      ).toEqual([
        "prepare",
        "matches",
        "insert:first edit",
        "read",
        "prepare",
        "matches",
        "insert:second edit",
        "read",
      ]);
    } finally {
      if (deferredMatchesPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          "matches(",
          undefined,
          { result: { value: false } },
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("sends the active prepared edit when a load starts, and the queued one by what the page reports, unasked", async () => {
    const h = setup(61);
    const field = fieldModel(h.webContents.debugger, 61);
    const reader = subscribe(h.observer);
    let releaseSecondHandler: () => void = () => {};
    const secondHandlerEntered = new Promise<void>((resolve) => {
      releaseSecondHandler = resolve;
    });
    let handlerCalls = 0;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler((operation, ensureAllowed, withFocus) => {
        handlerCalls += 1;
        if (handlerCalls === 2) releaseSecondHandler();
        return h.observer.apply(operation, ensureAllowed, withFocus);
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
      );

      const commandStart = h.webContents.debugger.commands.length;
      const activeEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "active edit",
          composing: false,
        },
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          ),
      );

      field.show({ selectionStart: 2 });
      const queuedEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 3,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "queued edit",
          composing: false,
        },
      });
      await secondHandlerEntered;

      useFakeClock();
      h.observer.navigationStarted();
      await passAndTurn(50);
      await expect(activeEdit).resolves.toEqual(appliedWith("hiactive edityo"));
      await expect(queuedEdit).resolves.toEqual(
        appliedWith("hiactive equeued edityo"),
      );
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes('"deleteBefore":3'),
          ),
      ).toBe(false);
      expect(textInput(h.webContents.debugger, commandStart)).toEqual([
        ...typed("active edit"),
        ...BACKSPACE,
        ...BACKSPACE,
        ...BACKSPACE,
        ...typed("queued edit"),
      ]);
    } finally {
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("keeps an edit valid when another capture enables and releases while it is pending", async () => {
    const h = setup(55);
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
    let deferredMatchesPending = false;
    try {
      await expect(Promise.all([first.ready, second.ready])).resolves.toEqual([
        true,
        true,
      ]);
      first.subscription.setEnabled(true, 1);
      await first.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      const afterEdit = { ...sample, sampleSeq: 1, text: "edited contents" };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: afterEdit } },
      );

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
      );
      deferredMatchesPending = true;
      const firstCommand = h.webContents.debugger.commands.length;
      const edit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "x",
          composing: false,
        },
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(firstCommand)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          ),
      );

      second.subscription.setEnabled(true, 1);
      second.subscription.release();
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
        { result: { value: true } },
      );
      deferredMatchesPending = false;
      await expect(edit).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: afterEdit,
      });
      expect(
        h.webContents.debugger.commands
          .slice(firstCommand)
          .some((command) => command.method === "Input.insertText"),
      ).toBe(true);

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
      );
      deferredMatchesPending = true;
      const lastEnabledCommand = h.webContents.debugger.commands.length;
      const lastEnabledEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "y",
          composing: false,
        },
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(lastEnabledCommand)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          ),
      );
      first.subscription.setEnabled(false, 1);
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
        { result: { value: true } },
      );
      deferredMatchesPending = false;
      await expect(lastEnabledEdit).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(lastEnabledCommand)
          .some((command) => command.method === "Input.insertText"),
      ).toBe(false);
    } finally {
      if (deferredMatchesPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          "matches(",
          undefined,
          { result: { value: false } },
        );
      }
      first.subscription.release();
      second.subscription.release();
      h.session.dispose();
    }
  });

  it("holds pre-read bindings until a newly enabled capture gets its initial snapshot", async () => {
    const h = setup(56);
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
    let deferredReadPending = false;
    try {
      await expect(Promise.all([first.ready, second.ready])).resolves.toEqual([
        true,
        true,
      ]);
      first.subscription.setEnabled(true, 1);
      await first.waitForSamples(1);
      const oldBinding = {
        ...sample,
        sampleSeq: 1,
        text: "binding sent before second capture enabled",
      };
      const heldBinding = {
        ...sample,
        sampleSeq: 3,
        text: "newer binding held for second capture",
      };
      const initialSnapshot = {
        ...sample,
        sampleSeq: 2,
        text: sample.text,
      };
      const readsBeforeEnable = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredReadPending = true;
      second.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeEnable,
      );

      emitSample(h.webContents.debugger, 56, oldBinding);
      expect(first.samples.at(-1)).toEqual(oldBinding);
      expect(second.samples).toEqual([]);
      emitSample(h.webContents.debugger, 56, heldBinding);
      expect(first.samples.at(-1)).toEqual(heldBinding);
      expect(second.samples).toEqual([]);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: initialSnapshot } },
      );
      deferredReadPending = false;
      await second.waitForSamples(2);
      expect(second.samples).toEqual([initialSnapshot, heldBinding]);
      expect(second.samples).not.toContain(oldBinding);
      expect(hasMonotonicSampleSequence(second.samples)).toBe(true);
    } finally {
      if (deferredReadPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      first.subscription.release();
      second.subscription.release();
      h.session.dispose();
    }
  });

  it("replaces an observation generation while its current read is pending", async () => {
    const h = setup(59);
    const reader = subscribe(h.observer);
    let deferredReadPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      const readsBeforeRepeat = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredReadPending = true;
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeRepeat,
      );

      const staleRead = {
        ...sample,
        sampleSeq: 1,
        text: "snapshot from replaced observation generation",
      };
      const freshRead = {
        ...sample,
        sampleSeq: 2,
        text: "snapshot for replacement generation",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: freshRead } },
      );
      reader.subscription.setEnabled(true, 2);
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: staleRead } },
      );
      deferredReadPending = false;
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) >
          readsBeforeRepeat + 1,
      );
      await reader.waitForSamples(2);
      expect(reader.samples).toEqual([sample, freshRead]);
      expect(reader.observationGenerations).toEqual([1, 2]);
    } finally {
      if (deferredReadPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("re-reads before publishing a late binding from an uncertain document", async () => {
    const h = setup(60);
    const reader = subscribe(h.observer);
    let deferredReadPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      const readsBeforeReplacement = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredReadPending = true;
      reader.subscription.setEnabled(true, 2);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeReplacement,
      );

      const lateOldDocument = {
        ...sample,
        documentToken: "late-old-document",
        sampleSeq: 7,
        text: "must not be published",
      };
      const firstRead = {
        ...sample,
        documentToken: "current-document",
        sampleSeq: 0,
        text: "ambiguous first read",
      };
      const cleanRead = {
        ...firstRead,
        sampleSeq: 1,
        text: "clean current document read",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: cleanRead } },
      );
      emitSample(h.webContents.debugger, 60, lateOldDocument);
      expect(reader.samples).toEqual([sample]);
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: firstRead } },
      );
      deferredReadPending = false;

      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) >
          readsBeforeReplacement + 1,
      );
      await reader.waitForSamples(2);
      expect(reader.samples).toEqual([sample, cleanRead]);
      expect(reader.observationGenerations).toEqual([1, 2]);
    } finally {
      if (deferredReadPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("publishes a no-target snapshot with its active observation generation", async () => {
    const h = setup(61);
    const reader = subscribe(h.observer);
    const noTarget = {
      ...sample,
      sampleSeq: 1,
      targetToken: null,
      mode: "keys" as const,
      inputType: "",
      text: "",
      selectionStart: 0,
      selectionEnd: 0,
    };
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: noTarget } },
      );
      reader.subscription.setEnabled(true, 8);
      await reader.waitForSamples(1);
      expect(reader.samples).toEqual([noTarget]);
      expect(reader.observationGenerations).toEqual([8]);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("reinstalls after navigation and renewal and ignores bindings from retired contexts", async () => {
    const h = setup(40);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 41,
      });
      h.observer.navigationStarted();
      reader.subscription.setEnabled(true, 1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "select",
            documentToken: "document-1",
            targetToken: "target-1",
            selectionStart: 2,
            selectionEnd: 4,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toBe(0);
      expect(
        h.webContents.debugger.commands.filter(
          (command) => command.method === "Page.createIsolatedWorld",
        ),
      ).toHaveLength(1);

      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_SOURCE,
          ) >= 2,
      );
      await reader.waitForSamples(1);
      expect(reader.samples.at(-1)?.text).toBe(sample.text);
      emitSample(h.webContents.debugger, 40, {
        ...sample,
        sampleSeq: 1,
        text: "retired navigation context",
      });
      expect(reader.samples).toHaveLength(1);
      emitSample(h.webContents.debugger, 41, {
        ...sample,
        sampleSeq: 1,
        text: "settled navigation context",
      });
      expect(reader.samples.at(-1)?.text).toBe("settled navigation context");

      const readsBeforeRenewal = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 42,
      });
      h.session.renewAttachment();
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 42 &&
            command.params.expression === BROWSER_FIELD_READER_SOURCE,
        ),
      );
      await h.webContents.debugger.until(
        () =>
          h.webContents.debugger.commands.some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.contextId === 42 &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ) &&
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > readsBeforeRenewal,
      );
      const samplesBeforeStaleRenewalBinding = reader.samples.length;
      emitSample(h.webContents.debugger, 41, {
        ...sample,
        sampleSeq: 1,
        text: "retired attachment context",
      });
      expect(reader.samples).toHaveLength(samplesBeforeStaleRenewalBinding);
      emitSample(h.webContents.debugger, 42, {
        ...sample,
        sampleSeq: 2,
        text: "renewed attachment context",
      });
      await reader.waitForSamples(samplesBeforeStaleRenewalBinding + 1);
      expect(reader.samples.at(-1)?.text).toBe("renewed attachment context");
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("answers an edit from the reports of a start still unanswered when a load started", async () => {
    const h = setup(48);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.deferResponse("Runtime.evaluate", undefined);
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_START,
          ) === 1,
      );
      const field = fieldModel(h.webContents.debugger, 48);

      h.observer.navigationStarted();
      field.show({});

      await expect(applyToField(h, letter)).resolves.toEqual(
        appliedWith("hi ayo"),
      );
      expect(reader.samples.map(({ text }) => text)).toEqual([
        "hi yo",
        "hi ayo",
      ]);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(0);
    } finally {
      h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {});
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("holds the lease through stop when the final capture leaves during a deferred start", async () => {
    const h = setup(52);
    const reader = subscribe(h.observer);
    let deferredStartPending = false;
    let deferredStopPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
      );
      deferredStartPending = true;
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 52 &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
      );
      deferredStopPending = true;
      reader.subscription.release();
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 52 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      expect(h.webContents.debugger.attached).toBe(true);
      expect(
        h.webContents.debugger.commands.filter(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      ).toEqual([
        expect.objectContaining({
          params: { contextId: 52, expression: BROWSER_FIELD_READER_STOP },
        }),
      ]);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
        successfulStopResponse,
      );
      deferredStopPending = false;
      await h.webContents.debugger.until(
        () => !h.webContents.debugger.attached,
      );
      expect(h.webContents.debugger.attached).toBe(false);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
        {},
      );
      deferredStartPending = false;
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(1);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toBe(0);
    } finally {
      if (deferredStopPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
          successfulStopResponse,
        );
      }
      if (deferredStartPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_START,
          undefined,
          {},
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("waits for a deferred stop before restarting in a reused navigation context", async () => {
    const h = setup(53);
    const reader = subscribe(h.observer);
    let deferredStopPending = false;
    let stopSettled = false;
    let startSentBeforeStopSettled = false;
    let observedStarts = 0;
    h.webContents.debugger.onSendCommand = (command) => {
      if (
        command.method === "Runtime.evaluate" &&
        command.params.expression === BROWSER_FIELD_READER_START
      ) {
        observedStarts += 1;
        if (observedStarts > 1 && !stopSettled)
          startSentBeforeStopSettled = true;
      }
    };
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
      );
      deferredStopPending = true;
      h.observer.navigationStarted();
      reader.subscription.setEnabled(false, 1);
      reader.subscription.setEnabled(true, 2);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 53 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );

      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 53,
      });
      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_SOURCE,
          ) >= 2,
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      stopSettled = true;
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
        successfulStopResponse,
      );
      deferredStopPending = false;
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_START,
          ) === 2,
      );
      expect(startSentBeforeStopSettled).toBe(false);
      expect(reader.samples).toEqual([sample]);
    } finally {
      if (deferredStopPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
          successfulStopResponse,
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("stops only after the last of two enabled captures releases", async () => {
    const h = setup(74);
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
    let deferredStopPending = false;
    try {
      await expect(Promise.all([first.ready, second.ready])).resolves.toEqual([
        true,
        true,
      ]);
      first.subscription.setEnabled(true, 1);
      second.subscription.setEnabled(true, 1);
      await Promise.all([first.waitForSamples(1), second.waitForSamples(1)]);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      first.subscription.release();
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(0);

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
      );
      deferredStopPending = true;
      second.subscription.release();
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 74 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(1);
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
        successfulStopResponse,
      );
      deferredStopPending = false;
      await h.webContents.debugger.until(
        () => !h.webContents.debugger.attached,
      );
    } finally {
      if (deferredStopPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
          successfulStopResponse,
        );
      }
      first.subscription.release();
      second.subscription.release();
      h.session.dispose();
    }
  });

  it.each(["full", "bare"] as const)(
    "keeps a stalled reader's stop fence while another %s lease owns the attachment",
    async (leaseKind) => {
      vi.useFakeTimers();
      const h = setup(72);
      const otherLease =
        leaseKind === "full" ? h.session.acquire() : h.session.acquireBare();
      const reader = subscribe(h.observer);
      let replacement: SubscribedReader | null = null;
      let deferredStopPending = false;
      try {
        await otherLease.ready();
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        const attachmentGeneration =
          h.webContents.debugger.attachmentGeneration;

        h.webContents.debugger.deferResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
        );
        deferredStopPending = true;
        reader.subscription.release();
        await h.webContents.debugger.until(() =>
          h.webContents.debugger.commands.some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.contextId === 72 &&
              command.params.expression === BROWSER_FIELD_READER_STOP,
          ),
        );
        await vi.advanceTimersByTimeAsync(1_000);
        expect(h.webContents.debugger.attached).toBe(true);
        expect(h.webContents.debugger.attachmentGeneration).toBe(
          attachmentGeneration,
        );

        replacement = subscribe(h.observer);
        replacement.subscription.setEnabled(true, 2);
        await expect(replacement.ready).resolves.toBe(true);
        expect(
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_START,
          ),
        ).toBe(1);

        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
          successfulStopResponse,
        );
        deferredStopPending = false;
        await h.webContents.debugger.until(
          () =>
            runtimeExpressionCount(
              h.webContents.debugger.commands,
              BROWSER_FIELD_READER_START,
            ) === 2,
        );
        await replacement.waitForSamples(1);
        expect(replacement.samples).toEqual([sample]);
      } finally {
        vi.useRealTimers();
        if (deferredStopPending) {
          h.webContents.debugger.resolveResponseForExpression(
            "Runtime.evaluate",
            BROWSER_FIELD_READER_STOP,
            undefined,
            successfulStopResponse,
          );
        }
        reader.subscription.release();
        replacement?.subscription.release();
        otherLease.release();
        h.session.dispose();
      }
    },
  );

  it("retains an external attachment's STOP fence until physical detach and reattachment", async () => {
    vi.useFakeTimers();
    const h = setup(73);
    h.webContents.debugger.attach("1.3");
    const reader = subscribe(h.observer);
    let replacement: SubscribedReader | null = null;
    let deferredStopPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      const attachmentGeneration = h.webContents.debugger.attachmentGeneration;

      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
      );
      deferredStopPending = true;
      reader.subscription.release();
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 73 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      await vi.advanceTimersByTimeAsync(1_000);
      expect(h.webContents.debugger.attached).toBe(true);
      expect(h.webContents.debugger.attachmentGeneration).toBe(
        attachmentGeneration,
      );

      replacement = subscribe(h.observer);
      replacement.subscription.setEnabled(true, 2);
      await expect(replacement.ready).resolves.toBe(true);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_STOP,
        undefined,
        {},
      );
      deferredStopPending = false;
      await h.webContents.debugger.sendCommand(
        "Page.getFrameTree",
        {},
        undefined,
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      h.webContents.debugger.detach();
      h.webContents.debugger.attach("1.3");
      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_START,
          ) === 2,
      );
      await replacement.waitForSamples(1);
      expect(replacement.samples).toEqual([sample]);
      expect(
        h.webContents.debugger.commands
          .filter(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_START,
          )
          .map((command) => command.params.contextId),
      ).toEqual([73, 73]);

      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(2);
    } finally {
      vi.useRealTimers();
      if (deferredStopPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_STOP,
          undefined,
          successfulStopResponse,
        );
      }
      reader.subscription.release();
      replacement?.subscription.release();
      h.session.dispose();
    }
  });

  it("restarts in a reused context after a transient attachment read failure and owned renewal", async () => {
    vi.useFakeTimers();
    const h = setup(70);
    const reader = subscribe(h.observer);
    let replacement: SubscribedReader | null = null;
    let renewedAttached = false;
    let detachEvents = 0;
    const countDetach = (): void => {
      detachEvents += 1;
    };
    h.webContents.debugger.on("detach", countDetach);
    const unlistenRenewed = h.session.onRenewed((attached) => {
      if (attached) renewedAttached = true;
    });
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      const attachmentGeneration = h.webContents.debugger.attachmentGeneration;
      let attachmentReadFailed = false;
      vi.spyOn(h.webContents.debugger, "isAttached").mockImplementationOnce(
        () => {
          attachmentReadFailed = true;
          throw new Error("transient attachment read failure");
        },
      );

      reader.subscription.release();
      await vi.advanceTimersByTimeAsync(1_000);
      await h.webContents.debugger.until(
        () => detachEvents >= 2 && !h.webContents.debugger.attached,
      );

      expect(detachEvents).toBe(2);
      expect(attachmentReadFailed).toBe(true);
      expect(renewedAttached).toBe(true);
      expect(h.webContents.debugger.attachmentGeneration).toBeGreaterThan(
        attachmentGeneration + 1,
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(0);

      replacement = subscribe(h.observer);
      await expect(replacement.ready).resolves.toBe(true);
      replacement.subscription.setEnabled(true, 2);
      await replacement.waitForSamples(1);

      const startCommands = h.webContents.debugger.commands.filter(
        (command) =>
          command.method === "Runtime.evaluate" &&
          command.params.expression === BROWSER_FIELD_READER_START,
      );
      expect(startCommands).toHaveLength(2);
      expect(startCommands.map((command) => command.params.contextId)).toEqual([
        70, 70,
      ]);
      expect(replacement.samples).toEqual([sample]);
    } finally {
      vi.useRealTimers();
      h.webContents.debugger.off("detach", countDetach);
      unlistenRenewed();
      reader.subscription.release();
      replacement?.subscription.release();
      h.session.dispose();
    }
  });

  it("releases the observer lease when timeout renewal keeps failing and retains the STOP fence", async () => {
    vi.useFakeTimers();
    const h = setup(71);
    const reader = subscribe(h.observer);
    let replacement: SubscribedReader | null = null;
    let attachmentReadFailures = 0;
    let injectAttachmentReadFailure = false;
    const isAttached = vi
      .spyOn(h.webContents.debugger, "isAttached")
      .mockImplementation(() => {
        if (injectAttachmentReadFailure && attachmentReadFailures < 3) {
          attachmentReadFailures += 1;
          throw new Error("transient attachment read failure");
        }
        return h.webContents.debugger.attached;
      });
    const detach = vi
      .spyOn(h.webContents.debugger, "detach")
      .mockImplementationOnce(() => {
        throw new Error("transient detach failure");
      });
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);

      injectAttachmentReadFailure = true;
      reader.subscription.release();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(attachmentReadFailures).toBe(3);
      expect(detach).toHaveBeenCalledOnce();
      expect(h.webContents.debugger.attached).toBe(true);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(0);

      const runtimeEnablesBefore = h.webContents.debugger.commands.filter(
        (command) => command.method === "Runtime.enable",
      ).length;
      replacement = subscribe(h.observer);
      replacement.subscription.setEnabled(true, 2);
      await expect(replacement.ready).resolves.toBe(true);
      await h.webContents.debugger.until(
        () =>
          h.webContents.debugger.commands.filter(
            (command) => command.method === "Runtime.enable",
          ).length > runtimeEnablesBefore,
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_START,
        ),
      ).toBe(1);

      isAttached.mockRestore();
      detach.mockRestore();
      h.webContents.debugger.detach();
      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_START,
          ) === 2,
      );
      await replacement.waitForSamples(1);
      expect(replacement.samples).toEqual([sample]);
      const startCommands = h.webContents.debugger.commands.filter(
        (command) =>
          command.method === "Runtime.evaluate" &&
          command.params.expression === BROWSER_FIELD_READER_START,
      );
      expect(startCommands.map((command) => command.params.contextId)).toEqual([
        71, 71,
      ]);
    } finally {
      vi.useRealTimers();
      isAttached.mockRestore();
      detach.mockRestore();
      reader.subscription.release();
      replacement?.subscription.release();
      h.session.dispose();
    }
  });

  it("stops the reader when the last capture leaves during a load, not at its start", async () => {
    const h = setup(46);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      const readsBeforeNavigation = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );

      h.observer.navigationStarted();
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(0);

      reader.subscription.release();
      await h.webContents.debugger.until(
        () => !h.webContents.debugger.attached,
      );
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toBe(readsBeforeNavigation);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_SOURCE,
        ),
      ).toBe(1);
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_STOP,
        ),
      ).toBe(1);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("goes quiet when the reader returns an invalid current sample, and reports again on the next document", async () => {
    const h = setup(45);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: null },
      });
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) > 0,
      );
      await expectFieldCommandsRefused(h);

      expect(reader.samples).toEqual([]);
      expect(reader.readinessNotifications).toEqual([true, false]);

      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: sample },
      });
      // No `setEnabled` since the failure: the subscription enabled before it
      // reports on the next document by itself.
      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await reader.waitForSamples(1);
      expect(reader.samples.at(-1)?.text).toBe(sample.text);
      expect(reader.readinessNotifications).toEqual([true, false, true]);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("announces not ready once when the reader fails, and ready again when a renewed attachment installs it", async () => {
    const h = setup(46);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: null },
      });
      reader.subscription.setEnabled(true, 1);
      await expectFieldCommandsRefused(h);
      expect(reader.samples).toEqual([]);
      expect(reader.readinessNotifications).toEqual([true, false]);

      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: sample },
      });
      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 47,
      });
      h.session.renewAttachment();
      await reader.waitForSamples(1);
      expect(reader.readinessNotifications).toEqual([true, false, true]);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("does not stop a capture after repeated binding failures reported as unsupported", async () => {
    const h = setup(68);
    let bindingAttempts = 0;
    h.webContents.debugger.onSendCommand = (command) => {
      if (command.method !== "Runtime.addBinding") return;
      bindingAttempts += 1;
      if (bindingAttempts <= 2) {
        h.webContents.debugger.failures.set(
          "Runtime.addBinding",
          new Error("reader unsupported"),
        );
      } else {
        h.webContents.debugger.failures.delete("Runtime.addBinding");
      }
    };
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
    let third: SubscribedReader | null = null;
    try {
      await expect(Promise.all([first.ready, second.ready])).resolves.toEqual([
        false,
        false,
      ]);
      await h.webContents.debugger.until(() => bindingAttempts === 2);

      third = subscribe(h.observer);
      await expect(third.ready).resolves.toBe(true);

      expect(first.readinessNotifications).toEqual([false]);
      expect(second.readinessNotifications).toEqual([false]);
    } finally {
      third?.subscription.release();
      first.subscription.release();
      second.subscription.release();
      h.session.dispose();
    }
  });

  it("goes quiet when a later binding installation fails, and reports again on the next document", async () => {
    const h = setup(69);
    const reader = subscribe(h.observer);
    let late: SubscribedReader | undefined;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      const samplesBefore = reader.samples.length;
      const bindingAttempts = h.webContents.debugger.commands.filter(
        (command) => command.method === "Runtime.addBinding",
      ).length;
      h.webContents.debugger.failures.set(
        "Runtime.addBinding",
        new Error("reader installation failed"),
      );

      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          h.webContents.debugger.commands.filter(
            (command) => command.method === "Runtime.addBinding",
          ).length > bindingAttempts,
      );
      await expectFieldCommandsRefused(h);

      expect(reader.samples).toHaveLength(samplesBefore);
      expect(reader.readinessNotifications).toEqual([true, false]);

      late = subscribe(h.observer);
      await expect(late.ready).resolves.toBe(false);
      h.webContents.debugger.failures.delete("Runtime.addBinding");
      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: { ...sample, documentToken: "document-2" } },
      });
      // No `setEnabled` since the failure, as above.
      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await reader.waitForSamples(samplesBefore + 1);
      expect(reader.readinessNotifications).toEqual([true, false, true]);
      expect(late.readinessNotifications).toEqual([false, true]);
    } finally {
      late?.subscription.release();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("returns on-time post-edit samples in increasing sequence order", async () => {
    const h = setup(66);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      const firstSample = { ...sample, sampleSeq: 1, text: "first result" };
      const secondSample = { ...sample, sampleSeq: 2, text: "second result" };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: firstSample } },
      );

      const firstResult = await h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "first",
          composing: false,
        },
      });
      expect(firstResult).toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: firstSample,
      });

      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: secondSample } },
      );
      const secondResult = await h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "second",
          composing: false,
        },
      });
      expect(secondResult).toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: secondSample,
      });
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("hands the page the selection an edit was made against", async () => {
    const h = setup(67);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      const commandStart = h.webContents.debugger.commands.length;

      await h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 3000,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: { start: 0, end: 3000 },
          text: "x",
          composing: false,
        },
      });

      const prepare = h.webContents.debugger.commands
        .slice(commandStart)
        .find((command) =>
          String(command.params.expression).includes("prepareEdit("),
        );
      expect(prepare?.params.expression).toContain(
        '"expectedSelection":{"start":0,"end":3000}',
      );
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("returns a fresh field snapshot for a read without mutating the page", async () => {
    const h = setup(57);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      const unchangedSnapshot = { ...sample, sampleSeq: 1 };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: unchangedSnapshot } },
      );
      const commandStart = h.webContents.debugger.commands.length;

      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "read",
            documentToken: sample.documentToken,
            targetToken: sample.targetToken ?? "",
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: unchangedSnapshot,
      });

      const commands = h.webContents.debugger.commands.slice(commandStart);
      expect(commands.map((command) => command.method)).toEqual([
        "Runtime.evaluate",
      ]);
      expect(commands[0]?.params.expression).toBe(BROWSER_FIELD_READER_OBSERVE);
      expect(commands[0]?.params.awaitPromise).toBe(true);
      expect(
        commands.some((command) => command.method.startsWith("Input.")),
      ).toBe(false);
      expect(
        commands.some((command) =>
          String(command.params.expression).match(/setSelection|prepareEdit/),
        ),
      ).toBe(false);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("expires a read waiting for observer work before sending reconciliation CDP", async () => {
    vi.useFakeTimers();
    const h = setup(78);
    const reader = subscribe(h.observer);
    let deferredStartPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
      );
      deferredStartPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_START,
          ),
      );

      const pendingRead = h.observer.apply(
        {
          kind: "read",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
        },
        () => {},
        (send) => send(),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pendingRead).resolves.toEqual({
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some((command) =>
            String(command.params.expression).includes("matches("),
          ),
      ).toBe(false);
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ),
      ).toBe(false);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
        { result: { value: true } },
      );
      deferredStartPending = false;
      await reader.waitForSamples(1);
    } finally {
      if (deferredStartPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_START,
          undefined,
          { result: { value: true } },
        );
      }
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("releases the read turn after a stalled observation so a sibling read can proceed", async () => {
    vi.useFakeTimers();
    const h = setup(79);
    const reader = subscribe(h.observer);
    let deferredObservationPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredObservationPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      const readOperation = {
        kind: "read" as const,
        documentToken: sample.documentToken,
        targetToken: sample.targetToken ?? "",
      };
      const stalledRead = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: readOperation,
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ),
      );

      await vi.advanceTimersByTimeAsync(10_000);
      await expect(stalledRead).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });

      const siblingSample = {
        ...sample,
        sampleSeq: 2,
        text: "sibling snapshot",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: siblingSample } },
      );
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: readOperation,
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: siblingSample,
      });

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: { ...sample, sampleSeq: 1, text: "late read" } } },
      );
      deferredObservationPending = false;
      const commands = h.webContents.debugger.commands.slice(commandStart);
      expect(
        commands.some((command) =>
          String(command.params.expression).includes("matches("),
        ),
      ).toBe(false);
      expect(
        commands.some((command) => command.method.startsWith("Input.")),
      ).toBe(false);
      expect(
        commands.filter(
          (command) =>
            command.params.expression === BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toHaveLength(2);
    } finally {
      if (deferredObservationPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("honors a refusal before observing a standalone read", async () => {
    vi.useFakeTimers();
    const h = setup(74);
    const reader = subscribe(h.observer);
    let refusal: string | null = null;
    let deferredStartPending = false;
    const wait = inputTurn.waitForInputBudget;
    const budget = vi.spyOn(inputTurn, "waitForInputBudget");
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
      );
      deferredStartPending = true;
      reader.subscription.setEnabled(true, 1);
      const commandStart = h.webContents.debugger.commands.length;
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_START,
          ),
      );
      const observationsBeforeRead = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_OBSERVE,
      );
      let entered!: () => void;
      const waitingForStart = new Promise<void>((resolve) => {
        entered = resolve;
      });
      budget.mockImplementationOnce((callback, signal, work) =>
        wait(callback, signal, () => {
          const pending = work();
          entered();
          return pending;
        }),
      );
      const pendingRead = h.observer.apply(
        {
          kind: "read",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
        },
        () => {
          if (refusal !== null) throw new Error(refusal);
        },
        (send) => send(),
      );
      await waitingForStart;
      refusal = "the read expired";
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
        { result: { value: true } },
      );
      deferredStartPending = false;
      await reader.waitForSamples(1);
      await expect(pendingRead).rejects.toThrow("the read expired");
      expect(
        runtimeExpressionCount(
          h.webContents.debugger.commands,
          BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toBe(observationsBeforeRead + 1);
      const commands = h.webContents.debugger.commands.slice(commandStart);
      expect(
        commands.some((command) =>
          String(command.params.expression).includes("matches("),
        ),
      ).toBe(false);
    } finally {
      budget.mockRestore();
      if (deferredStartPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_START,
          undefined,
          { result: { value: true } },
        );
      }
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("rechecks refusal after a standalone read's observation returns", async () => {
    const h = setup(74);
    const reader = subscribe(h.observer);
    let refusal: string | null = null;
    let deferredObservationPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredObservationPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      const pendingRead = h.observer.apply(
        {
          kind: "read",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
        },
        () => {
          if (refusal !== null) throw new Error(refusal);
        },
        (send) => send(),
      );
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ),
      );
      refusal = "the read expired during observation";
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: { ...sample, sampleSeq: 1 } } },
      );
      deferredObservationPending = false;
      await expect(pendingRead).rejects.toThrow(
        "the read expired during observation",
      );
      const commands = h.webContents.debugger.commands.slice(commandStart);
      expect(commands).toHaveLength(1);
      expect(commands[0]?.params.expression).toBe(BROWSER_FIELD_READER_OBSERVE);
      expect(commands[0]?.params.awaitPromise).toBe(true);
      expect(
        commands.some((command) => command.method.startsWith("Input.")),
      ).toBe(false);
    } finally {
      if (deferredObservationPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("returns an applied edit without a late sample and accepts a later live read", async () => {
    vi.useFakeTimers();
    const h = setup(75);
    const reader = subscribe(h.observer);
    let deferredObservationPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredObservationPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      const pendingEdit = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "updated",
          composing: false,
        },
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ),
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(pendingEdit).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: null,
      });

      const lateSample = { ...sample, sampleSeq: 2, text: "late response" };
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        { result: { value: lateSample } },
      );
      deferredObservationPending = false;
      const lateSampleCount = reader.samples.length;

      const currentSample = {
        ...sample,
        sampleSeq: 3,
        text: "current response",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: currentSample } },
      );
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "read",
            documentToken: sample.documentToken,
            targetToken: sample.targetToken ?? "",
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: currentSample,
      });
      expect(reader.samples).toHaveLength(lateSampleCount);
    } finally {
      if (deferredObservationPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("recovers the initial observation while its first response is still missing", async () => {
    vi.useFakeTimers();
    const h = setup(76);
    const reader = subscribe(h.observer);
    let deferredObservationPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
      );
      deferredObservationPending = true;
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 76 &&
            command.params.expression === BROWSER_FIELD_READER_OBSERVE,
        ),
      );
      const currentSample = {
        ...sample,
        sampleSeq: 1,
        text: "current activation",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: currentSample } },
      );
      await vi.advanceTimersByTimeAsync(10_000);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_OBSERVE,
          ) >= 2,
      );
      await reader.waitForSamples(1);
      expect(reader.readinessNotifications).toEqual([true]);
      expect(reader.samples).toEqual([currentSample]);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_OBSERVE,
        undefined,
        {
          result: { value: { ...sample, sampleSeq: 0, text: "late initial" } },
        },
      );
      deferredObservationPending = false;
      const nextSample = { ...currentSample, sampleSeq: 2 };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: nextSample } },
      );
      reader.subscription.setEnabled(true, 2);
      await reader.waitForSamples(2);
      expect(reader.samples).toEqual([currentSample, nextSample]);
    } finally {
      if (deferredObservationPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
          { result: { value: sample } },
        );
      }
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("recovers the current activation after four stale observations settle", async () => {
    vi.useFakeTimers();
    const firstContext = 81;
    const h = setup(firstContext);
    const reader = subscribe(h.observer);
    const queuedObservations: Array<{
      context: number;
      promise: Promise<unknown>;
      resolve: (response: unknown) => void;
    }> = [];
    const pendingObservations = new Map<number, (response: unknown) => void>();
    let deferredCurrentStartPending = false;
    const queueObservation = (context: number): void => {
      let resolve!: (response: unknown) => void;
      const promise = new Promise<unknown>((resolveResponse) => {
        resolve = resolveResponse;
      });
      queuedObservations.push({ context, promise, resolve });
    };
    h.webContents.debugger.onSendCommand = (command) => {
      if (
        command.method !== "Runtime.evaluate" ||
        command.params.expression !== BROWSER_FIELD_READER_OBSERVE
      )
        return;
      const queued = queuedObservations.shift();
      if (queued === undefined) return;
      pendingObservations.set(queued.context, queued.resolve);
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        queued.promise,
      );
    };
    const settleObservation = (
      context: number,
      value: BrowserFieldReaderSample,
    ): void => {
      const resolve = pendingObservations.get(context);
      if (resolve === undefined)
        throw new Error(`No observation is pending for context ${context}`);
      pendingObservations.delete(context);
      resolve({ result: { value } });
    };
    try {
      await expect(reader.ready).resolves.toBe(true);
      const waitForObservation = async (context: number): Promise<void> => {
        await h.webContents.debugger.until(() =>
          h.webContents.debugger.commands.some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              command.params.contextId === context &&
              command.params.expression === BROWSER_FIELD_READER_OBSERVE,
          ),
        );
      };
      queueObservation(firstContext);
      reader.subscription.setEnabled(true, 1);
      await waitForObservation(firstContext);

      for (const context of [82, 83, 84, 85]) {
        h.observer.navigationStarted();
        h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
          executionContextId: context,
        });
        queueObservation(context);
        if (context === 85) {
          h.webContents.debugger.deferResponseForExpression(
            "Runtime.evaluate",
            BROWSER_FIELD_READER_START,
            undefined,
          );
          deferredCurrentStartPending = true;
          h.webContents.debugger.responses.set(
            `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
            {
              result: {
                value: {
                  ...sample,
                  documentToken: "document-e5",
                  targetToken: "target-e5",
                  sampleSeq: 0,
                  text: "current activation",
                },
              },
            },
          );
        }
        h.observer.navigationSettled();
        if (context < 85) await waitForObservation(context);
      }

      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 85 &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        BROWSER_FIELD_READER_START,
        undefined,
        { result: { value: true } },
      );
      deferredCurrentStartPending = false;
      // A read waits for reconciliation before checking permission. Its
      // refusal proves activation 85 has reached the observation decision.
      await expect(
        h.observer.apply(
          {
            kind: "read",
            documentToken: sample.documentToken,
            targetToken: sample.targetToken ?? "",
          },
          () => {
            throw new Error("activation reconciled");
          },
          (send) => send(),
        ),
      ).rejects.toThrow("activation reconciled");

      expect(reader.readinessNotifications).toEqual([true]);
      expect(
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 85 &&
            command.params.expression === BROWSER_FIELD_READER_OBSERVE,
        ),
      ).toBe(false);

      settleObservation(firstContext, {
        ...sample,
        documentToken: "document-e1",
        targetToken: "target-e1",
        sampleSeq: 0,
        text: "stale activation e1",
      });

      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 85 &&
            command.params.expression === BROWSER_FIELD_READER_OBSERVE,
        ),
      );
      for (const context of [82, 83, 84]) {
        const staleEpoch = context - 80;
        settleObservation(context, {
          ...sample,
          documentToken: `document-e${staleEpoch}`,
          targetToken: `target-e${staleEpoch}`,
          sampleSeq: 0,
          text: `stale activation e${staleEpoch}`,
        });
      }
      const currentSample = {
        ...sample,
        documentToken: "document-e5",
        targetToken: "target-e5",
        sampleSeq: 0,
        text: "current activation",
      };
      settleObservation(85, currentSample);
      await reader.waitForSamples(1);
      expect(reader.readinessNotifications).toEqual([true]);
      expect(reader.samples).toEqual([currentSample]);
      expect(
        h.webContents.debugger.commands.some((command) =>
          command.method.startsWith("Input."),
        ),
      ).toBe(false);
    } finally {
      if (deferredCurrentStartPending) {
        h.webContents.debugger.resolveResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_START,
          undefined,
          { result: { value: true } },
        );
      }
      for (const resolve of pendingObservations.values())
        resolve({ result: { value: sample } });
      h.webContents.debugger.onSendCommand = null;
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("keeps a pending native edit fenced across logical reset and stale detach", async () => {
    vi.useFakeTimers();
    const h = setup(77);
    h.webContents.debugger.attach("1.3");
    const reader = subscribe(h.observer);
    let inputPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.deferResponse("Input.insertText", undefined);
      inputPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      const pendingInsert = h.observer.apply(
        {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "completed by Chromium",
          composing: false,
        },
        () => {},
        (send) => send(),
      );
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some((command) => command.method === "Input.insertText"),
      );

      h.observer.navigationStarted();
      const isAttached = vi
        .spyOn(h.webContents.debugger, "isAttached")
        .mockReturnValue(true);
      try {
        h.webContents.debugger.emitDetach("stale detach");
      } finally {
        isAttached.mockRestore();
        h.webContents.debugger.attached = true;
      }
      let queuedSettled = false;
      const queuedEdit = h.observer.apply(
        {
          kind: "edit",
          documentToken: sample.documentToken,
          targetToken: sample.targetToken ?? "",
          deleteBefore: 1,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "must wait for raw settlement",
          composing: false,
        },
        () => {},
        (send) => send(),
      );
      void queuedEdit.then(() => {
        queuedSettled = true;
      });
      await vi.advanceTimersByTimeAsync(9_999);
      expect(queuedSettled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(queuedEdit).resolves.toEqual({
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .filter((command) => command.method === "Input.insertText"),
      ).toHaveLength(1);

      h.webContents.debugger.resolveResponse("Input.insertText", undefined, {});
      inputPending = false;
      await expect(pendingInsert).resolves.toEqual({
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .filter((command) => command.method === "Input.insertText"),
      ).toHaveLength(1);
    } finally {
      if (inputPending)
        h.webContents.debugger.resolveResponse(
          "Input.insertText",
          undefined,
          {},
        );
      vi.useRealTimers();
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it.each([
    ["a new target", { ...sample, sampleSeq: 1, targetToken: "target-2" }],
    ["keys mode", { ...sample, sampleSeq: 1, mode: "keys" as const, text: "" }],
  ])(
    "returns target-changed when a read observes %s",
    async (_label, current) => {
      const h = setup(58);
      const reader = subscribe(h.observer);
      try {
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
        h.webContents.debugger.responses.set(
          `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
          { result: { value: current } },
        );

        const beforeRead = h.webContents.debugger.commands.length;
        await expect(
          h.session.dispatch(ROOT_TARGET, {
            kind: "cdpApplyTextEdit",
            operation: {
              kind: "read",
              documentToken: sample.documentToken,
              targetToken: sample.targetToken ?? "",
            },
          }),
        ).resolves.toEqual({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: "target-changed",
          sample: current,
        });
        expect(h.webContents.debugger.commands.slice(beforeRead)).toMatchObject(
          [
            {
              method: "Runtime.evaluate",
              params: {
                expression: BROWSER_FIELD_READER_OBSERVE,
                awaitPromise: true,
              },
            },
          ],
        );
      } finally {
        reader.subscription.release();
        h.session.dispose();
      }
    },
  );

  it("refuses a fresh read from a different document even when the target token matches", async () => {
    const h = setup(62);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      const changedFocus = {
        ...sample,
        sampleSeq: 1,
        documentToken: "new-document",
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: changedFocus } },
      );

      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "read",
            documentToken: sample.documentToken,
            targetToken: sample.targetToken ?? "",
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: changedFocus,
      });
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("applies guarded edits, validates field tokens, and cancels composition after observation stops without exposing text", async () => {
    const h = setup(50);
    const reader = subscribe(h.observer);
    const secret = "sensitive typed value";
    logger.entries.length = 0;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));

      h.webContents.debugger.responses.set("Runtime.evaluate:setSelection(", {
        result: { value: false },
      });
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "select",
            documentToken: "document-1",
            targetToken: "wrong-target",
            selectionStart: 2,
            selectionEnd: 4,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample,
      });

      const afterSelect: BrowserFieldReaderSample = {
        ...sample,
        sampleSeq: 1,
        selectionStart: 2,
        selectionEnd: 4,
      };
      h.webContents.debugger.responses.set("Runtime.evaluate:setSelection(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: afterSelect } },
      );
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "select",
            documentToken: "document-1",
            targetToken: "target-1",
            selectionStart: 2,
            selectionEnd: 4,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: afterSelect,
      });

      const afterDeleteInsert: BrowserFieldReaderSample = {
        ...sample,
        sampleSeq: 2,
        text: "field contents after insertion",
        selectionStart: 11,
        selectionEnd: 11,
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: afterDeleteInsert } },
      );
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      const beforeDeleteInsert = h.webContents.debugger.commands.length;
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "edit",
            documentToken: "document-1",
            targetToken: "target-1",
            deleteBefore: 2,
            deleteAfter: 0,
            replaceComposing: false,
            expectedSelection: null,
            text: secret,
            composing: false,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: afterDeleteInsert,
      });
      expect(
        h.webContents.debugger.commands
          .slice(beforeDeleteInsert)
          .map((command) => command.method),
      ).toEqual([
        "Runtime.evaluate",
        "Runtime.evaluate",
        "Input.insertText",
        "Runtime.evaluate",
      ]);
      expect(h.webContents.debugger.commands.at(-2)?.params).toEqual({
        text: secret,
      });
      expect(h.webContents.debugger.commands.at(-1)?.params.expression).toBe(
        BROWSER_FIELD_READER_OBSERVE,
      );

      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      const afterComposition: BrowserFieldReaderSample = {
        ...sample,
        sampleSeq: 3,
        text: "composition snapshot",
        composingStart: 0,
        composingEnd: 10,
        selectionStart: 10,
        selectionEnd: 10,
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
        { result: { value: afterComposition } },
      );
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "edit",
            documentToken: "document-1",
            targetToken: "target-1",
            deleteBefore: 0,
            deleteAfter: 0,
            replaceComposing: true,
            expectedSelection: null,
            text: "composing",
            composing: true,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: afterComposition,
      });
      expect(
        h.webContents.debugger.commands.findLast(
          (command) => command.method === "Input.imeSetComposition",
        ),
      ).toMatchObject({
        method: "Input.imeSetComposition",
        params: { text: "composing" },
      });

      h.webContents.debugger.failures.set(
        "Input.insertText",
        new Error(secret),
      );
      const failedEdit = await h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 0,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: secret,
          composing: false,
        },
      });
      expect(JSON.stringify(failedEdit)).not.toContain(secret);
      expect(logger.entries.join("\n")).not.toContain(secret);
      h.webContents.debugger.failures.delete("Input.insertText");

      reader.subscription.setEnabled(false, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "edit",
            documentToken: "document-1",
            targetToken: "target-1",
            deleteBefore: 0,
            deleteAfter: 0,
            replaceComposing: true,
            expectedSelection: null,
            text: "",
            composing: true,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "applied",
        sample: null,
      });
      expect(h.webContents.debugger.commands.at(-1)).toMatchObject({
        method: "Input.imeSetComposition",
        params: { text: "" },
      });

      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: false },
      });
      const inputsBeforeRefusedCancellation =
        h.webContents.debugger.commands.filter((command) =>
          command.method.startsWith("Input."),
        ).length;
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "edit",
            documentToken: "document-1",
            targetToken: "expired-target",
            deleteBefore: 0,
            deleteAfter: 0,
            replaceComposing: true,
            expectedSelection: null,
            text: "",
            composing: true,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
        compositionNotSent: true,
      });
      expect(
        h.webContents.debugger.commands.filter((command) =>
          command.method.startsWith("Input."),
        ),
      ).toHaveLength(inputsBeforeRefusedCancellation);

      h.observer.navigationStarted();
      await expect(
        h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: {
            kind: "edit",
            documentToken: "document-1",
            targetToken: "expired-target",
            deleteBefore: 0,
            deleteAfter: 0,
            replaceComposing: true,
            expectedSelection: null,
            text: "",
            composing: true,
          },
        }),
      ).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
        compositionNotSent: true,
      });
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it.each([
    [
      "prepareEdit refusal",
      "prepare",
      composingEdit("target-1", "private composing text"),
      { ...sample, sampleSeq: 1 },
    ],
    [
      "stale target",
      "matches",
      composingEdit("stale-target", "private composing text"),
      { ...sample, sampleSeq: 1 },
    ],
    [
      "non-composing commit with an active prior mark",
      "prepare",
      {
        kind: "edit",
        documentToken: "document-1",
        targetToken: "target-1",
        deleteBefore: 0,
        deleteAfter: 0,
        replaceComposing: true,
        expectedSelection: null,
        text: "commit text",
        composing: false,
      },
      {
        ...sample,
        sampleSeq: 1,
        text: "prior marked value",
        composingStart: 0,
        composingEnd: 12,
      },
    ],
    [
      "empty cancellation with an active prior mark",
      "matches",
      composingEdit("target-1", ""),
      {
        ...sample,
        sampleSeq: 1,
        text: "prior marked value",
        composingStart: 0,
        composingEnd: 12,
      },
    ],
  ] as const)(
    "reports an edit's input was not sent after a valid pre-input %s refusal",
    async (_label, refusal, operation, postRefusalSample) => {
      const h = setup(63);
      const reader = subscribe(h.observer);
      try {
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
        h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
          result: { value: refusal === "prepare" ? false : true },
        });
        if (refusal === "matches") {
          h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
            result: { value: false },
          });
        }
        h.webContents.debugger.responses.set(
          `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
          { result: { value: postRefusalSample } },
        );
        const commandStart = h.webContents.debugger.commands.length;

        await expect(
          h.session.dispatch(ROOT_TARGET, {
            kind: "cdpApplyTextEdit",
            operation,
          }),
        ).resolves.toEqual({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: "target-changed",
          sample: postRefusalSample,
          compositionNotSent: true,
        });
        expect(
          h.webContents.debugger.commands
            .slice(commandStart)
            .some((command) =>
              ["Input.imeSetComposition", "Input.insertText"].includes(
                command.method,
              ),
            ),
        ).toBe(false);
        const matchExpressions = h.webContents.debugger.commands
          .slice(commandStart)
          .filter(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          )
          .map((command) => String(command.params.expression));
        if (refusal === "prepare") {
          expect(matchExpressions).toHaveLength(0);
        } else {
          expect(matchExpressions).toHaveLength(1);
          if (operation.text === "") {
            expect(matchExpressions[0]).not.toContain("requirePrepared");
          } else {
            expect(matchExpressions[0]).toContain("requirePrepared");
            expect(matchExpressions[0]).toContain("true");
          }
        }
      } finally {
        reader.subscription.release();
        h.session.dispose();
      }
    },
  );

  it("refuses a field edit when its route changes after matches but before native input", async () => {
    const h = setup(70);
    const reader = subscribe(h.observer);
    h.webContents.debugger.deferResponseForExpression(
      "Runtime.evaluate",
      "matches(",
      undefined,
    );
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      const commandStart = h.webContents.debugger.commands.length;
      let refusal: string | null = null;
      const pending = h.session.dispatchAround(
        ROOT_TARGET,
        {
          kind: "cdpApplyTextEdit",
          operation: composingEdit("target-1", "private composing text"),
        },
        h.session.inputResetCount(),
        (send) => send(1),
        () => refusal,
      );
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches("),
          ),
      );
      refusal = "the target route changed";
      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
        { result: { value: true } },
      );

      const result = await pending;
      expect(result).toMatchObject({
        kind: "cdpApplyTextEdit",
        ok: false,
        error: { kind: "cdp_error" },
      });
      expect(result).not.toHaveProperty("compositionNotSent", true);
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some((command) =>
            ["Input.imeSetComposition", "Input.insertText"].includes(
              command.method,
            ),
          ),
      ).toBe(false);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it.each([
    ["malformed prepareEdit result", "malformed-prepare"],
    ["failed prepareEdit RPC", "failed-prepare"],
    ["malformed matches result", "malformed-matches"],
    ["failed matches RPC", "failed-matches"],
    ["missing refusal snapshot", "missing-snapshot"],
  ] as const)(
    "does not claim composition was unsent after a %s",
    async (_label, scenario) => {
      const h = setup(64);
      const reader = subscribe(h.observer);
      try {
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
        if (scenario === "malformed-prepare") {
          h.webContents.debugger.responses.set(
            "Runtime.evaluate:prepareEdit(",
            { result: { value: null } },
          );
        } else if (scenario === "failed-prepare") {
          h.webContents.debugger.failures.set(
            "Runtime.evaluate",
            new Error("private reader failure"),
          );
        } else {
          h.webContents.debugger.responses.set(
            "Runtime.evaluate:prepareEdit(",
            { result: { value: true } },
          );
        }
        if (scenario === "malformed-matches") {
          h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
            result: { value: "false" },
          });
        } else if (scenario === "failed-matches") {
          h.webContents.debugger.onSendCommand = (command) => {
            if (
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes("matches(")
            )
              h.webContents.debugger.failures.set(
                "Runtime.evaluate",
                new Error("private reader failure"),
              );
          };
        } else {
          h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
            result: { value: false },
          });
        }
        if (scenario === "missing-snapshot") {
          h.webContents.debugger.responses.set(
            `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
            { result: { value: null } },
          );
        } else {
          h.webContents.debugger.responses.set(
            `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
            { result: { value: sample } },
          );
        }
        const result = await h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: composingEdit("target-1", "private composing text"),
        });
        if (
          scenario === "missing-snapshot" ||
          scenario === "failed-prepare" ||
          scenario === "failed-matches"
        ) {
          expect(result).toMatchObject({
            kind: "cdpApplyTextEdit",
            ok: false,
            error: {
              kind: "cdp_error",
              message: "The field edit could not be applied.",
            },
          });
        } else {
          expect(result).toMatchObject({
            kind: "cdpApplyTextEdit",
            ok: true,
            outcome: "target-changed",
          });
        }
        expect(result).not.toHaveProperty("compositionNotSent");
        expect(
          h.webContents.debugger.commands.some((command) =>
            ["Input.imeSetComposition", "Input.insertText"].includes(
              command.method,
            ),
          ),
        ).toBe(false);
      } finally {
        reader.subscription.release();
        h.session.dispose();
      }
    },
  );

  it("does not report an unsent composition when the target changes after imeSetComposition is issued", async () => {
    const h = setup(65);
    const reader = subscribe(h.observer);
    let inputPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: true },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.deferResponse(
        "Input.imeSetComposition",
        undefined,
      );
      inputPending = true;
      const commandStart = h.webContents.debugger.commands.length;
      const pending = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: composingEdit("target-1", "private composing text"),
      });
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands
          .slice(commandStart)
          .some((command) => command.method === "Input.imeSetComposition"),
      );

      h.observer.navigationStarted();
      h.observer.documentCommitted();
      h.webContents.debugger.resolveResponse(
        "Input.imeSetComposition",
        undefined,
        {},
      );
      inputPending = false;
      await expect(pending).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .map((command) => command.method),
      ).toContain("Input.imeSetComposition");
    } finally {
      if (inputPending) {
        h.webContents.debugger.resolveResponse(
          "Input.imeSetComposition",
          undefined,
          {},
        );
      }
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it.each([
    [
      "focus moved to another target",
      { ...sample, sampleSeq: 1, targetToken: "target-2" },
    ],
    ["post-input sample was lost", null],
  ] as const)(
    "does not report composition unsent when the %s",
    async (_label, postInputSample) => {
      const h = setup(67);
      const reader = subscribe(h.observer);
      try {
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
        h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
          result: { value: true },
        });
        h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
          result: { value: true },
        });
        h.webContents.debugger.responses.set(
          `Runtime.evaluate:${BROWSER_FIELD_READER_OBSERVE}`,
          { result: { value: postInputSample } },
        );

        const result = await h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation: composingEdit("target-1", "private composing text"),
        });
        if (postInputSample === null) {
          expect(result).toEqual({
            kind: "cdpApplyTextEdit",
            ok: true,
            outcome: "applied",
            sample: null,
          });
        } else {
          expect(result).toEqual({
            kind: "cdpApplyTextEdit",
            ok: true,
            outcome: "applied",
            sample: postInputSample,
          });
        }
        expect(result).not.toHaveProperty("compositionNotSent");
        expect(
          h.webContents.debugger.commands.some(
            (command) => command.method === "Input.imeSetComposition",
          ),
        ).toBe(true);
      } finally {
        reader.subscription.release();
        h.session.dispose();
      }
    },
  );

  it.each([
    ["Input.imeSetComposition", true],
    ["Input.insertText", false],
  ] as const)(
    "does not report composition as unsent after a failed %s command",
    async (method, composing) => {
      const h = setup(66);
      const reader = subscribe(h.observer);
      try {
        await expect(reader.ready).resolves.toBe(true);
        reader.subscription.setEnabled(true, 1);
        await reader.waitForSamples(1);
        h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
        h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
          result: { value: true },
        });
        h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
          result: { value: true },
        });
        h.webContents.debugger.failures.set(method, new Error("private text"));
        const operation = composing
          ? composingEdit("target-1", "private composing text")
          : {
              ...composingEdit("target-1", "private composing text"),
              composing: false,
              replaceComposing: false,
              expectedSelection: null,
            };

        const result = await h.session.dispatch(ROOT_TARGET, {
          kind: "cdpApplyTextEdit",
          operation,
        });
        expect(result).toMatchObject({
          kind: "cdpApplyTextEdit",
          ok: false,
          error: {
            kind: "cdp_error",
            message: "The field edit could not be applied.",
          },
        });
        expect(result).not.toHaveProperty("compositionNotSent");
        expect(
          h.webContents.debugger.commands.some(
            (command) => command.method === method,
          ),
        ).toBe(true);
      } finally {
        reader.subscription.release();
        h.session.dispose();
      }
    },
  );

  describe("with a field the page has reported", () => {
    const releases: Array<() => void> = [];

    beforeEach(() => {
      useFakeClock();
    });

    afterEach(() => {
      for (const release of releases.splice(0)) release();
      vi.useRealTimers();
    });

    async function reportedField(
      executionContextId: number,
    ): Promise<ReportedField> {
      const h = setup(executionContextId);
      const field = fieldModel(h.webContents.debugger, executionContextId);
      const reader = subscribe(h.observer);
      releases.push(() => {
        reader.subscription.release();
        h.session.dispose();
      });
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true, 1);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler(h.observer.apply.bind(h.observer));
      for (const call of ["prepareEdit(", "matches(", "setSelection("])
        h.webContents.debugger.responses.set(`Runtime.evaluate:${call}`, {
          result: { value: true },
        });
      return {
        session: h.session,
        observer: h.observer,
        reader,
        page: h.webContents.debugger,
        field,
      };
    }

    /** Leaves the next `prepareEdit` unanswered, and waits until it is sent. */
    async function applyUpToPrepare(
      h: ReportedField,
      operation: BrowserCdpTextEditOperation,
    ) {
      h.page.deferResponseForExpression(
        "Runtime.evaluate",
        "prepareEdit(",
        undefined,
      );
      const applied = applyToField(h, operation);
      await h.page.until(() => sentCalls(h.page, "prepareEdit").length === 1);
      return { applied };
    }

    function answerPrepare(page: FakeDebugger): void {
      page.resolveResponseForExpression(
        "Runtime.evaluate",
        "prepareEdit(",
        undefined,
        { result: { value: true } },
      );
    }

    describe("while a load holds the page's answers back", () => {
      it("sends a letter and a deletion without a question, and answers them and a read from the reports", async () => {
        const h = await reportedField(80);
        h.observer.navigationStarted();

        await expect(applyToField(h, letter)).resolves.toEqual(
          appliedWith("hi ayo"),
        );
        await expect(
          applyToField(h, { ...deletion, text: "" }),
        ).resolves.toEqual(appliedWith("hi yo"));
        await expect(
          applyToField(h, {
            kind: "read",
            documentToken: "document-1",
            targetToken: "target-1",
          }),
        ).resolves.toEqual(appliedWith("hi yo"));
        await expect(applyToField(h, select)).resolves.toEqual({
          kind: "cdpApplyTextEdit",
          ok: true,
          outcome: "target-changed",
          sample: null,
        });

        expect(textInput(h.page, 0)).toEqual([...typed("a"), ...BACKSPACE]);
        for (const call of ["prepareEdit", "matches", "setSelection"])
          expect(sentCalls(h.page, call)).toEqual([]);
      });

      it.each([
        {
          what: "sends a letter",
          operation: letter,
          text: "hi ayo",
          input: typed("a"),
        },
        {
          what: "sends a deletion by what the page reported",
          operation: deletion,
          text: "hiayo",
          input: [...BACKSPACE, ...typed("a")],
        },
      ])(
        "$what 50 ms into a load that leaves its question unanswered",
        async ({ operation, text, input }) => {
          const h = await reportedField(81);
          const { applied } = await applyUpToPrepare(h, operation);
          let settled = false;
          void applied.then(() => {
            settled = true;
          });

          h.observer.navigationStarted();
          await vi.advanceTimersByTimeAsync(49);
          expect(settled).toBe(false);
          expect(textInput(h.page, 0)).toEqual([]);
          await passAndTurn(1);

          expect(settled).toBe(true);
          await expect(applied).resolves.toEqual(appliedWith(text));
          expect(textInput(h.page, 0)).toEqual(input);
        },
      );

      it("sends a deletion prepared within the 50 ms, without asking whether it still matches", async () => {
        const h = await reportedField(82);
        const { applied } = await applyUpToPrepare(h, deletion);

        h.field.show({ selectionStart: 2 });
        h.observer.navigationStarted();
        await vi.advanceTimersByTimeAsync(20);
        answerPrepare(h.page);

        await expect(applied).resolves.toEqual(appliedWith("hiayo"));
        expect(textInput(h.page, 0)).toEqual(typed("a"));
        expect(sentCalls(h.page, "matches")).toEqual([]);
      });

      it("goes on with the open word in its field, as keys, until a commit ends it", async () => {
        const h = await reportedField(83);
        await applyToField(h, { ...letter, text: "n", composing: true });
        const beforeLoad = h.page.commands.length;
        h.observer.navigationStarted();
        const update = composingEdit("target-1", "ni");

        await expect(applyToField(h, update)).resolves.toEqual(
          appliedWith("hi niyo"),
        );
        await expect(
          applyToField(h, composingEdit("target-other", "ni")),
        ).resolves.toEqual(refusedUnsent);
        await expect(
          applyToField(h, { ...update, text: "done", composing: false }),
        ).resolves.toEqual(appliedWith("hi doneyo"));
        await expect(applyToField(h, update)).resolves.toEqual(refusedUnsent);

        expect(textInput(h.page, beforeLoad)).toEqual([
          ...BACKSPACE,
          ...typed("ni"),
          ...BACKSPACE,
          ...BACKSPACE,
          ...typed("done"),
        ]);
      });

      it.each([
        { what: "the same composing text again", composing: true },
        { what: "the commit of the word typed as letters", composing: false },
      ])(
        "answers $what at once, with no key and no new report",
        async ({ composing }) => {
          const h = await reportedField(109);
          h.observer.navigationStarted();
          await applyToField(h, { ...letter, text: "ni", composing: true });
          const before = h.page.commands.length;
          let settled = false;

          const applied = applyToField(h, {
            ...composingEdit("target-1", "ni"),
            composing,
          });
          void applied.then(() => {
            settled = true;
          });
          await vi.advanceTimersByTimeAsync(0);

          expect(settled).toBe(true);
          await expect(applied).resolves.toEqual(appliedWith("hi niyo"));
          expect(textInput(h.page, before)).toEqual([]);
        },
      );

      it("takes a word composed before the load back whole, and after that only what differs", async () => {
        const h = await reportedField(92);
        await applyToField(h, { ...letter, text: "n", composing: true });
        h.observer.navigationStarted();
        async function inputFor(text: string): Promise<string[]> {
          const before = h.page.commands.length;
          await applyToField(h, composingEdit("target-1", text));
          return textInput(h.page, before);
        }

        await expect(inputFor("ni")).resolves.toEqual([
          ...BACKSPACE,
          ...typed("ni"),
        ]);
        await expect(inputFor("nin")).resolves.toEqual(typed("n"));
        await expect(inputFor("no")).resolves.toEqual([
          ...BACKSPACE,
          ...BACKSPACE,
          ...typed("o"),
        ]);
      });

      const otherInput: ReadonlyArray<{
        readonly what: string;
        readonly command: BrowserCdpInputCommand;
        readonly ends: boolean;
      }> = [
        { what: "a mouse press", command: MOUSE_PRESS, ends: true },
        { what: "a touch start", command: TOUCH_START, ends: true },
        { what: "a key down", command: keyCommand("keyDown"), ends: true },
        {
          what: "a select",
          command: { kind: "cdpApplyTextEdit", operation: select },
          ends: true,
        },
        { what: "a key up", command: keyCommand("keyUp"), ends: false },
      ];

      /** A load that is cancelled, with "ni" typed into it as letters. */
      async function afterWordTypedAsLetters(
        executionContextId: number,
      ): Promise<ReportedField> {
        const h = await reportedField(executionContextId);
        h.observer.navigationStarted();
        await applyToField(h, {
          ...letter,
          text: "ni",
          composing: true,
        });
        const reports = h.reader.samples.length;
        h.observer.navigationSettled();
        await h.reader.waitForSamples(reports + 1);
        return h;
      }

      const range = (deleteBefore: number): string =>
        `"deleteBefore":${deleteBefore},"deleteAfter":0,"replaceComposing":false`;

      it.each([
        { composing: true, command: "compose:nin" },
        { composing: false, command: "insert:nin" },
      ])(
        "has the page select a word typed as letters before $command takes its place",
        async ({ composing, command }) => {
          const h = await afterWordTypedAsLetters(93);
          const before = h.page.commands.length;

          await applyToField(h, {
            ...composingEdit("target-1", "nin"),
            composing,
            deleteBefore: 7,
            deleteAfter: 1,
          });

          expect(sentCalls(h.page, "prepareEdit")).toEqual([
            expect.stringContaining(range(2)),
          ]);
          expect(textInput(h.page, before)).toEqual([command]);
        },
      );

      it("has the page select a word typed as letters before it is cancelled", async () => {
        const h = await afterWordTypedAsLetters(108);
        const before = h.page.commands.length;

        await applyToField(h, composingEdit("target-1", ""));

        expect(sentCalls(h.page, "prepareEdit")).toEqual([
          expect.stringContaining(range(2)),
        ]);
        expect(textInput(h.page, before)).toEqual(["compose:"]);
      });

      it.each([0, 3])(
        "asks for the edit's own range, %i before, when it does not replace the word typed as letters",
        async (deleteBefore) => {
          const h = await afterWordTypedAsLetters(94);
          const before = h.page.commands.length;

          await applyToField(h, {
            ...composingEdit("target-1", "nin"),
            deleteBefore,
            replaceComposing: false,
          });

          expect(sentCalls(h.page, "prepareEdit")).toEqual([
            expect.stringContaining(range(deleteBefore)),
          ]);
          expect(textInput(h.page, before)).toEqual(["compose:nin"]);
        },
      );

      it.each([
        { text: "nin", input: typed("nin") },
        { text: "", input: BACKSPACE },
      ])(
        "puts '$text' over the selected word by keys when a second load starts",
        async ({ text, input }) => {
          const h = await afterWordTypedAsLetters(104);
          const before = h.page.commands.length;
          h.page.deferResponseForExpression(
            "Runtime.evaluate",
            "matches(",
            undefined,
          );
          const applied = applyToField(h, composingEdit("target-1", text));
          await h.page.until(() => sentCalls(h.page, "matches").length === 1);

          h.observer.navigationStarted();
          h.page.resolveResponseForExpression(
            "Runtime.evaluate",
            "matches(",
            undefined,
            { result: { value: true } },
          );

          await expect(applied).resolves.toMatchObject({ outcome: "applied" });
          expect(textInput(h.page, before)).toEqual(input);
        },
      );

      it("refuses the word typed as letters when a second load leaves its selection unanswered", async () => {
        const h = await afterWordTypedAsLetters(105);
        const before = h.page.commands.length;
        const { applied } = await applyUpToPrepare(
          h,
          composingEdit("target-1", "nin"),
        );

        h.observer.navigationStarted();
        await passAndTurn(50);

        await expect(applied).resolves.toEqual(refusedUnsent);
        expect(textInput(h.page, before)).toEqual([]);
      });

      it.each(otherInput)(
        "has the page select a word typed as letters after $what only where that cannot have ended it (ends: $ends)",
        async ({ command, ends }) => {
          const h = await afterWordTypedAsLetters(106);
          await expect(
            h.session.dispatch(ROOT_TARGET, command),
          ).resolves.toMatchObject({
            ok: true,
          });
          const before = h.page.commands.length;

          await expect(
            applyToField(h, composingEdit("target-1", "nin")),
          ).resolves.toMatchObject(
            ends
              ? {
                  outcome: "target-changed",
                  sample: { mode: "mirrored" },
                  compositionNotSent: true,
                }
              : { outcome: "applied" },
          );

          expect(sentCalls(h.page, "prepareEdit")).toHaveLength(ends ? 0 : 1);
          expect(textInput(h.page, before)).toEqual(
            ends ? [] : ["compose:nin"],
          );
        },
      );

      it.each([
        { what: "a line break", text: "a\nb" },
        { what: "a control character", text: "a\u0007" },
        { what: "101 letters", text: "a".repeat(101) },
      ])("refuses $what and sends nothing", async ({ text }) => {
        const h = await reportedField(95);
        h.observer.navigationStarted();

        await expect(applyToField(h, { ...letter, text })).resolves.toEqual(
          refusedUnsent,
        );

        expect(textInput(h.page, 0)).toEqual([]);
      });

      it("refuses to replace a word that holds an emoji", async () => {
        const h = await reportedField(96);
        await applyToField(h, {
          ...letter,
          text: "\u{1f44d}",
          composing: true,
        });
        const beforeLoad = h.page.commands.length;
        h.observer.navigationStarted();

        await expect(
          applyToField(h, composingEdit("target-1", "a")),
        ).resolves.toEqual(refusedUnsent);

        expect(textInput(h.page, beforeLoad)).toEqual([]);
      });

      it.each(otherInput)(
        "replaces an open word after $what only where that cannot have ended it (ends: $ends)",
        async ({ command, ends }) => {
          const h = await reportedField(97);
          await applyToField(h, { ...letter, text: "n", composing: true });
          await expect(
            h.session.dispatch(ROOT_TARGET, command),
          ).resolves.toMatchObject({
            ok: true,
          });
          const beforeLoad = h.page.commands.length;
          h.observer.navigationStarted();

          await expect(
            applyToField(h, composingEdit("target-1", "ni")),
          ).resolves.toEqual(ends ? refusedUnsent : appliedWith("hi niyo"));

          expect(textInput(h.page, beforeLoad)).toEqual(
            ends ? [] : [...BACKSPACE, ...typed("ni")],
          );
        },
      );

      it.each([
        {
          what: "sends keys",
          text: "a",
          result: appliedWith("hi ayo"),
          input: typed("a"),
        },
        {
          what: "refuses a line break as unsent",
          text: "a\nb",
          result: refusedUnsent,
          input: [],
        },
      ])(
        "$what when the load starts between the check and its answer",
        async ({ text, result, input }) => {
          const h = await reportedField(98);
          h.page.deferResponseForExpression(
            "Runtime.evaluate",
            "matches(",
            undefined,
          );
          const applied = applyToField(h, { ...letter, text });
          await h.page.until(() => sentCalls(h.page, "matches").length === 1);

          h.observer.navigationStarted();
          h.page.resolveResponseForExpression(
            "Runtime.evaluate",
            "matches(",
            undefined,
            { result: { value: true } },
          );

          await expect(applied).resolves.toEqual(result);
          expect(textInput(h.page, 0)).toEqual(input);
        },
      );

      it.each([
        {
          what: "before the caret",
          before: 2,
          after: 0,
          key: "Backspace",
          openWord: false,
        },
        {
          what: "after the caret",
          before: 0,
          after: 2,
          key: "Delete",
          openWord: false,
        },
        {
          what: "beside an open word",
          before: 2,
          after: 0,
          key: "Backspace",
          openWord: true,
        },
      ])(
        "deletes the range selected $what with one $key",
        async ({ before, after, key, openWord }) => {
          const h = await reportedField(99);
          if (openWord)
            await applyToField(h, { ...letter, text: "n", composing: true });
          const prepared = sentCalls(h.page, "prepareEdit").length;
          const from = h.page.commands.length;
          h.page.deferResponseForExpression(
            "Runtime.evaluate",
            "prepareEdit(",
            undefined,
          );
          const applied = applyToField(h, {
            ...letter,
            text: "",
            deleteBefore: before,
            deleteAfter: after,
          });
          await h.page.until(
            () => sentCalls(h.page, "prepareEdit").length > prepared,
          );

          h.observer.navigationStarted();
          const caret = openWord ? 4 : 3;
          h.field.show({
            selectionStart: caret - before,
            selectionEnd: caret + after,
          });
          answerPrepare(h.page);

          await expect(applied).resolves.toMatchObject({ outcome: "applied" });
          expect(textInput(h.page, from)).toEqual([
            `rawKeyDown:${key}`,
            `keyUp:${key}`,
          ]);
        },
      );

      it.each([
        { composingStart: null, result: refusedUnsent, input: [] },
        {
          composingStart: 3,
          result: appliedWith("hi niyo"),
          input: [...BACKSPACE, ...typed("ni")],
        },
      ])(
        "replaces the open word after a sample with composingStart $composingStart only if it still shows one",
        async ({ composingStart, result, input }) => {
          const h = await reportedField(100);
          await applyToField(h, { ...letter, text: "n", composing: true });
          h.field.show({ composingStart });
          const beforeLoad = h.page.commands.length;
          h.observer.navigationStarted();

          await expect(
            applyToField(h, composingEdit("target-1", "ni")),
          ).resolves.toEqual(result);
          expect(textInput(h.page, beforeLoad)).toEqual(input);
        },
      );

      it("types a new letter without a Backspace once a sample shows no composition", async () => {
        const h = await reportedField(101);
        await applyToField(h, { ...letter, text: "n", composing: true });
        h.field.show({ composingStart: null, composingEnd: null });
        const beforeLoad = h.page.commands.length;
        h.observer.navigationStarted();

        await expect(
          applyToField(h, { ...letter, text: "b", composing: true }),
        ).resolves.toEqual(appliedWith("hi nbyo"));

        expect(textInput(h.page, beforeLoad)).toEqual(typed("b"));
      });

      it("keeps the word through a report from before its text", async () => {
        const h = await reportedField(102);
        h.field.reporting = false;
        h.page.deferResponse("Input.imeSetComposition", undefined);
        const composed = applyToField(h, {
          ...letter,
          text: "n",
          composing: true,
        });
        await h.page.until(() => textInput(h.page, 0).length === 1);
        h.field.stale({ composingStart: null, composingEnd: null });
        h.page.resolveResponse("Input.imeSetComposition", undefined, {});
        await composed;
        h.field.reporting = true;
        const beforeLoad = h.page.commands.length;
        h.observer.navigationStarted();

        await expect(
          applyToField(h, composingEdit("target-1", "ni")),
        ).resolves.toEqual(appliedWith("hi niyo"));
        expect(textInput(h.page, beforeLoad)).toEqual([
          ...BACKSPACE,
          ...typed("ni"),
        ]);
      });

      it.each([
        {
          what: "focus left its field",
          targetToken: "target-2",
          leave: (h: ReportedField): void => {
            h.field.show({ targetToken: "target-2" });
          },
        },
        {
          what: "another document committed",
          targetToken: "target-1",
          leave: (h: ReportedField): void => {
            h.session.notifyDocumentCommitted();
          },
        },
      ])(
        "types only the new letter once $what, with the old word left open",
        async ({ targetToken, leave }) => {
          const h = await reportedField(107);
          await applyToField(h, { ...letter, text: "n", composing: true });
          leave(h);
          const beforeLoad = h.page.commands.length;
          h.observer.navigationStarted();

          await expect(
            applyToField(h, { ...letter, targetToken, text: "b" }),
          ).resolves.toEqual(appliedWith("hi nbyo"));

          expect(textInput(h.page, beforeLoad)).toEqual(typed("b"));
        },
      );

      it("lets go of a key the page never answers once another document is there", async () => {
        const h = await reportedField(103);
        h.observer.navigationStarted();
        h.page.deferResponse("Input.dispatchKeyEvent", undefined);
        const first = applyToField(h, letter);
        const second = applyToField(h, { ...letter, text: "b" });
        await h.page.until(() => textInput(h.page, 0).length === 1);

        h.session.notifyDocumentCommitted();

        await expect(first).resolves.toMatchObject({ ok: false });
        await expect(second).resolves.toEqual(appliedWith("hi abyo"));
        expect(textInput(h.page, 0)).toEqual(typed("ab"));
      });

      it("sends three letters in order when the load starts on the first one's question", async () => {
        const h = await reportedField(84);
        const allWaiting = Promise.withResolvers<void>();
        let calls = 0;
        h.session.setFieldEditHandler((operation, ensureAllowed, withFocus) => {
          const result = h.observer.apply(operation, ensureAllowed, withFocus);
          calls += 1;
          if (calls === 3) allWaiting.resolve();
          return result;
        });
        const { applied: first } = await applyUpToPrepare(h, letter);
        const second = applyToField(h, { ...letter, text: "b" });
        const third = applyToField(h, { ...letter, text: "c" });
        await allWaiting.promise;

        h.observer.navigationStarted();
        await passAndTurn(50);

        await expect(
          Promise.all([first, second, third]),
        ).resolves.toMatchObject([
          { outcome: "applied" },
          { outcome: "applied" },
          { outcome: "applied" },
        ]);
        expect(textInput(h.page, 0)).toEqual(typed("abc"));
      });

      it("refuses a letter for the old field once a page is there, while a further load runs", async () => {
        const h = await reportedField(85);
        h.observer.navigationStarted();
        h.observer.documentCommitted();

        await expect(applyToField(h, letter)).resolves.toEqual(refusedUnsent);
        expect(textInput(h.page, 0)).toEqual([]);
      });

      it.each([
        {
          what: "a Backspace",
          before: {},
          edit: { ...letter, text: "", deleteBefore: 1 },
          text: "hiyo",
          input: BACKSPACE,
        },
        {
          what: "two Backspaces",
          before: {},
          edit: { ...letter, text: "", deleteBefore: 2 },
          text: "hyo",
          input: [...BACKSPACE, ...BACKSPACE],
        },
        {
          what: "a text over a selection",
          before: { selectionStart: 0, selectionEnd: 2 },
          edit: { ...letter, deleteBefore: 2 },
          text: "a yo",
          input: typed("a"),
        },
        {
          what: "an autocorrection",
          before: { text: "teh ", selectionStart: 4, selectionEnd: 4 },
          edit: { ...letter, text: "the ", deleteBefore: 4 },
          text: "the ",
          input: [...BACKSPACE, ...BACKSPACE, ...BACKSPACE, ...typed("he ")],
        },
      ])(
        "sends $what as keys, and answers with the field",
        async ({ before, edit, text, input }) => {
          const h = await reportedField(110);
          h.field.show(before);
          h.observer.navigationStarted();

          await expect(applyToField(h, edit)).resolves.toEqual(
            appliedWith(text),
          );

          expect(textInput(h.page, 0)).toEqual(input);
        },
      );

      it.each([
        {
          what: "a deletion behind the caret",
          before: {},
          edit: { ...letter, deleteAfter: 1 },
        },
        {
          what: "a selection the page does not show",
          before: {},
          edit: { ...letter, expectedSelection: { start: 0, end: 1 } },
        },
        {
          what: "a range that is not the whole selection",
          before: { selectionStart: 0, selectionEnd: 2 },
          edit: { ...letter, deleteBefore: 1 },
        },
        {
          what: "a range that starts before the window",
          before: { windowStart: 10, selectionStart: 11, selectionEnd: 11 },
          edit: { ...letter, deleteBefore: 2 },
        },
        {
          what: "a letter while the field shows a selection",
          before: { selectionStart: 0, selectionEnd: 2 },
          edit: letter,
        },
      ])("refuses $what and sends nothing", async ({ before, edit }) => {
        const h = await reportedField(111);
        h.field.show(before);
        h.observer.navigationStarted();

        await expect(applyToField(h, edit)).resolves.toEqual(refusedUnsent);

        expect(textInput(h.page, 0)).toEqual([]);
      });

      it.each([
        {
          what: "its field",
          targetToken: "target-1",
          change: {},
          outcome: "applied",
        },
        {
          what: "another field",
          targetToken: "target-2",
          change: {},
          outcome: "target-changed",
        },
        {
          what: "a field that takes keys only",
          targetToken: "target-1",
          change: { mode: "keys" as const },
          outcome: "target-changed",
        },
      ])(
        "answers a read of $what as $outcome, with what the page reported",
        async ({ targetToken, change, outcome }) => {
          const h = await reportedField(112);
          h.field.show(change);
          h.observer.navigationStarted();

          await expect(
            applyToField(h, {
              kind: "read",
              documentToken: "document-1",
              targetToken,
            }),
          ).resolves.toEqual({ ...appliedWith("hi yo"), outcome });
        },
      );

      it.each([
        {
          what: "an edit",
          waiting: async (h: ReportedField) => {
            const answer = applyToField(h, letter);
            await h.page.until(() => textInput(h.page, 0).length === 1);
            return { answer };
          },
        },
        {
          what: "a read",
          waiting: async (h: ReportedField) => {
            await h.session.dispatch(ROOT_TARGET, keyCommand("keyDown"));
            return {
              answer: applyToField(h, {
                kind: "read",
                documentToken: "document-1",
                targetToken: "target-1",
              }),
            };
          },
        },
      ])(
        "answers $what that waits for a report with no sample once another page is there",
        async ({ waiting }) => {
          const h = await reportedField(113);
          h.field.reporting = false;
          h.observer.navigationStarted();
          const { answer } = await waiting(h);
          await vi.advanceTimersByTimeAsync(0);
          const reports = h.reader.samples.length;

          h.observer.documentCommitted();
          h.field.show({ text: "the page before" });

          await expect(answer).resolves.toEqual(sentUnasked);
          expect(h.reader.samples).toHaveLength(reports);
          expect(h.session.fieldReports.now()).toBeNull();
        },
      );

      it("answers a deletion of two letters past the report of the first", async () => {
        const h = await reportedField(119);
        h.field.reporting = false;
        h.observer.navigationStarted();
        const answer = applyToField(h, {
          ...letter,
          text: "",
          deleteBefore: 2,
        });
        await vi.advanceTimersByTimeAsync(0);

        h.field.stale({ text: "hiyo", selectionStart: 2, selectionEnd: 2 });
        await vi.advanceTimersByTimeAsync(0);
        h.field.stale({});

        await expect(answer).resolves.toEqual(appliedWith("hyo"));
      });

      it("refuses a deletion that still waits for a report when the last capture leaves", async () => {
        const h = await reportedField(114);
        h.field.reporting = false;
        await h.session.dispatch(ROOT_TARGET, keyCommand("keyDown"));
        h.observer.navigationStarted();
        const before = h.page.commands.length;
        const answer = applyToField(h, { ...deletion, text: "" });
        await vi.advanceTimersByTimeAsync(0);

        h.reader.subscription.release();

        await expect(answer).resolves.toEqual(refusedUnsent);
        expect(textInput(h.page, before)).toEqual([]);
      });

      /** Leaves the observation behind the next field command unanswered. */
      async function applyUpToSample(
        h: ReportedField,
        operation: BrowserCdpTextEditOperation,
      ) {
        h.page.deferResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
        );
        const observations = (): number =>
          runtimeExpressionCount(h.page.commands, BROWSER_FIELD_READER_OBSERVE);
        const before = observations();
        const answer = applyToField(h, operation);
        await h.page.until(() => observations() > before);
        return { answer };
      }

      it.each([
        {
          what: "an applied edit",
          prepared: true,
          result: appliedWith("hi ayo"),
        },
        {
          what: "an edit the page refused",
          prepared: false,
          result: {
            ...appliedWith("hi yo"),
            outcome: "target-changed",
            compositionNotSent: true,
          },
        },
      ])(
        "answers $what from the reports when a load starts while its sample is out",
        async ({ prepared, result }) => {
          const h = await reportedField(115);
          h.page.responses.set("Runtime.evaluate:prepareEdit(", {
            result: { value: prepared },
          });
          const { answer } = await applyUpToSample(h, letter);

          h.observer.navigationStarted();

          await expect(answer).resolves.toEqual(result);
        },
      );

      it("refuses a letter for a field the page did not report last", async () => {
        const h = await reportedField(86);
        h.field.show({ targetToken: "target-2" });
        h.observer.navigationStarted();

        await expect(applyToField(h, letter)).resolves.toEqual(refusedUnsent);
        expect(textInput(h.page, 0)).toEqual([]);
      });
    });

    describe("reports while a load runs", () => {
      it("reach the capture at once, also the one held back for its first observation", async () => {
        const h = setup(116);
        const reader = subscribe(h.observer);
        releases.push(() => {
          reader.subscription.release();
          h.session.dispose();
        });
        await expect(reader.ready).resolves.toBe(true);
        h.webContents.debugger.deferResponseForExpression(
          "Runtime.evaluate",
          BROWSER_FIELD_READER_OBSERVE,
          undefined,
        );
        reader.subscription.setEnabled(true, 1);
        await h.webContents.debugger.until(
          () =>
            runtimeExpressionCount(
              h.webContents.debugger.commands,
              BROWSER_FIELD_READER_OBSERVE,
            ) === 1,
        );
        emitSample(h.webContents.debugger, 116, { ...sample, sampleSeq: 1 });
        expect(reader.samples).toEqual([]);

        h.observer.navigationStarted();
        expect(reader.samples.map(({ sampleSeq }) => sampleSeq)).toEqual([1]);
        emitSample(h.webContents.debugger, 116, { ...sample, sampleSeq: 2 });

        expect(reader.samples.map(({ sampleSeq }) => sampleSeq)).toEqual([
          1, 2,
        ]);
      });

      it("show the capture a word typed as letters as still open", async () => {
        const h = await reportedField(110);
        h.observer.navigationStarted();

        await applyToField(h, { ...letter, text: "ni", composing: true });

        expect(h.reader.samples.at(-1)).toMatchObject({
          text: "hi niyo",
          composingStart: 3,
          composingEnd: 5,
        });
      });

      it("refuse a deletion that waited while the focus moved to another field", async () => {
        const h = await reportedField(111);
        h.observer.navigationStarted();
        h.field.reporting = false;
        await h.session.dispatch(ROOT_TARGET, keyCommand("keyDown"));
        const before = h.page.commands.length;
        const refused = applyToField(h, deletion);
        await vi.advanceTimersByTimeAsync(0);

        h.field.show({ targetToken: "target-other", text: "yo" });

        await expect(refused).resolves.toEqual(refusedUnsent);
        expect(textInput(h.page, before)).toEqual([]);
      });
    });

    describe("a question's limit", () => {
      const checkWithPreparation = `globalThis.traycerFieldReader?.matches(${JSON.stringify({ documentToken: "document-1", targetToken: "target-1", requirePrepared: true })})`;
      const limit = (): string => `Date.now() > ${Date.now() + 25} ? `;
      const isLimited = (expression: string): boolean =>
        expression.startsWith("Date.now() > ");

      it("is carried by preparing a deletion, 25 ms after it is sent, and not by the check after it", async () => {
        const h = await reportedField(87);
        const carried = `${limit()}"late" : globalThis.traycerFieldReader?.prepareEdit(`;

        await applyToField(h, deletion);

        const prepared = sentCalls(h.page, "prepareEdit");
        expect(prepared).toHaveLength(1);
        expect(prepared[0]?.startsWith(carried)).toBe(true);
        expect(sentCalls(h.page, "matches")).toEqual([checkWithPreparation]);
      });

      it("is dropped to ask again when the page came to the question too late", async () => {
        const h = await reportedField(88);
        h.page.responses.delete("Runtime.evaluate:prepareEdit(");
        h.page.responses.set(
          'Runtime.evaluate:? "late" : globalThis.traycerFieldReader?.prepareEdit(',
          { result: { value: "late" } },
        );
        h.page.responses.set("Runtime.evaluate:prepareEdit(", {
          result: { value: true },
        });

        await expect(applyToField(h, deletion)).resolves.toMatchObject({
          outcome: "applied",
        });

        expect(sentCalls(h.page, "prepareEdit").map(isLimited)).toEqual([
          true,
          false,
        ]);
        expect(insertedTexts(h.page)).toEqual(["a"]);
      });

      it("is left off after a slow answer, until the page answers in time over a second later", async () => {
        const h = await reportedField(89);
        const { applied } = await applyUpToPrepare(h, deletion);
        await vi.advanceTimersByTimeAsync(26);
        answerPrepare(h.page);
        await applied;

        async function nextPreparationIsLimited(): Promise<boolean[]> {
          const before = sentCalls(h.page, "prepareEdit").length;
          await applyToField(h, deletion);
          return sentCalls(h.page, "prepareEdit").slice(before).map(isLimited);
        }

        await expect(nextPreparationIsLimited()).resolves.toEqual([false]);
        await vi.advanceTimersByTimeAsync(1_001);
        // Still left off here: this answer is the one that clears the page.
        await expect(nextPreparationIsLimited()).resolves.toEqual([false]);
        await expect(nextPreparationIsLimited()).resolves.toEqual([true]);
      });

      it("is left off both of a letter's questions", async () => {
        const h = await reportedField(90);

        await applyToField(h, letter);

        expect(sentCalls(h.page, "prepareEdit").map(isLimited)).toEqual([
          false,
        ]);
        expect(sentCalls(h.page, "matches")).toEqual([checkWithPreparation]);
      });

      it("is carried by a select", async () => {
        const h = await reportedField(91);
        const carried = `${limit()}"late" : globalThis.traycerFieldReader?.setSelection(`;

        await applyToField(h, select);

        const sent = sentCalls(h.page, "setSelection");
        expect(sent).toHaveLength(1);
        expect(sent[0]?.startsWith(carried)).toBe(true);
      });
    });
  });
});
