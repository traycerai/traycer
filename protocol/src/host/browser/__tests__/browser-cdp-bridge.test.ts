import { describe, expect, it } from "vitest";
import {
  BROWSER_CDP_V23_COMMAND_KINDS,
  browserCdpCommandSchema,
  browserSessionsClientFrameSchema,
  browserSessionsServerFrameSchema,
  browserSessionsV20,
  CURATED_CDP_METHOD_BY_KIND,
  CURATED_CDP_METHODS,
  type BrowserCdpCommand,
  type BrowserCdpResult,
} from "@traycer/protocol/host/browser/contracts";
import { dispatchCuratedCdp } from "@traycer/protocol/host/browser/cdp-dispatch";

const REQUEST = {
  kind: "cdpRequest" as const,
  hasBinaryPayload: false as const,
  requestId: "request-1",
  tabId: "tab-1",
  registrationId: "registration-1",
  target: { kind: "root" as const },
};

const COMMANDS: readonly BrowserCdpCommand[] = [
  { kind: "cdpNavigate", url: "https://example.com" },
  { kind: "cdpCaptureScreenshot", format: "png", quality: null },
  { kind: "cdpGetFrameTree" },
  {
    kind: "cdpCreateIsolatedWorld",
    frameId: "frame-1",
    worldName: "__traycer_browser_snapshot",
    grantUniversalAccess: true,
  },
  {
    kind: "cdpEvaluate",
    expression: "1 + 1",
    awaitPromise: false,
    returnByValue: true,
    contextId: null,
  },
  {
    kind: "cdpCallFunctionOn",
    target: { kind: "context", executionContextId: 7 },
    functionDeclaration: "function(value) { return value; }",
    arguments: [{ value: null }],
    returnByValue: true,
  },
  { kind: "cdpReleaseObject", objectId: "object-1" },
  {
    kind: "cdpDispatchPointerEvent",
    type: "mousePressed",
    x: 4,
    y: 8,
    button: "left",
    buttons: 1,
    modifiers: 0,
    clickCount: 1,
    deltaX: null,
    deltaY: null,
    frameDocument: {
      captureGeneration: 3,
      navigationGeneration: 5,
      viewGeneration: 9,
    },
  },
  {
    kind: "cdpDispatchTouchEvent",
    type: "touchMove",
    touchPoints: [{ x: 11, y: 17, id: 4 }],
    modifiers: 0,
    timestamp: 1234,
    frameDocument: {
      captureGeneration: 3,
      navigationGeneration: 5,
      viewGeneration: 9,
    },
  },
  {
    kind: "cdpDispatchMouseEvent",
    type: "mouseMoved",
    x: 1,
    y: 1,
    button: null,
    clickCount: null,
    deltaX: null,
    deltaY: null,
  },
  { kind: "cdpInsertText", text: "hello" },
  { kind: "cdpGetNavigationHistory" },
  { kind: "cdpNavigateToHistoryEntry", entryId: 2 },
  { kind: "cdpReload", ignoreCache: false },
  {
    kind: "cdpDispatchKeyEvent",
    type: "keyDown",
    key: "Enter",
    code: "Enter",
    text: null,
    modifiers: 0,
    unmodifiedText: "\r",
    windowsVirtualKeyCode: 13,
    location: 0,
    isKeypad: false,
    autoRepeat: false,
    commands: [],
  },
  {
    kind: "cdpDispatchNativeKeyEvent",
    type: "keyDown",
    key: "a",
    code: "KeyA",
    text: "a",
    modifiers: 0,
    unmodifiedText: "a",
    windowsVirtualKeyCode: 65,
    location: 0,
    isKeypad: false,
    autoRepeat: false,
    commands: null,
    frameDocument: {
      captureGeneration: 3,
      navigationGeneration: 5,
      viewGeneration: null,
    },
  },
  {
    kind: "cdpInsertNativeText",
    text: "hello",
    frameDocument: {
      captureGeneration: 3,
      navigationGeneration: 5,
      viewGeneration: null,
    },
  },
  {
    kind: "cdpSetDeviceMetricsOverride",
    width: 800,
    height: 600,
    deviceScaleFactor: 1,
    mobile: false,
  },
  {
    kind: "cdpDescribeNode",
    objectId: "object-1",
    depth: null,
    pierce: false,
  },
];

