import { EventEmitter } from "node:events";
import { webcrypto } from "node:crypto";
import { createContext, runInContext } from "node:vm";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { BrowserCompositionOperation } from "@traycer/protocol/host/browser/composition";
import type { BrowserViewDebugger } from "../../browser-view-port";
import { NativeCompositionObserver } from "../native-composition-observer";

const CHILD = "guest-child";
const CONTEXT = 12;
const DOCUMENT = "d".repeat(32);
const COMPOSITION = { targetToken: "original-target", compositionId: 7 };
const EMPTY = {
  kind: "update",
  text: "",
  selectionStart: 0,
  selectionEnd: 0,
} as const;
const UPDATE = {
  kind: "update",
  text: "かな",
  selectionStart: 2,
  selectionEnd: 2,
} as const;

function openObserver(scriptReply: Promise<unknown> | undefined) {
  const transport = new EventEmitter();
  const scriptSent = Promise.withResolvers<void>();
  let evaluate: (expression: string) => unknown = () => true;
  const sendCommand = vi.fn<BrowserViewDebugger["sendCommand"]>(
    async (method, params) => {
      switch (method) {
        case "Target.getTargetInfo":
          return { targetInfo: { targetId: "guest" } };
        case "Target.attachToTarget":
          return { sessionId: CHILD };
        case "Page.addScriptToEvaluateOnNewDocument":
          scriptSent.resolve();
          return scriptReply ?? { identifier: "document-start-script" };
        case "Runtime.evaluate":
          return params.returnByValue === true &&
            typeof params.expression === "string"
            ? { result: { value: evaluate(params.expression) } }
            : {};
        default:
          return {};
      }
    },
  );
  const debuggerPort: BrowserViewDebugger = Object.assign(transport, {
    isAttached: () => true,
    attach: () => undefined,
    detach: () => undefined,
    sendCommand,
  });
  const guest = Object.assign(new EventEmitter(), {
    debugger: debuggerPort,
    isDestroyed: () => false,
  });
  const registration = new AbortController();
  const ready = vi.fn();
  const ended = vi.fn();
  const released = Promise.withResolvers<void>();
  const observer = new NativeCompositionObserver(
    guest,
    {
      isAttached: () => true,
      attachment: () => 1,
      acquireBare: () => ({
        ready: () => Promise.resolve(),
        release: released.resolve,
      }),
      claimSession: () => undefined,
      onRenewed: () => () => undefined,
    },
    { signal: registration.signal, ready, ended },
  );
  const binding = (
    payload: unknown,
    sessionId: string,
    contextId: number,
  ): void => {
    const addBinding = sendCommand.mock.calls.find(
      ([method]) => method === "Runtime.addBinding",
    );
    if (addBinding === undefined)
      throw new Error("No CDP binding was installed");
    transport.emit(
      "message",
      {},
      "Runtime.bindingCalled",
      { name: addBinding[1].name, executionContextId: contextId, payload },
      sessionId,
    );
  };
  const watchExpression = (): string => {
    const call = sendCommand.mock.calls.findLast(
      ([method, params]) =>
        method === "Runtime.evaluate" && params.returnByValue === true,
    );
    const expression = call?.[1].expression;
    if (typeof expression !== "string")
      throw new Error("No editable was bound");
    return expression;
  };
  const reportNonce = (): string => {
    const nonce = watchExpression().match(
      /,"([0-9a-f-]+)",(?:false|true),(?:false|true)\]/,
    )?.[1];
    if (nonce === undefined) throw new Error("No watch nonce");
    return nonce;
  };
  return {
    observer,
    apply: (
      composition: typeof COMPOSITION,
      operation: BrowserCompositionOperation,
    ) => observer.apply(composition, operation, (run) => run((send) => send())),
    evaluateIn: (run: typeof evaluate): void => {
      evaluate = run;
    },
    registration,
    released,
    guest,
    transport,
    ready,
    ended,
    sendCommand,
    binding,
    reportNonce,
    watchExpression,
    scriptSent: scriptSent.promise,
  };
}

