import type { ReactNode } from "react";
import { Factory } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * What "Start a factory" puts in the box: the skill that sets one up, and a
 * request the person can send as it is or add to.
 */
const START_A_FACTORY_TEXT =
  "/traycer-factory-setup Look at my work and tell me what you could take over.";

/**
 * Ideas above a new task's message box, offered while the box is empty and
 * free to edit. A press fills the box with the idea's words.
 *
 * Not offered, the row keeps its height and its buttons are invisible and
 * inert: the box below does not move, and the wallpaper's clearing stays
 * where the box is. A press on the empty row keeps focus where it is, so the
 * second click of a double click on an idea leaves the caret in the box.
 */
export function NewTaskIdeas(props: {
  /** Anything in the box, whitespace and line breaks included. */
  readonly boxHoldsAnything: boolean;
  /** A send in flight, or the draft is being sent from elsewhere. */
  readonly editorBusy: boolean;
  readonly onPick: (text: string) => void;
}): ReactNode {
  const offered = !props.boxHoldsAnything && !props.editorBusy;
  return (
    <div
      data-testid="new-task-ideas"
      data-offered={offered}
      role="presentation"
      className="flex flex-wrap gap-2"
      onMouseDown={
        offered
          ? undefined
          : (event) => {
              event.preventDefault();
            }
      }
    >
      <span
        inert={!offered}
        className={cn("contents", !offered && "invisible")}
      >
        <Button
          type="button"
          variant="outline"
          size="pill"
          onClick={() => {
            props.onPick(START_A_FACTORY_TEXT);
          }}
        >
          <Factory />
          Start a factory
        </Button>
      </span>
    </div>
  );
}
