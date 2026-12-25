import type { UseMutationResult } from "@tanstack/react-query";
import { toast } from "sonner";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { SPRITE_SHEET_MAX_BYTES } from "@traycer/protocol/host/environment/sprite-sheets";
import {
  SPRITE_SHEET_ADD_FAILED,
  SPRITE_SHEETS_ADD_METHOD,
  useSpriteSheetAdd,
} from "@/hooks/environment/use-sprite-sheet-add-mutation";
import {
  SPRITE_SHEETS_SET_DEFAULT_METHOD,
  useSpriteSheetSetDefault,
} from "@/hooks/environment/use-sprite-sheet-set-default-mutation";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import {
  sendOnPress,
  useWritePress,
  type WritePress,
} from "@/hooks/use-write-press";
import { bytesToBase64Async } from "@/lib/composer/image-base64";
import type { HostRpcRegistry } from "@/lib/host";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";
import {
  SPRITE_SHEET_MAX_SIZE,
  type SpriteSheetDraft,
} from "@/lib/task-bots/sprite-sheet-draft";
import { reloadSpriteSheetImage } from "@/lib/task-bots/sprite-sheet-images";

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
  /** The computers the sheet's image is read from again once it is saved. */
  readonly readHosts: readonly HostClient<HostRpcRegistry>[];
}

/**
 * The press each sheet's next one waits for, by environment and file name.
 * A press reads its file before it sends, and a computer keeps the bytes it
 * is sent last, so two presses on one sheet reach it in the order pressed.
 */
const lastPressBySheet = new Map<string, Promise<void>>();

function inPressOrder<T>(sheet: string, run: () => Promise<T>): Promise<T> {
  const mine = (lastPressBySheet.get(sheet) ?? Promise.resolve()).then(run);
  const settled = mine.then(
    () => undefined,
    () => undefined,
  );
  lastPressBySheet.set(sheet, settled);
  void settled.then(() => {
    if (lastPressBySheet.get(sheet) === settled) lastPressBySheet.delete(sheet);
  });
  return mine;
}

/**
 * Adds a drafted sheet to its environment through `client`'s computer, then
 * names it for new bots when asked to. A file that is gone, empty or over the
 * size a computer takes is refused here, with nothing sent. Resolves to
 * whether the sheet was saved; every other end has been told, but for a press
 * whose sign-in ended before a call left: that call is not sent, and nobody
 * is told. Marks drawing a saved sheet read its image again, whether or not
 * the surface that pressed is still shown.
 */
export function useSpriteSheetDraftAdd(
  client: HostClient<HostRpcRegistry> | null,
): UseMutationResult<boolean, Error, SpriteSheetDraftAddition> {
  const add = useSpriteSheetAdd(client);
  const setDefault = useSpriteSheetSetDefault(client);
  const press = useWritePress();
  async function addOnPress(
    addition: SpriteSheetDraftAddition,
    write: WritePress,
  ): Promise<boolean> {
    const { draft, environmentId, file } = addition;
    if (file === null || file.byteLength === 0) {
      toast.error("This file is unavailable");
      return false;
    }
    if (file.byteLength > SPRITE_SHEET_MAX_BYTES) {
      toast.error(`"${draft.title}" is larger than ${SPRITE_SHEET_MAX_SIZE}.`);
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
    // Each call takes its sign-in as it is made, in the same turn the press's
    // own is checked, so it leaves on the press's or not at all. A failed
    // call has been told by its own mutation.
    const added = await sendOnPress(write, SPRITE_SHEETS_ADD_METHOD, null, () =>
      add.mutateAsync({
        environmentId,
        fileName: draft.fileName,
        bytesBase64,
        replace: addition.replace,
      }),
    ).catch(() => null);
    if (added?.outcome !== "saved") return false;
    void reloadSpriteSheetImage(
      environmentId,
      draft.fileName,
      addition.readHosts,
    );
    const { useFor } = addition;
    if (useFor !== null) {
      await sendOnPress(write, SPRITE_SHEETS_SET_DEFAULT_METHOD, null, () =>
        setDefault.mutateAsync({
          environmentId,
          taskId: useFor.taskId,
          fileName: draft.fileName,
        }),
      ).catch(() => null);
    }
    return true;
  }
  return usePressCapturedMutation<
    boolean,
    Error,
    SpriteSheetDraftAddition,
    WritePress
  >(press, {
    mutationFn: (addition, write) =>
      inPressOrder(
        JSON.stringify([addition.environmentId, addition.draft.fileName]),
        () => addOnPress(addition, write),
      ),
  });
}
