import { describe, expect, it } from "vitest";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  chatSnapshotSchema,
  chatSubscribeV110,
  chatWindowedSnapshotSchema,
  lastFailedAttemptSchema,
  pendingFallbackSchema,
  pendingReturnSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * chat.subscribe@1.10 carries pendingFallback and pendingReturn.
 * Frozen 1.0–1.9 schemas must accept frames containing either field and
 * strip its key. Referencing the live schema would preserve those optional
 * keys. These checks exercise wire schemas, not host projection.
 */

// ─── Shared fixtures ────────────────────────────────────────────────────────

function chatRunSettingsFixture(model: string) {
  return {
    harnessId: "claude" as const,
    model,
    permissionMode: "full_access" as const,
    reasoningEffort: null,
    serviceTier: null,
    agentMode: "regular" as const,
    profileId: null,
  };
}

function liveChatRunSettingsFixture(model: string) {
  return { ...chatRunSettingsFixture(model), ultracode: false };
}

function fallbackImpendingActionFixture() {
  return {
    planId: "plan-1",
    rung: "profile" as const,
    target: chatRunSettingsFixture("claude-opus-5"),
    targetModelFamily: null,
    resumesAt: null,
    pending: null,
  };
}

function pendingFallbackFixture() {
  return {
    traversalId: "traversal-1",
    revision: 3,
    state: "choosing" as const,
    reason: "rate_limited",
    failedTuple: chatRunSettingsFixture("gpt-5"),
    targetTuple: chatRunSettingsFixture("claude-opus-5"),
    // Populate the 1.10 preview so the fixture exercises its nested shape.
    // A stripped parent key alone cannot prove the preview was projected.
    impendingAction: fallbackImpendingActionFixture(),
    deadline: 1_700_000_000_000,
    graceRemainingMs: 5_000,
    attempt: 2,
    maxAttempts: 5,
    queuedItemsMoving: 4,
    siblingSwitching: 1,
  };
}

function pendingFallbackLiveExpected() {
  const pendingFallback = pendingFallbackFixture();
  return {
    ...pendingFallback,
    failedTuple: liveChatRunSettingsFixture("gpt-5"),
    targetTuple: liveChatRunSettingsFixture("claude-opus-5"),
    impendingAction: {
      ...pendingFallback.impendingAction,
      target: liveChatRunSettingsFixture("claude-opus-5"),
    },
  };
}

// Every field on `pendingFallbackFixture()` is asserted present, so a field
// this fixture forgot to populate would silently mark itself "carried"
// without ever having been sent.
function assertFixtureMatchesSchema() {
  expect(Object.keys(pendingFallbackFixture()).sort()).toEqual(
    Object.keys(pendingFallbackSchema.shape).sort(),
  );
}

// The minimal chat record every `chat.subscribe` line's frozen (or live)
// chat schema accepts: every version from `1.0` through the live line
// requires exactly this base set, with everything else defaulted.
function baseChat() {
  return {
    parentId: null,
    id: "chat-1",
    userId: "user-1",
    hostId: "host-1",
    title: "Chat",
    createdAt: 1000,
    updatedAt: 1000,
    isTitleEditedByUser: false,
    messages: [],
  };
}

function baseAux() {
  return {
    access: { role: "owner" as const, ownerUserId: "user-1", canAct: true },
    queue: { status: "idle" as const, items: [] },
    runStatus: "idle" as const,
    activeTurn: null,
    pendingApprovals: [],
    pendingInterviews: [],
    worktreeBinding: null,
    missingWorktreePaths: [],
    pendingFileEditApprovals: [],
  };
}

function baseWindowedSnapshot(): Record<string, unknown> {
  return {
    chat: {
      parentId: null,
      id: "chat-1",
      userId: "user-1",
      hostId: "host-1",
      title: "Chat",
      createdAt: 1000,
      updatedAt: 1000,
      isTitleEditedByUser: false,
    },
    ...baseAux(),
    accumulatedFileChangeCount: 0,
    transcriptEpoch: 0,
    rowCount: 0,
    indexRevision: null,
    tail: { fromOrdinal: 0, messages: [], events: [] },
    derived: {
      latestAssistantUsage: null,
      pinnedTodo: null,
      pinnedTaskTodoItems: [],
      latestForkableAssistantMessageId: null,
      restorableSetupInterruption: null,
      interviewAnswerability: [],
      latestAssistantAuthFailureTurnKey: null,
      setupCardWindows: [],
    },
  };
}

