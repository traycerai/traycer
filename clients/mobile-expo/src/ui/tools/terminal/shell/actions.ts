import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { Alert } from "react-native";
import type { ManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  managedCommandTitle,
  relaunchOnHostRestartLabel,
} from "@/lib/managed-commands/managed-command-copy";
import { mayRetry } from "../../../../live/directory/rpc";
import type { MenuItem } from "../../../shell/bar";
import { toast } from "../../../shell/toast";
import { call, type Remote } from "../authority";

/** Start, Stop, relaunch and Delete, sent to the computer that runs the shell. */
export function useShellActions({
  remote,
  chat,
  taskId,
  command,
}: {
  remote: Remote;
  /** The computer of the chat that started it, and that chat. */
  chat: { remote: Remote; chatId: string };
  taskId: string;
  command: ManagedCommand | null;
}) {
  const [busy, setBusy] = useState(false);
  if (command === null) return null;
  const target = { epicId: taskId, commandId: command.id };
  async function run(work: () => Promise<unknown>, failure: string) {
    if (busy) return;
    setBusy(true);
    try {
      await work();
    } catch {
      toast({ tone: "error", message: failure });
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    try {
      await call(remote, "managedCommand.stop", target);
    } catch (error) {
      if (
        chat.remote.hostId === remote.hostId ||
        !mayRetry(error, "managedCommand.stop")
      )
        throw error;
      // The chat's own computer holds the stop until the other one is back.
      const held = await call(chat.remote, "managedCommand.stopRemote", {
        ...target,
        chatId: chat.chatId,
      });
      if (held.status === "not-found") throw error;
    }
  }
  const running = command.status.state === "running";
  const relaunches = command.relaunchOnHostRestart;
  const menu: MenuItem[] = [];
  if (command.command !== null) {
    const text = command.command;
    menu.push({
      title: "Copy command",
      symbol: "doc.on.doc",
      onPress: () => {
        void Clipboard.setStringAsync(text).then(
          () => toast({ message: "Copied", tone: "success" }),
          () => toast({ message: "Couldn’t copy it.", tone: "error" }),
        );
      },
    });
  }
  if (remote.unaryVersion("managedCommand.configure") !== null)
    menu.push({
      title: relaunchOnHostRestartLabel(relaunches),
      symbol: "arrow.clockwise",
      selected: relaunches,
      disabled: busy,
      onPress: () =>
        void run(
          () =>
            call(remote, "managedCommand.configure", {
              ...target,
              relaunchOnHostRestart: !relaunches,
            }),
          "Couldn’t change it.",
        ),
    });
  const remove: MenuItem = {
    title: "Delete",
    symbol: "trash",
    destructive: true,
    disabled: busy,
    onPress: () =>
      Alert.alert(
        `Delete ${managedCommandTitle(command)}?`,
        "This stops the shell and deletes its entire output history. There is nothing to restore afterwards.",
        [
          { text: "Cancel", style: "cancel" },
          {
            text: "Delete",
            style: "destructive",
            onPress: () =>
              void run(
                () => call(remote, "managedCommand.delete", target),
                "Couldn’t delete it.",
              ),
          },
        ],
      ),
  };
  return {
    menu,
    remove,
    main: {
      label: running ? "Stop" : "Start",
      symbol: running ? ("stop.fill" as const) : ("play.fill" as const),
      disabled: busy,
      onPress: () =>
        void (running
          ? run(stop, "Couldn’t stop it.")
          : run(
              () => call(remote, "managedCommand.start", target),
              "Couldn’t start it.",
            )),
    },
  };
}
