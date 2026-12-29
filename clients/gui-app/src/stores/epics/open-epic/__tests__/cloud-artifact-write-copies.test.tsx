import {
  holdCreatedArtifact,
  openProjectedSidebarNodeInTabWhenAvailable,
} from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { ArtifactProjection } from "../types";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useMemo } from "react";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { ArtifactPageSession } from "@/stores/epics/artifact-index/artifact-page-session";
import { afterEach, expect, it, vi } from "vitest";
import { useStore } from "zustand";
import type { CommandRecord } from "@traycer-clients/shared/replica-runtime";
import type { RuntimeWorkerPort } from "@traycer-clients/shared/replica-runtime/worker/bridge-endpoint";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  SORT_BY_NAME,
  entryOf,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import type {
  EpicIndexReadRequest,
  EpicIndexReadResponse,
} from "@traycer/protocol/host/epic/index-read";
import { epicIndexReadResponseSchema } from "@traycer/protocol/host/epic/index-read";
import { compareEpicIndexArtifacts } from "@traycer/protocol/host/epic/index-order";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-shapes";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { useArtifactPageTree } from "@/stores/epics/artifact-index/use-artifact-page-tree";
import {
  createOpenEpicStore,
  type OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { createProcessBackedAccountingPort } from "@/stores/epics/open-epic/runtime/process-backed-accounting-port";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import {
  readWriteCommandIntent,
  type EpicWriteCommandIntent,
} from "../runtime/epic-write-command";
const EPIC = "cloud-artifact-writes";
const EPOCH = "epoch-1";
type Row = EpicIndexArtifact;
type Truth = ReadonlyMap<string, Row>;
const under = (truth: Truth, id: string | null) =>
  [...truth.values()].filter((row) => row.parentId === id);
const isAbove = (truth: Truth, one: string | null, top: string): boolean =>
  one !== null &&
  (one === top || isAbove(truth, truth.get(one)?.parentId ?? null, top));

/** Everything the pool would answer from one published state. */
function serve(
  request: EpicIndexReadRequest,
  truth: Truth,
  revision: { published: number; edits: number },
): EpicIndexReadResponse {
  const ancestors: EpicIndexReadResponse["ancestors"][number][] = [];
  const placed = new Map<string, number>();
  const chain = (id: string | null): number | null => {
    if (id === null) return null;
    const known = placed.get(id);
    if (known !== undefined) return known;
    const row = truth.get(id);
    if (row === undefined) return null;
    const parent = chain(row.parentId);
    ancestors.push([
      {
        step: "artifact",
        id,
        kind: row.kind,
        title: row.title,
        folderName: row.folderName,
        relativePath: null,
      },
      parent,
    ]);
    placed.set(id, ancestors.length - 1);
    return ancestors.length - 1;
  };
  return epicIndexReadResponseSchema.parse({
    authorityEpoch: EPOCH,
    revision,
    windows: request.windows.map(
      ({ position, sort, offset, limit, points }) => {
        const all =
          position.kind === "folder"
            ? []
            : under(
                truth,
                position.kind === "root" ? null : position.artifactId,
              ).sort((a, b) => compareEpicIndexArtifacts(a, b, sort));
        return {
          total: all.length,
          folderCount: 0,
          rows: all.slice(offset, offset + limit).map((artifact) => ({
            row: "artifact",
            artifact,
            childCount: under(truth, artifact.id).length,
          })),
          points: (points ?? []).map((point) => {
            const at =
              point.row === "artifact"
                ? all.findIndex(({ id }) => id === point.artifactId)
                : -1;
            return at < 0 ? null : at;
          }),
        };
      },
    ),
    ids: request.ids.map((artifactId) => {
      const artifact = truth.get(artifactId);
      return artifact === undefined
        ? { artifactId, result: "unknown" }
        : {
            artifactId,
            result: "live",
            row: {
              artifact,
              childCount: under(truth, artifactId).length,
              parent: chain(artifact.parentId),
              refs: null,
            },
          };
    }),
    ancestors,
    reveal:
      request.reveal === undefined
        ? null
        : { artifactId: request.reveal.artifactId, result: "unknown" },
  });
}

const open: { close(): void }[] = [];
afterEach(() => {
  cleanup();
  for (const one of open.splice(0)) one.close();
  vi.useRealTimers();
});
type Intent =
  | { kind: "rename-artifact"; title: string }
  | { kind: "reparent-artifact"; parentId: string | null }
  | { kind: "update-artifact-status"; status: 0 | 1 | 2 };

function task(
  rows: { id: string; title?: string; parentId?: string | null }[],
) {
  const history: Truth[] = [
    new Map(
      rows.map(({ id, title, parentId }) => {
        const { artifact } = entryOf(id, {
          kind: "ticket",
          title: title ?? id,
          parentId: parentId ?? null,
        });
        return [id, artifact];
      }),
    ),
  ];
  const deletedAt: { seq: number; id: string }[] = [];
  let published = 0;
  const reads: {
    request: EpicIndexReadRequest;
    signal: AbortSignal;
    floor: number;
    done: PromiseWithResolvers<EpicIndexReadResponse>;
  }[] = [];
  const listeners = new Set<() => void>();
  let bound: ArtifactIndexSession | null = null;
  const port = createArtifactRecordPort({
    readsThroughLane: () => true,
    session: () => bound,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  });
  const commands = new Map<
    string,
    {
      intent: EpicWriteCommandIntent;
      state: "pending" | "committed";
      seq: number | null;
    }
  >();
  const call = vi.fn<RuntimeWorkerPort["call"]>();
  call.mockImplementation((method, payload) => {
    if (method !== "command/enqueue" || !("intent" in payload))
      throw new Error(`unexpected ${method}`);
    const intent = readWriteCommandIntent(payload.intent);
    if (intent === null) return Promise.resolve({ outcome: "refused" });
    const commandId = `c${commands.size + 1}`;
    commands.set(commandId, { intent, state: "pending", seq: null });
    return Promise.resolve({ outcome: "enqueued", commandId });
  });
  const handle: OpenEpicStoreHandle = createOpenEpicStore({
    readArtifactPage: (request, signal) => {
      const done = Promise.withResolvers<EpicIndexReadResponse>();
      reads.push({ request, signal, floor: published, done });
      return done.promise;
    },
    epicId: EPIC,
    userId: null,
    hostId: POOL_HOST_ID,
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
      hostId: "h",
      epicId: EPIC,
      environment: createRendererRuntimeEnvironment(),
    }),
    artifactRecords: port,
  });
  const pages = handle.artifactPages;
  if (pages === undefined) throw new Error("no pages");
  const readers = createArtifactPageReaders(EPIC, pages);
  bound = readers;
  for (const listener of [...listeners]) listener();
  let revision = 0,
    cycle = 1;
  const project = (
    patch: Parameters<OpenEpicStoreHandle["projection"]["apply"]>[0],
  ) => handle.projection.apply(patch, ++revision);
  project({
    artifactRecordMode: {
      pair: "state2Read1",
      authorityEpoch: EPOCH,
      replicaGeneration: 0,
      cycle: 1,
    },
  });
  const report = () =>
    project({
      writeCommands: [...commands].map(
        ([
          commandId,
          { intent, state },
        ]): CommandRecord<EpicWriteCommandIntent> => ({
          commandId,
          intent,
          state,
          delivery: state === "committed" ? "settled" : "sending",
          issuedAtMs: 0,
          attempts: 1,
          expectedEntityVersion: null,
          resolution:
            state === "committed"
              ? { kind: "committed", hostId: POOL_HOST_ID, entityVersion: null }
              : null,
        }),
      ),
      occupiedWriteFields: {},
    });
  const latest = () => history[history.length - 1];
  const commitTruth = (change: (truth: Map<string, Row>) => void) => {
    const next = new Map(latest());
    change(next);
    history.push(next);
    return history.length - 1;
  };
  const notice = (deletedIds: string[]) =>
    project({
      artifactIndexNotice: {
        cycle,
        frame: {
          kind: "artifactsChanged",
          authorityEpoch: EPOCH,
          hasBinaryPayload: false,
          revision: { published, edits: 0 },
          deletedIds,
          deletionsOverflowed: false,
        },
      },
    });
  const self: Task = {
    handle,
    pages,
    readers,
    project,
    get accepted() {
      return pages.store.getState().cache.revision?.published ?? -1;
    },
    run(step: () => void | Promise<void>) {
      return act(() => Promise.resolve(step()));
    },
    async write(artifactId: string, intent: Intent): Promise<string> {
      const full: EpicWriteCommandIntent =
        intent.kind === "update-artifact-status"
          ? { ...intent, artifactId, artifactType: "ticket" }
          : { ...intent, artifactId };
      const command = Promise.withResolvers<string>();
      await self.run(async () => {
        const id = await handle.store.getState().enqueueWriteCommand(full);
        if (id === null) throw new Error("The write was refused");
        report();
        command.resolve(id);
      });
      return command.promise;
    },
    /** The server commits it. */
    commit(commandId: string) {
      const command = commands.get(commandId);
      if (command === undefined || command.seq !== null)
        throw new Error("not open");
      const { intent } = command;
      command.seq = commitTruth((truth) => {
        const row =
          "artifactId" in intent ? truth.get(intent.artifactId) : undefined;
        if (row === undefined) return;
        if (intent.kind === "rename-artifact")
          truth.set(row.id, { ...row, title: intent.title });
        if (
          intent.kind === "reparent-artifact" &&
          !isAbove(truth, intent.parentId, row.id)
        )
          truth.set(row.id, { ...row, parentId: intent.parentId });
        if (
          intent.kind === "update-artifact-status" &&
          (row.kind === "ticket" || row.kind === "story")
        )
          truth.set(row.id, { ...row, status: intent.status });
      });
      return command.seq;
    },
    /** Its answer arrives. */
    async answer(commandId: string) {
      const command = commands.get(commandId);
      if (command === undefined || command.seq === null)
        throw new Error("not committed");
      const { intent, seq } = command;
      await self.run(() => {
        handle.store
          .getState()
          .noteArtifactWriteReceipt(commandId, intent, EPOCH, seq);
        command.state = "committed";
        report();
      });
      return seq;
    },
    async change(artifactId: string, intent: Intent) {
      const id = await self.write(artifactId, intent);
      const seq = self.commit(id);
      await self.answer(id);
      return seq;
    },
    peer(change: (truth: Map<string, Row>) => void) {
      return commitTruth(change);
    },
    remove(id: string) {
      return commitTruth((truth) => {
        const drop = (one: string) => {
          for (const child of under(truth, one)) drop(child.id);
          truth.delete(one);
          deletedAt.push({ seq: history.length, id: one });
        };
        drop(id);
      });
    },
    async removeOwn(id: string) {
      const seq = self.remove(id);
      await self.run(() =>
        handle.store
          .getState()
          .noteArtifactWriteReceipt(
            `delete-${id}`,
            { kind: "delete-artifact", artifactId: id },
            EPOCH,
            seq,
          ),
      );
      return seq;
    },
    async publish(target: number | undefined) {
      const from = published;
      published = target ?? history.length - 1;
      const deleted = deletedAt.filter(
        ({ seq }) => seq > from && seq <= published,
      );
      await self.run(() => notice(deleted.map(({ id }) => id)));
    },
    /** Answers the oldest read, at `at` or at the newest publication. */
    async give() {
      while (reads.length > 0 && reads[0].signal.aborted) reads.shift();
      const read = reads.shift();
      if (read === undefined) return false;
      const seq = Math.max(published, read.floor, 0);
      await self.run(() => {
        read.done.resolve(
          serve(read.request, history[seq], { published: seq, edits: 0 }),
        );
      });
      return true;
    },
    async reconnect(at: number) {
      await self.run(() => project({ artifactRecordMode: null }));
      reads.length = 0;
      published = at;
      cycle += 1;
      await self.run(() =>
        project({
          artifactRecordMode: {
            pair: "state2Read1",
            authorityEpoch: EPOCH,
            replicaGeneration: 0,
            cycle,
          },
        }),
      );
    },
    async settle() {
      for (let n = 0; n < 12; n++) if (!(await self.give())) return;
      throw new Error("The page session did not settle");
    },
    close() {
      readers.dispose();
      handle.dispose();
    },
  };
  open.push(self);
  return self;
}
interface Task {
  readonly handle: OpenEpicStoreHandle;
  readonly pages: ArtifactPageSession;
  readonly readers: ArtifactIndexSession;
  readonly accepted: number;
  project(
    patch: Parameters<OpenEpicStoreHandle["projection"]["apply"]>[0],
  ): void;
  run(step: () => void | Promise<void>): PromiseLike<void>;
  write(artifactId: string, intent: Intent): Promise<string>;
  commit(commandId: string): number;
  answer(commandId: string): Promise<number>;
  change(artifactId: string, intent: Intent): Promise<number>;
  peer(change: (truth: Map<string, Row>) => void): number;
  remove(id: string): number;
  removeOwn(id: string): Promise<number>;
  publish(target: number | undefined): Promise<void>;
  give(): Promise<boolean>;
  reconnect(at: number): Promise<void>;
  settle(): Promise<void>;
  close(): void;
}

