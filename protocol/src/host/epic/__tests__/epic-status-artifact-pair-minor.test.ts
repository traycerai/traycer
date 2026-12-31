import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1,
  CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2,
  fatalErrorDetailsSchema,
  taskUnavailableForClient,
  type TaskUnavailableReason,
} from "../../../framework/ws-protocol";
import { epicArtifactPairSchema } from "../artifact-pair";
import {
  EPIC_STATUS_ARTIFACT_PAIR_MINOR,
  epicStatusFrameForNegotiatedMinor,
  epicStatusSubscribeServerFrameSchemaV13,
  epicStatusSubscribeServerFrameSchemaV14,
  epicStatusSubscribeV14,
} from "../status-subscribe";
import { hostStreamRpcRegistry } from "../../registry";
import { STATUS_SNAPSHOT_V13 } from "./epic-status-snapshot-fixture";

/**
 * `epic.status.subscribe@1.4`: the snapshot's `artifactPair`, which says where
 * one task's artifact rows come from (`artifact-pair.ts`), and the
 * `needs-newer-app` reason a client reads only when it lists
 * `epic.taskUnavailable/2`.
 */

const V1_ONLY = [CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1];

const LIVE = { ...STATUS_SNAPSHOT_V13, artifactPair: "state1" } as const;

const DELETED_ATTRIBUTION = {
  deletedByDisplayName: "Ada",
  deletedByTraycerUserId: "user-1",
} as const;

const parseV14 = (frame: object) =>
  epicStatusSubscribeServerFrameSchemaV14.safeParse(frame);

describe("epic.status.subscribe@1.4 registry", () => {
  it("installs its own contract at the artifact-pair minor, with the open request of @1.0", () => {
    const major = hostStreamRpcRegistry["epic.status.subscribe"][1];
    expect(major.latestMinor).toBeGreaterThanOrEqual(
      EPIC_STATUS_ARTIFACT_PAIR_MINOR,
    );
    expect(major.versions[EPIC_STATUS_ARTIFACT_PAIR_MINOR].contract).toBe(
      epicStatusSubscribeV14,
    );
    // The stream proxy parses opens with one open schema per method, and its
    // drift pin relies on every minor of this line sharing it.
    expect(epicStatusSubscribeV14.openRequestSchema).toBe(
      major.versions[0].contract.openRequestSchema,
    );
  });
});

describe("epic.status.subscribe@1.4 snapshot", () => {
  it.each(["state1", "state2Index1"] as const)(
    "parses a live snapshot that names %s",
    (artifactPair) => {
      const parsed = parseV14({ ...LIVE, artifactPair });
      expect(parsed.success).toBe(true);
      expect(parsed.data).toMatchObject({ artifactPair });
    },
  );

  it("parses a pre-open snapshot whose pair is not decided yet, and keeps its failed migration", () => {
    const preOpen = {
      ...STATUS_SNAPSHOT_V13,
      permissionRole: null,
      dirty: null,
      deletion: { state: "unknown" },
      migration: { state: "failed", reason: "disk full" },
      artifactPair: null,
    };

    const parsed = parseV14(preOpen);

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      artifactPair: null,
      migration: { state: "failed", reason: "disk full" },
    });
  });

  it("refuses an undecided pair on a deleted task's snapshot", () => {
    expect(
      parseV14({
        ...LIVE,
        artifactPair: null,
        deletion: { state: "deleted", attribution: DELETED_ATTRIBUTION },
      }).success,
    ).toBe(false);
  });

  it("refuses a snapshot that names no pair", () => {
    const { artifactPair: _artifactPair, ...withoutPair } = LIVE;
    expect(parseV14(withoutPair).success).toBe(false);
  });

  it("refuses a pair off the list", () => {
    expect(parseV14({ ...LIVE, artifactPair: "state2" }).success).toBe(false);
    expect(epicArtifactPairSchema.safeParse("none").success).toBe(false);
  });

  it("parses the snapshot of a deleted task, which names no pair", () => {
    const report = {
      ...LIVE,
      permissionRole: null,
      artifactPair: "none",
      deletion: { state: "deleted", attribution: DELETED_ATTRIBUTION },
    };

    const parsed = parseV14(report);

    expect(parsed.success).toBe(true);
    expect(parsed.data).toMatchObject({
      artifactPair: "none",
      deletion: { state: "deleted" },
    });
  });

  it.each([{ state: "none" }, { state: "unknown" }])(
    "refuses a pair of none while the deletion is $state",
    (deletion) => {
      expect(
        parseV14({ ...LIVE, artifactPair: "none", deletion }).success,
      ).toBe(false);
    },
  );

  it.each(["state1", "state2Index1"] as const)(
    "refuses a deleted task's snapshot that names %s",
    (artifactPair) => {
      expect(
        parseV14({
          ...LIVE,
          permissionRole: null,
          artifactPair,
          deletion: { state: "deleted", attribution: DELETED_ATTRIBUTION },
        }).success,
      ).toBe(false);
    },
  );

  it("refuses a pair of none with no deletion at all", () => {
    const { deletion: _deletion, ...withoutDeletion } = LIVE;
    expect(parseV14({ ...withoutDeletion, artifactPair: "none" }).success).toBe(
      false,
    );
  });
});

