import { use, useState, type ReactNode } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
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
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  if (target === null) return null;
  const label =
    widget === null ? "Ask for changes" : `Ask for changes to ${widget.title}`;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={label}
        side="top"
        align={undefined}
        sideOffset={undefined}
      >
        <PopoverTrigger asChild>
          <Button
            type="button"
            size={widget === null ? "sm" : "icon-sm"}
            variant={widget === null ? "outline" : "ghost"}
            aria-label={label}
          >
            <MessageSquarePlus />
            {widget === null ? "Ask for changes" : null}
          </Button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent align="end" aria-label={label} className="max-w-[90vw]">
        <p className="truncate text-ui-sm font-medium">
          {widget?.title ?? "Dashboard"}
        </p>
        <Textarea
          aria-label="Requested changes"
          value={note}
          onChange={(e) => setNote(e.target.value)}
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
          note={note}
          onPick={() => {
            setOpen(false);
            setNote("");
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
