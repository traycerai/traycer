import { describe, expect, it } from "vitest";
import {
  browserScreencastOpenRequestSchema,
  browserScreencastV22,
  browserSessionsServerFrameSchema,
  browserSessionsV20,
} from "@traycer/protocol/host/browser/contracts";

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
