import {
  gitSubscribeStatusEventSchema,
  gitSubscribeStatusEventSchemaV11,
  gitSubscribeStatusEventSchemaV12,
  gitSubscribeStatusEventSchemaV13,
  type GitListChangedFilesResponseV11,
  type GitWatcherStatus,
} from "@traycer/protocol/host/git-schemas";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-rpc-types";
import { keepHeldValues } from "@/stores/epics/open-epic/runtime/keep-held-values";
import { request } from "../../create/creation";
import type { Live } from "../read";
import { closeMessage, type Connection } from "./live";

export type GitSnapshot = Pick<
  GitListChangedFilesResponseV11,
  "files" | "branch" | "headSha" | "repoMode" | "repoState" | "submodules"
>;
export interface GitStatus {
  readonly snapshot: GitSnapshot | null;
  readonly checkedAt: number | null;
  readonly error: string | null;
  /** Null until the computer says, and on computers that never do. */
  readonly watcher: GitWatcherStatus | null;
  readonly refreshing: boolean;
  /** Changes with every new answer, for whatever is read alongside it. */
  readonly revision: number;
}
export const noStatus: GitStatus = {
  snapshot: null,
  checkedAt: null,
  error: null,
  watcher: null,
  refreshing: false,
  revision: 0,
};
export interface GitStatusConnection extends Connection {
  refresh(): void;
}

const REFRESH_LIMIT_MS = 10_000;

/**
 * `next`, with each file and part that is the same as in `held` given back as
 * the object already held. Every answer carries the whole list, and usually one
 * file of it changed.
 */
export function keepSnapshot(
  held: GitSnapshot | null,
  next: GitSnapshot,
): GitSnapshot {
  if (held === null) return next;
  const known = new Map(
    held.files.map((file) => [`${file.stage}:${file.path}`, file]),
  );
  const files = next.files.map((file) =>
    keepHeldValues(known.get(`${file.stage}:${file.path}`), file),
  );
  const { branch, headSha, repoMode, repoState, submodules } = next;
  return keepHeldValues(held, {
    files,
    branch,
    headSha,
    repoMode,
    repoState,
    submodules,
  });
}

type StatusEvent =
  | { type: "changed" }
  | { type: "error"; message: string; isFatal: boolean }
  | {
      type: "snapshot" | "updated";
      snapshot: GitSnapshot;
      checkedAt: number;
      /** Undefined on computers that do not echo one. */
      freshNonce: string | null | undefined;
      watcher: GitWatcherStatus | null;
    };

/** An event, or word that something changed from a computer that says no more. */
function parseEvent(
  value: unknown,
  version: SchemaVersion | null,
): StatusEvent | null {
  const minor = version?.major === 1 ? version.minor : 0;
  if (minor >= 3) {
    const event = gitSubscribeStatusEventSchemaV13.safeParse(value).data;
    if (!event || event.type === "error") return event ?? null;
    return {
      type: event.type,
      snapshot: event,
      checkedAt: event.pollStartedAtMs,
      freshNonce: event.freshNonce,
      watcher: event.watcher,
    };
  }
  if (minor === 2) {
    const event = gitSubscribeStatusEventSchemaV12.safeParse(value).data;
    if (!event || event.type === "error") return event ?? null;
    return {
      type: event.type,
      snapshot: event,
      checkedAt: event.pollStartedAtMs,
      freshNonce: event.freshNonce,
      watcher: null,
    };
  }
  if (minor === 1) {
    const event = gitSubscribeStatusEventSchemaV11.safeParse(value).data;
    if (!event || event.type === "error") return event ?? null;
    return {
      type: event.type,
      snapshot: event,
      checkedAt: event.pollStartedAtMs,
      freshNonce: undefined,
      watcher: null,
    };
  }
  const first = gitSubscribeStatusEventSchema.safeParse(value).data;
  if (!first) return null;
  return first.type === "error" ? first : { type: "changed" };
}

export function openGitStatus(
  remote: Live,
  runningDir: string,
  emit: (value: GitStatus) => void,
): GitStatusConnection {
  let status = noStatus;
  let closed = false;
  let generation = 0;
  let current: { close: () => void; version: () => SchemaVersion | null } = {
    close: () => undefined,
    version: () => null,
  };
  let limit: ReturnType<typeof setTimeout> | undefined;

  function update(patch: Partial<GitStatus>) {
    if (closed) return;
    status = { ...status, ...patch };
    emit(status);
  }
  function settle() {
    clearTimeout(limit);
    limit = undefined;
    return { refreshing: false };
  }
  function answered(snapshot: GitSnapshot, patch: Partial<GitStatus>) {
    update({
      ...patch,
      snapshot: keepSnapshot(status.snapshot, snapshot),
      error: null,
      revision: status.revision + 1,
    });
  }

  // A computer at the first version streams the folder alone. Its submodules
  // come from one read per change.
  async function readOnce(run: number) {
    try {
      const result = await request(remote, "git.listChangedFiles", {
        hostId: remote.hostId,
        runningDir,
        ignoreWhitespace: false,
        includeSubmodules: true,
      });
      if (run === generation)
        answered(result, { checkedAt: Date.now(), ...settle() });
    } catch (error) {
      if (run === generation)
        update({
          ...settle(),
          error:
            error instanceof Error ? error.message : "Couldn’t read changes.",
        });
    }
  }

  function connect(freshNonce: string | null) {
    generation += 1;
    const run = generation;
    current.close();
    let waitingFor = freshNonce;
    const session = remote.streamClient.subscribe("git.subscribeStatus", {
      hostId: remote.hostId,
      runningDir,
      ignoreWhitespace: false,
      freshNonce,
    });
    current = {
      close: () => session.close(),
      version: () => session.getNegotiatedSchemaVersion(),
    };
    session.onServerFrame((envelope) => {
      if (closed || run !== generation) return;
      const event = parseEvent(
        envelope.value,
        session.getNegotiatedSchemaVersion(),
      );
      if (event === null) return;
      if (event.type === "error") {
        if (event.isFatal) session.close();
        update({
          error: event.message,
          ...(event.isFatal ? { watcher: null, ...settle() } : {}),
        });
        return;
      }
      if (event.type === "changed") {
        void readOnce(run);
        return;
      }
      if (waitingFor !== null && event.freshNonce !== undefined) {
        if (event.type !== "snapshot" || event.freshNonce !== waitingFor)
          return;
        waitingFor = null;
        settle();
      }
      answered(event.snapshot, {
        checkedAt: event.checkedAt,
        watcher: event.watcher,
        refreshing: waitingFor !== null,
      });
    });
    session.onStatusChange((state, reason) => {
      if (closed || run !== generation) return;
      if (state === "reconnecting" && status.watcher !== null)
        update({ watcher: null });
      if (state !== "closed") return;
      const error = closeMessage(reason, "Live Git changes");
      if (error !== null) update({ error, watcher: null, ...settle() });
    });
  }

  connect(null);
  return {
    refresh() {
      if (status.refreshing) return;
      update({ refreshing: true });
      const version = current.version();
      if (version?.major === 1 && version.minor >= 2) {
        limit = setTimeout(() => update(settle()), REFRESH_LIMIT_MS);
        connect(crypto.randomUUID());
      } else void readOnce(generation);
    },
    close() {
      closed = true;
      clearTimeout(limit);
      current.close();
    },
  };
}