function frame(
  kind: string,
  body: Record<string, unknown>,
): Record<string, unknown> {
  return {
    kind,
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: "chat-1",
    ...body,
  };
}

// ─── Half 1: the live windowed line CARRIES pendingFallback ───────────────

describe("chat.subscribe@1.10 carries a fully-populated pendingFallback", () => {
  it("the fixture covers every pendingFallbackSchema field", () => {
    assertFixtureMatchesSchema();
  });

  it("round-trips pendingFallback intact on a snapshot frame", () => {
    const pendingFallback = pendingFallbackFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("snapshot", {
        snapshot: { ...baseWindowedSnapshot(), pendingFallback },
      }),
    );

    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.snapshot.pendingFallback).toEqual(pendingFallback);
  });

  it("round-trips pendingFallback intact on a turnStateChanged frame", () => {
    const pendingFallback = pendingFallbackFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("turnStateChanged", {
        runStatus: "running",
        activeTurn: null,
        pendingFallback,
      }),
    );

    if (parsed.kind !== "turnStateChanged") {
      throw new Error("expected turnStateChanged");
    }
    expect(parsed.pendingFallback).toEqual(pendingFallback);
  });

  it("chatWindowedSnapshotSchema retains pendingFallback intact", () => {
    const pendingFallback = pendingFallbackFixture();
    const parsed = chatWindowedSnapshotSchema.parse({
      ...baseWindowedSnapshot(),
      pendingFallback,
    });
    expect(parsed.pendingFallback).toEqual(pendingFallbackLiveExpected());
  });

  it("chatSnapshotSchema (the full, non-windowed live snapshot) retains pendingFallback intact", () => {
    const pendingFallback = pendingFallbackFixture();
    const parsed = chatSnapshotSchema.parse({
      chat: baseChat(),
      ...baseAux(),
      accumulatedFileChanges: [],
      pendingFallback,
    });
    expect(parsed.pendingFallback).toEqual(pendingFallbackLiveExpected());
  });
});

// ─── Half 2: every frozen `1.0`-`1.9` line TOLERATES it without gaining it ──

const chatSubscribeLine = hostStreamRpcRegistry["chat.subscribe"][1];

// Minors before 1.10 must tolerate both fields without carrying them.
const RELEASED_MINORS = Object.keys(chatSubscribeLine.versions)
  .map(Number)
  .filter((minor) => minor < 10)
  .sort((a, b) => a - b);

