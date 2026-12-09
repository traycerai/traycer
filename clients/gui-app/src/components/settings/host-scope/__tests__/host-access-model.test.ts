import { describe, expect, it } from "vitest";
import type {
  ReviewHeldEntry,
  UndoOutcome,
} from "@traycer-clients/shared/environment/environment-review";
import type {
  EnvironmentNotice,
  EnvironmentStatusResponse,
  LocalOverrideTarget,
} from "@traycer/protocol/host/environment-schemas";
import {
  keepLocalTarget,
  keepLocalText,
  keptUndoFailedText,
  noticeText,
  reviewText,
  SETUP_STEPS,
  setupView,
  teamOwnedText,
  undoRefusalText,
} from "@/components/settings/host-scope/host-access-model";

type Setup = EnvironmentStatusResponse["setup"];

function setup(stage: string, state: string): Setup {
  return { stage, state };
}

function notice(overrides: Partial<EnvironmentNotice>): EnvironmentNotice {
  return {
    noticeId: "notice-1",
    kind: "variable",
    key: "LOG_LEVEL",
    os: "any",
    source: "offline",
    from: { kind: "host", hostId: "host-a", hostLabel: "dev-box" },
    writtenAt: 1,
    undoAvailable: true,
    ...overrides,
  };
}

function reviewEntry(overrides: Partial<ReviewHeldEntry>): ReviewHeldEntry {
  return {
    entryId: "entry-1",
    reason: "executable_entry",
    kind: "variable",
    key: "DATABASE_URL",
    os: "any",
    hostId: null,
    heldAt: 1,
    command: null,
    event: null,
    description: null,
    harness: null,
    value: null,
    op: "put",
    heldRevision: 1,
    liveRevision: null,
    ...overrides,
  };
}

describe("the fixed copy", () => {
  it("names the setup steps in order", () => {
    expect(SETUP_STEPS).toEqual([
      { stage: "registering", label: "Registering this host" },
      {
        stage: "moving_settings",
        label: "Moving this host's settings to Personal",
      },
      { stage: "applying", label: "Applying your settings" },
    ]);
  });

  it("words the team line and the keep-local lines", () => {
    expect(teamOwnedText("Acme")).toBe("These settings belong to Acme.");
    expect(keepLocalText("dev-box")).toBe("Keep dev-box's value on dev-box");
    expect(keptUndoFailedText("dev-box")).toBe(
      "Kept on dev-box, but couldn't undo the change everywhere.",
    );
  });
});

describe("setupView", () => {
  it("is nothing without a setup record", () => {
    expect(setupView(null)).toBeNull();
  });

  it("does not show an awaiting consent move as unfinished setup", () => {
    expect(setupView(setup("moving_settings", "awaiting_consent"))).toBeNull();
  });

  it("is nothing once the setup is done, by state or by stage", () => {
    expect(setupView(setup("applying", "done"))).toBeNull();
    expect(setupView(setup("done", "running"))).toBeNull();
    expect(setupView(setup("done", "done"))).toBeNull();
    // A stage that is done wins over a failure recorded beside it.
    expect(setupView(setup("done", "failed"))).toBeNull();
  });

  const running: ReadonlyArray<[stage: string, stepIndex: number]> = [
    ["registering", 0],
    ["moving_settings", 1],
    ["applying", 2],
  ];
  it.each(running)("%s running names step index %i", (stage, stepIndex) => {
    expect(setupView(setup(stage, "running"))).toEqual({
      kind: "running",
      stepIndex,
    });
  });

  const stopped: ReadonlyArray<
    [stage: string, state: string, stepIndex: number, text: string]
  > = [
    ["registering", "stalled", 0, "Setup stopped while registering this host."],
    ["registering", "failed", 0, "Setup stopped while registering this host."],
    [
      "moving_settings",
      "stalled",
      1,
      "Setup stopped while moving this host's settings to Personal.",
    ],
    ["applying", "stalled", 2, "Setup stopped while applying your settings."],
    ["applying", "failed", 2, "Setup stopped while applying your settings."],
  ];
  it.each(stopped)(
    "%s %s reads as stopped at step index %i",
    (stage, state, stepIndex, text) => {
      expect(setupView(setup(stage, state))).toEqual({
        kind: "stopped",
        stepIndex,
        text,
      });
    },
  );

  it("gives a failed move its own sentence", () => {
    expect(setupView(setup("moving_settings", "failed"))).toEqual({
      kind: "stopped",
      stepIndex: 1,
      text: "Moving this host's settings to Personal failed.",
    });
  });

  it("reads a stage newer than this desktop as running with no step named", () => {
    expect(setupView(setup("provisioning", "running"))).toEqual({
      kind: "running",
      stepIndex: -1,
    });
  });

  it("stops without naming a step for an unknown stage that stalled or failed", () => {
    expect(setupView(setup("provisioning", "stalled"))).toEqual({
      kind: "stopped",
      stepIndex: -1,
      text: "Setup stopped.",
    });
    expect(setupView(setup("provisioning", "failed"))).toEqual({
      kind: "stopped",
      stepIndex: -1,
      text: "Setup stopped.",
    });
  });

  it("reads a state newer than this desktop as running at its known step", () => {
    expect(setupView(setup("applying", "queued"))).toEqual({
      kind: "running",
      stepIndex: 2,
    });
  });
});

