import { use, type ReactNode, type RefObject } from "react";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { answerForSelection } from "./question-quote";
import { clearBrowserSelection } from "./quote-snapshot-into-draft";
import { QuoteSelectionPopover } from "./quote-selection-popover";
import { QuoteSinkContext } from "./quote-sink-context";
import { useNativeQuoteRequest } from "./use-native-quote-request";
import { useQuoteSelection } from "./use-quote-selection";

/**
 * Select-to-quote over one region of a conversation (`containerRef`): the
 * floating Quote button above a selection inside it, and a native shell's
 * edit-menu "Quote" item for the same selection, the phone's path, where no
 * mouseup ever arms the button. Both put the quote where the surface's sink
 * (`QuoteSinkContext`) says, as a selection of the chat `chatId`.
 *
 * Nothing is offered while the setting is off, while the region is not
 * `active`, or under a surface with no sink: the hooks attach no listeners
 * then, so a disabled affordance costs nothing. The button is clipped to the
 * region, above the `bottomOverlayInsetPx` an overlay covers at its bottom.
 */
export function QuoteArea(props: {
  /** The task the chat is in, or `null` for a conversation in none. */
  readonly epicId: string | null;
  readonly chatId: string;
  readonly containerRef: RefObject<HTMLElement | null>;
  /** Whether the region is on screen and not under a system overlay. */
  readonly active: boolean;
  readonly bottomOverlayInsetPx: number;
  /** A provider question may temporarily stand in for the message box. */
  readonly chatLabel?: string;
  /** Called once a quote is placed in chat. */
  readonly onQuoted: () => void;
}): ReactNode {
  const {
    epicId,
    chatId,
    containerRef,
    active,
    bottomOverlayInsetPx,
    onQuoted,
  } = props;
  const quoteReplyEnabled = useSettingsStore(
    (state) => state.quoteReplyEnabled,
  );
  const readDestination = use(QuoteSinkContext);
  const enabled = quoteReplyEnabled && active && readDestination !== null;
  const quoteSelection = useQuoteSelection({ containerRef, enabled });
  useNativeQuoteRequest({
    containerRef,
    enabled,
    onQuote: (snapshot) => {
      const destination = readDestination?.();
      if (answerForSelection(snapshot.root)) {
        quoteSelection.showNative(snapshot);
        return;
      }
      if (!destination?.place({ epicId, chatId }, snapshot)) return;
      onQuoted();
      quoteSelection.dismiss();
    },
  });
  const { snapshot } = quoteSelection;
  if (!snapshot) return null;
  const destination = readDestination?.();
  const answer = answerForSelection(snapshot.root);
  if (!destination && !answer) return null;
  return (
    <QuoteSelectionPopover
      snapshot={snapshot}
      chatIcon={destination?.icon}
      chatLabel={
        destination?.label ??
        props.chatLabel ??
        (snapshot.root.closest("[data-question-quote]")
          ? "Quote in chat"
          : "Quote")
      }
      onQuote={
        destination
          ? (quote) => destination.place({ epicId, chatId }, quote)
          : null
      }
      onAnswer={
        answer
          ? (quote) => {
              // A busy, settled or recycled card can lose its editor after mouseup.
              const current = answerForSelection(quote.root);
              if (!current) return;
              clearBrowserSelection();
              current(quote);
            }
          : null
      }
      onDismiss={quoteSelection.dismiss}
      onQuoted={onQuoted}
      boundaryRef={containerRef}
      bottomOverlayInsetPx={bottomOverlayInsetPx}
    />
  );
}