async function sidebar(task: Task, expandedIds: string[]) {
  const { result } = renderHook(() => {
    const writes = useStore(task.handle.store, (state) => state.indexWrites);
    const view = useMemo(
      () => ({ sort: SORT_BY_NAME, expanded: new Set(expandedIds), writes }),
      [writes],
    );
    return useArtifactPageTree(task.pages, view, "sidebar", () => undefined)
      .tree;
  });
  const window = (start: number, end: number) =>
    task.run(() => result.current.setWindow({ start, end }));
  await window(0, 30);
  await task.settle();
  const rows = () =>
    Array.from({ length: result.current.count }, (_, index) => {
      const row = result.current.rowAt(index);
      if (row?.kind !== "artifact") return null;
      const position = result.current.layout.levels.get(row.level)?.level.key
        .position;
      return {
        id: row.row.artifact.id,
        title: row.row.artifact.title,
        parent: position?.kind === "artifact" ? position.artifactId : null,
        children: row.row.childCount,
        status:
          row.row.artifact.kind === "ticket" ? row.row.artifact.status : null,
      };
    }).filter((row) => row !== null);
  const waiting = () =>
    Array.from({ length: result.current.count }, (_, index) => {
      const row = result.current.rowAt(index);
      return row?.kind === "pending" ? [row.depth, row.name] : null;
    }).filter((row) => row !== null);
  return {
    window,
    rows,
    waiting,
    row: (id: string) => rows().find((row) => row.id === id),
  };
}

