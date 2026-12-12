import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS,
  BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V25_CLIENT_FRAME_KINDS,
  BROWSER_SESSIONS_V25_SERVER_FRAME_KINDS,
  browserScreencastV25,
  browserSessionInfoV24Schema,
  browserSessionsClientFrameSchema,
  browserSessionsClientFrameV22Schema,
  browserSessionsClientFrameV23Schema,
  browserSessionsClientFrameV24Schema,
  browserSessionsClientFrameV25Schema,
  browserSessionsServerFrameSchema,
  browserSessionsServerFrameV21Schema,
  browserSessionsServerFrameV23Schema,
  browserSessionsServerFrameV24Schema,
  browserSessionsServerFrameV25Schema,
  browserSessionsV25,
  browserSessionsV28,
  browserTabInfoV24Schema,
  projectBrowserSessionsClientFrameToV22,
  projectBrowserSessionsClientFrameToV23,
  projectBrowserSessionsClientFrameToV24,
  projectBrowserSessionsServerFrameToV22,
  projectBrowserSessionsServerFrameToV23,
  projectBrowserSessionsServerFrameToV24,
  type BrowserSessionInfo,
  type BrowserSessionsServerFrame,
} from "@traycer/protocol/host/browser/contracts";

const SAMPLE_TAB = {
  tabId: "browser-tab-1",
  url: "https://example.com/",
  originTier: "external" as const,
  status: "ready" as const,
  title: "Example",
  viewed: true,
  drivenBy: [],
  boundWindowId: "win-1",
  nativePlacement: {
    locality: "remote" as const,
    deviceLabel: "Work MacBook",
  },
  agentDriven: false,
};

const SAMPLE_SESSION: BrowserSessionInfo = {
  openedBy: "user",
  sessionId: "browser-session-1",
  scope: { kind: "epic", epicId: "epic-1" },
  hostId: "host-1",
  profile: "primary",
  lastActivityAt: 1_700_000_000_000,
  runtime: { kind: "electron", revision: 2 },
  tabs: [SAMPLE_TAB],
};
const SAMPLE_SESSION_V25 = {
  ...SAMPLE_SESSION,
  tabs: SAMPLE_SESSION.tabs.map(({ agentDriven: _agentDriven, ...tab }) => tab),
};

const v25ServerFrames = [
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-ok",
    result: {
      ok: true,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      runtimeKind: "headless",
      alreadyReachable: false,
    },
  },
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-already",
    result: {
      ok: true,
      sessionId: "browser-session-1",
      tabId: "browser-tab-1",
      runtimeKind: "electron",
      alreadyReachable: true,
    },
  },
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-not-owner",
    result: { ok: false, reason: "not_owner" },
  },
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-not-found",
    result: { ok: false, reason: "tab_not_found" },
  },
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-busy",
    result: { ok: false, reason: "agent_busy_timeout" },
  },
  {
    kind: "reopenTabHereResult",
    hasBinaryPayload: false,
    requestId: "req-no-runtime",
    result: { ok: false, reason: "no_runtime" },
  },
] as const;

const v25ClientFrames = [
  {
    kind: "reopenTabHere",
    hasBinaryPayload: false,
    requestId: "req-headless",
    sessionId: "browser-session-1",
    tabId: "browser-tab-1",
    targetWindowId: null,
  },
  {
    kind: "reopenTabHere",
    hasBinaryPayload: false,
    requestId: "req-window",
    sessionId: "browser-session-1",
    tabId: "browser-tab-1",
    targetWindowId: "win-2",
  },
] as const;

