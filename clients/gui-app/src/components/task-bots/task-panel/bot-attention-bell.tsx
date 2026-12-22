import { use } from "react";
import { Bell } from "lucide-react";
import { PanelSectionFoldedContext } from "@/components/epic-canvas/sidebar/panel-section-folded";
import { needsYouWords } from "@/components/layout/tabs/side-strip/ping-words";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { AttentionContext, tones } from "./task-attention";

export function BotAttentionBell() {
  const { chats, counts, filter, setFilter } = use(AttentionContext);
  const folded = use(PanelSectionFoldedContext);
  const priority = tones.find((tone) => counts[tone] > 0);
  if (!priority) return null;
  const summary = tones
    .filter((tone) => counts[tone] > 0)
    .map((tone) =>
      tone === "needs-you"
        ? needsYouWords(counts[tone])
        : `${String(counts[tone])} ${tone}`,
    )
    .join(", ");
  const action = filter === null ? "Show pending chats" : "Clear status filter";
  return (
    <TooltipWrapper
      label={`${action} · ${summary}`}
      side="bottom"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        aria-label={`${action}, ${summary}`}
        aria-pressed={filter !== null}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-1 text-ui-xs font-medium tracking-normal normal-case tabular-nums hover:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-ring pointer-coarse:min-h-9",
          {
            "needs-you": "bg-warning/10 text-warning-foreground",
            failed: "bg-destructive/10 text-destructive",
            unread: "bg-info/10 text-info-foreground",
          }[priority],
          filter !== null && "ring-1 ring-inset ring-current",
        )}
        onClick={() => {
          if (folded)
            useLeftPanelStore.getState().togglePanelSectionCollapsed("bots");
          setFilter(filter === null ? "pending" : null);
        }}
      >
        <Bell aria-hidden className="size-3.5" />
        <span aria-live="polite" aria-atomic="true">
          {chats.size}
        </span>
      </button>
    </TooltipWrapper>
  );
}
