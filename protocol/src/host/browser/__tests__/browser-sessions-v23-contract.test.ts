import { describe, expect, it } from "vitest";
import {
  BROWSER_SESSIONS_V23_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V23_SERVER_FRAME_KINDS,
  NATIVE_CAPTURE_MAX_FRAME_BYTES,
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV22Schema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV21Schema,
  browserSessionsV23,
  browserCdpCommandSchema,
  browserCdpResultSchema,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsServerFrameToV22,
} from "@traycer/protocol/host/browser/contracts";
import {
  BROWSER_CDP_V23_COMMAND_KINDS,
  browserCdpCommandV20Schema,
  browserCdpResultV20Schema,
  projectBrowserCdpCommandToV20,
  projectBrowserCdpResultToV20,
} from "@traycer/protocol/host/browser/cdp-contracts";

const address = {
  hasBinaryPayload: false,
  sessionId: "session",
  tabId: "tab",
  registrationId: "registration",
};
const nativeCapture = { formats: ["jpeg"], maxFrameBytes: 2_097_152 };

const serverFrames = [
  {
    kind: "startNativeCapture",
    ...address,
    captureGeneration: 1,
    captureToken: "capture-token-fixture",
    format: "jpeg",
    quality: 80,
    maxFramesPerSecond: 30,
    maxWidth: 1920,
    maxHeight: 1080,
  },
  { kind: "stopNativeCapture", ...address, captureGeneration: 1 },
  {
    kind: "electronDialogOwner",
    ...address,
    dialogId: "dialog",
    owner: "remote",
  },
  {
    kind: "answerElectronDialog",
    ...address,
    dialogId: "dialog",
    accept: true,
    promptText: null,
  },
  { kind: "resetNativeInput", ...address },
  {
    kind: "releaseStaleElectronGuest",
    hasBinaryPayload: false,
    sessionId: "session",
    tabId: "tab",
  },
  {
    kind: "probeEcho",
    hasBinaryPayload: false,
    probeId: 1,
    direction: "down",
    payload: "a",
    ackBytes: 0,
  },
] as const;
const clientFrames = [
  {
    kind: "nativeCaptureRouteCapability",
    hasBinaryPayload: false,
    nativeCapture,
  },
  { kind: "nativeCaptureBindingCapability", ...address, nativeCapture },
  {
    kind: "nativeCaptureStopped",
    ...address,
    captureGeneration: 1,
    reason: "stopped",
  },
  { kind: "electronTabTakeover", ...address, trigger: "pointer" },
  {
    kind: "electronDialogOpened",
    ...address,
    dialogId: "dialog",
    type: "prompt",
    message: "message",
    defaultPrompt: "default",
    url: "https://example.com",
  },
  {
    kind: "electronDialogClosed",
    ...address,
    dialogId: "dialog",
    accepted: true,
    answeredBy: "desktop",
  },
  { kind: "desktopDevToolsPort", hasBinaryPayload: false, port: 5173 },
  { kind: "nativeGuestReleaseRouteCapability", hasBinaryPayload: false },
  { kind: "probeEchoAck", hasBinaryPayload: false, probeId: 1, payload: "" },
] as const;

