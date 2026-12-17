import { FIELD_SAMPLE as sample } from "./input-event-fixtures";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserCdpTextEditOperation } from "@traycer/protocol/host/browser/cdp-contracts";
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

  it("cancels a queued edit on navigation while the active edit keeps its turn", async () => {
    const h = setup(61);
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
      h.webContents.debugger.deferResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
      );
      deferredMatchesPending = true;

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

      let activeSettled = false;
      void activeEdit.then(() => {
        activeSettled = true;
      });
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

      h.observer.navigationStarted();
      await expect(queuedEdit).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });
      expect(activeSettled).toBe(false);
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some(
            (command) =>
              command.method === "Runtime.evaluate" &&
              String(command.params.expression).includes('"deleteBefore":3'),
          ),
      ).toBe(false);
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .some((command) => command.method === "Input.insertText"),
      ).toBe(false);

      h.webContents.debugger.resolveResponseForExpression(
        "Runtime.evaluate",
        "matches(",
        undefined,
        { result: { value: true } },
      );
      deferredMatchesPending = false;
      await expect(activeEdit).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: null,
      });
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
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

  it("stops a deferred start in its original context after cancelled navigation", async () => {
    const h = setup(48);
    const reader = subscribe(h.observer);
    let deferredStartConsumed = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.deferResponse("Runtime.evaluate", undefined);
      reader.subscription.setEnabled(true, 1);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 48 &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      deferredStartConsumed = true;

      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 49,
      });
      h.observer.navigationStarted();
      h.observer.navigationSettled();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_SOURCE,
          ) >= 2,
      );
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 49 &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      await reader.waitForSamples(1);

      h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {});
      deferredStartConsumed = false;
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 48 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      expect(
        h.webContents.debugger.commands.filter(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      ).toEqual([
        expect.objectContaining({
          params: { contextId: 48, expression: BROWSER_FIELD_READER_STOP },
        }),
      ]);

      emitSample(h.webContents.debugger, 49, {
        ...sample,
        sampleSeq: 1,
        text: "newer document reader remains active",
      });
      expect(reader.samples.at(-1)?.text).toBe(
        "newer document reader remains active",
      );

      reader.subscription.release();
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 49 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      const stopContexts = h.webContents.debugger.commands
        .filter(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        )
        .map((command) => command.params.contextId);
      expect(stopContexts).toEqual([48, 49]);
    } finally {
      if (deferredStartConsumed) {
        h.webContents.debugger.resolveResponse(
          "Runtime.evaluate",
          undefined,
          {},
        );
      }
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

  it("stops the old reader before the last capture leaves during navigation", async () => {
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
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 46 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      );
      expect(
        h.webContents.debugger.commands.filter(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.contextId === 46 &&
            command.params.expression === BROWSER_FIELD_READER_STOP,
        ),
      ).toHaveLength(1);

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
    ["invalid context", "invalid-context"],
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
        if (scenario === "invalid-context") h.observer.navigationStarted();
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
        } else if (scenario === "invalid-context") {
          expect(result).toMatchObject({
            kind: "cdpApplyTextEdit",
            ok: true,
            outcome: "target-changed",
            sample: null,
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
});
