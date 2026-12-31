import { useMutation, type UseMutationResult } from "@tanstack/react-query";
import { openSavedFile, type SavedFile } from "@/lib/files/save-blob-to-disk";
import { appLogger } from "@/lib/logger";
import { runnerMutationKeys } from "@/lib/query-keys";
import { toastFromRunnerError } from "@/lib/runner-error-toast";
import { useFileSaveHost } from "@/hooks/files/use-file-save-host";

/**
 * Centralizes the mutation key and runner-error toast for opening a saved
 * file so post-save "Open file" actions do not call the shell ad hoc.
 */
export function useOpenSavedFile(): UseMutationResult<void, Error, SavedFile> {
  const fileSave = useFileSaveHost();
  return useMutation<void, Error, SavedFile>({
    mutationKey: runnerMutationKeys.openSavedFile(),
    mutationFn: (saved) => openSavedFile(saved, fileSave),
    onError: (error, saved) => {
      appLogger.errorSummary(
        "[saved-file] open failed",
        { name: saved.name },
        error,
      );
      toastFromRunnerError(error, `Could not open ${saved.name}`);
    },
  });
}
