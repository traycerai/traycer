import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";

/*
 * `epic.deletedArtifacts.list` and `.revive` at 2.0: a records answer carries no
 * version-log field, and a 1.x answer is carried over as it stands in a legacy
 * arm, with no delete id or history made up for it.
 */
const LIST = "epic.deletedArtifacts.list";
const REVIVE = "epic.deletedArtifacts.revive";
const READ = "epic.deletedArtifacts.read";

const list = () => hostRpcRegistry[LIST][2].versions[0].contract;
const revive = () => hostRpcRegistry[REVIVE][2].versions[0].contract;
const read = () => hostRpcRegistry[READ][2].versions[0].contract;

const recordsEntry = {
  artifactId: "a1",
  deleteId: "d1",
  deletedAt: 1_700_000_000_000,
  title: null,
  kind: "canvas",
};
const legacyEntry = {
  artifactId: "a1",
  title: "Plan",
  deletedAt: 1_700_000_000_000,
  versionCount: 3,
  lastContentHash: "a".repeat(64),
  lastObservationId: "observation-a",
  unrestorable: null,
};
const legacyRevival = {
  artifactId: "a1",
  status: "clean" as const,
  newObservationId: "observation-b",
  contentHash: "b".repeat(64),
  folderName: "plan",
  parentId: null,
  parentMissing: false,
  artifactRoomId: null,
};
const queued = {
  source: "records",
  status: "queued",
  artifactId: "a1",
  deleteId: "d1",
};

describe("epic.deletedArtifacts.list@2.0", () => {
  it("takes a page request and answers a records page with its cursor", () => {
    const request = { epicId: "e1", cursor: "next", limit: 20 };
    const page = {
      source: "records",
      entries: [recordsEntry],
      nextCursor: "after",
    };
    expect(list().requestSchema.parse(request)).toEqual(request);
    expect(list().responseSchema.parse(page)).toEqual(page);
  });

  it("drops version-log fields from a records entry", () => {
    expect(
      list().responseSchema.parse({
        source: "records",
        entries: [{ ...recordsEntry, versionCount: 3, unrestorable: null }],
        nextCursor: null,
      }),
    ).toEqual({
      source: "records",
      entries: [recordsEntry],
      nextCursor: null,
    });
  });

  it("answers a version-log page in the legacy arm, with no cursor", () => {
    const response = {
      source: "legacy",
      entries: [legacyEntry],
      nextCursor: null,
    };
    expect(list().responseSchema.parse(response)).toEqual(response);
  });
});

describe("epic.deletedArtifacts.revive@2.0", () => {
  it("names the delete it restores", () => {
    const request = { epicId: "e1", artifactId: "a1", deleteId: "d1" };
    expect(revive().requestSchema.parse(request)).toEqual(request);
  });

  it.each(["queued", "already-live", "stale"])("answers %s", (status) => {
    const answer = { ...queued, status };
    expect(revive().responseSchema.parse(answer)).toEqual(answer);
  });

  it("refuses a queued answer without its deleteId", () => {
    const answer = Object.fromEntries(
      Object.entries(queued).filter(([key]) => key !== "deleteId"),
    );
    expect(revive().responseSchema.safeParse(answer).success).toBe(false);
  });

  it("never hands the app the host's batch id", () => {
    expect(
      revive().responseSchema.parse({ ...queued, batchId: "batch-1" }),
    ).toEqual(queued);
  });

  it("answers a version-log revival in the legacy arm", () => {
    const response = { source: "legacy", ...legacyRevival };
    expect(revive().responseSchema.parse(response)).toEqual(response);
  });
});

it("only a 2.1 restore can be continued while the host waits for text", () => {
  const current = hostRpcRegistry[REVIVE][2].versions[1].contract;
  const waiting = { ...queued, status: "waiting-for-text" };
  expect(revive().responseSchema.safeParse(waiting).success).toBe(false);
  expect(current.responseSchema.parse(waiting)).toEqual(waiting);
  const request = { epicId: "e1", artifactId: "a1", deleteId: "d1" };
  expect(current.requestSchema.parse(request)).toEqual(request);
  const next = { ...request, continueWaiting: true };
  expect(current.requestSchema.parse(next)).toEqual(next);
  expect(revive().requestSchema.parse(next)).toEqual(request);
});

const legacyReads = [
  { kind: "unavailable", reason: "not_deleted" },
  {
    kind: "file",
    name: "Quarterly numbers",
    object: {
      sha256: "c".repeat(64),
      byteLength: 2048,
      mediaType: "application/pdf",
    },
  },
] as const;

describe("epic.deletedArtifacts.read@2.0", () => {
  it("names the delete it reads", () => {
    const request = { epicId: "e1", artifactId: "a1", deleteId: "d1" };
    expect(read().requestSchema.parse(request)).toEqual(request);
    expect(
      read().requestSchema.safeParse({ epicId: "e1", artifactId: "a1" })
        .success,
    ).toBe(false);
  });

  it("answers the markdown a deleted artifact held", () => {
    const answer = {
      source: "records",
      kind: "markdown",
      markdown: "# The body",
    };
    expect(read().responseSchema.parse(answer)).toEqual(answer);
  });

  it.each([
    "stale",
    "not-deleted",
    "invalid",
    "notHeldOffline",
    "removedByExpiry",
    "noAccess",
    "notStored",
  ])("answers unavailable for %s, never an empty markdown body", (reason) => {
    const answer = { source: "records", kind: "unavailable", reason };
    expect(read().responseSchema.parse(answer)).toEqual(answer);
  });

  it("refuses a reason it does not name", () => {
    expect(
      read().responseSchema.safeParse({
        source: "records",
        kind: "unavailable",
        reason: "missing_blob",
      }).success,
    ).toBe(false);
  });

  it.each(legacyReads)(
    "answers a version-log $kind read in the legacy arm",
    (legacy) => {
      const response = { source: "legacy", ...legacy };
      expect(read().responseSchema.parse(response)).toEqual(response);
    },
  );
});
