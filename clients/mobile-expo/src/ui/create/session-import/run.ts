import type { PermissionMode } from "@traycer/protocol/persistence/epic/schemas";
import { sessionImportRunV12 } from "@traycer/protocol/host/session-import/run";
import {
  SessionImportRunClient,
  type SessionImportRunCallbacks,
} from "@traycer-clients/shared/host-transport/session-import-run-client";
import { fallbackPermissionMode } from "@/components/home/data/landing-options";
import type { SessionImportSubmission } from "@/components/session-import/session-import-model";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { useImportedUnseenStore } from "@/stores/session-import/imported-unseen-store";
import {
  progressEntryFrom,
  useSessionImportRunStore,
} from "@/stores/session-import/session-import-run-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import type { ComputerClient } from "../../../client";
import { recentTasks } from "../../../live/directory/recent-tasks";
import { toast } from "../../parts";
import type { Remote } from "../creation";

/** The import each computer is running, followed until it ends or the app does. */
const following = new Map<string, SessionImportRunClient>();
/** Computers whose import is on screen, where a toast would say it twice. */
const watched = new Set<string>();

/** Keeps an import's result to the screen that shows it, until released. */
export function watchImport(hostId: string): () => void {
  watched.add(hostId);
  return () => {
    watched.delete(hostId);
  };
}

/** Starts an import. It goes on in the computer after the screen is closed. */
export function startImport(
  computer: ComputerClient,
  { selections, titles }: SessionImportSubmission,
) {
  const { remote } = computer;
  if (remote === null || selections.length === 0) return;
  if (following.has(remote.hostId)) return;
  useSessionImportRunStore.getState().markStarting(remote.hostId, titles);
  follow(remote, selections, callbacksFor(computer, remote.hostId));
}

/** Shows an import that is already running there. `onGone` when it just ended. */
export function attachImport(
  computer: ComputerClient,
  active: { readonly runId: string; readonly total: number },
  onGone: () => void,
) {
  const { remote } = computer;
  if (remote === null || following.has(remote.hostId)) return;
  const { hostId } = remote;
  const store = useSessionImportRunStore.getState();
  store.applyStarted(hostId, { ...active, attached: true });
  const callbacks = callbacksFor(computer, hostId);
  let attached = false;
  follow(remote, [], {
    ...callbacks,
    onStarted(payload) {
      attached = payload.attached;
      if (attached) return callbacks.onStarted(payload);
      release(hostId);
      store.reset(hostId);
      onGone();
    },
    // The empty run an idle computer answers with is not a result.
    onComplete(payload) {
      if (attached) callbacks.onComplete(payload);
    },
  });
}

function follow(
  remote: Remote,
  selections: SessionImportSubmission["selections"],
  callbacks: SessionImportRunCallbacks,
) {
  following.set(
    remote.hostId,
    new SessionImportRunClient({
      wsStreamClient: remote.streamClient,
      selections,
      permissionMode: permissionModeFor(remote),
      callbacks,
    }),
  );
}

function release(hostId: string) {
  const client = following.get(hostId);
  following.delete(hostId);
  client?.close();
}

function callbacksFor(
  computer: ComputerClient,
  hostId: string,
): SessionImportRunCallbacks {
  const store = useSessionImportRunStore.getState();
  return {
    onStarted: (payload) => store.applyStarted(hostId, payload),
    onProgress(payload) {
      store.applyProgress(hostId, progressEntryFrom(payload));
      if (payload.outcome.kind === "imported")
        useImportedUnseenStore
          .getState()
          .markImported(payload.outcome.epicId, payload.harness);
    },
    onComplete({ runId, counts }) {
      store.applyComplete(hostId, { runId, counts });
      release(hostId);
      void recentTasks(computer).refresh();
      if (watched.has(hostId)) return;
      const tail = [
        computer.name,
        counts.skippedAlreadyImported > 0
          ? `${counts.skippedAlreadyImported} already in Traycer`
          : null,
        counts.failed > 0 ? `${counts.failed} failed` : null,
      ].filter((part) => part !== null);
      toast({
        message: `${
          counts.imported === 0
            ? "Nothing was imported"
            : `Imported ${counts.imported} ${counts.imported === 1 ? "session" : "sessions"}`
        } · ${tail.join(" · ")}`,
        tone: counts.imported === 0 ? undefined : "success",
      });
    },
    onRunEndedUnseen() {
      release(hostId);
      store.reset(hostId);
      void recentTasks(computer).refresh();
    },
    onConnectionStatus(_status, reason) {
      if (reason === null || !following.has(hostId)) return;
      store.applyError(hostId);
      release(hostId);
    },
  };
}

/**
 * What a new chat on that computer would start under. A computer that has not
 * shown it knows `auto` rejects the whole import for it, so it gets the mode
 * without the judge.
 */
function permissionModeFor(remote: Remote): PermissionMode {
  const mode =
    useComposerRunSettingsStore.getState().getGlobalRunSettings(remote.hostId)
      ?.permissionMode ?? useSettingsStore.getState().defaultPermission;
  if (mode !== "auto") return mode;
  const spoken =
    remote.streamClient.getMethodSchemaVersion("sessionImport.run");
  const needed = sessionImportRunV12.schemaVersion;
  return spoken !== null &&
    spoken.major === needed.major &&
    spoken.minor >= needed.minor
    ? mode
    : fallbackPermissionMode(mode);
}