it("hides a durable delete in the mounted sidebar before any page covers it", async () => {
  const t = task([
    { id: "f" },
    { id: "x", parentId: "f" },
    { id: "y", parentId: "f" },
  ]);
  const s = await sidebar(t, ["f"]);
  await t.run(() => t.pages.refresh());
  await t.removeOwn("x");
  expect(s.rows().map(({ id, children }) => [id, children])).toEqual([
    ["f", 1],
    ["y", 0],
  ]);
  await t.publish(undefined);
  expect(s.row("f")?.children).toBe(1);
  await t.settle();
  expect(s.row("f")?.children).toBe(1);
  expect(t.handle.store.getState().indexWrites.deletedIds.size).toBe(0);
});

it("keeps the pending second rename when the page first shows the acknowledged title", async () => {
  const t = task([{ id: "r", title: "original" }]);
  const s = await sidebar(t, []);
  await t.change("r", { kind: "rename-artifact", title: "first" });
  const second = await t.write("r", {
    kind: "rename-artifact",
    title: "second",
  });
  expect(s.row("r")?.title).toBe("second");
  await t.publish(undefined);
  await t.settle();
  expect(s.row("r")?.title).toBe("second");
  t.commit(second);
  await t.answer(second);
  await t.publish(undefined);
  await t.settle();
  expect(s.row("r")?.title).toBe("second");
});

