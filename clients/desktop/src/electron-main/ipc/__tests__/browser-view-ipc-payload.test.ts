import { describe, expect, it } from "vitest";
import {
  browserViewIpcPayload,
  parseReservedChords,
} from "../browser-view-ipc-payload";

describe("parseReservedChords", () => {
  it("keeps the rows it understands when one is from a newer renderer", () => {
    const parsed = parseReservedChords({
      chords: [
        { token: "mod+w", command: "closeTab" },
        { token: "mod+f12", command: "teleport" },
        { token: "mod+k", command: null },
      ],
    });
    expect(parsed).toEqual([
      { token: "mod+w", command: "closeTab" },
      { token: "mod+k", command: null },
    ]);
  });

  it("yields an empty policy for a payload that is not a chord list", () => {
    expect(parseReservedChords({ chords: "mod+w" })).toEqual([]);
    expect(parseReservedChords(null)).toEqual([]);
  });
});

/**
 * `includeDeviceBound` is required, not optional: a renderer built against an
 * older protocol that omits it must be treated as malformed - the run handler
 * answers a blocked result rather than silently defaulting the opt-in either
 * way.
 */
describe("browserViewIpcPayload.loginImportRun", () => {
  it("accepts a well-formed request with includeDeviceBound present", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "scan-1",
      domains: ["example.com"],
      includeDeviceBound: true,
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects a payload missing includeDeviceBound", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "scan-1",
      domains: ["example.com"],
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects includeDeviceBound of the wrong type", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "scan-1",
      domains: ["example.com"],
      includeDeviceBound: "true",
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects an unknown extra key", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "scan-1",
      domains: ["example.com"],
      includeDeviceBound: true,
      extra: true,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a sourceId longer than 128 characters", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "x".repeat(129),
      scanId: "scan-1",
      domains: ["example.com"],
      includeDeviceBound: true,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a domain entry longer than 253 characters", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "scan-1",
      domains: ["a".repeat(254)],
      includeDeviceBound: true,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a payload missing scanId", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      domains: ["example.com"],
      includeDeviceBound: true,
    });
    expect(parsed.success).toBe(false);
  });

  it("rejects a scanId longer than 128 characters", () => {
    const parsed = browserViewIpcPayload.loginImportRun.safeParse({
      sourceId: "opaque-id-1",
      scanId: "x".repeat(129),
      domains: ["example.com"],
      includeDeviceBound: true,
    });
    expect(parsed.success).toBe(false);
  });
});

describe("browserViewIpcPayload.loginImportScan", () => {
  it("accepts a well-formed request", () => {
    const parsed = browserViewIpcPayload.loginImportScan.safeParse({
      sourceId: "opaque-id-1",
    });
    expect(parsed.success).toBe(true);
  });

  it("rejects an unknown extra key", () => {
    const parsed = browserViewIpcPayload.loginImportScan.safeParse({
      sourceId: "opaque-id-1",
      extra: true,
    });
    expect(parsed.success).toBe(false);
  });
});

describe("browserViewIpcPayload.guestDrawHoldApplied", () => {
  const applied = {
    holdId: "hold-1",
    registrationId: "registration-1",
    applied: true,
  };

  it("accepts a well-formed acknowledgement", () => {
    expect(browserViewIpcPayload.guestDrawHoldApplied.parse(applied)).toEqual(
      applied,
    );
  });

  it("rejects an empty hold id, a non-boolean applied and an extra key", () => {
    expect(
      browserViewIpcPayload.guestDrawHoldApplied.safeParse({
        ...applied,
        holdId: "",
      }).success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.guestDrawHoldApplied.safeParse({
        ...applied,
        applied: "yes",
      }).success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.guestDrawHoldApplied.safeParse({
        ...applied,
        extra: 1,
      }).success,
    ).toBe(false);
  });
});

describe("browserViewIpcPayload.guestPressReport", () => {
  const report = {
    button: "left",
    pressedAt: 1_000,
    x: 12.5,
    y: 40,
    registrationId: "registration-1",
  } as const;

  it("accepts a press on a tab and one on the page's own element", () => {
    expect(browserViewIpcPayload.guestPressReport.parse(report)).toEqual(
      report,
    );
    expect(
      browserViewIpcPayload.guestPressReport.parse({
        ...report,
        registrationId: null,
      }),
    ).toEqual({ ...report, registrationId: null });
  });

  it("rejects an empty registration, another button, a point that is not a number, no time and an extra key", () => {
    const refused = [
      { ...report, registrationId: "" },
      { ...report, button: "back" },
      { ...report, x: "12.5" },
      { ...report, pressedAt: undefined },
      { ...report, windowId: "window-2" },
    ];
    expect(
      refused.map(
        (payload) =>
          browserViewIpcPayload.guestPressReport.safeParse(payload).success,
      ),
    ).toEqual([false, false, false, false, false]);
  });
});

