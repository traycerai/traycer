import { describe, expect, it } from "vitest";
import {
  hostChoice,
  projectHostChoices,
  type HostChoice,
} from "@/components/settings/host-scope/host-choice-model";
import {
  hostScopeOptionFixture,
  teamComputerOptionFixture,
} from "@/components/settings/host-scope/host-scope-fixture";
import {
  sandboxHostListItemFixture,
  sandboxSummaryFixture,
} from "@/hooks/sandboxes/__tests__/sandbox-fixtures";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";

type ChoiceFlags = Parameters<typeof hostChoice>[1];
type ProjectionInput = Parameters<typeof projectHostChoices>[0];

const DEFAULT_FLAGS: ChoiceFlags = {
  inTask: false,
  disabled: false,
  immediate: false,
  consequence: null,
};

function computer(input: {
  readonly hostId: string;
  readonly name: string;
  readonly option?: Partial<HostScopeOption>;
  readonly flags?: Partial<ChoiceFlags>;
}): HostChoice {
  const { hostId, name } = input;
  return hostChoice(
    hostScopeOptionFixture({
      hostId,
      name,
      isLocalMachine: false,
      ...input.option,
    }),
    { ...DEFAULT_FLAGS, ...input.flags },
  );
}

function sandbox(input: {
  readonly hostId: string;
  readonly name: string;
  readonly burst?: boolean;
  readonly state?: "awake" | "suspended";
  readonly frozen?: boolean;
  readonly connectable?: boolean;
  readonly confirmed?: boolean;
  readonly flags?: Partial<ChoiceFlags>;
}): HostChoice {
  const state = input.state ?? "awake";
  const frozen = input.frozen ?? false;
  const burst = input.burst ?? false;
  const item = {
    ...sandboxHostListItemFixture(input.hostId, state, frozen),
    displayName: input.name,
  };
  const summary =
    input.confirmed === false
      ? null
      : sandboxSummaryFixture({
          id: input.hostId,
          hostId: input.hostId,
          displayName: input.name,
          burst,
          state,
          frozen,
        });
  return hostChoice(
    hostScopeOptionFixture({
      hostId: input.hostId,
      name: input.name,
      kind: "sandbox",
      isLocalMachine: false,
      connectable: input.connectable ?? true,
      item,
      sandbox: {
        state,
        registryState: state,
        frozen,
        summary,
        ownerKind: "user",
        teamOwned: false,
      },
    }),
    { ...DEFAULT_FLAGS, ...input.flags },
  );
}

function project(input: {
  readonly choices: readonly HostChoice[];
  readonly selectedId?: ProjectionInput["selectedId"];
  readonly recentIds?: ProjectionInput["recentIds"];
  readonly search?: ProjectionInput["search"];
  readonly browse?: ProjectionInput["browse"];
  readonly filter?: ProjectionInput["filter"];
  readonly ownerKey?: ProjectionInput["ownerKey"];
}) {
  return projectHostChoices({
    selectedId: null,
    recentIds: [],
    search: "",
    browse: false,
    filter: "all",
    ownerKey: null,
    ...input,
  });
}