it("draws a rename on an older cached page while the visible window has caught up", async () => {
  const t = task(
    Array.from({ length: 900 }, (_, i) => ({
      id: `r${String(i).padStart(3, "0")}`,
    })),
  );
  const s = await sidebar(t, []);
  await t.change("r003", { kind: "rename-artifact", title: "r003 mine" });
  await s.window(700, 710);
  await t.settle();
  await t.publish(undefined);
  await t.settle();
  expect(t.accepted).toBe(1);
  await s.window(0, 10);
  expect(s.row("r003")?.title).toBe("r003 mine");
  await t.settle();
  expect(s.row("r003")?.title).toBe("r003 mine");
  expect(t.handle.store.getState().indexWrites.awaitingPublication.size).toBe(
    0,
  );
});

it("keeps a moved-out artifact when its previous parent is deleted", async () => {
  const t = task([
    { id: "f" },
    { id: "x", parentId: "f" },
    { id: "y", parentId: "f" },
    { id: "z" },
  ]);
  const s = await sidebar(t, ["f"]);
  const pin = Promise.withResolvers<() => void>();
  await t.run(() => {
    pin.resolve(t.readers.acquirePin("x", "row"));
  });
  const release = await pin.promise;
  await t.settle();
  await t.change("x", { kind: "reparent-artifact", parentId: null });
  expect(s.row("x")?.parent).toBeNull();
  await t.removeOwn("f");
  expect(s.rows().map(({ id, parent }) => [id, parent])).toEqual([
    ["x", null],
    ["z", null],
  ]);
  await t.publish(1);
  await t.settle();
  expect(s.rows().map(({ id, parent }) => [id, parent])).toEqual([
    ["x", null],
    ["z", null],
  ]);
  release();
});

