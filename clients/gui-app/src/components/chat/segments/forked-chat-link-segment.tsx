import type { MouseEvent } from "react";
import { GitBranch } from "lucide-react";
import { v4 as uuidv4 } from "uuid";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { onMiddleClick } from "@/lib/dom/on-middle-click";
interface ForkedChatLinkSegmentProps {
  readonly viewTabId: string;
  readonly sourceChatId: string;
  readonly sourceChatTitle: string;
  readonly sourceHostId: string;
}

export function ForkedChatLinkSegment(props: ForkedChatLinkSegmentProps) {
  const { viewTabId, sourceChatId, sourceChatTitle, sourceHostId } = props;
  const { openTile } = useEpicTileNavigation();

  const openSourceConversation = (
    event: MouseEvent<HTMLButtonElement>,
  ): void => {
    openTile(
      {
        node: {
          id: sourceChatId,
          instanceId: uuidv4(),
          type: "chat",
          name: sourceChatTitle,
          hostId: sourceHostId,
        },
        // A fork can keep its source's id, so a row of that id may be the fork.
        chatOwnerUserId: null,
        target: { tabId: viewTabId },
        gesture: "explicit",
        modifiers: modifiersFromMouseEvent(event),
        placement: null,
        dedupe: true,
        source: "direct_ui",
      },
      "user",
    );
  };

  return (
    <div
      data-testid="forked-chat-link"
      className="flex w-full items-center gap-3 py-4 text-ui-sm text-muted-foreground"
    >
      <div className="h-px min-w-0 flex-1 bg-border" aria-hidden />
      <TooltipWrapper
        label={sourceChatTitle}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <button
          type="button"
          data-find-include="true"
          className="inline-flex min-w-0 items-center gap-1.5 text-primary underline underline-offset-4 transition-colors hover:text-primary/80 focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none"
          aria-label={`Open source conversation ${sourceChatTitle}`}
          onClick={openSourceConversation}
          onAuxClick={onMiddleClick(openSourceConversation)}
        >
          <GitBranch
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span className="truncate">Forked from conversation</span>
        </button>
      </TooltipWrapper>
      <div className="h-px min-w-0 flex-1 bg-border" aria-hidden />
    </div>
  );
}
