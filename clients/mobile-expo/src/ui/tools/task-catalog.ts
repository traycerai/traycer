import { subscribeCatalog } from "@traycer-clients/shared/host-transport/catalog-stream-client";
import { whileForeground } from "../../live/directory/foreground";
import { createPlane, type Plane } from "../../live/directory/plane";
import type { Remote } from "../../live/directory/rpc";

/** The reference's cadence for these reads, beside the computer's own hints. */
const REFRESH_MS = 30_000;
const KEPT_TASKS = 8;

export interface Listing<Entry, Scope extends string> {
  readonly status: "loading" | "ready" | "error";
  /** `cloud` lists every computer's; the others only the connected one's. */
  readonly scope: Scope | null;
  readonly records: readonly Entry[];
}

export interface TaskCatalog<Entry, Scope extends string> extends Plane<
  Listing<Entry, Scope>
> {
  refresh(): void;
  /** Hides what this phone just closed, which a read may still list. */
  settle(): void;
}

interface Source<Entry, Scope extends string> {
  readonly catalog: "browser" | "simulator";
  /** Null when the computer couldn't reach the catalog. */
  read(
    remote: Remote,
    taskId: string,
    signal: AbortSignal,
  ): Promise<{
    readonly scope: Scope;
    readonly records: readonly Entry[];
  } | null>;
  withoutClosed(
    remote: Remote,
    taskId: string,
    records: readonly Entry[],
  ): readonly Entry[];
}

/** One listing for each connection and task, kept current while it is read. */
export function taskCatalogs<Entry, Scope extends string>(
  source: Source<Entry, Scope>,
): (remote: Remote, taskId: string) => TaskCatalog<Entry, Scope> {
  const catalogs = new WeakMap<
    Remote,
    Map<string, TaskCatalog<Entry, Scope>>
  >();
  return (remote, taskId) => {
    let tasks = catalogs.get(remote);
    if (tasks === undefined) catalogs.set(remote, (tasks = new Map()));
    const held = tasks.get(taskId) ?? createCatalog(source, remote, taskId);
    tasks.delete(taskId);
    tasks.set(taskId, held);
    for (const oldest of tasks.keys()) {
      if (tasks.size <= KEPT_TASKS) break;
      tasks.delete(oldest);
    }
    return held;
  };
}

function createCatalog<Entry, Scope extends string>(
  source: Source<Entry, Scope>,
  remote: Remote,
  taskId: string,
): TaskCatalog<Entry, Scope> {
  let reading: AbortController | null = null;
  let again = false;

  async function read(): Promise<void> {
    const mine = new AbortController();
    reading = mine;
    try {
      const answer = await source.read(remote, taskId, mine.signal);
      if (mine.signal.aborted) return;
      plane.set(
        answer === null
          ? { ...plane.get(), status: "error" }
          : {
              status: "ready",
              scope: answer.scope,
              records: source.withoutClosed(remote, taskId, answer.records),
            },
      );
    } catch {
      if (!mine.signal.aborted) plane.set({ ...plane.get(), status: "error" });
    } finally {
      if (reading === mine) {
        reading = null;
        if (again) refresh();
      }
    }
  }

  // A hint during a read may be about something that read already missed.
  function refresh(): void {
    again = reading !== null;
    if (!again) void read();
  }

  const plane = createPlane<Listing<Entry, Scope>>(
    { status: "loading", scope: null, records: [] },
    () => {
      refresh();
      const stops = [
        whileForeground(refresh, REFRESH_MS),
        subscribeCatalog(
          remote.streamClient,
          { catalog: source.catalog, epicId: taskId },
          refresh,
        ),
      ];
      return () => {
        again = false;
        reading?.abort();
        reading = null;
        for (const stop of stops) stop();
      };
    },
  );
  return {
    ...plane,
    refresh,
    settle() {
      const held = plane.get();
      plane.set({
        ...held,
        records: source.withoutClosed(remote, taskId, held.records),
      });
    },
  };
}
