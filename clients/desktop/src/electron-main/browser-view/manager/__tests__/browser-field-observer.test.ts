import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserCdpTextEditOperation } from "@traycer/protocol/host/browser/cdp-contracts";
import {
  BROWSER_FIELD_READER_BINDING,
  BROWSER_FIELD_READER_READ,
  BROWSER_FIELD_READER_SOURCE,
  BROWSER_FIELD_READER_START,
  BROWSER_FIELD_READER_STOP,
  type BrowserFieldReaderSample,
} from "@traycer/protocol/host/browser/field-reader";
import { BrowserFieldObserver } from "../browser-field-observer";
import type { BrowserFieldSubscription } from "../browser-field-observer";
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
const sample: BrowserFieldReaderSample = {
  documentToken: "document-1",
  sampleSeq: 0,
  targetToken: "target-1",
  mode: "mirrored",
  inputType: "text",
  inputMode: null,
  enterKeyHint: null,
  autocapitalize: null,
  autocorrect: null,
  spellcheck: null,
  multiline: false,
  text: "current field contents",
  windowStart: 0,
  selectionStart: 4,
  selectionEnd: 4,
  composingStart: null,
  composingEnd: null,
  rect: null,
};

interface SubscribedReader {
  readonly ready: Promise<boolean>;
  readonly samples: BrowserFieldReaderSample[];
  readonly subscription: BrowserFieldSubscription;
  waitForSamples(count: number): Promise<void>;
  waitForFailure(): Promise<void>;
}

