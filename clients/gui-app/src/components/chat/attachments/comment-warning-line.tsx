import type { ReactNode } from "react";

import { useCommentWarnings } from "@/components/chat/attachments/use-comment-warnings";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

/** Nothing while there is nothing to warn of. */
export function CommentWarningLine(props: {
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
}): ReactNode {
  const { stale, dropped } = useCommentWarnings(props.records);
  if (stale === null && dropped === null) return null;
  return (
    <span
      data-find-skip=""
      className={cn(
        "min-w-0 text-ui-xs wrap-anywhere",
        stale === null ? "text-foreground/75" : "text-warning-foreground",
      )}
    >
      {[stale, dropped].filter((part) => part !== null).join(" · ")}
    </span>
  );
}