describe("hostChoice", () => {
  it("derives readiness and keeps caller action flags", () => {
    const local = hostChoice(
      hostScopeOptionFixture({
        hostId: "local",
        name: "Pro",
        isLocalMachine: true,
      }),
      {
        ...DEFAULT_FLAGS,
        inTask: true,
        immediate: true,
        consequence: "Uses this computer",
      },
    );
    const offline = computer({
      hostId: "offline",
      name: "Offline",
      option: {
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      },
    });
    const burst = sandbox({
      hostId: "agent",
      name: "API smoke test",
      burst: true,
    });

    expect(local).toMatchObject({
      kind: "computer",
      local: true,
      ready: true,
      inTask: true,
      immediate: true,
    });
    expect(offline).toMatchObject({
      kind: "computer",
      offline: true,
      ready: false,
    });
    expect(burst.kind).toBe("agent-sandbox");
  });

  it("keeps one compact state or identity cue and preserves the full consequence", () => {
    const local = hostChoice(
      hostScopeOptionFixture({
        hostId: "local-cue",
        name: "Home Mac",
        isLocalMachine: true,
      }),
      DEFAULT_FLAGS,
    );
    const teamBase = teamComputerOptionFixture("team-cue", false);
    const team = hostChoice({ ...teamBase, name: "Build Mac" }, DEFAULT_FLAGS);
    const offline = computer({
      hostId: "offline-cue",
      name: "Offline Mac",
      option: {
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      },
    });
    const disabled = computer({
      hostId: "disabled-cue",
      name: "Blocked Mac",
      flags: { disabled: true, consequence: "Not available for this action" },
    });
    const refused = computer({
      hostId: "refused-cue",
      name: "Managed Mac",
      flags: { surfaceState: { kind: "refused", word: "Managed elsewhere" } },
    });
    const inert = hostChoice(
      hostScopeOptionFixture({
        hostId: "inert-cue",
        name: "Home Mac",
        isLocalMachine: true,
      }),
      { ...DEFAULT_FLAGS, surfaceState: { kind: "inert" } },
    );
    const viewing = sandbox({
      hostId: "view-cue",
      name: "Sleeping box",
      state: "suspended",
      connectable: false,
      flags: { mode: "view", consequence: "View without waking" },
    });
    const staging = sandbox({
      hostId: "stage-cue",
      name: "Sleeping box",
      state: "suspended",
      connectable: false,
      flags: { mode: "stage", consequence: "Selecting won’t wake it" },
    });

    expect([
      local.compactLabel,
      team.compactLabel,
      computer({ hostId: "remote-cue", name: "Remote Mac" }).compactLabel,
      offline.compactLabel,
      disabled.compactLabel,
      refused.compactLabel,
      inert.compactLabel,
      viewing.compactLabel,
      staging.compactLabel,
    ]).toEqual([
      "This computer",
      "Alpha",
      null,
      "Offline",
      "Unavailable",
      "Managed elsewhere",
      null,
      "Suspended",
      "Stays asleep",
    ]);
    expect(staging.consequence).toBe("Selecting won’t wake it");
  });

  it("keeps a paid wake rate and payer in the immediate label and makes it searchable", () => {
    const waking = sandbox({
      hostId: "paid-sleeper",
      name: "Build box",
      state: "suspended",
      connectable: false,
      flags: {
        mode: "wake",
        immediate: true,
        consequence:
          "Wakes on selection · $1.20 an hour while awake · uses your credits",
      },
    });

    expect(waking).toMatchObject({
      compactLabel: "Suspended",
      wakeLabel: "Wake · $0.12/h · Your credits",
      wakeCue: "Wake",
      consequence:
        "Wakes on selection · $1.20 an hour while awake · uses your credits",
    });
    expect(
      project({ choices: [waking], browse: true, search: "$0.12/h" }).rows.map(
        (row) => row.hostId,
      ),
    ).toEqual(["paid-sleeper"]);

    const disabledWake = sandbox({
      hostId: "blocked-sleeper",
      name: "Blocked box",
      state: "suspended",
      connectable: false,
      flags: {
        immediate: true,
        disabled: true,
        consequence: "Wake unavailable",
      },
    });
    expect(disabledWake.wakeLabel).toBeNull();
  });
});