describe("browser.sessions@2.5 and browser.screencast@2.5 contract", () => {
  it("registers 2.5 contracts while browser.sessions has advanced to 2.9", () => {
    expect(hostStreamRpcRegistry["browser.sessions"][2].latestMinor).toBe(9);
    expect(
      hostStreamRpcRegistry["browser.sessions"][2].versions[8].contract,
    ).toBe(browserSessionsV28);
    expect(
      hostStreamRpcRegistry["browser.sessions"][2].versions[5].contract,
    ).toBe(browserSessionsV25);
    expect(hostStreamRpcRegistry["browser.screencast"][2].latestMinor).toBe(6);
    expect(
      hostStreamRpcRegistry["browser.screencast"][2].versions[5].contract,
    ).toBe(browserScreencastV25);
    expect(browserSessionsV25.serverFrameSchema).toBe(
      browserSessionsServerFrameV25Schema,
    );
    expect(browserSessionsV25.clientFrameSchema).toBe(
      browserSessionsClientFrameV25Schema,
    );
  });

  it("round-trips every 2.5 frame kind and tab field through browserSessionsV25", () => {
    expect([...BROWSER_SESSIONS_V25_SERVER_FRAME_KINDS]).toEqual([
      "reopenTabHereResult",
    ]);
    expect([...BROWSER_SESSIONS_V25_CLIENT_FRAME_KINDS]).toEqual([
      "reopenTabHere",
    ]);
    for (const frame of v25ServerFrames) {
      expect(browserSessionsV25.serverFrameSchema.parse(frame)).toEqual(frame);
    }
    for (const frame of v25ClientFrames) {
      expect(browserSessionsV25.clientFrameSchema.parse(frame)).toEqual(frame);
    }
    const updated = browserSessionsV25.serverFrameSchema.parse({
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: SAMPLE_SESSION_V25,
    });
    expect(updated).toEqual({
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: SAMPLE_SESSION_V25,
    });
    expect(BROWSER_SESSIONS_UX_CLIENT_FRAME_KINDS).toContain("reopenTabHere");
    expect(BROWSER_SESSIONS_JAR_SERVER_FRAME_KINDS).not.toContain(
      "reopenTabHereResult",
    );
  });

  it("rejects 2.5 frames and 2.5 tab fields in frozen 2.4/2.3/2.2/2.1 schemas and strips them on projection", () => {
    for (const frame of v25ServerFrames) {
      expect(browserSessionsServerFrameV24Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsServerFrameV23Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsServerFrameV21Schema.safeParse(frame).success).toBe(
        false,
      );
      const parsed = browserSessionsServerFrameSchema.parse(frame);
      expect(projectBrowserSessionsServerFrameToV24(parsed)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsServerFrameToV22(parsed)).toBeNull();
    }

    for (const frame of v25ClientFrames) {
      expect(browserSessionsClientFrameV24Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV23Schema.safeParse(frame).success).toBe(
        false,
      );
      expect(browserSessionsClientFrameV22Schema.safeParse(frame).success).toBe(
        false,
      );
      const parsed = browserSessionsClientFrameSchema.parse(frame);
      expect(projectBrowserSessionsClientFrameToV24(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV23(parsed)).toBeNull();
      expect(projectBrowserSessionsClientFrameToV22(parsed)).toBeNull();
    }

    expect(browserTabInfoV24Schema.safeParse(SAMPLE_TAB).success).toBe(false);
    expect(browserSessionInfoV24Schema.safeParse(SAMPLE_SESSION).success).toBe(
      false,
    );

    const carrierFrames: readonly BrowserSessionsServerFrame[] = [
      {
        kind: "snapshot",
        hasBinaryPayload: false,
        sessions: [SAMPLE_SESSION],
      },
      {
        kind: "sessionCreated",
        hasBinaryPayload: false,
        session: SAMPLE_SESSION,
      },
      {
        kind: "sessionUpdated",
        hasBinaryPayload: false,
        session: SAMPLE_SESSION,
      },
    ];

    for (const frame of carrierFrames) {
      expect(browserSessionsServerFrameV24Schema.safeParse(frame).success).toBe(
        false,
      );
      const v24 = projectBrowserSessionsServerFrameToV24(frame);
      const v23 = projectBrowserSessionsServerFrameToV23(frame);
      const v22 = projectBrowserSessionsServerFrameToV22(frame);
      expect(v24).not.toBeNull();
      expect(v23).not.toBeNull();
      expect(v22).not.toBeNull();
      expect(browserSessionsServerFrameV24Schema.parse(v24)).toEqual(v24);
      expect(browserSessionsServerFrameV23Schema.parse(v23)).toEqual(v23);
      expect(browserSessionsServerFrameV21Schema.parse(v22)).toEqual(v22);

      for (const projected of [v24, v23, v22]) {
        if (projected === null) throw new Error("expected projected frame");
        const sessions =
          projected.kind === "snapshot"
            ? projected.sessions
            : projected.kind === "sessionCreated" ||
                projected.kind === "sessionUpdated"
              ? [projected.session]
              : [];
        for (const tab of sessions.flatMap((s) => s.tabs)) {
          expect("nativePlacement" in tab).toBe(false);
        }
      }
    }
  });

  it("reads a 2.5 session nothing recorded an opener for as an agent's, and keeps openedBy off the 2.4 projection", () => {
    const { openedBy: _openedBy, ...unrecorded } = SAMPLE_SESSION;
    const parsed = browserSessionsV25.serverFrameSchema.parse({
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: {
        ...unrecorded,
        tabs: unrecorded.tabs.map(
          ({ agentDriven: _agentDriven, ...tab }) => tab,
        ),
      },
    });
    if (parsed.kind !== "sessionUpdated") {
      throw new Error("expected sessionUpdated");
    }
    expect(parsed.session.openedBy).toBe("agent");

    const v24 = projectBrowserSessionsServerFrameToV24({
      kind: "sessionUpdated",
      hasBinaryPayload: false,
      session: SAMPLE_SESSION,
    });
    if (v24 === null || v24.kind !== "sessionUpdated") {
      throw new Error("expected sessionUpdated");
    }
    expect(v24.session).not.toHaveProperty("openedBy");
  });
});