function subscribe(observer: BrowserFieldObserver): SubscribedReader {
  const samples: BrowserFieldReaderSample[] = [];
  const sampleWaiters: Array<() => void> = [];
  let failureCount = 0;
  const failureWaiters: Array<() => void> = [];
  let resolveReady!: (supported: boolean) => void;
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve;
  });
  const subscription = observer.subscribe(
    (nextSample) => {
      samples.push(nextSample);
      for (const resolve of sampleWaiters.splice(0)) resolve();
    },
    resolveReady,
    () => {
      failureCount += 1;
      for (const resolve of failureWaiters.splice(0)) resolve();
    },
  );
  return {
    ready,
    samples,
    subscription,
    waitForSamples: async (count) => {
      while (samples.length < count)
        await new Promise<void>((resolve) => sampleWaiters.push(resolve));
    },
    waitForFailure: async () => {
      if (failureCount > 0) return;
      await new Promise<void>((resolve) => failureWaiters.push(resolve));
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
  return { ...harness, observer: new BrowserFieldObserver(harness.session) };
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

afterEach(() => {
  vi.restoreAllMocks();
});

describe("BrowserFieldObserver", () => {
  it("shares one reader across captures, samples enabled subscribers only, and rereads on repeated enable", async () => {
    const h = setup(40);
    const first = subscribe(h.observer);
    const second = subscribe(h.observer);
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

      first.subscription.setEnabled(true);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      await first.waitForSamples(1);
      expect(first.samples).toEqual([sample]);
      emitSample(h.webContents.debugger, 40, { ...sample, sampleSeq: 1 });
      expect(first.samples).toEqual([sample, { ...sample, sampleSeq: 1 }]);
      expect(second.samples).toEqual([]);

      second.subscription.setEnabled(true);
      await Promise.all([first.waitForSamples(3), second.waitForSamples(1)]);
      expect(first.samples.at(-1)).toEqual(sample);
      expect(second.samples).toEqual([sample]);
      emitSample(h.webContents.debugger, 40, {
        ...sample,
        sampleSeq: 1,
        text: "both owners",
      });
      expect(first.samples.at(-1)?.text).toBe("both owners");
      expect(second.samples.at(-1)).toEqual({
        ...sample,
        sampleSeq: 1,
        text: "both owners",
      });

      const readsBeforeRepeat = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_READ,
      );
      first.subscription.setEnabled(true);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_READ,
          ) > readsBeforeRepeat,
      );
      await Promise.all([first.waitForSamples(5), second.waitForSamples(3)]);
      emitSample(h.webContents.debugger, 40, {
        ...sample,
        sampleSeq: 2,
        text: "fresh snapshot",
      });
      expect(first.samples.at(-1)?.text).toBe("fresh snapshot");
      expect(second.samples.at(-1)?.text).toBe("fresh snapshot");
    } finally {
      first.subscription.release();
      second.subscription.release();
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
      reader.subscription.setEnabled(true);
      h.session.setFieldEditHandler((operation) => h.observer.apply(operation));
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
          BROWSER_FIELD_READER_READ,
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
        BROWSER_FIELD_READER_READ,
      );
      h.webContents.debugger.responses.set("Page.createIsolatedWorld", {
        executionContextId: 42,
      });
      h.session.renewAttachment();
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_SOURCE,
          ) >= 3,
      );
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_READ,
          ) > readsBeforeRenewal,
      );
      await reader.waitForSamples(3);
      const samplesBeforeStaleRenewalBinding = reader.samples.length;
      emitSample(h.webContents.debugger, 41, {
        ...sample,
        sampleSeq: 1,
        text: "retired attachment context",
      });
      expect(reader.samples).toHaveLength(samplesBeforeStaleRenewalBinding);
      emitSample(h.webContents.debugger, 42, {
        ...sample,
        sampleSeq: 1,
        text: "renewed attachment context",
      });
      expect(reader.samples.at(-1)?.text).toBe("renewed attachment context");
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("stops the old reader before the last capture leaves during navigation", async () => {
    const h = setup(46);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true);
      await reader.waitForSamples(1);
      const readsBeforeNavigation = runtimeExpressionCount(
        h.webContents.debugger.commands,
        BROWSER_FIELD_READER_READ,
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
          BROWSER_FIELD_READER_READ,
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

  it("fails enabled observation when the reader returns an invalid current sample", async () => {
    const h = setup(45);
    const reader = subscribe(h.observer);
    try {
      await expect(reader.ready).resolves.toBe(true);
      h.webContents.debugger.responses.set("Runtime.evaluate", {
        result: { value: null },
      });
      reader.subscription.setEnabled(true);
      await h.webContents.debugger.until(
        () =>
          runtimeExpressionCount(
            h.webContents.debugger.commands,
            BROWSER_FIELD_READER_READ,
          ) > 0,
      );
      await reader.waitForFailure();
      expect(reader.samples).toEqual([]);
    } finally {
      reader.subscription.release();
      h.session.dispose();
    }
  });

  it("stops deletion after focus changes and returns the current field snapshot", async () => {
    const h = setup(47);
    const reader = subscribe(h.observer);
    let matchesCalls = 0;
    let deferredMatchesPending = false;
    try {
      await expect(reader.ready).resolves.toBe(true);
      reader.subscription.setEnabled(true);
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler((operation) => h.observer.apply(operation));

      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: { deleteSelection: true } },
      });
      h.webContents.debugger.responses.set("Runtime.evaluate:matches(", {
        result: { value: true },
      });
      h.webContents.debugger.onSendCommand = (command) => {
        if (
          command.method !== "Runtime.evaluate" ||
          !String(command.params.expression).includes("matches(")
        )
          return;
        matchesCalls += 1;
        if (matchesCalls === 2) {
          deferredMatchesPending = true;
          h.webContents.debugger.deferResponse("Runtime.evaluate", undefined);
        }
      };

      const currentSnapshot: BrowserFieldReaderSample = {
        ...sample,
        sampleSeq: 1,
        targetToken: "new-focus-target",
        text: "newly focused field",
        selectionStart: 0,
        selectionEnd: 0,
      };
      h.webContents.debugger.responses.set(
        `Runtime.evaluate:${BROWSER_FIELD_READER_READ}`,
        { result: { value: currentSnapshot } },
      );
      const commandStart = h.webContents.debugger.commands.length;
      const pending = h.session.dispatch(ROOT_TARGET, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "target-1",
          deleteBefore: 2,
          deleteAfter: 0,
          replaceComposing: true,
          text: "rejected composition",
          composing: true,
        },
      });
      await h.webContents.debugger.until(() => matchesCalls === 2);
      const methodsBeforeFocusChange = h.webContents.debugger.commands
        .slice(commandStart)
        .map((command) => command.method);
      expect(
        h.webContents.debugger.commands
          .slice(commandStart)
          .filter((command) => command.method === "Input.dispatchKeyEvent")
          .map((command) => command.params.type),
      ).toEqual(["keyDown", "keyUp"]);
      expect(methodsBeforeFocusChange).not.toContain("Input.insertText");
      expect(methodsBeforeFocusChange).not.toContain("Input.imeSetComposition");

      h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {
        result: { value: false },
      });
      deferredMatchesPending = false;
      await expect(pending).resolves.toEqual({
        kind: "cdpApplyTextEdit",
        ok: true,
        outcome: "target-changed",
        sample: currentSnapshot,
      });
      const completedMethods = h.webContents.debugger.commands
        .slice(commandStart)
        .map((command) => command.method);
      expect(completedMethods).toContain("Input.dispatchKeyEvent");
      expect(completedMethods).not.toContain("Input.insertText");
      expect(completedMethods).not.toContain("Input.imeSetComposition");
      expect(completedMethods.at(-1)).toBe("Runtime.evaluate");
      expect(h.webContents.debugger.commands.at(-1)?.params.expression).toBe(
        BROWSER_FIELD_READER_READ,
      );
    } finally {
      h.webContents.debugger.onSendCommand = null;
      if (deferredMatchesPending) {
        h.webContents.debugger.resolveResponse("Runtime.evaluate", undefined, {
          result: { value: false },
        });
      }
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
      reader.subscription.setEnabled(true);
      await h.webContents.debugger.until(() =>
        h.webContents.debugger.commands.some(
          (command) =>
            command.method === "Runtime.evaluate" &&
            command.params.expression === BROWSER_FIELD_READER_START,
        ),
      );
      await reader.waitForSamples(1);
      h.session.setFieldEditHandler((operation) => h.observer.apply(operation));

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
        `Runtime.evaluate:${BROWSER_FIELD_READER_READ}`,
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
        `Runtime.evaluate:${BROWSER_FIELD_READER_READ}`,
        { result: { value: afterDeleteInsert } },
      );
      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: { deleteSelection: true } },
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
        "Input.dispatchKeyEvent",
        "Input.dispatchKeyEvent",
        "Runtime.evaluate",
        "Input.insertText",
        "Runtime.evaluate",
      ]);
      expect(h.webContents.debugger.commands.at(-2)?.params).toEqual({
        text: secret,
      });
      expect(h.webContents.debugger.commands.at(-1)?.params.expression).toBe(
        BROWSER_FIELD_READER_READ,
      );

      h.webContents.debugger.responses.set("Runtime.evaluate:prepareEdit(", {
        result: { value: { deleteSelection: false } },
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
        `Runtime.evaluate:${BROWSER_FIELD_READER_READ}`,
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
          text: secret,
          composing: false,
        },
      });
      expect(JSON.stringify(failedEdit)).not.toContain(secret);
      expect(logger.entries.join("\n")).not.toContain(secret);
      h.webContents.debugger.failures.delete("Input.insertText");

      reader.subscription.setEnabled(false);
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
});
