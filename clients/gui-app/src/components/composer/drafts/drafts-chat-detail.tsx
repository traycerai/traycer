import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { ArrowLeft, Copy } from "lucide-react";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { canEditOrdinaryDraftThroughPool } from "@/lib/drafts/draft-capability";
import {
  savePoolDraftEdit,
  usePoolDraftEdit,
  type PoolDraftOpen,
} from "@/lib/drafts/pool-drafts";

const ignore = (): void => undefined;

export function DraftsChatDetail({
  opened,
  sourceChip,
  onBack,
  onCopy,
}: {
  readonly opened: Extract<PoolDraftOpen, { kind: "ordinary" }>;
  readonly sourceChip: string | null;
  readonly onBack: () => void;
  readonly onCopy: (content: JsonContent) => void;
}) {
  const [pickerStore] = useState(createComposerPickerStore);
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const identity = opened.row.identity;
  const owner = useHostDirectoryEntry(identity.ownerHostId);
  const pending = usePoolDraftEdit(identity);
  const canEdit =
    canEditOrdinaryDraftThroughPool(owner?.version ?? null) &&
    pending?.refusedForVersion !== true &&
    pending?.deleted !== true &&
    pending?.scopeReplaced !== true;
  const content = pending?.content ?? opened.content;
  const selection = pending === null ? opened.selection : pending.selection;
  const appliedRevision = useRef<number | null>(null);
  const syncDraft = useCallback(() => {
    const editor = editorRef.current;
    if (
      pending === null ||
      appliedRevision.current === pending.revision ||
      editor?.isReady() !== true
    )
      return;
    appliedRevision.current = pending.revision;
    // A kept ACK can replace the submitted text. Ordinary typing already
    // changed this editor, so leave its live selection alone in that case.
    if (JSON.stringify(editor.getJSON()) !== JSON.stringify(content))
      editor.syncContent(content, selection);
  }, [content, pending, selection]);
  useLayoutEffect(syncDraft, [syncDraft]);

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
          ref={editorRef}
          ariaLabel="Draft"
          initialContent={content}
          initialSelection={selection}
          pickerStore={pickerStore}
          placeholder=""
          editorClassName="min-h-[min(35dvh,15rem)] max-h-none"
          stabilizeImageAttachmentCaret={false}
          isActive
          disabled={!canEdit}
          slashProviderId={null}
          hasPastedImageBytes={null}
          ingestPastedComposerImages={null}
          onDocumentChange={(next, selection) => {
            if (canEdit)
              savePoolDraftEdit(
                identity,
                next,
                selection,
                opened.row.row.lastTouchedAt,
              );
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
          onEditorReady={syncDraft}
        />
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            const editor = editorRef.current;
            onCopy(editor?.isReady() === true ? editor.getJSON() : content);
          }}
        >
          <Copy aria-hidden />
          Copy
        </Button>
      </div>
    </>
  );
}
