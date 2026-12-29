import { describe, expect, it } from "vitest";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  newBotHost,
  type NewBotHostAnswer,
  type NewBotHostFacts,
} from "@/lib/composer/new-bot-host";
import {
  OTHER_TEAM_ID,
  TEAM_ID,
  TEAM_READ,
  computerRow,
  leasesOf,
  newBotFacts,
  sandboxRow,
} from "./new-bot-host-fixture";

const OWN = { kind: "own" } as const;
const TEAM = { kind: "team", teamId: TEAM_ID } as const;
const OTHER_TEAM = { kind: "team", teamId: OTHER_TEAM_ID } as const;
const STRANGER = { kind: "other-user" } as const;

function computer(
  hostId: string,
  owner: Parameters<typeof computerRow>[1]["owner"],
): HostScopeOption {
  return computerRow(hostId, { owner, local: false, offline: false });
}

function thisMachine(hostId: string): HostScopeOption {
  return computerRow(hostId, { owner: OWN, local: true, offline: false });
}

function awake(
  hostId: string,
  owner: Parameters<typeof sandboxRow>[1]["owner"],
): HostScopeOption {
  return sandboxRow(hostId, {
    owner,
    state: "awake",
    summary: {},
    frozen: false,
  });
}

function asleep(hostId: string): HostScopeOption {
  return sandboxRow(hostId, {
    owner: OWN,
    state: "suspended",
    summary: {},
    frozen: false,
  });
}

function waking(
  hostId: string,
  state: "starting" | "resuming",
): HostScopeOption {
  return sandboxRow(hostId, { owner: OWN, state, summary: {}, frozen: false });
}

function answer(facts: Partial<NewBotHostFacts>): NewBotHostAnswer {
  return newBotHost(newBotFacts(facts));
}

describe("newBotHost tiers", () => {
  it("answers the host the person last started a bot on, ahead of the serving computer", () => {
    expect(
      answer({
        hosts: [computer("serving", OWN), computer("last", OWN)],
        leases: leasesOf("ready", "serving", "last"),
        servingHostId: "serving",
        lastUsedHostId: "last",
      }),
    ).toMatchObject({ hostId: "last", tier: "last-used" });
  });

  it("takes the serving computer on the app's word, whatever its lease reads", () => {
    expect(
      answer({
        hosts: [computer("serving", OWN), computer("other", OWN)],
        leases: leasesOf("connecting", "serving"),
        servingHostId: "serving",
      }),
    ).toMatchObject({ hostId: "serving", tier: "effective" });
  });

  it.each([
    {
      task: "a person's",
      team: { kind: "read", teamId: null } as const,
      expected: ["this", "own-a", "own-b", null],
    },
    {
      task: "a team's",
      team: TEAM_READ,
      expected: ["team-a", "team-a", "team-a", "team-a"],
    },
  ])(
    "goes from this machine to the other computers of $task task's owner, by name",
    ({ team, expected }) => {
      const hosts = [
        computer("team-a", TEAM),
        computer("own-b", OWN),
        computer("own-a", OWN),
        thisMachine("this"),
      ];
      const leases = leasesOf("ready", "team-a", "own-b", "own-a", "this");
      const pick = (without: readonly string[]): string | null =>
        answer({
          leases,
          team,
          hosts: hosts.filter((host) => !without.includes(host.hostId)),
        }).hostId;

      expect([
        pick([]),
        pick(["this"]),
        pick(["this", "own-a"]),
        pick(["this", "own-a", "own-b"]),
      ]).toEqual(expected);
    },
  );

  it("goes from a ready computer to one in an expected restart, then to a sandbox", () => {
    const hosts = [
      computer("restarting", OWN),
      computer("ready", OWN),
      awake("sandbox", OWN),
    ];
    const leases = [
      ...leasesOf("restarting-expected", "restarting"),
      ...leasesOf("ready", "ready", "sandbox"),
    ];
    const pick = (without: readonly string[]): string | null =>
      answer({
        hosts: hosts.filter((host) => !without.includes(host.hostId)),
        leases,
      }).hostId;

    expect([pick([]), pick(["ready"]), pick(["ready", "restarting"])]).toEqual([
      "ready",
      "restarting",
      "sandbox",
    ]);
  });

  it.each([
    { owner: OWN, team: { kind: "read", teamId: null } as const },
    { owner: TEAM, team: TEAM_READ },
  ])(
    "lets a sandbox the task has a chat on go first, for a $owner.kind owner",
    ({ owner, team }) => {
      const hosts = [awake("b-box", owner), awake("a-box", owner)];
      const base = {
        hosts,
        leases: leasesOf("ready", "b-box", "a-box"),
        team,
      };

      expect(answer(base).hostId).toBe("a-box");
      expect(answer({ ...base, taskHostIds: new Set(["b-box"]) }).hostId).toBe(
        "b-box",
      );
    },
  );

  it("answers none, with nothing unread, when no host can take the bot", () => {
    expect(answer({ hosts: [asleep("asleep")] })).toMatchObject({
      hostId: null,
      tier: null,
      none: true,
    });
  });
});

