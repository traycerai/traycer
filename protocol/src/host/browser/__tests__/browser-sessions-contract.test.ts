import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BROWSER_FORGET_LEDGER_MAX_DOMAINS,
  BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES,
  browserCookieKeySchema,
  browserForgetLedgerDomainSchema,
  browserPrimaryProfileDeltaSchema,
  browserPrimaryProfileObservedSchema,
  browserSavedLoginSitesRequestSchema,
  browserSavedLoginSitesResponseSchema,
  browserSavedLoginSitesV10,
  browserSavedLoginSitesV20,
  browserSavedLoginSitesUpgrade,
  browserSavedLoginSitesDowngrade,
  BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS,
  BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS,
  browserSessionsClientFrameSchema,
  isBrowserSessionsJarServerFrame,
  browserSessionsOpenRequestSchema,
  canonicalDesktopIdentityAttestBytes,
  browserSessionsServerFrameSchema,
  browserSessionsV28,
  browserSessionsV20,
  browserSessionsV21,
  browserSessionsV22,
  browserScreencastClientFrameSchema,
  browserScreencastOpenRequestSchema,
  browserScreencastServerFrameSchema,
  browserScreencastV20,
  browserScreencastV21,
  browserScreencastV25,
} from "@traycer/protocol/host/browser/contracts";
import {
  browserDesktopControlClientFrameSchema,
  browserDesktopControlOpenSchema,
  browserDesktopControlServerFrameSchema,
  browserDesktopControlV10,
} from "@traycer/protocol/host/browser/desktop-control";
import {
  BROWSER_VIEWPORT_MAX_EDGE,
  BROWSER_VIEWPORT_MAX_PIXELS,
  BROWSER_VIEWPORT_MIN_EDGE,
  browserViewportIntentSchema,
  browserViewportSizeSchema,
} from "@traycer/protocol/host/browser/viewport";

const SAMPLE_SESSION = {
  sessionId: "session-1",
  scope: { kind: "epic" as const, epicId: "epic-1" },
  hostId: "host-1",
  profile: "primary" as const,
  lastActivityAt: 20,
  runtime: { kind: "headless" as const, revision: 0 },
  tabs: [
    {
      tabId: "session-1",
      url: "http://localhost:3000",
      originTier: "dev" as const,
      status: "ready" as const,
      title: "App",
      viewed: false,
      drivenBy: [],
    },
  ],
};

function parsesSession(session: unknown): boolean {
  return browserSessionsServerFrameSchema.safeParse({
    kind: "snapshot",
    hasBinaryPayload: false,
    sessions: [session],
  }).success;
}

/**
 * Structural view of one union variant. `.strict()` records itself as a
 * `ZodNever` catchall; a lenient variant leaves the catchall unset and would
 * silently drop fields a newer peer added.
 */
interface FrameVariantIntrospection {
  readonly def: {
    readonly catchall?: object | undefined;
    readonly shape: Record<string, unknown>;
  };
}

function expectEveryVariantStrict(
  label: string,
  options: readonly FrameVariantIntrospection[],
): void {
  expect(options.length, `${label} has no variants`).toBeGreaterThan(0);
  for (const [index, option] of options.entries()) {
    expect(
      option.def.catchall instanceof z.ZodNever,
      `${label}[${index}] {${Object.keys(option.def.shape).join(", ")}} must be .strict()`,
    ).toBe(true);
  }
}

describe("browser frame unions reject unknown fields", () => {
  it("keeps every frame variant strict so a newer peer's field is never dropped", () => {
    expectEveryVariantStrict(
      "browserSessionsServerFrameSchema",
      browserSessionsServerFrameSchema.def.options,
    );
    expectEveryVariantStrict(
      "browserSessionsClientFrameSchema",
      browserSessionsClientFrameSchema.def.options,
    );
    expectEveryVariantStrict(
      "browserScreencastServerFrameSchema",
      browserScreencastServerFrameSchema.def.options,
    );
    expectEveryVariantStrict(
      "browserScreencastClientFrameSchema",
      browserScreencastClientFrameSchema.def.options,
    );
  });

  it("rejects an unknown field on a previously lenient variant", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "burstStarted",
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-1",
        burstId: "burst-1",
        chatId: "chat-1",
        futureField: "from a newer peer",
      }).success,
    ).toBe(false);
    expect(
      browserScreencastClientFrameSchema.safeParse({
        kind: "ack",
        hasBinaryPayload: false,
        sequence: 3,
        futureField: "from a newer peer",
      }).success,
    ).toBe(false);
  });
});