describe("every frozen chat.subscribe line tolerates pendingFallback without gaining it", () => {
  it("covers chat.subscribe@1.0 through @1.9 (nothing added later silently drops out)", () => {
    expect(RELEASED_MINORS).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  for (const minor of RELEASED_MINORS) {
    const version = `1.${minor}`;

    describe(`chat.subscribe@${version}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];

      // `1.8` and `1.9` are the frozen windowed lines - their snapshot has no
      // embedded transcript and carries the bounded-window fields instead of
      // `accumulatedFileChanges`. Every other frozen minor (`1.0`-`1.7`)
      // still embeds the whole chat record.
      const isWindowed = minor >= 8;

      it("parses a snapshot frame carrying pendingFallback, and strips the key", () => {
        const pendingFallback = pendingFallbackFixture();
        const snapshot = isWindowed
          ? { ...baseWindowedSnapshot(), pendingFallback }
          : {
              chat: baseChat(),
              ...baseAux(),
              accumulatedFileChanges: [],
              pendingFallback,
            };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );

        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string; snapshot?: unknown };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");

        expect(
          Object.hasOwn(parsed.snapshot as object, "pendingFallback"),
        ).toBe(false);
      });

      it("parses a turnStateChanged frame carrying pendingFallback, and strips the key", () => {
        const pendingFallback = pendingFallbackFixture();
        const result = contract.serverFrameSchema.safeParse(
          frame("turnStateChanged", {
            runStatus: "running",
            activeTurn: null,
            pendingFallback,
          }),
        );

        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string };
        if (parsed.kind !== "turnStateChanged") {
          throw new Error("expected turnStateChanged");
        }

        expect(Object.hasOwn(parsed as object, "pendingFallback")).toBe(false);
      });
    });
  }
});

function pendingReturnFixture() {
  return {
    traversalId: "traversal-return-1",
    revision: 4,
    preferredTuple: chatRunSettingsFixture("gpt-5"),
    fallbackTuple: chatRunSettingsFixture("claude-opus-5"),
    queuedItemsMoving: 2,
    offeredAt: 1_700_000_000_000,
  };
}

function pendingReturnLiveExpected() {
  const pendingReturn = pendingReturnFixture();
  return {
    ...pendingReturn,
    preferredTuple: liveChatRunSettingsFixture("gpt-5"),
    fallbackTuple: liveChatRunSettingsFixture("claude-opus-5"),
  };
}

function assertReturnFixtureMatchesSchema() {
  expect(Object.keys(pendingReturnFixture()).sort()).toEqual(
    Object.keys(pendingReturnSchema.shape).sort(),
  );
}

describe("chat.subscribe@1.10 carries a fully-populated pendingReturn", () => {
  it("the fixture covers every pendingReturnSchema field", () => {
    assertReturnFixtureMatchesSchema();
  });

  it("round-trips pendingReturn intact on a snapshot frame", () => {
    const pendingReturn = pendingReturnFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("snapshot", {
        snapshot: { ...baseWindowedSnapshot(), pendingReturn },
      }),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.snapshot.pendingReturn).toEqual(pendingReturn);
  });

  it("round-trips pendingReturn intact on a turnStateChanged frame", () => {
    const pendingReturn = pendingReturnFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("turnStateChanged", {
        runStatus: "running",
        activeTurn: null,
        pendingReturn,
      }),
    );
    if (parsed.kind !== "turnStateChanged") {
      throw new Error("expected turnStateChanged");
    }
    expect(parsed.pendingReturn).toEqual(pendingReturn);
  });

  it("chatWindowedSnapshotSchema retains pendingReturn intact", () => {
    const pendingReturn = pendingReturnFixture();
    const parsed = chatWindowedSnapshotSchema.parse({
      ...baseWindowedSnapshot(),
      pendingReturn,
    });
    expect(parsed.pendingReturn).toEqual(pendingReturnLiveExpected());
  });

  it("chatSnapshotSchema retains pendingReturn intact", () => {
    const pendingReturn = pendingReturnFixture();
    const parsed = chatSnapshotSchema.parse({
      chat: baseChat(),
      ...baseAux(),
      accumulatedFileChanges: [],
      pendingReturn,
    });
    expect(parsed.pendingReturn).toEqual(pendingReturnLiveExpected());
  });
});

describe("every frozen chat.subscribe line tolerates pendingReturn without gaining it", () => {
  for (const minor of RELEASED_MINORS) {
    const version = `1.${minor}`;

    describe(`chat.subscribe@${version}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];
      const isWindowed = minor >= 8;

      it("parses a snapshot frame carrying pendingReturn, and strips the key", () => {
        const pendingReturn = pendingReturnFixture();
        const snapshot = isWindowed
          ? { ...baseWindowedSnapshot(), pendingReturn }
          : {
              chat: baseChat(),
              ...baseAux(),
              accumulatedFileChanges: [],
              pendingReturn,
            };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string; snapshot?: unknown };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
        expect(Object.hasOwn(parsed.snapshot as object, "pendingReturn")).toBe(
          false,
        );
      });

      it("parses a turnStateChanged frame carrying pendingReturn, and strips the key", () => {
        const pendingReturn = pendingReturnFixture();
        const result = contract.serverFrameSchema.safeParse(
          frame("turnStateChanged", {
            runStatus: "running",
            activeTurn: null,
            pendingReturn,
          }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string };
        if (parsed.kind !== "turnStateChanged") {
          throw new Error("expected turnStateChanged");
        }
        expect(Object.hasOwn(parsed as object, "pendingReturn")).toBe(false);
      });

      it("parses a card-clearing snapshot (pendingReturn own key undefined) and strips the key", () => {
        const snapshot = isWindowed
          ? { ...baseWindowedSnapshot(), pendingReturn: undefined }
          : {
              chat: baseChat(),
              ...baseAux(),
              accumulatedFileChanges: [],
              pendingReturn: undefined,
            };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string; snapshot?: unknown };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
        expect(Object.hasOwn(parsed.snapshot as object, "pendingReturn")).toBe(
          false,
        );
      });
    });
  }
});

/**
 * The fixture guard checks top-level keys only. Populate nested optionals
 * too, especially resetsAt and resetsAtSource used by the wait prompt.
 */