describe("newBotHost skips a host that cannot take the bot now", () => {
  it.each([
    {
      why: "its lease is dead",
      host: computer("last", OWN),
      leases: leasesOf("dead", "last"),
    },
    {
      why: "its row is offline",
      host: computerRow("last", { owner: OWN, local: false, offline: true }),
      leases: leasesOf("ready", "last"),
    },
    {
      why: "it is a sleeping sandbox",
      host: asleep("last"),
      leases: leasesOf("ready", "last"),
    },
  ])("the last-used host when $why", ({ host, leases }) => {
    expect(
      answer({
        hosts: [host, computer("fallback", OWN)],
        leases: [...leases, ...leasesOf("ready", "fallback")],
        lastUsedHostId: "last",
      }),
    ).toMatchObject({ hostId: "fallback", tier: "computer" });
  });

  it("an older Traycer in every tier", () => {
    const hosts = [
      computer("last", OWN),
      computer("serving", OWN),
      thisMachine("this"),
      computer("other", OWN),
      awake("sandbox", OWN),
    ];
    const facts = {
      hosts,
      leases: leasesOf("ready", "last", "serving", "this", "other", "sandbox"),
      lastUsedHostId: "last",
      servingHostId: "serving",
    };
    const older: string[] = [];
    const answers: (string | null)[] = [];
    for (const hostId of ["last", "serving", "this", "other", "sandbox"]) {
      older.push(hostId);
      answers.push(answer({ ...facts, olderHostIds: new Set(older) }).hostId);
    }

    expect(answers).toEqual(["serving", "this", "other", "sandbox", null]);
  });

  it("a sandbox this window created and has not finished setting up, in tier 1 and tier 3", () => {
    const hosts = [awake("new", OWN), awake("old", OWN)];
    const facts = {
      hosts,
      leases: leasesOf("ready", "new", "old"),
      unfinishedSandboxHostIds: new Set(["new"]),
    };

    expect(answer({ ...facts, lastUsedHostId: "new" }).hostId).toBe("old");
    expect(answer({ ...facts, hosts: [hosts[0]] })).toMatchObject({
      hostId: null,
      none: true,
    });
  });

  it("a sandbox still being set up is not the answer when the app says it serves", () => {
    const hosts = [awake("new", OWN), awake("old", OWN)];

    expect(
      answer({
        hosts,
        leases: leasesOf("ready", "new", "old"),
        servingHostId: "new",
        unfinishedSandboxHostIds: new Set(["new"]),
      }),
    ).toMatchObject({ hostId: "old", tier: "sandbox" });
  });

  it("an agent's sandbox and the Automations host, even as the last used", () => {
    const agent = sandboxRow("agent", {
      owner: OWN,
      state: "awake",
      summary: { burst: true },
      frozen: false,
    });
    const automations = sandboxRow("automations", {
      owner: OWN,
      state: "awake",
      summary: { kind: "automation" },
      frozen: false,
    });

    expect(
      answer({
        hosts: [agent, automations, awake("person", OWN)],
        leases: leasesOf("ready", "agent", "automations", "person"),
        lastUsedHostId: "agent",
      }),
    ).toMatchObject({ hostId: "person", tier: "sandbox" });
  });

  it("a frozen sandbox", () => {
    expect(
      answer({
        hosts: [
          sandboxRow("frozen", {
            owner: OWN,
            state: "awake",
            summary: {},
            frozen: true,
          }),
        ],
        leases: leasesOf("ready", "frozen"),
      }).hostId,
    ).toBeNull();
  });
});