const SUCCESS_RESULTS: readonly BrowserCdpResult[] = [
  { kind: "cdpNavigate", ok: true, errorText: null },
  { kind: "cdpCaptureScreenshot", ok: true, dataBase64: "aGVsbG8=" },
  {
    kind: "cdpGetFrameTree",
    ok: true,
    frames: [{ frameId: "frame-1", parentFrameId: null, url: "about:blank" }],
  },
  { kind: "cdpCreateIsolatedWorld", ok: true, executionContextId: 7 },
  {
    kind: "cdpEvaluate",
    ok: true,
    value: { kind: "json", value: null },
    objectId: null,
    exceptionDescription: null,
  },
  {
    kind: "cdpCallFunctionOn",
    ok: true,
    value: { kind: "undefined" },
    objectId: null,
    exceptionDescription: null,
  },
  { kind: "cdpReleaseObject", ok: true },
  { kind: "cdpDispatchMouseEvent", ok: true },
  { kind: "cdpDispatchTouchEvent", ok: true },
  { kind: "cdpInsertText", ok: true },
  { kind: "cdpDispatchKeyEvent", ok: true },
  { kind: "cdpSetDeviceMetricsOverride", ok: true },
  { kind: "cdpDescribeNode", ok: true, frameId: "child-frame-1" },
  {
    kind: "cdpApplyTextEdit",
    ok: true,
    outcome: "applied",
    sample: null,
  },
];

describe("browser.sessions CDP bridge", () => {
  it("carries the canonical command union in one request frame", () => {
    for (const command of COMMANDS) {
      const parsed = browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        command,
      });
      expect(parsed.success, `expected ${command.kind} to parse`).toBe(true);
    }
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        target: {
          kind: "frame",
          frameId: "child-frame-1",
          parentFrameId: "frame-1",
        },
        command: { kind: "cdpGetFrameTree" },
      }).success,
    ).toBe(true);
  });

  it("carries the canonical result union in one response frame", () => {
    for (const result of SUCCESS_RESULTS) {
      const parsed = browserSessionsClientFrameSchema.safeParse({
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "request-1",
        result,
      });
      expect(parsed.success, `expected ${result.kind} to parse`).toBe(true);
    }

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "request-1",
        result: {
          kind: "cdpGetFrameTree",
          ok: false,
          error: {
            kind: "tab_not_found",
            message: "Native tab is not active.",
            code: null,
          },
        },
      }).success,
    ).toBe(true);
  });

  it("preserves JavaScript undefined separately from JSON null", () => {
    expect(SUCCESS_RESULTS[4]).toMatchObject({
      value: { kind: "json", value: null },
    });
    expect(SUCCESS_RESULTS[5]).toMatchObject({
      value: { kind: "undefined" },
    });
  });

  it("rejects flattened and contradictory frames", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        kind: "cdpNavigate",
        url: "https://example.com",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "request-1",
        result: {
          kind: "cdpNavigate",
          ok: true,
          errorText: null,
          error: { kind: "cdp_error", message: "contradiction", code: null },
        },
      }).success,
    ).toBe(false);
  });

  it("rejects malformed semantic commands", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        command: { kind: "cdpNavigate" },
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        command: {
          kind: "cdpCallFunctionOn",
          target: { kind: "context", executionContextId: 7, objectId: "bad" },
          functionDeclaration: "function() {}",
          arguments: null,
          returnByValue: true,
        },
      }).success,
    ).toBe(false);
  });

  it("derives one method and one failure kind per command variant", () => {
    const commandKinds = browserCdpCommandSchema.def.options.map(
      (option): string => String(option.shape.kind.def.values[0]),
    );
    const directlyDispatchedKinds = commandKinds.filter(
      (kind) =>
        kind !== "cdpApplyTextEdit" &&
        kind !== "cdpTouchSelectionHandle" &&
        kind !== "cdpDropTouchSelectionHandle" &&
        kind !== "cdpRefreshTouchSelection" &&
        kind !== "cdpTouchMenuAction" &&
        kind !== "cdpResolveClosedRoot",
    );
    expect(Object.keys(CURATED_CDP_METHOD_BY_KIND).sort()).toEqual(
      directlyDispatchedKinds.sort(),
    );
    expect(CURATED_CDP_METHODS).toHaveLength(directlyDispatchedKinds.length);
    expect(COMMANDS.map((command): string => command.kind).sort()).toEqual(
      [...directlyDispatchedKinds].sort(),
    );

    for (const kind of directlyDispatchedKinds) {
      const parsed = browserSessionsClientFrameSchema.safeParse({
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "request-1",
        result: {
          kind,
          ok: false,
          error: { kind: "cdp_error", message: "boom", code: null },
        },
      });
      expect(parsed.success, `expected ${kind} failure to parse`).toBe(true);
    }
  });

  it("defaults the key-event fields a lenient caller omits", () => {
    const sparseKeyEvent = {
      kind: "cdpDispatchKeyEvent",
      type: "keyDown",
      key: "Enter",
      code: "Enter",
      text: null,
    };
    expect(browserCdpCommandSchema.parse(sparseKeyEvent)).toEqual({
      ...sparseKeyEvent,
      modifiers: null,
      unmodifiedText: null,
      windowsVirtualKeyCode: null,
      location: null,
      isKeypad: null,
      autoRepeat: null,
      commands: null,
    });
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...REQUEST,
        command: sparseKeyEvent,
      }).success,
    ).toBe(true);
  });

  it("keeps the bridge on the single unreleased browser.sessions baseline", () => {
    const serverKinds = browserSessionsV20.serverFrameSchema.def.options.map(
      (option): string => String(option.shape.kind.def.values[0]),
    );
    const clientKinds = browserSessionsV20.clientFrameSchema.def.options.map(
      (option): string => String(option.shape.kind.def.values[0]),
    );
    expect(serverKinds.filter((kind) => kind.startsWith("cdp"))).toEqual([
      "cdpRequest",
    ]);
    expect(clientKinds.filter((kind) => kind.startsWith("cdp"))).toEqual([
      "cdpResult",
    ]);
  });
});

