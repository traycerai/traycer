import {
  EPIC_INDEX_READ_PREPARATION_WAIT_MS,
  type EpicIndexReadRequest,
  type EpicIndexReadResponse,
  type EpicIndexReadResult,
} from "@traycer/protocol/host/epic/index-read";
/**
 * A rename, status change or move made through the store, drawn by the
 * readers of a state@2 index session: each reader family reads the store's
 * `indexWrites` from its own session handle.
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RuntimeWorkerPort } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { artifactPageRowSightings } from "@/stores/epics/artifact-index/artifact-page-cache";
import { EPIC_INDEX_MAX_IDS } from "@traycer/protocol/host/epic/index-shapes";
import { pageTreeLevels } from "@/stores/epics/artifact-index/artifact-page-layout";
import { drawnIndexArtifact } from "@/stores/epics/artifact-index/index-write-overlay";
import { openProjectedSidebarNodeInTabWhenAvailable } from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import {
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "../runtime/epic-write-command";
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
  layoutArtifactIndexTree,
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
  readonly commands: Map<string, EpicWriteCommandIntent>;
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
  const commands = new Map<string, EpicWriteCommandIntent>();
  call.mockImplementation((method, payload) => {
    if (method !== "command/enqueue" || !("intent" in payload))
      throw new Error("Expected a queued write");
    const intent = readWriteCommandIntent(payload.intent);
    if (intent === null) throw new Error("Expected a readable write");
    const commandId = `c${commands.size + 1}`;
    commands.set(commandId, intent);
    return Promise.resolve({ outcome: "enqueued", commandId });
  });
  const handle = createOpenEpicStore({
    ...(readArtifactPage === undefined ? {} : { readArtifactPage }),
    epicId: EPIC_ID,
    userId: null,
    hostId: readArtifactPage === undefined ? "test-host" : POOL_HOST_ID,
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
    commands,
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

  it("keeps the newest own title through busy publications and releases only on the covering page", async () => {
    interface Read {
      readonly request: EpicIndexReadRequest;
      readonly answer: PromiseWithResolvers<EpicIndexReadResponse>;
    }
    const arrivals = Array.from({ length: 5 }, () =>
      Promise.withResolvers<Read>(),
    );
    let count = 0;
    const rig = openRig((request) => {
      const answer = Promise.withResolvers<EpicIndexReadResponse>();
      arrivals[count].resolve({ request, answer });
      count += 1;
      return answer.promise;
    });
    const pages = rig.handle.artifactPages;
    if (pages === undefined) throw new Error("Expected paged records");
    const authorityEpoch = rig.records.authority();
    const titleAt = (): string => {
      const raw = artifactPageRowSightings(
        pages.store.getState().cache,
        "t1",
      ).at(0);
      if (raw === undefined) throw new Error("Expected a loaded row");
      return drawnIndexArtifact(
        raw.artifact,
        rig.handle.store.getState().indexWrites,
      ).title;
    };
    const reply = async (
      read: Read,
      published: number,
      edits: number,
      title: string,
    ) => {
      const accepted = Promise.withResolvers<void>();
      const unsubscribe = pages.store.subscribe(({ cache }) => {
        if (
          cache.revision?.published === published &&
          cache.revision.edits === edits
        )
          accepted.resolve();
      });
      read.answer.resolve({
        authorityEpoch,
        revision: { published, edits },
        windows: read.request.windows.map(({ position }) => ({
          total: 1,
          folderCount: 0,
          points: [],
          rows: [
            {
              row: "artifact",
              artifact:
                position.kind === "root"
                  ? entryOf("t1", { kind: "ticket", title }).artifact
                  : entryOf("inside", {
                      parentId: "q",
                      title: `child at ${published}:${edits}`,
                    }).artifact,
              childCount: 0,
            },
          ],
        })),
        ids: [],
        ancestors: [],
        reveal: null,
      });
      try {
        await accepted.promise;
      } finally {
        unsubscribe();
      }
    };
    const announce = (published: number, edits: number) =>
      rig.handle.projection.apply(
        {
          artifactIndexNotice: {
            cycle: 1,
            frame: {
              kind: "artifactsChanged",
              authorityEpoch,
              hasBinaryPayload: false,
              revision: { published, edits },
              deletedIds: [],
              deletionsOverflowed: false,
            },
          },
        },
        published * 10 + edits,
      );
    const receipt = (id: string, committedSeq: number) => {
      const intent = rig.commands.get(id);
      if (intent === undefined) throw new Error("Expected a stamped rename");
      rig.handle.store
        .getState()
        .noteArtifactWriteReceipt(id, intent, authorityEpoch, committedSeq);
    };
    pages.setDemand({
      windows: [
        { ...ROOT_LEVEL, offset: 0, limit: 1 },
        {
          ...ROOT_LEVEL,
          position: { kind: "artifact", artifactId: "q" },
          offset: 0,
          limit: 1,
        },
      ],
      ids: [],
    });
    await reply(await arrivals[0].promise, 1, 0, "base");
    await write(rig, "t1", { kind: "rename-artifact", title: "mine" });
    receipt("c1", 4);
    expect(titleAt()).toBe("mine");

    announce(2, 0);
    await reply(await arrivals[1].promise, 2, 0, "older peer");
    expect(titleAt()).toBe("mine");

    announce(2, 1);
    const edited = await arrivals[2].promise;
    expect(edited.request.windows).toHaveLength(2);
    await reply(edited, 2, 1, "latest edit before the write");
    for (const id of ["t1", "inside"]) {
      expect(
        artifactPageRowSightings(pages.store.getState().cache, id).map(
          ({ revision }) => revision,
        ),
      ).toEqual([{ published: 2, edits: 1 }]);
    }
    expect(titleAt()).toBe("mine");

    await write(rig, "t1", { kind: "rename-artifact", title: "mine again" });
    receipt("c2", 6);
    announce(4, 1);
    await reply(await arrivals[3].promise, 4, 1, "mine");
    expect(titleAt()).toBe("mine again");
    expect([
      ...rig.handle.store.getState().indexWrites.awaitingPublication.keys(),
    ]).toEqual(["c2"]);

    announce(6, 1);
    const covering = await arrivals[4].promise;
    expect(titleAt()).toBe("mine again");
    await reply(covering, 6, 1, "later peer");
    expect(titleAt()).toBe("later peer");
    expect(
      rig.handle.store.getState().indexWrites.awaitingPublication.size,
    ).toBe(0);
  });

  it("uses the covering window while an open pin is still waiting for its batch", async () => {
    interface Read {
      readonly request: EpicIndexReadRequest;
      readonly answer: PromiseWithResolvers<EpicIndexReadResponse>;
    }
    const calls = Array.from({ length: 3 }, () =>
      Promise.withResolvers<Read>(),
    );
    let count = 0;
    const rig = openRig((request) => {
      const answer = Promise.withResolvers<EpicIndexReadResponse>();
      calls[count].resolve({ request, answer });
      count += 1;
      return answer.promise;
    });
    const pages = rig.handle.artifactPages;
    if (pages === undefined) throw new Error("Expected paged records");
    const authorityEpoch = rig.records.authority();
    const readAt = async (turn: number, published: number, title: string) => {
      const { request, answer } = await calls[turn].promise;
      const oldCount = pages.store.getState().cache.received;
      const accepted = Promise.withResolvers<void>();
      const stop = pages.store.subscribe(({ cache }) => {
        if (cache.received > oldCount) accepted.resolve();
      });
      const artifact = entryOf("t1", { kind: "ticket", title }).artifact;
      answer.resolve({
        authorityEpoch,
        revision: { published, edits: 0 },
        windows: request.windows.map(() => ({
          total: 1,
          folderCount: 0,
          points: [],
          rows: [{ row: "artifact", artifact, childCount: 0 }],
        })),
        ids: request.ids.map((artifactId) =>
          artifactId === "t1"
            ? {
                artifactId,
                result: "live",
                row: { artifact, parent: null, childCount: 0, refs: null },
              }
            : { artifactId, result: "unknown" },
        ),
        ancestors: [],
        reveal: null,
      });
      try {
        await accepted.promise;
      } finally {
        stop();
      }
      return request;
    };
    const windows = [{ ...ROOT_LEVEL, offset: 0, limit: 1 }];
    pages.setDemand({ windows, ids: ["t1"] });
    await readAt(0, 3, "base");
    await write(rig, "t1", { kind: "rename-artifact", title: "mine" });
    const intent = rig.commands.get("c1");
    if (intent === undefined) throw new Error("Expected a stamped rename");
    rig.handle.store
      .getState()
      .noteArtifactWriteReceipt("c1", intent, authorityEpoch, 5);

    pages.setDemand({
      windows,
      ids: [
        ...Array.from({ length: EPIC_INDEX_MAX_IDS }, (_, i) => `other-${i}`),
        "t1",
      ],
    });
    pages.refresh();
    expect((await readAt(1, 6, "newer peer")).ids).not.toContain("t1");
    const cache = pages.store.getState().cache;
    const writes = rig.handle.store.getState().indexWrites;
    const entry = cache.ids.get("t1");
    if (entry?.kind !== "answer" || entry.answer.result !== "live")
      throw new Error("Expected the older live pin");
    expect(drawnIndexArtifact(entry.answer.row.artifact, writes).title).toBe(
      "mine",
    );
    const { levels } = pageTreeLevels(cache, SORT_BY_NAME);
    const tree = layoutArtifactIndexTree(
      levels,
      { sort: SORT_BY_NAME, expanded: new Set(), writes },
      TASK_ROOT,
    );
    const row = artifactIndexTreeRowAt(tree, 0);
    expect(row).toMatchObject({
      kind: "artifact",
      row: { artifact: { title: "newer peer" } },
    });

    expect((await readAt(2, 6, "newer peer")).ids).toEqual(["t1"]);
    expect(
      rig.handle.store.getState().indexWrites.awaitingPublication.size,
    ).toBe(0);
  });

  it("keeps the own title through preparation and the lane pause until the whole list takes over", async () => {
    const base = entryOf("t1", { kind: "ticket", title: "base" }).artifact;
    const preparing = Promise.withResolvers<EpicIndexReadResult>();
    const preparingStarted = Promise.withResolvers<void>();
    let count = 0;
    const rig = openRig((request) => {
      count += 1;
      if (count > 1) {
        preparingStarted.resolve();
        return preparing.promise;
      }
      return Promise.resolve({
        authorityEpoch: request.authorityEpoch,
        revision: { published: 1, edits: 0 },
        windows: [
          {
            rows: [{ row: "artifact", artifact: base, childCount: 0 }],
            total: 1,
            folderCount: 0,
            points: [],
          },
        ],
        ids: [],
        ancestors: [],
        reveal: null,
      });
    });
    const pages = rig.handle.artifactPages;
    if (pages === undefined) throw new Error("Expected paged records");
    const accepted = Promise.withResolvers<void>();
    const stop = pages.store.subscribe(({ cache }) => {
      if (cache.revision?.published === 1) accepted.resolve();
    });
    pages.setDemand({
      windows: [{ ...ROOT_LEVEL, offset: 0, limit: 1 }],
      ids: [],
    });
    await accepted.promise;
    stop();

    const authorityEpoch = rig.records.authority();
    await write(rig, "t1", { kind: "rename-artifact", title: "mine" });
    const intent = rig.commands.get("c1");
    if (intent === undefined) throw new Error("Expected a stamped rename");
    rig.handle.store
      .getState()
      .noteArtifactWriteReceipt("c1", intent, authorityEpoch, 4);
    const titles: (string | undefined)[] = [];
    const paint = () => {
      const state = rig.handle.store.getState();
      if (state.artifactRecordDisplayMode?.pair === "state1") {
        titles.push(
          Object.hasOwn(state.artifacts.byId, "t1")
            ? state.artifacts.byId.t1.title
            : undefined,
        );
      } else {
        const raw = artifactPageRowSightings(
          pages.store.getState().cache,
          "t1",
        ).at(0);
        titles.push(
          raw === undefined
            ? undefined
            : drawnIndexArtifact(raw.artifact, state.indexWrites).title,
        );
      }
    };
    const stopState = rig.handle.store.subscribe(paint);
    const stopPages = pages.store.subscribe(paint);
    const didPrepare = Promise.withResolvers<void>();
    const stopPrepared = pages.store.subscribe((state) => {
      if (state.landingReadExhausted) didPrepare.resolve();
    });
    vi.useFakeTimers();
    try {
      pages.refresh();
      await preparingStarted.promise;
      await vi.advanceTimersByTimeAsync(EPIC_INDEX_READ_PREPARATION_WAIT_MS);
      preparing.resolve({ kind: "preparing" });
      await didPrepare.promise;
      expect(
        rig.handle.store.getState().indexWrites.awaitingPublication.has("c1"),
      ).toBe(true);
      rig.handle.projection.apply({ artifactRecordMode: null }, 2);
      expect(
        rig.handle.store.getState().indexWrites.awaitingPublication.has("c1"),
      ).toBe(true);
      rig.handle.projection.apply(
        {
          artifactRecordMode: {
            pair: "state1",
            authorityEpoch,
            replicaGeneration: 1,
            cycle: 2,
          },
          artifacts: {
            byId: {
              t1: {
                id: "t1",
                kind: "ticket",
                title: "mine",
                parentId: null,
                status: 0,
                folderName: "t1",
                artifactRoomId: null,
                createdAt: base.createdAt,
                updatedAt: base.updatedAt,
                createdManually: true,
              },
            },
            allIds: ["t1"],
          },
        },
        3,
      );
      expect(
        rig.handle.store.getState().indexWrites.awaitingPublication.size,
      ).toBe(0);
      expect(pages.store.getState().scope).toBeNull();
      expect([...new Set(titles)]).toEqual(["mine"]);
    } finally {
      stopPrepared();
      stopPages();
      stopState();
      vi.useRealTimers();
    }
  });

  it("waits for an accepted answer to a durable create through a paused publication", async () => {
    const reads = Array.from({ length: 2 }, () =>
      Promise.withResolvers<PromiseWithResolvers<EpicIndexReadResponse>>(),
    );
    let count = 0;
    const rig = openRig(() => {
      const answer = Promise.withResolvers<EpicIndexReadResponse>();
      reads[count].resolve(answer);
      count += 1;
      return answer.promise;
    });
    const pages = rig.handle.artifactPages;
    if (pages === undefined) throw new Error("Expected paged records");
    const authorityEpoch = rig.records.authority();
    const base = { authorityEpoch, windows: [], ancestors: [], reveal: null };
    const opened: EpicNodeRef[] = [];
    const unavailable = vi.fn();
    const shown = Promise.withResolvers<void>();
    vi.useFakeTimers();
    const cancel = openProjectedSidebarNodeInTabWhenAvailable({
      epicHandle: rig.handle,
      nodeId: "new-spec",
      publication: { authorityEpoch, committedSeq: 8 },
      fallbackHostId: POOL_HOST_ID,
      openNode: (node) => opened.push(node),
      onBeforeOpen: null,
      onOpened: () => shown.resolve(),
      onUnavailable: unavailable,
      onCleanup: null,
    });
    try {
      pages.setDemand({ windows: [], ids: ["new-spec"] });
      const first = await reads[0].promise;
      const slow = Promise.withResolvers<void>();
      const stop = pages.store.subscribe(({ cache }) => {
        if (cache.revision?.published === 6) slow.resolve();
      });
      first.resolve({
        ...base,
        revision: { published: 6, edits: 2 },
        ids: [{ artifactId: "new-spec", result: "unknown" }],
      });
      await slow.promise;
      stop();
      await vi.advanceTimersByTimeAsync(180_000);
      expect(opened).toEqual([]);
      expect(unavailable).not.toHaveBeenCalled();
      pages.refresh();
      const second = await reads[1].promise;
      second.resolve({
        ...base,
        revision: { published: 8, edits: 2 },
        ids: [
          {
            artifactId: "new-spec",
            result: "live",
            row: {
              artifact: entryOf("new-spec", { title: "New spec" }).artifact,
              parent: null,
              childCount: 0,
              refs: null,
            },
          },
        ],
      });
      await shown.promise;
      expect(opened.map(({ id }) => id)).toEqual(["new-spec"]);
      expect(unavailable).not.toHaveBeenCalled();
    } finally {
      cancel();
      vi.useRealTimers();
    }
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