it("keeps a committed move's count correction on an old cached parent row", async () => {
  const t = task([
    ...Array.from({ length: 900 }, (_, i) => ({
      id: `r${String(i).padStart(3, "0")}`,
    })),
    { id: "x", parentId: "r010" },
    { id: "y", parentId: "r010" },
  ]);
  const s = await sidebar(t, ["r010"]);
  await t.change("x", { kind: "reparent-artifact", parentId: null });
  expect(s.row("r010")?.children).toBe(1);
  await s.window(700, 710);
  await t.settle();
  await t.publish(undefined);
  await t.settle();
  await s.window(0, 30);
  expect(s.row("r010")?.children).toBe(1);
  await t.settle();
  expect(s.row("r010")?.children).toBe(1);
});

it("keeps a status receipt until it can take a baseline during a refresh", async () => {
  const t = task([{ id: "r" }]);
  const s = await sidebar(t, []);
  await t.run(() => t.pages.refresh());
  const id = await t.write("r", { kind: "update-artifact-status", status: 2 });
  t.commit(id);
  await t.answer(id);
  await t.settle();
  expect(s.row("r")?.status).toBe(2);
  expect(
    t.handle.store.getState().indexWrites.awaitingPublication.has(id),
  ).toBe(true);
  await t.publish(undefined);
  await t.settle();
  expect(s.row("r")?.status).toBe(2);
});

it("holds a receipt after reconnecting to a lower page under the same authority", async () => {
  const t = task([{ id: "r", title: "original" }]);
  const s = await sidebar(t, []);
  t.peer(() => undefined);
  t.peer(() => undefined);
  const id = await t.write("r", { kind: "rename-artifact", title: "mine" });
  t.commit(id);
  await t.publish(undefined);
  await t.settle();
  expect(t.accepted).toBe(3);
  await t.reconnect(1);
  await t.settle();
  expect(t.accepted).toBe(1);
  await t.answer(id);
  expect(s.row("r")?.title).toBe("mine");
  expect(
    t.handle.store.getState().indexWrites.awaitingPublication.has(id),
  ).toBe(true);
});

