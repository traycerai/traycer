import { getClientAppVersion } from "@/lib/app-version";
import { useState } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useLiveChatContinueHere } from "@/hooks/chats/use-chat-continue-here";

interface ChatMoveProps {
  readonly epicId: string;
  readonly chatId: string;
  readonly sourceHostId: string;
  readonly name: string;
}

export function LiveChatMove(
  props: ChatMoveProps & {
    readonly live: boolean;
    readonly visible: boolean;
    readonly canAct: boolean;
  },
) {
  if (
    !props.live ||
    !props.visible ||
    !props.canAct ||
    !getClientAppVersion()?.includes("-staging.")
  )
    return null;
  return <MoveAction key={props.chatId} {...props} />;
}

function MoveAction(props: ChatMoveProps) {
  const { targetHostId, targetLabel, continueHere, continuing } =
    useLiveChatContinueHere(props);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [submittedLabel, setSubmittedLabel] = useState("");
  if (continuing) {
    return (
      <div className="flex justify-end px-3 py-1">
        <Button size="sm" variant="outline" disabled aria-busy="true">
          <AgentSpinningDots
            className="shrink-0"
            testId="chat-move-spinner"
            variant={undefined}
            tone="muted"
          />
          {submittedLabel}
        </Button>
      </div>
    );
  }
  if (!targetHostId || !targetLabel) return null;
  const confirm = confirming === targetHostId;
  const label = confirm
    ? `Move to ${targetLabel}`
    : `Continue on ${targetLabel}`;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 px-3 py-1 text-xs text-muted-foreground">
      {confirm ? (
        <>
          <span>
            If the current computer doesn’t respond, only saved messages will
            move.
          </span>
          <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
            Cancel
          </Button>
        </>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          if (!confirm) {
            setConfirming(targetHostId);
            return;
          }
          setConfirming(null);
          setSubmittedLabel(label);
          continueHere();
        }}
      >
        {label}
      </Button>
    </div>
  );
}
