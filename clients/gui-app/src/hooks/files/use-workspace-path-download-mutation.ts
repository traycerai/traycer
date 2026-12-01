import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import { v4 as uuidv4 } from "uuid";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";
import { useOpenSavedFile } from "@/hooks/files/use-open-saved-file";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import {
  downloadWorkspacePath,
  type WorkspacePathDownloadResult,
} from "@/lib/files/download-workspace-path";
import { canOpenSavedFile } from "@/lib/files/save-blob-to-disk";
import { toastSavedFile } from "@/lib/files/saved-file-toast";
import { formatByteSize } from "@/lib/format-byte-size";
import { toastFromHostError } from "@/lib/host-error-toast";
import { workspaceMutationKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";

export interface WorkspacePathDownloadVariables {
  readonly epicId: string;
  /** The host whose file tree the item was picked from. */
  readonly hostId: string;
  readonly workspacePath: string;
  readonly absolutePath: string;
  readonly name: string;
  readonly kind: "file" | "directory";
}

/**
 * Whether a file tree on `hostId` can offer Download. The transfer is run by
 * THIS machine's host and finished by the shell, so it needs both: a shell
 * that can move a staged item where the user picks, and a local host that
 * serves copy jobs. A tree on another machine also needs that machine to
 * serve the transfer legs the local host pulls through.
 *
 * Fails closed while a handshake is still pending, like every optional-RPC
 * gate.
 */
export function useWorkspacePathDownloadAvailability(
  hostId: string | null,
): boolean {
  const localPathSave = useFileSaveHost()?.localPathSave ?? null;
  const localHostId = useReactiveLocalHostId();
  const localHostStartsCopies = useHostSupportsMethod(
    localHostId,
    "host.fileCopy.start",
  );
  const localHostNamesScratch = useHostSupportsMethod(
    localHostId,
    "host.resolveRepoPaths",
  );
  const sourceHostTransfers = useHostSupportsMethod(
    hostId,
    "host.fileTransfer.open",
  );
  if (localPathSave === null || hostId === null || localHostId === null) {
    return false;
  }
  return (
    localHostStartsCopies &&
    localHostNamesScratch &&
    (hostId === localHostId || sourceHostTransfers)
  );
}

/** `1 file`, `3 files`. */
function countOf(count: number, noun: string): string {
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

/**
 * Downloads a workspace file or folder to a location the user picks. A
 * progress toast stands in for the menu that started it, which has closed;
 * its Cancel stops the transfer.
 */
export function useWorkspacePathDownload(): UseMutationResult<
  WorkspacePathDownloadResult | null,
  Error,
  WorkspacePathDownloadVariables
> {
  const fileSave = useFileSaveHost();
  const localPathSave = fileSave?.localPathSave ?? null;
  const localHostId = useReactiveLocalHostId();
  const localClient = useHostClientForHostId(localHostId);
  const openSaved = useOpenSavedFile();
  return useMutation<
    WorkspacePathDownloadResult | null,
    Error,
    WorkspacePathDownloadVariables
  >({
    mutationKey: workspaceMutationKeys.downloadPath(),
    gcTime: 0,
    mutationFn: async (variables) => {
      if (
        localPathSave === null ||
        localClient === null ||
        localHostId === null
      ) {
        throw new Error("Downloads are not available on this device.");
      }
      const progressToastId = `workspace-path-download:${uuidv4()}`;
      const title = `Downloading ${variables.name}`;
      // Pressing Cancel dismisses the toast; a later progress report must not
      // bring it back without its button while the host winds the job down.
      let cancelRequested = false;
      try {
        return await downloadWorkspacePath(
          {
            epicId: variables.epicId,
            sourceHostId:
              variables.hostId === localHostId ? null : variables.hostId,
            workspacePath: variables.workspacePath,
            absolutePath: variables.absolutePath,
            name: variables.name,
            kind: variables.kind,
          },
          {
            localPathSave,
            localClient,
            wait: (ms) =>
              new Promise((resolve) => {
                setTimeout(resolve, ms);
              }),
            onPicked: () => {
              toast.loading(title, { id: progressToastId });
            },
            onStarted: (cancel) => {
              toast.loading(title, {
                id: progressToastId,
                action: {
                  label: "Cancel",
                  onClick: () => {
                    cancelRequested = true;
                    cancel();
                  },
                },
              });
            },
            onProgress: (progress) => {
              // A lone file reports nothing until it lands, so a count that
              // sits at zero would read as a stall.
              if (cancelRequested || progress.filesCompleted === 0) return;
              toast.loading(title, {
                id: progressToastId,
                description: `${countOf(progress.filesCompleted, "file")}, ${formatByteSize(progress.bytesTransferred)}`,
              });
            },
          },
        );
      } finally {
        toast.dismiss(progressToastId);
      }
    },
    onSuccess: (result) => {
      if (result === null) return;
      const { saved, skippedCount } = result;
      if (skippedCount === 0) {
        toastSavedFile(saved, openSaved.mutate, fileSave, "save");
        return;
      }
      // What did land is still the user's to open, as on a clean download.
      toast.warning(`Saved ${saved.name}`, {
        description: `${countOf(skippedCount, "item")} could not be copied.`,
        action: canOpenSavedFile(saved, fileSave)
          ? {
              label: "Open file",
              onClick: () => {
                openSaved.mutate(saved);
              },
            }
          : undefined,
      });
    },
    onError: (error, variables) => {
      const fallback = `Could not download ${variables.name}.`;
      if (error instanceof HostRpcError) {
        toastFromHostError(error, fallback);
      } else {
        toastFromRunnerError(error, fallback);
      }
    },
  });
}