describe("browser.screencast@2.0 control frames", () => {
  it("carries arming and subscription-bound input on the unreleased baseline", () => {
    const clientFrames = [
      { kind: "arm", hasBinaryPayload: false, armEpoch: 3 },
      { kind: "disarm", hasBinaryPayload: false, armEpoch: 3 },
      {
        kind: "pointer",
        hasBinaryPayload: false,
        armEpoch: 3,
        seq: 0,
        type: "down",
        castSequence: 7,
        normalizedX: 0.25,
        normalizedY: 0.75,
        button: "left",
        buttons: 1,
        modifiers: 2,
        clickCount: 1,
        deltaX: 0,
        deltaY: 0,
      },
      {
        kind: "keyboard",
        hasBinaryPayload: false,
        armEpoch: 3,
        seq: 1,
        type: "rawKeyDown",
        code: "KeyA",
        key: "a",
        modifiers: 0,
        autoRepeat: false,
      },
      {
        kind: "insertText",
        hasBinaryPayload: false,
        armEpoch: 3,
        seq: 2,
        text: "hello",
      },
    ];
    for (const frame of clientFrames) {
      expect(browserScreencastClientFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      expect(
        browserScreencastV20.clientFrameSchema.safeParse(frame).success,
      ).toBe(true);
    }

    for (const frame of [
      { kind: "armed", hasBinaryPayload: false, armEpoch: 3 },
      {
        kind: "revoked",
        hasBinaryPayload: false,
        armEpoch: 3,
        cause: "stolen",
      },
    ]) {
      expect(browserScreencastServerFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      expect(
        browserScreencastV20.serverFrameSchema.safeParse(frame).success,
      ).toBe(true);
    }
  });

  it("parses generation-bound dialog open and response frames", () => {
    const opened = {
      kind: "dialogOpened",
      hasBinaryPayload: false,
      generation: 12,
      type: "prompt",
      message: "prompt text stays on the wire only",
      defaultValue: "default text",
    };
    const response = {
      kind: "dialogResponse",
      hasBinaryPayload: false,
      armEpoch: 4,
      generation: 12,
      accept: true,
      promptText: "typed text",
    };

    expect(browserScreencastServerFrameSchema.safeParse(opened).success).toBe(
      true,
    );
    expect(
      browserScreencastV20.serverFrameSchema.safeParse(opened).success,
    ).toBe(true);
    expect(browserScreencastClientFrameSchema.safeParse(response).success).toBe(
      true,
    );
    expect(
      browserScreencastV20.clientFrameSchema.safeParse(response).success,
    ).toBe(true);

    expect(
      browserScreencastServerFrameSchema.safeParse({
        ...opened,
        generation: -1,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastClientFrameSchema.safeParse({
        ...response,
        promptText: 42,
      }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 epic-scoped open + tab-shaped session info", () => {
  it("parses tabOpened as a one-way tab lifecycle event carrying source and opener", () => {
    const opened = {
      kind: "tabOpened",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-2",
      source: "agent",
      openerTabId: null,
    };
    expect(browserSessionsServerFrameSchema.safeParse(opened).success).toBe(
      true,
    );
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...opened,
        source: "page",
        openerTabId: "tab-1",
      }).success,
    ).toBe(true);
    // `source` is required, and the frame is closed - the retired
    // `disposition` field is now an unknown key, not an optional one.
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "tabOpened",
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-2",
        openerTabId: null,
      }).success,
    ).toBe(false);
    // `openerTabId` is required too: a producer that cannot name the opener
    // says `null`, so a consumer never has to guess between "unknown" and
    // "not sent".
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "tabOpened",
        hasBinaryPayload: false,
        sessionId: "session-1",
        tabId: "tab-2",
        source: "page",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...opened,
        disposition: "foreground",
      }).success,
    ).toBe(false);
  });

  it("requires only the authorizing scope on the open request", () => {
    expect(
      browserSessionsOpenRequestSchema.safeParse({
        scope: { kind: "epic", epicId: "epic-1" },
        chatId: "legacy-route",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsOpenRequestSchema.safeParse({
        scope: { kind: "epic", epicId: "epic-1" },
      }).success,
    ).toBe(true);
    expect(
      browserSessionsOpenRequestSchema.safeParse({
        scope: { kind: "independent" },
      }).success,
    ).toBe(true);
    // The pre-scope shape. It parsed until this contract was edited in place,
    // and a host on the old pin answers it - which is exactly why the wire
    // change and the host change land coupled.
    expect(
      browserSessionsOpenRequestSchema.safeParse({ epicId: "epic-1" }).success,
    ).toBe(false);
    expect(
      browserSessionsOpenRequestSchema.safeParse({
        scope: { kind: "independent", epicId: "epic-1" },
      }).success,
    ).toBe(false);
    expect(
      browserSessionsOpenRequestSchema.safeParse({ chatId: "chat-1" }).success,
    ).toBe(false);
    expect(browserSessionsOpenRequestSchema.safeParse({}).success).toBe(false);
  });

  it("parses the tab-shaped session info (url/status live on tabs, not the session root)", () => {
    const legacySnapshot = {
      kind: "snapshot",
      hasBinaryPayload: false,
      sessions: [SAMPLE_SESSION],
    } as const;
    expect(
      browserSessionsV20.serverFrameSchema.safeParse(legacySnapshot).success,
    ).toBe(true);
    expect(
      browserSessionsV28.serverFrameSchema.safeParse(legacySnapshot).success,
    ).toBe(true);
    expect(parsesSession(SAMPLE_SESSION)).toBe(false);
    const liveSession = {
      ...SAMPLE_SESSION,
      tabs: SAMPLE_SESSION.tabs.map((tab) => ({
        ...tab,
        agentDriven: false,
      })),
    };
    expect(parsesSession(liveSession)).toBe(true);
    expect(
      parsesSession({
        ...liveSession,
        migration: { state: "legacy" },
      }),
    ).toBe(false);
    const { runtime: _omittedRuntime, ...sessionWithoutRuntime } = liveSession;
    expect(_omittedRuntime.kind).toBe("headless");
    expect(parsesSession(sessionWithoutRuntime)).toBe(false);
    expect(
      parsesSession({
        sessionId: "session-1",
        hostId: "host-1",
        chatId: "chat-1",
        url: "http://localhost:3000",
        originTier: "dev",
        status: "ready",
        title: "App",
        lastActivityAt: 20,
      }),
    ).toBe(false);
  });

  it("requires viewed boolean on BrowserTabInfo and electronTabState frames (ticket 13)", () => {
    expect(
      parsesSession({
        ...SAMPLE_SESSION,
        tabs: [
          {
            tabId: "tab-1",
            url: "https://example.com",
            originTier: "external",
            status: "ready",
            title: "Example",
            viewed: true,
            drivenBy: [],
            agentDriven: false,
          },
        ],
      }),
    ).toBe(true);
    expect(
      parsesSession({
        ...SAMPLE_SESSION,
        tabs: [
          {
            tabId: "tab-1",
            url: "https://example.com",
            originTier: "external",
            status: "ready",
            title: "Example",
            drivenBy: [],
            agentDriven: false,
          },
        ],
      }),
    ).toBe(false);

    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "electronTabState",
        hasBinaryPayload: false,
        registrationId: "reg-1",
        sessionId: "session-1",
        tabId: "tab-1",
        url: "https://example.com",
        title: "Example",
        status: "ready",
        viewed: true,
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "electronTabState",
        hasBinaryPayload: false,
        registrationId: "reg-1",
        sessionId: "session-1",
        tabId: "tab-1",
        url: "https://example.com",
        title: "Example",
        status: "ready",
      }).success,
    ).toBe(false);
  });

  it("carries the GUI's declared coLocatedHostId on lifecycle-ready, real or null (ticket 01)", () => {
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: null,
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
  });

  it("requires scope, tabId, and viewerId on screencast open requests", () => {
    const legacyOpen = {
      scope: { kind: "epic" as const, epicId: "epic-1" },
      sessionId: "session-1",
      tabId: "session-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg" as const,
      role: "tile" as const,
      handoffToken: null,
    };
    expect(
      browserScreencastV20.openRequestSchema.safeParse(legacyOpen).success,
    ).toBe(true);
    expect(
      browserScreencastV25.openRequestSchema.safeParse(legacyOpen).success,
    ).toBe(true);
    expect(
      browserScreencastOpenRequestSchema.safeParse(legacyOpen).success,
    ).toBe(false);
    const liveOpen = { ...legacyOpen, viewerId: null };
    expect(browserScreencastOpenRequestSchema.safeParse(liveOpen).success).toBe(
      true,
    );
    expect(
      browserScreencastV25.openRequestSchema.safeParse({
        ...legacyOpen,
        scope: { kind: "independent" },
      }).success,
    ).toBe(true);
    expect(
      browserScreencastOpenRequestSchema.safeParse({
        ...liveOpen,
        scope: { kind: "independent" },
      }).success,
    ).toBe(true);
    expect(
      browserScreencastOpenRequestSchema.safeParse({
        sessionId: "session-1",
        tabId: "session-1",
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
        format: "jpeg",
        role: "tile",
        handoffToken: null,
        viewerId: null,
      }).success,
    ).toBe(false);
    expect(
      browserScreencastOpenRequestSchema.safeParse({
        scope: { kind: "epic", epicId: "epic-1" },
        sessionId: "session-1",
        maxWidth: 1280,
        maxHeight: 720,
        quality: 80,
        format: "jpeg",
        role: "tile",
        handoffToken: null,
        viewerId: null,
      }).success,
    ).toBe(false);
  });

  it("carries the opener's handoff token on the screencast open, and answers it on the open", () => {
    const open = {
      scope: { kind: "independent" as const },
      sessionId: "session-1",
      tabId: "tab-1",
      maxWidth: 1280,
      maxHeight: 720,
      quality: 80,
      format: "jpeg" as const,
      role: "tile" as const,
    };
    expect(
      browserScreencastV25.openRequestSchema.parse({
        ...open,
        handoffToken: "handoff-1",
      }).handoffToken,
    ).toBe("handoff-1");
    expect(
      browserScreencastOpenRequestSchema.parse({
        ...open,
        handoffToken: "handoff-1",
        viewerId: null,
      }).handoffToken,
    ).toBe("handoff-1");
    // A bystander says so explicitly; a viewer that omits the field is a client
    // built against a contract without it.
    expect(browserScreencastV25.openRequestSchema.safeParse(open).success).toBe(
      false,
    );
    expect(
      browserScreencastOpenRequestSchema.safeParse({
        ...open,
        viewerId: null,
      }).success,
    ).toBe(false);

    const answered = browserSessionsServerFrameSchema.parse({
      kind: "openTabResult",
      hasBinaryPayload: false,
      requestId: "open-1",
      result: {
        ok: true,
        sessionId: "session-1",
        tabId: "tab-1",
        handoffToken: "handoff-1",
      },
    });
    if (answered.kind !== "openTabResult" || !answered.result.ok) {
      throw new Error("expected a successful openTabResult");
    }
    expect(answered.result.handoffToken).toBe("handoff-1");
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "openTabResult",
        hasBinaryPayload: false,
        requestId: "open-1",
        result: { ok: true, sessionId: "session-1", tabId: "tab-1" },
      }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 correlation", () => {
  it("rejects fake request ids on events and one-way retirement", () => {
    const clientEvents = [
      {
        kind: "electronTabLifecycleReady",
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
      },
      {
        kind: "electronTabState",
        hasBinaryPayload: false,
        registrationId: "registration-1",
        sessionId: "session-1",
        tabId: "tab-1",
        url: "https://example.com/",
        title: "Example",
        status: "ready",
        viewed: false,
      },
    ];
    for (const frame of clientEvents) {
      expect(browserSessionsClientFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      expect(
        browserSessionsClientFrameSchema.safeParse({
          ...frame,
          requestId: "unsettled-request",
        }).success,
      ).toBe(false);
    }

    const release = {
      kind: "releaseElectronTab",
      hasBinaryPayload: false,
      sessionId: "session-1",
      tabId: "tab-1",
      registrationId: "registration-1",
    };
    expect(browserSessionsServerFrameSchema.safeParse(release).success).toBe(
      true,
    );
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...release,
        requestId: "unsettled-request",
      }).success,
    ).toBe(false);
  });

  // Cross-host mention previews (spec decision #10): a snapshot-only pair,
  // deliberately nullable rather than optional on the wire, and with no
  // `sessionId` - the owning host resolves the tab inside the stream's epic.
  it("round-trips the captureTabPreview / tabPreviewResult pair", () => {
    const request = {
      kind: "captureTabPreview",
      hasBinaryPayload: false,
      requestId: "preview-1",
      tabId: "tab-1",
    };
    expect(browserSessionsClientFrameSchema.safeParse(request).success).toBe(
      true,
    );
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...request,
        sessionId: "session-1",
      }).success,
      "captureTabPreview is strict: no sessionId to disagree with the host",
    ).toBe(false);

    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "tabPreviewResult",
        hasBinaryPayload: false,
        requestId: "preview-1",
        ok: true,
        screenshotBase64: "aGk=",
        url: "http://localhost:3000",
        title: "App",
        reason: null,
      }).success,
    ).toBe(true);
    // A refusal (a dormant tab) carries a reason and no payload at all.
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "tabPreviewResult",
        hasBinaryPayload: false,
        requestId: "preview-1",
        ok: false,
        screenshotBase64: null,
        url: null,
        title: null,
        reason: "dormant",
      }).success,
    ).toBe(true);
    // Nullable, not optional: an omitted field is a wire error, not a default.
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "tabPreviewResult",
        hasBinaryPayload: false,
        requestId: "preview-1",
        ok: false,
        reason: "dormant",
      }).success,
    ).toBe(false);
  });

  it("requires request ids on request-response frames", () => {
    const capture = {
      kind: "capturePrimaryProfile",
      hasBinaryPayload: false,
      requestId: "capture-1",
    };
    expect(browserSessionsServerFrameSchema.safeParse(capture).success).toBe(
      true,
    );
    const { requestId: _captureRequestId, ...captureWithoutRequestId } =
      capture;
    expect(_captureRequestId).toBe("capture-1");
    expect(
      browserSessionsServerFrameSchema.safeParse(captureWithoutRequestId)
        .success,
    ).toBe(false);

    const cdpResult = {
      kind: "cdpResult",
      hasBinaryPayload: false,
      requestId: "cdp-1",
      result: { kind: "cdpReleaseObject", ok: true },
    };
    expect(browserSessionsClientFrameSchema.safeParse(cdpResult).success).toBe(
      true,
    );
    const { requestId: _cdpRequestId, ...cdpResultWithoutRequestId } =
      cdpResult;
    expect(_cdpRequestId).toBe("cdp-1");
    expect(
      browserSessionsClientFrameSchema.safeParse(cdpResultWithoutRequestId)
        .success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 primary-profile cookie delta (ticket 06)", () => {
  const COOKIE = {
    name: "sid",
    value: "abc",
    domain: "example.com",
    path: "/",
    expires: -1,
    httpOnly: true,
    secure: true,
    sameSite: "Lax" as const,
  };

  const COOKIE_KEY = {
    domain: "example.com",
    name: "sid",
    path: "/",
  };

  const DELTA = {
    domain: "example.com",
    cookies: [COOKIE],
    removedKeys: [],
    issuedAt: 1_000,
  };

  it("parses a well-formed domain-scoped delta", () => {
    expect(browserPrimaryProfileDeltaSchema.safeParse(DELTA).success).toBe(
      true,
    );
  });

  it("requires removedKeys - an omitted field is a wire error, not an empty default", () => {
    const { removedKeys: _removedKeys, ...deltaWithoutRemovedKeys } = DELTA;
    expect(_removedKeys).toEqual([]);
    expect(
      browserPrimaryProfileDeltaSchema.safeParse(deltaWithoutRemovedKeys)
        .success,
    ).toBe(false);
  });

  it("round-trips a delta carrying removedKeys, standalone and inside the primaryProfileDelta client frame", () => {
    const deltaWithRemoval = { ...DELTA, removedKeys: [COOKIE_KEY] };
    expect(
      browserPrimaryProfileDeltaSchema.safeParse(deltaWithRemoval).success,
    ).toBe(true);

    const clientFrame = {
      kind: "primaryProfileDelta" as const,
      hasBinaryPayload: false,
      ...deltaWithRemoval,
    };
    const parsed = browserSessionsClientFrameSchema.safeParse(clientFrame);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toEqual({
      ...clientFrame,
      cookies: [{ ...COOKIE, partitionKey: null }],
      // A key from a sender before 2.7 names no value and no first minute,
      // and its removal names itself not at all.
      removedKeys: [
        { ...COOKIE_KEY, valueDigest: null, withinRemovalGrace: false },
      ],
      removalId: null,
      removalsOnly: false,
      justUsed: false,
    });
  });

  it("is strict: rejects an unknown field on the delta itself", () => {
    expect(
      browserPrimaryProfileDeltaSchema.safeParse({
        ...DELTA,
        futureField: "from a newer peer",
      }).success,
    ).toBe(false);
  });

  it("rejects a removedKeys entry carrying an extra field - the cookie-key schema is strict", () => {
    expect(
      browserPrimaryProfileDeltaSchema.safeParse({
        ...DELTA,
        removedKeys: [{ ...COOKIE_KEY, value: "abc" }],
      }).success,
    ).toBe(false);
    expect(browserCookieKeySchema.safeParse(COOKIE_KEY).success).toBe(true);
    expect(
      browserCookieKeySchema.safeParse({ ...COOKIE_KEY, value: "abc" }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 store-key handshake", () => {
  // 32 zero bytes: the exact shape of a minted store key on the wire.
  const RAW_KEY = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const WRAPPED_KEY = "d3JhcHBlZA==";

  it("accepts the two client frames", () => {
    for (const frame of [
      {
        kind: "storeKeyWrapped",
        hasBinaryPayload: false,
        requestId: "request-1",
        wrappedKey: WRAPPED_KEY,
      },
      {
        kind: "storeKeyUnwrapped",
        hasBinaryPayload: false,
        requestId: "request-1",
        rawKey: RAW_KEY,
      },
      {
        kind: "storeKeyUnwrapped",
        hasBinaryPayload: false,
        requestId: "request-1",
        rawKey: null,
      },
    ]) {
      expect(browserSessionsClientFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      expect(
        browserSessionsV20.clientFrameSchema.safeParse(frame).success,
      ).toBe(true);
    }
  });

  it("accepts the two server frames", () => {
    for (const frame of [
      {
        kind: "storeKeyWrapRequest",
        hasBinaryPayload: false,
        requestId: "request-1",
        rawKey: RAW_KEY,
      },
      {
        kind: "storeKeyUnwrapRequest",
        hasBinaryPayload: false,
        requestId: "request-1",
        wrappedKey: WRAPPED_KEY,
      },
    ]) {
      expect(browserSessionsServerFrameSchema.safeParse(frame).success).toBe(
        true,
      );
      expect(
        browserSessionsV20.serverFrameSchema.safeParse(frame).success,
      ).toBe(true);
    }
  });

  it("rejects key material that is not base64", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "storeKeyWrapRequest",
        hasBinaryPayload: false,
        requestId: "request-1",
        rawKey: "not base64!",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "storeKeyWrapped",
        hasBinaryPayload: false,
        requestId: "request-1",
        wrappedKey: "not base64!",
      }).success,
    ).toBe(false);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "storeKeyUnwrapped",
        hasBinaryPayload: false,
        requestId: "request-1",
        rawKey: "not base64!",
      }).success,
    ).toBe(false);
  });

  it("rejects key material past the length cap on all four key fields", () => {
    // A store key is 32 bytes and a wrapped blob a few hundred: the cap is
    // slack. It exists so neither side can be made to buffer, or hand a
    // keystore, an unbounded string named as key material.
    const oversized = "A".repeat(4100);
    const frames = [
      { kind: "storeKeyWrapRequest", rawKey: oversized },
      { kind: "storeKeyUnwrapRequest", wrappedKey: oversized },
      { kind: "storeKeyWrapped", wrappedKey: oversized },
      { kind: "storeKeyUnwrapped", rawKey: oversized },
    ] as const;
    for (const frame of frames) {
      const candidate = {
        ...frame,
        hasBinaryPayload: false,
        requestId: "request-1",
      };
      expect(
        browserSessionsServerFrameSchema.safeParse(candidate).success ||
          browserSessionsClientFrameSchema.safeParse(candidate).success,
      ).toBe(false);
    }
  });
});

