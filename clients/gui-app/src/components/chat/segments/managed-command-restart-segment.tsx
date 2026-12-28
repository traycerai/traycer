import { use } from "react";
import { RotateCw } from "lucide-react";
import type { ToolCallManagedCommandRestarted } from "@traycer/protocol/persistence/epic/content-blocks";
import { ManagedCommandTitleWithHost } from "@/components/managed-commands/managed-command-host-pill";
import { ManagedCommandStatusDot } from "@/components/managed-commands/managed-command-status-dot";
import { ManagedCommandTranscriptDoor } from "@/components/managed-commands/managed-command-transcript-door";
import {
  managedCommandRestartDeltaPhrase,
  managedCommandRestartOutcomeLabel,
  managedCommandRestartTitle,
} from "@/lib/managed-commands/managed-command-copy";
import { useManagedCommandDoor } from "@/lib/managed-commands/use-managed-command-door";
import { useChatContainerId } from "@/components/chat/chat-container-context";
import { useManagedCommandPresence } from "@/stores/managed-commands/managed-commands-for-chat";
import {
  ChatHostContext,
  useMaybeChatTranscript,
} from "@/components/chat/chat-transcript-context";
import { SegmentCard, SegmentCardHeaderActionCell } from "./segment-card";
import { ManagedCommandName } from "./managed-command-name";
import { ManagedCommandPanel } from "./managed-command-panel";
import { useManagedCommandOpen } from "./use-managed-command-open";
import { SegmentRow } from "./segment-row";

/**
 * One successful `traycer_restart_shell`, rendered as the event it was.
 *
 * The start card is a shell's one LIVE card: it tracks the record and reads
 * status off the chat's own set. This card is the opposite kind of thing - an
 * immutable snapshot of one relaunch, at the call site where it happened. Three
 * restarts are three of these, in order, and together they are the shell's
 * spec history; nothing here re-reads the live record, because a card that
 * followed the present would turn every restart into the same claim about now.
 *
 * Everything shown comes off the payload the host stamped from the successful
 * tool RESULT: the effective command the shell relaunched under, the host's own
 * verdict on what changed (command, cwd, both, neither), and - only when the
 * relaunch did not come up - the status the result reported, frozen. The
 * directory itself is not shown - a host-disk detail the output window's
 * popover carries; the phrase is what matters here. Only the door is live - it asks whether the shell still exists, and
 * says so instead of opening a tab onto nothing.
 */
export interface ManagedCommandRestartSegmentProps {
  /** The tool_call block id, which scopes this card's open state. */
  readonly id: string;
  readonly restart: ToolCallManagedCommandRestarted;
  readonly variant: "card" | "row";
  readonly headerFindUnitId: string | null;
}

export function ManagedCommandRestartSegment(
  props: ManagedCommandRestartSegmentProps,
) {
  const { restart, variant } = props;
  const epicId = useChatContainerId();
  const owner = useMaybeChatTranscript();
  const chatHostId = use(ChatHostContext);
  const presence = useManagedCommandPresence({
    epicId,
    commandId: restart.commandId,
    owner,
  });
  const known =
    presence.kind === "present" || presence.kind === "stale"
      ? presence.command
      : null;
  // Same host rule as the start card: the live entry settles it, else the
  // card's own stamp, else unknown.
  const shellHostId = (known ?? restart).hostId ?? null;
  const door = useManagedCommandDoor();
  const [open, setOpen] = useManagedCommandOpen(props.id);

  // Same reading as the start card's: only the owning chat's open stream
  // saying the shell is not there counts as gone; a set that has not arrived
  // yet proves nothing. A stream that lists open shells only never says so,
  // and there the card's own deleted stamp does.
  const gone = presence.kind === "absent" || restart.deleted === true;

  const header = (
    <>
      <RotateCw
        aria-hidden
        className="size-3.5 shrink-0 text-muted-foreground/80"
      />
      {/* No cwd on the card, same as the start card: the delta phrase says
          "cwd changed" when that is what this restart did, and the output
          window's details popover has the effective directory. */}
      <ManagedCommandTitleWithHost
        shellHostId={shellHostId}
        chatHostId={chatHostId}
        showTooltip
      >
        <ManagedCommandName
          title={managedCommandRestartTitle(restart)}
          description={restart.description}
          findUnitId={props.headerFindUnitId}
        />
      </ManagedCommandTitleWithHost>
      <span aria-hidden className="shrink-0 text-muted-foreground/40">
        ·
      </span>
      <span
        className="shrink-0 text-ui-xs text-muted-foreground"
        data-testid={`managed-command-restart-delta-${restart.commandId}`}
      >
        {managedCommandRestartDeltaPhrase(restart)}
      </span>
      {/* The outcome the result reported, FROZEN - but only when it is news.
          A restart that came up running is the normal case and says nothing;
          worse, a frozen "● Running" reads as a live claim beside the start
          card's real one, and stays green after the shell is stopped. So the
          header stays quiet unless the relaunch did NOT come up: a spawn
          failure ("Failed to start"), or a command that had already exited by
          the time the tool returned. Never re-read from the live record. */}
      {restart.outcome.state === "running" ? null : (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span
            className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground"
            data-testid={`managed-command-restart-outcome-${restart.commandId}`}
          >
            <ManagedCommandStatusDot
              status={restart.outcome}
              className={undefined}
            />
            {managedCommandRestartOutcomeLabel(restart.outcome)}
          </span>
        </>
      )}
    </>
  );

  const headerAction = (
    <ManagedCommandTranscriptDoor
      commandId={restart.commandId}
      hostId={shellHostId}
      gone={gone}
      onOpen={
        door === null
          ? null
          : (cmdId) => {
              door(cmdId, shellHostId);
            }
      }
      testId={`managed-command-restart-door-${restart.commandId}`}
    />
  );

  // The effective command, expandable forever: it is persisted with the block,
  // and it is what this relaunch actually ran, whatever the shell runs now.
  const body = open ? (
    <ManagedCommandPanel id={props.id} command={restart.effectiveCommand} />
  ) : null;

  if (variant === "row") {
    return (
      <SegmentRow
        // Sibling of the row's trigger, never inside it: the trigger is a
        // button, so a door nested in `header` was a button in a button - and
        // a click on the disabled one toggled the disclosure instead.
        headerAction={headerAction}
        open={open}
        onOpenChange={setOpen}
        header={header}
        body={body}
        // Never destructive, like the start card: a spawn failure is the red
        // dot beside the frozen outcome and nothing else.
        tone="default"
        stickyHeader
        expandable
        headerFindUnitId={null}
        bodyFindUnitId={null}
        className={undefined}
        footer={null}
      />
    );
  }
  return (
    <SegmentCard
      footer={null}
      open={open}
      onOpenChange={setOpen}
      header={header}
      headerAction={
        <SegmentCardHeaderActionCell>
          {headerAction}
        </SegmentCardHeaderActionCell>
      }
      collapsedPreview={null}
      body={body}
      tone="default"
      headerPosition="normal"
      bodyOverflow="hidden"
      expandable
      headerFindUnitId={null}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}
