import { memo } from "react";
import { View } from "react-native";
import {
  managedCommandRestartDeltaPhrase,
  managedCommandRestartOutcomeLabel,
  managedCommandRestartTitle,
  managedCommandStatusLabel,
  managedCommandStatusTone,
  managedCommandTitle,
} from "@/lib/managed-commands/managed-command-copy";
import type { ToolSegment } from "@/stores/composer/chat-store";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import type {
  ToolCallManagedCommandRestarted,
  ToolCallManagedCommandStarted,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { AppText } from "../../../parts";
import { useNavigator } from "../../../shell/navigator";
import { ShellOutput } from "../../../tools/terminal";
import { useTranscript } from "../context";
import { Line, Note, Output } from "./parts";
import { useSession } from "./session";
import { useOpen } from "./store";

export type ShellPresence =
  | {
      readonly kind: "present" | "stale";
      readonly command: ChatManagedCommand;
    }
  | { readonly kind: "absent" | "unknown" };

/** What this chat's computer now says of a shell the agent started. */
export function useShell(commandId: string): ShellPresence {
  const command = useSession(
    (state) => state.managedCommands.find(({ id }) => id === commandId) ?? null,
  );
  const fresh = useSession(
    (state) =>
      state.connectionStatus === "open" &&
      state.snapshotLoaded &&
      state.transcriptBaselineEpoch === state.connectionEpoch,
  );
  const lists = useSession(
    (state) => state.snapshotLoaded && state.managedCommandsOpenOnly !== true,
  );
  if (command !== null)
    return { kind: fresh === true ? "present" : "stale", command };
  return { kind: lists === true ? "absent" : "unknown" };
}

/** A shell or monitor the agent started, with its live state. */
export const StartedShell = memo(function StartedShell({
  segment,
  start,
}: {
  segment: ToolSegment;
  start: ToolCallManagedCommandStarted;
}) {
  const [open, toggle] = useOpen(segment.id);
  const navigator = useNavigator();
  const { chat, taskId } = useTranscript();
  const shell = useShell(start.commandId);
  const known = "command" in shell ? shell.command : null;
  const live = shell.kind === "present" ? known : null;
  const gone = start.deleted === true || shell.kind === "absent";
  const stamped =
    !gone && start.lastStatus && start.lastStatus.state !== "running"
      ? start.lastStatus
      : null;
  const status = live === null ? stamped : live.status;
  const running =
    live !== null &&
    live.statusUnknown !== true &&
    (live.starting === true || live.status.state === "running");
  const command =
    segment.inputDetail?.kind === "command"
      ? segment.inputDetail.command
      : null;
  const word =
    live?.starting === true
      ? "Starting…"
      : live?.stopPending === true
        ? "Stopping…"
        : live?.statusUnknown === true || shell.kind === "stale"
          ? "Status unavailable"
          : status === null
            ? gone
              ? "Deleted"
              : null
            : running
              ? null
              : managedCommandStatusLabel(status);
  const { monitoring, description } = known ?? start;
  const title = managedCommandTitle({ description, monitoring });
  return (
    <Line
      symbol={monitoring ? "eye" : "terminal"}
      title={title}
      state={running ? "running" : null}
      from={live?.status.state === "running" ? live.status.startedAtMs : null}
      figures={
        word === null ? null : (
          <AppText
            kind="footnote"
            tone={
              status !== null && managedCommandStatusTone(status) === "failed"
                ? "error"
                : "muted"
            }
          >
            {word}
          </AppText>
        )
      }
      open={command === null ? null : open}
      onPress={command === null ? undefined : toggle}
      door={
        gone || live?.starting === true
          ? undefined
          : {
              label: "Open output",
              onPress: () =>
                navigator.pushRoot({
                  title,
                  render: () => (
                    <ShellOutput
                      taskId={taskId}
                      chatId={chat.id}
                      commandId={start.commandId}
                      hostId={known?.hostId ?? start.hostId ?? null}
                    />
                  ),
                }),
            }
      }
    >
      {command === null ? null : <ShellCommand command={command} />}
    </Line>
  );
});

function ShellCommand({ command }: { command: string }) {
  return (
    <Output
      label="Command"
      text={`$ ${command}`}
      copied={command}
      language="bash"
      failed={false}
      truncated={false}
    />
  );
}

/** What a restart changed. A relaunch that came up says nothing more. */
export const RestartedShell = memo(function RestartedShell({
  segment,
  restart,
}: {
  segment: ToolSegment;
  restart: ToolCallManagedCommandRestarted;
}) {
  const [open, toggle] = useOpen(segment.id);
  const { outcome } = restart;
  return (
    <View>
      <Line
        symbol="arrow.clockwise"
        title={managedCommandRestartTitle(restart)}
        figures={
          outcome.state === "running" ? null : (
            <AppText
              kind="footnote"
              tone={
                managedCommandStatusTone(outcome) === "failed"
                  ? "error"
                  : "muted"
              }
            >
              {managedCommandRestartOutcomeLabel(outcome)}
            </AppText>
          )
        }
        open={open}
        onPress={toggle}
      >
        <Note>{sentence(managedCommandRestartDeltaPhrase(restart))}</Note>
        <ShellCommand command={restart.effectiveCommand} />
      </Line>
    </View>
  );
});

function sentence(phrase: string): string {
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}
