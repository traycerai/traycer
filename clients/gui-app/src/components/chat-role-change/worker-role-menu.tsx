import { useState, type ReactNode } from "react";
import { Bot, Ellipsis } from "lucide-react";
import { MakeRoleDialog } from "@/components/chat-role-change/make-role-dialog";
import { useWorkerRoleChanges } from "@/components/chat-role-change/use-worker-role-changes";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The "…" in the notice of a worker's chat, to make it a thread or a bot.
 * Nothing for another person's worker, or where its computer cannot do it.
 */
export function WorkerRoleMenu(props: { readonly chatId: string }): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : (
    <InTask chatId={props.chatId} />
  );
}

function InTask(props: { readonly chatId: string }): ReactNode {
  const chat = useEpicStore((state) => chatRow(state.chats.byId, props.chatId));
  return chat === null ||
    chat.chatKind !== "agent" ||
    !chat.ownedByViewer ||
    chat.pendingMove ? null : (
    <Menu chat={chat} />
  );
}

function Menu(props: { readonly chat: ChatProjection }): ReactNode {
  const { chat } = props;
  const epicId = useEpicStore((state) => state.epicId);
  const changes = useWorkerRoleChanges(chat.id);
  const [making, setMaking] = useState<"thread" | "bot" | null>(null);
  if (!changes.bot) return null;
  const title = displayTitle(chat.title, "agent");
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            aria-label={`Worker actions for ${title}`}
            data-testid="worker-role-menu"
          >
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {changes.thread ? (
            <DropdownMenuItem
              onSelect={() => {
                setMaking("thread");
              }}
            >
              <ThreadMark className="size-3.5" />
              Make thread…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            onSelect={() => {
              setMaking("bot");
            }}
          >
            <Bot aria-hidden className="size-3.5" />
            Make bot…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {making === null ? null : (
        <MakeRoleDialog
          epicId={epicId}
          chatId={chat.id}
          title={title}
          from="agent"
          to={making}
          close={() => {
            setMaking(null);
          }}
        />
      )}
    </>
  );
}
