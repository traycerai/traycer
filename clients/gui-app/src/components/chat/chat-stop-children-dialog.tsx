import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

/**
 * Shown when the owner stops a chat that has active sub-agents it spawned.
 * Lets them either stop just this agent's turn or cascade the stop to the
 * whole delegated subtree. Only raised when at least one descendant is
 * actively working - a leaf chat stops with no prompt.
 */
export function StopChildrenDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly agents: ReadonlyArray<AgentRow>;
  readonly onStopAll: () => void;
  readonly onStopOnlyThis: () => void;
}) {
  const noun = chatNoun(useTileChatTitleKind());
  const count = props.agents.length;
  const plural = count === 1 ? "" : "s";
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        className="flex w-full min-w-0 flex-col overflow-hidden"
        style={{ maxWidth: "min(92vw, 34rem)" }}
        showCloseButton={false}
        data-testid="stop-children-dialog"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle>
            Also stop {count} sub-agent{plural}?
          </DialogTitle>
          <DialogDescription>
            This {noun} has {count} active sub-agent{plural} it started. Stop
            just this {noun}, or stop it and everything it delegated to?
          </DialogDescription>
        </DialogHeader>

        <ul
          data-native-scrollbar="true"
          className="m-0 flex max-h-[min(40vh,16rem)] min-h-0 list-none flex-col gap-0.5 overflow-y-auto px-6 py-2"
        >
          {props.agents.map((agent) => (
            <li
              key={agent.id}
              className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm"
            >
              <span className="block min-w-0 flex-1 truncate text-foreground/85">
                {agent.title}
              </span>
            </li>
          ))}
        </ul>

        <DialogFooter className="mt-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => props.onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={props.onStopOnlyThis}
            data-testid="stop-children-only-this"
          >
            Only this {noun}
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={props.onStopAll}
            data-testid="stop-children-stop-all"
          >
            Stop all
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