describe("projectHostChoices shortlist", () => {
  it("bounds the opening rows for 36 offline computers and 230 sandbox alternatives", () => {
    const choices = [
      computer({ hostId: "pro", name: "Pro" }),
      computer({ hostId: "air", name: "Air" }),
      ...Array.from({ length: 36 }, (_, index) =>
        computer({
          hostId: `offline-${index}`,
          name: `Offline ${index}`,
          option: {
            health: {
              state: "offline",
              label: "Offline",
              detail: null,
              tone: "idle",
            },
          },
        }),
      ),
      ...Array.from({ length: 230 }, (_, index) =>
        sandbox({
          hostId: `sandbox-${index}`,
          name: `Sandbox ${index}`,
        }),
      ),
    ];

    const result = project({ choices });
    expect(result.rows.map((row) => row.hostId)).toEqual(["air", "pro"]);
    expect(result.hasMore).toBe(true);
  });

  it("retains a permitted selected exception and never resolves hidden recents", () => {
    const result = project({
      choices: [
        computer({ hostId: "ready", name: "Ready" }),
        computer({
          hostId: "selected",
          name: "Selected",
          option: {
            health: {
              state: "offline",
              label: "Offline",
              detail: null,
              tone: "idle",
            },
          },
        }),
      ],
      selectedId: "selected",
      recentIds: ["hidden-recent"],
    });

    expect(result.rows.map((row) => row.hostId)).toEqual(["ready", "selected"]);
  });

  it("orders task rows, local, then other computers by name, and lists a recent ahead of a neutral computer", () => {
    const result = project({
      choices: [
        computer({ hostId: "neutral-z", name: "Zulu" }),
        computer({
          hostId: "local",
          name: "Local",
          option: { isLocalMachine: true },
        }),
        computer({
          hostId: "task-second",
          name: "Task second",
          flags: { inTask: true },
        }),
        computer({ hostId: "recent", name: "Recent" }),
        computer({
          hostId: "task-first",
          name: "Task first",
          flags: { inTask: true },
        }),
        computer({ hostId: "neutral-a", name: "Alpha" }),
      ],
      recentIds: ["recent"],
    });

    expect(result.rows.map((row) => row.hostId)).toEqual([
      "task-second",
      "task-first",
      "local",
      "recent",
    ]);
    expect(result.hasMore).toBe(true);
    expect(
      project({
        choices: [
          computer({ hostId: "zulu", name: "Zulu" }),
          computer({ hostId: "bravo", name: "Bravo" }),
          computer({ hostId: "alpha", name: "Alpha" }),
        ],
      }).rows.map((row) => row.hostId),
    ).toEqual(["alpha", "bravo", "zulu"]);
  });

  it("keeps the same order whichever host is selected or was chosen recently", () => {
    const choices = [
      computer({ hostId: "tower", name: "Tower" }),
      computer({ hostId: "mini", name: "Mini" }),
      computer({
        hostId: "pro",
        name: "Pro",
        option: { isLocalMachine: true },
      }),
    ];
    for (const { hostId } of choices) {
      expect(
        project({
          choices,
          selectedId: hostId,
          recentIds: [hostId, "tower"],
        }).rows.map((row) => row.hostId),
      ).toEqual(["pro", "mini", "tower"]);
    }
  });

  it("gives a selected host from outside a full shortlist the last slot", () => {
    const choices = ["a", "b", "c", "d", "e", "f"].map((id) =>
      computer({ hostId: id, name: id }),
    );
    expect(
      project({ choices, selectedId: "f" }).rows.map((row) => row.hostId),
    ).toEqual(["a", "b", "c", "f"]);
  });

  it("offers only confirmed sleeping choices when no ready row or selection exists", () => {
    const sleeping = sandbox({
      hostId: "sleeping",
      name: "Sleeping",
      state: "suspended",
      connectable: false,
    });
    const unconfirmed = sandbox({
      hostId: "unconfirmed",
      name: "Unconfirmed",
      state: "suspended",
      connectable: false,
      confirmed: false,
    });
    const frozen = sandbox({
      hostId: "frozen",
      name: "Frozen",
      state: "suspended",
      connectable: false,
      frozen: true,
    });

    expect(
      project({ choices: [sleeping, unconfirmed, frozen] }).rows.map(
        (row) => row.hostId,
      ),
    ).toEqual(["sleeping"]);
    expect(
      project({ choices: [sleeping], selectedId: "removed" }).rows,
    ).toEqual([sleeping]);
    expect(
      project({ choices: [sleeping, frozen], selectedId: frozen.hostId }).rows,
    ).toEqual([frozen]);
  });

  it("keeps an agent sandbox out of the opening rows, recents included, unless it is in the task or selected", () => {
    const own = sandbox({ hostId: "own", name: "Own" });
    const agent = sandbox({ hostId: "agent", name: "Agent", burst: true });
    const taskAgent = sandbox({
      hostId: "task-agent",
      name: "Task agent",
      burst: true,
      flags: { inTask: true },
    });
    const rowsFor = (
      choices: readonly HostChoice[],
      selectedId: string | null,
    ) =>
      project({ choices, selectedId, recentIds: ["agent"] }).rows.map(
        (row) => row.hostId,
      );

    expect(rowsFor([own, agent], null)).toEqual(["own"]);
    expect(rowsFor([own, agent, taskAgent], null)).toEqual([
      "task-agent",
      "own",
    ]);
    expect(rowsFor([own, agent], "agent")).toEqual(["own", "agent"]);
  });

  it("does not offer a sleeping agent sandbox when nothing is ready or selected", () => {
    const sleeping = (hostId: string, burst: boolean) =>
      sandbox({
        hostId,
        name: hostId,
        burst,
        state: "suspended",
        connectable: false,
      });

    expect(
      project({
        choices: [sleeping("agent", true), sleeping("own", false)],
      }).rows.map((row) => row.hostId),
    ).toEqual(["own"]);
  });

  it("deduplicates choices by stable host ID", () => {
    const rows = project({
      choices: [
        computer({ hostId: "same-id", name: "First" }),
        computer({ hostId: "same-id", name: "Second" }),
      ],
    }).rows;
    expect(rows.map((row) => row.name)).toEqual(["First"]);
  });
});

