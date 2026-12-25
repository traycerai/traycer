import { useState } from "react";
import { ScrollView, StyleSheet } from "react-native";
import type { CourierWorker } from "@/components/courier/courier-worker-lists";
import { Chip, haptic, IconButton, Row, toast } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { stopChat } from "../../../task/writes";
import { useChatState, useSession } from "../../segments/cards/session";
import { useTranscript } from "../../segments/context";
import { mayAct } from "../access";
import type { WorkPlace } from "./data";

function stateOf({ activity, failed }: CourierWorker): string {
  if (activity === "working") return "Working";
  if (activity === "waiting") return "Working in the background";
  return failed ? "Failed" : "";
}

/** Some of the chat's workers. Stopping one stops what it started too. */
export function WorkerList({
  place,
  workers,
}: {
  place: WorkPlace;
  workers: readonly CourierWorker[];
}) {
  const { computer, hostId, taskId } = place;
  const navigator = useNavigator();
  const { openChat } = useTranscript();
  const canAct = useChatState(useSession(), mayAct, false);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(new Set());
  const working = workers.filter(({ activity }) => activity !== null);
  const stop = async (asked: readonly CourierWorker[]) => {
    haptic("warning");
    setStopping((held) => new Set([...held, ...asked.map(({ id }) => id)]));
    const answers = await Promise.allSettled(
      asked.map((worker) =>
        stopChat(
          computer,
          { taskId, chatId: worker.id, hostId: worker.hostId ?? hostId },
          true,
        ),
      ),
    );
    setStopping((held) => {
      const next = new Set(held);
      for (const { id } of asked) next.delete(id);
      return next;
    });
    const failed = answers.filter(({ status }) => status === "rejected").length;
    if (failed > 0)
      toast({
        message:
          asked.length === 1
            ? "Couldn’t stop. Try again."
            : `Couldn’t stop ${failed} of ${asked.length} workers. Try again.`,
        tone: "error",
      });
  };
  return (
    <ScrollView contentContainerStyle={styles.list}>
      {canAct && working.length > 1 && (
        <Chip
          label="Stop all"
          symbol="stop.fill"
          onPress={() => void stop(working)}
        />
      )}
      {workers.map((worker) => (
        <Row
          key={worker.id}
          title={worker.title || "Untitled worker"}
          subtitle={stateOf(worker)}
          symbol={
            worker.failed
              ? "exclamationmark.triangle.fill"
              : "person.crop.circle"
          }
          disabled={worker.pendingMove}
          trailing={
            canAct && worker.activity !== null ? (
              <IconButton
                symbol="stop.fill"
                size={15}
                tone="muted"
                label={`Stop ${worker.title || "worker"}`}
                disabled={stopping.has(worker.id)}
                onPress={() => void stop([worker])}
              />
            ) : (
              "chevron"
            )
          }
          onPress={() => {
            navigator.dismissAll();
            openChat(worker.id);
          }}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({ list: { padding: 16, gap: 4 } });
