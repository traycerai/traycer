import { describe, expect, it } from "vitest";
import type { EnvironmentStatusResponseV11 } from "@traycer/protocol/host/environment-schemas";
import {
  environmentPickerModel,
  hostRunsPersonal,
  isStaleLocalPick,
  localPickerRow,
  personalSubtitle,
  unresolvedSetupText,
  type EnvironmentPickerModel,
} from "@/components/settings/environment/environment-picker-model";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import type { NegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import {
  PERSONAL_PICK,
  UNRESOLVED_PICK,
} from "@/lib/settings-environment-pages";

/** Personal's host list has not answered, and the account has no other hosts. */
const PERSONAL_LIST_UNANSWERED = {
  running: { state: "loading", hosts: [], unreadListedHostId: null },
  accountHosts: [],
  leases: [],
} as const;

const awayComputer = (hostId: string, name: string) =>
  hostScopeOptionFixture({
    hostId,
    name,
    isLocalMachine: false,
    isActive: false,
    connectable: false,
    health: {
      state: "offline",
      label: "Offline",
      detail: null,
      tone: "idle",
    },
  });

const V11 = { major: 1, minor: 1 } as const;
const V10 = { major: 1, minor: 0 } as const;

const OLD_LAPTOP = { hostId: "old", name: "Old laptop", teamOwned: false };

const awaiting = environmentStatusFixture({
  principal: null,
  planes: { records: "local", broker: "local", room: "local" },
  setup: { stage: "moving_settings", state: "awaiting_consent" },
});
const partlyMoved = environmentStatusFixture({
  principal: null,
  planes: { records: "moved", broker: "local", room: "local" },
  pendingUploads: [
    {
      uploadId: "u1",
      kind: "secret",
      key: "k",
      os: "macos",
      queuedAt: 1,
      receipt: "pending",
      code: null,
    },
  ],
  setup: { stage: "moving_settings", state: "running" },
  // No consent while a move runs: the status serves the migration
  // MARKER's consent and the host writes that marker only once the upload
  // has finished (`traycer-host/.../migration/migrator.ts`, step 5). A
  // fixture that sets it here invites a reader to key on it.
});
const partlyMovedStopped = {
  ...partlyMoved,
  setup: { stage: "moving_settings", state: "stalled" },
} as const;
const applyingStalled = environmentStatusFixture({
  principal: null,
  planes: { records: "moved", broker: "moved", room: "moved" },
  setup: { stage: "applying", state: "stalled" },
});

describe("localPickerRow", () => {
  it("gives an awaiting_consent host the not-moved row with Move to Personal", () => {
    expect(localPickerRow(OLD_LAPTOP, awaiting, V11)).toEqual({
      kind: "local",
      hostId: "old",
      name: "Old laptop",
      subtitle: "its own settings, not in Personal yet",
      verb: "move_to_personal",
      needsUpdate: false,
      defaultsToLocal: true,
    });
    expect(unresolvedSetupText(awaiting)).toBeNull();
  });

  it("does not offer a Local row for a team-owned computer with local planes", () => {
    const teamStatus = environmentStatusFixture({
      principal: { kind: "team", teamName: "Designers" },
      planes: { records: "local", broker: "local", room: "local" },
    });

    expect(localPickerRow(OLD_LAPTOP, teamStatus, V11)).toBeNull();
    expect(
      environmentPickerModel({
        ...PERSONAL_LIST_UNANSWERED,
        hosts: [OLD_LAPTOP],
        statuses: statusMap([["old", teamStatus]]),
        versions: new Map([["old", V11]]),
        windowHostId: "old",
      }).localRows,
    ).toEqual([]);
  });

  it("keeps an unresolved setup computer selectable after its settings moved", () => {
    expect(localPickerRow(OLD_LAPTOP, applyingStalled, V11)).toEqual({
      kind: "setup",
      hostId: "old",
      name: "Old laptop",
      subtitle: "Setup stopped while applying your settings.",
      verb: null,
      needsUpdate: false,
      defaultsToLocal: true,
    });
    expect(hostRunsPersonal(OLD_LAPTOP, applyingStalled, V11)).toBe(false);
  });

  it("gives a host with a plane still local the partly-moved row", () => {
    const row = localPickerRow(OLD_LAPTOP, partlyMovedStopped, V11);
    expect(row).toMatchObject({
      subtitle: "partly in Personal",
      verb: "finish_moving",
      needsUpdate: false,
      defaultsToLocal: false,
    });
  });

  it("gives a host with no plane of its own left no row, whatever setup says", () => {
    const status = environmentStatusFixture({
      setup: { stage: "moving_settings", state: "running" },
    });
    expect(localPickerRow(OLD_LAPTOP, status, V11)).toBeNull();
  });

  it.each<[string, NegotiatedMethodVersion]>([
    ["negotiated at 1.0", V10],
    ["absent from the host's methods", false],
  ])(
    "greys a host with environment.status %s that has not reached applying",
    (_label, version) => {
      const status = environmentStatusFixture({
        principal: null,
        setup: { stage: "moving_settings", state: "running" },
      });
      expect(localPickerRow(OLD_LAPTOP, status, version)).toEqual({
        kind: "local",
        hostId: "old",
        name: "Old laptop",
        subtitle: "Update to view these settings.",
        verb: null,
        needsUpdate: true,
        defaultsToLocal: false,
      });
    },
  );

  it("greys an old host that has not answered, or has no setup at all", () => {
    expect(localPickerRow(OLD_LAPTOP, null, V10)?.needsUpdate).toBe(true);
    expect(
      localPickerRow(OLD_LAPTOP, environmentStatusFixture({ setup: null }), V10)
        ?.needsUpdate,
    ).toBe(true);
  });

  it("gives an applied 1.0 host no row", () => {
    const applied = environmentStatusFixture({
      setup: { stage: "applying", state: "running" },
    });
    expect(localPickerRow(OLD_LAPTOP, applied, V10)).toBeNull();
    const done = environmentStatusFixture({
      setup: { stage: "done", state: "done" },
    });
    expect(localPickerRow(OLD_LAPTOP, done, V10)).toBeNull();
  });

  it("gives a host that has not negotiated yet, or not answered, no row", () => {
    expect(localPickerRow(OLD_LAPTOP, awaiting, null)?.verb).toBe(
      "move_to_personal",
    );
    expect(localPickerRow(OLD_LAPTOP, null, V11)).toBeNull();
    expect(localPickerRow(OLD_LAPTOP, null, null)).toBeNull();
  });
});

describe("personalSubtitle", () => {
  it("names up to two hosts and counts the rest", () => {
    expect(personalSubtitle([])).toBe(
      "your settings · not on any computer or sandbox",
    );
    expect(personalSubtitle(["MacBook Pro"])).toBe(
      "your settings · on MacBook Pro",
    );
    expect(personalSubtitle(["MacBook Pro", "dev-box"])).toBe(
      "your settings · on MacBook Pro, dev-box",
    );
    expect(personalSubtitle(["a", "b", "c", "d", "e"])).toBe(
      "your settings · on a, b and 3 more",
    );
  });
});

function statusMap(
  entries: ReadonlyArray<[string, EnvironmentStatusResponseV11 | null]>,
): ReadonlyMap<string, EnvironmentStatusResponseV11 | null> {
  return new Map(entries);
}

describe("environmentPickerModel", () => {
  const personalHost = environmentStatusFixture({
    principal: { kind: "personal" },
  });

  it("gives a computer that has a Local row its own row", () => {
    const model = environmentPickerModel({
      ...PERSONAL_LIST_UNANSWERED,
      hosts: [
        { hostId: "a", name: "MacBook Pro", teamOwned: false },
        { hostId: "b", name: "dev-box", teamOwned: false },
        { hostId: "c", name: "nas", teamOwned: false },
        { hostId: "old", name: "Old laptop", teamOwned: false },
      ],
      statuses: statusMap([
        ["a", personalHost],
        ["b", personalHost],
        ["c", personalHost],
        ["old", awaiting],
      ]),
      versions: new Map([
        ["a", V11],
        ["b", V11],
        ["c", V11],
        ["old", V11],
      ]),
      windowHostId: "a",
    });
    expect(model.localRows.map((row) => row.hostId)).toEqual(["old"]);
  });

  it("defaults to the Local row only for this window's own host", () => {
    const input = {
      hosts: [OLD_LAPTOP, { hostId: "other", name: "Other", teamOwned: false }],
      statuses: statusMap([
        ["old", awaiting],
        ["other", awaiting],
      ]),
      versions: new Map([
        ["old", V11],
        ["other", V11],
      ]),
      // Personal's list has answered, and an away computer is listed too: the
      // window's own host still decides.
      running: { state: "ready" as const, hosts: [], unreadListedHostId: null },
      accountHosts: [awayComputer("away", "Away")],
      leases: [],
    };
    expect(
      environmentPickerModel({
        ...input,
        windowHostId: "old",
      }).defaultPick,
    ).toEqual({ kind: "local", hostId: "old", hostName: "Old laptop" });
    expect(
      environmentPickerModel({
        ...input,
        windowHostId: "elsewhere",
      }).defaultPick,
    ).toEqual(UNRESOLVED_PICK);
    expect(
      environmentPickerModel({
        ...input,
        windowHostId: null,
      }).defaultPick,
    ).toEqual({ kind: "local", hostId: "old", hostName: "Old laptop" });
  });

  describe("with no computer serving this window", () => {
    const accountHosts = [
      awayComputer("x", "Away X"),
      awayComputer("y", "Away Y"),
    ];
    const listed = (hostIds: readonly string[]) => ({
      state: "ready" as const,
      hosts: hostIds.map((hostId) => ({ hostId, kind: "personal" as const })),
      unreadListedHostId: null,
    });
    const input = {
      hosts: [],
      statuses: statusMap([]),
      versions: new Map<string, NegotiatedMethodVersion>(),
      windowHostId: null,
      accountHosts,
      leases: [],
    };

    it("opens on the first computer that runs its own settings when no computer runs Personal", () => {
      const model = environmentPickerModel({
        ...input,
        running: listed([]),
      });

      expect(model.localRows.map((row) => row.hostId)).toEqual(["x", "y"]);
      expect(model.defaultPick).toEqual({
        kind: "local",
        hostId: "x",
        hostName: "Away X",
      });
    });

    it("opens on Personal when a computer runs it", () => {
      expect(
        environmentPickerModel({ ...input, running: listed(["z"]) })
          .defaultPick,
      ).toEqual(PERSONAL_PICK);
    });

    it("opens on Personal when only a sandbox runs it", () => {
      // Sandboxes count: Personal's settings are on a host, so no computer's own
      // settings are the account's.
      const onSandbox = {
        state: "ready" as const,
        hosts: [{ hostId: "sbx", kind: "sandbox" as const }],
        unreadListedHostId: null,
      };
      expect(
        environmentPickerModel({ ...input, running: onSandbox }).defaultPick,
      ).toEqual(PERSONAL_PICK);
    });

    it("waits while Personal's list has not answered", () => {
      const model = environmentPickerModel({
        ...input,
        running: { state: "loading", hosts: [], unreadListedHostId: null },
      });

      expect(model.localRows).toEqual([]);
      expect(model.defaultPick).toEqual(UNRESOLVED_PICK);
    });

    it("skips a computer that needs an update for the next one", () => {
      const model = environmentPickerModel({
        ...input,
        hosts: [OLD_LAPTOP],
        statuses: statusMap([["old", awaiting]]),
        versions: new Map([["old", V10]]),
        running: listed([]),
      });

      expect(
        model.localRows.map((row) => [row.hostId, row.needsUpdate]),
      ).toEqual([
        ["old", true],
        ["x", false],
        ["y", false],
      ]);
      expect(model.defaultPick).toEqual({
        kind: "local",
        hostId: "x",
        hostName: "Away X",
      });
    });

    it("skips a partly moved computer for the next one, and opens on Personal when none is left", () => {
      const partly = {
        ...input,
        hosts: [OLD_LAPTOP],
        statuses: statusMap([["old", partlyMovedStopped]]),
        versions: new Map([["old", V11]]),
        running: listed([]),
      };
      const withAway = environmentPickerModel(partly);
      expect(withAway.localRows[0]).toMatchObject({
        hostId: "old",
        defaultsToLocal: false,
      });
      expect(withAway.defaultPick).toEqual({
        kind: "local",
        hostId: "x",
        hostName: "Away X",
      });
      expect(
        environmentPickerModel({ ...partly, accountHosts: [] }).defaultPick,
      ).toEqual(PERSONAL_PICK);
    });

    it("waits while Personal's list cannot be read, listing no computer", () => {
      const model = environmentPickerModel({
        ...input,
        running: { state: "failed", hosts: [], unreadListedHostId: null },
      });

      expect(model.localRows).toEqual([]);
      expect(model.defaultPick).toEqual(UNRESOLVED_PICK);
    });
  });

  it.each([
    { label: "empty host list", hosts: [], statuses: statusMap([]) },
    {
      label: "unread status",
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", null]]),
    },
    { label: "missing status", hosts: [OLD_LAPTOP], statuses: statusMap([]) },
    {
      label: "unlisted host with cached status",
      hosts: [],
      statuses: statusMap([["old", awaiting]]),
    },
  ])("waits for the window host with $label", ({ hosts, statuses }) => {
    expect(
      environmentPickerModel({
        ...PERSONAL_LIST_UNANSWERED,
        hosts,
        statuses,
        versions: new Map([["old", V11]]),
        windowHostId: "old",
      }).defaultPick,
    ).toEqual(UNRESOLVED_PICK);
  });

  describe("with no host running on the window's own computer", () => {
    const thisComputer = (state: "not-installed" | "stopped" | "offline") =>
      hostScopeOptionFixture({
        hostId: "old",
        name: "Old laptop",
        isLocalMachine: true,
        connectable: false,
        health: { state, label: state, detail: null, tone: "idle" },
      });
    const input = {
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", null]]),
      versions: new Map<string, NegotiatedMethodVersion>(),
      windowHostId: "old",
      leases: [],
    };
    const ready = (hostIds: readonly string[]) => ({
      state: "ready" as const,
      hosts: hostIds.map((hostId) => ({ hostId })),
      unreadListedHostId: null,
    });

    it.each(["not-installed", "stopped"] as const)(
      "opens on that computer's own settings when it is %s",
      (state) => {
        expect(
          environmentPickerModel({
            ...input,
            accountHosts: [awayComputer("x", "Away X"), thisComputer(state)],
            running: ready(["z"]),
          }).defaultPick,
        ).toEqual({ kind: "local", hostId: "old", hostName: "Old laptop" });
      },
    );

    it("opens on Personal when Personal's list names it", () => {
      expect(
        environmentPickerModel({
          ...input,
          accountHosts: [thisComputer("not-installed")],
          running: ready(["old"]),
        }).defaultPick,
      ).toEqual(PERSONAL_PICK);
    });

    it("waits while Personal's list has not answered", () => {
      expect(
        environmentPickerModel({
          ...input,
          accountHosts: [thisComputer("not-installed")],
          running: PERSONAL_LIST_UNANSWERED.running,
        }).defaultPick,
      ).toEqual(UNRESOLVED_PICK);
    });

    it("waits when its own service does not say the host is down", () => {
      expect(
        environmentPickerModel({
          ...input,
          accountHosts: [thisComputer("offline")],
          running: ready([]),
        }).defaultPick,
      ).toEqual(UNRESOLVED_PICK);
    });
  });

  it("defaults an answered Personal host to Personal", () => {
    expect(
      environmentPickerModel({
        ...PERSONAL_LIST_UNANSWERED,
        hosts: [OLD_LAPTOP],
        statuses: statusMap([["old", personalHost]]),
        versions: new Map([["old", V11]]),
        windowHostId: "old",
      }).defaultPick,
    ).toEqual(PERSONAL_PICK);
  });

  it("defaults this window to its unresolved setup computer", () => {
    const model = environmentPickerModel({
      ...PERSONAL_LIST_UNANSWERED,
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", applyingStalled]]),
      versions: new Map([["old", V11]]),
      windowHostId: "old",
    });

    expect(model.localRows.map((row) => row.kind)).toEqual(["setup"]);
    expect(model.localRows[0]?.subtitle).toBe(
      "Setup stopped while applying your settings.",
    );
    expect(model.defaultPick).toEqual({
      kind: "local",
      hostId: "old",
      hostName: "Old laptop",
    });
  });

  it("does not default to a partly-moved or greyed window host", () => {
    const partly = environmentPickerModel({
      ...PERSONAL_LIST_UNANSWERED,
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", partlyMovedStopped]]),
      versions: new Map([["old", V11]]),
      windowHostId: "old",
    });
    expect(partly.localRows).toHaveLength(1);
    expect(partly.defaultPick).toEqual(PERSONAL_PICK);
    const greyed = environmentPickerModel({
      ...PERSONAL_LIST_UNANSWERED,
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", awaiting]]),
      versions: new Map([["old", V10]]),
      windowHostId: "old",
    });
    expect(greyed.localRows[0]?.needsUpdate).toBe(true);
    expect(greyed.defaultPick).toEqual(PERSONAL_PICK);
  });
});

describe("a listed-offline account computer's away row", () => {
  const input = {
    hosts: [],
    statuses: statusMap([]),
    versions: new Map<string, NegotiatedMethodVersion>(),
    windowHostId: null,
    running: { state: "ready" as const, hosts: [], unreadListedHostId: null },
    accountHosts: [{ ...awayComputer("m", "M"), connectable: true }],
  };

  it("explains a 1.x computer even though its status cannot be read", () => {
    const host = hostScopeOptionFixture({
      hostId: "m",
      name: "Old Mac",
      isLocalMachine: false,
      connectable: false,
      health: {
        state: "update-required",
        label: "Update required",
        tone: "warn",
        detail: null,
      },
    });
    const model = environmentPickerModel({
      ...input,
      accountHosts: [host],
      leases: [],
    });
    expect(model.localRows).toMatchObject([
      { hostId: "m", subtitle: "Update required" },
    ]);
  });

  it("keeps a failed online computer visible without picking it or duplicating a Personal member", () => {
    const host = hostScopeOptionFixture({
      hostId: "m",
      name: "Linux",
      isLocalMachine: false,
      connectable: true,
    });
    const pending = { ...input, accountHosts: [host], leases: [] };
    expect(environmentPickerModel(pending).localRows).toEqual([]);
    const failed = { ...pending, failedHostIds: new Set(["m"]) };
    const model = environmentPickerModel(failed);
    expect(model.localRows).toMatchObject([
      {
        hostId: "m",
        subtitle: "Can't reach Linux from here",
        statusUnavailable: true,
        verb: null,
      },
    ]);
    expect(model.defaultPick).toEqual(PERSONAL_PICK);
    expect(
      environmentPickerModel({
        ...failed,
        running: {
          state: "ready",
          hosts: [{ hostId: "m" }],
          unreadListedHostId: null,
        },
      }).localRows,
    ).toEqual([]);
  });

  it("gets no away row while Personal's list names it and its status read failed", () => {
    const model = environmentPickerModel({
      ...input,
      running: { ...input.running, unreadListedHostId: "m" },
      failedHostIds: new Set(["m"]),
      leases: [],
    });

    expect(model.localRows).toEqual([]);
  });

  it("gets no away row while a ready lease shows it serving", () => {
    const model = environmentPickerModel({
      ...input,
      leases: [{ hostId: "m", status: "ready", dead: null }],
    });

    expect(model.localRows).toEqual([]);
  });

  it("gets the away row when no lease shows it serving", () => {
    const model = environmentPickerModel({ ...input, leases: [] });

    expect(model.localRows.map((row) => row.hostId)).toEqual(["m"]);
    expect(model.localRows[0]?.subtitle).toContain("Can't reach");
  });
});

describe("isStaleLocalPick", () => {
  const pick = {
    kind: "local",
    hostId: "old",
    hostName: "Old laptop",
  } as const;
  const withRow: EnvironmentPickerModel = environmentPickerModel({
    ...PERSONAL_LIST_UNANSWERED,
    hosts: [OLD_LAPTOP],
    statuses: statusMap([["old", awaiting]]),
    versions: new Map([["old", V11]]),
    windowHostId: null,
  });
  const withoutRow: EnvironmentPickerModel = environmentPickerModel({
    ...PERSONAL_LIST_UNANSWERED,
    hosts: [OLD_LAPTOP],
    statuses: statusMap([["old", personalHostMoved()]]),
    versions: new Map([["old", V11]]),
    windowHostId: null,
  });

  function personalHostMoved(): EnvironmentStatusResponseV11 {
    return environmentStatusFixture({
      setup: { stage: "done", state: "done" },
    });
  }

  it("keeps the pick while its computer has not answered", () => {
    expect(isStaleLocalPick(pick, withoutRow, statusMap([["old", null]]))).toBe(
      false,
    );
    expect(isStaleLocalPick(pick, withoutRow, statusMap([]))).toBe(false);
  });

  it("drops the pick once its computer answered and has no Local row", () => {
    expect(
      isStaleLocalPick(
        pick,
        withoutRow,
        statusMap([["old", personalHostMoved()]]),
      ),
    ).toBe(true);
  });

  it("keeps the pick while the computer still has its Local row", () => {
    expect(
      isStaleLocalPick(pick, withRow, statusMap([["old", awaiting]])),
    ).toBe(false);
  });

  it("drops a pick whose row has turned into the needs-an-update row", () => {
    const greyed = environmentPickerModel({
      ...PERSONAL_LIST_UNANSWERED,
      hosts: [OLD_LAPTOP],
      statuses: statusMap([["old", awaiting]]),
      versions: new Map([["old", V10]]),
      windowHostId: null,
    });
    expect(isStaleLocalPick(pick, greyed, statusMap([["old", awaiting]]))).toBe(
      true,
    );
  });

  it("never drops Personal, a team or no pick", () => {
    const answered = statusMap([["old", personalHostMoved()]]);
    expect(isStaleLocalPick(null, withoutRow, answered)).toBe(false);
    expect(isStaleLocalPick(PERSONAL_PICK, withoutRow, answered)).toBe(false);
    expect(
      isStaleLocalPick(
        { kind: "team", environmentId: "t" },
        withoutRow,
        answered,
      ),
    ).toBe(false);
  });
});