describe("projectHostChoices search and filters", () => {
  const choices = [
    computer({ hostId: "air", name: "Air" }),
    computer({ hostId: "pro", name: "Pro" }),
    computer({
      hostId: "offline",
      name: "Offline Pro",
      option: {
        health: {
          state: "offline",
          label: "Offline",
          detail: null,
          tone: "idle",
        },
      },
    }),
    sandbox({ hostId: "regular-sandbox", name: "API smoke test" }),
    sandbox({ hostId: "agent-sandbox", name: "API smoke test", burst: true }),
  ];

  it("ranks exact matches before prefixes and keeps disabled exact matches visible", () => {
    const disabledExact = computer({
      hostId: "pro-exact",
      name: "Pro",
      flags: { disabled: true, consequence: "Unavailable for this action" },
    });
    const result = project({
      choices: [
        computer({ hostId: "pro-prefix", name: "Program laptop" }),
        disabledExact,
      ],
      browse: true,
      search: "pro",
    });

    expect(result.rows.map((row) => row.hostId)).toEqual([
      "pro-exact",
      "pro-prefix",
    ]);
    expect(result.rows[0].disabled).toBe(true);
  });

  it("normalizes whitespace and case, requires all terms, and filters agent and offline rows", () => {
    expect(
      project({
        choices,
        browse: true,
        search: "  API   SMOKE   test ",
      }).rows.map((row) => row.hostId),
    ).toEqual(["regular-sandbox", "agent-sandbox"]);
    expect(
      project({ choices, browse: true, search: "API absent" }).rows,
    ).toEqual([]);
    expect(
      project({ choices, browse: true, filter: "sandboxes" }).rows.map(
        (row) => row.hostId,
      ),
    ).toEqual(["regular-sandbox", "agent-sandbox"]);
    expect(
      project({ choices, browse: true, filter: "agent-sandboxes" }).rows.map(
        (row) => row.hostId,
      ),
    ).toEqual(["agent-sandbox"]);
    expect(
      project({ choices, browse: true, filter: "offline" }).rows.map(
        (row) => row.hostId,
      ),
    ).toEqual(["offline"]);
  });

  it("lists agent-created sandboxes after every other host, by name within each part", () => {
    const mixed = [
      sandbox({ hostId: "charlie-agent", name: "Charlie", burst: true }),
      computer({ hostId: "delta-computer", name: "Delta" }),
      sandbox({ hostId: "alpha-agent", name: "Alpha", burst: true }),
      sandbox({ hostId: "bravo-sandbox", name: "Bravo" }),
    ];
    const rowsFor = (filter: ProjectionInput["filter"]) =>
      project({ choices: mixed, browse: true, filter }).rows.map(
        (row) => row.hostId,
      );

    expect(rowsFor("all")).toEqual([
      "bravo-sandbox",
      "delta-computer",
      "alpha-agent",
      "charlie-agent",
    ]);
    expect(rowsFor("sandboxes")).toEqual([
      "bravo-sandbox",
      "alpha-agent",
      "charlie-agent",
    ]);
  });

  it("ranks a search by name within each part, so an exact agent sandbox follows another host that only contains the word", () => {
    const result = project({
      choices: [
        sandbox({
          hostId: "agent-contains",
          name: "Another build",
          burst: true,
        }),
        sandbox({ hostId: "agent-exact", name: "Build", burst: true }),
        computer({ hostId: "other-contains", name: "Alpha build" }),
        computer({ hostId: "other-prefix", name: "Build rig" }),
      ],
      search: "build",
    });

    expect(result.rows.map((row) => row.hostId)).toEqual([
      "other-prefix",
      "other-contains",
      "agent-exact",
      "agent-contains",
    ]);
  });

  it("keys same-name teams by ID while showing and searching human owner labels", () => {
    const teamAlpha = teamComputerOptionFixture("alpha-team-host", false);
    const teamBetaBase = teamComputerOptionFixture("beta-team-host", false);
    const teamBetaItem = teamBetaBase.item;
    if (teamBetaItem === null)
      throw new Error("The team computer fixture needs its registry item");
    const teamBeta = {
      ...teamBetaBase,
      item: {
        ...teamBetaItem,
        owner: { kind: "team" as const, id: "team-2", name: "Alpha" },
      },
    };
    const first = hostChoice({ ...teamAlpha, name: "Build" }, DEFAULT_FLAGS);
    const second = hostChoice({ ...teamBeta, name: "Build" }, DEFAULT_FLAGS);

    expect(first.ownerKey).not.toBe(second.ownerKey);
    expect(
      project({
        choices: [first, second],
        browse: true,
        ownerKey: "team:team-a",
      }).rows.map((row) => row.hostId),
    ).toEqual(["alpha-team-host"]);
    const qualified = project({
      choices: [first, second],
      browse: true,
      search: "alpha build",
    }).rows;
    expect(qualified.map((row) => row.hostId)).toEqual([
      "alpha-team-host",
      "beta-team-host",
    ]);
    expect(
      qualified.every(
        (row) =>
          !row.detail?.includes("team-a") && !row.detail?.includes("team-2"),
      ),
    ).toBe(true);
    expect(
      project({ choices: [first], browse: true, search: "team-a" }).rows,
    ).toEqual([]);
  });

  it("distinguishes platform cues from team names after qualifying the whole group", () => {
    const team = teamComputerOptionFixture("team-host", false);
    if (!team.item) throw new Error("Expected a team registry entry");
    const teamItem = team.item;
    const namedTeam = (hostId: string, name: string) =>
      hostChoice(
        {
          ...team,
          hostId,
          name: "Build",
          item: {
            ...teamItem,
            hostId,
            owner: { kind: "team", id: `owner-${hostId}`, name },
          },
        },
        DEFAULT_FLAGS,
      );
    const choices = [
      computer({
        hostId: "linux",
        name: "Build",
        option: { platform: "linux-x64" },
      }),
      computer({
        hostId: "windows",
        name: "Build",
        option: { platform: "win32-x64" },
      }),
      namedTeam("design", "Windows"),
      namedTeam("reserved", "Windows (1)"),
    ];

    const rows = project({ choices, browse: true }).rows;
    expect(rows.map((row) => row.compactLabel)).toEqual([
      "Windows (2)",
      "Linux",
      "Windows (1)",
      "Windows (3)",
    ]);
    expect(
      project({
        choices: choices.toReversed(),
        search: "Windows (3)",
        ownerKey: "personal",
      }).rows.map((row) => row.hostId),
    ).toEqual(["windows"]);
  });

  it("uses platform, last-seen, and registration details to qualify duplicate names", () => {
    const linux = computer({
      hostId: "linux-id",
      name: "Build",
      option: { platform: "linux-x64" },
    });
    const mac = computer({
      hostId: "mac-id",
      name: "Build",
      option: { platform: "darwin-arm64" },
    });
    const linuxRows = project({
      choices: [linux, mac],
      browse: true,
      search: "build linux",
    }).rows;
    expect(linuxRows.map((row) => row.hostId)).toEqual(["linux-id"]);

    const firstBase = teamComputerOptionFixture("first-id", false);
    const secondBase = teamComputerOptionFixture("second-id", false);
    const firstItem = firstBase.item;
    const secondItem = secondBase.item;
    if (firstItem === null || secondItem === null)
      throw new Error("Team computer fixtures need registry items");
    const first = hostChoice(
      {
        ...firstBase,
        name: "Repeated",
        item: {
          ...firstItem,
          createdAt: "2026-10-02T00:00:00.000Z",
          status: {
            ...firstItem.status,
            lastSeenAt: "2026-10-03T00:00:00.000Z",
          },
        },
      },
      DEFAULT_FLAGS,
    );
    const second = hostChoice(
      {
        ...secondBase,
        name: "Repeated",
        item: {
          ...secondItem,
          createdAt: "2026-10-04T00:00:00.000Z",
          status: {
            ...secondItem.status,
            lastSeenAt: "2026-10-05T00:00:00.000Z",
          },
        },
      },
      DEFAULT_FLAGS,
    );
    const datedRows = project({ choices: [first, second], browse: true }).rows;
    expect(datedRows.every((row) => row.detail?.includes("Last seen"))).toBe(
      true,
    );
    expect(datedRows[0].detail).not.toBe(datedRows[1].detail);
    expect(
      datedRows.every((row) => row.compactLabel?.startsWith("Seen ")),
    ).toBe(true);
    const datedCue = datedRows[0].compactLabel;
    if (datedCue === null || datedCue === undefined)
      throw new Error("Expected compact last-seen identity");
    expect(
      project({
        choices: [first, second],
        browse: true,
        search: datedCue,
      }).rows.map((row) => row.hostId),
    ).toEqual([datedRows[0].hostId]);
    expect(datedRows.every((row) => !row.detail?.includes(row.hostId))).toBe(
      true,
    );

    const registeredFirst = hostChoice(
      {
        ...firstBase,
        name: "Repeated registration",
        item: {
          ...firstItem,
          createdAt: "2026-10-02T00:00:00.000Z",
          status: {
            ...firstItem.status,
            lastSeenAt: "2026-10-01T00:00:00.000Z",
          },
        },
      },
      DEFAULT_FLAGS,
    );
    const registeredSecond = hostChoice(
      {
        ...secondBase,
        name: "Repeated registration",
        item: {
          ...secondItem,
          createdAt: "2026-10-04T00:00:00.000Z",
          status: {
            ...secondItem.status,
            lastSeenAt: "2026-10-01T00:00:00.000Z",
          },
        },
      },
      DEFAULT_FLAGS,
    );
    const registeredRows = project({
      choices: [registeredFirst, registeredSecond],
      browse: true,
    }).rows;
    expect(
      registeredRows.every((row) => row.detail?.includes("Registered")),
    ).toBe(true);
    expect(registeredRows[0].detail).not.toBe(registeredRows[1].detail);

    const sameA = hostChoice(
      { ...firstBase, hostId: "ordinal-a", name: "Same display name" },
      DEFAULT_FLAGS,
    );
    const sameB = hostChoice(
      { ...secondBase, hostId: "ordinal-b", name: "Same display name" },
      DEFAULT_FLAGS,
    );
    const ordinalRows = project({ choices: [sameB, sameA], browse: true }).rows;
    expect(ordinalRows.map((row) => row.compactLabel)).toEqual([
      "1 of 2",
      "2 of 2",
    ]);
    expect(
      project({
        choices: [sameB, sameA],
        browse: true,
        search: "1 of 2",
      }).rows.map((row) => row.hostId),
    ).toEqual(["ordinal-a"]);
  });

  it("labels an unknown owner and returns a consistent empty result", () => {
    const unknown = computer({
      hostId: "unknown-id",
      name: "Mystery",
      option: {
        kind: "machine",
        isLocalMachine: true,
        item: null,
        entry: null,
      },
    });
    expect(unknown).toMatchObject({
      ownerKey: "unknown",
      ownerLabel: "Owner unknown",
    });
    expect(
      project({ choices: [unknown], browse: true, search: "owner unknown" })
        .rows,
    ).toMatchObject([{ detail: "This computer" }]);

    const sameNameRemote = computer({
      hostId: "remote-id",
      name: "Mystery",
    });
    expect(
      project({ choices: [unknown, sameNameRemote], browse: true }).rows,
    ).toContainEqual(
      expect.objectContaining({ detail: "Owner unknown · This computer" }),
    );
    expect(
      project({ choices, browse: true, search: "nothing matches" }),
    ).toEqual({ rows: [], hasMore: false });
  });
});
