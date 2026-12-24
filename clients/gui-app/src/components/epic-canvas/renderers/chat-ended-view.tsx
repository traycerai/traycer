import { useCallback, useRef, type ReactNode } from "react";
import {
  COMPOSER_COLUMN_CLASS,
  composerFrame,
} from "@/components/chat/composer/composer-frame";
import {
  NewConversationModalBody,
  type NewBotSent,
} from "@/components/epic-canvas/sidebar/new-conversation-modal";
import { usePaneVisible } from "@/components/epic-tabs/pane-visibility-context";
import { OpeningSendReceipt } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import { useNewBotHandoffPending } from "@/hooks/sandboxes/use-new-bot-handoff-pending";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { KeyboardOwnerContext } from "@/hooks/use-primary-action-shortcut";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { goOnAsNewChat } from "@/lib/sandboxes/opening-send-ending";
import { cn } from "@/lib/utils";
import type { EndedOpening } from "@/stores/sandboxes/opening-send-store";

/**
 * A chat whose start ended before a computer took its message: nothing in the
 * transcript, and the message back in the box, which is the task's New bot box
 * standing where the chat's was.
 */
export function ChatEndedView(props: {
  readonly chatId: string;
  readonly sendId: string;
  readonly ended: EndedOpening;
  readonly viewTabId: string;
  readonly isActive: boolean;
}): ReactNode {
  const { chatId, sendId, ended, viewTabId, isActive } = props;
  const { request, mount } = ended;
  const readingWidth = useReadingWidthStyle();
  const frame = composerFrame(false, "normal", null);
  // Not mounted behind another tab: that tab's New bot dialog writes the same
  // draft, which a mounted box does not follow.
  const visible = usePaneVisible();
  const ownsKeyboard = isActive && visible;
  const handingOff = useNewBotHandoffPending(request.epicId, viewTabId);
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  const onSubmitted = useCallback(
    (sent: NewBotSent) => goOnAsNewChat(chatId, sent),
    [chatId],
  );
  return (
    <div
      className="relative flex h-full min-h-0 flex-col justify-end contain-layout"
      data-testid="chat-ended-view"
    >
      {/* A box taller than the tile loses its top, never its Send row. */}
      <div className="flex max-h-full shrink-0 flex-col justify-end overflow-hidden [scrollbar-gutter:stable]">
        <div
          {...KEYBOARD_FOCUS_OWNER_PROPS}
          className={cn("shrink-0", frame.gutter)}
        >
          <div
            className={cn(
              COMPOSER_COLUMN_CLASS,
              readingWidth.className,
              frame.block,
              "flex flex-col gap-3",
            )}
            style={{ maxWidth: readingWidth.maxWidth }}
          >
            <OpeningSendReceipt sendId={sendId} tabId={viewTabId} />
            {visible || handingOff ? (
              <KeyboardOwnerContext value={ownsKeyboard}>
                <NewConversationModalBody
                  key={mount}
                  epicId={request.epicId}
                  tabId={viewTabId}
                  placement={request.placement}
                  parentId={request.parentId}
                  hostId={request.hostId}
                  modelPickerHarnessId={request.modelPickerHarnessId}
                  dismissPickerRef={dismissPickerRef}
                  inTile
                  onSubmitted={onSubmitted}
                />
              </KeyboardOwnerContext>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