describe("newBotHost keeps a host that is on its way back", () => {
  it("a last-used computer in an expected restart, ahead of a ready one", () => {
    expect(
      answer({
        hosts: [computer("last", OWN), computer("ready", OWN)],
        leases: [
          ...leasesOf("restarting-expected", "last"),
          ...leasesOf("ready", "ready"),
        ],
        lastUsedHostId: "last",
      }),
    ).toMatchObject({ hostId: "last", tier: "last-used" });
  });

  it("this machine through its first start, but not once the app stops waiting", () => {
    const facts = {
      hosts: [thisMachine("this"), awake("sandbox", OWN)],
      leases: [
        ...leasesOf("connecting", "this"),
        ...leasesOf("ready", "sandbox"),
      ],
      localHostId: "this",
    };

    expect(answer({ ...facts, thisComputerStarting: true })).toMatchObject({
      hostId: "this",
      tier: "computer",
    });
    expect(answer({ ...facts, thisComputerStarting: false })).toMatchObject({
      hostId: "sandbox",
      tier: "sandbox",
    });
  });

  it("a watched computer whose lease only reads connecting is not an answer", () => {
    const facts = {
      hosts: [computer("other", OWN)],
      leases: leasesOf("connecting", "other"),
    };

    expect(
      answer({ ...facts, returnWatchHostIds: ["other"] }).hostId,
    ).toBeNull();
    expect(answer(facts).hostId).toBe("other");
  });

  it("a sandbox that is starting or resuming, after the awake ones, and never held", () => {
    const hosts = [
      waking("starting", "starting"),
      waking("resuming", "resuming"),
    ];
    const leases = leasesOf("ready", "starting", "resuming");

    expect(answer({ hosts, leases })).toMatchObject({
      hostId: "resuming",
      tier: "sandbox",
      holdable: false,
      settled: false,
      none: false,
    });
    expect(
      answer({
        hosts: [...hosts, awake("awake", OWN)],
        leases: [...leases, ...leasesOf("ready", "awake")],
      }).hostId,
    ).toBe("awake");
  });
});

