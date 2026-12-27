import { use, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import {
  TriggerProposalContext,
  useTriggerBot,
} from "@/components/chat/segments/trigger-proposal-context";
import { COURIER_BOT_BUBBLE } from "@/components/courier/courier-cards";
import type { HandedOver } from "@/components/courier/courier-connector-lines";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { TaskChatMark } from "@/components/task-bots/task-chat-mark-icon";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { useBindingsReadAfterLine } from "@/hooks/bot-triggers/use-bot-connector-bindings";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import { cn } from "@/lib/utils";

const CARD = cn(
  "flex w-full max-w-xl min-w-0 items-center gap-3 text-left text-ui-sm",
  COURIER_BOT_BUBBLE,
);

/**
 * The bot gave its incidents to a worker or a thread: that chat's name and
 * what it gets now. A press opens the chat, where there is one to open.
 */
export function CourierHandedCard(props: {
  readonly handed: HandedOver;
  readonly findUnitId: string;
}): ReactNode {
  const { chatId, name, gets } = props.handed;
  const taskId = use(TriggerProposalContext)?.bot.taskId ?? null;
  const mobileTarget = use(MobileTileOpenTargetContext);
  useBindingsReadAfterLine(useTriggerBot(), props.findUnitId);
  // A chat with no settled role is one `openTaskChat` doesn't open.
  const opens = useMaybeEpicStore(
    (state) => taskChatRole(state, chatId) !== null,
    false,
  );
  const content = (
    <>
      <TaskChatMark
        chat={{ chatId, ownerUserId: null, hostId: null }}
        className="size-4"
        fallback={<WorkerMark className="size-4" />}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span
          data-chat-find-unit={props.findUnitId}
          className="font-medium wrap-anywhere"
        >
          {name}
        </span>
        <Received gets={gets} />
      </span>
    </>
  );
  if (taskId === null || !opens) return <div className={CARD}>{content}</div>;
  return (
    <button
      type="button"
      data-find-include="true"
      onClick={() => openTaskChat(taskId, chatId, mobileTarget)}
      className={cn(
        CARD,
        "transition-colors outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 active:press-scrim",
      )}
    >
      {content}
      <ChevronRight
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
    </button>
  );
}

function Received({ gets }: Pick<HandedOver, "gets">): ReactNode {
  return (
    <span
      data-find-skip=""
      className="min-w-0 text-ui-xs whitespace-pre-line text-muted-foreground wrap-anywhere"
    >
      {receivedText(gets)}
    </span>
  );
}

/** Several triggers stand one below the other. */
function receivedText(gets: HandedOver["gets"]): string {
  if (gets === "all") return "Now receives every incident";
  if (gets.length === 1) return `Now receives: ${gets[0]}`;
  return ["Now receives:", ...gets].join("\n");
}
