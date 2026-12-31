import { BotMessageSquare } from "lucide-react";
import type { ChatDockLineSection } from "@/components/chat/chat-dock-compact-context";
import { ChatDockChipIcon } from "@/components/chat/chat-dock-compact-strip";
import type { CourierWorkerLists } from "@/components/courier/courier-worker-lists";
import { FAILURE_TONE } from "@/components/notifications/notification-indicator-tones";
import { cn } from "@/lib/utils";
import {
  setWorkerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";

/** The id of the box around a worker list's segment, for the list's focus return. */
export function workerSegmentId(listId: string, list: WorkerList): string {
  return `${listId}-${list}`;
}

/**
 * A bot's or thread's worker lists as sections of the dock's line, in the
 * pill's order (working, then failed): each present only while it has
 * workers, each opening its list where the dock opens lists and closing
 * whichever list was open.
 */
export function courierWorkerSections(input: {
  readonly epicId: string;
  /** The bot's or thread's own chat, whose lists these are. */
  readonly chatId: string;
  readonly workers: CourierWorkerLists;
  /** The list open below the line, or `null`. */
  readonly shownList: WorkerList | null;
  /** The open list's DOM id. */
  readonly listId: string;
}): ReadonlyArray<ChatDockLineSection> {
  const { epicId, chatId, workers, shownList, listId } = input;
  const toggle = (list: WorkerList): void => {
    setWorkerListOpen(epicId, chatId, shownList === list ? null : list);
  };
  const sections: ChatDockLineSection[] = [];
  const working = workers.working.length;
  if (working > 0) {
    // The icon moves only while a worker is in a turn.
    const inTurn = workers.working.some(
      (worker) => worker.activity === "working",
    );
    sections.push({
      key: "working",
      testId: "courier-workers-chip",
      segmentId: workerSegmentId(listId, "working"),
      icon: <ChatDockChipIcon icon={BotMessageSquare} working={inTurn} />,
      name: "Workers",
      text: `${working}`,
      words: null,
      caption: null,
      tone: "default",
      working: inTurn,
      lineDeltas: null,
      awake: false,
      label: `Workers, ${working} working`,
      detail: `${working} working`,
      open: shownList === "working",
      controls: shownList === "working" ? listId : null,
      pulseToken: null,
      toggle: () => {
        toggle("working");
      },
      beside: null,
    });
  }
  const failed = workers.failed.length;
  if (failed > 0) {
    sections.push({
      key: "failed",
      testId: "courier-failed-workers-chip",
      segmentId: workerSegmentId(listId, "failed"),
      icon: (
        <FAILURE_TONE.Icon
          className={cn("size-3.5 shrink-0", FAILURE_TONE.className)}
          aria-hidden
        />
      ),
      name: "Failed",
      text: `${failed}`,
      words: null,
      caption: null,
      tone: "failure",
      working: false,
      lineDeltas: null,
      awake: false,
      label: `${failed} failed`,
      detail: `${failed} failed`,
      open: shownList === "failed",
      controls: shownList === "failed" ? listId : null,
      pulseToken: null,
      toggle: () => {
        toggle("failed");
      },
      beside: null,
    });
  }
  return sections;
}