describe("browserViewIpcPayload.agentFocusReport", () => {
  it("accepts app focus into a registered tile and rejects a missing or empty registration", () => {
    const report = { kind: "appFocusesTile", registrationId: "registration-1" };
    expect(browserViewIpcPayload.agentFocusReport.parse(report)).toEqual(
      report,
    );
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        kind: "appFocusesTile",
      }).success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        ...report,
        registrationId: "",
      }).success,
    ).toBe(false);
  });

  it("accepts a tile focus report and rejects extra fields", () => {
    const report = {
      kind: "tileTookFocus",
      registrationId: "registration-1",
    };
    expect(browserViewIpcPayload.agentFocusReport.parse(report)).toEqual(
      report,
    );
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        ...report,
        extra: true,
      }).success,
    ).toBe(false);
  });

  it("requires appFocused on a reclaimed report and accepts app focus", () => {
    const reclaimed = {
      kind: "reclaimed",
      reclaimId: "reclaim-1",
      appFocused: true,
    };
    expect(browserViewIpcPayload.agentFocusReport.parse(reclaimed)).toEqual(
      reclaimed,
    );
    expect(
      browserViewIpcPayload.agentFocusReport.parse({
        ...reclaimed,
        appFocused: false,
      }),
    ).toEqual({ ...reclaimed, appFocused: false });
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        kind: "reclaimed",
        reclaimId: "reclaim-1",
      }).success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        ...reclaimed,
        extra: true,
      }).success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        kind: "reclaimed",
        reclaimId: "",
        appFocused: false,
      }).success,
    ).toBe(false);
    const appFocused = { kind: "appFocused", reclaimId: null };
    expect(browserViewIpcPayload.agentFocusReport.parse(appFocused)).toEqual(
      appFocused,
    );
    expect(
      browserViewIpcPayload.agentFocusReport.parse({
        ...appFocused,
        reclaimId: "reclaim-1",
      }),
    ).toEqual({ kind: "appFocused", reclaimId: "reclaim-1" });
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({ kind: "appFocused" })
        .success,
    ).toBe(false);
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        ...appFocused,
        extra: true,
      }).success,
    ).toBe(false);
    const reclaimStarting = { kind: "reclaimStarting", reclaimId: "reclaim-1" };
    expect(
      browserViewIpcPayload.agentFocusReport.parse(reclaimStarting),
    ).toEqual(reclaimStarting);
    expect(
      browserViewIpcPayload.agentFocusReport.safeParse({
        kind: "reclaimStarting",
      }).success,
    ).toBe(false);
  });

  it("keeps a finite bracketOpened guestScale, leaves it absent, and reads a non-finite one as 1", () => {
    const parse = (extra: object): unknown =>
      browserViewIpcPayload.agentFocusReport.parse({
        kind: "bracketOpened",
        bracketId: "b1",
        ...extra,
      });
    expect(parse({ guestScale: 217 / 402 })).toEqual({
      kind: "bracketOpened",
      bracketId: "b1",
      guestScale: 217 / 402,
    });
    expect(parse({})).toEqual({ kind: "bracketOpened", bracketId: "b1" });
    for (const guestScale of [Number.NaN, Infinity, -Infinity]) {
      expect(parse({ guestScale })).toMatchObject({ guestScale: 1 });
    }
    // The sender treats non-positive values as unit scale.
    expect(parse({ guestScale: 0 })).toMatchObject({ guestScale: 0 });
    expect(parse({ guestScale: -0.5 })).toMatchObject({ guestScale: -0.5 });
  });
});

describe("browserViewIpcPayload.annotationTargetChatLabel", () => {
  const tile = {
    viewTabId: "view-1",
    paneId: "pane-1",
    tileInstanceId: "tile-1",
    pageSessionId: "page-1",
  };
  const bot = {
    kind: "bot",
    chatId: "bot-1",
    label: "Alpha",
    lastUsed: false,
    mascot: {
      viewBox: "0 0 16 16",
      layers: [{ fill: "#4a6fe3", path: "M0 0h4v4H0z" }],
    },
  };
  const thread = {
    kind: "thread",
    chatId: "thread-1",
    label: "Alpha thread",
    lastUsed: true,
  };

  it("keeps a bot with its mascot and a thread as they were sent", () => {
    const sent = { ...tile, targets: [bot, thread], defaultChatId: "bot-1" };

    expect(browserViewIpcPayload.annotationTargetChatLabel.parse(sent)).toEqual(
      sent,
    );
  });

  it("rejects a bot sent without its mascot", () => {
    const { mascot: _mascot, ...botWithoutMascot } = bot;

    const parsed = browserViewIpcPayload.annotationTargetChatLabel.safeParse({
      ...tile,
      targets: [botWithoutMascot],
      defaultChatId: "bot-1",
    });

    expect(parsed.success).toBe(false);
  });

  it("rejects a target that is neither a bot nor a thread", () => {
    const parsed = browserViewIpcPayload.annotationTargetChatLabel.safeParse({
      ...tile,
      targets: [{ chatId: "chat-1", label: "Plan", lastUsed: false }],
      defaultChatId: "chat-1",
    });

    expect(parsed.success).toBe(false);
  });
});