describe("epic.status.subscribe@1.4 artifactPairSelected", () => {
  const selected = {
    kind: "artifactPairSelected",
    authorityEpoch: "epoch-1",
    artifactPair: "state2Index1",
    hasBinaryPayload: false,
  } as const;
  it.each(["state1", "state2Index1"] as const)(
    "parses with %s",
    (artifactPair) => {
      expect(parseV14({ ...selected, artifactPair }).success).toBe(true);
    },
  );

  it.each([
    ["the none pair", { ...selected, artifactPair: "none" }],
    ["a null pair", { ...selected, artifactPair: null }],
    ["no authority epoch", { ...selected, authorityEpoch: undefined }],
    ["a binary payload", { ...selected, hasBinaryPayload: true }],
  ])("refuses it with %s", (_label, frame) => {
    expect(parseV14(frame).success).toBe(false);
  });

  it("is the only kind @1.4 adds to @1.3's", () => {
    const kindsOf = (
      union:
        | typeof epicStatusSubscribeServerFrameSchemaV13
        | typeof epicStatusSubscribeServerFrameSchemaV14,
    ): string[] =>
      union.options.map((option) => option.shape.kind.value).sort();

    expect(kindsOf(epicStatusSubscribeServerFrameSchemaV14)).toEqual(
      [
        ...kindsOf(epicStatusSubscribeServerFrameSchemaV13),
        "artifactPairSelected",
      ].sort(),
    );
  });
});

