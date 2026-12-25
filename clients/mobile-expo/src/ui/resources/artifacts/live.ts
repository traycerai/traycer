import type { ArtifactsSlice, TreeSlice } from "@/stores/epics/open-epic/types";
import { EpicStateStreamClient } from "@traycer-clients/shared/host-transport/epic-state-stream-client";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { whileForeground } from "../../../live/directory/foreground";
import { openLane } from "../../../live/directory/lane";
import { createPlane, type Readable } from "../../../live/directory/plane";
import { call, type Remote } from "../../../live/directory/rpc";
import type { Task } from "../../../client";
import { useScreenActive } from "../../shell/stack";
import { RecordIndex, type Artifact, type Records } from "../records";

export interface TaskArtifacts {
  /** `reconnecting` keeps the records last read. */
  readonly status: "loading" | "ready" | "reconnecting" | "failed";
  readonly records: Records | null;
}

export type ArtifactStatus = Extract<Artifact, { status: unknown }>["status"];

/** A change the person made that the computer has not shown back yet. */
interface Edit {
  readonly title?: string;
  readonly status?: ArtifactStatus;
}

export interface TaskArtifactsStore extends Readable<TaskArtifacts> {
  /** Shows `edit` at once and until `write` settles. */
  edit<T>(artifactId: string, edit: Edit, write: Promise<T>): Promise<T>;
  /**
   * Reads an artifact's comments when the stream lists none. It can list an
   * artifact before it has read that artifact's comments.
   */
  ask(artifact: Pick<Artifact, "id" | "kind">): Promise<void>;
  /** The records as they are now, with nothing kept open for them. */
  read(): Promise<Records>;
}

const LOADING: TaskArtifacts = { status: "loading", records: null };
/** Closed tasks whose last list stays ready to paint when opened again. */
const KEPT = 6;
const ASK_MS = 15_000;
const READ_MS = 30_000;

function changed<T extends Artifact>(item: T, edit: Partial<T>): T {
  return { ...item, ...edit };
}

function withEdit(item: Artifact, edit: Edit | undefined): Artifact {
  if (edit === undefined) return item;
  const { title = item.title, status } = edit;
  return "status" in item && status !== undefined
    ? changed(item, { title, status })
    : changed(item, { title });
}

function createTaskArtifacts(
  remote: Remote,
  taskId: string,
  onIdle: () => void,
): TaskArtifactsStore {
  const edits = new Map<string, Edit>();
  /** Comments read by asking, for artifacts the stream lists none for. */
  const asked = new Map<string, Records["threads"]>();
  let index: RecordIndex | null = null;
  /** The stream that is open has said what `index` holds. */
  let fresh = false;

  function view(): Records | null {
    const records = index?.view() ?? null;
    if (records === null) return null;
    for (const { artifactId } of records.threads) asked.delete(artifactId);
    if (edits.size === 0 && asked.size === 0) return records;
    return {
      ...records,
      artifacts: records.artifacts.map((item) =>
        withEdit(item, edits.get(item.id)),
      ),
      threads: [...records.threads, ...[...asked.values()].flat()],
    };
  }

  const plane = createPlane<TaskArtifacts>(LOADING, (self) => {
    const publish = (): void => {
      if (index !== null) self.set({ status: "ready", records: view() });
    };
    const close = openLane(
      remote,
      (lane) => {
        let current: RecordIndex | null = null;
        const stream = new EpicStateStreamClient({
          wsStreamClient: remote.streamClient,
          epicId: taskId,
          resumeProvider: () => null,
          callbacks: {
            onSnapshot(frame) {
              if (!lane.current()) return;
              lane.received();
              current = new RecordIndex(frame);
              index = current;
              fresh = true;
              publish();
            },
            onDelta(frame) {
              if (!lane.current()) return;
              lane.received();
              if (current?.apply(frame) === true) publish();
            },
            onTrustChanged(frame) {
              if (!lane.current() || current?.epoch !== frame.authorityEpoch)
                return;
              current.synced = frame.reconciledWithCloud;
              publish();
            },
            onResumed: () => undefined,
            onConnectionStatus: lane.status,
          },
        });
        return stream;
      },
      (status) => {
        const { records } = self.get();
        if (status === "reconnecting" || status === "closed")
          self.set(
            records === null
              ? {
                  status: status === "closed" ? "failed" : "loading",
                  records,
                }
              : { status: "reconnecting", records },
          );
      },
    );
    return () => {
      close();
      fresh = false;
      onIdle();
    };
  });

  const publish = (): void => {
    const { status } = plane.get();
    if (index !== null) plane.set({ status, records: view() });
  };
  return {
    get: plane.get,
    subscribe: plane.subscribe,
    async ask({ id, kind }) {
      const listed = (): boolean =>
        index?.view().threads.some(({ artifactId }) => artifactId === id) ??
        true;
      if (listed()) return;
      const { threads } = await call(
        remote,
        "epic.listCommentThreads",
        { epicId: taskId, artifactType: kind, artifactId: id },
        null,
      );
      const rows = threads.map((thread) => ({
        ...thread,
        artifactId: id,
        revision: 0,
      }));
      if (
        listed() ||
        JSON.stringify(rows) === JSON.stringify(asked.get(id) ?? [])
      )
        return;
      asked.set(id, rows);
      publish();
    },
    read: () =>
      new Promise((resolve, reject) => {
        let leave: (() => void) | null = null;
        let done = false;
        const look = (): void => {
          const failed = plane.get().status === "failed";
          if (fresh || failed) end(failed ? null : view());
        };
        const end = (records: Records | null): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          leave?.();
          if (records === null) reject(new Error("Still loading."));
          else resolve(records);
        };
        const timer = setTimeout(() => end(null), READ_MS);
        leave = plane.subscribe(look);
        look();
        if (done) leave();
      }),
    async edit(artifactId, edit, write) {
      const mine = { ...edits.get(artifactId), ...edit };
      edits.set(artifactId, mine);
      publish();
      try {
        return await write;
      } finally {
        if (edits.get(artifactId) === mine) {
          edits.delete(artifactId);
          publish();
        }
      }
    },
  };
}