function lastFailedAttemptFixture() {
  return {
    userMessageId: "user-message-d152-1",
    turnId: "turn-d152-1",
    failure: {
      reason: "rate_limit",
      resetsAt: 1_700_000_600_000,
      resetsAtSource: "provider",
      scope: "five_hour",
      providerDetail: "code=rate_limit_exceeded",
    },
    // An empty array means the host admitted nothing and is tested separately.
    eligibleRungs: ["retry", "switch", "wait_once"],
    // Offering wait_once and switch requires both dispositions to be eligible.
    waitDisposition: "eligible" as const,
    switchDisposition: "eligible" as const,
    // A null replay tuple would skip the nested chatRunSettings round trip.
    failedTuple: chatRunSettingsFixture("claude-sonnet-5"),
    // Later than `resetsAt` (boundary + 60 s margin + per-chat jitter) and in a
    // different minute, so a client that named the boundary instead is visible.
    waitResumesAt: 1_700_000_600_000 + 60_000 + 45_000,
  };
}

function lastFailedAttemptLiveExpected() {
  const lastFailedAttempt = lastFailedAttemptFixture();
  return {
    ...lastFailedAttempt,
    failedTuple: liveChatRunSettingsFixture("claude-sonnet-5"),
  };
}

function lastFailedAttemptFixtureWithoutWaitResumesAt() {
  const { waitResumesAt: _omitted, ...rest } = lastFailedAttemptFixture();
  return rest;
}

function assertLastFailedFixtureMatchesSchema() {
  expect(Object.keys(lastFailedAttemptFixture()).sort()).toEqual(
    Object.keys(lastFailedAttemptSchema.shape).sort(),
  );
}

describe("chat.subscribe@1.10 carries a fully-populated lastFailedAttempt", () => {
  it("the fixture covers every lastFailedAttemptSchema field", () => {
    assertLastFailedFixtureMatchesSchema();
  });

  it("round-trips lastFailedAttempt on a snapshot frame, less 1.18's waitResumesAt", () => {
    const lastFailedAttempt = lastFailedAttemptFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("snapshot", {
        snapshot: { ...baseWindowedSnapshot(), lastFailedAttempt },
      }),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.snapshot.lastFailedAttempt).toEqual(
      lastFailedAttemptFixtureWithoutWaitResumesAt(),
    );
    expect(
      Object.hasOwn(parsed.snapshot.lastFailedAttempt ?? {}, "waitResumesAt"),
    ).toBe(false);
  });

  it("round-trips lastFailedAttempt on a turnStateChanged frame, less 1.18's waitResumesAt", () => {
    const lastFailedAttempt = lastFailedAttemptFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("turnStateChanged", {
        runStatus: "running",
        activeTurn: null,
        lastFailedAttempt,
      }),
    );
    if (parsed.kind !== "turnStateChanged") {
      throw new Error("expected turnStateChanged");
    }
    expect(parsed.lastFailedAttempt).toEqual(
      lastFailedAttemptFixtureWithoutWaitResumesAt(),
    );
    expect(Object.hasOwn(parsed.lastFailedAttempt ?? {}, "waitResumesAt")).toBe(
      false,
    );
  });

  it("chatWindowedSnapshotSchema retains lastFailedAttempt intact", () => {
    const lastFailedAttempt = lastFailedAttemptFixture();
    const parsed = chatWindowedSnapshotSchema.parse({
      ...baseWindowedSnapshot(),
      lastFailedAttempt,
    });
    expect(parsed.lastFailedAttempt).toEqual(lastFailedAttemptLiveExpected());
  });

  it("chatSnapshotSchema retains lastFailedAttempt intact", () => {
    const lastFailedAttempt = lastFailedAttemptFixture();
    const parsed = chatSnapshotSchema.parse({
      chat: baseChat(),
      ...baseAux(),
      accumulatedFileChanges: [],
      lastFailedAttempt,
    });
    expect(parsed.lastFailedAttempt).toEqual(lastFailedAttemptLiveExpected());
  });
});