interface ObserverPageFixture {
  readonly sendCommand: Mock<BrowserViewDebugger["sendCommand"]>;
  readonly binding: (
    payload: unknown,
    sessionId: string,
    contextId: number,
  ) => void;
  readonly evaluateIn: (evaluate: (expression: string) => unknown) => void;
}

function openPage(h: ObserverPageFixture) {
  const calls = h.sendCommand.mock.calls;
  const source = calls.find(
    ([method]) => method === "Page.addScriptToEvaluateOnNewDocument",
  )?.[1].source;
  const name = calls.find(([method]) => method === "Runtime.addBinding")?.[1]
    .name;
  if (typeof source !== "string" || typeof name !== "string")
    throw new Error("No observer script was installed");

  const window = new EventTarget();
  const document: { activeElement: HTMLElement | null } = {
    activeElement: null,
  };
  class HTMLElement extends EventTarget {
    readonly ownerDocument = document;
    isConnected = true;
    isContentEditable = false;
  }
  class TextControl extends HTMLElement {
    disabled = false;
    readOnly = false;
    matches(selector: string): boolean {
      return selector === ":disabled" && this.disabled;
    }
  }
  class HTMLTextAreaElement extends TextControl {}
  class HTMLInputElement extends TextControl {
    readonly type = "text";
  }
  const original = new HTMLInputElement();
  document.activeElement = original;
  const realm = createContext({
    window: Object.assign(window, { top: window }),
    document,
    crypto: webcrypto,
    HTMLElement,
    HTMLInputElement,
    HTMLTextAreaElement,
    [name]: (payload: string) => h.binding(payload, CHILD, CONTEXT),
  });
  const evaluate = (expression: string): unknown =>
    runInContext(expression, realm);
  h.evaluateIn(evaluate);
  evaluate(source);
  return {
    document,
    original,
    other: new HTMLInputElement(),
    evaluate,
    end: (target: EventTarget): void => {
      const event = new Event("compositionend");
      event.composedPath = () => [target];
      window.dispatchEvent(event);
    },
    inputCommands: () =>
      h.sendCommand.mock.calls.filter(([method]) =>
        method.startsWith("Input."),
      ),
  };
}