describe("browser.sessions@2.3 CDP additions", () => {
  it("dispatches all new commands with their CDP method and null-free params", async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> =
      [];
    const reply = {
      currentIndex: 1,
      entries: [{ id: 7, url: "https://example.com", title: "Example" }],
    };
    const send = async (
      method: string,
      params: Record<string, unknown>,
    ): Promise<unknown> => {
      calls.push({ method, params });
      return method === "Page.getNavigationHistory" ? reply : {};
    };
    // The frame's document is for the desktop's check, never a CDP param.
    const pointer = await dispatchCuratedCdp(send, {
      kind: "cdpDispatchPointerEvent",
      type: "mousePressed",
      x: 4,
      y: 8,
      button: "left",
      buttons: 1,
      modifiers: 0,
      clickCount: 1,
      deltaX: null,
      deltaY: null,
      frameDocument: {
        captureGeneration: 3,
        navigationGeneration: 5,
        viewGeneration: 9,
      },
    });
    const nativeKey = await dispatchCuratedCdp(send, {
      kind: "cdpDispatchNativeKeyEvent",
      type: "keyDown",
      key: "Enter",
      code: null,
      text: null,
      modifiers: null,
      unmodifiedText: null,
      windowsVirtualKeyCode: null,
      location: null,
      isKeypad: null,
      autoRepeat: null,
      commands: null,
      frameDocument: null,
    });
    const nativeText = await dispatchCuratedCdp(send, {
      kind: "cdpInsertNativeText",
      text: "hello",
      frameDocument: {
        captureGeneration: 3,
        navigationGeneration: 5,
        viewGeneration: null,
      },
    });
    const touchInput = await dispatchCuratedCdp(send, {
      kind: "cdpDispatchTouchEvent",
      type: "touchStart",
      touchPoints: [{ x: 11, y: 17, id: 4 }],
      modifiers: 0,
      timestamp: 1234,
      frameDocument: {
        captureGeneration: 3,
        navigationGeneration: 5,
        viewGeneration: 9,
      },
    });
    const history = await dispatchCuratedCdp(send, {
      kind: "cdpGetNavigationHistory",
    });
    const navigate = await dispatchCuratedCdp(send, {
      kind: "cdpNavigateToHistoryEntry",
      entryId: 7,
    });
    const reload = await dispatchCuratedCdp(send, {
      kind: "cdpReload",
      ignoreCache: false,
    });
    expect(calls).toEqual([
      {
        method: "Input.dispatchMouseEvent",
        params: {
          type: "mousePressed",
          x: 4,
          y: 8,
          button: "left",
          buttons: 1,
          modifiers: 0,
          clickCount: 1,
        },
      },
      {
        method: "Input.dispatchKeyEvent",
        params: { type: "keyDown", key: "Enter" },
      },
      { method: "Input.insertText", params: { text: "hello" } },
      {
        method: "Input.dispatchTouchEvent",
        params: {
          type: "touchStart",
          touchPoints: [{ x: 11, y: 17, id: 4 }],
          modifiers: 0,
          timestamp: 1234,
        },
      },
      { method: "Page.getNavigationHistory", params: {} },
      { method: "Page.navigateToHistoryEntry", params: { entryId: 7 } },
      { method: "Page.reload", params: { ignoreCache: false } },
    ]);
    expect([
      pointer,
      nativeKey,
      nativeText,
      touchInput,
      history,
      navigate,
      reload,
    ]).toEqual([
      { kind: "cdpDispatchPointerEvent", ok: true },
      { kind: "cdpDispatchNativeKeyEvent", ok: true },
      { kind: "cdpInsertNativeText", ok: true },
      { kind: "cdpDispatchTouchEvent", ok: true },
      {
        kind: "cdpGetNavigationHistory",
        ok: true,
        currentIndex: 1,
        entries: [{ id: 7, url: "https://example.com", title: "Example" }],
      },
      { kind: "cdpNavigateToHistoryEntry", ok: true },
      { kind: "cdpReload", ok: true },
    ]);
  });

  it("refuses curated text edits before the generic CDP sender sees them", async () => {
    const calls: string[] = [];
    const send = async (method: string): Promise<unknown> => {
      calls.push(method);
      return {};
    };
    await expect(
      dispatchCuratedCdp(send, {
        kind: "cdpApplyTextEdit",
        operation: {
          kind: "edit",
          documentToken: "document-1",
          targetToken: "field-1",
          deleteBefore: 0,
          deleteAfter: 0,
          replaceComposing: false,
          expectedSelection: null,
          text: "private field edit",
          composing: false,
        },
      }),
    ).rejects.toThrow("Field edits require the native field reader handler");
    expect(calls).toEqual([]);
  });

  it("rejects malformed navigation history replies and strict command shapes", async () => {
    await expect(
      dispatchCuratedCdp(
        async () => ({ currentIndex: 0, entries: [{ id: "bad", url: "x" }] }),
        { kind: "cdpGetNavigationHistory" },
      ),
    ).rejects.toThrow("Malformed CDP response");
    for (const currentIndex of [1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        dispatchCuratedCdp(async () => ({ currentIndex, entries: [] }), {
          kind: "cdpGetNavigationHistory",
        }),
      ).rejects.toThrow("Malformed CDP response");
    }
    for (const id of [1.5, Number.MAX_SAFE_INTEGER + 1]) {
      await expect(
        dispatchCuratedCdp(
          async () => ({ currentIndex: 0, entries: [{ id, url: "x" }] }),
          {
            kind: "cdpGetNavigationHistory",
          },
        ),
      ).rejects.toThrow("Malformed CDP response");
    }
    const commands: BrowserCdpCommand[] = COMMANDS.filter((command) =>
      (BROWSER_CDP_V23_COMMAND_KINDS as readonly string[]).includes(
        command.kind,
      ),
    );
    expect(commands).toHaveLength(BROWSER_CDP_V23_COMMAND_KINDS.length);
    for (const command of commands) {
      expect(
        browserCdpCommandSchema.safeParse({ ...command, extra: true }).success,
      ).toBe(false);
    }
    const pointer = commands.find(
      (command) => command.kind === "cdpDispatchPointerEvent",
    );
    if (pointer === undefined || pointer.kind !== "cdpDispatchPointerEvent") {
      throw new Error("expected cdpDispatchPointerEvent fixture");
    }
    expect(
      browserCdpCommandSchema.safeParse({ ...pointer, buttons: -1 }).success,
    ).toBe(false);
    expect(
      browserCdpCommandSchema.safeParse({ ...pointer, clickCount: -1 }).success,
    ).toBe(false);
    const { frameDocument: _named, ...unnamed } = pointer;
    expect(browserCdpCommandSchema.safeParse(unnamed).success).toBe(false);
    expect(
      browserCdpCommandSchema.safeParse({ ...pointer, frameDocument: null })
        .success,
    ).toBe(true);
    expect(
      browserCdpCommandSchema.safeParse({
        ...pointer,
        frameDocument: { ...pointer.frameDocument, viewGeneration: null },
      }).success,
    ).toBe(true);
    for (const frameDocument of [
      { captureGeneration: 3, navigationGeneration: -1, viewGeneration: 9 },
      { captureGeneration: 3, navigationGeneration: 1.5, viewGeneration: 9 },
      { captureGeneration: 3, viewGeneration: 9 },
      { captureGeneration: 3, navigationGeneration: 5 },
      { captureGeneration: 3, navigationGeneration: 5, viewGeneration: -1 },
      { captureGeneration: 3, navigationGeneration: 5, viewGeneration: 1.5 },
      {
        captureGeneration: 3,
        navigationGeneration: 5,
        viewGeneration: 9,
        extra: true,
      },
    ]) {
      expect(
        browserCdpCommandSchema.safeParse({ ...pointer, frameDocument })
          .success,
      ).toBe(false);
    }
    const nativeCommands = commands.filter(
      (command) =>
        command.kind === "cdpDispatchNativeKeyEvent" ||
        command.kind === "cdpInsertNativeText",
    );
    expect(nativeCommands).toHaveLength(2);
    for (const command of nativeCommands) {
      const { frameDocument: _named, ...unnamed } = command;
      expect(browserCdpCommandSchema.safeParse(unnamed).success).toBe(false);
      expect(
        browserCdpCommandSchema.safeParse({ ...command, frameDocument: null })
          .success,
      ).toBe(true);
    }
  });
});