describe("epic.status.subscribe@1.4 downgrade", () => {
  const live = epicStatusSubscribeServerFrameSchemaV14.parse(LIVE);

  it("sends a @1.4 peer the frame unchanged", () => {
    expect(
      epicStatusFrameForNegotiatedMinor(live, EPIC_STATUS_ARTIFACT_PAIR_MINOR),
    ).toEqual(live);
  });

  it("drops the pair and nothing else for a @1.3 peer, whose schema accepts the result", () => {
    const projected = epicStatusFrameForNegotiatedMinor(
      live,
      EPIC_STATUS_ARTIFACT_PAIR_MINOR - 1,
    );

    expect(projected).not.toHaveProperty("artifactPair");
    expect(projected).toEqual(
      epicStatusSubscribeServerFrameSchemaV13.parse(STATUS_SNAPSHOT_V13),
    );
    expect(
      epicStatusSubscribeServerFrameSchemaV13.safeParse(projected).success,
    ).toBe(true);
  });

  it("sends a peer below @1.4 no artifactPairSelected frame, and a @1.4 peer the same frame", () => {
    const selected = epicStatusSubscribeServerFrameSchemaV14.parse({
      kind: "artifactPairSelected",
      authorityEpoch: "epoch-1",
      artifactPair: "state1",
      hasBinaryPayload: false,
    });

    expect(
      epicStatusFrameForNegotiatedMinor(
        selected,
        EPIC_STATUS_ARTIFACT_PAIR_MINOR,
      ),
    ).toBe(selected);
    expect(
      epicStatusFrameForNegotiatedMinor(
        selected,
        EPIC_STATUS_ARTIFACT_PAIR_MINOR - 1,
      ),
    ).toBeNull();
    expect(epicStatusFrameForNegotiatedMinor(selected, 0)).toBeNull();
  });

  it("drops an undecided pair from a snapshot for a @1.3 peer, whose schema accepts the result", () => {
    const undecided = epicStatusSubscribeServerFrameSchemaV14.parse({
      ...LIVE,
      artifactPair: null,
    });

    const projected = epicStatusFrameForNegotiatedMinor(
      undecided,
      EPIC_STATUS_ARTIFACT_PAIR_MINOR - 1,
    );

    expect(projected).not.toHaveProperty("artifactPair");
    expect(
      epicStatusSubscribeServerFrameSchemaV13.safeParse(projected).success,
    ).toBe(true);
  });

  it("still applies the older projections below it", () => {
    const projected = epicStatusFrameForNegotiatedMinor(live, 0);

    expect(projected).not.toHaveProperty("artifactPair");
    expect(projected).not.toHaveProperty("durability");
    expect(projected).not.toHaveProperty("artifactSync");
    expect(projected).not.toHaveProperty("chatMigrationGeneration");
    expect(projected).toMatchObject({
      kind: "snapshot",
      authorityEpoch: "epoch-1",
    });
  });
});

describe("taskUnavailableForClient", () => {
  const V1 = [CLIENT_CAPABILITY_TASK_UNAVAILABLE_V1];
  const V2 = [CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2];
  const capabilitySets: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["none", []],
    ["/1 only", V1],
    ["/2 only", V2],
    ["both", [...V1, ...V2]],
  ];
  const reasons: readonly TaskUnavailableReason[] = [
    "not-in-cloud",
    "old-format",
    "capacity",
    "needs-newer-app",
  ];

  it.each(reasons)(
    "tells a client %s only when it reads that reason",
    (reason) => {
      const sent = capabilitySets.map(([, capabilities]) =>
        taskUnavailableForClient(reason, capabilities),
      );
      expect(sent).toEqual(
        reason === "needs-newer-app"
          ? [undefined, undefined, reason, reason]
          : [undefined, reason, reason, reason],
      );
    },
  );
});

describe("the refusal an old client reads", () => {
  // The released client's closed enum for the field. A value off it fails the
  // client's whole fatal frame, which is why the gate above exists.
  const releasedFatalDetailsSchema = fatalErrorDetailsSchema.extend({
    taskUnavailable: z
      .enum(["not-in-cloud", "old-format", "capacity"])
      .optional(),
  });

  const fatalFor = (capabilities: readonly string[]) => {
    const taskUnavailable = taskUnavailableForClient(
      "needs-newer-app",
      capabilities,
    );
    return {
      code: "EPIC_NOT_FOUND",
      reason: "This task needs a newer app.",
      incompatibleMethods: null,
      upgradeGuidance: null,
      ...(taskUnavailable === undefined ? {} : { taskUnavailable }),
    };
  };

  it("carries no reason to a client that lists only /1, and parses under the released enum", () => {
    const fatal = fatalFor(V1_ONLY);

    expect(fatal).not.toHaveProperty("taskUnavailable");
    expect(releasedFatalDetailsSchema.safeParse(fatal).success).toBe(true);
  });

  it("would fail that enum with the raw reason", () => {
    const raw = { ...fatalFor(V1_ONLY), taskUnavailable: "needs-newer-app" };

    expect(releasedFatalDetailsSchema.safeParse(raw).success).toBe(false);
    expect(fatalErrorDetailsSchema.safeParse(raw).success).toBe(true);
  });

  it("carries the reason to a client that lists /2", () => {
    expect(fatalFor([CLIENT_CAPABILITY_TASK_UNAVAILABLE_V2])).toMatchObject({
      taskUnavailable: "needs-newer-app",
    });
  });
});
