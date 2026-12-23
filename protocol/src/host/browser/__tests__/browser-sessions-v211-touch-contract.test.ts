import { describe, expect, it } from "vitest";
import { dispatchCuratedCdp } from "@traycer/protocol/host/browser/cdp-dispatch";
import {
  BROWSER_CDP_V211_COMMAND_KINDS,
  BROWSER_CLIPBOARD_TEXT_MAX_LENGTH,
  BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR,
  BROWSER_TOUCH_MENU_ACTIONS,
  browserSessionsClientFrameSchema,
  browserSessionsServerFrameSchema,
  browserSessionsV28,
  browserSessionsV29,
  browserSessionsV210,
  browserSessionsV211,
  projectBrowserCdpCommandToV20,
  projectBrowserCdpResultToV20,
  projectBrowserSessionsClientFrameToV28,
  projectBrowserSessionsClientFrameToV29,
  projectBrowserSessionsServerFrameToV28,
  projectBrowserSessionsServerFrameToV29,
  projectBrowserSessionsServerFrameToV210,
} from "@traycer/protocol/host/browser/contracts";
import {
  NATIVE_CAPTURE_TOUCH_GESTURES_MINOR,
  nativeCaptureClientFrameSchema,
  nativeCaptureClientFrameV12Schema,
  nativeCaptureOpenV10,
  nativeCaptureOpenV11,
  nativeCaptureOpenV12,
  nativeCaptureOpenV13,
} from "@traycer/protocol/host/browser/native-capture";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

const FRAME_DOC = {
  captureGeneration: 3,
  navigationGeneration: 5,
  viewGeneration: 2,
} as const;

