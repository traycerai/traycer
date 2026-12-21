import type { ReactNode } from "react";
import { CHAT_TRANSCRIPT_COLUMN_CLASS } from "@/components/chat/chat-transcript-column";
import { Button } from "@/components/ui/button";
import { useRestedTaskMessageLine } from "@/hooks/sandboxes/use-rested-task-message-line";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { cn } from "@/lib/utils";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { useStoppedSandboxSendReceiptStore } from "@/stores/sandboxes/stopped-sandbox-send-receipt-store";

export function RestedTaskMessageLine(props: {
  readonly epicId: string;
  readonly tabId: string;
}): ReactNode {
  const { epicId, tabId } = props;
  const readingWidth = useReadingWidthStyle();
  const line = useRestedTaskMessageLine(epicId);
  // A person's Stop or Cancel has its own line for the same message.
  const toldByGesture = useStoppedSandboxSendReceiptStore((state) =>
    Object.values(state.receipts).some(
      (receipt) =>
        receipt.epicId === epicId &&
        receipt.returned.kind === "task" &&
        (receipt.kind === "stopped" || receipt.kind === "cancelled"),
    ),
  );
  if (line === null || toldByGesture) return null;
  return (
    <div
      className={cn(
        CHAT_TRANSCRIPT_COLUMN_CLASS,
        "flex items-center gap-3 py-3 text-ui-xs text-muted-foreground",
        readingWidth.className,
      )}
      style={{ maxWidth: readingWidth.maxWidth }}
      data-testid="rested-task-message-line"
    >
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-2 wrap-anywhere">
        <span className="text-foreground/85">{line}</span>
        <Button
          type="button"
          variant="link"
          size="inline-xs"
          onClick={() => {
            useNewConversationModalOpenStore.getState().open({
              epicId,
              tabId,
              placement: null,
              parentId: null,
              // Unnamed: a named host stages nothing.
              hostId: null,
            });
          }}
        >
          Add bot
        </Button>
      </div>
      <span aria-hidden className="h-px min-w-0 flex-1 bg-border/60" />
    </div>
  );
}
