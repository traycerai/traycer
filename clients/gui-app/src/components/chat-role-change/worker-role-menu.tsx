import { useState, type ReactNode } from "react";
import { Bot, Ellipsis } from "lucide-react";
import { MakeRoleDialog } from "@/components/chat-role-change/make-role-dialog";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useHasRoleChange } from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { displayTitle } from "@/lib/display-title";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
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
  const canChange = useHasRoleChange(chat.hostId);
  const powers = useChatRowPowers(chat.id, chat.hostId);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const hasThreadPlace = useEpicStore(
    (state) => workerThreadPlace(state, chat.id) !== null,
  );
  const [making, setMaking] = useState<"thread" | "bot" | null>(null);
  if (!canChange || powers !== "full" || !mayEdit || isAssistants) return null;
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
          {hasThreadPlace ? (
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
