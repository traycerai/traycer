import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import { botSessionActivitySchema } from "@traycer/protocol/host/bot/schemas";

const FAILED = {
  state: "failed",
  startedAt: null,
  step: null,
  requestId: "req-1",
} as const;

const REASON = {
  summary: "Your Grok CLI version (1.0.5) is outdated.",
  code: null,
  harnessId: "grok",
  action: "none",
} as const;

describe("bot.subscribe@1.1 activity reason", () => {
  const subscribeLine = hostStreamRpcRegistry["bot.subscribe"][1];
  const latestSubscribe =
    subscribeLine.versions[subscribeLine.latestMinor].contract;
  const frozenSubscribe = subscribeLine.versions[0].contract;

  it("reads an entry without a reason, as a host that predates it sends, as none", () => {
    expect(botSessionActivitySchema.parse(FAILED)).toEqual({
      ...FAILED,
      reason: null,
    });
  });

  it("keeps a reason and refuses an action it does not know", () => {
    expect(
      botSessionActivitySchema.parse({ ...FAILED, reason: REASON }).reason,
    ).toEqual(REASON);
    // A reason with no code, as a host before it sends, reads as none.
    expect(
      botSessionActivitySchema.parse({
        ...FAILED,
        reason: { summary: REASON.summary, harnessId: "grok", action: "none" },
      }).reason,
    ).toEqual(REASON);
    expect(
      botSessionActivitySchema.safeParse({
        ...FAILED,
        reason: { ...REASON, action: "open-settings" },
      }).success,
    ).toBe(false);
  });

  it("strips the reason from a 1.0 subscriber's activity frame", () => {
    const frame = {
      kind: "activity",
      target: { kind: "trunk" },
      entry: { ...FAILED, reason: REASON },
      hasBinaryPayload: false,
    };
    expect(frozenSubscribe.serverFrameSchema.parse(frame)).toEqual({
      ...frame,
      entry: FAILED,
    });
    expect(latestSubscribe.serverFrameSchema.parse(frame)).toEqual(frame);
  });
});

describe("bot.subscribe@1.6 update-provider action", () => {
  const subscribeLine = hostStreamRpcRegistry["bot.subscribe"][1];
  const outdated = {
    ...REASON,
    summary: "Grok's command-line tool is out of date.",
    code: "provider_outdated",
    action: "update-provider",
  } as const;
  const frame = (action: "update-provider" | "none") => ({
    kind: "activity",
    target: { kind: "trunk" },
    entry: { ...FAILED, reason: { ...outdated, action } },
    hasBinaryPayload: false,
  });

  it("carries update-provider to a 1.6 subscriber", () => {
    expect(subscribeLine.latestMinor).toBe(6);
    expect(
      subscribeLine.versions[6].contract.serverFrameSchema.parse(
        frame("update-provider"),
      ),
    ).toEqual(frame("update-provider"));
  });

  it("refuses update-provider on every line from 1.1 to 1.5, which read the host's none", () => {
    for (const minor of [1, 2, 3, 4, 5] as const) {
      const schema = subscribeLine.versions[minor].contract.serverFrameSchema;
      expect(schema.safeParse(frame("update-provider")).success).toBe(false);
      expect(schema.parse(frame("none"))).toEqual(frame("none"));
    }
  });
});
