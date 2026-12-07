import { describe, expect, it } from "vitest";
import {
  BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS,
  BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V24_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V24_SERVER_FRAME_KINDS,
  REMOTE_DESKTOP_LABEL_MAX_CHARS,
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV22Schema,
  browserSessionsClientFrameV23Schema,
  browserSessionsClientFrameV24Schema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV21Schema,
  browserSessionsServerFrameV23Schema,
  browserSessionsV24,
  browserSessionsV25,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  projectBrowserSessionsServerFrameToV22,
  projectBrowserSessionsServerFrameToV23,
} from "@traycer/protocol/host/browser/contracts";

const serverFrames = [
  {
    kind: "remoteDesktopLifecycleAcceptance",
    hasBinaryPayload: false,
    desktopWindowId: "win-1",
    accepted: false,
    refusalReason: "host_disallows_remote_runtime",
  },
  {
    kind: "openTabOnWindowResult",
    hasBinaryPayload: false,
    requestId: "req-1",
    result: {
      ok: true,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      handoffToken: null,
      placement: "placed",
    },
  },
] as const;

const clientFrames = [
  {
    kind: "remoteDesktopLifecycleReady",
    hasBinaryPayload: false,
    desktopWindowId: "win-1",
    deviceLabel: "Work MacBook",
  },
  {
    kind: "openTabOnWindow",
    hasBinaryPayload: false,
    requestId: "req-1",
    sessionId: null,
    tabId: null,
    url: "https://example.com",
    desktopWindowId: "win-1",
  },
] as const;

describe("browser.sessions@2.4 contract", () => {
  it("registers and round-trips every 2.4 frame through the frozen 2.4 schemas", () => {
    expect(browserSessionsV24.serverFrameSchema).toBe(
      browserSessionsServerFrameSchema,
    );
    expect(browserSessionsV24.clientFrameSchema).toBe(
      browserSessionsClientFrameV24Schema,
    );
    expect(browserSessionsV25.serverFrameSchema).toBe(
      browserSessionsServerFrameSchema,
    );
    expect(browserSessionsV25.clientFrameSchema).toBe(
      browserSessionsClientFrameSchema,
    );
    expect(serverFrames.map((f) => f.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V24_SERVER_FRAME_KINDS].sort(),
    );
    expect(clientFrames.map((f) => f.kind).sort()).toEqual(
      [...BROWSER_SESSIONS_V24_CLIENT_FRAME_KINDS].sort(),
    );
    for (const frame of serverFrames) {
      expect(browserSessionsV24.serverFrameSchema.parse(frame)).toEqual(frame);
    }
    for (const frame of clientFrames) {
      expect(browserSessionsV24.clientFrameSchema.parse(frame)).toEqual(frame);
    }
  });

  it("keeps 2.4 additions out of the frozen 2.3 and 2.2 parsers and projects them to null", () => {
    for (const frame of serverFrames) {
      expect(browserSessionsServerFrameV23Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsServerFrameV21Schema.safeParse(frame).success).toBe(
        false,
      );
      const parsed = browserSessionsServerFrameSchema.parse(frame);
      expect(projectBrowserSessionsServerFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV22(parsed)).toBeNull();
    }
    for (const frame of clientFrames) {
      expect(browserSessionsClientFrameV23Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV22Schema.safeParse(frame).success).toBe(
        false,
      );
      const parsed = browserSessionsClientFrameSchema.parse(frame);
      expect(projectBrowserSessionsClientFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV22(parsed)).toBeNull();
    }
    const v23Only = browserSessionsServerFrameSchema.parse({
      kind: "releaseStaleElectronGuest",
      hasBinaryPayload: false,
      sessionId: "s",
      tabId: "t",
    });
    expect(projectBrowserSessionsServerFrameToV23(v23Only)).toEqual(v23Only);
    expect(projectBrowserSessionsServerFrameToV22(v23Only)).toBeNull();
  });

  it("bounds deviceLabel and keeps remoteDesktopLifecycleReady main-only while exposing openTabOnWindow and results to UX", () => {
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "remoteDesktopLifecycleReady",
        hasBinaryPayload: false,
        desktopWindowId: "win-1",
        deviceLabel: "x".repeat(REMOTE_DESKTOP_LABEL_MAX_CHARS + 1),
      }).success,
    ).toBe(false);
    const readiness = {
      kind: "remoteDesktopLifecycleReady",
      hasBinaryPayload: false,
      desktopWindowId: "win-1",
      deviceLabel: null,
    } as const;
    expect(browserSessionsClientFrameSchema.parse(readiness)).toEqual({
      ...readiness,
      egressContained: false,
    });
    const contained = browserSessionsClientFrameSchema.parse({
      ...readiness,
      egressContained: true,
    });
    expect(
      browserSessionsClientFrameV24Schema.safeParse(contained).success,
    ).toBe(false);
    expect(projectBrowserSessionsClientFrameToV24(contained)).toEqual(
      readiness,
    );
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "openTabOnWindow",
        hasBinaryPayload: false,
        requestId: "req-wake-1",
        sessionId: "sess-1",
        tabId: "tab-1",
        url: "https://example.com",
        desktopWindowId: "win-1",
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "openTabOnWindow",
        hasBinaryPayload: false,
        requestId: "req-wake-bad",
        sessionId: "sess-1",
        tabId: "",
        url: "https://example.com",
        desktopWindowId: "win-1",
      }).success,
    ).toBe(false);
    expect(BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS).toContain("openTabOnWindow");
    expect(BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS).not.toContain(
      "remoteDesktopLifecycleReady",
    );
    expect(BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS).not.toContain(
      "remoteDesktopLifecycleAcceptance",
    );
    expect(BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS).not.toContain(
      "openTabOnWindowResult",
    );
  });
});