it("draws the same state1 cloud task with numbered and unnumbered receipts", async () => {
  function artifact(id: string, title: string): ArtifactProjection {
    return {
      id,
      title,
      kind: "spec",
      parentId: null,
      status: null,
      folderName: id,
      artifactRoomId: null,
      createdAt: 1,
      updatedAt: 1,
      createdManually: true,
    };
  }
  async function draw(number: number | null) {
    const t = task([]);
    const before = [
      artifact("rename", "Original"),
      artifact("delete", "Delete me"),
    ];
    const after = [
      artifact("rename", "Renamed"),
      artifact("create", "Created"),
    ];
    function publish(rows: ArtifactProjection[]) {
      t.project({
        artifactRecordMode: {
          pair: "state1",
          authorityEpoch: EPOCH,
          replicaGeneration: 0,
          cycle: 2,
        },
        artifacts: {
          allIds: rows.map(({ id }) => id),
          byId: Object.fromEntries(rows.map((row) => [row.id, row])),
        },
      });
    }
    publish(before);
    const rows = renderHook(() =>
      useStore(t.handle.store, (state) => state.artifacts),
    );
    const readTitles = () =>
      rows.result.current.allIds.map(
        (id) => rows.result.current.byId[id].title,
      );
    const shown = [readTitles()];
    await t.run(() => {
      const state = t.handle.store.getState();
      state.noteArtifactWriteReceipt(
        "rename",
        { kind: "rename-artifact", artifactId: "rename", title: "Renamed" },
        EPOCH,
        number ?? undefined,
      );
      state.noteArtifactWriteReceipt(
        "delete",
        { kind: "delete-artifact", artifactId: "delete" },
        EPOCH,
        number ?? undefined,
      );
    });
    const publication = holdCreatedArtifact(t.handle, EPOCH, number, {
      artifactId: "create",
      parentId: null,
      title: "Created",
    });
    const opened: string[] = [];
    const cancel = openProjectedSidebarNodeInTabWhenAvailable({
      epicHandle: t.handle,
      nodeId: "create",
      ...(publication === null ? {} : { publication }),
      fallbackHostId: POOL_HOST_ID,
      openNode: (node) => opened.push(node.id),
      onBeforeOpen: null,
      onOpened: () => undefined,
      onUnavailable: () => undefined,
      onCleanup: null,
    });
    try {
      shown.push(readTitles());
      expect(opened).toEqual([]);
      await t.run(() => publish(after));
      shown.push(readTitles());
      expect(t.handle.store.getState().indexWrites.overlay.size).toBe(0);
      expect(t.handle.store.getState().indexWrites.deletedIds.size).toBe(0);
      expect(t.handle.store.getState().indexWrites.created.size).toBe(0);
      return { shown, opened, publication };
    } finally {
      cancel();
      rows.unmount();
    }
  }
  const legacy = await draw(null);
  expect(await draw(9)).toEqual(legacy);
  expect(legacy).toEqual({
    shown: [
      ["Original", "Delete me"],
      ["Original", "Delete me"],
      ["Renamed", "Created"],
    ],
    opened: ["create"],
    publication: null,
  });
});

it.each([null, "f"])(
  "holds successive numbered creates at parent %s in press order",
  async (parentId) => {
    const t = task([{ id: "f" }]);
    const s = await sidebar(t, ["f"]);
    async function created(artifactId: string, title: string) {
      const { artifact } = entryOf(artifactId, { parentId, title });
      const seq = t.peer((truth) => truth.set(artifactId, artifact));
      await t.run(() => {
        expect(
          holdCreatedArtifact(t.handle, EPOCH, seq, {
            artifactId,
            title,
            parentId,
          }),
        ).toEqual({ authorityEpoch: EPOCH, committedSeq: seq });
      });
      return seq;
    }
    const depth = parentId === null ? 0 : 1;
    const first = await created("created-first", "Zulu");
    await created("created-second", "Alpha");
    expect(s.waiting()).toEqual([
      [depth, "Zulu"],
      [depth, "Alpha"],
    ]);
    expect(s.row("created-first")).toBeUndefined();
    await t.publish(first);
    await t.settle();
    expect(s.row("created-first")?.title).toBe("Zulu");
    expect(s.waiting()).toEqual([[depth, "Alpha"]]);
    await t.publish(undefined);
    await t.settle();
    expect(s.row("created-second")?.title).toBe("Alpha");
    expect(s.waiting()).toEqual([]);
  },
);

it.each([1, null])(
  "converges on a deletion after an overlapping reply at %s",
  async (receipt) => {
    const t = task([{ id: "r" }, { id: "other" }]);
    const s = await sidebar(t, []);
    const beforeDelete = t.peer(() => undefined);
    t.remove("r");
    await t.run(() =>
      t.handle.store
        .getState()
        .noteArtifactWriteReceipt(
          "delete-r",
          { kind: "delete-artifact", artifactId: "r" },
          EPOCH,
          receipt ?? undefined,
        ),
    );
    expect(s.row("r")?.title).toBe(receipt === null ? "r" : undefined);
    await t.publish(beforeDelete);
    await t.settle();
    expect(s.rows().map(({ id }) => id)).toEqual(["other", "r"]);
    await t.publish(undefined);
    await t.settle();
    expect(s.rows().map(({ id }) => id)).toEqual(["other"]);
    expect(t.handle.store.getState().indexWrites.deletedIds.size).toBe(0);
  },
);
