import type { EpicIndexReadResponse } from "@traycer/protocol/host/epic/index-read";
/**
 * A rename, status change or move made through the store, drawn by the
 * readers of a state@2 index session: each reader family reads the store's
 * `indexWrites` from its own session handle.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeWorkerPort } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import {
  ROOT_LEVEL,
  SORT_BY_NAME,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { useArtifactCardFacts } from "@/components/chat/segments/use-artifact-card-facts";
import {
  publishSidebarIndexSource,
  withdrawSidebarIndexSource,
  readSidebarIndexDrop,
} from "@/components/epic-canvas/dnd/sidebar-index-reparent";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEpicTabDisplayTitle } from "@/lib/epic-selectors";
import { useLiveArtifactStatus } from "@/hooks/epic/use-live-artifact-status";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { ArtifactIndexSessionContext } from "@/stores/epics/artifact-index/artifact-index-session-context";
import {
  artifactIndexTreeRowAt,
  type ArtifactIndexTreeLayout,
  TASK_ROOT,
} from "@/stores/epics/artifact-index/artifact-index-tree";
import { useArtifactIndexTree } from "@/stores/epics/artifact-index/use-artifact-index-tree";
import { createOpenEpicStore } from "@/stores/epics/open-epic/store";
import type {
  OpenEpicStoreOptions,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import { openLaneRecords, type LaneRecords } from "./lane-write-rig";

const EPIC_ID = "epic-lane-write-readers";

interface Rig {
  readonly handle: OpenEpicStoreHandle;
  readonly records: LaneRecords;
  readonly wrapper: (props: { readonly children: ReactNode }) => ReactNode;
}

const rigs: Rig[] = [];

afterEach(() => {
  cleanup();
  for (const rig of rigs.splice(0)) {
    rig.handle.dispose();
    rig.records.dispose();
  }
});

function openRig(
  readArtifactPage: OpenEpicStoreOptions["readArtifactPage"],
): Rig {
  const folder = entryOf("q", {});
  const records = openLaneRecords([
    entryOf("t1", { kind: "ticket", title: "base" }),
    entryOf("m1", {}),
    { ...folder, artifact: { ...folder.artifact, layout: "folder" } },
  ]);
  const call = vi.fn<RuntimeWorkerPort["call"]>();
  let issued = 0;
  call.mockImplementation(() => {
    issued += 1;
    return Promise.resolve({ outcome: "enqueued", commandId: `c${issued}` });
  });
  const handle = createOpenEpicStore({
    ...(readArtifactPage === undefined ? {} : { readArtifactPage }),
    epicId: EPIC_ID,
    userId: null,
    hostId: "test-host",
    onWakeTransport: () => undefined,
    runtime: {
      port: { call },
      command: () => undefined,
      awarenessOut: () => undefined,
      currentUser: () => undefined,
      detach: () => undefined,
      dispose: () => undefined,
    },
    accounting: createProcessBackedAccountingPort({
      hostId: "test-host",
      epicId: EPIC_ID,
      environment: createRendererRuntimeEnvironment(),
    }),
    artifactRecords: records.port,
  });
  handle.projection.apply(
    {
      artifactRecordMode: {
        pair: readArtifactPage === undefined ? "state2Index1" : "state2Read1",
        authorityEpoch: records.authority(),
        replicaGeneration: 0,
        cycle: 1,
      },
    },
    1,
  );
  const rig: Rig = {
    handle,
    records,
    wrapper: ({ children }) =>
      createElement(
        EpicSessionContext.Provider,
        { value: handle },
        createElement(
          ArtifactIndexSessionContext.Provider,
          { value: records.session },
          children,
        ),
      ),
  };
  rigs.push(rig);
  return rig;
}

async function write(
  rig: Rig,
  artifactId: string,
  intent:
    | { readonly kind: "rename-artifact"; readonly title: string }
    | { readonly kind: "reparent-artifact"; readonly parentId: string | null }
    | { readonly kind: "update-artifact-status"; readonly status: 2 },
): Promise<void> {
  rig.records.pin(artifactId);
  const full =
    intent.kind === "update-artifact-status"
      ? { ...intent, artifactId, artifactType: "ticket" as const }
      : { ...intent, artifactId };
  await act(async () => {
    await rig.handle.store.getState().enqueueWriteCommand(full);
  });
  act(() => rig.records.settle());
}

function ids(layout: ArtifactIndexTreeLayout): string[] {
  const found: string[] = [];
  for (let index = 0; index < layout.root.flatSize; index += 1) {
    const row = artifactIndexTreeRowAt(layout, index);
    if (row?.kind === "artifact") found.push(row.row.artifact.id);
  }
  return found;
}

describe("the readers of a lane write made through the store", () => {
  it("holds the drawn page while the task selection is withdrawn and fences its pending read", async () => {
    const sent = Array.from({ length: 3 }, () =>
      Promise.withResolvers<{
        readonly signal: AbortSignal;
        readonly current: () => boolean;
        readonly reply: (
          value: EpicIndexReadResponse,
        ) => Promise<EpicIndexReadResponse>;
      }>(),
    );
    let count = 0;
    const rig = openRig((request, signal, current) => {
      const pending = Promise.withResolvers<EpicIndexReadResponse>();
      sent[count].resolve({
        signal,
        current,
        reply(value) {
          pending.resolve(value);
          return pending.promise;
        },
      });
      count += 1;
      expect(request.authorityEpoch).toBe(rig.records.authority());
      return pending.promise;
    });
    const pages = rig.handle.artifactPages;
    if (pages === undefined)
      throw new Error("Expected the artifact page source");
    const expected = (
      published: number,
      title: string,
    ): EpicIndexReadResponse => ({
      authorityEpoch: rig.records.authority(),
      revision: { published, edits: 0 },
      windows: [
        {
          total: 1,
          folderCount: 0,
          points: [],
          rows: [
            {
              row: "artifact",
              artifact: entryOf("first", { title }).artifact,
              childCount: 0,
            },
          ],
        },
      ],
      ids: [],
      ancestors: [],
      reveal: null,
    });
    const committed = (published: number): Promise<void> =>
      new Promise((resolve) => {
        const stop = pages.store.subscribe(({ cache }) => {
          if (cache.revision?.published !== published) return;
          stop();
          resolve();
        });
      });
    pages.setDemand({
      windows: [{ ...ROOT_LEVEL, offset: 0, limit: 1 }],
      ids: [],
    });
    const first = await sent[0].promise;
    const firstPaint = committed(5);
    await first.reply(expected(5, "Before hold"));
    await firstPaint;
    const scope = pages.store.getState().scope;
    const deletionCue = pages.store.getState().deletions;

    pages.refresh();
    const read = await sent[1].promise;
    expect(read.current()).toBe(true);
    rig.handle.projection.apply({ artifactRecordMode: null }, 2);
    expect(read.signal.aborted).toBe(true);
    expect(read.current()).toBe(false);
    await act(async () => {
      await read.reply(expected(99, "Expired answer"));
    });
    expect(pages.store.getState().scope).toBe(scope);
    expect(pages.store.getState().cache.revision?.published).toBe(5);

    rig.handle.projection.apply(
      {
        artifactRecordMode: {
          pair: "state2Read1",
          authorityEpoch: rig.records.authority(),
          replicaGeneration: 0,
          cycle: 2,
        },
      },
      3,
    );
    const replacement = await sent[2].promise;
    expect(pages.store.getState().scope).not.toBe(scope);
    expect(pages.store.getState().deletions).toBe(deletionCue + 1);
    const newPaint = committed(1);
    await replacement.reply(expected(1, "After reconnect"));
    await newPaint;
    expect(pages.store.getState().cache.revision?.published).toBe(1);
  });

  it("draws a status change in the live status", async () => {
    const rig = openRig(undefined);
    const status = renderHook(() => useLiveArtifactStatus("t1"), {
      wrapper: rig.wrapper,
    });
    act(() => rig.records.pin("t1"));
    expect(status.result.current).toBe(0);

    await write(rig, "t1", { kind: "update-artifact-status", status: 2 });

    expect(status.result.current).toBe(2);
  });

  it("draws a rename in a tab's title", async () => {
    const rig = openRig(undefined);
    const client = new QueryClient();
    const title = renderHook(
      () =>
        useEpicTabDisplayTitle(
          {
            id: "t1",
            name: "base",
            type: "ticket",
            hostId: null,
            titleOwner: { withheld: false, ownerUserId: null },
          },
          EPIC_ID,
          null,
        ),
      {
        wrapper: ({ children }) =>
          createElement(
            QueryClientProvider,
            { client },
            rig.wrapper({ children }),
          ),
      },
    );
    act(() => rig.records.pin("t1"));
    expect(title.result.current.display).toBe("base");

    await write(rig, "t1", { kind: "rename-artifact", title: "new" });

    expect(title.result.current.display).toBe("new");
    client.clear();
  });

  it("draws a rename in the chat card's shown artifact, and leaves its live one", async () => {
    const rig = openRig(undefined);
    const facts = renderHook(() => useArtifactCardFacts("t1"), {
      wrapper: rig.wrapper,
    });
    act(() => rig.records.settle());

    await write(rig, "t1", { kind: "rename-artifact", title: "new" });

    expect(facts.result.current.shown?.title).toBe("new");
    expect(facts.result.current.live?.title).toBe("base");
  });

  it("keeps the served tree, which a selection, an export and a delete read, as the lane has it", async () => {
    const rig = openRig(undefined);
    const tree = renderHook(
      () =>
        useArtifactIndexTree(
          rig.records.session,
          {
            sort: SORT_BY_NAME,
            expanded: new Set(["q"]),
            writes: rig.handle.store.getState().indexWrites,
          },
          TASK_ROOT,
        ),
      { wrapper: rig.wrapper },
    );
    act(() => tree.result.current.setWindow({ start: 0, end: 10 }));
    act(() => rig.records.settle());
    const served = ids(tree.result.current.servedLayout);

    await write(rig, "m1", { kind: "reparent-artifact", parentId: "q" });
    tree.rerender();
    act(() => tree.result.current.setWindow({ start: 0, end: 10 }));
    act(() => rig.records.settle());

    expect(ids(tree.result.current.layout)).not.toEqual(served);
    expect(ids(tree.result.current.servedLayout)).toEqual(served);
  });

  it("reads the drawn parent in the drop check", async () => {
    const rig = openRig(undefined);
    const expanded = new Set(["q"]);
    const tree = renderHook(
      () =>
        useArtifactIndexTree(
          rig.records.session,
          {
            sort: SORT_BY_NAME,
            expanded,
            writes: rig.handle.store.getState().indexWrites,
          },
          TASK_ROOT,
        ),
      { wrapper: rig.wrapper },
    );
    const mount = (): void => {
      act(() => tree.result.current.setWindow({ start: 0, end: 10 }));
      act(() => rig.records.settle());
    };
    mount();
    const drop = (nextParent: string | null) =>
      readSidebarIndexDrop({
        session: rig.records.session,
        tabId: "tab-1",
        panelId: "artifacts",
        sourceId: "m1",
        nextParent,
      });
    const register = (): void =>
      publishSidebarIndexSource("tab-1", {
        owner: "test-sidebar",
        session: rig.records.session,
        layout: tree.result.current.layout,
      });
    const withdraw = (): void =>
      withdrawSidebarIndexSource("tab-1", "test-sidebar");
    register();
    expect(drop("q")).toMatchObject({ valid: true });
    withdraw();

    await write(rig, "m1", { kind: "reparent-artifact", parentId: "q" });
    tree.rerender();
    mount();
    register();
    try {
      // The row is drawn under q: dropping it there is no move, and the root
      // is one.
      expect(drop("q")).toEqual({ valid: false, targetHasChildren: false });
      expect(drop(null)).toMatchObject({ valid: true });
    } finally {
      withdraw();
    }
  });
});
