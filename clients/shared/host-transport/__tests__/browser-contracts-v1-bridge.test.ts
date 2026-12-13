import { describe, expect, it } from "vitest";
import {
  browserSessionsClientFrameSchema,
  browserSessionsServerFrameSchema,
} from "@traycer/protocol/host/browser/contracts";
import {
  browserSessionsClientFrameSchemaV10,
  browserSessionsServerFrameSchemaV10,
} from "@traycer/protocol/host/browser/contracts-v1";
import {
  BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
  isBrowserSessionsV1NoWindowBindingRefusal,
  liftBrowserSessionsServerFrameFromV10,
  projectBrowserSessionsClientFrameToV10,
} from "../browser-contracts-v1-bridge";

/**
 * Pins the round-trip the bridge exists to guarantee: every server frame it
 * LIFTS still satisfies the live schema, and every client frame it PROJECTS
 * still satisfies the frozen `@1` schema. Cheap, and it catches a future
 * live-line field leaking onto the frozen wire (a strict-schema silent drop)
 * before a live host / v1.3.0 host pairing ever finds it.
 */
describe("browser-contracts-v1-bridge", () => {
  const v10Session = {
    sessionId: "browser-session-1",
    epicId: "epic-1",
    hostId: "host-1",
    profile: "primary" as const,
    lastActivityAt: 1,
    runtime: { kind: "headless" as const, revision: 0 },
    tabs: [
      {
        tabId: "browser-tab-1",
        url: "https://example.com",
        originTier: "external" as const,
        status: "ready" as const,
        title: "Example",
        viewed: false,
        drivenBy: [],
      },
    ],
  };

  it("lifts snapshot into the live scope+boundWindowId shape", () => {
    const lifted = liftBrowserSessionsServerFrameFromV10({
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [v10Session],
    });
    expect(() => browserSessionsServerFrameSchema.parse(lifted)).not.toThrow();
    if (lifted.kind !== "snapshot") throw new Error("expected snapshot");
    expect(lifted.sessions[0].scope).toEqual({
      kind: "epic",
      epicId: "epic-1",
    });
    expect(lifted.sessions[0].tabs[0].boundWindowId).toBeNull();
    expect(lifted.sessions[0].tabs[0].nativePlacement).toBeNull();
    expect(lifted.sessions[0].openedBy).toBe("agent");
  });

  it("lifts sessionCreated and sessionUpdated the same way", () => {
    for (const kind of ["sessionCreated", "sessionUpdated"] as const) {
      const lifted = liftBrowserSessionsServerFrameFromV10({
        kind,
        hasBinaryPayload: false,
        session: v10Session,
      });
      expect(() =>
        browserSessionsServerFrameSchema.parse(lifted),
      ).not.toThrow();
      if (lifted.kind !== kind) throw new Error(`expected ${kind}`);
      expect(lifted.session.scope).toEqual({ kind: "epic", epicId: "epic-1" });
      expect(lifted.session.tabs[0].boundWindowId).toBeNull();
      expect(lifted.session.tabs[0].nativePlacement).toBeNull();
    }
  });

  it("lifts tabOpened's absent opener to openerTabId: null", () => {
    const lifted = liftBrowserSessionsServerFrameFromV10({
      kind: "tabOpened",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      source: "page",
    });
    expect(() => browserSessionsServerFrameSchema.parse(lifted)).not.toThrow();
    if (lifted.kind !== "tabOpened") throw new Error("expected tabOpened");
    expect(lifted.openerTabId).toBeNull();
  });

  it("lifts openTabResult's ok:true arm to handoffToken: null, and leaves ok:false untouched", () => {
    const liftedOk = liftBrowserSessionsServerFrameFromV10({
      kind: "openTabResult",
      hasBinaryPayload: false,
      requestId: "open-1",
      result: {
        ok: true,
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
      },
    });
    expect(() =>
      browserSessionsServerFrameSchema.parse(liftedOk),
    ).not.toThrow();
    if (liftedOk.kind !== "openTabResult")
      throw new Error("expected openTabResult");
    if (!liftedOk.result.ok) throw new Error("expected an ok:true result");
    expect(liftedOk.result.handoffToken).toBeNull();

    const liftedFailed = liftBrowserSessionsServerFrameFromV10({
      kind: "openTabResult",
      hasBinaryPayload: false,
      requestId: "open-2",
      result: { ok: false, reason: "session is closing" },
    });
    expect(() =>
      browserSessionsServerFrameSchema.parse(liftedFailed),
    ).not.toThrow();
    if (liftedFailed.kind !== "openTabResult") {
      throw new Error("expected openTabResult");
    }
    if (liftedFailed.result.ok) throw new Error("expected an ok:false result");
    expect(liftedFailed.result.reason).toBe("session is closing");
  });

  it("passes an identical-shape frame kind through unchanged", () => {
    const lifted = liftBrowserSessionsServerFrameFromV10({
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "completed",
    });
    expect(() => browserSessionsServerFrameSchema.parse(lifted)).not.toThrow();
    expect(lifted).toEqual({
      kind: "sessionClosed",
      hasBinaryPayload: false,
      sessionId: "browser-session-1",
      reason: "completed",
    });
  });

  it("projects electronTabLifecycleReady by dropping desktopWindowId, which the frozen line has no reader for", () => {
    const projected = projectBrowserSessionsClientFrameToV10(
      browserSessionsClientFrameSchema.parse({
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
        desktopWindowId: "window-1",
      }),
    );
    if (projected.kind !== "frame") throw new Error("expected a frame");
    expect(projected.frame).not.toHaveProperty("desktopWindowId");
    expect(() =>
      browserSessionsClientFrameSchemaV10.parse(projected.frame),
    ).not.toThrow();
  });

  it("ignores the 2.2-only demand frames, which the frozen line has no reader for", () => {
    // A strict `@1` host would drop either one whole, so neither may be
    // forwarded. Ignored, not refused: neither carries a requestId to answer.
    for (const frame of [
      {
        kind: "electronTabLifecycleReadyOnDemand",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
        desktopWindowId: "window-1",
      },
      { kind: "requestSnapshot", hasBinaryPayload: false },
    ]) {
      expect(
        projectBrowserSessionsClientFrameToV10(
          browserSessionsClientFrameSchema.parse(frame),
        ),
      ).toEqual({ kind: "ignored" });
    }
  });

  it("ignores all 2.3 client additions and projects a 2.3 CDP result as ignored", () => {
    const additions = [
      { kind: "desktopDevToolsPort", hasBinaryPayload: false, port: 5173 },
      {
        kind: "nativeCaptureRouteCapability",
        hasBinaryPayload: false,
        nativeCapture: { formats: ["jpeg"], maxFrameBytes: 1 },
      },
      {
        kind: "nativeCaptureBindingCapability",
        hasBinaryPayload: false,
        sessionId: "s",
        tabId: "t",
        registrationId: "r",
        nativeCapture: { formats: ["jpeg"], maxFrameBytes: 1 },
      },
      {
        kind: "nativeCaptureStopped",
        hasBinaryPayload: false,
        sessionId: "s",
        tabId: "t",
        registrationId: "r",
        captureGeneration: 0,
        reason: "stopped",
      },
      {
        kind: "electronTabTakeover",
        hasBinaryPayload: false,
        sessionId: "s",
        tabId: "t",
        registrationId: "r",
        trigger: "pointer",
      },
      {
        kind: "electronDialogOpened",
        hasBinaryPayload: false,
        sessionId: "s",
        tabId: "t",
        registrationId: "r",
        dialogId: "d",
        type: "alert",
        message: "",
        defaultPrompt: "",
        url: "",
      },
      {
        kind: "electronDialogClosed",
        hasBinaryPayload: false,
        sessionId: "s",
        tabId: "t",
        registrationId: "r",
        dialogId: "d",
        accepted: true,
        answeredBy: "desktop",
      },
    ];
    for (const frame of additions) {
      expect(
        projectBrowserSessionsClientFrameToV10(
          browserSessionsClientFrameSchema.parse(frame),
        ),
      ).toEqual({ kind: "ignored" });
    }
    const cdpResult = browserSessionsClientFrameSchema.parse({
      kind: "cdpResult",
      hasBinaryPayload: false,
      requestId: "r",
      result: { kind: "cdpReload", ok: true },
    });
    expect(
      browserSessionsClientFrameSchemaV10.safeParse(cdpResult).success,
    ).toBe(false);
    expect(projectBrowserSessionsClientFrameToV10(cdpResult)).toEqual({
      kind: "ignored",
    });
    expect(
      browserSessionsServerFrameSchemaV10.safeParse({
        kind: "cdpRequest",
        hasBinaryPayload: false,
        requestId: "r",
        tabId: "t",
        registrationId: "b",
        target: { kind: "root" },
        command: { kind: "cdpReload", ignoreCache: false },
      }).success,
    ).toBe(false);
  });

  it("classifies retryCrashedTab as unsupported for the frozen v1 request line", () => {
    const retry = browserSessionsClientFrameSchema.parse({
      kind: "retryCrashedTab",
      hasBinaryPayload: false,
      requestId: "retry-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      viewerId: "viewer-1",
    });

    expect(projectBrowserSessionsClientFrameToV10(retry)).toEqual({
      kind: "unsupported",
      requestId: "retry-1",
    });
    expect(browserSessionsClientFrameSchemaV10.safeParse(retry).success).toBe(
      false,
    );
  });

  it("ignores remoteDesktopLifecycleReady and refuses openTabOnWindow against a @1 host", () => {
    expect(
      projectBrowserSessionsClientFrameToV10(
        browserSessionsClientFrameSchema.parse({
          kind: "remoteDesktopLifecycleReady",
          hasBinaryPayload: false,
          desktopWindowId: "window-1",
          deviceLabel: "My Mac",
        }),
      ),
    ).toEqual({ kind: "ignored" });
    expect(
      projectBrowserSessionsClientFrameToV10(
        browserSessionsClientFrameSchema.parse({
          kind: "openTabOnWindow",
          hasBinaryPayload: false,
          requestId: "open-win-1",
          sessionId: null,
          tabId: null,
          url: "https://example.com",
          desktopWindowId: "window-1",
        }),
      ),
    ).toEqual({ kind: "unsupported", requestId: "open-win-1" });
  });

  it("refuses attachTab and moveTab, which this line has no spelling for", () => {
    for (const kind of ["attachTab", "moveTab"] as const) {
      const projected = projectBrowserSessionsClientFrameToV10(
        browserSessionsClientFrameSchema.parse({
          kind,
          hasBinaryPayload: false,
          requestId: `${kind}-1`,
          tabId: "browser-tab-1",
        }),
      );
      expect(projected).toEqual({
        kind: "unsupported",
        requestId: `${kind}-1`,
      });
    }
  });

  it("passes an identical-shape client frame through unchanged", () => {
    const frame = browserSessionsClientFrameSchema.parse({
      kind: "closeTab",
      hasBinaryPayload: false,
      requestId: "close-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
    });
    const projected = projectBrowserSessionsClientFrameToV10(frame);
    if (projected.kind !== "frame") throw new Error("expected a frame");
    expect(() =>
      browserSessionsClientFrameSchemaV10.parse(projected.frame),
    ).not.toThrow();
    expect(projected.frame).toEqual(frame);
  });

  it("drops userActivated from a tab state for the frozen line", () => {
    const state = {
      kind: "electronTabState",
      hasBinaryPayload: false,
      registrationId: "registration-1",
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      url: "https://example.com/",
      title: null,
      status: "ready",
      viewed: true,
    } as const;
    const projected = projectBrowserSessionsClientFrameToV10(
      browserSessionsClientFrameSchema.parse({ ...state, userActivated: true }),
    );
    if (projected.kind !== "frame") throw new Error("expected a frame");
    expect(browserSessionsClientFrameSchemaV10.parse(projected.frame)).toEqual(
      state,
    );
  });

  it("exports the refusal reason as a stable, non-empty string", () => {
    expect(BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON.length).toBeGreaterThan(
      0,
    );
  });

  // The recogniser lives beside the string it compares against so the two can
  // never drift into different sentences in different packages. A caller that
  // cannot tell this refusal apart either retries a request that is refused
  // identically forever, or gives up on a tab that was about to come back.
  it("recognises its own refusal and nothing else", () => {
    expect(
      isBrowserSessionsV1NoWindowBindingRefusal(
        new Error(BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON),
      ),
    ).toBe(true);
    // A host's own refusal, which is transient and must keep its retry.
    expect(
      isBrowserSessionsV1NoWindowBindingRefusal(
        new Error("This tab is bound in another window."),
      ),
    ).toBe(false);
    // The reason as it travels on the wire, before the coordinator wraps it.
    expect(
      isBrowserSessionsV1NoWindowBindingRefusal(
        BROWSER_SESSIONS_V1_NO_WINDOW_BINDING_REASON,
      ),
    ).toBe(false);
    expect(isBrowserSessionsV1NoWindowBindingRefusal(null)).toBe(false);
  });

  it("drops reopenTabHere as unsupported on @1 and lifts @1 tabs with null nativePlacement", () => {
    const projected = projectBrowserSessionsClientFrameToV10(
      browserSessionsClientFrameSchema.parse({
        kind: "reopenTabHere",
        hasBinaryPayload: false,
        requestId: "req-reopen-v1",
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        targetWindowId: null,
      }),
    );
    expect(projected).toEqual({
      kind: "unsupported",
      requestId: "req-reopen-v1",
    });

    const lifted = liftBrowserSessionsServerFrameFromV10(
      browserSessionsServerFrameSchemaV10.parse({
        kind: "sessionUpdated",
        hasBinaryPayload: false,
        session: v10Session,
      }),
    );
    expect(lifted).not.toBeNull();
    if (lifted === null || lifted.kind !== "sessionUpdated") {
      throw new Error("expected lifted sessionUpdated");
    }
    expect(browserSessionsServerFrameSchema.parse(lifted)).toEqual(lifted);
    expect(lifted.session.tabs[0]?.nativePlacement).toBeNull();
  });

  it("ignores all 2.6 remote-partition cookie write-back frames on @1, which the frozen line rejects", () => {
    const cookie = {
      name: "sid",
      value: "secret-cookie",
      domain: "example.com",
      path: "/",
      expires: -1,
      httpOnly: true,
      secure: true,
      sameSite: "Lax" as const,
      partitionKey: null,
    };
    const v26Frames = [
      {
        kind: "remotePartitionCookiesSnapshot",
        hasBinaryPayload: false,
        cookies: [cookie],
        capturedAt: 1_000,
      },
      {
        kind: "remotePartitionCookiesDelta",
        hasBinaryPayload: false,
        domain: "example.com",
        cookies: [cookie],
        removedKeys: [{ domain: "example.com", name: "old", path: "/" }],
        capturedAt: 2_000,
      },
      {
        kind: "forgetRemotePartitionCookies",
        hasBinaryPayload: false,
        forgottenAt: 3_000,
      },
      {
        kind: "remotePartitionReleaseFlushed",
        hasBinaryPayload: false,
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        registrationId: "registration-1",
      },
      {
        kind: "electronTabGuestClosed",
        hasBinaryPayload: false,
        sessionId: "browser-session-1",
        tabId: "browser-tab-1",
        registrationId: "registration-1",
        reason: "closedHere",
      },
    ] as const;

    for (const frame of v26Frames) {
      expect(browserSessionsClientFrameSchemaV10.safeParse(frame).success).toBe(
        false,
      );
      expect(
        projectBrowserSessionsClientFrameToV10(
          browserSessionsClientFrameSchema.parse(frame),
        ),
      ).toEqual({ kind: "ignored" });
    }
  });
});
