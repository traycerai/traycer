import { describe, expect, it } from "vitest";
import {
  hostRpcRegistry,
  hostStreamRpcRegistry,
} from "@traycer/protocol/host/registry";
import {
  ownerResourceSnapshotSchemaV13,
  resourcesKillRequestSchema,
  resourcesKillResponseSchema,
  resourcesKillV10,
  resourcesSubscribeClientFrameSchema,
  resourcesSubscribeClientFrameSchemaV15,
  resourcesSubscribeClientFrameSchemaV18,
  resourcesSubscribeOpenRequestV11Schema,
  resourcesSubscribeServerFrameSchema,
  resourcesSubscribeServerFrameSchemaV12,
  resourcesSubscribeServerFrameSchemaV13,
  resourcesSubscribeServerFrameSchemaV14,
  resourcesSubscribeServerFrameSchemaV15,
  resourcesSubscribeServerFrameSchemaV16,
  resourcesSubscribeServerFrameSchemaV17,
  resourcesSubscribeV10,
  resourcesSubscribeV11,
  resourcesSubscribeV12,
  resourcesSubscribeV13,
  resourcesSubscribeV14,
  resourcesSubscribeV15,
  resourcesSubscribeV16,
  resourcesSubscribeV17,
  resourcesSubscribeV18,
} from "@traycer/protocol/host/resources/subscribe";

/**
 * `resources.subscribe@1.0` contract fixtures + registry membership.
 *
 * Covers the open request, every server/client frame kind, and the invariant
 * that the stream method is negotiated from the combined stream registry at
 * `{ major: 1, minor: 0 }`.
 */

const PROCESS_FIXTURE = {
  pid: 42,
  parentPid: 1,
  rootPid: 42,
  name: "bash",
  command: "/bin/bash",
  cpuPercent: 12.5,
  rssBytes: 4_096,
};

const OWNER_FIXTURE = {
  owner: {
    kind: "terminal" as const,
    hostId: "host-1",
    epicId: "epic-1",
    ownerId: "session-1",
  },
  sampledAt: 1_000,
  rootPids: [42],
  activeProcessName: "vim",
  processCount: 3,
  cpuPercent: 12.5,
  rssBytes: 4_096,
  processes: [PROCESS_FIXTURE],
};

const EPIC_FIXTURE = {
  hostId: "host-1",
  epicId: "epic-1",
  sampledAt: 1_000,
  ownerCount: 1,
  processCount: 3,
  cpuPercent: 12.5,
  rssBytes: 4_096,
};

const APP_FIXTURE = {
  sampledAt: 1_000,
  hostTotalMemoryBytes: 16 * 1024 * 1024 * 1024,
  process: { ...PROCESS_FIXTURE, pid: 10, rootPid: 10, name: "traycer-host" },
  processCount: 1,
  cpuPercent: 1.5,
  rssBytes: 256 * 1024 * 1024,
};

const HOST_TREE_FIXTURE = {
  sampledAt: 1_000,
  processCount: 5,
  cpuPercent: 21.5,
  rssBytes: 512 * 1024 * 1024,
};

const OTHER_FIXTURE = {
  sampledAt: 1_000,
  rootPids: [99],
  processCount: 2,
  cpuPercent: 8.5,
  rssBytes: 128 * 1024 * 1024,
  processes: [
    {
      ...PROCESS_FIXTURE,
      pid: 99,
      rootPid: 99,
      name: "shared-provider",
    },
  ],
};

describe("resources.subscribe@1.0 open request", () => {
  it("requires an epicId", () => {
    expect(
      resourcesSubscribeV10.openRequestSchema.parse({ epicId: "epic-1" }),
    ).toEqual({ epicId: "epic-1" });
    expect(() => resourcesSubscribeV10.openRequestSchema.parse({})).toThrow();
  });
});

describe("resources.subscribe@1.1 open request", () => {
  it("accepts an explicit global scope", () => {
    expect(
      resourcesSubscribeOpenRequestV11Schema.parse({
        epicId: "__global__",
        scope: { kind: "global" },
      }),
    ).toEqual({
      epicId: "__global__",
      scope: { kind: "global" },
    });
  });

  it("accepts an explicit epic scope", () => {
    expect(
      resourcesSubscribeOpenRequestV11Schema.parse({
        epicId: "epic-1",
        scope: { kind: "epic", epicId: "epic-1" },
      }),
    ).toEqual({
      epicId: "epic-1",
      scope: { kind: "epic", epicId: "epic-1" },
    });
  });
});

