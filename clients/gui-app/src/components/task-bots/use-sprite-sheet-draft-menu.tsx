import { useState, type ReactNode } from "react";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useCanEditEnvironment } from "@/hooks/environment/use-can-edit-environment";
import { SPRITE_SHEETS_ADD_METHOD } from "@/hooks/environment/use-sprite-sheet-add-mutation";
import {
  useSpriteSheetDraftAdd,
  type SpriteSheetDraftAddition,
} from "@/hooks/environment/use-sprite-sheet-draft-add-mutation";
import { useSpriteSheetsListQuery } from "@/hooks/environment/use-sprite-sheet-queries";
import { useSpriteSheetReadHosts } from "@/hooks/environment/use-sprite-sheet-read-hosts";
import { SPRITE_SHEETS_SET_DEFAULT_METHOD } from "@/hooks/environment/use-sprite-sheet-set-default-mutation";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useTaskMoveFreeze } from "@/hooks/task-move/use-task-move-progress";
import type { ProjectedArtifactFile } from "@/lib/artifacts/projected-artifact-file";
import type { SpriteSheetDraft } from "@/lib/task-bots/sprite-sheet-draft";
import { reloadSpriteSheetImage } from "@/lib/task-bots/sprite-sheet-images";
import { useTaskSpriteSheetSource } from "./use-task-sprite-sheet-source";

/** What a drafted sheet's menu offers, and the confirmation it asks through. */
export interface SpriteSheetDraftMenu {
  /** Whether the environment has a sheet of the draft's file name. */
  readonly exists: boolean;
  /** Whether the sheet can be named for new bots once it is added. */
  readonly canUse: boolean;
  readonly disabled: boolean;
  readonly busy: boolean;
  readonly add: (useFor: SpriteSheetDraftAddition["useFor"]) => void;
  readonly askReplace: () => void;
  /** Drawn by the owner of the menu, outside it: it outlives the menu. */
  readonly confirmation: ReactNode;
}

/**
 * The menu of a sheet drafted in task `taskId`: adding it to the task's
 * environment, or replacing the environment's sheet of that name. `null`
 * while the task's computer cannot add sheets or has not listed the
 * environment's, as `TaskAvatarSheetMenu` is absent. `file` answers with the
 * drafted file as it is at the press.
 */
export function useSpriteSheetDraftMenu(input: {
  readonly taskId: string;
  readonly draft: SpriteSheetDraft;
  readonly file: () => ProjectedArtifactFile | null;
}): SpriteSheetDraftMenu | null {
  const { draft, taskId } = input;
  const source = useTaskSpriteSheetSource(taskId);
  const { environmentId } = source;
  const canAdd = useHostSupportsMethod(source.hostId, {
    method: SPRITE_SHEETS_ADD_METHOD,
    environmentId,
  });
  const canUse = useHostSupportsMethod(source.hostId, {
    method: SPRITE_SHEETS_SET_DEFAULT_METHOD,
    environmentId,
  });
  const list = useSpriteSheetsListQuery(
    source.client,
    environmentId,
    canAdd && source.supported,
  );
  const canEdit = useCanEditEnvironment(environmentId);
  const moving = useTaskMoveFreeze(taskId) !== null;
  const readHosts = useSpriteSheetReadHosts(taskId, environmentId);
  const addition = useSpriteSheetDraftAdd(source.client);
  const [confirming, setConfirming] = useState(false);
  if (!canAdd || environmentId === null || list.data?.outcome !== "listed") {
    return null;
  }
  const busy = addition.isPending;
  const run = (
    replace: boolean,
    useFor: SpriteSheetDraftAddition["useFor"],
  ): void => {
    addition.mutate(
      { environmentId, draft, file: input.file(), replace, useFor },
      {
        onSuccess: (saved) => {
          // Marks drawing this sheet's old image, or none, read it again now.
          if (saved) {
            void reloadSpriteSheetImage(
              environmentId,
              draft.fileName,
              readHosts,
            );
          }
        },
      },
    );
  };
  return {
    exists: list.data.sheets.some((sheet) => sheet.fileName === draft.fileName),
    canUse,
    disabled: !canEdit || moving || busy,
    busy,
    add: (useFor) => run(false, useFor),
    askReplace: () => setConfirming(true),
    confirmation: (
      <ConfirmDestructiveDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Replace the avatar sheet "${draft.title}"?`}
        description="Bots using this sheet will show the new icons."
        cascadeSummary={null}
        actionLabel="Replace"
        isPending={false}
        blockedReason={null}
        onConfirm={() => {
          setConfirming(false);
          run(true, null);
        }}
      />
    ),
  };
}
