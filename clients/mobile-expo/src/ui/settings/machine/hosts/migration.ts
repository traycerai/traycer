import { MigrationStreamClient } from "@traycer-clients/shared/host-transport/migration-stream-client";
import {
  epicsSeen,
  taskChainsSeen,
  useMigrationRunStore,
  type MigrationRunState,
} from "@/stores/migration/migration-run-store";
import { toast } from "../../../shell/toast";
import type { Remote } from "../../controls";

const runs = new Map<string, MigrationStreamClient>();

function end(hostId: string) {
  const run = runs.get(hostId);
  runs.delete(hostId);
  run?.close();
}

/**
 * Moves the computer's local tasks to the cloud again. The computer stops when
 * the stream closes, so the run outlives the page that started it.
 */
export function startMigration(remote: Remote, onDone: () => void) {
  const { hostId } = remote;
  if (runs.has(hostId)) return;
  const store = useMigrationRunStore.getState;
  store().markRunning(hostId);
  const run = new MigrationStreamClient({
    wsStreamClient: remote.streamClient,
    callbacks: {
      onStarted: ({ totalTaskChains, totalLocalEpics }) =>
        store().applyStarted(hostId, { totalTaskChains, totalLocalEpics }),
      onTaskChainProgress: ({ outcome }) =>
        store().incrementTaskChain(hostId, outcome),
      onEpicProgress: ({ outcome }) => store().incrementEpic(hostId, outcome),
      onReplayProgress: ({ required, completed }) => {
        if (required && !completed) store().incrementReplayIncomplete(hostId);
      },
      onComplete: ({ success, counts }) => {
        store().applyComplete(hostId, { success, counts });
        toast(
          success
            ? { message: "Migration re-attempt complete.", tone: "success" }
            : {
                message:
                  "Migration re-attempt incomplete. Some local data still needs migration.",
              },
        );
        end(hostId);
        onDone();
      },
      onConnectionStatus: (_status, reason) => {
        if (reason === null || !runs.has(hostId)) return;
        store().applyError(hostId);
        end(hostId);
      },
    },
  });
  runs.set(hostId, run);
}

export function migrationLine(run: MigrationRunState): string {
  if (run.status !== "running")
    return "Retry moving this host's local tasks to the cloud.";
  if (run.totals === null) return "Migrating tasks";
  const { totalTaskChains, totalLocalEpics } = run.totals;
  return `Migrating tasks - legacy task chains ${taskChainsSeen(run.counts)}/${totalTaskChains}, tasks ${epicsSeen(run.counts)}/${totalLocalEpics}`;
}
