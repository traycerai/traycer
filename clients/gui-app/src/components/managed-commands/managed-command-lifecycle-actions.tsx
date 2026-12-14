import { guardHostDispatch } from "@traycer/protocol/host-transport/dispatch-lifetime";
import { usePaneDispatch } from "@/components/epic-canvas/opening/selected-pane";
import { useState } from "react";
import { Play, RotateCcw, Trash2 } from "lucide-react";
import type { ChatManagedCommand } from "@traycer/protocol/host/managed-command/unary-schemas";
import {
  ManagedCommandActionButton,
  ManagedCommandStopButton,
} from "@/components/managed-commands/managed-command-action-buttons";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { useHostSupportsMethod } from "@/hooks/host/use-host-supports-method";
import {
  useManagedCommandConfigure,
  useManagedCommandConfigureIsPending,
  useManagedCommandDelete,
  useManagedCommandRelaunchOnHostRestart,
  useManagedCommandStart,
  useManagedCommandStop,
  type ManagedCommandOwningChat,
  useManagedCommandStopAllIsPending,
} from "@/hooks/managed-command/use-managed-command-lifecycle-mutations";
import {
  managedCommandTitle,
  relaunchOnHostRestartLabel,
} from "@/lib/managed-commands/managed-command-copy";
import { cn } from "@/lib/utils";

/**
 * The chat that keeps a shell's reference when the shell runs on a host other
 * than the one this surface is bound to; `null` for a shell on that host.
 */
function owningChatOnAnotherHost(
  command: ChatManagedCommand,
  surfaceHostId: string,
): ManagedCommandOwningChat | null {
  const shellHostId = command.hostId ?? null;
  if (shellHostId === null || shellHostId === surfaceHostId) return null;
  return { hostId: surfaceHostId, chatId: command.chatId };
}

export interface ManagedCommandLifecycleActionsProps {
  readonly command: ChatManagedCommand;
  readonly epicId: string;
  readonly hostId: string;
  readonly className: string | undefined;
}

/**
 * Start / stop / delete for one managed command, plus the one setting a person
 * edits on it: whether a host restart brings it back. The whole human
 * capability set, shared by the list row and the output window header.
 *
 * Start appears only where nothing is running (it is idempotent on the host
 * either way, but offering it against a live process would read as a restart
 * it is not). Delete confirms first, and the confirmation names the one thing
 * a viewer cannot get back: the command's entire output history.
 *
 * The relaunch switch is a toggle button rather than a checkbox because it sits
 * in a row of icon buttons and reads as one of them; its pressed state and
 * label carry the value. It is the person's override of what the agent asked
 * for at run time - the case it exists for is a shell the host keeps
 * relaunching that nobody wants relaunched.
 *
 * The switch is offered only when the command's host advertised
 * `managedCommand.configure`: the method is off the released floor, so an
 * older host negotiates it away rather than failing the handshake, and a
 * switch against such a host could only fail. (Its commands still carry the
 * flag - `true`, the legacy behaviour - through the schema default.)
 */
