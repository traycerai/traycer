import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import type { OpenedStoreForTest } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  DUE_LESSON,
  EXPECTED_LESSON,
  HIDDEN_LESSONS,
  PENDING_LESSON,
  lessonSnapshot,
  lessonSync,
  makeRig,
  openRigWithoutRecords,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";
import { useMigrationLesson } from "../use-migration-lesson";

afterEach(cleanup);

function renderLesson(handle: OpenedStoreForTest) {
  const values: (EpicMigrationLesson | null)[] = [];
  const wrapper = ({ children }: { readonly children: ReactNode }) =>
    createElement(EpicSessionContext.Provider, { value: handle }, children);
  const hook = renderHook(
    () => {
      const lesson = useMigrationLesson();
      values.push(lesson);
      return lesson;
    },
    { wrapper },
  );
  return { hook, values };
}

describe("useMigrationLesson", () => {
  it.each(HIDDEN_LESSONS)(
    "counts hidden $lesson.state as no lesson after the stream delivers it",
    async (hidden) => {
      const { rig, transport } = await makeRig(6);
      const { hook } = renderLesson(rig.handle);
      await act(async () => {
        transport.send(lessonSnapshot(hidden, "lesson-epoch-1", null));
        await rig.handle.flush();
      });
      expect(hook.result.current).toBeNull();
      expect(rig.handle.store.getState().lesson).toEqual(hidden);
    },
  );

  it("shows expected, hides it during a real disconnect, and clears on the new snapshot", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(EXPECTED_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(EXPECTED_LESSON);

    await act(async () => {
      transport.drop();
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();
    expect(rig.handle.store.getState().lesson).toEqual(EXPECTED_LESSON);

    await act(async () => {
      transport.reconnect(6, lessonSnapshot(undefined, "lesson-epoch-2", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();
  });

  it("shows a word that follows the first grant of access", async () => {
    const { rig, transport } = await openRigWithoutRecords(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send({
        ...lessonSnapshot(undefined, "lesson-epoch-1", null),
        permissionRole: null,
        securityEpoch: 0,
        artifactPair: null,
      });
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();

    await act(async () => {
      transport.send(
        parsed({
          kind: "permissionChanged",
          authorityEpoch: "lesson-epoch-1",
          securityEpoch: 1,
          permissionRole: "editor",
        }),
      );
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();

    await act(async () => {
      transport.send(lessonSync(EXPECTED_LESSON, "lesson-epoch-1"));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(EXPECTED_LESSON);

    for (const frame of [
      parsed({
        kind: "migrationProgress",
        authorityEpoch: "lesson-epoch-1",
        phase: "upload",
        chunksDone: 1,
        chunksTotal: 2,
      }),
      parsed({
        kind: "migrationFailed",
        authorityEpoch: "lesson-epoch-1",
        reason: "failed",
      }),
    ]) {
      await act(async () => {
        transport.send(frame);
        await rig.handle.flush();
      });
      expect(hook.result.current).toEqual(EXPECTED_LESSON);
    }
  });

  it("hides the word when access changes", async () => {
    const { rig, transport } = await openRigWithoutRecords(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(DUE_LESSON);

    await act(async () => {
      transport.send(
        parsed({
          kind: "permissionChanged",
          authorityEpoch: "lesson-epoch-1",
          securityEpoch: 2,
          permissionRole: null,
        }),
      );
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();
  });

  it("hides the stored word when a frame names a new authority epoch", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook } = renderLesson(rig.handle);

    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(DUE_LESSON);

    await act(async () => {
      transport.send(
        parsed({
          kind: "dirtyChanged",
          authorityEpoch: "lesson-epoch-2",
          dirty: true,
        }),
      );
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();
    expect(rig.handle.store.getState().lesson).toEqual(DUE_LESSON);
  });

  it("hides a late cloud status word after the new epoch snapshot", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    await act(async () => {
      transport.send(lessonSnapshot(undefined, "lesson-epoch-2", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();

    await act(async () => {
      transport.send(lessonSync(DUE_LESSON, "lesson-epoch-1"));
      await rig.handle.flush();
    });
    expect(hook.result.current).toBeNull();
  });

  it("shows a word when a later snapshot returns to an earlier epoch name", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    await act(async () => {
      transport.send(lessonSnapshot(undefined, "lesson-epoch-2", null));
      await rig.handle.flush();
    });
    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(DUE_LESSON);
  });

  it("moves directly from expected to pending across an authority replacement", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook, values } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(EXPECTED_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(EXPECTED_LESSON);
    const beforeReplacement = values.length;

    await act(async () => {
      transport.send(lessonSnapshot(PENDING_LESSON, "lesson-epoch-2", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(PENDING_LESSON);
    expect(values.slice(beforeReplacement)).toContainEqual(PENDING_LESSON);
    expect(values.slice(beforeReplacement)).not.toContain(null);
  });

  it("keeps the word visible across a held pause and continued resume", async () => {
    const { rig, transport } = await makeRig(6);
    const { hook } = renderLesson(rig.handle);
    await act(async () => {
      transport.send(lessonSnapshot(DUE_LESSON, "lesson-epoch-1", null));
      await rig.handle.flush();
    });
    expect(hook.result.current).toEqual(DUE_LESSON);

    await act(async () => {
      transport.hold();
      await rig.handle.flush();
    });
    expect(rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(true);
    expect(hook.result.current).toEqual(DUE_LESSON);

    await act(async () => {
      transport.resume();
      await rig.handle.flush();
    });
    expect(rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(true);
    expect(hook.result.current).toEqual(DUE_LESSON);
  });
});