describe("browser.sessions@2.3 contract", () => {
  it("registers and round-trips every 2.3 frame through its negotiated contract", () => {
    expect(browserSessionsV23.serverFrameSchema).toBe(
      browserSessionsServerFrameSchema,
    );
    expect(browserSessionsV23.clientFrameSchema).toBe(
      browserSessionsClientFrameSchema,
    );
    expect(serverFrames.map((frame) => frame.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V23_SERVER_FRAME_KINDS].sort(),
    );
    expect(clientFrames.map((frame) => frame.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V23_CLIENT_FRAME_KINDS].sort(),
    );
    for (const frame of serverFrames)
      expect(browserSessionsV23.serverFrameSchema.parse(frame)).toEqual(frame);
    for (const frame of clientFrames)
      expect(browserSessionsV23.clientFrameSchema.parse(frame)).toEqual(frame);
  });

  it("keeps every 2.3 addition out of the frozen 2.2 parsers", () => {
    for (const frame of serverFrames)
      expect(browserSessionsServerFrameV21Schema.safeParse(frame).success).toBe(
        false,
      );
    for (const frame of clientFrames)
      expect(browserSessionsClientFrameV22Schema.safeParse(frame).success).toBe(
        false,
      );
    const request = (command: object) => ({
      kind: "cdpRequest",
      hasBinaryPayload: false,
      requestId: "r",
      tabId: "tab",
      registrationId: "registration",
      target: { kind: "root" },
      command,
    });
    for (const kind of BROWSER_CDP_V23_COMMAND_KINDS) {
      const command = browserCdpCommandSchema.parse(commandForKind(kind));
      expect(browserCdpCommandV20Schema.safeParse(command).success).toBe(false);
      expect(projectBrowserCdpCommandToV20(command)).toBeNull();
      expect(
        browserSessionsServerFrameV21Schema.safeParse(request(command)).success,
      ).toBe(false);
      const result = browserCdpResultSchema.parse({
        kind,
        ok: false,
        error: { kind: "cdp_error", message: "unsupported", code: null },
      });
      expect(browserCdpResultV20Schema.safeParse(result).success).toBe(false);
      expect(projectBrowserCdpResultToV20(result)).toBeNull();
      expect(
        browserSessionsClientFrameV22Schema.safeParse({
          kind: "cdpResult",
          hasBinaryPayload: false,
          requestId: "r",
          result,
        }).success,
      ).toBe(false);
    }
    const result = browserCdpResultSchema.parse({
      kind: "cdpReload",
      ok: true,
    });
    expect(browserCdpResultV20Schema.safeParse(result).success).toBe(false);
    expect(projectBrowserCdpResultToV20(result)).toBeNull();
  });

  it("rejects extra keys and invalid capture or dialog bounds", () => {
    for (const frame of serverFrames)
      expect(
        browserSessionsServerFrameSchema.safeParse({ ...frame, extra: true })
          .success,
      ).toBe(false);
    for (const frame of clientFrames)
      expect(
        browserSessionsClientFrameSchema.safeParse({ ...frame, extra: true })
          .success,
      ).toBe(false);
    for (const captureToken of ["short", "x".repeat(257)]) {
      expect(
        browserSessionsServerFrameSchema.safeParse({
          ...serverFrames[0],
          captureToken,
        }).success,
      ).toBe(false);
    }
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        quality: 0,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        maxFramesPerSecond: 61,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        maxFramesPerSecond: 0,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        quality: 101,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        maxWidth: 8193,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[0],
        maxHeight: 8193,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[0],
        nativeCapture: { formats: [], maxFrameBytes: 1 },
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[0],
        nativeCapture: { formats: ["jpeg"], maxFrameBytes: 0 },
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[0],
        nativeCapture: {
          formats: ["jpeg"],
          maxFrameBytes: NATIVE_CAPTURE_MAX_FRAME_BYTES + 1,
        },
      }).success,
    ).toBe(false);
    for (const port of [0, 65_536]) {
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...clientFrames[6],
          port,
        }).success,
      ).toBe(false);
    }
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[6],
        port: null,
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[4],
        message: "x".repeat(16_385),
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[4],
        defaultPrompt: "x".repeat(16_385),
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[4],
        url: "x".repeat(8_193),
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...clientFrames[4],
        dialogId: "x".repeat(129),
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...serverFrames[3],
        promptText: "x".repeat(16_385),
      }).success,
    ).toBe(false);
  });

  it("projects additions to null and passes supported frames through the 2.2 contract", () => {
    for (const frame of serverFrames)
      expect(
        projectBrowserSessionsServerFrameToV22(
          browserSessionsServerFrameSchema.parse(frame),
        ),
      ).toBeNull();
    for (const frame of clientFrames)
      expect(
        projectBrowserSessionsClientFrameToV22(
          browserSessionsClientFrameSchema.parse(frame),
        ),
      ).toBeNull();
    const v22Server = {
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "session",
      reason: "completed",
    };
    const v22Client = {
      kind: "closeTab",
      hasBinaryPayload: false,
      requestId: "r",
      sessionId: "session",
      tabId: "tab",
    };
    const projectedServer = projectBrowserSessionsServerFrameToV22(
      browserSessionsServerFrameSchema.parse(v22Server),
    );
    const projectedClient = projectBrowserSessionsClientFrameToV22(
      browserSessionsClientFrameSchema.parse(v22Client),
    );
    expect(projectedServer).toEqual(v22Server);
    expect(projectedClient).toEqual(v22Client);
    expect(
      browserSessionsServerFrameV21Schema.safeParse(projectedServer).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameV22Schema.safeParse(projectedClient).success,
    ).toBe(true);
    for (const kind of BROWSER_CDP_V23_COMMAND_KINDS) {
      const command = browserCdpCommandSchema.parse(commandForKind(kind));
      expect(
        projectBrowserSessionsServerFrameToV22(
          browserSessionsServerFrameSchema.parse({
            kind: "cdpRequest",
            hasBinaryPayload: false,
            requestId: "r",
            tabId: "tab",
            registrationId: "registration",
            target: { kind: "root" },
            command,
          }),
        ),
      ).toBeNull();
      const result = browserCdpResultSchema.parse({
        kind,
        ok: false,
        error: { kind: "cdp_error", message: "unsupported", code: null },
      });
      expect(
        projectBrowserSessionsClientFrameToV22(
          browserSessionsClientFrameSchema.parse({
            kind: "cdpResult",
            hasBinaryPayload: false,
            requestId: "r",
            result,
          }),
        ),
      ).toBeNull();
    }
  });
});

