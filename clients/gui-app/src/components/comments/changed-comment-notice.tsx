import type { ReactNode } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { CommentContent } from "./comment-content-renderer";

/** What became of a comment that is being edited, and the text that is at stake. */
export function ChangedCommentNotice(props: {
  readonly text: string;
  readonly content: JsonContent;
  readonly actions: ReactNode;
}) {
  return (
    <div
      data-slot="changed-comment-notice"
      className="flex flex-col gap-1.5 rounded-md border border-warning/30 bg-warning/10 px-3 py-2"
    >
      <p role="alert" className="text-ui-xs text-warning-foreground">
        {props.text}
      </p>
      <CommentContent
        content={props.content}
        className="max-h-[calc(var(--spacing-safe-dvh)*0.3)] overflow-y-auto wrap-anywhere"
      />
      {props.actions}
    </div>
  );
}
