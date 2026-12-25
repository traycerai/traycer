import { describe, expect, it } from "vitest";
import {
  TEAM,
  computerOption,
  newTaskFacts,
  sandboxOption,
} from "@/lib/composer/__tests__/new-task-host-fixture";
import { newBotHost } from "@/lib/composer/new-bot-host";

/**
 * The order for the first bot of a new task (`team: null`): it takes the
 * team of the host it starts on, so no team's host is held against it, except
 * that only the person's own hosts are ever chosen by the order itself.
 */
describe("the host a new task starts on", () => {
  it("is the serving computer even when a team owns it", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [
          computerOption("team-mac", "team", true),
          computerOption("my-mac", "me", false),
        ],
        servingHostId: "team-mac",
        unleased: [],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({ hostId: "team-mac", tier: "effective" });
  });

  it("passes over a team's other computer and sandbox for the person's own", () => {
    const hosts = [
      computerOption("team-box", "team", false),
      sandboxOption("team-sbx", "awake", "team", false),
      sandboxOption("my-sbx", "awake", "me", false),
    ];

    expect(
      newBotHost(
        newTaskFacts({
          hosts,
          servingHostId: null,
          unleased: [],
          overrides: {},
        }),
      ),
    ).toMatchObject({ hostId: "my-sbx", tier: "sandbox" });
    expect(
      newBotHost(
        newTaskFacts({
          hosts: hosts.slice(0, 2),
          servingHostId: null,
          unleased: [],
          overrides: {},
        }),
      ),
    ).toMatchObject({ hostId: null, none: true });
  });

  it("passes over another person's computer", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [computerOption("their-mac", "other", false)],
        servingHostId: null,
        unleased: [],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({ hostId: null, none: true });
  });

  it("keeps this machine while it starts, and moves to an awake sandbox once the start is given up", () => {
    const hosts = [
      computerOption("this-mac", "me", true),
      sandboxOption("my-sbx", "awake", "me", false),
    ];
    const starting = newTaskFacts({
      hosts,
      servingHostId: null,
      unleased: ["this-mac"],
      overrides: { thisComputerStarting: true },
    });

    expect(newBotHost(starting)).toMatchObject({
      hostId: "this-mac",
      tier: "computer",
    });
    expect(
      newBotHost({ ...starting, thisComputerStarting: false }),
    ).toMatchObject({ hostId: "my-sbx", tier: "sandbox" });
  });

  it("is an awake sandbox when no computer is ready, and starts no new one", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [
          computerOption("my-mac", "me", true),
          sandboxOption("my-sbx", "awake", "me", false),
        ],
        servingHostId: null,
        unleased: ["my-mac"],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({
      hostId: "my-sbx",
      onSandbox: true,
      none: false,
    });
  });

  it("answers none for a sleeping sandbox, so it is never woken", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [sandboxOption("my-sbx", "suspended", "me", false)],
        servingHostId: null,
        unleased: [],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({ hostId: null, none: true });
  });

  it("names a waking sandbox of its own, which gives no 'New sandbox'", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [sandboxOption("my-sbx", "resuming", "me", false)],
        servingHostId: null,
        unleased: [],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({
      hostId: "my-sbx",
      tier: "sandbox",
      holdable: false,
      none: false,
    });
  });

  it("never takes a sandbox an agent created", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [sandboxOption("agent-sbx", "awake", "me", true)],
        servingHostId: null,
        unleased: [],
        overrides: {},
      }),
    );

    expect(answer).toMatchObject({ hostId: null, none: true });
  });

  it("names no other host beneath a staged sandbox, so an awake one does not take what is sent to it", () => {
    const answer = newBotHost(
      newTaskFacts({
        hosts: [sandboxOption("my-sbx", "awake", "me", false)],
        servingHostId: null,
        unleased: [],
        overrides: { stagedAhead: true },
      }),
    );

    expect(answer).toMatchObject({ hostId: null, tier: null });
  });

  describe("when the serving computer runs an older Traycer", () => {
    const serving = computerOption("old-mac", "me", true);
    const older = { olderHostIds: new Set(["old-mac"]) };

    it("stays on it when nothing else is ready, for Send to say it must be updated", () => {
      const answer = newBotHost(
        newTaskFacts({
          hosts: [serving],
          servingHostId: "old-mac",
          unleased: [],
          overrides: older,
        }),
      );

      expect(answer).toMatchObject({
        hostId: "old-mac",
        tier: "effective",
        none: false,
      });
    });

    it.each([
      [
        "another own computer",
        computerOption("new-mac", "me", false),
        "computer",
      ],
      [
        "an awake sandbox",
        sandboxOption("my-sbx", "awake", "me", false),
        "sandbox",
      ],
    ] as const)("gives way to %s that is ready", (_name, other, tier) => {
      const answer = newBotHost(
        newTaskFacts({
          hosts: [serving, other],
          servingHostId: "old-mac",
          unleased: [],
          overrides: older,
        }),
      );

      expect(answer).toMatchObject({ hostId: other.hostId, tier });
    });

    it("names no host for a task with a team and nothing else", () => {
      const answer = newBotHost(
        newTaskFacts({
          hosts: [serving],
          servingHostId: "old-mac",
          unleased: [],
          overrides: { ...older, team: { kind: "read", teamId: TEAM } },
        }),
      );

      expect(answer.hostId).toBeNull();
    });
  });
});
