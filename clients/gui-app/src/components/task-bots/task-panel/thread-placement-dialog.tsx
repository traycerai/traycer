import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useThreadPlacement,
  useThreadPlacementSupported,
} from "@/hooks/epic/use-epic-chat-mutations";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

function placementSource(
  chats: Readonly<Record<string, ChatProjection>>,
  chatId: string,
) {
  const chat = Object.hasOwn(chats, chatId) ? chats[chatId] : null;
  return chat?.chatKind === "thread" ? chat : null;
}

export function ThreadPlacementDialog({
  epicId,
  chatId,
  title,
  close,
}: {
  readonly epicId: string;
  readonly chatId: string;
  readonly title: string;
  readonly close: () => void;
}) {
  const chats = useEpicStore((state) => state.chats.byId);
  const source = placementSource(chats, chatId);
  const mutation = useThreadPlacement();
  const supported = useThreadPlacementSupported(source?.hostId ?? null);
  if (!supported || !source) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Make “{title}” a bot?</DialogTitle>
          <DialogDescription>
            This thread will become an independent bot. Its nested threads will
            stay with it. You can’t turn it back into a thread.
          </DialogDescription>
        </DialogHeader>
        {mutation.isPending ? (
          <p role="status">Waiting for active turns to finish…</p>
        ) : null}
        {mutation.data?.updated === false && (
          <p role="alert">This thread could not become a bot.</p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close}>
            {mutation.isPending ? "Close" : "Cancel"}
          </Button>
          <Button
            disabled={mutation.isPending}
            onClick={() =>
              mutation.mutate(
                {
                  hostId: source.hostId,
                  epicId,
                  chatId,
                  threadAction: "promote",
                  newParentId: null,
                },
                {
                  onSuccess: (result) => {
                    if (result.updated) close();
                  },
                },
              )
            }
          >
            {mutation.isPending ? (
              <AgentSpinningDots
                className={undefined}
                testId={undefined}
                variant={undefined}
              />
            ) : null}
            Make bot
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
