import { Alert } from "react-native";
import { workerActivity } from "@/components/courier/courier-worker-lists";
import { chatWorkerRows } from "@/components/task-bots/task-panel/task-bots-model";
import type { ChatSession, ComputerClient } from "../../../client";
import { call } from "../../../live/directory/rpc";
import { openTask } from "../../../live/directory/task";
import { haptic, toast } from "../../parts";

function workingWorkers(
  computer: ComputerClient,
  taskId: string,
  chatId: string,
): number {
  if (computer.remote === null) return 0;
  const { rows, uncheckedChatIds, activity } = openTask(computer, taskId).get();
  return chatWorkerRows({ chatId, chats: rows, uncheckedChatIds }).filter(
    ({ id }) => workerActivity(activity, id) !== null,
  ).length;
}

/** Asks, then stops the turn that runs now and no later one. */
export function confirmStop(
  session: ChatSession,
  computer: ComputerClient,
  noun: string,
): void {
  haptic("warning");
  const { store, epicId, chatId } = session;
  const turn = () => store.getState().activeTurn?.turnId ?? null;
  const asked = turn();
  const same = () => {
    const now = turn();
    return asked === null || now === null || now === asked;
  };
  const stop = () => {
    if (same()) store.getState().stopTurn();
  };
  const count = workingWorkers(computer, epicId, chatId);
  const { remote } = computer;
  if (count === 0 || remote === null) {
    Alert.alert(
      "Stop this turn?",
      "The agent will stop working on its current response.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Stop", style: "destructive", onPress: stop },
      ],
    );
    return;
  }
  const plural = count === 1 ? "" : "s";
  Alert.alert(
    `Also stop ${count} sub-agent${plural}?`,
    `This ${noun} has ${count} active sub-agent${plural} it started. Stop just this ${noun}, or stop it and everything it delegated to?`,
    [
      { text: `Only this ${noun}`, onPress: stop },
      {
        text: "Stop all",
        style: "destructive",
        onPress() {
          if (!same()) return;
          call(
            remote,
            "agent.stop",
            { epicId, agentId: chatId, cascade: true },
            null,
          ).catch(() =>
            toast({ message: "Couldn’t stop. Try again.", tone: "error" }),
          );
        },
      },
      { text: "Cancel", style: "cancel" },
    ],
  );
}
