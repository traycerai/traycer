import { use, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { SendToButton } from "@/components/task-bots/send-to-button";
import { useSendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import {
  appendBlocksToNewConversationDraft,
  appendBlocksToChatDraft,
  normalizedQuoteLines,
  quoteParagraphNode,
  buildQuoteBlockquote,
} from "@/components/chat/quote/append-quote-to-draft";
import { useRevealChatInTab } from "@/components/epic-canvas/renderers/use-reveal-chat-in-tab";
import { useNewConversationModalOpenStore } from "@/stores/epics/new-conversation-modal-open-store";
import {
  DashboardRequestContext,
  type DashboardRequestTarget,
} from "./dashboard-request-context";

interface WidgetPointer {
  readonly title: string;
  readonly widgetId: string;
}

export function DashboardRequest({
  widget,
}: {
  readonly widget: WidgetPointer | null;
}): ReactNode {
  const target = use(DashboardRequestContext);
  if (!target?.selecting) return null;
  const label =
    widget === null ? "Whole dashboard" : "Comment on " + widget.title;
  return (
    <Popover
      defaultOpen={widget === null ? target.asksWhole : false}
      onOpenChange={(next) => {
        if (!next) target.cancelSelection();
      }}
    >
      <PopoverTrigger asChild>
        {widget === null ? (
          <Button type="button" size="sm" variant="outline">
            {label}
          </Button>
        ) : (
          <button
            type="button"
            aria-label={label}
            className="absolute inset-0 z-10 cursor-crosshair rounded-lg ring-1 ring-primary/40 hover:bg-primary/5 hover:ring-2 hover:ring-primary focus-visible:ring-2 focus-visible:ring-primary data-[state=open]:ring-2 data-[state=open]:ring-primary"
          />
        )}
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={label}
        className="max-w-[90vw]"
        onInteractOutside={(event) => {
          // Let the tool's click exit selection once. Dismissing on focus
          // before activation would turn selection back on.
          if (
            event.target instanceof Node &&
            target.tool.current?.contains(event.target)
          ) {
            event.preventDefault();
          }
        }}
      >
        <p className="truncate text-ui-sm font-medium">
          {widget?.title ?? label}
        </p>
        <Textarea
          aria-label="Requested changes"
          value={target.note}
          onChange={(e) => target.onNoteChange(e.target.value)}
          placeholder={
            widget === null
              ? "Add a chart for reviews per day…"
              : "What should change here?"
          }
        />
        <p className="text-ui-xs text-muted-foreground">
          Review the request in chat before sending.
        </p>
        <DashboardRecipient
          target={target}
          widget={widget}
          note={target.note}
          onPick={() => {
            target.onNoteChange("");
            target.cancelSelection();
            target.onLeave?.();
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

function DashboardRecipient({
  target,
  widget,
  note,
  onPick,
}: {
  readonly target: DashboardRequestTarget;
  readonly widget: WidgetPointer | null;
  readonly note: string;
  readonly onPick: () => void;
}): ReactNode {
  const { epicId, viewTabId, windowDays } = target;
  const recipients = useSendToRecipients({
    epicId,
    viewTabId,
    sourceHostId: null,
  });
  const reveal = useRevealChatInTab({ epicId, viewTabId });
  const openNew = useNewConversationModalOpenStore((state) => state.open);
  const scope =
    widget === null
      ? "Task dashboard"
      : `Task dashboard · ${widget.title} (widget ID: ${widget.widgetId})`;
  // Keep the bot-supplied title inside the quotation and the person's request outside it.
  const blocks = [
    buildQuoteBlockquote({
      text: `${scope} · ${windowDays} days`,
      fenceLanguage: null,
    }),
    ...normalizedQuoteLines(note.trim()).map(quoteParagraphNode),
  ];
  return (
    <SendToButton
      epicId={epicId}
      {...recipients}
      verb="Send to"
      variant="outline"
      pending={false}
      disabled={false}
      menuContainer={null}
      onMenuOpenChange={null}
      onMenuClosed={null}
      onSend={(chatId) => {
        appendBlocksToChatDraft({ epicId, chatId }, blocks);
        onPick();
        reveal(chatId);
      }}
      onNewBot={() => {
        appendBlocksToNewConversationDraft(epicId, blocks);
        onPick();
        openNew({
          epicId,
          tabId: viewTabId,
          placement: null,
          parentId: null,
          hostId: null,
        });
      }}
    />
  );
}
