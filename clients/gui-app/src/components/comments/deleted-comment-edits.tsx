import { useContext, useState } from "react";
import { useStore } from "zustand";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { CommentThreadWire } from "@traycer/protocol/host/epic/unary-schemas";
import { CopyTextButton } from "@/components/copy-text-button";
import { Button } from "@/components/ui/button";
import { DELETED_WHILE_EDITING } from "@/lib/comments/newer-comment-text";
import { discardPendingThreadChange } from "@/lib/comments/pending-thread-changes";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { usePendingThreadChanges } from "@/stores/comments/pending-thread-change-store";
import { ChangedCommentNotice } from "./changed-comment-notice";
import {
  createThreadDraftStore,
  ThreadDraftContext,
  withoutEdit,
} from "./thread-drafts";

/**
 * What was typed in the edit box of a comment that is not there any more, or
 * was sent for it too late, for the person to copy. A thread goes with its last
 * comment, so its own card cannot show this.
 */
export function DeletedCommentEdits(props: {
  readonly epicId: string;
  readonly artifactId: string;
  readonly threads: readonly CommentThreadWire[];
}) {
  const [none] = useState(createThreadDraftStore);
  const store = useContext(ThreadDraftContext) ?? none;
  const drafts = useStore(store, ({ threads }) => threads);
  const changes = usePendingThreadChanges(props.epicId, props.artifactId);
  const listed = new Set(
    props.threads.flatMap(({ comments }) =>
      comments.map(({ commentId }) => commentId),
    ),
  );
  const texts = new Map<string, JsonContent>();
  for (const change of changes)
    if (change.kind === "edit" && change.status === "failed")
      texts.set(change.variables.commentId, change.variables.content);
  for (const draft of Object.values(drafts))
    for (const [commentId, { typed }] of draft?.edits ?? [])
      if (typed !== null) texts.set(commentId, typed.content);

  const discard = (commentId: string): void => {
    for (const change of changes)
      if (change.kind === "edit" && change.variables.commentId === commentId)
        discardPendingThreadChange(change);
    for (const [threadId, draft] of Object.entries(drafts))
      if (draft?.edits.has(commentId))
        store.getState().update(threadId, {
          ...draft,
          edits: withoutEdit(draft.edits, commentId),
        });
  };

  return [...texts].map(([commentId, content]) => {
    const text = extractPlainTextFromComposerJSONContent(content);
    return listed.has(commentId) || text === "" ? null : (
      <ChangedCommentNotice
        key={commentId}
        text={DELETED_WHILE_EDITING}
        content={content}
        actions={
          <div className="flex items-center justify-end gap-2">
            <CopyTextButton
              value={text}
              label="Copy text"
              ariaLabel="Copy text"
              disabled={false}
            />
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => discard(commentId)}
            >
              Discard
            </Button>
          </div>
        }
      />
    );
  });
}
