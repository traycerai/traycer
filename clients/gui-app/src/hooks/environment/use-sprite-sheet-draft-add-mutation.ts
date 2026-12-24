import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SPRITE_SHEET_MAX_BYTES } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  SPRITE_SHEET_ADD_FAILED,
  useSpriteSheetAdd,
} from "@/hooks/environment/use-sprite-sheet-add-mutation";
import { useSpriteSheetSetDefault } from "@/hooks/environment/use-sprite-sheet-set-default-mutation";
import { bytesToBase64Async } from "@/lib/composer/image-base64";
import type { HostRpcRegistry } from "@/lib/host";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";
import {
  SPRITE_SHEET_MAX_SIZE,
  type SpriteSheetDraft,
} from "@/lib/task-bots/sprite-sheet-draft";

/** One press on a drafted sheet. */
export interface SpriteSheetDraftAddition {
  readonly environmentId: string;
  readonly draft: SpriteSheetDraft;
  /** The drafted file as the task holds it now; `null` when it holds none. */
  readonly file: ProjectedArtifactFile | null;
  /** Whether the environment's sheet of this name is to be overwritten. */
  readonly replace: boolean;
  /**
   * Whose new bots take the sheet once it is added: one task's, every task's
   * with no sheet of its own (`taskId: null`), or nobody's (`null`).
   */
  readonly useFor: { readonly taskId: string | null } | null;
}

/**
 * Adds a drafted sheet to its environment through `client`'s computer, then
 * names it for new bots when asked to. A file that is gone, empty or over the
 * size a computer takes is refused here, with nothing sent. Resolves to
 * whether the sheet was saved; every other end has been told.
 */
export function useSpriteSheetDraftAdd(
  client: HostClient<HostRpcRegistry> | null,
) {
  const add = useSpriteSheetAdd(client);
  const setDefault = useSpriteSheetSetDefault(client);
  return useMutation({
    mutationFn: async (
      addition: SpriteSheetDraftAddition,
    ): Promise<boolean> => {
      const { draft, environmentId, file } = addition;
      if (file === null || file.byteLength === 0) {
        toast.error("This file is unavailable");
        return false;
      }
      if (file.byteLength > SPRITE_SHEET_MAX_BYTES) {
        toast.error(
          `"${draft.title}" is larger than ${SPRITE_SHEET_MAX_SIZE}.`,
        );
        return false;
      }
      let bytesBase64: string;
      try {
        const blob = await file.read(new AbortController().signal);
        bytesBase64 = await bytesToBase64Async(
          new Uint8Array(await blob.arrayBuffer()),
        );
      } catch {
        toast.error(SPRITE_SHEET_ADD_FAILED);
        return false;
      }
      // A failed call has been told by its own mutation.
      const added = await add
        .mutateAsync({
          environmentId,
          fileName: draft.fileName,
          bytesBase64,
          replace: addition.replace,
        })
        .catch(() => null);
      if (added?.outcome !== "saved") return false;
      if (addition.useFor !== null) {
        await setDefault
          .mutateAsync({
            environmentId,
            taskId: addition.useFor.taskId,
            fileName: draft.fileName,
          })
          .catch(() => null);
      }
      return true;
    },
  });
}
