import { useEffect, useState, useSyncExternalStore } from "react";
import { ArrowLeft, Copy } from "lucide-react";
import { ComposerPromptEditor } from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { canEditOrdinaryDraftThroughPool } from "@/lib/drafts/draft-capability";
import type { DraftInventoryRow } from "@/lib/drafts/draft-inventory";
import {
  beginDraftsDialogEditing,
  draftsDialogUsesPool,
  isPoolDraftEditRefused,
  subscribeDraftMirrorSessions,
} from "@/lib/drafts/draft-mirror-coordinator";
import { admitsLocalPlane, useAuthStore } from "@/stores/auth/auth-store";
import {
  useComposerDraftStore,
  type DraftState,
} from "@/stores/composer/composer-draft-store";

type ChatDraftRow = Extract<DraftInventoryRow, { kind: "chat" }>;

const ignore = (): void => undefined;

export function DraftsChatDetail({
  row,
  draft,
  account,
  sourceChip,
  onBack,
  onCopy,
}: {
  readonly row: ChatDraftRow;
  readonly draft: DraftState;
  readonly account: string | null;
  readonly sourceChip: string | null;
  readonly onBack: () => void;
  readonly onCopy: () => void;
}) {
  const [pickerStore] = useState(createComposerPickerStore);
  const owner = useHostDirectoryEntry(row.ownerHostId);
  const mayEdit = () =>
    account !== null &&
    (!draftsDialogUsesPool(row.id, row.ownerHostId) ||
      (canEditOrdinaryDraftThroughPool(owner?.version ?? null) &&
        !isPoolDraftEditRefused(row.id, row.ownerHostId)));
  const editable = useSyncExternalStore(
    subscribeDraftMirrorSessions,
    mayEdit,
    mayEdit,
  );
  useEffect(
    () =>
      editable ? beginDraftsDialogEditing(row.id, row.ownerHostId) : undefined,
    [editable, row.id, row.ownerHostId],
  );
  const content = draft.content;

  return (
    <>
      <DialogHeader className="flex-row items-center gap-2">
        <DialogTitle>
          <Button type="button" variant="link" size="sm" onClick={onBack}>
            <ArrowLeft aria-hidden />
            Drafts
          </Button>
        </DialogTitle>
        {sourceChip === null ? null : (
          <Badge variant="muted">{sourceChip}</Badge>
        )}
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border p-3">
        <ComposerPromptEditor
          key={draft.resetEpoch}
          ariaLabel="Draft"
          initialContent={content}
          initialSelection={draft.selection}
          pickerStore={pickerStore}
          placeholder=""
          editorClassName="min-h-[min(35dvh,15rem)] max-h-none"
          stabilizeImageAttachmentCaret={false}
          isActive
          disabled={!editable}
          slashProviderId={null}
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          onDocumentChange={(next, selection) => {
            const auth = useAuthStore.getState();
            if (
              !admitsLocalPlane(auth.status) ||
              auth.contextMetadata?.userId !== account
            )
              return;
            const state = useComposerDraftStore.getState();
            const current = state.drafts[row.chatId];
            if (
              editable &&
              current?.draftId === row.id &&
              current.ownerHostId === row.ownerHostId
            ) {
              state.setSnapshot(row.chatId, next, selection);
            }
          }}
          onSelectionChange={ignore}
          onSubmit={null}
          onPaste={ignore}
          onDragOver={ignore}
          onDrop={(event) => event.preventDefault()}
          onKeyDown={undefined}
          interceptKeyDown={null}
          onFocus={ignore}
          onBlur={ignore}
          onEditorReady={null}
        />
      </div>
      <div className="flex justify-end">
        <Button type="button" variant="outline" onClick={onCopy}>
          <Copy aria-hidden />
          Copy
        </Button>
      </div>
    </>
  );
}
