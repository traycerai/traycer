import {
  holdCreatedArtifact,
  openProjectedSidebarNodeInTabWhenAvailable,
} from "@/components/epic-canvas/sidebar/open-projected-sidebar-node";
import type { ArtifactProjection } from "../types";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { useCallback, useMemo, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ArtifactSidebarRow } from "@/components/epic-canvas/sidebar/epic-sidebar-artifact-tree";
import { OverlayAnchorHoldContext } from "@/components/ui/overlay-anchor-hold";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import type { TileOpenIntent } from "@/lib/canvas/tile-open/intent";
import type { CreateArtifactRequest } from "@traycer/protocol/host/epic/unary-schemas";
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
import {
  compareEpicIndexArtifacts,
  compareEpicIndexFolders,
} from "@traycer/protocol/host/epic/index-order";
import type {
  EpicIndexArtifact,
  EpicIndexLevelRow,
  EpicIndexSort,
} from "@traycer/protocol/host/epic/index-shapes";
import { createArtifactRecordPort } from "@/lib/registries/artifact-record-port";
import { createArtifactPageReaders } from "@/stores/epics/artifact-index/artifact-page-readers";
import { artifactIndexFolderKey } from "@/stores/epics/artifact-index/artifact-index-tree";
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
interface ChildCreateReply {
  readonly artifactId: string;
  readonly committedSeq: number;
}

const childCreate = vi.hoisted(() =>
  vi.fn<
    (
      request: CreateArtifactRequest,
      callbacks: { onSuccess(reply: ChildCreateReply): void },
    ) => void
  >(),
);
const openTile = vi.hoisted(() => vi.fn<(intent: TileOpenIntent) => void>());

vi.mock("@/hooks/epic/use-epic-node-mutations", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/hooks/epic/use-epic-node-mutations")
  >()),
  useEpicCreateArtifact: () => ({ mutate: childCreate, isPending: false }),
}));
vi.mock("@/hooks/epic/use-epic-tile-navigation", () => ({
  useEpicTileNavigation: () => ({ openTile }),
}));

const EPIC = "cloud-artifact-writes";
const EPOCH = "epoch-1";
type Row = EpicIndexArtifact;
type Truth = ReadonlyMap<string, Row>;
const under = (truth: Truth, id: string | null) =>
  [...truth.values()].filter((row) => row.parentId === id);
const isAbove = (truth: Truth, one: string | null, top: string): boolean =>
  one !== null &&
  (one === top || isAbove(truth, truth.get(one)?.parentId ?? null, top));

function levelRows(
  truth: Truth,
  parentId: string | null,
  folder: string,
  sort: EpicIndexSort,
): EpicIndexLevelRow[] {
  const paths = new Set<string>();
  const artifacts: Row[] = [];
  const prefix = folder === "" ? "" : `${folder}/`;
  for (const row of under(truth, parentId)) {
    const path = row.relativePath?.split("/").slice(0, -1).join("/") ?? "";
    if (path === folder) artifacts.push(row);
    else if (path.startsWith(prefix))
      paths.add(`${prefix}${path.slice(prefix.length).split("/")[0]}`);
  }
  const folders = [...paths].map((path) => ({
    row: "folder" as const,
    path,
    name: path.split("/").at(-1) ?? path,
    childCount: levelRows(truth, parentId, path, sort).length,
  }));
  return [
    ...folders.sort((a, b) => compareEpicIndexFolders(a, b, sort)),
    ...artifacts
      .sort((a, b) => compareEpicIndexArtifacts(a, b, sort))
      .map((artifact) => ({
        row: "artifact" as const,
        artifact,
        childCount: levelRows(truth, artifact.id, "", sort).length,
      })),
  ];
}

