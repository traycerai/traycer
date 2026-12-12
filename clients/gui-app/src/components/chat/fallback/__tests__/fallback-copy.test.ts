import { describe, expect, it } from "vitest";
import {
  FALLBACK_ACTION_OUTCOMES,
  FALLBACK_RUNG_REFUSAL_KINDS,
  type FallbackRungRefusalKind,
} from "@traycer/protocol/host/chat-fallback";
import * as copy from "@/components/chat/fallback/fallback-copy";
import {
  describeFallbackOutcome,
  describeManualRungRefusal,
  describeRefusalDetail,
  hostUnreachableLabel,
  describeWaitDisposition,
  fallbackLowUsageClause,
  fallbackReasonLabelFor,
  joinCostClauses,
  noSwitchDestinationText,
  queuedMovingClause,
  queuedReturningClause,
  queuedWaitingClause,
  siblingSwitchingClause,
  routingSwitchLine,
  type ManualRungKind,
  type RefusalRemainingActions,
} from "@/components/chat/fallback/fallback-copy";

describe("describeFallbackOutcome", () => {
  it("returns null for applied and a sentence for every other FALLBACK_ACTION_OUTCOMES member", () => {
    for (const outcome of FALLBACK_ACTION_OUTCOMES) {
      const text = describeFallbackOutcome(outcome, "agent");
      if (outcome === "applied") {
        expect(text).toBeNull();
      } else {
        expect(text).not.toBeNull();
        expect(text).not.toBe("");
      }
    }
  });
});

describe("fallbackReasonLabelFor", () => {
  it("returns the shared label for a known code", () => {
    expect(fallbackReasonLabelFor("auth")).toBe("Signed out");
    expect(fallbackReasonLabelFor("rate_limit")).toBe("Rate limit reached");
  });

  it("returns null for an unrecognised code rather than echoing it", () => {
    // Falsification: make fallbackReasonLabelFor return the raw reason string as a fallback and THIS assertion must go red.
    expect(
      fallbackReasonLabelFor("something_this_build_has_never_heard_of"),
    ).toBeNull();
  });
});

describe("queued message copy family", () => {
  it("hides the card clauses at zero and uses singular vs plural above it", () => {
    for (const clause of [
      queuedMovingClause,
      queuedWaitingClause,
      queuedReturningClause,
    ]) {
      expect(clause(0)).toBeNull();
    }
    expect(queuedMovingClause(1)).toBe("1 queued message moves with it");
    expect(queuedMovingClause(3)).toBe("3 queued messages move with it");
    expect(queuedWaitingClause(1)).toBe("1 queued message waits with it");
    expect(queuedWaitingClause(3)).toBe("3 queued messages wait with it");
    expect(queuedReturningClause(1)).toBe("moves 1 queued message back");
    expect(queuedReturningClause(3)).toBe("moves 3 queued messages back");
  });

  it("keeps the three clauses saying different things on purpose", () => {
    const moving = queuedMovingClause(2);
    const waiting = queuedWaitingClause(2);
    const returning = queuedReturningClause(2);
    expect(moving).not.toBe(waiting);
    expect(moving).not.toBe(returning);
    expect(waiting).not.toBe(returning);
    expect(moving).toMatch(/move with it/);
    expect(waiting).toMatch(/wait with it/);
    expect(returning).toMatch(/back/);
  });
});

