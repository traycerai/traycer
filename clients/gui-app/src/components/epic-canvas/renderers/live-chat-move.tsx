import { useState } from "react";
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
  useOfflineMoveTargets,
  useLiveChatContinueHere,
} from "@/hooks/chats/use-chat-continue-here";

interface MoveProps {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly name: string;
  readonly onClose: () => void;
}

export function LiveChatMove(
  props: MoveProps & {
    readonly enabled: boolean;
    readonly targetHostId: string | null;
  },
) {
  if (!props.enabled || props.targetHostId === null) return null;
  return (
    <MoveDialog
      key={props.targetHostId}
      {...props}
      targetHostId={props.targetHostId}
    />
  );
}

export function OfflineChatMove(props: MoveProps) {
  const [targetHostId, setTargetHostId] = useState<string | null>(null);
  const { loading, targets } = useOfflineMoveTargets(props.sourceHostId);
  let description = "Choose a computer to continue this chat.";
  if (loading) description = "Looking for computers…";
  else if (!targets.length)
    description = "No other computers are available for this chat.";
  if (targetHostId !== null)
    return <MoveDialog {...props} offline targetHostId={targetHostId} />;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to another host</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50vh] flex-col gap-1 overflow-y-auto">
          {targets.map((target) => (
            <Button
              key={target.hostId}
              variant="outline"
              className="shrink-0 justify-start"
              onClick={() => setTargetHostId(target.hostId)}
            >
              <span className="truncate">{target.label}</span>
            </Button>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={props.onClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function MoveDialog(
  props: MoveProps & {
    readonly targetHostId: string;
    readonly offline?: boolean;
  },
) {
  const { targetHostId, targetLabel, continueHere, continuing } =
    useLiveChatContinueHere(props);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !continuing) props.onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Move to {targetLabel ?? "this computer"}?</DialogTitle>
          <DialogDescription>
            {targetHostId === null && !continuing
              ? "This chat can’t move to that computer right now."
              : "If the current computer doesn’t respond, only saved messages will move."}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={continuing}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          <Button
            disabled={targetHostId === null || continuing}
            aria-busy={continuing}
            onClick={continueHere}
          >
            {continuing ? (
              <AgentSpinningDots
                className="shrink-0"
                testId="chat-move-spinner"
                variant={undefined}
                tone={undefined}
              />
            ) : null}
            Move
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