/** Everything the pool would answer from one published state. */
function serve(
  request: EpicIndexReadRequest,
  truth: Truth,
  revision: { published: number; edits: number },
): EpicIndexReadResponse {
  const ancestors: EpicIndexReadResponse["ancestors"][number][] = [];
  const placed = new Map<string, number>();
  const folders = (row: Row, parent: number | null): number | null => {
    const dirs = row.relativePath?.split("/").slice(0, -1) ?? [];
    let path = "";
    for (const name of dirs) {
      path = path === "" ? name : `${path}/${name}`;
      ancestors.push([{ step: "folder", path, name }, parent]);
      parent = ancestors.length - 1;
    }
    return parent;
  };
  const chain = (id: string | null): number | null => {
    if (id === null) return null;
    const known = placed.get(id);
    if (known !== undefined) return known;
    const row = truth.get(id);
    if (row === undefined) return null;
    const parent = folders(row, chain(row.parentId));
    ancestors.push([
      {
        step: "artifact",
        id,
        kind: row.kind,
        title: row.title,
        folderName: row.folderName,
        relativePath: row.relativePath,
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
        const parent = position.kind === "folder" ? position.parent : position;
        const all = levelRows(
          truth,
          parent.kind === "root" ? null : parent.artifactId,
          position.kind === "folder" ? position.path : "",
          sort,
        );
        return {
          total: all.length,
          folderCount: all.filter((row) => row.row === "folder").length,
          rows: all.slice(offset, offset + limit),
          points: (points ?? []).map((point) => {
            const at = all.findIndex((row) =>
              point.row === "artifact"
                ? row.row === "artifact" && row.artifact.id === point.artifactId
                : row.row === "folder" && row.path === point.path,
            );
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
              childCount: levelRows(truth, artifactId, "", SORT_BY_NAME).length,
              parent: folders(artifact, chain(artifact.parentId)),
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
  rows: {
    id: string;
    title?: string;
    parentId?: string | null;
    relativePath?: string;
  }[],
) {
  const history: Truth[] = [
    new Map(
      rows.map(({ id, title, parentId, relativePath }) => {
        const { artifact } = entryOf(id, {
          kind: "ticket",
          title: title ?? id,
          parentId: parentId ?? null,
          relativePath: relativePath ?? null,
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

function mountSidebar(task: Task, expandedIds: string[]) {
  const { result, unmount } = renderHook(() => {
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
    unmount,
    row: (id: string) => rows().find((row) => row.id === id),
  };
}

async function sidebar(task: Task, expandedIds: string[]) {
  const drawn = mountSidebar(task, expandedIds);
  await drawn.window(0, 30);
  await task.settle();
  return drawn;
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

it("follows the published list after a completed delete is repeated", async () => {
  const t = task([{ id: "r" }, { id: "other" }]);
  const s = await sidebar(t, []);
  t.remove("r");
  await t.run(() =>
    t.handle.store
      .getState()
      .noteArtifactWriteReceipt(
        "delete-r",
        { kind: "delete-artifact", artifactId: "r" },
        EPOCH,
        undefined,
      ),
  );
  expect(s.rows().map(({ id }) => id)).toEqual(["other", "r"]);
  await t.publish(undefined);
  await t.settle();
  expect(s.rows().map(({ id }) => id)).toEqual(["other"]);
  expect(t.handle.store.getState().indexWrites.deletedIds.size).toBe(0);
});

it("keeps a waiting create on a cached destination after a newer unrelated ID read", async () => {
  const t = task([
    { id: "folder" },
    { id: "child", parentId: "folder" },
    { id: "other" },
  ]);
  const before = await sidebar(t, ["folder"]);
  const { artifact } = entryOf("created", {
    parentId: "folder",
    title: "New child",
  });
  const sequence = t.peer((truth) => truth.set(artifact.id, artifact));
  await t.run(() => {
    holdCreatedArtifact(t.handle, EPOCH, sequence, {
      artifactId: artifact.id,
      parentId: artifact.parentId,
      title: artifact.title,
    });
  });
  expect(before.waiting()).toEqual([[1, "New child"]]);

  before.unmount();
  await t.publish(sequence);
  const pin = Promise.withResolvers<() => void>();
  await t.run(() => {
    pin.resolve(t.readers.acquirePin("other", "row"));
  });
  const release = await pin.promise;
  try {
    await t.settle();
    expect(t.accepted).toBe(sequence);
    expect(
      t.pages.store.getState().cache.ids.get("other")?.revision.published,
    ).toBe(sequence);
    const after = mountSidebar(t, ["folder"]);
    expect(after.waiting()).toEqual([[1, "New child"]]);
    await after.window(0, 30);
    await t.settle();
    expect(after.row(artifact.id)?.title).toBe("New child");
    expect(after.waiting()).toEqual([]);
  } finally {
    release();
  }
});

it("draws a repeated move from the published source while an older copy is cached", async () => {
  const t = task([
    { id: "g" },
    { id: "h" },
    { id: "k" },
    { id: "x", parentId: "k" },
  ]);
  const first = await sidebar(t, ["k"]);
  expect(first.row("x")?.parent).toBe("k");
  first.unmount();

  const s = await sidebar(t, ["g", "h"]);
  const earlier = await t.change("x", {
    kind: "reparent-artifact",
    parentId: "h",
  });
  await t.publish(earlier);
  await t.settle();
  expect(s.row("x")?.parent).toBe("h");
  t.peer((truth) => {
    const row = truth.get("x");
    if (row === undefined) throw new Error("Missing moved artifact");
    truth.set("x", { ...row, parentId: "g" });
  });
  await t.publish(undefined);
  await t.settle();
  expect(s.row("x")?.parent).toBe("g");
  expect(t.handle.store.getState().indexWrites.awaitingPublication.size).toBe(
    1,
  );

  const repeated = await t.write("x", {
    kind: "reparent-artifact",
    parentId: "h",
  });
  await t.settle();
  const placement = () => [
    s.row("x")?.parent,
    s.row("g")?.children,
    s.row("h")?.children,
  ];
  expect(placement()).toEqual(["h", 0, 1]);
  t.commit(repeated);
  await t.answer(repeated);
  expect(placement()).toEqual(["h", 0, 1]);
  await t.publish(undefined);
  await t.settle();
  expect(placement()).toEqual(["h", 0, 1]);
});

/** Model the virtual list's contract: only a row with an anchor hold stays
 * mounted once its index leaves the viewport. */
function ChildCreateViewport(props: { readonly variant: Task }) {
  const [visible, setVisible] = useState(true);
  const [holds, setHolds] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const hold = useCallback(() => {
    setHolds((count) => count + 1);
    return () => setHolds((count) => count - 1);
  }, []);
  const setPendingChild = useCallback(
    (_parent: string, name: string | null) => setPending(name),
    [],
  );
  return (
    <EpicSessionContext value={props.variant.handle}>
      <button type="button" onClick={() => setVisible(false)}>
        Scroll away
      </button>
      <OverlayAnchorHoldContext value={hold}>
        {visible || holds > 0 ? (
          <ArtifactSidebarRow
            epicId={EPIC}
            tabId="sidebar"
            nodeId="parent"
            facts={{
              title: "Parent",
              kind: "spec",
              status: null,
              fileLayout: false,
              fileViewer: null,
            }}
            depth={0}
            posInSet={1}
            setSize={1}
            gapAbove={false}
            hasChildren
            expanded
            pendingChildName={pending}
            canEdit
            canMutate
            isDisconnected={false}
            selectionMode={false}
            isSelected={false}
            onToggleSelection={() => undefined}
            onToggleExpanded={() => undefined}
            onEnsureExpanded={() => undefined}
            onPendingChildChange={setPendingChild}
          />
        ) : null}
      </OverlayAnchorHoldContext>
    </EpicSessionContext>
  );
}

it.each([1, 2])(
  "opens all %s acknowledged children after the parent scrolls away",
  async (count) => {
    childCreate.mockClear();
    openTile.mockClear();
    const t = task([{ id: "parent" }]);
    const index = vi
      .spyOn(getEpicSessionController(), "readArtifactIndexSession")
      .mockReturnValue(t.readers);
    try {
      const view = render(
        <QueryClientProvider client={new QueryClient()}>
          <TooltipProvider>
            <ChildCreateViewport variant={t} />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      const user = userEvent.setup();
      const ids = Array.from({ length: count }, (_, i) => `child-${i}`);
      for (const [i, artifactId] of ids.entries()) {
        await user.click(screen.getByTestId("epic-sidebar-add-parent"));
        await user.click(
          await screen.findByTestId("epic-sidebar-add-spec-parent"),
        );
        const call = childCreate.mock.calls[i];
        expect(call[0].parentId).toBe("parent");
        const { artifact } = entryOf(artifactId, {
          kind: "spec",
          parentId: "parent",
        });
        const committedSeq = t.peer((truth) => truth.set(artifactId, artifact));
        await t.run(() => call[1].onSuccess({ artifactId, committedSeq }));
      }
      await user.click(screen.getByRole("button", { name: "Scroll away" }));
      expect(openTile).not.toHaveBeenCalled();
      await t.publish(undefined);
      await t.settle();
      expect(
        openTile.mock.calls.map(([intent]) => intent.node.id).sort(),
      ).toEqual(ids);
      view.unmount();
    } finally {
      index.mockRestore();
    }
  },
);

it("clears an offscreen create when its level publishes with an older page still cached", async () => {
  const t = task(
    Array.from({ length: 900 }, (_, i) => ({
      id: `r${String(i).padStart(3, "0")}`,
    })),
  );
  const s = await sidebar(t, []);
  await s.window(700, 740);
  await t.settle();

  const { artifact } = entryOf("created", { title: "r010 new" });
  const sequence = t.peer((truth) => truth.set(artifact.id, artifact));
  await t.run(() => {
    holdCreatedArtifact(t.handle, EPOCH, sequence, {
      artifactId: artifact.id,
      parentId: null,
      title: artifact.title,
    });
  });
  expect(s.waiting()).toEqual([[0, artifact.title]]);

  await t.publish(sequence);
  await t.settle();
  expect(t.accepted).toBe(sequence);
  expect(s.row(artifact.id)).toBeUndefined();
  expect(s.waiting()).toEqual([]);

  await s.window(0, 30);
  await t.settle();
  expect(s.row(artifact.id)?.title).toBe(artifact.title);
});

it("draws an acknowledged move as soon as its cached destination is reopened", async () => {
  const t = task([
    { id: "folder" },
    { id: "existing", parentId: "folder" },
    { id: "moved" },
  ]);
  const before = await sidebar(t, ["folder"]);
  expect(before.row("existing")?.parent).toBe("folder");
  before.unmount();
  const closed = await sidebar(t, []);

  const sequence = await t.change("moved", {
    kind: "reparent-artifact",
    parentId: "folder",
  });
  await t.publish(sequence);
  await t.settle();
  expect(t.accepted).toBe(sequence);
  expect(closed.row("folder")?.children).toBe(2);
  closed.unmount();

  const reopened = mountSidebar(t, ["folder"]);
  expect(reopened.row("moved")?.parent).toBe("folder");
  await reopened.window(0, 30);
  await t.settle();
  expect(reopened.rows().filter(({ id }) => id === "moved")).toEqual([
    expect.objectContaining({ parent: "folder" }),
  ]);
  expect(t.handle.store.getState().indexWrites.awaitingPublication.size).toBe(
    0,
  );
});

it("draws a moved artifact when its cached path folder is reopened before it publishes", async () => {
  const t = task([
    { id: "parent" },
    { id: "existing", parentId: "parent", relativePath: "docs/existing.md" },
    { id: "remaining", relativePath: "docs/remaining.md" },
    { id: "moved", relativePath: "docs/moved.md" },
  ]);
  const rootDocs = artifactIndexFolderKey({ kind: "root" }, "docs");
  const targetDocs = artifactIndexFolderKey(
    { kind: "artifact", artifactId: "parent" },
    "docs",
  );
  const opened = await sidebar(t, [rootDocs, "parent", targetDocs]);
  expect(opened.row("existing")?.id).toBe("existing");
  expect(opened.row("moved")?.id).toBe("moved");
  opened.unmount();

  const collapsed = await sidebar(t, [rootDocs, "parent"]);
  const sequence = await t.change("moved", {
    kind: "reparent-artifact",
    parentId: "parent",
  });
  await t.publish(sequence);
  await t.settle();
  expect(t.accepted).toBe(sequence);
  expect(collapsed.row("moved")).toBeUndefined();
  expect(collapsed.row("remaining")?.id).toBe("remaining");
  collapsed.unmount();

  const reopened = mountSidebar(t, [rootDocs, "parent", targetDocs]);
  expect(reopened.rows().filter(({ id }) => id === "moved")).toHaveLength(1);
  await reopened.window(0, 30);
  await t.settle();
  expect(reopened.rows().filter(({ id }) => id === "moved")).toHaveLength(1);
  expect(t.handle.store.getState().indexWrites.awaitingPublication.size).toBe(
    0,
  );
});

it("clears a waiting create on a numbered delete before its destination publishes", async () => {
  const t = task([{ id: "folder" }, { id: "existing", parentId: "folder" }]);
  const before = await sidebar(t, ["folder"]);
  const { artifact } = entryOf("created", {
    title: "New child",
    parentId: "folder",
  });
  const sequence = t.peer((truth) => truth.set(artifact.id, artifact));
  await t.run(() => {
    holdCreatedArtifact(t.handle, EPOCH, sequence, {
      artifactId: artifact.id,
      title: artifact.title,
      parentId: artifact.parentId,
    });
  });
  expect(before.waiting()).toEqual([[1, artifact.title]]);
  before.unmount();

  const closed = await sidebar(t, []);
  const deleted = await t.removeOwn(artifact.id);
  closed.unmount();
  const reopened = mountSidebar(t, ["folder"]);
  expect(reopened.waiting()).toEqual([]);
  await reopened.window(0, 30);
  await t.publish(deleted);
  await t.settle();
  expect(reopened.row(artifact.id)).toBeUndefined();
  expect(reopened.waiting()).toEqual([]);
});

it.each([
  { caseName: "back to the root", parentId: null },
  { caseName: "on to another folder", parentId: "other" },
])(
  "keeps a peer move $caseName when the former destination is reopened",
  async ({ parentId }) => {
    const t = task([
      { id: "folder" },
      { id: "existing", parentId: "folder" },
      { id: "other" },
      { id: "other-child", parentId: "other" },
      { id: "moved" },
    ]);
    const before = await sidebar(t, ["folder", "other"]);
    expect(before.row("existing")?.parent).toBe("folder");
    before.unmount();
    const closed = await sidebar(t, ["other"]);

    const sequence = await t.change("moved", {
      kind: "reparent-artifact",
      parentId: "folder",
    });
    await t.publish(sequence);
    await t.settle();
    expect(t.handle.store.getState().indexWrites.awaitingPublication.size).toBe(
      1,
    );

    const later = t.peer((truth) => {
      const artifact = truth.get("moved");
      if (artifact === undefined) throw new Error("Missing moved artifact");
      truth.set(artifact.id, { ...artifact, parentId });
    });
    await t.publish(later);
    await t.settle();
    expect(closed.row("moved")?.parent).toBe(parentId);
    closed.unmount();

    const reopened = mountSidebar(t, ["folder", "other"]);
    const parents = () =>
      reopened
        .rows()
        .filter(({ id }) => id === "moved")
        .map(({ parent }) => parent);
    expect(parents()).toEqual([parentId]);
    await reopened.window(0, 30);
    await t.settle();
    expect(parents()).toEqual([parentId]);
  },
);

const DOCS_UNDER_PARENT = artifactIndexFolderKey(
  { kind: "artifact", artifactId: "parent" },
  "docs",
);

it.each([true, false])(
  "counts the folder of a numbered delete with another child present = %s",
  async (hasSibling) => {
    const t = task([
      { id: "parent" },
      { id: "one", parentId: "parent", relativePath: "docs/one.md" },
      ...(hasSibling
        ? [{ id: "two", parentId: "parent", relativePath: "docs/two.md" }]
        : []),
    ]);
    const opened = await sidebar(t, ["parent", DOCS_UNDER_PARENT]);
    expect(opened.row("one")?.id).toBe("one");
    opened.unmount();
    const closed = await sidebar(t, []);
    expect(closed.row("parent")?.children).toBe(1);
    expect(closed.row("one")).toBeUndefined();

    const receipt = await t.removeOwn("one");
    expect(closed.row("parent")?.children).toBe(hasSibling ? 1 : 0);
    await t.publish(receipt);
    await t.settle();
    expect(closed.row("parent")?.children).toBe(hasSibling ? 1 : 0);
  },
);

it.each([
  { fromFolder: true, hasSibling: true, expected: 1 },
  { fromFolder: true, hasSibling: false, expected: 0 },
  { fromFolder: false, hasSibling: true, expected: 1 },
  { fromFolder: false, hasSibling: false, expected: 1 },
])(
  "counts the collapsed parent after a move (out: $fromFolder, sibling: $hasSibling)",
  async ({ fromFolder, hasSibling, expected }) => {
    const t = task([
      { id: "parent" },
      {
        id: "one",
        parentId: fromFolder ? "parent" : null,
        relativePath: "docs/one.md",
      },
      ...(hasSibling
        ? [{ id: "two", parentId: "parent", relativePath: "docs/two.md" }]
        : []),
    ]);
    const rootDocs = artifactIndexFolderKey({ kind: "root" }, "docs");
    const opened = await sidebar(t, ["parent", DOCS_UNDER_PARENT, rootDocs]);
    expect(opened.row("one")?.id).toBe("one");
    opened.unmount();
    const closed = await sidebar(t, []);
    expect(closed.row("parent")?.children).toBe(
      fromFolder || hasSibling ? 1 : 0,
    );

    const command = await t.write("one", {
      kind: "reparent-artifact",
      parentId: fromFolder ? null : "parent",
    });
    expect(closed.row("parent")?.children).toBe(expected);
    t.commit(command);
    const receipt = await t.answer(command);
    expect(closed.row("parent")?.children).toBe(expected);
    await t.publish(receipt);
    await t.settle();
    expect(closed.row("parent")?.children).toBe(expected);
  },
);

it("keeps the server count when a collapsed parent's folder has not been read", async () => {
  const t = task([
    { id: "parent" },
    { id: "existing", parentId: "parent", relativePath: "docs/existing.md" },
    { id: "one", relativePath: "docs/one.md" },
  ]);
  const rootDocs = artifactIndexFolderKey({ kind: "root" }, "docs");
  const collapsed = await sidebar(t, [rootDocs]);
  expect(collapsed.row("parent")?.children).toBe(1);
  const receipt = await t.change("one", {
    kind: "reparent-artifact",
    parentId: "parent",
  });
  expect(collapsed.row("parent")?.children).toBe(1);
  await t.publish(receipt);
  await t.settle();
  expect(collapsed.row("parent")?.children).toBe(1);
});

it("counts a new folder once its acknowledged create's pin supplies the path", async () => {
  const t = task([{ id: "parent" }, { id: "existing", parentId: "parent" }]);
  const opened = await sidebar(t, ["parent"]);
  expect(opened.row("existing")?.id).toBe("existing");
  opened.unmount();
  const collapsed = mountSidebar(t, []);
  expect(collapsed.row("parent")?.children).toBe(1);

  const { artifact } = entryOf("created", {
    parentId: "parent",
    relativePath: "docs/new.md",
  });
  const receipt = t.peer((truth) => truth.set(artifact.id, artifact));
  await t.run(() => {
    holdCreatedArtifact(t.handle, EPOCH, receipt, {
      artifactId: artifact.id,
      parentId: "parent",
      title: artifact.title,
    });
    t.readers.acquirePin(artifact.id, "row");
  });
  expect(collapsed.row("parent")?.children).toBe(1);
  await t.publish(receipt);
  await t.settle();
  expect(collapsed.row("parent")?.children).toBe(2);

  await collapsed.window(0, 30);
  await t.settle();
  expect(collapsed.row("parent")?.children).toBe(2);
});
