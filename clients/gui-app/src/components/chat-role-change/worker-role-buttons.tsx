import { useState, type ReactNode } from "react";
import { Bot } from "lucide-react";
import { MakeRoleDialog } from "@/components/chat-role-change/make-role-dialog";
import { useWorkerRoleChanges } from "@/components/chat-role-change/use-worker-role-changes";
import { chatRow } from "@/components/task-bots/chat-rows";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { Button } from "@/components/ui/button";
import { useEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";

/**
 * Make thread… and Make bot… at the left of the row under a worker's notice.
 * Nothing for another person's worker, or where its computer cannot do it.
 */
export function WorkerRoleButtons(props: {
  readonly chatId: string;
}): ReactNode {
  return useMaybeOpenEpicHandle() === null ? null : (
    <InTask chatId={props.chatId} />
  );
}

function InTask(props: { readonly chatId: string }): ReactNode {
  const { chatId } = props;
  const changes = useWorkerRoleChanges(chatId);
  // An open question goes with the buttons, and does not come back by itself.
  return changes.bot ? (
    <Buttons chatId={chatId} toThread={changes.thread} />
  ) : null;
}

function Buttons(props: {
  readonly chatId: string;
  readonly toThread: boolean;
}): ReactNode {
  const { chatId, toThread } = props;
  const epicId = useEpicStore((state) => state.epicId);
  const title = useEpicStore((state) =>
    displayTitle(chatRow(state.chats.byId, chatId)?.title ?? "", "agent"),
  );
  const [making, setMaking] = useState<"thread" | "bot" | null>(null);
  return (
    <>
      {toThread ? (
        <Button
          type="button"
          variant="outline"
          size="xs"
          onClick={() => {
            setMaking("thread");
          }}
        >
          <ThreadMark className="size-3" />
          Make thread…
        </Button>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="xs"
        className="mr-auto"
        onClick={() => {
          setMaking("bot");
        }}
      >
        <Bot aria-hidden className="text-muted-foreground" />
        Make bot…
      </Button>
      {making === null ? null : (
        <MakeRoleDialog
          epicId={epicId}
          chatId={chatId}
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
