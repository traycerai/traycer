import type { TaskMove } from "@traycer/protocol/host/epic/task-move-cloud";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { taskMoveRefusalSentence } from "@/lib/task-move/task-move-overview";
import {
  buildTaskMoveMovingModel,
  taskMoveFreezes,
  taskMoveSlowLines,
  type TaskMoveSurroundings,
} from "@/lib/task-move/task-move-progress";
import type { ComputerClient, Task } from "../../../client";
import { useAppearance } from "../../appearance";
import { AppText, PrimaryButton } from "../../shell/controls";
import { useNavigator } from "../../shell/navigator";
import { Group, Row } from "../../shell/rows";
import { toast } from "../../shell/toast";
import { Face } from "../Face";
import { failureText, stopChat } from "../writes";
import { changeMove } from "./calls";
import { MovePage, Note } from "./parts";
import { followMove, useSlowSteps } from "./progress";

type TaskRef = Pick<Task, "id" | "title">;

/** Follows a move that has started and lets it be cancelled while it can be. */
export function Moving({
  computer,
  task,
  move,
  surroundings,
  hide,
}: {
  computer: ComputerClient;
  task: TaskRef;
  move: TaskMove;
  surroundings: TaskMoveSurroundings;
  hide: () => void;
}) {
  const go = useNavigator();
  const { colors } = useAppearance();
  const [cancelling, setCancelling] = useState(false);
  const [stopping, setStopping] = useState<string | null>(null);
  const slow = useSlowSteps(move);
  const model = buildTaskMoveMovingModel(move, surroundings);
  const freezes = taskMoveFreezes(move);
  const { moveId } = move;
  const { id, title } = task;
  useEffect(() => {
    if (freezes) followMove(computer, { id, title }, moveId, go.openTask);
  }, [computer, id, title, moveId, freezes, go]);

  async function cancel() {
    setCancelling(true);
    try {
      const answer = await changeMove(computer, {
        op: "cancel",
        body: { taskId: task.id, moveId },
      });
      if (answer.kind === "refused")
        toast({
          tone: "error",
          message: taskMoveRefusalSentence(answer.code, surroundings.toName),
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
  async function stop(chatId: string) {
    const hostId = surroundings.agentHosts.get(chatId);
    if (hostId === undefined) return;
    setStopping(chatId);
    try {
      await stopChat(computer, { taskId: task.id, chatId, hostId }, false);
    } catch (error) {
      toast({
        tone: "error",
        message: failureText(error, "Couldn’t stop it. Try again."),
      });
    } finally {
      setStopping(null);
    }
  }
  const share = model.total === 0 ? 0 : model.moved / model.total;
  return (
    <MovePage
      title={model.title}
      body={model.description}
      buttons={
        <>
          {(model.canCancel || model.undoing) && (
            <PrimaryButton
              label="Cancel move"
              kind="destructive"
              busy={cancelling}
              disabled={model.undoing}
              onPress={() => void cancel()}
            />
          )}
          {model.finishing && <Note tone={undefined}>Finishing the move</Note>}
          <PrimaryButton label="Hide" kind="secondary" onPress={hide} />
        </>
      }
    >
      <View style={styles.progress}>
        <View style={[styles.track, { backgroundColor: colors.fill }]}>
          <View
            style={[
              styles.done,
              {
                backgroundColor: colors.accent,
                width: `${Math.round(share * 100)}%`,
              },
            ]}
          />
        </View>
        <AppText kind="footnote" tone="muted" accessibilityLiveRegion="polite">
          {model.moved} of {model.total} chats ready
        </AppText>
      </View>
      <Group>
        {model.rows.map((row) => (
          <Row
            key={row.chatId}
            title={row.title}
            leading={
              <Face chatId={row.chatId} appearance={row.appearance} size={24} />
            }
            value={row.canStop ? undefined : row.status}
            trailing={
              row.canStop ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`Stop ${row.title} now`}
                  disabled={stopping !== null}
                  hitSlop={10}
                  onPress={() => void stop(row.chatId)}
                >
                  <AppText
                    kind="callout"
                    tone={stopping === null ? "error" : "muted"}
                  >
                    Stop now
                  </AppText>
                </Pressable>
              ) : undefined
            }
            subtitle={row.canStop ? row.status : undefined}
          />
        ))}
      </Group>
      {taskMoveSlowLines(move, surroundings, slow).map((line) => (
        <View key={line} style={styles.slow}>
          <Note tone="notice">{line}</Note>
        </View>
      ))}
    </MovePage>
  );
}

const styles = StyleSheet.create({
  progress: { paddingHorizontal: 20, gap: 6 },
  track: { height: 6, borderRadius: 3, overflow: "hidden" },
  done: { height: 6, borderRadius: 3 },
  slow: { paddingHorizontal: 20 },
});
