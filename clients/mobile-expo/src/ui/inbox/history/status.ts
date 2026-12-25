import {
  attentionTone,
  terminalFailureTone,
} from "@/components/notifications/notification-indicator-tones";
import { useAppLocalNotificationsStore } from "@/stores/notifications/app-local-notifications-store";
import { selectNotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { taskActivity, watchActivity } from "../../../live/directory/activity";
import {
  watchMarks,
  type MarksWatch,
} from "../../../live/directory/notifications/marks";
import { createPlane, type Readable } from "../../../live/directory/plane";
import type { Remote } from "../../../live/directory/rpc";

/** What is true of a task now, the most pressing first. */
export type TaskStatus =
  | "failed"
  | "needsYou"
  | "working"
  | "background"
  | "unread"
  | null;

function statusOf(taskId: string, marks: MarksWatch): TaskStatus {
  const state = selectNotificationIndicatorState(
    useAppLocalNotificationsStore.getState(),
    { epicId: taskId },
    null,
    marks.read(),
  );
  const tone = attentionTone(state);
  if (tone) return tone.testId === "failure" ? "failed" : "needsYou";
  const activity = taskActivity(taskId);
  if (activity.turn.size) return "working";
  if (activity.working.size) return "background";
  if (state.unreadDone) return "unread";
  return terminalFailureTone(state, "gui") ? "failed" : null;
}

/** One task's status, read while something shows it. */
export function taskStatus(
  remote: Remote | null,
  taskId: string,
): Readable<TaskStatus> {
  return createPlane<TaskStatus>(null, (plane) => {
    if (!remote) return () => undefined;
    let marks: MarksWatch | null = null;
    // Watching can report a change before it returns.
    const update = () => {
      if (marks) plane.set(statusOf(taskId, marks));
    };
    marks = watchMarks(taskId, update);
    const stops = [
      marks.stop,
      watchActivity(remote, update),
      useAppLocalNotificationsStore.subscribe(update),
    ];
    update();
    return () => stops.forEach((stop) => stop());
  });
}
