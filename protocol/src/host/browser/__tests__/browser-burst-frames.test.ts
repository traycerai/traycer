import { describe, expect, it } from "vitest";
import {
  browserScreencastOpenRequestSchema,
  browserScreencastV20,
  browserScreencastV21,
  browserScreencastV22,
  browserScreencastV23,
  browserScreencastV24,
  browserScreencastV25,
  browserScreencastV26,
  browserScreencastV27,
  browserScreencastV28,
  browserScreencastV29,
  browserScreencastV210,
  browserScreencastV211,
  browserScreencastV212,
  browserScreencastV213,
  browserScreencastV214,
  browserScreencastV217,
  BROWSER_SCREENCAST_NUMBERED_KEYS_MINOR,
  BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
  browserSessionsServerFrameSchema,
  browserSessionsV20,
  browserSessionsV21,
  browserSessionsV22,
  browserSessionsV23,
  browserSessionsV24,
  browserSessionsV25,
  browserSessionsV26,
  browserSessionsV27,
  browserSessionsV28,
} from "@traycer/protocol/host/browser/contracts";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";

const BURST_STARTED = {
  kind: "burstStarted",
  hasBinaryPayload: false,
  sessionId: "session-1",
  tabId: "tab-1",
  burstId: "burst-1",
  chatId: "chat-1",
} as const;

const BURST_ENDED = {
  kind: "burstEnded",
  hasBinaryPayload: false,
  sessionId: "session-1",
  tabId: "tab-1",
  burstId: "burst-1",
  outcome: "finished",
} as const;

const CAPTION = {
  kind: "caption",
  hasBinaryPayload: false,
  sessionId: "session-1",
  tabId: "tab-1",
  burstId: "burst-1",
  cellTitle: "Filling checkout form",
} as const;

describe("browser.sessions@2.1 burst and caption frames", () => {
  it("parses burstStarted, burstEnded, and caption on the live schema", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse(BURST_STARTED).success,
    ).toBe(true);
    expect(
      browserSessionsV20.serverFrameSchema.safeParse(BURST_STARTED).success,
    ).toBe(true);
    expect(
      browserSessionsServerFrameSchema.safeParse(BURST_ENDED).success,
    ).toBe(true);
    expect(browserSessionsServerFrameSchema.safeParse(CAPTION).success).toBe(
      true,
    );
  });

  it("accepts every burstEnded outcome", () => {
    for (const outcome of [
      "finished",
      "closed",
      "crashed",
      "suspended",
    ] as const) {
      expect(
        browserSessionsServerFrameSchema.safeParse({
          ...BURST_ENDED,
          outcome,
        }).success,
      ).toBe(true);
    }
  });

  it("rejects an unknown burstEnded outcome", () => {
    expect(
      browserSessionsServerFrameSchema.safeParse({
        ...BURST_ENDED,
        outcome: "idle",
      }).success,
    ).toBe(false);
  });

  it("advertises screencast 2.17 and sessions 2.16 while keeping earlier contracts", () => {
    const sessions = hostStreamRpcRegistry["browser.sessions"][2];
    const screencast = hostStreamRpcRegistry["browser.screencast"][2];
    expect(sessions.latestMinor).toBe(16);
    expect(sessions.versions[0]?.contract).toBe(browserSessionsV20);
    expect(sessions.versions[1]?.contract).toBe(browserSessionsV21);
    expect(sessions.versions[2]?.contract).toBe(browserSessionsV22);
    expect(sessions.versions[3]?.contract).toBe(browserSessionsV23);
    expect(sessions.versions[4]?.contract).toBe(browserSessionsV24);
    expect(sessions.versions[5]?.contract).toBe(browserSessionsV25);
    expect(sessions.versions[6]?.contract).toBe(browserSessionsV26);
    expect(sessions.versions[7]?.contract).toBe(browserSessionsV27);
    expect(sessions.versions[8]?.contract).toBe(browserSessionsV28);
    expect(screencast.latestMinor).toBe(
      BROWSER_SCREENCAST_TYPING_REFUSAL_MINOR,
    );
    expect(screencast.versions[0]?.contract).toBe(browserScreencastV20);
    expect(screencast.versions[1]?.contract).toBe(browserScreencastV21);
    expect(screencast.versions[2]?.contract).toBe(browserScreencastV22);
    expect(screencast.versions[3]?.contract).toBe(browserScreencastV23);
    expect(screencast.versions[4]?.contract).toBe(browserScreencastV24);
    expect(screencast.versions[5]?.contract).toBe(browserScreencastV25);
    expect(screencast.versions[6]?.contract).toBe(browserScreencastV26);
    expect(screencast.versions[7]?.contract).toBe(browserScreencastV27);
    expect(screencast.versions[8]?.contract).toBe(browserScreencastV28);
    expect(screencast.versions[9]?.contract).toBe(browserScreencastV29);
    expect(screencast.versions[10]?.contract).toBe(browserScreencastV210);
    expect(screencast.versions[11]?.contract).toBe(browserScreencastV211);
    expect(screencast.versions[12]?.contract).toBe(browserScreencastV212);
    expect(screencast.versions[13]?.contract).toBe(browserScreencastV213);
    expect(screencast.versions[14]?.contract).toBe(browserScreencastV214);
    expect(screencast.versions[17]?.contract).toBe(browserScreencastV217);
  });
});

describe("screencast 2.2 typed input", () => {
  it("allows a presented frame on a press and keeps it off an owed release", () => {
    const schema = browserScreencastV22.clientFrameSchema;
    const keyboard = {
      kind: "keyboard",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 0,
      code: "KeyA",
      key: "a",
      modifiers: 0,
      autoRepeat: false,
    };
    expect(
      schema.safeParse({ ...keyboard, type: "rawKeyDown", castSequence: 7 })
        .success,
    ).toBe(true);
    expect(schema.safeParse({ ...keyboard, type: "keyUp" }).success).toBe(true);
    expect(
      schema.safeParse({ ...keyboard, type: "keyUp", castSequence: 7 }).success,
    ).toBe(false);
  });
});

describe("browser.screencast@2.0 viewer role", () => {
  const baseOpen = {
    scope: { kind: "epic" as const, epicId: "epic-1" },
    sessionId: "session-1",
    tabId: "tab-1",
    maxWidth: 1280,
    maxHeight: 720,
    quality: 80,
    format: "jpeg" as const,
    handoffToken: null,
    viewerId: null,
  };

  it("requires the caller to name its viewer role", () => {
    expect(browserScreencastOpenRequestSchema.safeParse(baseOpen).success).toBe(
      false,
    );
  });

  it("accepts an explicit pip role", () => {
    const parsed = browserScreencastOpenRequestSchema.parse({
      ...baseOpen,
      role: "pip",
    });
    expect(parsed.role).toBe("pip");
  });

  it("rejects an unknown role", () => {
    expect(
      browserScreencastOpenRequestSchema.safeParse({
        ...baseOpen,
        role: "overlay",
      }).success,
    ).toBe(false);
  });
});