describe("resources.subscribe@1.0 server frames", () => {
  it("parses a snapshot frame carrying owners and an epic aggregate", () => {
    const parsed = resourcesSubscribeServerFrameSchema.parse({
      kind: "snapshot",
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP_FIXTURE,
      owners: [OWNER_FIXTURE],
      epic: EPIC_FIXTURE,
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("snapshot");
    if (parsed.kind === "snapshot") {
      expect(parsed.app?.process?.name).toBe("traycer-host");
      expect(parsed.owners).toHaveLength(1);
      expect(parsed.owners[0].processes[0].name).toBe("bash");
      expect(parsed.epic?.epicId).toBe("epic-1");
    }
  });

  it("parses an update frame with an empty epic (null aggregate)", () => {
    const parsed = resourcesSubscribeServerFrameSchema.parse({
      kind: "update",
      epicId: "epic-1",
      sampledAt: 0,
      app: null,
      owners: [],
      epic: null,
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("update");
    if (parsed.kind === "update") {
      expect(parsed.owners).toEqual([]);
      expect(parsed.epic).toBeNull();
    }
  });

  it("parses a global snapshot frame carrying all epic aggregates", () => {
    const parsed = resourcesSubscribeServerFrameSchema.parse({
      kind: "snapshot",
      epicId: "__global__",
      sampledAt: 1_000,
      app: APP_FIXTURE,
      owners: [OWNER_FIXTURE],
      epic: EPIC_FIXTURE,
      epics: [EPIC_FIXTURE, { ...EPIC_FIXTURE, epicId: "epic-2" }],
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("snapshot");
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.epics?.map((entry) => entry.epicId)).toEqual([
      "epic-1",
      "epic-2",
    ]);
  });

  it("accepts a null activeProcessName on an owner snapshot", () => {
    const parsed = resourcesSubscribeServerFrameSchema.parse({
      kind: "snapshot",
      epicId: "epic-1",
      sampledAt: 1_000,
      app: APP_FIXTURE,
      owners: [{ ...OWNER_FIXTURE, activeProcessName: null }],
      epic: EPIC_FIXTURE,
      hasBinaryPayload: false,
    });
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.owners[0].activeProcessName).toBeNull();
  });

  it("parses a text-only pong frame", () => {
    const parsed = resourcesSubscribeServerFrameSchema.parse({
      kind: "pong",
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("pong");
  });

  it("rejects a snapshot frame that claims a binary payload", () => {
    expect(() =>
      resourcesSubscribeServerFrameSchema.parse({
        kind: "snapshot",
        epicId: "epic-1",
        sampledAt: 1_000,
        app: null,
        owners: [],
        epic: null,
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });

  it("rejects an owner with an unknown kind", () => {
    expect(() =>
      resourcesSubscribeServerFrameSchema.parse({
        kind: "snapshot",
        epicId: "epic-1",
        sampledAt: 1_000,
        app: null,
        owners: [
          { ...OWNER_FIXTURE, owner: { ...OWNER_FIXTURE.owner, kind: "plan" } },
        ],
        epic: null,
        hasBinaryPayload: false,
      }),
    ).toThrow();
  });

  it("rejects negative aggregate RSS values", () => {
    expect(() =>
      resourcesSubscribeServerFrameSchema.parse({
        kind: "snapshot",
        epicId: "epic-1",
        sampledAt: 1_000,
        app: null,
        owners: [{ ...OWNER_FIXTURE, rssBytes: -1 }],
        epic: null,
        hasBinaryPayload: false,
      }),
    ).toThrow();

    expect(() =>
      resourcesSubscribeServerFrameSchema.parse({
        kind: "snapshot",
        epicId: "epic-1",
        sampledAt: 1_000,
        app: null,
        owners: [],
        epic: { ...EPIC_FIXTURE, rssBytes: -1 },
        hasBinaryPayload: false,
      }),
    ).toThrow();
  });
});

describe("resources.subscribe@1.2 server frames", () => {
  it("carries the host-tree aggregate and Other process self snapshots", () => {
    const parsed = resourcesSubscribeServerFrameSchemaV12.parse({
      kind: "snapshot",
      epicId: "__global__",
      sampledAt: 1_000,
      app: APP_FIXTURE,
      owners: [OWNER_FIXTURE],
      epic: null,
      epics: [EPIC_FIXTURE],
      hostTree: HOST_TREE_FIXTURE,
      other: OTHER_FIXTURE,
      hasBinaryPayload: false,
    });

    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.hostTree).toEqual(HOST_TREE_FIXTURE);
    expect(parsed.other?.rootPids).toEqual([99]);
    expect(parsed.other?.processes[0]).toMatchObject({
      pid: 99,
      parentPid: 1,
      rootPid: 99,
      name: "shared-provider",
      command: "/bin/bash",
      cpuPercent: 12.5,
      rssBytes: 4_096,
    });
  });
});

describe("resources.subscribe@1.0 client frames", () => {
  it("parses a text-only ping frame", () => {
    const parsed = resourcesSubscribeClientFrameSchema.parse({
      kind: "ping",
      hasBinaryPayload: false,
    });
    expect(parsed.kind).toBe("ping");
  });
});

describe("resources.subscribe@1.0 registry membership", () => {
  it("is registered on the stream registry at major 1 / minor 0", () => {
    const entry = hostStreamRpcRegistry["resources.subscribe"];
    expect(entry).toBeDefined();
    expect(entry[1].latestMinor).toBe(8);
    expect(entry[1].versions[0].contract).toBe(resourcesSubscribeV10);
    expect(entry[1].versions[1].contract).toBe(resourcesSubscribeV11);
    expect(entry[1].versions[2].contract).toBe(resourcesSubscribeV12);
    expect(entry[1].versions[3].contract).toBe(resourcesSubscribeV13);
    expect(entry[1].versions[4].contract).toBe(resourcesSubscribeV14);
    expect(entry[1].versions[5].contract).toBe(resourcesSubscribeV15);
    expect(entry[1].versions[6].contract).toBe(resourcesSubscribeV16);
    expect(entry[1].versions[7].contract).toBe(resourcesSubscribeV17);
    expect(entry[1].versions[8].contract).toBe(resourcesSubscribeV18);
    expect(resourcesSubscribeV10.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(resourcesSubscribeV11.schemaVersion).toEqual({ major: 1, minor: 1 });
    expect(resourcesSubscribeV12.schemaVersion).toEqual({ major: 1, minor: 2 });
    expect(resourcesSubscribeV13.schemaVersion).toEqual({ major: 1, minor: 3 });
    expect(resourcesSubscribeV16.schemaVersion).toEqual({ major: 1, minor: 6 });
  });
});

describe("resources.subscribe@1.3 owner harnessId", () => {
  it("adds a nullable harnessId to the owner snapshot, frozen prior minors", () => {
    const owner = {
      kind: "chat" as const,
      hostId: "host-1",
      epicId: "epic-1",
      ownerId: "chat-1",
    };
    const base = {
      owner,
      sampledAt: 1,
      rootPids: [10],
      activeProcessName: null,
      processCount: 1,
      cpuPercent: 0,
      rssBytes: 0,
      processes: [],
    };
    expect(
      ownerResourceSnapshotSchemaV13.parse({ ...base, harnessId: "claude" })
        .harnessId,
    ).toBe("claude");
    expect(
      ownerResourceSnapshotSchemaV13.parse({ ...base, harnessId: null })
        .harnessId,
    ).toBeNull();
    // The frozen `@1.2` frame strips `harnessId` from its owner shape (Zod
    // drops unknown object keys), proving a pre-`@1.3` client never surfaces it.
    const framedV12 = resourcesSubscribeServerFrameSchemaV12.parse({
      kind: "snapshot",
      epicId: "epic-1",
      sampledAt: 1,
      app: null,
      owners: [{ ...base, harnessId: "codex" }],
      hostTree: null,
      other: null,
      epic: null,
      hasBinaryPayload: false,
    });
    expect(framedV12.kind).toBe("snapshot");
    if (framedV12.kind !== "snapshot") throw new Error("expected snapshot");
    expect(framedV12.owners[0]).not.toHaveProperty("harnessId");
    // `@1.3` keeps it.
    const framedV13 = resourcesSubscribeServerFrameSchemaV13.parse({
      kind: "snapshot",
      epicId: "epic-1",
      sampledAt: 1,
      app: null,
      owners: [{ ...base, harnessId: "codex" }],
      hostTree: null,
      other: null,
      epic: null,
      hasBinaryPayload: false,
    });
    expect(framedV13.kind).toBe("snapshot");
    if (framedV13.kind !== "snapshot") throw new Error("expected snapshot");
    expect(framedV13.owners[0].harnessId).toBe("codex");
  });
});

describe("resources.subscribe@1.4 managed-command owners", () => {
  const MANAGED_OWNER = {
    owner: {
      kind: "managed-command" as const,
      hostId: "host-1",
      epicId: "epic-1",
      ownerId: "cmd-1",
    },
    sampledAt: 1_000,
    rootPids: [77],
    activeProcessName: "node",
    processCount: 2,
    cpuPercent: 3,
    rssBytes: 8_192,
    processes: [],
    harnessId: null,
    managedCommand: {
      commandId: "cmd-1",
      monitoring: true,
      description: "deploy watcher",
      createdByAgentId: "chat-1",
    },
  };

  function frameWithOwners(owners: unknown[]) {
    return {
      kind: "snapshot",
      epicId: "epic-1",
      sampledAt: 1_000,
      app: null,
      owners,
      epic: null,
      hostTree: null,
      other: null,
      hasBinaryPayload: false,
    };
  }

  it("carries the shell's monitoring state with its command descriptor", () => {
    const parsed = resourcesSubscribeServerFrameSchemaV14.parse(
      frameWithOwners([MANAGED_OWNER]),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.owners[0].owner.kind).toBe("managed-command");
    expect(parsed.owners[0].managedCommand).toEqual({
      commandId: "cmd-1",
      monitoring: true,
      description: "deploy watcher",
      createdByAgentId: "chat-1",
    });
  });

  it("defaults an absent creator to the empty string", () => {
    // A host from before the field exists must degrade to the flat list (the
    // GUI leaves a creatorless shell at the task level), not fail the whole
    // frame's parse - a required field here blacks out the entire panel, every
    // owner row included, the moment fleets skew.
    const parsed = resourcesSubscribeServerFrameSchemaV14.parse(
      frameWithOwners([
        {
          ...MANAGED_OWNER,
          managedCommand: {
            commandId: "cmd-1",
            monitoring: true,
            description: "deploy watcher",
          },
        },
      ]),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot frame");
    expect(parsed.owners[0].managedCommand?.createdByAgentId).toBe("");
  });

  it("requires managedCommand on every owner, null for the other kinds", () => {
    const parsed = resourcesSubscribeServerFrameSchemaV14.parse(
      frameWithOwners([
        { ...OWNER_FIXTURE, harnessId: "claude", managedCommand: null },
      ]),
    );
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.owners[0].managedCommand).toBeNull();
    expect(() =>
      resourcesSubscribeServerFrameSchemaV14.parse(
        frameWithOwners([{ ...OWNER_FIXTURE, harnessId: null }]),
      ),
    ).toThrow();
  });

  it("requires `monitoring` to be stated on a managed-command owner", () => {
    // Not defaulted: this row is projected fresh from the record on every
    // sampler tick, so an absent flag is a host bug, never an old write.
    expect(() =>
      resourcesSubscribeServerFrameSchemaV14.parse(
        frameWithOwners([
          {
            ...MANAGED_OWNER,
            managedCommand: {
              commandId: "cmd-1",
              description: "deploy watcher",
              createdByAgentId: "chat-1",
            },
          },
        ]),
      ),
    ).toThrow();
  });

  it("keeps the @1.3 owner vocabulary frozen against the new kind", () => {
    expect(() =>
      resourcesSubscribeServerFrameSchemaV13.parse(
        frameWithOwners([MANAGED_OWNER]),
      ),
    ).toThrow();
    // A `@1.3` peer that does receive a legal owner never sees the new field.
    const framedV13 = resourcesSubscribeServerFrameSchemaV13.parse(
      frameWithOwners([
        { ...OWNER_FIXTURE, harnessId: null, managedCommand: null },
      ]),
    );
    if (framedV13.kind !== "snapshot") throw new Error("expected snapshot");
    expect(framedV13.owners[0]).not.toHaveProperty("managedCommand");
  });

  it("keeps @1.4 registered after later minors become latest", () => {
    const entry = hostStreamRpcRegistry["resources.subscribe"];
    expect(entry[1].latestMinor).toBe(8);
    expect(entry[1].versions[4].contract).toBe(resourcesSubscribeV14);
    expect(resourcesSubscribeV14.schemaVersion).toEqual({ major: 1, minor: 4 });
  });
});

describe("resources.subscribe@1.5 demand control", () => {
  it("accepts background and interactive demand without widening older frames", () => {
    expect(
      resourcesSubscribeClientFrameSchemaV15.parse({
        kind: "setDemand",
        demand: "background",
        hasBinaryPayload: false,
      }),
    ).toMatchObject({ demand: "background" });
    expect(
      resourcesSubscribeClientFrameSchemaV15.parse({
        kind: "setDemand",
        demand: "interactive",
        hasBinaryPayload: false,
      }),
    ).toMatchObject({ demand: "interactive" });
    expect(
      resourcesSubscribeClientFrameSchema.safeParse({
        kind: "setDemand",
        demand: "interactive",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
    expect(resourcesSubscribeV15.schemaVersion).toEqual({ major: 1, minor: 5 });
  });

  it("carries nullable memory detail while keeping @1.4 frozen", () => {
    const process = {
      ...PROCESS_FIXTURE,
      pssBytes: 3_072,
      privateBytes: 2_048,
      descriptor: null,
    };
    const owner = {
      ...OWNER_FIXTURE,
      pssBytes: 3_072,
      privateBytes: 2_048,
      processes: [process],
      harnessId: null,
      managedCommand: null,
    };
    const frame = {
      kind: "snapshot" as const,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: null,
      owners: [owner],
      epic: null,
      hostTree: null,
      other: null,
      restricted: null,
      hasBinaryPayload: false as const,
    };
    const v15 = resourcesSubscribeServerFrameSchemaV15.parse(frame);
    if (v15.kind !== "snapshot") throw new Error("expected snapshot");
    expect(v15.owners[0]).toMatchObject({
      pssBytes: 3_072,
      privateBytes: 2_048,
    });
    expect(v15.owners[0].processes[0]).toMatchObject({
      pssBytes: 3_072,
      privateBytes: 2_048,
    });

    const v14 = resourcesSubscribeServerFrameSchemaV14.parse(frame);
    if (v14.kind !== "snapshot") throw new Error("expected snapshot");
    expect(v14.owners[0]).not.toHaveProperty("pssBytes");
    expect(v14.owners[0].processes[0]).not.toHaveProperty("pssBytes");
  });

  it("accepts nullable RSS on every @1.5 leaf/aggregate and keeps older minors numeric", () => {
    const process = {
      ...PROCESS_FIXTURE,
      rssBytes: null,
      pssBytes: null,
      privateBytes: null,
      descriptor: null,
    };
    const owner = {
      ...OWNER_FIXTURE,
      rssBytes: null,
      pssBytes: null,
      privateBytes: null,
      processes: [process],
      harnessId: null,
      managedCommand: null,
    };
    const aggregate = {
      sampledAt: 1_000,
      processCount: 1,
      cpuPercent: 0.25,
      rssBytes: null,
      pssBytes: null,
      privateBytes: null,
    };
    const epic = {
      ...EPIC_FIXTURE,
      ...aggregate,
      ownerCount: 1,
    };
    const frame = {
      kind: "snapshot" as const,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: {
        ...aggregate,
        hostTotalMemoryBytes: APP_FIXTURE.hostTotalMemoryBytes,
        process: null,
      },
      owners: [owner],
      epic,
      epics: [epic],
      hostTree: aggregate,
      other: {
        ...aggregate,
        rootPids: [99],
        processes: [process],
      },
      restricted: aggregate,
      hasBinaryPayload: false as const,
    };

    const parsed = resourcesSubscribeServerFrameSchemaV15.parse(frame);
    if (parsed.kind !== "snapshot") throw new Error("expected snapshot");
    expect(parsed.app?.rssBytes).toBeNull();
    expect(parsed.owners[0]?.rssBytes).toBeNull();
    expect(parsed.owners[0]?.processes[0]?.rssBytes).toBeNull();
    expect(parsed.epic?.rssBytes).toBeNull();
    expect(parsed.hostTree?.rssBytes).toBeNull();
    expect(parsed.other?.rssBytes).toBeNull();
    expect(parsed.restricted?.rssBytes).toBeNull();
    // A jittery CPU delta must stay parseable: `@1.5` deliberately keeps the
    // frozen minors' `z.number()` so one odd reading cannot cost the frame.
    expect(
      resourcesSubscribeServerFrameSchemaV15.safeParse({
        ...frame,
        hostTree: { ...aggregate, cpuPercent: -0.5 },
      }).success,
    ).toBe(true);
    expect(() => resourcesSubscribeServerFrameSchemaV14.parse(frame)).toThrow();

    expect(() =>
      resourcesSubscribeServerFrameSchemaV15.parse({
        ...frame,
        restricted: { ...aggregate, rssBytes: -1 },
      }),
    ).toThrow();
    expect(() =>
      resourcesSubscribeServerFrameSchemaV15.parse({
        ...frame,
        restricted: { ...aggregate, rssBytes: 1.5 },
      }),
    ).toThrow();
    expect(() =>
      resourcesSubscribeServerFrameSchemaV15.parse({
        ...frame,
        restricted: { ...aggregate, pid: 42 },
      }),
    ).toThrow();
  });

  it("carries only bounded Chromium descriptors", () => {
    const process = {
      ...PROCESS_FIXTURE,
      pssBytes: null,
      privateBytes: null,
      descriptor: {
        family: "chromium" as const,
        runtime: "cell-runner" as const,
        role: "renderer" as const,
      },
    };
    const frame = {
      kind: "snapshot" as const,
      epicId: "epic-1",
      sampledAt: 1_000,
      app: null,
      owners: [
        {
          ...OWNER_FIXTURE,
          pssBytes: null,
          privateBytes: null,
          processes: [process],
          harnessId: null,
          managedCommand: null,
        },
      ],
      epic: null,
      hostTree: null,
      other: null,
      restricted: null,
      hasBinaryPayload: false as const,
    };

    const v15 = resourcesSubscribeServerFrameSchemaV15.parse(frame);
    if (v15.kind !== "snapshot") throw new Error("expected snapshot");
    expect(v15.owners[0].processes[0].descriptor).toEqual({
      family: "chromium",
      runtime: "cell-runner",
      role: "renderer",
    });

    expect(() =>
      resourcesSubscribeServerFrameSchemaV15.parse({
        ...frame,
        owners: [
          {
            ...frame.owners[0],
            processes: [
              {
                ...process,
                descriptor: { ...process.descriptor, role: "zygote" },
              },
            ],
          },
        ],
      }),
    ).toThrow();

    const v14 = resourcesSubscribeServerFrameSchemaV14.parse(frame);
    if (v14.kind !== "snapshot") throw new Error("expected snapshot");
    expect(v14.owners[0].processes[0]).not.toHaveProperty("descriptor");
  });
});

describe("resources.kill@1.0 registry membership", () => {
  it("is registered as a brand-new unary method that degrades unsupported", () => {
    const entry = hostRpcRegistry["resources.kill"];
    expect(entry).toBeDefined();
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].versions[0].contract).toBe(resourcesKillV10);
    expect(resourcesKillV10.schemaVersion).toEqual({ major: 1, minor: 0 });
    expect(resourcesKillRequestSchema.parse({ pids: [1, 2, 3] }).pids).toEqual([
      1, 2, 3,
    ]);
    expect(resourcesKillResponseSchema.parse({ killed: [1] }).killed).toEqual([
      1,
    ]);
  });
});

describe("resources.subscribe@1.6 host CPU count", () => {
  const process = {
    ...PROCESS_FIXTURE,
    pssBytes: null,
    privateBytes: null,
    descriptor: null,
  };
  const ownerV15 = {
    ...OWNER_FIXTURE,
    pssBytes: null,
    privateBytes: null,
    processes: [process],
    harnessId: null,
    managedCommand: null,
  };
  const appV15 = {
    ...APP_FIXTURE,
    pssBytes: null,
    privateBytes: null,
    process: { ...process, pid: 10, rootPid: 10 },
    // Per-core scale: one busy core of an 8-core host reads 100, and a
    // multithreaded app can exceed it.
    cpuPercent: 250,
  };
  const frameFieldsV15 = {
    epicId: "epic-1",
    sampledAt: 1_000,
    app: appV15,
    owners: [ownerV15],
    epic: null,
    hostTree: null,
    other: null,
    restricted: null,
    hasBinaryPayload: false as const,
  };

  it("round-trips hostCpuCount on a snapshot and an update with existing data intact", () => {
    const frameFieldsV16 = {
      ...frameFieldsV15,
      app: { ...appV15, hostCpuCount: 8 },
    };
    for (const kind of ["snapshot", "update"] as const) {
      const frame = { kind, ...frameFieldsV16 };
      expect(resourcesSubscribeServerFrameSchemaV16.parse(frame)).toEqual(
        frame,
      );
    }
  });

  it.each([0, 4.5])("rejects hostCpuCount %s", (hostCpuCount) => {
    expect(
      resourcesSubscribeServerFrameSchemaV16.safeParse({
        kind: "snapshot",
        ...frameFieldsV15,
        app: { ...appV15, hostCpuCount },
      }).success,
    ).toBe(false);
  });

  it("requires hostCpuCount on a non-null app, with no default invented", () => {
    expect(
      resourcesSubscribeServerFrameSchemaV16.safeParse({
        kind: "snapshot",
        ...frameFieldsV15,
      }).success,
    ).toBe(false);
  });

  it("is dropped by the frozen @1.5 decoder without changing anything else", () => {
    const v15Frame = { kind: "snapshot" as const, ...frameFieldsV15 };
    const v16Frame = { ...v15Frame, app: { ...appV15, hostCpuCount: 8 } };
    expect(resourcesSubscribeServerFrameSchemaV15.parse(v16Frame)).toEqual(
      v15Frame,
    );
  });
});

describe("resources.subscribe@1.7 guest readings", () => {
  const base = {
    epicId: "epic-1",
    sampledAt: 1000,
    app: null,
    owners: [],
    epic: null,
    hostTree: null,
    other: null,
    restricted: null,
    hasBinaryPayload: false as const,
  };
  const guest = {
    sampledAt: 1000,
    cpuPercent: 75.5,
    memoryUsedBytes: 4096,
    memoryTotalBytes: 8192,
  };

  it.each(["snapshot", "update"] as const)(
    "round-trips an authorized optional guest sample in %s",
    (kind) => {
      const frame = { kind, ...base, guest };
      expect(resourcesSubscribeServerFrameSchemaV17.parse(frame)).toEqual(
        frame,
      );
      expect(
        resourcesSubscribeServerFrameSchemaV17.parse({
          ...frame,
          guest: {
            sampledAt: 1000,
            cpuPercent: null,
            memoryUsedBytes: null,
            memoryTotalBytes: null,
          },
        }),
      ).toMatchObject({
        guest: {
          cpuPercent: null,
          memoryUsedBytes: null,
          memoryTotalBytes: null,
        },
      });
    },
  );

  it("accepts absent guest without inventing a measurement and older decoders omit it", () => {
    const frame = { kind: "snapshot" as const, ...base };
    expect(resourcesSubscribeServerFrameSchemaV17.parse(frame)).toEqual(frame);
    expect(
      resourcesSubscribeServerFrameSchemaV16.parse({ ...frame, guest }),
    ).toEqual(frame);
  });

  it.each([
    { cpuPercent: -0.1 },
    { cpuPercent: 100.1 },
    { memoryUsedBytes: -1 },
    { memoryUsedBytes: 1.5 },
    { memoryTotalBytes: 0 },
    { memoryTotalBytes: -1 },
    { memoryTotalBytes: 1.5 },
    { sampledAt: -1 },
  ])("rejects invalid guest readings: %o", (invalid) => {
    expect(
      resourcesSubscribeServerFrameSchemaV17.safeParse({
        kind: "snapshot",
        ...base,
        guest: { ...guest, ...invalid },
      }).success,
    ).toBe(false);
  });
});

describe("resources.subscribe@1.8 name refresh", () => {
  const refreshNames = { kind: "refreshNames", hasBinaryPayload: false };

  it("adds the request to what a client may send, and nothing older takes it", () => {
    expect(resourcesSubscribeV18.clientFrameSchema.parse(refreshNames)).toEqual(
      refreshNames,
    );
    expect(
      resourcesSubscribeV17.clientFrameSchema.safeParse(refreshNames).success,
    ).toBe(false);
  });

  it("still takes a demand", () => {
    const demand = {
      kind: "setDemand",
      demand: "interactive",
      hasBinaryPayload: false,
    };
    expect(resourcesSubscribeClientFrameSchemaV18.parse(demand)).toEqual(
      demand,
    );
  });
});
