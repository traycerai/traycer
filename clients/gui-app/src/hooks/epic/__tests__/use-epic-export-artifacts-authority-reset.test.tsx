/**
 * A Markdown export of a whole list a computer serves, over the app's own
 * task runtime, as the task's lanes move underneath it: while its archive is
 * still being built, and pressed afresh between two authorities.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneStateSnapshot,
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";

const exporting = vi.hoisted(() => ({
  create: vi.fn(),
  save: vi.fn(),
}));

// The lane driver serves no artifact body, so the export is handed one.
vi.mock("@/lib/epic-replica-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-replica-reads")>()),
  holdArtifactBody: () =>
    Promise.resolve({
      fragment: new Y.Doc().getXmlFragment("body"),
      release: () => undefined,
    }),
}));
vi.mock("@/lib/artifacts/artifact-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/artifact-export")>()),
  createArtifactExport: exporting.create,
  serializeArtifactMarkdown: () => "# Spec",
}));
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  saveBlobToDisk: exporting.save,
}));

const ROW = laneArtifactRecord({
  kind: "spec",
  id: "spec-1",
  title: "Spec",
  parentId: null,
  revision: 1,
});

const NEXT_ROW = laneArtifactRecord({
  kind: "spec",
  id: "spec-2",
  title: "Next spec",
  parentId: null,
  revision: 1,
});

let opened: OpenedStoreForTest | null = null;

interface ServedList {
  readonly lanes: LaneSessionDriver;
  readonly handle: OpenedStoreForTest;
}

/** A task serving its whole list, one row long, under its first authority. */
async function serveList(): Promise<ServedList> {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: "epic-export-reset",
    userId: null,
    writeCommand: null,
    factories: lanes.factories,
  });
  opened = handle;
  await handle.flush();
  lanes.serve(laneTask({ artifactRecords: [ROW] }));
  await handle.flush();
  return { lanes, handle };
}

/** The records lane answers from another authority, with another row. */
async function listNextAuthority(task: ServedList): Promise<void> {
  await act(async () => {
    task.lanes.stateCallbacks().onSnapshot(
      laneStateSnapshot({
        authorityEpoch: "epoch-2",
        basis: "authorityEpochChanged",
        position: 1,
        title: "Lane task",
        artifactRecords: [NEXT_ROW],
        deletedArtifacts: [],
        commentThreads: [],
      }),
    );
    await task.handle.flush();
  });
}

/** The status lane names that authority. */
async function nameNextAuthority(task: ServedList): Promise<void> {
  await act(async () => {
    task.lanes.statusCallbacks().onSnapshot(
      {
        ...laneStatusSnapshot({
          authorityEpoch: "epoch-2",
          permissionRole: "editor",
          deletion: LIVE_TASK,
          chatMigrationGeneration: null,
        }),
        artifactPair: "state1",
      },
      true,
    );
    await task.handle.flush();
  });
}

/** Exports `row` and stops inside the archive builder. */
async function pressExport(
  { handle }: ServedList,
  row: { readonly id: string; readonly title: string },
) {
  const building = Promise.withResolvers<void>();
  const archive = Promise.withResolvers<{
    readonly blob: Blob;
    readonly suggestedName: string;
  }>();
  exporting.create.mockImplementation(() => {
    building.resolve();
    return archive.promise;
  });
  const queries = new QueryClient();
  const { result } = renderHook(() => useEpicExportArtifacts(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queries}>
        <EpicSessionContext.Provider value={handle}>
          {props.children}
        </EpicSessionContext.Provider>
      </QueryClientProvider>
    ),
  });
  const outcome = Promise.withResolvers<string>();
  act(() => {
    result.current.mutate(
      {
        artifacts: [{ id: row.id, title: row.title }],
        format: "markdown",
        archive: false,
        archiveTitle: null,
        includeNested: false,
      },
      {
        onSuccess: () => outcome.resolve("success"),
        onError: (error) => outcome.resolve(error.message),
      },
    );
  });
  // A refused press never reaches the builder.
  await act(() => Promise.race([building.promise, outcome.promise]));
  return async (): Promise<string> => {
    await act(async () => {
      archive.resolve({ blob: new Blob(["# Spec"]), suggestedName: "a.md" });
      await outcome.promise;
    });
    return outcome.promise;
  };
}

beforeEach(() => {
  exporting.create.mockReset();
  exporting.save.mockReset();
  exporting.save.mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  opened?.dispose();
  opened = null;
});

describe("an export whose archive is built after its task's lanes moved", () => {
  it("saves it across a status hold under the same authority", async () => {
    const task = await serveList();
    const release = await pressExport(task, ROW);
    await act(async () => {
      task.lanes
        .statusCallbacks()
        .onConnectionStatus("reconnecting", null, null, "held");
      await task.handle.flush();
    });
    expect(task.handle.store.getState().artifactRecordMode).toBeNull();

    expect(await release()).toBe("success");
    expect(exporting.save).toHaveBeenCalledTimes(1);
  });

  it("saves nothing once another authority's list has replaced the one it read", async () => {
    const task = await serveList();
    const release = await pressExport(task, ROW);
    const { store } = task.handle;
    const loaded: boolean[] = [];
    const stop = store.subscribe((state) => {
      if (loaded.at(-1) !== state.snapshotLoaded)
        loaded.push(state.snapshotLoaded);
    });
    // The task names the new authority, then its list arrives.
    await nameNextAuthority(task);
    await listNextAuthority(task);
    stop();
    // Rows are drawn again, and only the old authority's mode is on show.
    expect(loaded).toEqual([false, true]);
    expect(store.getState().artifacts.allIds).toEqual([NEXT_ROW.id]);
    expect(store.getState().artifactRecordDisplayMode?.authorityEpoch).toBe(
      "epoch-1",
    );

    expect(await release()).toBe("The export was interrupted.");
    expect(exporting.save).not.toHaveBeenCalled();
  });
});

describe("an export pressed while its task moves to another authority", () => {
  it("holds only the old list when the new one has arrived and the task has not named it", async () => {
    const task = await serveList();
    await listNextAuthority(task);
    const { artifacts } = task.handle.store.getState();
    expect(artifacts.allIds).toEqual([ROW.id]);

    const release = await pressExport(task, ROW);

    expect(await release()).toBe("success");
    expect(exporting.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        artifacts: [expect.objectContaining({ id: ROW.id, title: ROW.title })],
      }),
    );
    expect(exporting.save).toHaveBeenCalledTimes(1);
  });

  it("saves only the new list once the task has named the new authority and drawn it", async () => {
    const task = await serveList();
    await nameNextAuthority(task);
    await listNextAuthority(task);
    const state = task.handle.store.getState();
    expect(state.artifacts.allIds).toEqual([NEXT_ROW.id]);
    expect(state.snapshotLoaded).toBe(true);
    expect(state.artifactRecordMode).toBeNull();
    expect(state.artifactRecordDisplayMode?.authorityEpoch).toBe("epoch-1");

    const release = await pressExport(task, NEXT_ROW);

    expect(await release()).toBe("success");
    expect(exporting.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        artifacts: [
          expect.objectContaining({ id: NEXT_ROW.id, title: NEXT_ROW.title }),
        ],
      }),
    );
    expect(exporting.save).toHaveBeenCalledTimes(1);
  });
});