describe("fallbackLowUsageClause", () => {
  it("says 'running low' for near_limit with no named family", () => {
    // Falsification: swap the severity check so hard_limit renders "running low" and THIS assertion must go red.
    expect(
      fallbackLowUsageClause({
        accountName: "work-account",
        severity: "near_limit",
        limitedFamilies: [],
      }),
    ).toBe("work-account is running low on usage");
  });

  it("says 'reached its rate limit' for hard_limit with no named family", () => {
    // Falsification: swap the severity check so near_limit renders "has reached its" and THIS assertion must go red.
    expect(
      fallbackLowUsageClause({
        accountName: "work-account",
        severity: "hard_limit",
        limitedFamilies: [],
      }),
    ).toBe("work-account has reached its rate limit");
  });

  it("names a single family as the qualifier before 'usage'", () => {
    // Falsification: drop the limitedFamilies qualifier from the near_limit branch and THIS assertion must go red.
    expect(
      fallbackLowUsageClause({
        accountName: "work-account",
        severity: "near_limit",
        limitedFamilies: ["Fable"],
      }),
    ).toBe("work-account is running low on Fable usage");
  });

  it("joins multiple families with ', ' before 'rate limit'", () => {
    // Falsification: join limitedFamilies with " and " instead of ", " and THIS assertion must go red.
    expect(
      fallbackLowUsageClause({
        accountName: "work-account",
        severity: "hard_limit",
        limitedFamilies: ["Fable", "Opus"],
      }),
    ).toBe("work-account has reached its Fable, Opus rate limit");
  });
});

describe("siblingSwitchingClause", () => {
  it("is null at zero and singular vs plural above it", () => {
    expect(siblingSwitchingClause(0)).toBeNull();
    expect(siblingSwitchingClause(1)).toBe(
      "1 other agent in this task is also switching",
    );
    expect(siblingSwitchingClause(4)).toBe(
      "4 other agents in this task are also switching",
    );
  });
});

describe("joinCostClauses", () => {
  it("joins the true clauses with a middle dot and is null when none is", () => {
    expect(joinCostClauses([null, null])).toBeNull();
    expect(joinCostClauses([queuedMovingClause(2), null])).toBe(
      "2 queued messages move with it",
    );
    expect(
      joinCostClauses([queuedMovingClause(1), siblingSwitchingClause(2)]),
    ).toBe(
      "1 queued message moves with it · 2 other agents in this task are also switching",
    );
  });
});

describe("removed exports", () => {
  it("no longer exports the retired labels and helpers", () => {
    // The names the routing cards replaced; a resurrected export would put the
    // old link-styled actions and the "keeps the error" helper back in reach.
    const exported = new Set(Object.keys(copy));
    for (const removed of [
      "CHOOSE_DIFFERENTLY_LABEL",
      "SWITCH_INSTEAD_LABEL",
      "KEEPS_THE_ERROR_HELPER",
      "queuedMessagesWaitingText",
      "siblingSwitchingText",
      "describeSwitchDisposition",
      "WAIT_NOW_LABEL",
      "DONT_ASK_FOR_CHAT_LABEL",
      "HIDE_ROUTING_CARD_LABEL",
      "SAME_SESSION_LABEL",
      "FALLBACK_SETTINGS_LABEL",
      "BUG_REPORT_DETAILS_LABEL",
      "NEW_SESSION_CLAUSE",
      "CHANGE_DESTINATION_CLAUSE",
      "APPLIES_TO_NEXT_MESSAGE_CLAUSE",
      // The announcer's own sentence forms of the queue counts; it speaks
      // the cards' clauses now.
      "queuedMessagesMovingText",
      "queuedMessagesReturningText",
    ]) {
      expect(exported.has(removed)).toBe(false);
    }
  });
});