function commandForKind(
  kind: (typeof BROWSER_CDP_V23_COMMAND_KINDS)[number],
): object {
  switch (kind) {
    case "cdpDispatchPointerEvent":
      return {
        kind,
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
    case "cdpDispatchNativeKeyEvent":
      return {
        kind,
        type: "keyDown",
        key: "a",
        code: "KeyA",
        text: "a",
        frameDocument: null,
      };
    case "cdpInsertNativeText":
      return { kind, text: "a", frameDocument: null };
    case "cdpGetNavigationHistory":
      return { kind };
    case "cdpNavigateToHistoryEntry":
      return { kind, entryId: 1 };
    case "cdpReload":
      return { kind, ignoreCache: false };
  }
}

describe("releaseElectronTab registration", () => {
  const frame = {
    kind: "releaseElectronTab",
    hasBinaryPayload: false,
    sessionId: "session",
    tabId: "tab",
  };

  it("takes a registration id and rejects a null one", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...frame,
        registrationId: "registration",
      }).success,
    ).toBe(true);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...frame,
        registrationId: null,
      }).success,
    ).toBe(false);
  });
});

describe("electronTabState userActivated", () => {
  const state = {
    kind: "electronTabState",
    ...address,
    url: "https://example.com/",
    title: null,
    status: "ready",
    viewed: true,
  } as const;

  it("parses a frame without the field as false", () => {
    expect(browserSessionsClientFrameSchema.parse(state)).toEqual({
      ...state,
      userActivated: false,
    });
  });

  it("is projected away for a 2.2 peer, whose parser refuses it", () => {
    const activated = browserSessionsClientFrameSchema.parse({
      ...state,
      userActivated: true,
    });
    expect(
      browserSessionsClientFrameV22Schema.safeParse(activated).success,
    ).toBe(false);
    expect(projectBrowserSessionsClientFrameToV22(activated)).toEqual(state);
  });
});