describe("noticeText", () => {
  it("names the dashboard", () => {
    expect(
      noticeText(notice({ key: "DATABASE_URL", from: { kind: "dashboard" } })),
    ).toBe("DATABASE_URL now applies everywhere.");
  });

  it("names the host that made the change by its label", () => {
    expect(
      noticeText(
        notice({
          key: "DATABASE_URL",
          from: { kind: "host", hostId: "host-a", hostLabel: "dev-box" },
        }),
      ),
    ).toBe("DATABASE_URL from dev-box now applies everywhere.");
  });

  it("says another host when the host has no label", () => {
    expect(
      noticeText(
        notice({
          key: "DATABASE_URL",
          from: { kind: "host", hostId: "host-a", hostLabel: null },
        }),
      ),
    ).toBe("DATABASE_URL from another host now applies everywhere.");
  });

  it("labels a provider's variable by the variable and a singleton by its page", () => {
    expect(
      noticeText(
        notice({
          kind: "env_override",
          key: "claude-code:ANTHROPIC_API_KEY",
        }),
      ),
    ).toBe("ANTHROPIC_API_KEY from dev-box now applies everywhere.");
    expect(noticeText(notice({ kind: "shell", key: "shell" }))).toBe(
      "The shell from dev-box now applies everywhere.",
    );
  });
});

describe("keepLocalTarget", () => {
  const fromDevBox = {
    kind: "host",
    hostId: "host-a",
    hostLabel: "dev-box",
  } as const;
  const cases: ReadonlyArray<
    [
      label: string,
      notice: Partial<EnvironmentNotice>,
      windowHostId: string | null,
      target: LocalOverrideTarget | null,
    ]
  > = [
    [
      "a variable changed on the window's host: every computer uses the environment's value, so no Keep",
      { kind: "variable", key: "LOG_LEVEL", from: fromDevBox },
      "host-a",
      null,
    ],
    [
      "a provider's variable, parsed from <providerId>:<variable>",
      { kind: "env_override", key: "claude-code:ANTHROPIC_API_KEY" },
      "host-a",
      {
        kind: "env_override",
        providerId: "claude-code",
        key: "ANTHROPIC_API_KEY",
      },
    ],
    [
      "a provider's variable whose name holds another colon",
      { kind: "env_override", key: "codex:A:B" },
      "host-a",
      { kind: "env_override", providerId: "codex", key: "A:B" },
    ],
    [
      "a provider id this desktop does not know",
      { kind: "env_override", key: "not-a-provider:KEY" },
      "host-a",
      null,
    ],
    [
      "an env override key with no colon",
      { kind: "env_override", key: "ANTHROPIC_API_KEY" },
      "host-a",
      null,
    ],
    ["a shell item", { kind: "shell", key: "shell" }, "host-a", null],
    [
      "an MCP server item",
      { kind: "mcp_server", key: "linear" },
      "host-a",
      null,
    ],
    [
      "a change that came from the dashboard",
      { kind: "variable", key: "LOG_LEVEL", from: { kind: "dashboard" } },
      "host-a",
      null,
    ],
    [
      "a change that came from another host",
      {
        kind: "variable",
        key: "LOG_LEVEL",
        from: { kind: "host", hostId: "host-b", hostLabel: "laptop" },
      },
      "host-a",
      null,
    ],
    [
      "a change whose undo is no longer available",
      { kind: "variable", key: "LOG_LEVEL", undoAvailable: false },
      "host-a",
      null,
    ],
    [
      "a window with no host",
      { kind: "variable", key: "LOG_LEVEL" },
      null,
      null,
    ],
  ];
  it.each(cases)("%s", (_label, overrides, windowHostId, target) => {
    expect(
      keepLocalTarget(notice({ from: fromDevBox, ...overrides }), windowHostId),
    ).toEqual(target);
  });
});