describe("every frozen chat.subscribe line tolerates lastFailedAttempt without gaining it", () => {
  for (const minor of RELEASED_MINORS) {
    const version = `1.${minor}`;

    describe(`chat.subscribe@${version}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];
      const isWindowed = minor >= 8;

      it("parses a snapshot frame carrying lastFailedAttempt, and strips the key", () => {
        const lastFailedAttempt = lastFailedAttemptFixture();
        const snapshot = isWindowed
          ? { ...baseWindowedSnapshot(), lastFailedAttempt }
          : {
              chat: baseChat(),
              ...baseAux(),
              accumulatedFileChanges: [],
              lastFailedAttempt,
            };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string; snapshot?: unknown };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
        expect(
          Object.hasOwn(parsed.snapshot as object, "lastFailedAttempt"),
        ).toBe(false);
      });

      it("parses a turnStateChanged frame carrying lastFailedAttempt, and strips the key", () => {
        const lastFailedAttempt = lastFailedAttemptFixture();
        const result = contract.serverFrameSchema.safeParse(
          frame("turnStateChanged", {
            runStatus: "running",
            activeTurn: null,
            lastFailedAttempt,
          }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string };
        if (parsed.kind !== "turnStateChanged") {
          throw new Error("expected turnStateChanged");
        }
        expect(Object.hasOwn(parsed as object, "lastFailedAttempt")).toBe(
          false,
        );
      });

      // An own key set to undefined clears the card. Check key presence
      // because a value check cannot distinguish that frame from omission.
      it("parses a card-clearing snapshot (lastFailedAttempt own key undefined) and strips the key", () => {
        const snapshot = isWindowed
          ? { ...baseWindowedSnapshot(), lastFailedAttempt: undefined }
          : {
              chat: baseChat(),
              ...baseAux(),
              accumulatedFileChanges: [],
              lastFailedAttempt: undefined,
            };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );
        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as { kind: string; snapshot?: unknown };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
        expect(
          Object.hasOwn(parsed.snapshot as object, "lastFailedAttempt"),
        ).toBe(false);
      });
    });
  }
});

// ─── `waitResumesAt` on lastFailedAttempt ─────────────────────────────────
//
// Added in 1.18. Frozen 1.10–1.17 schemas accept and strip this key.

function waitResumesFrames(waitResumesAt: number | null) {
  const lastFailedAttempt = { ...lastFailedAttemptFixture(), waitResumesAt };
  return {
    snapshot: frame("snapshot", {
      snapshot: { ...baseWindowedSnapshot(), lastFailedAttempt },
    }),
    turnStateChanged: frame("turnStateChanged", {
      runStatus: "running",
      activeTurn: null,
      lastFailedAttempt,
    }),
  };
}

function lastFailedAttemptOf(parsed: unknown): object {
  if (typeof parsed !== "object" || parsed === null) {
    throw new Error("expected a frame object");
  }
  const direct =
    "lastFailedAttempt" in parsed ? parsed.lastFailedAttempt : null;
  const viaSnapshot =
    "snapshot" in parsed &&
    typeof parsed.snapshot === "object" &&
    parsed.snapshot !== null &&
    "lastFailedAttempt" in parsed.snapshot
      ? parsed.snapshot.lastFailedAttempt
      : null;
  const found = direct ?? viaSnapshot;
  if (typeof found !== "object" || found === null) {
    throw new Error("expected lastFailedAttempt on the parsed frame");
  }
  return found;
}

describe("frozen chat.subscribe@1.10-1.17 strip lastFailedAttempt.waitResumesAt", () => {
  for (const minor of [10, 11, 12, 13, 14, 15, 16, 17]) {
    describe(`chat.subscribe@1.${minor}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];

      for (const kind of ["snapshot", "turnStateChanged"] as const) {
        it(`parses a ${kind} frame carrying waitResumesAt and strips the key`, () => {
          const result = contract.serverFrameSchema.safeParse(
            waitResumesFrames(1_700_000_705_000)[kind],
          );
          expect(result.success).toBe(true);
          if (!result.success) return;
          const attempt = lastFailedAttemptOf(result.data);
          expect(Object.hasOwn(attempt, "waitResumesAt")).toBe(false);
          expect(Object.hasOwn(attempt, "eligibleRungs")).toBe(true);
        });
      }
    });
  }
});

describe("live chat.subscribe@1.18 carries lastFailedAttempt.waitResumesAt intact", () => {
  const { contract } = chatSubscribeLine.versions[18];

  for (const value of [1_700_000_705_000, null]) {
    for (const kind of ["snapshot", "turnStateChanged"] as const) {
      it(`round-trips waitResumesAt=${String(value)} on a ${kind} frame`, () => {
        const parsed = contract.serverFrameSchema.parse(
          waitResumesFrames(value)[kind],
        );
        const attempt = lastFailedAttemptOf(parsed);
        expect(Object.hasOwn(attempt, "waitResumesAt")).toBe(true);
        expect(
          "waitResumesAt" in attempt ? attempt.waitResumesAt : undefined,
        ).toBe(value);
      });
    }
  }
});

