import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  devicePreferenceOperationKey,
  devicePreferenceOperationSchema,
  type DevicePreferenceOperation,
} from "@traycer-clients/shared/device-preference-operations";
import { applyDevicePreferenceOperation } from "@/lib/persist/apply-device-preference-operation";
import { parseReadMarksByEpic } from "@/stores/epics/artifact-read-marks-record";
import {
  closeMains,
  createMain,
  openWindow,
} from "./two-window-preferences.fixture";

const KEY = "traycer-gui-app:artifact-read-marks";

function watermark(
  epicId: string,
  history: string,
  mark: string,
): DevicePreferenceOperation {
  return { kind: "artifact-read-watermark", epicId, history, watermark: mark };
}

function read(
  epicId: string,
  history: string,
  artifactId: string,
  activity: string,
): DevicePreferenceOperation {
  return { kind: "artifact-read-mark", epicId, history, artifactId, activity };
}

describe("device read marks: the applier", () => {
  it("routes both operations to the read-marks record", () => {
    expect(devicePreferenceOperationKey(watermark("e", "h", "1"))).toBe(KEY);
    expect(devicePreferenceOperationKey(read("e", "h", "a", "2"))).toBe(KEY);
  });

  it("refuses an activity that is not a decimal string without leading zeros", () => {
    expect(
      devicePreferenceOperationSchema.safeParse(watermark("e", "h", "007"))
        .success,
    ).toBe(false);
    expect(
      devicePreferenceOperationSchema.safeParse(read("e", "h", "a", "12"))
        .success,
    ).toBe(true);
  });

  it("starts a task's record with the issued watermark and no marks", () => {
    const outcome = applyDevicePreferenceOperation(
      null,
      0,
      watermark("e", "h1", "10"),
    );

    expect(outcome).toEqual({
      kind: "applied",
      record: {
        version: 0,
        state: {
          marksByEpic: { e: { history: "h1", watermark: "10", marks: {} } },
        },
      },
    });
  });

  it("records a read above the watermark and then drops it when a higher watermark is issued", () => {
    const first = applyDevicePreferenceOperation(
      null,
      0,
      watermark("e", "h1", "10"),
    );
    if (first.kind !== "applied") throw new Error("not applied");
    const marked = applyDevicePreferenceOperation(
      first.record,
      0,
      read("e", "h1", "a", "15"),
    );
    if (marked.kind !== "applied") throw new Error("not applied");
    expect(marked.record.state).toEqual({
      marksByEpic: {
        e: { history: "h1", watermark: "10", marks: { a: "15" } },
      },
    });

    const raised = applyDevicePreferenceOperation(
      marked.record,
      0,
      watermark("e", "h1", "20"),
    );

    expect(raised).toEqual({
      kind: "applied",
      record: {
        version: 0,
        state: {
          marksByEpic: { e: { history: "h1", watermark: "20", marks: {} } },
        },
      },
    });
  });

  it("changes nothing for a read at or below the watermark", () => {
    const first = applyDevicePreferenceOperation(
      null,
      0,
      watermark("e", "h1", "10"),
    );
    if (first.kind !== "applied") throw new Error("not applied");

    expect(
      applyDevicePreferenceOperation(
        first.record,
        0,
        read("e", "h1", "a", "10"),
      ),
    ).toEqual({ kind: "unchanged" });
  });

  it("does not read a task's entry of another shape, and replaces it on the next watermark", () => {
    const record = {
      version: 0,
      state: {
        marksByEpic: {
          e: { seedAt: 5, lastSeen: { a: 3 } },
          other: { history: "h9", watermark: "4", marks: { z: "7" } },
        },
      },
    };

    expect(
      applyDevicePreferenceOperation(record, 0, read("e", "h1", "a", "15")),
    ).toEqual({ kind: "unchanged" });
    expect(
      applyDevicePreferenceOperation(record, 0, watermark("e", "h1", "10")),
    ).toEqual({
      kind: "applied",
      record: {
        version: 0,
        state: {
          marksByEpic: {
            e: { history: "h1", watermark: "10", marks: {} },
            other: { history: "h9", watermark: "4", marks: { z: "7" } },
          },
        },
      },
    });
  });
});

describe("device read marks: the record", () => {
  it("keeps the entry of a task and the mark of an artifact whose id is __proto__", () => {
    const persisted: unknown = JSON.parse(
      '{"__proto__":{"history":"h1","watermark":"1","marks":{"__proto__":"5"}}}',
    );

    const parsed = parseReadMarksByEpic(persisted);

    expect(Object.keys(parsed)).toEqual(["__proto__"]);
    expect(Object.entries(Object.values(parsed)[0].marks)).toEqual([
      ["__proto__", "5"],
    ]);
  });
});

describe("device read marks: the store", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await closeMains();
  });

  it("restores the watermark and marks in a window opened later", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/artifact-read-marks-store");
    first.useArtifactReadMarksStore.getState().issueWatermark("e", "h1", "10");
    first.useArtifactReadMarksStore.getState().recordRead("e", "h1", "a", "15");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/artifact-read-marks-store");

    expect(fresh.useArtifactReadMarksStore.getState().marksByEpic).toEqual({
      e: { history: "h1", watermark: "10", marks: { a: "15" } },
    });
    expect(fresh.artifactReadMarksPort("e").read()).toEqual({
      history: "h1",
      watermark: "10",
      marks: { a: "15" },
    });
  });

  it("keeps the reads two windows recorded", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const first = await import("@/stores/epics/artifact-read-marks-store");
    first.useArtifactReadMarksStore.getState().issueWatermark("e", "h1", "10");
    await openWindow(main, "window-2");
    const second = await import("@/stores/epics/artifact-read-marks-store");
    first.useArtifactReadMarksStore.getState().recordRead("e", "h1", "a", "15");
    second.useArtifactReadMarksStore
      .getState()
      .recordRead("e", "h1", "b", "16");
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/artifact-read-marks-store");

    expect(
      fresh.useArtifactReadMarksStore.getState().marksByEpic.e.marks,
    ).toEqual({
      a: "15",
      b: "16",
    });
  });

  it("does not read what the old read-state store saved", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const old = await import("@/stores/epics/artifact-read-state-store");
    old.useArtifactReadStateStore
      .getState()
      .seedEpicArtifacts("e", [{ id: "a", updatedAt: 1_000 }]);
    await main.flush();

    await openWindow(main, "fresh");
    const fresh = await import("@/stores/epics/artifact-read-marks-store");

    expect(fresh.useArtifactReadMarksStore.getState().marksByEpic).toEqual({});
    expect(fresh.artifactReadMarksPort("e").read()).toBeNull();
  });

  it("changes nothing for a read the record already holds", async () => {
    const main = await createMain();
    await openWindow(main, "window-1");
    const store = await import("@/stores/epics/artifact-read-marks-store");
    store.useArtifactReadMarksStore.getState().issueWatermark("e", "h1", "10");

    expect(
      store.useArtifactReadMarksStore
        .getState()
        .recordRead("e", "h1", "a", "9"),
    ).toBe(false);
    expect(
      store.useArtifactReadMarksStore
        .getState()
        .recordRead("e", "h1", "a", "11"),
    ).toBe(true);
    expect(
      store.useArtifactReadMarksStore
        .getState()
        .recordRead("e", "h1", "a", "11"),
    ).toBe(false);
  });
});
