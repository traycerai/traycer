import { useRef, type ReactNode } from "react";
import {
  useChoosingAround,
  type ChoosingInWindow,
} from "@/components/chat-choices/use-choosing";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { pressToUndo } from "@/lib/chat-choices/chat-choices-store";
import { chosenWords, type ChosenWords } from "@/lib/chat-choices/choice-words";
import type { ChoosingMoment } from "@/lib/chat-choices/choosing-moment";

/**
 * What the heading of After says of the choosing: what the last press made, else
 * how chats are changed, or that they cannot be yet.
 */
export function ChoosingLine(props: {
  /** What stands there where nothing can be chosen before the end. */
  readonly whenDone: ReactNode;
  readonly hasFailed: boolean;
}): ReactNode {
  const choosing = useChoosingAround();
  const isPhone = useIsMobileViewport();
  const line = useRef<HTMLDivElement>(null);
  const { moment } = choosing;
  const made = lastMade(choosing);
  if (made === null) {
    if (moment === "nothing" || (props.hasFailed && moment !== "now"))
      return null;
    if (moment === "when-done") return props.whenDone;
  }
  // One element for all of them, so that a screen reader is told what is new.
  return (
    <div
      ref={line}
      role="status"
      tabIndex={-1}
      className="outline-none flex min-w-0 items-baseline gap-x-1 @max-2xl:flex-wrap"
    >
      {made === null ? (
        lineOf(moment, isPhone)
      ) : (
        <Made
          words={made}
          // The button goes, and would take the focus with it.
          onUndo={() => {
            line.current?.focus();
          }}
        />
      )}
    </div>
  );
}

function lineOf(moment: ChoosingMoment, isPhone: boolean): string {
  if (moment !== "now") return "You can change chats in a moment";
  return isPhone
    ? "Tap a chat to make it a bot, thread or worker"
    : "Press Change to… on a chat";
}

/** What the last press made, `null` too while no choice is drawn. */
function lastMade({ chats, task }: ChoosingInWindow): ChosenWords | null {
  const { last, newest } = task;
  return chats === null || last === null || newest?.kind !== "choices"
    ? null
    : chosenWords(last, chats);
}

/** Only the names in it are cut. With little room it takes more lines first. */
function Made(props: {
  readonly words: ChosenWords;
  readonly onUndo: () => void;
}): ReactNode {
  const { name, words, bot } = props.words;
  const { task, undo } = useChoosingAround();
  const isOpen = task.newest?.kind === "choices" && task.newest.open;
  return (
    <>
      <TruncatedTextWithTooltip text={name} className="truncate" />{" "}
      <span className="shrink-0">{words}</span>{" "}
      {bot === null ? null : (
        <TruncatedTextWithTooltip text={bot} className="truncate" />
      )}{" "}
      {isOpen ? (
        <Button
          type="button"
          variant="underlined"
          size="inline"
          className="ml-1"
          disabled={pressToUndo(task) === null}
          onClick={() => {
            props.onUndo();
            undo();
          }}
        >
          Undo
        </Button>
      ) : null}
    </>
  );
}
