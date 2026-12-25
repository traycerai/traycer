import { grantedRole } from "@traycer/protocol/common/permission-role";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSampledNowWhen } from "@/lib/relative-time";
import { taskMoveRequestRefusalSentence } from "@/lib/task-move/task-move-overview";
import {
  buildTaskMoveMovingModel,
  taskMoveFreezes,
  taskMoveHiddenLine,
  taskMoveRequestLine,
} from "@/lib/task-move/task-move-progress";
import type { ComputerClient, Task } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { toast } from "../../shell/toast";
import { useTaskLive, type TaskLive } from "../live";
import { failureText } from "../writes";
import { changeMove, moveIn, useMove } from "./calls";
import { openMoveRequest } from "./MoveRequest";
import { Moving } from "./Moving";
import { followMove, useSurroundings } from "./progress";

type TaskRef = Pick<Task, "id" | "title">;

/** Shows a move that is already under way. A sheet that closes with it. */
function MovingTask({
  computer,
  task,
}: {
  computer: ComputerClient;
  task: TaskRef;
}) {
  const go = useNavigator();
  const { live } = useTaskLive(computer, task.id);
  const move = moveIn(useMove(computer, task.id, true).data);
  const surroundings = useSurroundings(computer, task.id, live, move);
  const over = move !== null && !taskMoveFreezes(move);
  useEffect(() => {
    if (over) go.back();
  }, [over, go]);
  if (move === null || surroundings === null || over) return null;
  return (
    <Moving
      computer={computer}
      task={task}
      move={move}
      surroundings={surroundings}
      hide={() => go.back()}
    />
  );
}

/**
 * One line over the task's lists while it moves, or while a request to take
 * it over waits for an answer. Nothing otherwise.
 */
export function MoveBar({
  computer,
  task,
  live,
}: {
  computer: ComputerClient;
  task: Task;
  live: TaskLive;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const [cancelling, setCancelling] = useState(false);
  const move = moveIn(
    useMove(computer, grantedRole(live.role) !== null ? task.id : null, false)
      .data,
  );
  const surroundings = useSurroundings(computer, task.id, live, move);
  const now = useSampledNowWhen(move?.state === "requested");
  const freezes = taskMoveFreezes(move);
  const moveId = move?.moveId ?? null;
  const { id, title } = task;
  useEffect(() => {
    if (freezes && moveId !== null)
      followMove(computer, { id, title }, moveId, go.openTask);
  }, [computer, id, title, moveId, freezes, go]);
  if (move === null || surroundings === null) return null;

  const request = taskMoveRequestLine(move, surroundings, now);
  if (!freezes && request === null) return null;

  async function cancel(request: { moveId: string; teamName: string }) {
    setCancelling(true);
    try {
      const answer = await changeMove(computer, {
        op: "cancel",
        body: { taskId: task.id, moveId: request.moveId },
      });
      if (answer.kind === "refused")
        toast({
          tone: "error",
          message: taskMoveRequestRefusalSentence(
            answer.code,
            request.teamName,
          ),
        });
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn't cancel. Try again."),
      });
    } finally {
      setCancelling(false);
    }
  }
  const action = freezes
    ? {
        label: "Show",
        run: () =>
          go.present({
            title: "Move",
            detents: "half",
            render: () => (
              <MovingTask computer={computer} task={{ id, title }} />
            ),
          }),
      }
    : request?.action === "open"
      ? {
          label: "Open request",
          run: () => openMoveRequest(go, computer, id, move.moveId),
        }
      : request?.action === "cancel"
        ? {
            label: "Cancel request",
            run: () => void cancel({ ...request, moveId: move.moveId }),
          }
        : null;
  return (
    <View style={[styles.bar, { backgroundColor: colors.fill }]}>
      <AppText
        kind="footnote"
        accessibilityLiveRegion="polite"
        style={styles.text}
      >
        {freezes
          ? taskMoveHiddenLine(buildTaskMoveMovingModel(move, surroundings))
          : request?.line}
      </AppText>
      {action !== null && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: cancelling }}
          disabled={cancelling}
          hitSlop={12}
          onPress={action.run}
        >
          <AppText kind="subhead" tone={cancelling ? "muted" : "accent"}>
            {action.label}
          </AppText>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  text: { flex: 1 },
});