describe("newBotHost allows only the hosts this task may use", () => {
  it("a team's computer and sandbox only when the task is on that team", () => {
    const hosts = [computer("team-pc", TEAM), awake("team-box", TEAM)];
    const leases = leasesOf("ready", "team-pc", "team-box");
    const on = (team: NewBotHostFacts["team"]): string | null =>
      answer({ hosts, leases, team }).hostId;

    expect([
      on(TEAM_READ),
      on({ kind: "read", teamId: OTHER_TEAM_ID }),
      on({ kind: "read", teamId: null }),
      on({ kind: "unknown" }),
    ]).toEqual(["team-pc", null, null, null]);
  });

  it("no computer of the person's own in a team's task, even the last used and serving one", () => {
    const facts = {
      hosts: [computer("own", OWN), awake("own-box", OWN)],
      leases: leasesOf("ready", "own", "own-box"),
      lastUsedHostId: "own",
      servingHostId: "own",
      team: TEAM_READ,
    };

    expect(answer(facts).hostId).toBeNull();
  });

  it("another person's host, never", () => {
    expect(
      answer({
        hosts: [computer("theirs", STRANGER), awake("their-box", OTHER_TEAM)],
        leases: leasesOf("ready", "theirs", "their-box"),
        lastUsedHostId: "theirs",
        servingHostId: "theirs",
        team: TEAM_READ,
      }).hostId,
    ).toBeNull();
  });

  it("waits for a team still being read, without passing over to none or settling", () => {
    const facts = {
      hosts: [computer("team-pc", TEAM), computer("own", OWN)],
      leases: leasesOf("ready", "team-pc", "own"),
      lastUsedHostId: "team-pc",
      team: { kind: "pending" } as const,
    };

    expect(answer(facts)).toMatchObject({
      hostId: "own",
      settled: false,
      ownerRead: false,
      holdable: false,
    });
    expect(answer({ ...facts, hosts: [facts.hosts[0]] })).toMatchObject({
      hostId: null,
      none: false,
    });
  });

  it("a team's last-used host once the team is read, and a team already known not to hold it", () => {
    const facts = {
      hosts: [computer("team-pc", TEAM), computer("own", OWN)],
      leases: leasesOf("ready", "team-pc", "own"),
      lastUsedHostId: "team-pc",
    };

    expect(answer({ ...facts, team: TEAM_READ })).toMatchObject({
      hostId: "team-pc",
      tier: "last-used",
      settled: true,
    });
    expect(
      answer({ ...facts, team: { kind: "read", teamId: null } }).hostId,
    ).toBe("own");
  });

  it("the serving computer too, when it is a team's and the task is not", () => {
    expect(
      answer({
        hosts: [computer("serving", TEAM), computer("own", OWN)],
        leases: leasesOf("ready", "serving", "own"),
        servingHostId: "serving",
        team: { kind: "read", teamId: null },
      }),
    ).toMatchObject({ hostId: "own", tier: "computer" });
  });
});

describe("newBotHost with this machine's owner", () => {
  const unlabelled = computerRow("this", {
    owner: OWN,
    local: true,
    offline: false,
  });
  const unknownOwner: HostScopeOption = {
    ...unlabelled,
    kind: null,
    item: null,
  };
  const facts = {
    hosts: [unknownOwner],
    leases: leasesOf("ready", "this"),
  };

  it("shows it while the owner is being read, unheld, and Send waits", () => {
    expect(answer({ ...facts, ownersRead: false })).toMatchObject({
      hostId: "this",
      ownerRead: false,
      holdable: false,
      settled: false,
      thisComputerAllowed: true,
    });
  });

  it("uses it as it is once that read has failed", () => {
    expect(answer({ ...facts, ownersRead: true })).toMatchObject({
      hostId: "this",
      ownerRead: true,
      holdable: true,
    });
  });

  it("never takes another computer whose owner is not known", () => {
    expect(
      answer({
        hosts: [{ ...unknownOwner, isLocalMachine: false }],
        leases: leasesOf("ready", "this"),
        ownersRead: true,
      }).hostId,
    ).toBeNull();
  });

  it("names a team's machine as foreign once the task is known not to be on that team", () => {
    const machine = computerRow("this", {
      owner: TEAM,
      local: true,
      offline: false,
    });
    const base = { hosts: [machine], leases: leasesOf("ready", "this") };

    expect(
      answer({ ...base, team: { kind: "read", teamId: null } }),
    ).toMatchObject({
      hostId: null,
      foreignHostId: "this",
      thisComputerAllowed: false,
    });
    expect(answer({ ...base, team: TEAM_READ })).toMatchObject({
      hostId: "this",
      foreignHostId: null,
    });
    expect(answer({ ...base, team: { kind: "unknown" } })).toMatchObject({
      foreignHostId: null,
      thisComputerAllowed: false,
    });
  });
});

