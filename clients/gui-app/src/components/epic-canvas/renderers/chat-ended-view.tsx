import { useCallback, useEffect, useRef, type ReactNode } from "react";
import { closeHostList } from "@/components/composer/use-sandbox-staging";
import {
  COMPOSER_COLUMN_CLASS,
  composerFrame,
} from "@/components/chat/composer/composer-frame";
import {
  NewConversationModalBody,
  type NewBotSent,
} from "@/components/epic-canvas/sidebar/new-conversation-modal";
import {
  usePaneFocused,
  usePaneVisible,
} from "@/components/epic-tabs/pane-visibility-context";
import { OpeningSendReceipt } from "@/components/sandboxes/stopped-sandbox-send-receipts";
import { useAskedModelPicker } from "@/hooks/epic/use-asked-model-picker";
import { useNewBotHandoffPending } from "@/hooks/sandboxes/use-new-bot-handoff-pending";
import { KEYBOARD_FOCUS_OWNER_PROPS } from "@/hooks/ui/use-keyboard-focus-layout";
import { KeyboardOwnerContext } from "@/hooks/use-primary-action-shortcut";
import { dropEmptyNewBotPick } from "@/lib/composer/new-bot-pick";
import { useReadingWidthStyle } from "@/lib/layout-overrides";
import { goOnAsNewChat } from "@/lib/sandboxes/opening-send-ending";
import { cn } from "@/lib/utils";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import { newConversationSurfaceKey } from "@/stores/host/surface-host-selection-store";
import {
  forgetOpeningModels,
  type EndedOpening,
} from "@/stores/sandboxes/opening-send-store";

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
  // Not mounted behind another tab, or beside one whose New bot dialog is open:
  // that dialog writes the same draft, which a mounted box does not follow. It
  // opens in the focused tab alone.
  const focused = usePaneFocused();
  const inDialog = useNewConversationModalOpenStore(
    (state) => state.request?.epicId === request.epicId,
  );
  const visible = usePaneVisible() && (focused || !inDialog);
  const ownsKeyboard = isActive && visible;
  const handingOff = useNewBotHandoffPending(request.epicId, viewTabId);
  const dismissPickerRef = useRef<(() => boolean) | null>(null);
  useHostListLeft(request.epicId, visible);
  useEmptyPickLeft(request.epicId, visible || handingOff);
  const modelsOpened = useCallback(() => forgetOpeningModels(chatId), [chatId]);
  useAskedModelPicker(
    newConversationSurfaceKey(request.epicId),
    visible ? request.modelPickerHarnessId : undefined,
    modelsOpened,
  );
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

/** As the dialog does when it closes, an empty box keeps no picked host once it leaves. */
function useEmptyPickLeft(epicId: string, shown: boolean): void {
  const mounted = useRef(false);
  useEffect(() => {
    if (!shown) return undefined;
    mounted.current = true;
    return () => {
      mounted.current = false;
      queueMicrotask(() => {
        if (!mounted.current) dropEmptyNewBotPick(epicId);
      });
    };
  }, [epicId, shown]);
}

/** A host list left open by a shortcut to another tab is closed on the way back. */
function useHostListLeft(epicId: string, visible: boolean): void {
  const wasVisible = useRef(visible);
  useEffect(() => {
    if (wasVisible.current && !visible)
      closeHostList(newConversationSurfaceKey(epicId));
    wasVisible.current = visible;
  }, [epicId, visible]);
}
