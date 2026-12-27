/**
 * A Markdown export of a whole list a computer serves, over the app's own
 * task runtime, as the task's lanes move underneath it: while its archive is
 * still being built, and pressed afresh between two authorities.
 */
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEpicExportArtifacts } from "@/hooks/epic/use-epic-export-artifacts-mutation";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/registry";
import type { EpicArtifactRecord } from "@traycer/protocol/host/epic/state-subscribe";
import { createFakeEpicIndexQuestions } from "@/lib/host/test-support/fake-epic-index-questions";
import { stampIndexExportStream } from "@/lib/host/test-support/fake-index-export-stream-client";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
} from "@/lib/registries/epic-session-registry";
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
  browserPicker: false,
}));

vi.mock("@/lib/artifacts/artifact-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/artifact-export")>()),
  createArtifactExport: exporting.create,
  serializeArtifactMarkdown: () => "# Spec",
}));
vi.mock("@/hooks/files/use-file-save-host", () => ({
  useFileSaveHost: () =>
    exporting.browserPicker
      ? null
      : {
          saveFile: exporting.save,
          saveRoute: "download",
          openSavedFile: null,
          downloadFile: null,
          downloadUrl: null,
        },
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
  readonly queries: QueryClient;
  readonly hostClient: HostClient<HostRpcRegistry>;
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
  lanes.stateCallbacks().onNegotiatedMajor?.(1);
  lanes.serve(laneTask({ artifactRecords: [ROW] }));
  await handle.flush();
  const queries = new QueryClient();
  const { hostClient } = createFakeEpicIndexQuestions(queries);
  stampIndexExportStream(handle, mockLocalHostEntry.hostId);
  return { lanes, handle, queries, hostClient };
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
function beginExport(
  { handle, queries, hostClient }: ServedList,
  row: { readonly id: string; readonly title: string },
  includeNested: boolean,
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
  const { result } = renderHook(() => useEpicExportArtifacts(), {
    wrapper: (props: { readonly children: ReactNode }) => (
      <QueryClientProvider client={queries}>
        <EpicSessionHostClientContext.Provider value={hostClient}>
          <EpicSessionContext.Provider value={handle}>
            {props.children}
          </EpicSessionContext.Provider>
        </EpicSessionHostClientContext.Provider>
      </QueryClientProvider>
    ),
  });
  const outcome = Promise.withResolvers<string>();
  act(() => {
    result.current.mutate(
      {
        artifacts: [{ id: row.id, title: row.title }],
        format: "markdown",
        archive: includeNested,
        archiveTitle: null,
        includeNested,
      },
      {
        onSuccess: () => outcome.resolve("success"),
        onError: (error) => outcome.resolve(error.message),
      },
    );
  });
  return {
    buildingOrOutcome: Promise.race([building.promise, outcome.promise]),
    release: async (): Promise<string> => {
      await act(async () => {
        archive.resolve({ blob: new Blob(["# Spec"]), suggestedName: "a.md" });
        await outcome.promise;
      });
      return outcome.promise;
    },
  };
}

async function answerExportList(
  task: ServedList,
  records: readonly EpicArtifactRecord[],
): Promise<void> {
  await act(async () => {
    const replacement = task.lanes.stateCallbacks();
    replacement.onNegotiatedMajor?.(1);
    replacement.onConnectionStatus("open", null, null, null);
    replacement.onSnapshot(
      laneStateSnapshot({
        authorityEpoch: "epoch-1",
        basis: "cold",
        position: 1,
        title: "Lane task",
        artifactRecords: records,
        deletedArtifacts: [],
        commentThreads: [],
      }),
    );
    await task.handle.flush();
  });
}

async function pressExport(task: ServedList, row: EpicArtifactRecord) {
  const retainedStream = task.lanes.stateCallbacks();
  const pending = beginExport(task, row, false);
  await act(() => task.handle.flush());
  expect(task.lanes.stateCallbacks()).not.toBe(retainedStream);
  await answerExportList(task, [row]);
  await act(() => pending.buildingOrOutcome);
  return pending.release;
}

beforeEach(() => {
  exporting.create.mockReset();
  exporting.browserPicker = false;
  exporting.save.mockReset();
  exporting.save.mockResolvedValue(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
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

it("ends an export of held rows if another task authority takes over before their fresh read", async () => {
  const task = await serveList();
  await act(async () => {
    task.lanes
      .statusCallbacks()
      .onConnectionStatus("reconnecting", null, null, "held");
    await task.handle.flush();
  });
  const pending = beginExport(task, ROW, true);
  await act(() => task.handle.flush());
  await nameNextAuthority(task);
  await listNextAuthority(task);

  expect(await pending.release()).toBe("The export was interrupted.");
  expect(exporting.create).not.toHaveBeenCalled();
  expect(exporting.save).not.toHaveBeenCalled();
});

async function serveResumedList(): Promise<ServedList> {
  const task = await serveList();
  const retainedStream = task.lanes.stateCallbacks();
  const resumed = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "resumed",
    hasBinaryPayload: false,
    authorityEpoch: "epoch-1",
    position: 0,
    reconciledWithCloud: true,
  });
  if (resumed.kind !== "resumed") throw new Error("expected a resume");
  await act(async () => {
    retainedStream.onConnectionStatus("reconnecting", null, null, "held");
    retainedStream.onNegotiatedMajor?.(1);
    retainedStream.onConnectionStatus("open", null, null, "held");
    retainedStream.onResumed(resumed);
    await task.handle.flush();
  });
  expect(task.handle.store.getState().artifactRecordMode?.pair).toBe("state1");
  expect(task.handle.store.getState().artifactMembershipNeedsSnapshot).toBe(
    true,
  );
  return task;
}

it("enumerates nested documents after a fresh list replaces resumed rows", async () => {
  const task = await serveResumedList();
  const retainedStream = task.lanes.stateCallbacks();
  const pending = beginExport(task, ROW, true);
  await act(() => task.handle.flush());
  expect(exporting.create).not.toHaveBeenCalled();
  expect(task.lanes.stateCallbacks()).not.toBe(retainedStream);

  const child = { ...NEXT_ROW, parentId: ROW.id };
  await answerExportList(task, [ROW, child]);
  await act(() => pending.buildingOrOutcome);
  expect(await pending.release()).toBe("success");
  expect(exporting.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      artifacts: [
        expect.objectContaining({ id: ROW.id }),
        expect.objectContaining({ id: child.id }),
      ],
    }),
  );
});

it("writes nothing when the task changes authority while the browser picker is open", async () => {
  const task = await serveList();
  exporting.browserPicker = true;
  const openedPicker = Promise.withResolvers<void>();
  const write = vi.fn(() => Promise.resolve());
  const createWritable = vi.fn(() =>
    Promise.resolve({
      write,
      close: () => Promise.resolve(),
      abort: () => Promise.resolve(),
    }),
  );
  const picked = Promise.withResolvers<{
    name: string;
    createWritable: typeof createWritable;
  }>();
  vi.stubGlobal("showSaveFilePicker", () => {
    openedPicker.resolve();
    return picked.promise;
  });
  const release = await pressExport(task, ROW);
  const outcome = release();
  await openedPicker.promise;
  await nameNextAuthority(task);
  await listNextAuthority(task);
  picked.resolve({ name: "export.zip", createWritable });

  expect(await outcome).toBe("The export was interrupted.");
  expect(createWritable).not.toHaveBeenCalled();
});