describe("browser.sessions@2.11 desktop touch contract", () => {
  it("registers 2.11 desktop touch minor and V2.11 CDP command kinds", () => {
    const line = hostStreamRpcRegistry["browser.sessions"][2];
    expect(BROWSER_SESSIONS_DESKTOP_TOUCH_MINOR).toBe(11);
    expect(line.latestMinor).toBe(11);
    expect(line.versions[11]?.contract).toBe(browserSessionsV211);
    expect(browserSessionsV211.schemaVersion).toEqual({ major: 2, minor: 11 });
    expect(BROWSER_CDP_V211_COMMAND_KINDS).toEqual([
      "cdpTouchSelectionHandle",
      "cdpDropTouchSelectionHandle",
      "cdpRefreshTouchSelection",
      "cdpTouchMenuAction",
    ]);
  });

  it("accepts optional touch boolean on electronViewportResult at 2.11 and strips it for 2.9 and 2.8", () => {
    const baseResult = {
      kind: "electronViewportResult",
      hasBinaryPayload: false,
      requestId: "vp-1",
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "reg-1",
      revision: 4,
      result: {
        ok: true,
        applied: { width: 390, height: 844, dpr: 2.5 },
      },
    } as const;

    for (const touch of [true, false] as const) {
      const withTouch = {
        ...baseResult,
        result: { ...baseResult.result, touch },
      } as const;

      const parsed = browserSessionsV211.clientFrameSchema.parse(withTouch);
      expect(parsed).toEqual(withTouch);
      expect(
        browserSessionsV210.clientFrameSchema.safeParse(withTouch).success,
      ).toBe(false);
      expect(
        browserSessionsV29.clientFrameSchema.safeParse(withTouch).success,
      ).toBe(false);
      expect(
        browserSessionsV28.clientFrameSchema.safeParse(withTouch).success,
      ).toBe(false);

      const projectedV29 = projectBrowserSessionsClientFrameToV29(parsed);
      expect(projectedV29).toEqual(baseResult);
      expect(
        browserSessionsV29.clientFrameSchema.safeParse(projectedV29).success,
      ).toBe(true);
      expect(
        browserSessionsV210.clientFrameSchema.safeParse(projectedV29).success,
      ).toBe(true);

      const projectedV28 = projectBrowserSessionsClientFrameToV28(parsed);
      expect(projectedV28).toEqual(baseResult);
      expect(
        browserSessionsV28.clientFrameSchema.safeParse(projectedV28).success,
      ).toBe(true);
    }

    expect(browserSessionsV211.clientFrameSchema.parse(baseResult)).toEqual(
      baseResult,
    );

    const failureResult = browserSessionsV211.clientFrameSchema.parse({
      ...baseResult,
      result: { ok: false, message: "viewport failed" },
    });
    expect(projectBrowserSessionsClientFrameToV29(failureResult)).toEqual(
      failureResult,
    );
    expect(projectBrowserSessionsClientFrameToV28(failureResult)).toEqual(
      failureResult,
    );
  });

  it("gates pageScaleFactor and tapDelayed on cdpDispatchTouchEvent to 2.11 and strips them for <= 2.10", () => {
    const touchResults = [
      {
        kind: "cdpDispatchTouchEvent",
        ok: true,
        pageScaleFactor: 2.25,
        tapDelayed: true,
      },
      {
        kind: "cdpDispatchTouchEvent",
        ok: true,
        pageScaleFactor: 1.5,
      },
      {
        kind: "cdpDispatchTouchEvent",
        ok: true,
        tapDelayed: false,
      },
    ] as const;

    const strippedFrame = {
      kind: "cdpResult",
      hasBinaryPayload: false,
      requestId: "touch-1",
      result: { kind: "cdpDispatchTouchEvent", ok: true },
    } as const;

    for (const result of touchResults) {
      const frame = {
        kind: "cdpResult",
        hasBinaryPayload: false,
        requestId: "touch-1",
        result,
      } as const;

      const parsed = browserSessionsV211.clientFrameSchema.parse(frame);
      expect(parsed).toEqual(frame);
      expect(
        browserSessionsV210.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        browserSessionsV29.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        browserSessionsV28.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);

      const projectedV29 = projectBrowserSessionsClientFrameToV29(parsed);
      expect(projectedV29).toEqual(strippedFrame);
      expect(
        browserSessionsV210.clientFrameSchema.safeParse(projectedV29).success,
      ).toBe(true);
      expect(
        browserSessionsV29.clientFrameSchema.safeParse(projectedV29).success,
      ).toBe(true);
      expect(projectBrowserSessionsClientFrameToV28(parsed)).toBeNull();
    }

    for (const badScale of [0, -1]) {
      expect(
        browserSessionsClientFrameSchema.safeParse({
          kind: "cdpResult",
          hasBinaryPayload: false,
          requestId: "touch-bad",
          result: {
            kind: "cdpDispatchTouchEvent",
            ok: true,
            pageScaleFactor: badScale,
          },
        }).success,
      ).toBe(false);
    }
  });

  it("gates the four 2.11 touch CDP commands and results to 2.11 and projects them to null below 2.11", () => {
    const maxClipboardText = "a".repeat(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH);
    expect(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH).toBe(8 * 1024 * 1024);

    const pairs = [
      {
        command: {
          kind: "cdpTouchSelectionHandle",
          frameDocument: FRAME_DOC,
          which: "start",
          phase: "move",
          x: 120,
          y: 240,
          armEpoch: 2,
          viewportEpoch: 4,
        },
        result: { kind: "cdpTouchSelectionHandle", ok: true },
      },
      {
        command: { kind: "cdpDropTouchSelectionHandle" },
        result: { kind: "cdpDropTouchSelectionHandle", ok: true },
      },
      {
        command: { kind: "cdpRefreshTouchSelection" },
        result: { kind: "cdpRefreshTouchSelection", ok: true },
      },
      {
        command: {
          kind: "cdpTouchMenuAction",
          frameDocument: FRAME_DOC,
          action: "paste",
          text: maxClipboardText,
        },
        result: {
          kind: "cdpTouchMenuAction",
          ok: true,
          outcome: null,
        },
      },
      {
        command: {
          kind: "cdpTouchMenuAction",
          frameDocument: null,
          action: "copy",
          text: null,
        },
        result: {
          kind: "cdpTouchMenuAction",
          ok: true,
          outcome: { kind: "clipboard", text: maxClipboardText },
        },
      },
      {
        command: {
          kind: "cdpTouchMenuAction",
          frameDocument: FRAME_DOC,
          action: "openInNewTab",
          text: null,
        },
        result: {
          kind: "cdpTouchMenuAction",
          ok: true,
          outcome: { kind: "openTab", url: "https://example.com/next" },
        },
      },
    ] as const;

    for (const pair of pairs) {
      const serverFrame = {
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: "req-1",
        tabId: "tab-1",
        registrationId: "reg-1",
        target: { kind: "root" },
        command: pair.command,
      } as const;

      const parsedServer = browserSessionsServerFrameSchema.parse(serverFrame);
      expect(parsedServer).toEqual(serverFrame);
      expect(
        browserSessionsV210.serverFrameSchema.safeParse(serverFrame).success,
      ).toBe(false);
      expect(
        browserSessionsV29.serverFrameSchema.safeParse(serverFrame).success,
      ).toBe(false);
      expect(
        browserSessionsV28.serverFrameSchema.safeParse(serverFrame).success,
      ).toBe(false);

      expect(projectBrowserSessionsServerFrameToV210(parsedServer)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV29(parsedServer)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV28(parsedServer)).toBeNull();
      if (parsedServer.kind !== "cdpRequest") {
        throw new Error(`Expected cdpRequest, got ${parsedServer.kind}`);
      }
      expect(projectBrowserCdpCommandToV20(parsedServer.command)).toBeNull();

      for (const resultPayload of [
        pair.result,
        {
          kind: pair.result.kind,
          ok: false,
          error: { kind: "cdp_error", message: "refused", code: null },
        },
      ] as const) {
        const clientFrame = {
          kind: "cdpResult",
          hasBinaryPayload: false,
          requestId: "req-1",
          result: resultPayload,
        } as const;

        const parsedClient =
          browserSessionsClientFrameSchema.parse(clientFrame);
        expect(parsedClient).toEqual(clientFrame);
        expect(
          browserSessionsV210.clientFrameSchema.safeParse(clientFrame).success,
        ).toBe(false);
        expect(
          browserSessionsV29.clientFrameSchema.safeParse(clientFrame).success,
        ).toBe(false);
        expect(
          browserSessionsV28.clientFrameSchema.safeParse(clientFrame).success,
        ).toBe(false);

        expect(projectBrowserSessionsClientFrameToV29(parsedClient)).toBeNull();
        expect(projectBrowserSessionsClientFrameToV28(parsedClient)).toBeNull();
        if (parsedClient.kind !== "cdpResult") {
          throw new Error(`Expected cdpResult, got ${parsedClient.kind}`);
        }
        expect(projectBrowserCdpResultToV20(parsedClient.result)).toBeNull();
      }
    }

    for (const action of BROWSER_TOUCH_MENU_ACTIONS) {
      expect(
        browserSessionsServerFrameSchema.parse({
          kind: "cdpRequest",
          hasBinaryPayload: false,
          requestId: `action-${action}`,
          tabId: "tab-1",
          registrationId: "reg-1",
          target: { kind: "root" },
          command: {
            kind: "cdpTouchMenuAction",
            frameDocument: null,
            action,
            text: null,
          },
        }),
      ).toMatchObject({ command: { action } });
    }

    // Over-limit paste text, empty clipboard outcome, and over-limit clipboard outcome fail.
    const overLimit = "x".repeat(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH + 1);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: "req-over",
        tabId: "tab-1",
        registrationId: "reg-1",
        target: { kind: "root" },
        command: {
          kind: "cdpTouchMenuAction",
          frameDocument: null,
          action: "paste",
          text: overLimit,
        },
      }).success,
    ).toBe(false);

    for (const badOutcome of [
      { kind: "clipboard", text: "" },
      { kind: "clipboard", text: overLimit },
    ]) {
      expect(
        browserSessionsClientFrameSchema.safeParse({
          kind: "cdpResult",
          hasBinaryPayload: false,
          requestId: "req-bad-outcome",
          result: {
            kind: "cdpTouchMenuAction",
            ok: true,
            outcome: badOutcome,
          },
        }).success,
      ).toBe(false);
    }

    // Preserves 2.9 cdpDispatchTouchEvent server request through 2.10/2.9 projection.
    const touchReq = browserSessionsServerFrameSchema.parse({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "req-touch",
      tabId: "tab-1",
      registrationId: "reg-1",
      target: { kind: "root" },
      command: {
        kind: "cdpDispatchTouchEvent",
        type: "touchStart",
        touchPoints: [{ x: 10, y: 20, id: 1 }],
        modifiers: null,
        timestamp: null,
        frameDocument: FRAME_DOC,
      },
    });
    expect(projectBrowserSessionsServerFrameToV210(touchReq)).toEqual(touchReq);
    expect(projectBrowserSessionsServerFrameToV29(touchReq)).toEqual(touchReq);
    expect(projectBrowserSessionsServerFrameToV28(touchReq)).toBeNull();
  });

  it("rejects direct dispatchCuratedCdp calls for 2.11 touch gesture commands", async () => {
    const send = async () => ({});
    await expect(
      dispatchCuratedCdp(send, { kind: "cdpDropTouchSelectionHandle" }),
    ).rejects.toThrow(
      "Touch gesture commands require the desktop touch handler",
    );
    await expect(
      dispatchCuratedCdp(send, { kind: "cdpRefreshTouchSelection" }),
    ).rejects.toThrow(
      "Touch gesture commands require the desktop touch handler",
    );
  });
});

