import { chatFindStartedCommandUnitId } from "@/components/chat/chat-find";
import {
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import type { ToolCallManagedCommandStarted } from "@traycer/protocol/persistence/epic/content-blocks";
import type {
  ChatManagedCommand,
  ManagedCommandStatus,
} from "@traycer/protocol/host/managed-command/unary-schemas";
import { LivePulse } from "@/components/ui/live-pulse";
import {
  ManagedCommandHostPill,
  ManagedCommandStopPendingPill,
} from "@/components/managed-commands/managed-command-host-pill";
import { ManagedCommandMonitorIcon } from "@/components/managed-commands/managed-command-monitor-icon";
import { ManagedCommandStatusDot } from "@/components/managed-commands/managed-command-status-dot";
import { ManagedCommandTranscriptDoor } from "@/components/managed-commands/managed-command-transcript-door";
import {
  managedCommandStatusLabel,
  managedCommandTitle,
} from "@/lib/managed-commands/managed-command-copy";
import { useManagedCommandDoor } from "@/lib/managed-commands/use-managed-command-door";
import { useChatContainerId } from "@/components/chat/chat-container-context";
import {
  useManagedCommandPresence,
  type ManagedCommandPresence,
} from "@/stores/managed-commands/managed-commands-for-chat";
import { useMaybeChatTranscript } from "@/components/chat/chat-transcript-context";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { LiveElapsed } from "./segment-elapsed";
import { SegmentCard, SegmentCardHeaderActionCell } from "./segment-card";
import { SegmentPanel } from "./segment-panel";
import { SegmentRow } from "./segment-row";

/**
 * The `traycer_run_shell` call, rendered as the shell it started rather than as
 * a generic wrench row.
 *
 * A shell outlives the turn that created it, so this is the one segment in the
 * feed that keeps changing after its call finished: status is read LIVE off the
 * chat's own set, keyed by the id the host stamped on the block, so the single
 * card updates in place - Running, then Exited · code 0 - instead of the
 * transcript growing a second entry nobody asked for.
 *
 * Interaction is deliberately the provider command card's, not a new one:
 * chevron to a framed copyable command panel, elapsed counter and pulse while
 * live, no total once settled. Shells stop being the odd row out in a feed full
 * of command cards.
 */
export interface ManagedCommandStartSegmentProps {
  /** The tool_call block id, which scopes this card's open state. */
  readonly id: string;
  /** Identity stamped at the call; survives the live record's death. */
  readonly managedCommand: ToolCallManagedCommandStarted;
  /**
   * The command as the agent WROTE it, off the block's own `inputDetail`.
   *
   * Deliberately not the live record's `command`: a restart can re-spec a
   * shell, and this card is the record of one call - what that call asked for.
   * The output window is where the effective, current spec is reported.
   * `null` on a block whose input was never captured.
   */
  readonly command: string | null;
  readonly variant: "card" | "row";
  readonly headerFindUnitId: string | null;
}

const STATUS_SEPARATOR = (
  <span aria-hidden className="shrink-0 text-muted-foreground/40">
    ·
  </span>
);

function StartCardStatusText(props: { readonly children: string }) {
  return (
    <span className="shrink-0 text-ui-xs text-muted-foreground">
      {props.children}
    </span>
  );
}

function StartCardStatusDot(props: { readonly status: ManagedCommandStatus }) {
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
      <ManagedCommandStatusDot status={props.status} className={undefined} />
      {managedCommandStatusLabel(props.status)}
    </span>
  );
}

/**
 * The card's status: the live entry's while there is one, else the ended
 * status stamped on the card, else nothing.
 */
function StartCardStatus(props: {
  readonly live: ChatManagedCommand | null;
  readonly stale: boolean;
  readonly stampedStatus: ManagedCommandStatus | null;
}) {
  const { live, stampedStatus } = props;
  if (live === null) {
    if (props.stale) {
      return <StartCardStatusText>Status unavailable</StartCardStatusText>;
    }
    if (stampedStatus === null) return null;
    return (
      <>
        {STATUS_SEPARATOR}
        <StartCardStatusDot status={stampedStatus} />
      </>
    );
  }
  if (live.starting === true) {
    return (
      <>
        {STATUS_SEPARATOR}
        <StartCardStatusText>Starting…</StartCardStatusText>
      </>
    );
  }
  return (
    <>
      {STATUS_SEPARATOR}
      {live.statusUnknown === true ? (
        <StartCardStatusText>Status unavailable</StartCardStatusText>
      ) : (
        <StartCardStatusDot status={live.status} />
      )}
      {live.stopPending === true ? (
        <ManagedCommandStopPendingPill className="shrink-0" />
      ) : null}
    </>
  );
}

/**
 * The live cluster, in the trailing position every other segment uses. Only
 * while it runs: a settled shell shows no total, matching `CommandSegment`'s
 * density call rather than inventing a duration this feed shows nowhere else.
 */
function StartCardLiveCluster(props: {
  readonly live: ChatManagedCommand | null;
}) {
  return (
    <span className="ml-auto flex shrink-0 items-center gap-1.5">
      <StartCardLiveClusterContent live={props.live} />
    </span>
  );
}