describe("undoRefusalText", () => {
  const saved: UndoOutcome = { outcome: "saved", revision: 3 };
  const stale: UndoOutcome = {
    outcome: "stale",
    currentRevision: 4,
    changedBy: { kind: "dashboard" },
  };
  const needsGrant: UndoOutcome = { outcome: "needs_grant" };
  const kept = { hostName: "dev-box" } as const;

  it("says nothing for an undo that went through, kept or not", () => {
    expect(undoRefusalText(saved, "LOG_LEVEL", null)).toBeNull();
    expect(undoRefusalText(saved, "LOG_LEVEL", kept)).toBeNull();
  });

  it("says the value was changed again since", () => {
    expect(undoRefusalText(stale, "LOG_LEVEL", null)).toBe(
      "Couldn't undo: LOG_LEVEL was changed again since.",
    );
    expect(undoRefusalText(stale, "LOG_LEVEL", kept)).toBe(
      "Kept on dev-box, but couldn't undo the change everywhere: LOG_LEVEL was changed again since.",
    );
  });

  it("says the undo needs the person's confirmation", () => {
    expect(undoRefusalText(needsGrant, "LOG_LEVEL", null)).toBe(
      "Couldn't undo: it needs your confirmation. Sign in again and retry.",
    );
    expect(undoRefusalText(needsGrant, "LOG_LEVEL", kept)).toBe(
      "Kept on dev-box, but couldn't undo the change everywhere: it needs your confirmation. Sign in again and retry.",
    );
  });
});

describe("reviewText", () => {
  const cases: ReadonlyArray<[reason: string, text: string]> = [
    [
      "executable_entry",
      "DATABASE_URL (variable) changes how programs start and is on hold until you choose",
    ],
  ];
  it.each(cases)("reason %s", (reason, text) => {
    expect(reviewText(reviewEntry({ reason }))).toBe(text);
  });

  it("names a held MCP server's command and says it waits for a choice", () => {
    expect(
      reviewText(
        reviewEntry({
          kind: "mcp_server",
          key: "env-e2e-memory",
          reason: "executable_entry",
          command: "npx -y @mcp/memory",
        }),
      ),
    ).toBe(
      "env-e2e-memory (MCP server) runs npx -y @mcp/memory and is on hold until you choose",
    );
  });

  it("words a held environment setting by the program it changes", () => {
    expect(
      reviewText(
        reviewEntry({
          kind: "env_override",
          key: "claude:NODE_OPTIONS",
          reason: "executable_entry",
          harness: "claude",
          value: "--inspect",
        }),
      ),
    ).toBe(
      "NODE_OPTIONS (variable) changes how Claude Code starts: NODE_OPTIONS=--inspect and is on hold until you choose",
    );
  });

  it("words a held setup script by when a sandbox runs it", () => {
    expect(
      reviewText(
        reviewEntry({
          kind: "setup_script",
          key: "setup",
          reason: "executable_entry",
          command: "brew bundle",
        }),
      ),
    ).toBe(
      "setup (setup script) runs brew bundle when a sandbox first gets it or it changes and is on hold until you choose",
    );
  });

  it("names a held managed profile by its kind alone", () => {
    expect(
      reviewText(
        reviewEntry({
          kind: "managed_profile",
          key: "claude:work",
          reason: "executable_entry",
        }),
      ),
    ).toBe("claude:work (managed profile) is on hold until you choose");
  });

  it("names the kind alone for a held command with no command to show", () => {
    expect(
      reviewText(
        reviewEntry({
          kind: "mcp_server",
          key: "linear",
          reason: "executable_entry",
        }),
      ),
    ).toBe("linear (MCP server) is on hold until you choose");
  });
});
