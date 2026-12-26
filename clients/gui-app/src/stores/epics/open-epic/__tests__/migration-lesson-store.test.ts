import { describe, expect, it } from "vitest";
import { epicStatusFrameForNegotiatedMinor } from "@traycer/protocol/host/epic/status-subscribe";
import {
  DUE_LESSON,
  EXPECTED_LESSON,
  PENDING_LESSON,
  lessonSnapshot,
  lessonSync,
  makeRig,
  parsed,
} from "../test-support/migration-lesson-stream-rig";

const EPOCH = "lesson-epoch-1";

describe("migration lesson through the parsed status stream and store", () => {
  it("projects due with its migration date and saved tick", async () => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(DUE_LESSON, EPOCH, null));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(DUE_LESSON);
  });

  it.each([
    ["absent snapshot", lessonSnapshot(undefined, EPOCH, null)],
    ["unknown snapshot word", lessonSnapshot({ state: "later" }, EPOCH, null)],
    ["absent cloud status", lessonSync(undefined, EPOCH)],
    ["unknown cloud status word", lessonSync({ state: "later" }, EPOCH)],
  ])("clears expected on a %s", async (_label, rawFrame) => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(EXPECTED_LESSON, EPOCH, null));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(EXPECTED_LESSON);
    transport.send(rawFrame);
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it.each([EXPECTED_LESSON, PENDING_LESSON, DUE_LESSON])(
    "sets the word from cloudSyncStatus: $state",
    async (lesson) => {
      const { rig, transport } = await makeRig(6);
      transport.send(lessonSync(lesson, EPOCH));
      await rig.handle.flush();
      expect(rig.handle.store.getState().lesson).toEqual(lesson);
    },
  );

  it.each([
    { kind: "migrationStarted", authorityEpoch: EPOCH },
    {
      kind: "migrationProgress",
      authorityEpoch: EPOCH,
      phase: "upload",
      chunksDone: 1,
      chunksTotal: 2,
    },
    { kind: "migrationFailed", authorityEpoch: EPOCH, reason: "failed" },
    { kind: "migrationNotAllowed", authorityEpoch: EPOCH },
    { kind: "dirtyChanged", authorityEpoch: EPOCH, dirty: true },
    {
      kind: "permissionChanged",
      authorityEpoch: EPOCH,
      securityEpoch: 2,
      permissionRole: "editor",
    },
    {
      kind: "artifactPairSelected",
      authorityEpoch: EPOCH,
      artifactPair: "state1",
    },
  ])("keeps due through $kind", async (transition) => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(DUE_LESSON, EPOCH, null));
    await rig.handle.flush();
    transport.send(parsed(transition));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(DUE_LESSON);
    transport.send(lessonSync(undefined, EPOCH));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it("keeps due through a chat migration result for the snapshot generation", async () => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(DUE_LESSON, EPOCH, "generation-1"));
    await rig.handle.flush();
    transport.send(
      parsed({
        kind: "chatMigrationResult",
        authorityEpoch: EPOCH,
        generation: "generation-1",
        seq: 1,
        runId: 0,
        quiet: false,
        outcome: "done",
        reason: null,
        kindlessAreUpdating: false,
        chatCreateReadiness: "ready",
        uncheckedChatIds: [],
        setAsideChatIds: [],
        counts: {
          labelled: 0,
          unchecked: 0,
          setAside: 0,
          waiting: 0,
        },
        progress: null,
      }),
    );
    await rig.handle.flush();
    expect(rig.handle.store.getState().chatMigration.seq).toBe(1);
    expect(rig.handle.store.getState().lesson).toEqual(DUE_LESSON);
  });

  it("keeps the word when a frame without one names a new authority epoch", async () => {
    const { rig, transport } = await makeRig(6);
    transport.send(lessonSnapshot(EXPECTED_LESSON, EPOCH, null));
    await rig.handle.flush();
    transport.send(
      parsed({
        kind: "dirtyChanged",
        authorityEpoch: "lesson-epoch-2",
        dirty: true,
      }),
    );
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toEqual(EXPECTED_LESSON);
    transport.send(lessonSync(undefined, "lesson-epoch-2"));
    await rig.handle.flush();
    expect(rig.handle.store.getState().lesson).toBeNull();
  });

  it.each([0, 1, 2, 3, 4, 5])(
    "clears due and reopens on the first snapshot after reconnect to minor %s",
    async (minor) => {
      const { rig, transport } = await makeRig(6);
      transport.send(lessonSnapshot(DUE_LESSON, EPOCH, null));
      await rig.handle.flush();
      expect(rig.handle.store.getState().lesson).toEqual(DUE_LESSON);
      const frame = epicStatusFrameForNegotiatedMinor(
        parsed(lessonSnapshot(undefined, "lesson-epoch-2", null)),
        minor,
      );
      if (frame === null) throw new Error("snapshot was not projected");
      transport.reconnect(minor, frame);
      await rig.handle.flush();
      expect(rig.handle.store.getState().lesson).toBeNull();
      expect(rig.handle.store.getState().connectionStatus).toBe("open");
    },
  );
});