describe("newBotHost flags", () => {
  const ready = {
    hosts: [computer("pc", OWN)],
    leases: leasesOf("ready", "pc"),
  };

  it("is settled once the chats, the sandbox list and the team have answered", () => {
    expect(answer(ready)).toMatchObject({ settled: true, holdable: true });
  });

  it.each([
    { why: "the task's chats are unread", facts: { chatsRead: false } },
    { why: "the sandbox list is in flight", facts: { sandboxList: "pending" } },
  ] as const)("is holdable but not settled while $why", ({ facts }) => {
    expect(answer({ ...ready, ...facts })).toMatchObject({
      hostId: "pc",
      holdable: true,
      settled: false,
    });
  });

  it("is holdable but not settled for an own sandbox while the owners list is unread, then settled once read", () => {
    const ownSandbox = {
      hosts: [awake("box", OWN)],
      leases: leasesOf("ready", "box"),
      chatsRead: true,
      sandboxList: "read" as const,
    };

    expect(answer({ ...ownSandbox, ownersRead: false })).toMatchObject({
      hostId: "box",
      ownerRead: true,
      holdable: true,
      settled: false,
    });
    expect(answer({ ...ownSandbox, ownersRead: true })).toMatchObject({
      hostId: "box",
      ownerRead: true,
      holdable: true,
      settled: true,
    });
  });

  it("is settled when the sandbox list failed, but never answers none then", () => {
    expect(answer({ ...ready, sandboxList: "failed" }).settled).toBe(true);
    expect(
      answer({ hosts: [asleep("asleep")], sandboxList: "pending" }).none,
    ).toBe(false);
    expect(
      answer({ hosts: [asleep("asleep")], sandboxList: "failed" }).none,
    ).toBe(false);
  });

  it("says an answer on a sandbox is on one", () => {
    expect(
      answer({
        hosts: [awake("box", OWN)],
        leases: leasesOf("ready", "box"),
      }).onSandbox,
    ).toBe(true);
    expect(answer(ready).onSandbox).toBe(false);
  });
});

describe("newBotHost with a sandbox staged ahead", () => {
  it("answers only the serving computer, whatever else could take the bot", () => {
    const facts = {
      hosts: [
        computer("last", OWN),
        computer("serving", OWN),
        awake("box", OWN),
      ],
      leases: leasesOf("ready", "last", "serving", "box"),
      lastUsedHostId: "last",
      stagedAhead: true,
    };

    expect(answer({ ...facts, servingHostId: "serving" })).toMatchObject({
      hostId: "serving",
      tier: "effective",
      holdable: false,
      settled: false,
      none: false,
    });
    expect(answer({ ...facts, servingHostId: null })).toMatchObject({
      hostId: null,
      tier: null,
      none: false,
    });
  });

  it("still says none when nothing can take the bot and a sandbox is staged, and not when a host could", () => {
    const none = answer({
      hosts: [asleep("asleep")],
      stagedAhead: true,
    });
    const couldTake = answer({
      hosts: [computer("pc", OWN)],
      leases: leasesOf("ready", "pc"),
      stagedAhead: true,
      servingHostId: "pc",
    });

    expect(none).toMatchObject({
      hostId: null,
      none: true,
      holdable: false,
      settled: false,
    });
    expect(couldTake).toMatchObject({ hostId: "pc", none: false });
  });
});

describe("newBotHost with this machine's first start", () => {
  const facts = {
    hosts: [thisMachine("this")],
    localHostId: "this",
    thisComputerStarting: true,
  };

  it("keeps this machine while it starts, and lets it go once its lease is dead", () => {
    expect(
      answer({ ...facts, leases: leasesOf("connecting", "this") }).hostId,
    ).toBe("this");
    expect(answer({ ...facts, leases: leasesOf("dead", "this") }).hostId).toBe(
      null,
    );
  });
});

describe("newBotHost when the serving computer is not listed yet", () => {
  const facts = {
    hosts: [computer("ready", OWN), computer("last", OWN)],
    leases: leasesOf("ready", "ready", "last"),
    servingHostId: "unlisted",
  };

  it("still prefers a ready last-used host", () => {
    expect(answer({ ...facts, lastUsedHostId: "last" })).toMatchObject({
      hostId: "last",
      tier: "last-used",
    });
  });

  it("otherwise answers the serving host unread and unheld, even with another computer ready", () => {
    expect(answer(facts)).toMatchObject({
      hostId: "unlisted",
      tier: "effective",
      ownerRead: false,
      holdable: false,
      settled: false,
      none: false,
    });
  });
});
