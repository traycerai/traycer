import type { ReactNode } from "react";
import type { RefusedChange } from "@traycer/protocol/host/epic/refused-changes";
import { Button } from "@/components/ui/button";
import { useEpicDismissRefusedChanges } from "@/hooks/epic/use-epic-dismiss-refused-changes-mutation";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useOpenEpicId } from "@/lib/epic-selectors";
import { describeRefusedChange } from "@/lib/refused-change-copy";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

const COPIED_RESET_MS = 1600;

function reportCopyError(): void {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
}

/**
 * One change that was refused after it had been accepted. The host keeps it
 * and lists it again until it is dismissed there, so the row holds nothing of
 * its own; it goes when the host's list no longer has it.
 */
export function EpicRefusedChangeRow(props: {
  readonly change: RefusedChange;
}): ReactNode {
  const { change } = props;
  const epicId = useOpenEpicId();
  const canDismiss = useHostSupportsMethod(
    useEpicSessionHostId(),
    "epic.refusedChanges.dismiss",
  );
  const dismiss = useEpicDismissRefusedChanges();
  return (
    <div
      className="flex w-full flex-col gap-1.5 rounded-md bg-foreground/5 px-3 py-2"
      data-testid={`epic-refused-change-${change.id}`}
    >
      <div className="flex min-w-0 items-baseline justify-between gap-2">
        <span className="min-w-0 text-ui-sm font-medium wrap-anywhere">
          {describeRefusedChange(change)}
        </span>
        <span className="shrink-0 text-ui-xs font-medium text-destructive">
          Not saved
        </span>
      </div>
      <p className="text-ui-xs leading-relaxed text-muted-foreground wrap-anywhere">
        This change was refused after you made it. Make it again if you still
        want it.
      </p>
      {change.commentText === null ? null : (
        <p
          className="max-h-40 overflow-y-auto text-ui-sm whitespace-pre-wrap select-text wrap-anywhere"
          data-testid="epic-refused-change-text"
        >
          {change.commentText}
        </p>
      )}
      {change.commentText === null && !canDismiss ? null : (
        <div className="flex justify-end gap-2">
          {change.commentText === null ? null : (
            <CopyCommentButton text={change.commentText} />
          )}
          {canDismiss ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={dismiss.isPending || dismiss.isSuccess}
              onClick={() => {
                dismiss.mutate({ epicId, ids: [change.id] });
              }}
              data-testid="epic-refused-change-dismiss"
            >
              Dismiss
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

function CopyCommentButton(props: { readonly text: string }): ReactNode {
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: reportCopyError,
  });
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => {
        copy(props.text);
      }}
      data-testid="epic-refused-change-copy"
    >
      {copied ? "Copied" : "Copy text"}
    </Button>
  );
}
