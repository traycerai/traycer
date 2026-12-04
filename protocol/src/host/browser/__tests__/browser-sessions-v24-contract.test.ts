import { describe, expect, it } from "vitest";
import { BROWSER_COMPOSITION_TEXT_LIMIT } from "../composition";
import {
  browserSessionsV23,
  browserSessionsV24,
  isBrowserSessionsJarServerFrame,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsServerFrameToV22,
  projectBrowserSessionsServerFrameToV23,
} from "../contracts";

const binding = {
  hasBinaryPayload: false,
  sessionId: "session",
  tabId: "tab",
  registrationId: "registration",
} as const;
const request = {
  ...binding,
  kind: "nativeCompositionRequest",
  requestId: "request",
  compositionId: 1,
  targetToken: "editable-lease",
  operation: {
    kind: "update",
    text: "かな",
    selectionStart: 2,
    selectionEnd: 2,
  },
} as const;

describe("browser.sessions@2.4 native composition", () => {
  const serverSchema = browserSessionsV24.serverFrameSchema;
  const clientSchema = browserSessionsV24.clientFrameSchema;

  it("filters main-only snapshot commands on pre-2.4 sessions", () => {
    const parsed = serverSchema.parse(request);

    expect(isBrowserSessionsJarServerFrame(parsed)).toBe(true);
    expect(
      browserSessionsV23.serverFrameSchema.safeParse(request).success,
    ).toBe(false);
    expect(projectBrowserSessionsServerFrameToV23(parsed)).toBeNull();
    expect(projectBrowserSessionsServerFrameToV22(parsed)).toBeNull();
  });

  it("requires a bounded update or commit, or a payload-free cancellation", () => {
    const maxText = "あ".repeat(BROWSER_COMPOSITION_TEXT_LIMIT);
    const atLimit = {
      ...request.operation,
      text: maxText,
      selectionEnd: maxText.length,
    };

    expect(serverSchema.parse({ ...request, operation: atLimit })).toEqual({
      ...request,
      operation: atLimit,
    });
    const cancel = { ...request, operation: { kind: "cancel" } };
    expect(serverSchema.parse(cancel)).toEqual(cancel);
    const commit = { ...request, operation: { kind: "commit", text: "かな" } };
    expect(serverSchema.parse(commit)).toEqual(commit);
    const invalid = [
      { ...request, compositionId: undefined },
      { ...request, targetToken: undefined },
      { ...request, registrationId: undefined },
      { ...request, captureGeneration: 1 },
      { ...request, operation: { kind: "commit", text: "" } },
      { ...request, operation: { kind: "commit", text: maxText + "あ" } },
      { ...request, operation: { kind: "cancel", text: "" } },
      { ...request, operation: { ...atLimit, text: maxText + "あ" } },
      { ...request, operation: { ...request.operation, selectionEnd: 3 } },
    ];
    for (const frame of invalid) {
      expect(serverSchema.safeParse(frame).success).toBe(false);
    }
  });

  it("ties the declaration and correlated result to one registration at 2.4", () => {
    const frames = [
      { ...binding, kind: "nativeCompositionBindingCapability" },
      {
        ...binding,
        kind: "nativeCompositionResult",
        requestId: "request",
        compositionId: request.compositionId,
        outcome: "unavailable",
      },
      {
        ...binding,
        kind: "nativeCompositionEnded",
        compositionId: request.compositionId,
        targetToken: request.targetToken,
        cdpSessionId: "child-session",
        executionContextId: 14,
      },
    ];

    for (const frame of frames) {
      const parsed = clientSchema.parse(frame);
      expect(parsed).toEqual(frame);
      expect(
        clientSchema.safeParse({ ...frame, registrationId: undefined }).success,
      ).toBe(false);
      expect(
        browserSessionsV23.clientFrameSchema.safeParse(frame).success,
      ).toBe(false);
      expect(projectBrowserSessionsClientFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV22(parsed)).toBeNull();
    }
  });

  it("requires actual child and context metadata and forbids text on retire notices", () => {
    const frame = {
      ...binding,
      kind: "nativeCompositionEnded",
      compositionId: request.compositionId,
      targetToken: request.targetToken,
      cdpSessionId: "child-session",
      executionContextId: 14,
    };
    for (const invalid of [
      { ...frame, cdpSessionId: "" },
      { ...frame, executionContextId: undefined },
      { ...frame, text: "marked" },
    ]) {
      expect(clientSchema.safeParse(invalid).success).toBe(false);
    }
  });
});
