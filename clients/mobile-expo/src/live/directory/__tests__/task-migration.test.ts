import { describe, expect, it } from "vitest";
import { migrationIn, migrationSlice } from "../task-migration";

const base = { hasBinaryPayload: false, authorityEpoch: "e" } as const;

describe("migrationIn", () => {
  it("reads a start and its progress", () => {
    expect(migrationIn({ ...base, kind: "migrationStarted" })).toEqual({
      state: "running",
      progress: null,
    });
    expect(
      migrationIn({
        ...base,
        kind: "migrationProgress",
        phase: "upload",
        chunksDone: 1,
        chunksTotal: 4,
      }),
    ).toEqual({
      state: "running",
      progress: { phase: "upload", chunksDone: 1, chunksTotal: 4 },
    });
  });

  it("says nothing for a frame about something else", () => {
    expect(
      migrationIn({ ...base, kind: "cloudSyncStatus", status: "connected" }),
    ).toBeUndefined();
  });
});

describe("migrationSlice", () => {
  const upload = {
    state: "running",
    progress: { phase: "upload", chunksDone: 1, chunksTotal: 4 },
  } as const;

  it("is idle without a migration", () => {
    expect(migrationSlice(null, true, "reconnecting").status).toBe("idle");
  });

  it("prepares before the first progress", () => {
    const slice = migrationSlice(
      { state: "running", progress: null },
      false,
      "connected",
    );
    expect(slice).toMatchObject({ status: "running", phase: "prepare" });
    expect(slice.waitingForConnection).toBeUndefined();
  });

  it("waits for a lost computer in any phase", () => {
    expect(migrationSlice(upload, true, "connected").waitingForConnection).toBe(
      true,
    );
  });

  it("waits for the cloud only while preparing", () => {
    expect(
      migrationSlice(upload, false, "reconnecting").waitingForConnection,
    ).toBeUndefined();
    expect(
      migrationSlice(
        { state: "running", progress: null },
        false,
        "reconnecting",
      ).waitingForConnection,
    ).toBe(true);
  });

  it("shows a failure by its code", () => {
    expect(
      migrationSlice(
        { state: "failed", reason: "E_UPLOAD" },
        true,
        "connected",
      ),
    ).toMatchObject({ status: "error", failureCode: "E_UPLOAD" });
  });

  it("carries on through an erasure", () => {
    expect(
      migrationSlice(
        { state: "failed", reason: "ERASURE" },
        false,
        "connected",
      ),
    ).toMatchObject({ status: "running", phase: "prepare" });
  });
});