describe("nativeCapture.open@1.3 touch gestures contract", () => {
  it("registers 1.3 as latestMinor after frozen 1.0–1.2 contracts", () => {
    const line = hostStreamRpcRegistry["nativeCapture.open"][1];
    expect(NATIVE_CAPTURE_TOUCH_GESTURES_MINOR).toBe(3);
    expect(line.latestMinor).toBe(3);
    expect(line.versions[0]?.contract).toBe(nativeCaptureOpenV10);
    expect(line.versions[1]?.contract).toBe(nativeCaptureOpenV11);
    expect(line.versions[2]?.contract).toBe(nativeCaptureOpenV12);
    expect(line.versions[3]?.contract).toBe(nativeCaptureOpenV13);
    expect(nativeCaptureOpenV13.schemaVersion).toEqual({
      major: 1,
      minor: 3,
    });
  });

  it("accepts pageScale, touchGesture, touchGlide, and tapSettled at 1.3 and rejects them on frozen 1.2", () => {
    const frames = [
      {
        kind: "pageScale",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        pageScaleFactor: 2.5,
      },
      {
        kind: "touchGesture",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        report: {
          kind: "touchContextMenu",
          menu: {
            target: "link",
            href: "https://example.com",
            linkText: "Example",
            src: null,
            rect: { x: 10, y: 20, width: 80, height: 24 },
          },
        },
      },
      {
        kind: "touchGesture",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        report: {
          kind: "touchContextMenu",
          menu: null,
        },
      },
      {
        kind: "touchGesture",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        report: {
          kind: "touchSelection",
          selection: {
            start: { x: 12, y: 30, width: 0, height: 18 },
            end: { x: 96, y: 30, width: 0, height: 18 },
            editable: true,
          },
        },
      },
      {
        kind: "touchGesture",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        report: {
          kind: "touchSelection",
          selection: null,
        },
      },
      {
        kind: "touchGesture",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        report: {
          kind: "touchDrag",
          drag: {
            phase: "move",
            target: "image",
            label: "Photo",
            src: "https://example.com/photo.png",
            x: 150,
            y: 260,
          },
        },
      },
      {
        kind: "touchGlide",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        active: true,
      },
      {
        kind: "touchGlide",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
        active: false,
      },
      {
        kind: "tapSettled",
        hasBinaryPayload: false,
        captureGeneration: 2,
        navigationGeneration: 4,
      },
    ] as const;

    for (const frame of frames) {
      expect(nativeCaptureOpenV13.clientFrameSchema.parse(frame)).toEqual(
        frame,
      );
      expect(nativeCaptureClientFrameSchema.parse(frame)).toEqual(frame);
      expect(nativeCaptureClientFrameV12Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(
        nativeCaptureOpenV12.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        nativeCaptureOpenV11.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(
        nativeCaptureOpenV10.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }

    for (const invalid of [
      { ...frames[0], pageScaleFactor: 0 },
      { ...frames[0], pageScaleFactor: -1 },
      { ...frames[0], navigationGeneration: -1 },
      { ...frames[8], extra: true },
    ]) {
      expect(
        nativeCaptureOpenV13.clientFrameSchema.safeParse(invalid).success,
      ).toBe(false);
    }
  });
});