describe("browser.sessions@2.0 desktop identity attestation", () => {
  const NONCE = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
  const PUBLIC_KEY = "cHVibGlj";
  const SIGNATURE = "c2ln";

  it("accepts the challenge and the attestation", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "desktopIdentityChallenge",
        hasBinaryPayload: false,
        requestId: "request-1",
        nonce: NONCE,
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "desktopIdentityAttest",
        hasBinaryPayload: false,
        requestId: "request-1",
        publicKey: PUBLIC_KEY,
        keystoreId: "keystore-1",
        signature: SIGNATURE,
        jarEligible: true,
      }).success,
    ).toBe(true);
  });

  it("refuses key material that is not base64", () => {
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "desktopIdentityAttest",
        hasBinaryPayload: false,
        requestId: "request-1",
        publicKey: "not base64!",
        keystoreId: "keystore-1",
        signature: SIGNATURE,
      }).success,
    ).toBe(false);
  });

  it("commits every field, and only these fields, to the signed bytes", () => {
    const base = {
      hostId: "host-1",
      nonce: NONCE,
      publicKey: PUBLIC_KEY,
    };
    const bytes = (input: typeof base): string =>
      new TextDecoder().decode(canonicalDesktopIdentityAttestBytes(input));
    // The domain tag is what stops a signature minted here being replayed as
    // some other Ed25519 signature the same key produces.
    expect(bytes(base)).toBe(
      '{"domain":"traycer-desktop-identity-attest-v1","hostId":"host-1","nonce":"' +
        NONCE +
        '","publicKey":"' +
        PUBLIC_KEY +
        '"}',
    );
    for (const changed of [
      { ...base, hostId: "host-2" },
      { ...base, nonce: "b3RoZXI=" },
      { ...base, publicKey: "b3RoZXI=" },
    ]) {
      expect(bytes(changed)).not.toBe(bytes(base));
    }
  });
});