export function ManagedCommandLifecycleActions(
  props: ManagedCommandLifecycleActionsProps,
) {
  const { command, epicId } = props;
  const hostId = command.hostId ?? props.hostId;
  const start = useManagedCommandStart();
  const stop = useManagedCommandStop();
  // The command's chat may be running a Stop all batch that already carries
  // this command - gating here, at the shared action, covers every surface
  // that renders a stop (menu row, output window, panel row) with one rule.
  const stopAllPending = useManagedCommandStopAllIsPending(command.chatId);
  const configure = useManagedCommandConfigure({
    hostId,
    commandId: command.id,
  });
  // Shared across every surface rendering this command, so a press in one
  // cannot be doubled from another before the stream has caught up.
  const configurePending = useManagedCommandConfigureIsPending({
    hostId,
    commandId: command.id,
  });
  // The value to show and invert: a write that already answered beats a
  // streamed record that has not caught up with it yet.
  const relaunchOnHostRestart = useManagedCommandRelaunchOnHostRestart(
    { hostId, commandId: command.id },
    command,
  );
  const supportsConfigure = useHostSupportsMethod(
    hostId,
    "managedCommand.configure",
  );
  const remove = useManagedCommandDelete();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const dispatch = usePaneDispatch();
  const variables = () => {
    const target = { hostId, epicId, commandId: command.id };
    if (!dispatch) return target;
    const gesture = dispatch.begin();
    const dispatchSignal = guardHostDispatch(AbortSignal.any([]), () =>
      dispatch.allows(gesture),
    );
    return { ...target, dispatchSignal };
  };
  const isRunning = command.status.state === "running";

  return (
    <span className={cn("flex shrink-0 items-center gap-0.5", props.className)}>
      {isRunning ? (
        <ManagedCommandStopButton
          commandId={command.id}
          ariaLabel="Stop"
          isPending={stop.isPending || stopAllPending}
          disabled={command.stopPending === true || command.starting === true}
          className={undefined}
          onStop={() => {
            stop.mutate({
              ...variables(),
              chat: owningChatOnAnotherHost(command, props.hostId),
            });
          }}
        />
      ) : (
        <ManagedCommandActionButton
          label="Start"
          ariaLabel="Start"
          icon={<Play aria-hidden className="size-3.5" />}
          isPending={start.isPending}
          disabled={false}
          testId={`managed-command-start-${command.id}`}
          className={undefined}
          pressed={undefined}
          onClick={() => {
            start.mutate(variables());
          }}
        />
      )}
      {supportsConfigure ? (
        <ManagedCommandActionButton
          label={relaunchOnHostRestartLabel(relaunchOnHostRestart)}
          ariaLabel={relaunchOnHostRestartLabel(relaunchOnHostRestart)}
          icon={
            <RotateCcw
              aria-hidden
              className={cn(
                "size-3.5",
                relaunchOnHostRestart ? "text-foreground" : "opacity-50",
              )}
            />
          }
          isPending={configure.isPending || configurePending}
          disabled={false}
          testId={`managed-command-relaunch-${command.id}`}
          className={undefined}
          pressed={relaunchOnHostRestart}
          onClick={() => {
            configure.mutate({
              ...variables(),
              relaunchOnHostRestart: !relaunchOnHostRestart,
            });
          }}
        />
      ) : null}
      <ManagedCommandActionButton
        label="Delete"
        ariaLabel="Delete"
        icon={<Trash2 aria-hidden className="size-3.5" />}
        isPending={remove.isPending}
        disabled={false}
        testId={`managed-command-delete-${command.id}`}
        className={undefined}
        pressed={undefined}
        onClick={() => {
          setConfirmingDelete(true);
        }}
      />
      <ConfirmDestructiveDialog
        blockedReason={null}
        open={confirmingDelete}
        onOpenChange={setConfirmingDelete}
        title={`Delete ${managedCommandTitle(command)}?`}
        description="This stops the shell and deletes its entire output history. There is nothing to restore afterwards."
        cascadeSummary={null}
        actionLabel="Delete"
        isPending={remove.isPending}
        onConfirm={() => {
          setConfirmingDelete(false);
          remove.mutate(variables());
        }}
      />
    </span>
  );
}

/**
 * Stop alone, for a surface where a managed command is transient "work running
 * right now" rather than a durable object - today the chat's background strip.
 * Delete destroys the command's entire output history, which is not something
 * to put in a row that exists only while the process does; it belongs to the
 * sidebar and the output window, where the command is the subject rather than a
 * passing status. Nothing else is offered either: Start would be dead code in a
 * list that only ever holds running commands.
 */
export function ManagedCommandStopAction(props: {
  readonly command: ChatManagedCommand;
  readonly epicId: string;
  readonly hostId: string;
  readonly className: string | undefined;
}) {
  const stop = useManagedCommandStop();
  // Same one rule as ManagedCommandLifecycleActions: a batch already carrying
  // this command must not race a row press.
  const stopAllPending = useManagedCommandStopAllIsPending(
    props.command.chatId,
  );
  const stopPending = props.command.stopPending === true;
  const starting = props.command.starting === true;
  if (props.command.status.state !== "running" && !stopPending) return null;
  const targetHostId = props.command.hostId ?? props.hostId;
  return (
    <span className={cn("flex shrink-0 items-center", props.className)}>
      <ManagedCommandStopButton
        commandId={props.command.id}
        ariaLabel="Stop"
        isPending={stop.isPending || stopAllPending}
        disabled={stopPending || starting}
        className={undefined}
        onStop={() => {
          stop.mutate({
            hostId: targetHostId,
            epicId: props.epicId,
            commandId: props.command.id,
            chat: owningChatOnAnotherHost(props.command, props.hostId),
          });
        }}
      />
    </span>
  );
}