describe("native composition document-start observer", () => {
  it("relays once using the actual child and context and the original generation", async () => {
    const h = openObserver(undefined);
    try {
      expect(await h.observer.installed()).toBe(true);
      expect(
        h.sendCommand.mock.calls.map(([method, , sessionId]) => [
          method,
          sessionId,
        ]),
      ).toEqual([
        ["Target.getTargetInfo", undefined],
        ["Target.attachToTarget", undefined],
        ["Page.enable", CHILD],
        ["Runtime.enable", CHILD],
        ["Runtime.addBinding", CHILD],
        ["Page.addScriptToEvaluateOnNewDocument", CHILD],
      ]);
      expect(h.sendCommand.mock.calls.at(-1)?.[1]).toMatchObject({
        runImmediately: false,
      });
      expect(h.ready).not.toHaveBeenCalled();
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(false);
      h.binding("document-started:" + DOCUMENT, CHILD, CONTEXT);
      expect(h.ready).toHaveBeenCalledTimes(1);
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
      const nonce = h.reportNonce();
      h.binding(nonce, "", CONTEXT);
      h.binding(nonce, "other-child", CONTEXT);
      h.binding(nonce, CHILD, CONTEXT + 1);
      expect(h.ended.mock.calls).toEqual([]);
      h.binding(nonce, CHILD, CONTEXT);
      h.binding(nonce, CHILD, CONTEXT);
      expect(h.ended.mock.calls).toEqual([
        [
          {
            compositionId: COMPOSITION.compositionId,
            targetToken: COMPOSITION.targetToken,
            cdpSessionId: CHILD,
            executionContextId: CONTEXT,
          },
        ],
      ]);
    } finally {
      h.registration.abort();
      await h.released.promise;
    }
  });

  it("drops the previous document's callback even if Chromium reuses the numeric context", async () => {
    const h = openObserver(undefined);
    try {
      expect(await h.observer.installed()).toBe(true);
      h.binding("document-started:" + DOCUMENT, CHILD, CONTEXT);
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
      const previous = h.reportNonce();
      h.transport.emit(
        "message",
        {},
        "Runtime.executionContextDestroyed",
        { executionContextId: CONTEXT },
        CHILD,
      );
      expect(h.sendCommand.mock.calls.at(-1)).toEqual([
        "Runtime.evaluate",
        {
          contextId: CONTEXT,
          expression: expect.stringContaining(
            JSON.stringify([DOCUMENT, previous]),
          ),
        },
        CHILD,
      ]);
      h.binding("document-started:" + "e".repeat(32), CHILD, CONTEXT);
      expect(await h.apply({ ...COMPOSITION, compositionId: 8 }, UPDATE)).toBe(
        true,
      );
      h.binding(previous, CHILD, CONTEXT);
      h.registration.abort();
      h.binding(h.reportNonce(), CHILD, CONTEXT);
      expect(h.ended.mock.calls).toEqual([]);
      await h.released.promise;
      expect(h.transport.listenerCount("message")).toBe(0);
      expect(h.sendCommand.mock.calls.at(-1)).toEqual([
        "Target.detachFromTarget",
        { sessionId: CHILD },
        undefined,
      ]);
    } finally {
      h.registration.abort();
      await h.released.promise;
    }
  });

  it("keeps the same watch when a main-frame load stops before commit", async () => {
    const h = openObserver(undefined);
    try {
      expect(await h.observer.installed()).toBe(true);
      const page = openPage(h);
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
      const originalWatch = h.reportNonce();

      h.guest.emit(
        "did-start-navigation",
        {},
        "https://example.test/slow",
        false,
        true,
      );
      h.guest.emit("did-stop-loading");

      const corrected = { ...UPDATE, text: "かに" };
      expect(await h.apply(COMPOSITION, corrected)).toBe(true);
      expect(h.reportNonce()).toBe(originalWatch);
      expect(await h.apply(COMPOSITION, { kind: "commit", text: "蟹" })).toBe(
        true,
      );
      expect(page.inputCommands()).toEqual([
        [
          "Input.imeSetComposition",
          { text: "かな", selectionStart: 2, selectionEnd: 2 },
          CHILD,
        ],
        [
          "Input.imeSetComposition",
          { text: "かに", selectionStart: 2, selectionEnd: 2 },
          CHILD,
        ],
        ["Input.insertText", { text: "蟹" }, CHILD],
      ]);
      expect(h.ended).not.toHaveBeenCalled();
    } finally {
      h.registration.abort();
      await h.released.promise;
    }
  });

  it("clears a refused or superseded watch by nonce without clearing the successor", async () => {
    const h = openObserver(undefined);
    try {
      expect(await h.observer.installed()).toBe(true);
      const page = openPage(h);
      const calls = h.sendCommand.mock.calls;
      // The first watch installs even when the evaluator reply is lost.
      h.sendCommand.mockImplementationOnce(async (_method, params) => {
        if (typeof params.expression !== "string") throw new Error("No watch");
        page.evaluate(params.expression);
        throw new Error("The renderer outcome is unknown");
      });
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(false);
      const clear = calls.findLast(([method]) => method === "Runtime.evaluate");
      if (typeof clear?.[1].expression !== "string")
        throw new Error("No scoped cleanup");
      expect(clear).toMatchObject([
        "Runtime.evaluate",
        { contextId: CONTEXT },
        CHILD,
      ]);

      const successor = { ...COMPOSITION, compositionId: 8 };
      expect(await h.apply(successor, UPDATE)).toBe(true);
      page.evaluate(clear[1].expression);
      page.end(page.other);
      expect(h.ended).not.toHaveBeenCalled();

      // A page-created end on the original field retires the generation
      // once and sends no input in response.
      const before = calls.length;
      page.end(page.original);
      page.end(page.original);
      expect(h.ended.mock.calls).toEqual([
        [
          {
            ...successor,
            cdpSessionId: CHILD,
            executionContextId: CONTEXT,
          },
        ],
      ]);
      expect(calls).toHaveLength(before);
    } finally {
      h.registration.abort();
      await h.released.promise;
    }
  });

  it.each(["same", "different"] as const)(
    "checks the %s focused field when a cleared generation resumes",
    async (focus) => {
      const h = openObserver(undefined);
      try {
        expect(await h.observer.installed()).toBe(true);
        const page = openPage(h);
        expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
        expect(await h.apply(COMPOSITION, EMPTY)).toBe(true);
        page.end(page.original);
        expect(h.ended).not.toHaveBeenCalled();

        page.document.activeElement = page.other;
        if (focus === "same") page.document.activeElement = page.original;
        const resumed = await h.apply(COMPOSITION, UPDATE);
        expect(resumed).toBe(focus === "same");
        const update = [
          "Input.imeSetComposition",
          {
            text: UPDATE.text,
            selectionStart: 2,
            selectionEnd: 2,
          },
          CHILD,
        ];
        expect(page.inputCommands()).toEqual([
          update,
          [
            "Input.imeSetComposition",
            { text: "", selectionStart: 0, selectionEnd: 0 },
            CHILD,
          ],
          ...(focus === "same" ? [update] : []),
        ]);
        page.end(page.other);
        expect(h.ended).not.toHaveBeenCalled();
        if (focus === "same") {
          page.end(page.original);
          expect(h.ended).toHaveBeenCalledWith({
            ...COMPOSITION,
            cdpSessionId: CHILD,
            executionContextId: CONTEXT,
          });
        }
      } finally {
        h.registration.abort();
        await h.released.promise;
      }
    },
  );

  it.each(["readOnly", "disabled"] as const)(
    "refuses a %s native field before sending stock input",
    async (flag) => {
      const h = openObserver(undefined);
      try {
        expect(await h.observer.installed()).toBe(true);
        const page = openPage(h);
        page.original[flag] = true;
        expect(await h.apply(COMPOSITION, UPDATE)).toBe(false);
        expect(page.inputCommands()).toEqual([]);
      } finally {
        h.registration.abort();
        await h.released.promise;
      }
    },
  );

  it.each([
    "retained field",
    "paused field",
    "moved focus",
    "replacement document",
    "different generation",
    "ended watch",
  ] as const)(
    "cancels only the exact watched editable with %s",
    async (scenario) => {
      const h = openObserver(undefined);
      try {
        expect(await h.observer.installed()).toBe(true);
        const page = openPage(h);
        expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
        const mayCancel =
          scenario === "retained field" || scenario === "paused field";
        if (scenario === "paused field") {
          expect(await h.apply(COMPOSITION, EMPTY)).toBe(true);
          h.evaluateIn((expression) => {
            const result = page.evaluate(expression);
            // Even after a successful preflight the owned empty stays paused.
            page.end(page.original);
            return result;
          });
        }
        if (scenario === "moved focus")
          page.document.activeElement = page.other;
        if (scenario === "ended watch") page.end(page.original);
        const correlation =
          scenario === "different generation"
            ? { ...COMPOSITION, compositionId: COMPOSITION.compositionId + 1 }
            : COMPOSITION;
        const before = page.inputCommands().length;
        const applied = await h.observer.apply(
          correlation,
          { kind: "cancel" },
          (run) =>
            run(async (send) => {
              if (scenario === "replacement document") openPage(h);
              return send();
            }),
        );

        expect(applied).toBe(mayCancel);
        expect(page.inputCommands().slice(before)).toEqual(
          mayCancel
            ? [
                [
                  "Input.imeSetComposition",
                  { text: "", selectionStart: 0, selectionEnd: 0 },
                  CHILD,
                ],
              ]
            : [],
        );
        expect(h.ended).toHaveBeenCalledTimes(
          scenario === "ended watch" ? 1 : 0,
        );
      } finally {
        h.registration.abort();
        await h.released.promise;
      }
    },
  );

  it("preserves an unknown outcome after issuing an accepted cancel", async () => {
    const h = openObserver(undefined);
    try {
      expect(await h.observer.installed()).toBe(true);
      const page = openPage(h);
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
      const cut = new Error("Cancel acknowledgment lost");
      await expect(
        h.observer.apply(COMPOSITION, { kind: "cancel" }, (run) =>
          run((send) => {
            h.sendCommand.mockRejectedValueOnce(cut);
            return send();
          }),
        ),
      ).rejects.toThrow(cut);
      expect(page.inputCommands().map(([method]) => method)).toEqual([
        "Input.imeSetComposition",
        "Input.imeSetComposition",
      ]);
    } finally {
      h.registration.abort();
      await h.released.promise;
    }
  });

  it("lets an already-issued terminal settle without retry when the original field ends", async () => {
    const h = openObserver(undefined);
    const confirmed = Promise.withResolvers<unknown>();
    try {
      expect(await h.observer.installed()).toBe(true);
      h.binding("document-started:" + DOCUMENT, CHILD, CONTEXT);
      expect(await h.apply(COMPOSITION, UPDATE)).toBe(true);
      const nonce = h.reportNonce();
      h.sendCommand.mockImplementationOnce(() => confirmed.promise);

      const terminal = h.apply(COMPOSITION, {
        kind: "commit",
        text: "仮名",
      });
      expect(h.sendCommand.mock.calls.at(-1)).toEqual([
        "Input.insertText",
        { text: "仮名" },
        CHILD,
      ]);
      h.binding(nonce, CHILD, CONTEXT);
      expect(h.ended).toHaveBeenCalledOnce();
      confirmed.resolve({});
      expect(await terminal).toBe(true);
      expect(
        h.sendCommand.mock.calls.filter(
          ([method]) => method === "Input.insertText",
        ),
      ).toHaveLength(1);
    } finally {
      confirmed.resolve({});
      h.registration.abort();
      await h.released.promise;
    }
  });

  it("cleans an exact document reported while script installation is still settling after release", async () => {
    const reply = Promise.withResolvers<unknown>();
    const h = openObserver(reply.promise);
    await h.scriptSent;
    h.registration.abort();
    h.binding("document-started:" + DOCUMENT, CHILD, CONTEXT);
    reply.resolve({ identifier: "late-script" });
    await h.released.promise;
    expect(await h.observer.installed()).toBe(false);
    expect(h.sendCommand.mock.calls).toContainEqual([
      "Runtime.evaluate",
      { contextId: CONTEXT, expression: expect.stringContaining(DOCUMENT) },
      CHILD,
    ]);
    expect(h.sendCommand.mock.calls).toContainEqual([
      "Page.removeScriptToEvaluateOnNewDocument",
      { identifier: "late-script" },
      CHILD,
    ]);
    expect(h.transport.listenerCount("message")).toBe(0);
    expect(h.ended).not.toHaveBeenCalled();
  });

  it("drains a second late document before detaching the child", async () => {
    const h = openObserver(undefined);
    const first = Promise.withResolvers<unknown>();
    const second = Promise.withResolvers<unknown>();
    try {
      expect(await h.observer.installed()).toBe(true);
      h.registration.abort();
      h.sendCommand.mockImplementationOnce(() => first.promise);
      h.binding("document-started:" + DOCUMENT, CHILD, CONTEXT);
      await vi.waitFor(() => {
        expect(h.sendCommand.mock.calls).toContainEqual([
          "Page.removeScriptToEvaluateOnNewDocument",
          { identifier: "document-start-script" },
          CHILD,
        ]);
      });

      h.sendCommand.mockImplementationOnce(() => second.promise);
      h.binding("document-started:" + "e".repeat(32), CHILD, CONTEXT + 1);
      first.resolve({});
      // Give teardown a turn after the first reply while withholding the second.
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(h.sendCommand.mock.calls).not.toContainEqual([
        "Target.detachFromTarget",
        { sessionId: CHILD },
        undefined,
      ]);
      second.resolve({});
      await h.released.promise;
      expect(h.sendCommand.mock.calls.at(-1)).toEqual([
        "Target.detachFromTarget",
        { sessionId: CHILD },
        undefined,
      ]);
      expect(h.ended).not.toHaveBeenCalled();
    } finally {
      first.resolve({});
      second.resolve({});
      h.registration.abort();
      await h.released.promise;
    }
  });
});
