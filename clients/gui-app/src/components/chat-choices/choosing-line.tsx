import type { ReactNode } from "react";
import {
  useChoosingAround,
  type ChoosingInWindow,
} from "@/components/chat-choices/use-choosing";
import { TruncatedTextWithTooltip } from "@/components/settings/truncated-text-with-tooltip";
import { Button } from "@/components/ui/button";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { isRefused, pressToUndo } from "@/lib/chat-choices/chat-choices-store";
import { choicesOf } from "@/lib/chat-choices/chat-places";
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
      role="status"
      className="flex min-w-0 items-baseline gap-x-1 @max-2xl:flex-wrap"
    >
      {made === null ? lineOf(moment, isPhone) : <Made words={made} />}
    </div>
  );
}

function lineOf(moment: ChoosingMoment, isPhone: boolean): string {
  if (moment !== "now") return "You can change chats in a moment";
  return isPhone
    ? "Tap a chat to make it a bot, thread or worker"
    : "Press Change to… on a chat";
}

/**
 * What the last press made, `null` too while no choice is drawn, or when the
 * computer refused it since.
 */
function lastMade({ chats, task }: ChoosingInWindow): ChosenWords | null {
  const { last, newest } = task;
  if (chats === null || last === null || newest?.kind !== "choices")
    return null;
  const made = choicesOf(last.made);
  const wasRefused = last.chatIds.some((chatId) => {
    const place = made.get(chatId);
    return place !== undefined && isRefused(task, chatId, place);
  });
  return wasRefused ? null : chosenWords(last, chats);
}

/** Only the names in it are cut. With little room it takes more lines first. */
function Made(props: { readonly words: ChosenWords }): ReactNode {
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
          onClick={undo}
        >
          Undo
        </Button>
      ) : null}
    </>
  );
}