function StartCardLiveClusterContent(props: {
  readonly live: ChatManagedCommand | null;
}) {
  const { live } = props;
  if (live === null) return null;
  if (live.starting === true) {
    return (
      <LivePulse
        size="xs"
        tone="active"
        running
        ariaLabel="Shell starting"
        className={undefined}
      />
    );
  }
  if (live.status.state !== "running" || live.statusUnknown === true) {
    return null;
  }
  return (
    <>
      <span data-find-skip className="contents">
        <LiveElapsed startedAt={live.status.startedAtMs} />
      </span>
      <LivePulse
        size="xs"
        tone="active"
        running
        ariaLabel="Shell running"
        className={undefined}
      />
    </>
  );
}

interface StartCardReading {
  readonly live: ChatManagedCommand | null;
  readonly gone: boolean;
  readonly stampedStatus: ManagedCommandStatus | null;
  readonly shellHostId: string | null;
  readonly monitoring: boolean;
  readonly description: string;
}

/**
 * One read rule for local and remote shells: the live entry while there is
 * one, else what the card carries.
 *
 * A stamped deletion, or a full-list owner stream that omits the shell, is a
 * deletion. With no live entry only a stamped END is drawn: a card copied into
 * a fork, or one whose last stamp never landed, still says "running", and that
 * is not something this card can know.
 *
 * An unstamped card says nothing about where its shell ran. A live entry
 * settles it (a null host there is the chat's own); without one the host is
 * unknown, and the output window is left to report what it finds.
 */
function readStartCard(
  card: ToolCallManagedCommandStarted,
  presence: ManagedCommandPresence,
  chatHostId: string | null,
): StartCardReading {
  const gone = card.deleted === true || presence.kind === "absent";
  const stamped = card.lastStatus ?? null;
  const stampedStatus =
    !gone && stamped !== null && stamped.state !== "running" ? stamped : null;
  if (presence.kind !== "present" && presence.kind !== "stale") {
    return {
      live: null,
      gone,
      stampedStatus,
      shellHostId: card.hostId ?? null,
      monitoring: card.monitoring,
      description: card.description,
    };
  }
  const known = presence.command;
  return {
    live: presence.kind === "present" ? known : null,
    gone,
    stampedStatus,
    shellHostId: known.hostId ?? chatHostId,
    monitoring: known.monitoring,
    description: known.description,
  };
}

export function ManagedCommandStartSegment(
  props: ManagedCommandStartSegmentProps,
) {
  const { managedCommand, command, variant } = props;
  const epicId = useChatContainerId();
  const owner = useMaybeChatTranscript();
  const chatHostId = owner?.hostId ?? null;
  const presence = useManagedCommandPresence({
    epicId,
    commandId: managedCommand.commandId,
    owner,
  });
  const { live, gone, stampedStatus, shellHostId, monitoring, description } =
    readStartCard(managedCommand, presence, chatHostId);
  const door = useManagedCommandDoor();
  const openScope = useChatOpenStoreScope();
  const chosenOpen = useToolOpenStore((state) =>
    state.openIds.has(scopedChatOpenId(openScope, props.id)),
  );
  const setToolOpen = useToolOpenStore((state) => state.setOpen);
  const commandFindUnitId = chatFindStartedCommandUnitId(props.id);
  const [open, setOpen] = useOpenedByFind(useCardFind(commandFindUnitId), [
    chosenOpen,
    (next) => setToolOpen(openScope, props.id, next),
  ]);

  const isStarting = live?.starting === true;

  const header = (
    <>
      <ManagedCommandMonitorIcon
        monitoring={monitoring}
        decorative
        className="size-3.5"
      />
      {/* No cwd here by design: it is a host-disk detail that reads as noise
          on a card about what the agent ran, and the output window's details
          popover carries the effective cwd for anyone who needs it. The block
          still stamps it, so a later restart card can say "cwd changed". */}
      <span className="min-w-0 flex-1 truncate text-ui-sm text-foreground/85">
        {managedCommandTitle({ description, monitoring })}
      </span>
      <ManagedCommandHostPill
        shellHostId={shellHostId}
        chatHostId={chatHostId}
        className="shrink-0"
      />
      {/* A deleted shell keeps its name and drops its state: there is no status
          left to report, and "Exited" frozen from before the delete would be
          the card claiming to know something it does not. */}
      <StartCardStatus
        live={live}
        stale={presence.kind === "stale"}
        stampedStatus={stampedStatus}
      />
      <StartCardLiveCluster live={live} />
    </>
  );

  const headerAction = (
    <ManagedCommandTranscriptDoor
      commandId={managedCommand.commandId}
      hostId={shellHostId}
      gone={gone}
      onOpen={
        door === null || isStarting
          ? null
          : (cmdId) => {
              door(cmdId, shellHostId);
            }
      }
      testId={`managed-command-start-door-${managedCommand.commandId}`}
    />
  );

  // The command stays expandable forever, deleted or not: it is the record of
  // what this call asked for, and it is persisted with the block rather than
  // read off a shell that may no longer exist.
  const body =
    open && command !== null ? (
      <SegmentPanel
        label="Command"
        copyValue={command}
        tone="default"
        bodyChrome="framed"
        className={undefined}
      >
        <pre
          data-chat-find-unit={commandFindUnitId}
          className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-foreground/90"
        >
          <span data-find-skip="" className="text-muted-foreground">
            ${" "}
          </span>
          {command}
        </pre>
      </SegmentPanel>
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
        // Never destructive. A non-zero exit is routine for a shell the agent
        // started on purpose; the red dot beside the label is the whole of the
        // signal, per the demotion decision.
        tone="default"
        stickyHeader
        expandable={command !== null}
        headerFindUnitId={props.headerFindUnitId}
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
      expandable={command !== null}
      headerFindUnitId={props.headerFindUnitId}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}