describe("browser.sessions@2.0 forget all browser logins (ticket 08)", () => {
  it("accepts the payload-free client trigger", () => {
    const forgetLogins = { kind: "forgetLogins", hasBinaryPayload: false };
    expect(
      browserSessionsClientFrameSchema.safeParse(forgetLogins).success,
    ).toBe(true);
    expect(
      browserSessionsV20.clientFrameSchema.safeParse(forgetLogins).success,
    ).toBe(true);
  });

  it("has no server fan-out left: the ledger is the only forget channel", () => {
    // universal-sign-in decision 6 retired `primaryProfileForgotten`. Two
    // forget mechanisms must not coexist, so the arm is gone rather than
    // deprecated - a peer that still sent one is refused here.
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "primaryProfileForgotten",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 clear cookies for one site (ticket 07)", () => {
  it("has no server evict frame left: the host cannot remove from a jar", () => {
    // universal-sign-in ticket 08 retired `primaryProfileEvict`. It was the
    // last host-driven removal primitive over the master jar, and the write
    // channel is add-only without it, so the arm is gone rather than gated - a
    // peer that still sent one is refused here.
    const evict = {
      kind: "primaryProfileEvict",
      hasBinaryPayload: false,
      domain: "example.com",
    };
    expect(browserSessionsServerFrameSchema.safeParse(evict).success).toBe(
      false,
    );
    expect(browserSessionsV20.serverFrameSchema.safeParse(evict).success).toBe(
      false,
    );
  });
});

describe("browser.sessions@2.0 clear one site from Settings (ticket 10)", () => {
  const clearSite = {
    kind: "clearSite",
    hasBinaryPayload: false,
    domain: "example.com",
  };

  it("accepts the client frame carrying one registrable domain", () => {
    expect(browserSessionsClientFrameSchema.safeParse(clearSite).success).toBe(
      true,
    );
    expect(
      browserSessionsV20.clientFrameSchema.safeParse(clearSite).success,
    ).toBe(true);
  });
});

describe("browser.savedLoginSites removal status", () => {
  it.each([{ kind: "sealed" }, { kind: "sites", sites: [] }] as const)(
    "keeps strict 1.0 peers working with a %s reply",
    (answer) => {
      const current = browserSavedLoginSitesV20.responseSchema;
      const old = browserSavedLoginSitesV10.responseSchema;
      const removal = { state: "incomplete", attemptId: "opaque" };
      const latest = current.parse({ ...answer, removal });
      expect(latest).toEqual({ ...answer, removal });
      expect(old.safeParse(latest).success).toBe(false);
      expect(browserSavedLoginSitesDowngrade.downgradeResponse(latest)).toEqual(
        { ok: true, value: answer },
      );
      expect(
        current.parse(
          browserSavedLoginSitesUpgrade.upgradeResponse(old.parse(answer)),
        ),
      ).toEqual(answer);
      expect(current.parse({ ...answer, removal: null })).toEqual({
        ...answer,
        removal: null,
      });
      expect(
        current.safeParse({ ...answer, removal: { ...removal, path: "local" } })
          .success,
      ).toBe(false);
    },
  );
  it("reads only the caller's removal status", () => {
    expect(
      browserSavedLoginSitesV20.requestSchema.safeParse({ userId: "other" })
        .success,
    ).toBe(false);
  });
});

describe("browser.savedLoginSites@1.0 (ticket 10)", () => {
  it("takes no input: the slice read is the caller's own", () => {
    expect(browserSavedLoginSitesRequestSchema.safeParse({}).success).toBe(
      true,
    );
    expect(
      browserSavedLoginSitesRequestSchema.safeParse({ userId: "user-1" })
        .success,
    ).toBe(false);
    expect(browserSavedLoginSitesV10.requestSchema.safeParse({}).success).toBe(
      true,
    );
  });

  it("separates a sealed host from a genuinely empty jar", () => {
    expect(
      browserSavedLoginSitesResponseSchema.safeParse({ kind: "sealed" })
        .success,
    ).toBe(true);
    expect(
      browserSavedLoginSitesResponseSchema.safeParse({
        kind: "sites",
        sites: [],
      }).success,
    ).toBe(true);
    // `sealed` carries nothing else: it is the absence of a readable slice.
    expect(
      browserSavedLoginSitesResponseSchema.safeParse({
        kind: "sealed",
        sites: [],
      }).success,
    ).toBe(false);
  });

  it("carries names and times only - never a cookie value", () => {
    const sites = {
      kind: "sites",
      sites: [{ domain: "example.com", lastSeen: 1_700_000_000_000 }],
    };
    expect(browserSavedLoginSitesResponseSchema.safeParse(sites).success).toBe(
      true,
    );
    expect(
      browserSavedLoginSitesV10.responseSchema.safeParse(sites).success,
    ).toBe(true);
    // A row that could carry a value is the one shape this surface must never
    // be able to express (spec section 7.3).
    expect(
      browserSavedLoginSitesResponseSchema.safeParse({
        kind: "sites",
        sites: [
          {
            domain: "example.com",
            lastSeen: 1,
            value: "session-cookie",
          },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("browser.sessions@2.0 universal sign-in carry-over (ticket 01)", () => {
  const COOKIE = {
    name: "sid",
    value: "abc",
    domain: "example.com",
    path: "/",
    expires: 1_700_000_000,
    httpOnly: true,
    secure: true,
    sameSite: "Lax" as const,
  };

  const OBSERVED = {
    kind: "primaryProfileObserved",
    hasBinaryPayload: false,
    domain: "example.com",
    cookies: [COOKIE],
  };

  const LEDGER = {
    kind: "primaryProfileForgetLedger",
    hasBinaryPayload: false,
    forgetAllAt: 1_700_000_000_000,
    domains: [{ domain: "example.com", forgottenAt: 1_700_000_001_000 }],
    revision: 7,
  };

  it("parses an observed frame without stripping the payload it validated", () => {
    // `browserSessionsV20.serverFrameSchema` is the same object reference as
    // this union - `defineStreamRpcContract` stores the schema as given - so
    // parsing through it proves nothing extra and is not asserted twice. What
    // this does pin is the chat-subscribe projection-strip class of bug: the
    // whole payload has to survive the parse, with `partitionKey` defaulted
    // rather than dropped.
    const parsed = browserSessionsServerFrameSchema.safeParse(OBSERVED);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toEqual({
      ...OBSERVED,
      cookies: [{ ...COOKIE, partitionKey: null }],
    });
  });

  it("cannot express a removal: the observed frame is strict and has no removals field", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...OBSERVED,
        removedKeys: [{ domain: "example.com", name: "sid", path: "/" }],
      }).success,
    ).toBe(false);
    expect(
      browserPrimaryProfileObservedSchema.safeParse({
        domain: "example.com",
        cookies: [],
        removedKeys: [],
      }).success,
    ).toBe(false);
  });

  it("carries cookies only: localStorage origins are not a field of this frame", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...OBSERVED,
        origins: [
          {
            origin: "https://example.com",
            localStorage: [{ name: "token", value: "abc" }],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      browserPrimaryProfileObservedSchema.safeParse({
        domain: "example.com",
        storageState: { cookies: [], origins: [] },
      }).success,
    ).toBe(false);
  });

  it("parses a forget-ledger digest without stripping it", () => {
    const parsed = browserSessionsClientFrameSchema.safeParse(LEDGER);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(parsed.data).toEqual(LEDGER);
  });

  it("takes a ledger that has never seen a forget-all, but requires the field", () => {
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...LEDGER,
        forgetAllAt: null,
        domains: [],
      }).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse({
        kind: "primaryProfileForgetLedger",
        hasBinaryPayload: false,
        domains: LEDGER.domains,
      }).success,
    ).toBe(false);
  });

  it("requires the revision the ack echoes back", () => {
    const { revision: _revision, ...withoutRevision } = LEDGER;
    expect(
      browserSessionsClientFrameSchema.safeParse(withoutRevision).success,
    ).toBe(false);
    const ack = {
      kind: "primaryProfileForgetLedgerAck",
      hasBinaryPayload: false,
      revision: LEDGER.revision,
    };
    expect(browserSessionsServerFrameSchema.safeParse(ack).success).toBe(true);
    expect(browserSessionsV20.serverFrameSchema.safeParse(ack).success).toBe(
      true,
    );
    expect(
      browserSessionsServerFrameSchema.safeParse({
        kind: "primaryProfileForgetLedgerAck",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
  });

  it("is strict about ledger entries", () => {
    expect(
      browserSessionsClientFrameSchema.safeParse({
        ...LEDGER,
        domains: [{ domain: "example.com", forgottenAt: 1, cookies: ["sid"] }],
      }).success,
    ).toBe(false);
    expect(
      browserForgetLedgerDomainSchema.safeParse({
        domain: "example.com",
        forgottenAt: 1,
      }).success,
    ).toBe(true);
  });

  it("publishes bounds both ends validate against", () => {
    expect(BROWSER_PRIMARY_PROFILE_OBSERVED_MAX_COOKIES).toBeGreaterThan(180);
    expect(BROWSER_FORGET_LEDGER_MAX_DOMAINS).toBeGreaterThan(0);
  });
});

/**
 * The two frame-kind sets are exported so main's dispatch, the direct
 * session's drop and the IPC send-gate can test MEMBERSHIP instead of each
 * keeping its own copy of the list. That only holds while the sets name kinds
 * the unions actually declare, which is what these check.
 */
describe("browser.sessions@2.0 frame-kind sets", () => {
  it("names jar server frames the union declares, and only those", () => {
    for (const kind of BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS) {
      expect(
        browserSessionsServerFrameSchema.options.some(
          (option) => option.shape.kind.value === kind,
        ),
      ).toBe(true);
    }
  });

  it("answers the predicate on both sides of that set", () => {
    expect(
      isBrowserSessionsJarServerFrame({
        kind: "primaryProfileCaptureAck",
        hasBinaryPayload: false,
        requestId: "request-1",
      }),
    ).toBe(true);
    // A UX kind is on the other side of the same predicate - the projection
    // that carries it to a renderer is only safe because this answers false.
    expect(
      isBrowserSessionsJarServerFrame({
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions: [],
      }),
    ).toBe(false);
  });

  it("names UX client frames the union declares, and only those", () => {
    for (const kind of BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS) {
      expect(
        browserSessionsClientFrameSchema.options.some(
          (option) => option.shape.kind.value === kind,
        ),
      ).toBe(true);
    }
    // The two a renderer may never mint: they shred the account's slice on
    // every connected host, so main produces them behind its own confirmation.
    const uxKinds: ReadonlySet<string> = new Set(
      BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS,
    );
    expect(uxKinds.has("forgetLogins")).toBe(false);
    expect(uxKinds.has("clearSite")).toBe(false);
  });
});

describe("browser.sessions@2.2 on-demand frames", () => {
  const onDemandReady = {
    kind: "electronTabLifecycleReadyOnDemand",
    hasBinaryPayload: false,
    coLocatedHostId: "host-1",
    desktopWindowId: "window-1",
  };

  it("accepts the on-demand readiness frame on 2.2 only", () => {
    expect(
      browserSessionsV22.clientFrameSchema.safeParse(onDemandReady).success,
    ).toBe(true);
    expect(
      browserSessionsV21.clientFrameSchema.safeParse(onDemandReady).success,
    ).toBe(false);
    expect(
      browserSessionsV20.clientFrameSchema.safeParse(onDemandReady).success,
    ).toBe(false);
    // The exported live schema is the newest line's.
    expect(
      browserSessionsClientFrameSchema.safeParse(onDemandReady).success,
    ).toBe(true);
  });

  it("accepts requestSnapshot on 2.2 only, as a bare text frame", () => {
    const requestSnapshot = {
      kind: "requestSnapshot",
      hasBinaryPayload: false,
    };
    expect(
      browserSessionsV22.clientFrameSchema.safeParse(requestSnapshot).success,
    ).toBe(true);
    expect(
      browserSessionsClientFrameSchema.safeParse(requestSnapshot).success,
    ).toBe(true);
    expect(
      browserSessionsV21.clientFrameSchema.safeParse(requestSnapshot).success,
    ).toBe(false);
    expect(
      browserSessionsV20.clientFrameSchema.safeParse(requestSnapshot).success,
    ).toBe(false);
    // It asks the host to republish its inventory; it names nothing itself.
    expect(
      browserSessionsV22.clientFrameSchema.safeParse({
        ...requestSnapshot,
        requestId: "request-1",
      }).success,
    ).toBe(false);
  });

  it("requires a real host id and window id, and refuses extra fields", () => {
    for (const malformed of [
      { ...onDemandReady, coLocatedHostId: null },
      { ...onDemandReady, desktopWindowId: null },
      {
        kind: onDemandReady.kind,
        hasBinaryPayload: false,
        coLocatedHostId: "host-1",
      },
      { ...onDemandReady, extra: true },
    ]) {
      expect(
        browserSessionsV22.clientFrameSchema.safeParse(malformed).success,
      ).toBe(false);
    }
  });

  it("keeps the existing readiness frame accepted on every line", () => {
    const ready = {
      kind: "electronTabLifecycleReady",
      hasBinaryPayload: false,
      coLocatedHostId: "host-1",
    };
    for (const contract of [
      browserSessionsV20,
      browserSessionsV21,
      browserSessionsV22,
    ]) {
      expect(contract.clientFrameSchema.safeParse(ready).success).toBe(true);
    }
  });

  it("adds exactly the two demand kinds to 2.2 and leaves the 2.0 and 2.1 client frame sets unchanged", () => {
    const kindsOf = (
      options: ReadonlyArray<{
        readonly shape: { readonly kind: { readonly value: string } };
      }>,
    ) => options.map((option) => option.shape.kind.value).sort();
    const v20 = kindsOf(browserSessionsV20.clientFrameSchema.options);
    const v21 = kindsOf(browserSessionsV21.clientFrameSchema.options);
    const v22 = kindsOf(browserSessionsV22.clientFrameSchema.options);

    for (const kind of [
      "electronTabLifecycleReadyOnDemand",
      "requestSnapshot",
    ]) {
      expect(v21).not.toContain(kind);
      expect(v20).not.toContain(kind);
    }
    expect(v22).toEqual(
      [...v21, "electronTabLifecycleReadyOnDemand", "requestSnapshot"].sort(),
    );
  });

  it("shares the open request and server frames with 2.1", () => {
    expect(browserSessionsV22.openRequestSchema).toBe(
      browserSessionsV21.openRequestSchema,
    );
    expect(browserSessionsV22.serverFrameSchema).toBe(
      browserSessionsV21.serverFrameSchema,
    );
  });
});

describe("host.browserPreparation.subscribe@1.0", () => {
  const serverFrames = [
    {
      kind: "prepare",
      hasBinaryPayload: false,
      requestId: "request-1",
      epicId: "epic-1",
    },
    { kind: "release", hasBinaryPayload: false, requestId: "request-1" },
    { kind: "pong", hasBinaryPayload: false },
  ];
  const clientFrames = [
    {
      kind: "prepared",
      hasBinaryPayload: false,
      requestId: "request-1",
      windowId: "window-1",
    },
    { kind: "refused", hasBinaryPayload: false, requestId: "request-1" },
    { kind: "ping", hasBinaryPayload: false },
  ];

  it("is the 1.0 line of the host.browserPreparation.subscribe method, outside the frozen browser.* namespace", () => {
    expect(browserDesktopControlV10.method).toBe(
      "host.browserPreparation.subscribe",
    );
    expect(browserDesktopControlV10.method.startsWith("browser.")).toBe(false);
    expect(browserDesktopControlV10.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
  });

  it("accepts exactly the prepare/release/pong server frames and the prepared/refused/ping client frames", () => {
    for (const frame of serverFrames) {
      expect(
        browserDesktopControlServerFrameSchema.safeParse(frame).success,
      ).toBe(true);
      expect(
        browserDesktopControlClientFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
    for (const frame of clientFrames) {
      expect(
        browserDesktopControlClientFrameSchema.safeParse(frame).success,
      ).toBe(true);
      expect(
        browserDesktopControlServerFrameSchema.safeParse(frame).success,
      ).toBe(false);
    }
  });

  it("carries no cookie or secret material: every variant and the open request are strict", () => {
    for (const frame of serverFrames) {
      expect(
        browserDesktopControlServerFrameSchema.safeParse({
          ...frame,
          cookies: [],
        }).success,
      ).toBe(false);
    }
    for (const frame of clientFrames) {
      expect(
        browserDesktopControlClientFrameSchema.safeParse({
          ...frame,
          storageState: {},
        }).success,
      ).toBe(false);
    }
    expect(browserDesktopControlOpenSchema.safeParse({}).success).toBe(true);
    expect(
      browserDesktopControlOpenSchema.safeParse({ token: "secret" }).success,
    ).toBe(false);
  });

  it("requires the correlating fields", () => {
    expect(
      browserDesktopControlServerFrameSchema.safeParse({
        kind: "prepare",
        hasBinaryPayload: false,
        requestId: "request-1",
      }).success,
    ).toBe(false);
    expect(
      browserDesktopControlServerFrameSchema.safeParse({
        kind: "release",
        hasBinaryPayload: false,
        requestId: "",
      }).success,
    ).toBe(false);
    expect(
      browserDesktopControlClientFrameSchema.safeParse({
        kind: "prepared",
        hasBinaryPayload: false,
        requestId: "request-1",
      }).success,
    ).toBe(false);
  });
});

describe("browser viewport contracts", () => {
  it("accepts integer edges from the tiny floor through a valid 4K viewport", () => {
    expect(
      browserViewportSizeSchema.safeParse({ width: 64, height: 64 }).success,
    ).toBe(true);
    expect(
      browserViewportSizeSchema.safeParse({ width: 3_840, height: 2_160 })
        .success,
    ).toBe(true);
    expect(
      browserViewportSizeSchema.safeParse({ width: 8_192, height: 2_048 })
        .success,
    ).toBe(true);
    expect(BROWSER_VIEWPORT_MIN_EDGE).toBe(64);
    expect(BROWSER_VIEWPORT_MAX_EDGE).toBe(8_192);
    expect(BROWSER_VIEWPORT_MAX_PIXELS).toBe(16_777_216);
  });

  it("rejects fractional, out-of-range, and over-area viewport sizes", () => {
    for (const size of [
      { width: 63, height: 64 },
      { width: 64, height: 8_193 },
      { width: 64.5, height: 64 },
      { width: 8_192, height: 2_049 },
    ]) {
      expect(browserViewportSizeSchema.safeParse(size).success).toBe(false);
    }
  });

  it("keeps fit and fixed intent discriminated", () => {
    expect(browserViewportIntentSchema.safeParse({ mode: "fit" }).success).toBe(
      true,
    );
    expect(
      browserViewportIntentSchema.safeParse({
        mode: "fixed",
        width: 3_840,
        height: 2_160,
      }).success,
    ).toBe(true);
    expect(
      browserViewportIntentSchema.safeParse({
        mode: "fixed",
        width: 64.5,
        height: 64,
      }).success,
    ).toBe(false);
  });
});

describe("browser stream 2.1 viewport additions", () => {
  const viewportState = {
    kind: "viewportState",
    hasBinaryPayload: false,
    sessionId: "session-1",
    tabId: "tab-1",
    intent: { mode: "fixed", width: 3_840, height: 2_160 },
    applied: { width: 3_840, height: 2_160, dpr: 2 },
    revision: 4,
    source: "user",
    fitOwnerId: null,
  };
  const electronViewportRequest = {
    kind: "electronViewportRequest",
    hasBinaryPayload: false,
    requestId: "request-1",
    sessionId: "session-1",
    tabId: "tab-1",
    registrationId: "registration-1",
    revision: 4,
    intent: { mode: "fit" },
    geometry: { width: 1_280, height: 720, dpr: 1 },
  };

  it("adds sessions frames on 2.1 while 2.0 rejects them", () => {
    expect(
      browserSessionsV21.serverFrameSchema.safeParse(viewportState).success,
    ).toBe(true);
    expect(
      browserSessionsV20.serverFrameSchema.safeParse(viewportState).success,
    ).toBe(false);
    expect(
      browserSessionsV21.serverFrameSchema.safeParse(electronViewportRequest)
        .success,
    ).toBe(true);
    expect(
      browserSessionsV20.serverFrameSchema.safeParse(electronViewportRequest)
        .success,
    ).toBe(false);
    expect(
      isBrowserSessionsJarServerFrame(
        browserSessionsV21.serverFrameSchema.parse(electronViewportRequest),
      ),
    ).toBe(true);
    expect(
      new Set<string>(BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS).has(
        "electronViewportRequest",
      ),
    ).toBe(true);
    expect(
      new Set<string>(BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS).has(
        "electronViewportRequest",
      ),
    ).toBe(false);
  });

  it("adds client viewport frames without changing the 2.0 line", () => {
    const setViewport = {
      kind: "setViewport",
      hasBinaryPayload: false,
      requestId: "request-2",
      sessionId: "session-1",
      tabId: "tab-1",
      intent: { mode: "fixed", width: 1_280, height: 720 },
    };
    expect(
      browserSessionsV21.clientFrameSchema.safeParse(setViewport).success,
    ).toBe(true);
    expect(
      browserSessionsV20.clientFrameSchema.safeParse(setViewport).success,
    ).toBe(false);
  });

  it("keeps the 2.0 screencast shape and gates logicalViewport to 2.1", () => {
    const oldFrame = {
      kind: "viewportEpoch",
      hasBinaryPayload: false,
      epoch: 4,
    };
    expect(
      browserScreencastV20.serverFrameSchema.safeParse(oldFrame).success,
    ).toBe(true);
    expect(
      browserScreencastV20.serverFrameSchema.safeParse({
        ...oldFrame,
        logicalViewport: { width: 1_280, height: 720, dpr: 1 },
      }).success,
    ).toBe(false);
    expect(
      browserScreencastV21.serverFrameSchema.safeParse({
        ...oldFrame,
        logicalViewport: { width: 1_280, height: 720, dpr: 1 },
      }).success,
    ).toBe(true);
  });
});