describe("describeWaitDisposition", () => {
  it("is silent for checking, eligible, no_verified_reset and attempt_unavailable", () => {
    for (const disposition of [
      "checking",
      "eligible",
      "no_verified_reset",
      "attempt_unavailable",
    ] as const) {
      expect(describeWaitDisposition(disposition, null)).toBeNull();
      expect(describeWaitDisposition(disposition, "3:00 PM")).toBeNull();
    }
  });

  it("still explains a wait blocked by the cap, with and without a reset label", () => {
    expect(describeWaitDisposition("beyond_cap", "Mon 4:30 am")).toBe(
      "This limit resets at Mon 4:30 am — longer than Traycer is set to wait.",
    );
    expect(describeWaitDisposition("beyond_cap", null)).toBe(
      "This limit resets later than Traycer is set to wait.",
    );
  });

  it("keeps the provider sentence for a refused Wait, and only there", () => {
    expect(
      describeManualRungRefusal({
        outcome: "rung_unavailable",
        detail: { kind: "no_verified_reset", label: "x", retryable: false },
        rung: "wait_once",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toEqual({
      text: "The provider hasn't said when this limit resets, so there's nothing to wait for.",
      remaining: "retry_and_switch",
    });
  });
});

describe("noSwitchDestinationText", () => {
  it("names the provider and model and takes no trailing stop", () => {
    expect(noSwitchDestinationText("Claude Code · default")).toBe(
      "No other model is set up for Claude Code · default",
    );
  });
});

const HOST_LABEL = "Surya's MacBook";

/**
 * The refusal table, written out literally: what each kind says and which
 * buttons it leaves when the host reports `retryable: false`. Deliberately not
 * derived from the copy module, so a change to the module is a change here.
 */
const REFUSAL_TABLE: ReadonlyArray<{
  readonly kind: FallbackRungRefusalKind;
  readonly text: string | null;
  readonly remaining: RefusalRemainingActions;
}> = [
  {
    kind: "turn_running",
    text: "This worker is busy. The actions come back when the current turn ends.",
    remaining: "none",
  },
  { kind: "routing_active", text: null, remaining: "none" },
  {
    kind: "worktree_missing",
    text: `This worker's worktree no longer exists on ${HOST_LABEL}. Start a new agent from this task.`,
    remaining: "none",
  },
  {
    kind: "no_workspace",
    text: "This worker has no folder to run in any more. Start a new agent from this task.",
    remaining: "none",
  },
  {
    kind: "message_changed",
    text: "The original message changed, so it can't be replayed. Send it again from the composer.",
    remaining: "none",
  },
  {
    kind: "message_unreplayable",
    text: "Something this message refers to is no longer available, so it can't be replayed. Send it again from the composer.",
    remaining: "none",
  },
  {
    kind: "prelaunch_failed",
    text: "Couldn't start the replacement turn. Try again, or switch.",
    remaining: "retry_and_switch",
  },
  {
    kind: "reset_passed",
    text: "That limit has reset. Retry instead.",
    remaining: "retry_and_switch",
  },
  {
    kind: "no_verified_reset",
    text: "The provider hasn't said when this limit resets, so there's nothing to wait for.",
    remaining: "retry_and_switch",
  },
  {
    kind: "host_unavailable",
    text: "This worker's host is restarting. Try again in a moment.",
    remaining: "all",
  },
  {
    kind: "settings_missing",
    text: "This worker has no model set. Pick one in the composer and send again.",
    remaining: "none",
  },
  {
    kind: "storage_failed",
    text: "Couldn't save this worker's state just now. Try again.",
    remaining: "all",
  },
  {
    kind: "target_unusable",
    text: "That model can't be used right now. Pick another.",
    remaining: "switch",
  },
];

describe("describeRefusalDetail", () => {
  it("covers every protocol kind except the host's residue in the table", () => {
    const covered = new Set(REFUSAL_TABLE.map((row) => row.kind));
    for (const kind of FALLBACK_RUNG_REFUSAL_KINDS) {
      if (kind === "unknown") continue;
      expect(covered.has(kind)).toBe(true);
    }
  });

  it.each(REFUSAL_TABLE)(
    "says the table's sentence for $kind and leaves $remaining when pressing again cannot help",
    ({ kind, text, remaining }) => {
      expect(
        describeRefusalDetail(
          { kind, label: "the host's own sentence", retryable: false },
          HOST_LABEL,
          "agent",
        ),
      ).toEqual({ text, remaining });
    },
  );

  it.each(REFUSAL_TABLE)(
    "keeps every button for $kind when the host says retryable, except where the chat is busy",
    ({ kind, text }) => {
      const hidden = kind === "turn_running" || kind === "routing_active";
      expect(
        describeRefusalDetail(
          { kind, label: "the host's own sentence", retryable: true },
          HOST_LABEL,
          "agent",
        ),
      ).toEqual({ text, remaining: hidden ? "none" : "all" });
    },
  );

  it("names the machine only from the tab host label, and omits it when there is none", () => {
    const detail = {
      kind: "worktree_missing",
      label: "Some other machine",
      retryable: false,
    };
    expect(describeRefusalDetail(detail, "Surya's MacBook", "agent").text).toBe(
      "This worker's worktree no longer exists on Surya's MacBook. Start a new agent from this task.",
    );
    expect(describeRefusalDetail(detail, null, "agent").text).toBe(
      "This worker's worktree no longer exists on its host. Start a new agent from this task.",
    );
  });

  it("renders the host's label for the residue kind and keeps every button", () => {
    expect(
      describeRefusalDetail(
        { kind: "unknown", label: "Something went wrong.", retryable: false },
        HOST_LABEL,
        "agent",
      ),
    ).toEqual({ text: "Something went wrong.", remaining: "all" });
  });

  it("renders the host's label for a kind this build has never heard of and keeps every button", () => {
    expect(
      describeRefusalDetail(
        {
          kind: "a_kind_from_a_newer_host",
          label: "The newer host's sentence.",
          retryable: false,
        },
        HOST_LABEL,
        "agent",
      ),
    ).toEqual({ text: "The newer host's sentence.", remaining: "all" });
  });

  it("has no sentence for a blank host label rather than an empty one", () => {
    expect(
      describeRefusalDetail(
        { kind: "a_kind_from_a_newer_host", label: "   ", retryable: false },
        HOST_LABEL,
        "agent",
      ),
    ).toEqual({ text: null, remaining: "all" });
    expect(
      describeRefusalDetail(
        { kind: "unknown", label: "", retryable: true },
        HOST_LABEL,
        "agent",
      ),
    ).toEqual({ text: null, remaining: "all" });
  });
});

describe("describeManualRungRefusal", () => {
  const RUNGS: ReadonlyArray<{
    readonly rung: ManualRungKind;
    readonly neutral: string;
  }> = [
    { rung: "retry", neutral: "Couldn't retry just now." },
    { rung: "wait_once", neutral: "Couldn't start the wait just now." },
    { rung: "switch", neutral: "Couldn't switch just now." },
  ];

  it("is null for applied, whose feedback is the frame that follows", () => {
    expect(
      describeManualRungRefusal({
        outcome: "applied",
        detail: null,
        rung: "retry",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toBeNull();
  });

  it("says the chat moved on, with the next step and no buttons, for attempt_not_latest", () => {
    expect(
      describeManualRungRefusal({
        outcome: "attempt_not_latest",
        detail: null,
        rung: "retry",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toEqual({
      text: "This worker has moved on since that message. Send a new message to continue.",
      remaining: "none",
    });
  });

  it.each(RUNGS)(
    "says the neutral sentence for $rung when the host gave no detail, with every button left",
    ({ rung, neutral }) => {
      expect(
        describeManualRungRefusal({
          outcome: "rung_unavailable",
          detail: null,
          rung,
          hostLabel: null,
          chatKind: "agent",
        }),
      ).toEqual({ text: neutral, remaining: "all" });
    },
  );

  it.each(RUNGS)(
    "says the neutral sentence for $rung through a blank host label",
    ({ rung, neutral }) => {
      expect(
        describeManualRungRefusal({
          outcome: "rung_unavailable",
          detail: { kind: "unknown", label: " ", retryable: false },
          rung,
          hostLabel: HOST_LABEL,
          chatKind: "agent",
        }),
      ).toEqual({ text: neutral, remaining: "all" });
    },
  );

  it("keeps only the switch when the destination stopped validating and the host said nothing more", () => {
    expect(
      describeManualRungRefusal({
        outcome: "rung_target_unavailable",
        detail: null,
        rung: "switch",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toEqual({
      text: "That destination isn't available right now.",
      remaining: "switch",
    });
  });

  it("hides the row and stays silent for routing_active, because the routing card is the explanation", () => {
    expect(
      describeManualRungRefusal({
        outcome: "rung_unavailable",
        detail: { kind: "routing_active", label: "x", retryable: false },
        rung: "retry",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toEqual({ text: null, remaining: "none" });
  });

  it("goes through the detail table when the host explained the refusal", () => {
    expect(
      describeManualRungRefusal({
        outcome: "rung_unavailable",
        detail: { kind: "reset_passed", label: "x", retryable: false },
        rung: "wait_once",
        hostLabel: null,
        chatKind: "agent",
      }),
    ).toEqual({
      text: "That limit has reset. Retry instead.",
      remaining: "retry_and_switch",
    });
  });

  it("answers every non-applied outcome with a sentence", () => {
    for (const outcome of FALLBACK_ACTION_OUTCOMES) {
      if (outcome === "applied") continue;
      const note = describeManualRungRefusal({
        outcome,
        detail: null,
        rung: "retry",
        hostLabel: null,
        chatKind: "agent",
      });
      expect(note).not.toBeNull();
      expect(note?.text ?? "").not.toBe("");
    }
  });
});

/** Every refusal sentence the failed-turn card can write. */
function everyRefusalString(): ReadonlyArray<string> {
  const strings: string[] = [];
  const collect = (value: string | null): void => {
    if (value !== null) strings.push(value);
  };
  for (const hostLabel of [null, HOST_LABEL]) {
    for (const kind of FALLBACK_RUNG_REFUSAL_KINDS) {
      for (const retryable of [true, false]) {
        collect(
          describeRefusalDetail(
            { kind, label: "", retryable },
            hostLabel,
            "agent",
          ).text,
        );
      }
    }
    for (const outcome of FALLBACK_ACTION_OUTCOMES) {
      for (const rung of ["retry", "wait_once", "switch"] as const) {
        collect(
          describeManualRungRefusal({
            outcome,
            detail: null,
            rung,
            hostLabel,
            chatKind: "agent",
          })?.text ?? null,
        );
        collect(
          describeManualRungRefusal({
            outcome,
            detail: { kind: "unknown", label: "", retryable: false },
            rung,
            hostLabel,
            chatKind: "agent",
          })?.text ?? null,
        );
      }
    }
  }
  return strings;
}

/**
 * Everything a routing surface can say, gathered from the module: every string
 * export, and every function's output over its inputs. The sweep below runs
 * over this whole set, so a new label is checked without anyone remembering to
 * add it.
 */
function everyUserFacingString(): ReadonlyArray<string> {
  const strings: string[] = [];
  for (const value of Object.values(copy)) {
    if (typeof value === "string") strings.push(value);
  }
  const collect = (value: string | null): void => {
    if (value !== null) strings.push(value);
  };
  for (const outcome of FALLBACK_ACTION_OUTCOMES) {
    collect(describeFallbackOutcome(outcome, "agent"));
  }
  for (const disposition of [
    "eligible",
    "checking",
    "no_verified_reset",
    "beyond_cap",
    "attempt_unavailable",
  ] as const) {
    collect(describeWaitDisposition(disposition, null));
    collect(describeWaitDisposition(disposition, "3:00 PM"));
  }
  collect(noSwitchDestinationText("Claude Code · default"));
  collect(hostUnreachableLabel("agent"));
  for (const count of [0, 1, 3]) {
    collect(queuedMovingClause(count));
    collect(queuedWaitingClause(count));
    collect(queuedReturningClause(count));
    collect(siblingSwitchingClause(count));
  }
  strings.push(routingSwitchLine("Sonnet 5", "Surya"));
  strings.push(...everyRefusalString());
  return strings;
}

describe("routingSwitchLine", () => {
  it("names the picked model and account, and where the replay runs", () => {
    expect(routingSwitchLine("Sonnet 5", "Surya")).toBe(
      "Replays on Sonnet 5 · Surya in a new session",
    );
  });
});

describe("user-facing vocabulary", () => {
  it("gathers a meaningful set of strings, so the sweep cannot pass over nothing", () => {
    expect(everyUserFacingString().length).toBeGreaterThan(80);
  });

  it("never says fallback, tier, ladder, rung, grace or inherit", () => {
    for (const text of everyUserFacingString()) {
      expect(text).not.toMatch(
        /\b(fallback|tier|ladder|rung|grace|inherit)\b/i,
      );
    }
  });

  it("never prints a raw reason or kind code", () => {
    // snake_case is how every code on the wire is spelled.
    for (const text of everyUserFacingString()) {
      expect(text).not.toMatch(/\b[a-z]+(?:_[a-z]+)+\b/);
    }
  });

  it("carries no text-link action words the retired links used", () => {
    for (const text of everyUserFacingString()) {
      expect(text).not.toMatch(
        /Choose differently|Switch instead|keeps the error/i,
      );
    }
  });
});

describe("the chat is named by its kind", () => {
  it("names the kind in the host-unreachable label", () => {
    expect(hostUnreachableLabel("bot")).toBe(
      "Couldn't reach this bot's host just now.",
    );
    expect(hostUnreachableLabel("thread")).toBe(
      "Couldn't reach this thread's host just now.",
    );
    expect(hostUnreachableLabel("chat")).toBe(
      "Couldn't reach this agent's host just now.",
    );
  });

  it("names the kind in the outcome sentences, and leaves the unrelated ones alone", () => {
    expect(describeFallbackOutcome("traversal_advanced", "bot")).toBe(
      "This bot already resumed.",
    );
    expect(describeFallbackOutcome("traversal_advanced", "thread")).toBe(
      "This thread already resumed.",
    );
    expect(describeFallbackOutcome("no_active_traversal", "bot")).toBe(
      "That's already been decided for this bot.",
    );
    expect(describeFallbackOutcome("attempt_not_latest", "thread")).toBe(
      "This thread has moved on since that message.",
    );
    expect(describeFallbackOutcome("applied", "bot")).toBeNull();
    expect(describeFallbackOutcome("rung_target_unavailable", "bot")).toBe(
      describeFallbackOutcome("rung_target_unavailable", "agent"),
    );
  });

  it("names the kind in the refusal-detail sentences", () => {
    const detail = (kind: string) => ({
      kind,
      label: "the host's own sentence",
      retryable: false,
    });
    expect(
      describeRefusalDetail(detail("turn_running"), null, "bot").text,
    ).toBe(
      "This bot is busy. The actions come back when the current turn ends.",
    );
    expect(
      describeRefusalDetail(detail("worktree_missing"), HOST_LABEL, "thread")
        .text,
    ).toBe(
      `This thread's worktree no longer exists on ${HOST_LABEL}. Start a new agent from this task.`,
    );
    expect(
      describeRefusalDetail(detail("no_workspace"), null, "bot").text,
    ).toBe(
      "This bot has no folder to run in any more. Start a new agent from this task.",
    );
    expect(
      describeRefusalDetail(detail("host_unavailable"), null, "thread").text,
    ).toBe("This thread's host is restarting. Try again in a moment.");
    expect(
      describeRefusalDetail(detail("settings_missing"), null, "bot").text,
    ).toBe(
      "This bot has no model set. Pick one in the composer and send again.",
    );
    expect(
      describeRefusalDetail(detail("storage_failed"), null, "thread").text,
    ).toBe("Couldn't save this thread's state just now. Try again.");
  });

  it("names the kind in the manual-rung refusal for a moved-on chat and a detail", () => {
    expect(
      describeManualRungRefusal({
        outcome: "attempt_not_latest",
        detail: null,
        rung: "retry",
        hostLabel: null,
        chatKind: "bot",
      }),
    ).toEqual({
      text: "This bot has moved on since that message. Send a new message to continue.",
      remaining: "none",
    });
    expect(
      describeManualRungRefusal({
        outcome: "rung_unavailable",
        detail: { kind: "turn_running", label: "x", retryable: false },
        rung: "retry",
        hostLabel: null,
        chatKind: "thread",
      })?.text,
    ).toBe(
      "This thread is busy. The actions come back when the current turn ends.",
    );
    expect(
      describeManualRungRefusal({
        outcome: "traversal_advanced",
        detail: null,
        rung: "retry",
        hostLabel: null,
        chatKind: "bot",
      })?.text,
    ).toBe("This bot already resumed.");
  });
});