interface Cache {
  readonly open: Map<string, TaskArtifactsStore>;
  readonly idle: Set<string>;
}
const caches = new WeakMap<Remote, Cache>();

/** One task's artifacts and comments, live. Every reader shares one stream. */
export function taskArtifacts(
  remote: Remote,
  taskId: string,
): TaskArtifactsStore {
  let cache = caches.get(remote);
  if (cache === undefined) {
    cache = { open: new Map(), idle: new Set() };
    caches.set(remote, cache);
  }
  const { open, idle } = cache;
  idle.delete(taskId);
  const held = open.get(taskId);
  if (held !== undefined) return held;
  const store = createTaskArtifacts(remote, taskId, () => {
    idle.delete(taskId);
    idle.add(taskId);
    for (const oldest of idle) {
      if (idle.size <= KEPT) break;
      idle.delete(oldest);
      open.delete(oldest);
    }
  });
  open.set(taskId, store);
  return store;
}

const unwatched = (): (() => void) => () => undefined;

const NOT_CONNECTED: Readable<TaskArtifacts> = {
  get: () => LOADING,
  subscribe: unwatched,
};

/**
 * A task's artifacts while the calling screen is in front. A covered or
 * backgrounded one keeps what it last drew and holds no stream open.
 */
export function useTaskArtifacts(
  remote: Remote | null,
  task: Pick<Task, "id">,
): TaskArtifacts {
  const active = useScreenActive();
  const { id } = task;
  const source = useMemo(
    () => (remote === null ? NOT_CONNECTED : taskArtifacts(remote, id)),
    [remote, id],
  );
  return useSyncExternalStore(
    active ? source.subscribe : unwatched,
    source.get,
  );
}

/** Keeps an open artifact's comments read while the stream lists none. */
export function useAskedComments(
  remote: Remote | null,
  taskId: string,
  id: string,
  /** `null` while the artifact is not on screen or takes no comments. */
  kind: Artifact["kind"] | null,
): void {
  useEffect(() => {
    if (remote === null || kind === null) return;
    const store = taskArtifacts(remote, taskId);
    const ask = (): void => void store.ask({ id, kind }).catch(() => undefined);
    ask();
    return whileForeground(ask, ASK_MS);
  }, [remote, taskId, id, kind]);
}

const slices = new WeakMap<Records, ArtifactsSlice>();

/** The records as the reference's path helpers read them. */
export function artifactsSlice(records: Records): ArtifactsSlice {
  const held = slices.get(records);
  if (held !== undefined) return held;
  const slice: ArtifactsSlice = {
    allIds: records.artifacts.map((item) => item.id),
    byId: Object.fromEntries(
      records.artifacts.map((item) => [
        item.id,
        {
          ...item,
          artifactRoomId: null,
          status: "status" in item ? item.status : null,
        },
      ]),
    ),
  };
  slices.set(records, slice);
  return slice;
}

const trees = new WeakMap<Records, TreeSlice>();

/** The records as the tree the reference's export and delete copy walk. */
export function treeSlice(records: Records): TreeSlice {
  const held = trees.get(records);
  if (held !== undefined) return held;
  const childrenByParent: Record<string, string[]> = {};
  const rootIds: string[] = [];
  for (const { id, parentId } of records.artifacts)
    if (parentId === null) rootIds.push(id);
    else (childrenByParent[parentId] ??= []).push(id);
  const tree: TreeSlice = {
    rootIds,
    childrenByParent,
    nodeById: Object.fromEntries(
      records.artifacts.map((item) => [
        item.id,
        {
          id: item.id,
          parentId: item.parentId,
          title: item.title,
          type: item.kind,
          status: "status" in item ? item.status : null,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
        },
      ]),
    ),
  };
  trees.set(records, tree);
  return tree;
}