// ─── `profileWalkUnprovable` on a row's `rowContext` ──────────────────────
//
// Check both windowed channels. The snapshot tail carries recent rows
// and range serves rows scrolled back into view. Versions 1.8 and 1.9
// omit profileWalkUnprovable from rowContext.

// Keep legacyRowAnchorAt to detect loss of the whole row context.
function profileWalkUnprovableRowContextFixture(): Record<string, unknown> {
  return {
    "row-1": { profileWalkUnprovable: true, legacyRowAnchorAt: 1000 },
  };
}

function baseRangeResponse(): Record<string, unknown> {
  return {
    requestId: "req-1",
    epoch: 0,
    fromOrdinal: 0,
    rowIds: [],
    messages: [],
    events: [],
    reachedStart: true,
    reachedEnd: true,
  };
}

describe("chat.subscribe@1.10 carries profileWalkUnprovable on a row's rowContext", () => {
  it("round-trips profileWalkUnprovable intact on a snapshot frame's tail.rowContext", () => {
    const rowContext = profileWalkUnprovableRowContextFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("snapshot", {
        snapshot: {
          ...baseWindowedSnapshot(),
          tail: { fromOrdinal: 0, messages: [], events: [], rowContext },
        },
      }),
    );

    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.snapshot.tail.rowContext).toEqual(rowContext);
  });

  it("round-trips profileWalkUnprovable intact on a range frame's rowContext", () => {
    const rowContext = profileWalkUnprovableRowContextFixture();
    const parsed = chatSubscribeV110.serverFrameSchema.parse(
      frame("range", { range: { ...baseRangeResponse(), rowContext } }),
    );

    if (parsed.kind !== "range") throw new Error("expected range");
    expect(parsed.range.rowContext).toEqual(rowContext);
  });
});

describe("every frozen windowed chat.subscribe line tolerates profileWalkUnprovable without gaining it", () => {
  // Versions 1.0–1.7 embed the chat record and have no rowContext channel.
  const windowedReleasedMinors = RELEASED_MINORS.filter((minor) => minor >= 8);

  it("covers chat.subscribe@1.8 and @1.9 (the only released lines with a rowContext channel)", () => {
    expect(windowedReleasedMinors).toEqual([8, 9]);
  });

  for (const minor of windowedReleasedMinors) {
    const version = `1.${minor}`;

    describe(`chat.subscribe@${version}`, () => {
      const { contract } = chatSubscribeLine.versions[minor];

      it("parses a snapshot frame whose tail.rowContext carries profileWalkUnprovable, and strips the key", () => {
        const rowContext = profileWalkUnprovableRowContextFixture();
        const snapshot = {
          ...baseWindowedSnapshot(),
          tail: { fromOrdinal: 0, messages: [], events: [], rowContext },
        };
        const result = contract.serverFrameSchema.safeParse(
          frame("snapshot", { snapshot }),
        );

        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as {
          kind: string;
          snapshot?: { tail?: { rowContext?: Record<string, object> } };
        };
        if (parsed.kind !== "snapshot") throw new Error("expected snapshot");

        const rowContextEntry = parsed.snapshot?.tail?.rowContext?.["row-1"];
        if (rowContextEntry === undefined) {
          throw new Error("expected a row-1 entry");
        }
        expect(Object.hasOwn(rowContextEntry, "profileWalkUnprovable")).toBe(
          false,
        );
        expect(Object.hasOwn(rowContextEntry, "legacyRowAnchorAt")).toBe(true);
      });

      it("parses a range frame whose rowContext carries profileWalkUnprovable, and strips the key", () => {
        const rowContext = profileWalkUnprovableRowContextFixture();
        const range = { ...baseRangeResponse(), rowContext };
        const result = contract.serverFrameSchema.safeParse(
          frame("range", { range }),
        );

        expect(result.success).toBe(true);
        if (!result.success) return;
        const parsed = result.data as {
          kind: string;
          range?: { rowContext?: Record<string, object> };
        };
        if (parsed.kind !== "range") throw new Error("expected range");

        const rowContextEntry = parsed.range?.rowContext?.["row-1"];
        if (rowContextEntry === undefined) {
          throw new Error("expected a row-1 entry");
        }
        expect(Object.hasOwn(rowContextEntry, "profileWalkUnprovable")).toBe(
          false,
        );
        expect(Object.hasOwn(rowContextEntry, "legacyRowAnchorAt")).toBe(true);
      });
    });
  }
});
