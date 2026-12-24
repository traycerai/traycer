/**
 * The pieces every Home row is assembled from: the prompt row, the glyph
 * vocabulary, and the stop controls.
 *
 * They share the History list's row language (`epics-list-panel`'s row card) so
 * a task reads the same here as it does in History: one rounded card, `p-3`
 * density, `text-ui-sm`, the title in `font-medium text-foreground`.
 *
 * Every row's primary control is a real `<button>` spanning the row's body
 * rather than a click handler on the `<li>`, so the row is reachable by Tab and
 * Enter opens it with no key handling of our own. Trailing controls are
 * SIBLINGS of that button, never nested inside it.
 *
 * There is no trailing `Open` button, and its absence is deliberate. The row
 * body IS the open control and already spans the whole card, so a second
 * control doing the same thing was one extra tab stop per row and a second
 * announcement of a verb the row had already offered.
 */
import { useState, type ReactNode } from "react";
import { CircleDashed, Globe, Square, Terminal } from "lucide-react";
import {
  APPROVAL_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useEpicNodeIconTone } from "@/components/epic-canvas/use-epic-node-icon-tone";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import { useHomeHostGrouped } from "@/components/home-focus/home-host-grouped-context";
import {
  ROW_BODY_CLASS,
  ROW_CLASS,
} from "@/components/home-focus/home-focus-row-style";
import { EPIC_NODE_ICONS } from "@/lib/artifacts/node-display";
import { BACKGROUND_KIND_ICONS } from "@/lib/chat/background-kind-icon";
import {
  focusAgentDisplayName,
  focusTaskTitleOf,
  focusTierWord,
} from "@/lib/home-focus/focus-row-labels";
import {
  RowActionsCell,
  RowContext,
  RowItemName,
  RowMetaLine,
  RowStatus,
  RowStatusDuration,
  RowStatusNote,
} from "@/components/home-focus/home-focus-row-parts";
import { cn } from "@/lib/utils";
import type {
  FocusAgentRow,
  FocusBackgroundRow,
  FocusBrowserRow,
  FocusPromptKind,
  FocusPromptRow,
  FocusTaskRow,
} from "@/lib/home-focus/focus-model";
import { MachineName } from "@/components/machine-name";

/**
 * What a row can do, declared structurally rather than imported from
 * `use-focus-actions`. A row depends on the SHAPE of the actions, not on the
 * hook that builds them, so this module pulls in no hook, no router and no
 * query client and a test can render a row with a plain object. Drift is still
 * caught: `home-focus-view` assigns the real `FocusActions` to this type, so a
 * member that stops matching is a type error at that assignment.
 */
export interface HomeFocusRowActions {
  readonly openPrompt: (row: FocusPromptRow) => void;
  readonly openAgent: (
    epicId: string,
    agentId: string,
    hostId: string | null,
  ) => void;
  readonly openTask: (epicId: string) => void;
  /** The job's own chat, not just its task - a background row names a shell in
   * one conversation, and landing on the task would make the user find it. */
  readonly openBackground: (row: FocusBackgroundRow) => void;
  /** The parked tile for this tab, on the tab's OWN host - which is the whole
   * point of the row. */
  readonly openBrowser: (row: FocusBrowserRow) => void;
  /** One object, carrying the agent's own host: the stop has to be routed to
   * the machine the agent runs on, not to whichever host this window is on. */
  readonly stopAgent: (input: {
    readonly epicId: string;
    readonly agentId: string;
    readonly hostId: string | null;
    readonly cascade: boolean;
  }) => void;
  readonly stopManagedCommand: (row: FocusBackgroundRow) => void;
  /** Agent ids and `FocusBackgroundRow.key`s with an in-flight stop. */
  readonly stopping: ReadonlySet<string>;
}

/** What a row whose stop cannot be ROUTED says instead of offering one: the
 * machine it runs on is not one this window can dial. */
const UNREACHABLE_STOP_REASON = "Runs on another device";

/** A background item's stop is a `chat.subscribe` action on a warm session
 * rather than a unary RPC (`focus-background.ts`), so it exists in the job's own
 * chat and nowhere else - which is where this sends the user, not to another
 * machine. */
const BACKGROUND_ITEM_STOP_REASON = "Open the conversation to stop this";

/** Why a background row's stop is disabled, which is never the same question
 * for the two planes the section lists: a managed command is unstoppable only
 * when its host is unknown, a background item always. */
function backgroundStopReason(row: FocusBackgroundRow): string | null {
  if (row.stoppable) return null;
  return row.kind === "background-item"
    ? BACKGROUND_ITEM_STOP_REASON
    : UNREACHABLE_STOP_REASON;
}

/** The tone registry entry a prompt kind reads as. Browser hand-offs have no
 * tone of their own - they are a needs-action row whose subject is the browser,
 * so they borrow the approval color and keep the globe as their glyph, exactly
 * as the notification feed renders them.
 *
 * Mapped here rather than through `notificationFeedTone`, which resolves from a
 * whole `MergedNotificationRow` and returns `null` for the browser kind. If the
 * registry ever grows a browser tone, this mapping is what has to move. */
function promptTone(kind: FocusPromptKind): IndicatorTone {
  if (kind === "interview") return INTERVIEW_TONE;
  return APPROVAL_TONE;
}

function PromptGlyph(props: { readonly kind: FocusPromptKind }): ReactNode {
  const tone = promptTone(props.kind);
  const Icon = props.kind === "browser" ? Globe : tone.Icon;
  return (
    <Icon
      aria-hidden
      className={cn("size-4 shrink-0", tone.className)}
      data-testid="home-focus-prompt-glyph"
    />
  );
}

/** The attention glyph a task carries when something in it is waiting on the
 * user - the same registry the History rows and the tab strip read, so a task
 * that wants attention looks the same wherever it is listed. */
export function TaskAttentionGlyph(): ReactNode {
  const Icon = APPROVAL_TONE.Icon;
  return (
    <Icon
      aria-label="Needs your attention"
      role="img"
      className={cn("size-4 shrink-0", APPROVAL_TONE.className)}
      data-testid="home-focus-task-attention"
    />
  );
}

/**
 * The glyph an agent row carries, read off the SAME registry the epic tree and
 * the sidebars read (`EPIC_NODE_ICONS`): a chat is a `MessageSquare`.
 *
 * Tinted by the same rule too (`useEpicNodeIconTone`): Settings ▸
 * Appearance's per-type icon colour under `byType`, muted under `none`. This
 * row used to hardcode `text-muted-foreground`, so with colours on, the tab
 * strip and the sidebar drew a blue chat glyph and Home drew a grey one for
 * the same conversation.
 *
 * A `null` surface is a mounted agent whose projection has not resolved a kind
 * yet (a cold task's agents carry none either, but they are not rows), and it
 * gets `CircleDashed` - a glyph that MEANS "surface unknown" rather than one
 * borrowed from a kind nobody here has established. The dashed ring is the
 * point: it is legible as a deliberate placeholder at a glance, where the
 * `MessageSquare` a guess would have reached for looks exactly as confident as
 * a resolved row. It fills the same slot at the same size, because the
 * alternative this replaced - rendering nothing - left the row with its name
 * hanging in the icon column, which reads as broken rather than as honest.
 *
 * `data-surface="unknown"` marks it, so a test can tell the placeholder from an
 * absent glyph instead of asserting on the icon's own class.
 */
export function AgentGlyph(props: {
  readonly surface: FocusAgentRow["surface"];
  readonly className: string;
}): ReactNode {
  const Icon =
    props.surface === null ? CircleDashed : EPIC_NODE_ICONS[props.surface];
  const tone = useEpicNodeIconTone(props.surface);
  return (
    <Icon
      aria-hidden
      className={cn("shrink-0", tone.className, props.className)}
      style={tone.style}
      data-testid="home-focus-agent-glyph"
      data-surface={props.surface ?? "unknown"}
    />
  );
}

/**
 * A background row's glyph: the chat Background panel's own per-kind map for a
 * background item, and `Terminal` for a managed command.
 *
 * The map is shared rather than restated (`lib/chat/background-kind-icon.ts`),
 * because the two surfaces list the same objects - a sub-agent that is a `Bot`
 * in the chat has to be a `Bot` here. The managed-command case is not in that
 * map on purpose: it is a durable shell the host owns across turns, not a node
 * of a turn, and `Terminal` is what that plane has always read as.
 */
export function BackgroundGlyph(props: {
  readonly row: FocusBackgroundRow;
}): ReactNode {
  const Icon =
    props.row.itemKind === null
      ? Terminal
      : BACKGROUND_KIND_ICONS[props.row.itemKind];
  return (
    <Icon
      aria-hidden
      className="size-4 shrink-0 text-muted-foreground"
      data-testid="home-focus-background-glyph"
      data-item-kind={props.row.itemKind}
    />
  );
}

/**
 * Names the machine a prompt came from, and only when that is not THIS
 * machine - on a single-host install the chip never renders.
 *
 * Compared against the local host rather than the app-wide effective one: an
 * origin-bound prompt has to be acted on where it was raised, so "not the machine you are
 * sitting at" is the fact worth a chip. It also keeps this row out of the
 * app-wide host-read layer, which Home is not part of. A build with no local
 * host (the browser client) can't tell the two apart and shows nothing rather
 * than chipping every row.
 */
function OriginHostChip(props: {
  readonly originHostId: string | null;
}): ReactNode {
  const grouped = useHomeHostGrouped();
  const localHost = useReactiveLocalHostEntry();
  const entry = useHostDirectoryEntry(props.originHostId);
  // Under a host subheading the pill is the heading's own sentence repeated on
  // every row beneath it.
  if (grouped) return null;
  if (props.originHostId === null) return null;
  if (localHost === null) return null;
  if (props.originHostId === localHost.hostId) return null;
  return (
    <span
      className="shrink-0 rounded-sm bg-foreground/8 px-1.5 py-0.5 text-ui-xs text-muted-foreground"
      data-testid="home-focus-origin-host"
    >
      {entry === null ? (
        "another host"
      ) : (
        <MachineName name={entry.label} className={undefined} />
      )}
    </span>
  );
}

export function HomeFocusPromptRow(props: {
  readonly row: FocusPromptRow;
  readonly actions: HomeFocusRowActions;
  /**
   * Whether this row has to say WHERE it is - `· in <task>`.
   *
   * `false` under a chat row or a task row, which has already named the place
   * and would be repeating itself on every child; `true` for a prompt listed
   * beside the groups rather than inside one, where nothing above it says which
   * task is asking.
   *
   * The browser tab is not governed by this and is never dropped: it names the
   * page the prompt is ABOUT, which no parent row can say for it.
   */
  readonly showLocation: boolean;
}): ReactNode {
  const { row, actions } = props;
  return (
    <li className={ROW_CLASS} data-testid="home-focus-prompt-row">
      <button
        type="button"
        onClick={() => actions.openPrompt(row)}
        className={ROW_BODY_CLASS}
        data-testid="home-focus-prompt-open-body"
      >
        <PromptGlyph kind={row.kind} />
        {/* The prompt's own text LEADS: it is what the row is, and what the
            user decides from. The task it belongs to follows as context, which
            is the inverse of how this row read before - task first, prompt
            second, the two running together. */}
        <RowItemName testId="home-focus-row-name">
          {row.title}
          {row.body === "" ? null : (
            <span className="text-muted-foreground"> — {row.body}</span>
          )}
        </RowItemName>
        {/* The browser tab comes BEFORE the task, because it is the nearer
            context - "Needs you in the browser · Checkout · in Storefront"
            names the page first and the task it belongs to second, the same
            nearest-first order a job row's chat and task follow. It is present
            only where the plane has the tab, which is the same mounted-only
            limit every browser row carries. */}
        <RowContext
          parts={[
            // No `in`: the tab is not somewhere the prompt lives, it is the
            // page the prompt is about.
            {
              role: "browser-tab",
              title: row.browserTabTitle,
              preposition: null,
            },
            {
              role: "task",
              title: props.showLocation ? row.taskTitle : null,
              preposition: "in",
            },
          ]}
          testId="home-focus-row-context"
        />
        <OriginHostChip originHostId={row.originHostId} />
      </button>
      <RowMetaLine>
        <RowStatus
          state="needs-you"
          detail={<RowStatusDuration startedAtMs={row.createdAt} />}
        />
      </RowMetaLine>
      {/* Nothing to stop, and the track is reserved anyway: this row has to
          spend the same width on actions as the rows around it, or their
          status column moves relative to this one. */}
      <RowActionsCell>{null}</RowActionsCell>
    </li>
  );
}

/**
 * The one stop control every row uses.
 *
 * Follows the house pending contract (`gui-app/CLAUDE.md`, Backend calls) and
 * the reference `AgentStopButton`: disabled while the stop is in flight, the
 * label unchanged, an inline spinner beside it. A stop that cannot be routed
 * renders disabled with a reason rather than vanishing, so the row still
 * accounts for work it cannot end from here. The `<span>` wrapper is what
 * carries the tooltip - a disabled button fires no pointer events.
 *
 * The reason also joins the accessible NAME rather than living only in the
 * tooltip. A Radix tooltip mounts on hover, so on the one control that can
 * never be hovered into usefulness - a disabled one - it is exactly the reader
 * who cannot hover that would be left with an unexplained dead button.
 *
 * ## Widths, which this button got wrong in two directions at once
 *
 * The visible label is the FIRST thing to go below `@max-[30rem]`: the row has
 * folded to give the name its width back, and spending a third of the line on
 * the word `Stop` would hand it straight to the control instead. The button
 * keeps its full sentence in `aria-label` and gains it as a tooltip, so nothing
 * is lost but the pixels - and the sentence it keeps is the scoped one
 * (`Stop 2 agents in Checkout on remote-box`), which is strictly more than
 * the label ever said.
 *
 * The label also has to TRUNCATE, at every width. `Stop 2 agents on <host>` with a
 * 64-character hostname is a `whitespace-nowrap` button inside a `w-24`
 * `justify-end` cell, so it overflowed leftwards across the status cell and the
 * name and off the row - the second half of the Home screenshot's damage, and
 * the exact failure `ROW_ACTIONS_CELL_CLASS` already documented itself as
 * trading for. It only ever read as a spill because nothing between the label
 * and the track could shrink: the `min-w-0` chain here is what makes the
 * documented truncation actually happen.
 *
 * That chain has to include `shrink`, and this is the one class in it that is
 * easy to miss: `Button`'s own base is `shrink-0`. Bounding the WRAPPER without
 * it just moved the overflow - the wrapper shrank to the 96px track, the button
 * kept its full 514px intrinsic width, and the sentence spilled RIGHT off the
 * row from the wrapper's left edge instead of left from its right one.
 * `min-w-0` cannot help there either: a flex item that may not shrink never
 * consults it. It is `shrink` on the BUTTON that lets the truncation happen, at
 * every width, and `cn()` is what makes it beat the variant - same modifier,
 * later argument, so `cn` drops the `shrink-0` outright rather than
 * leaving the outcome to emit order.
 */
function FocusStopButton(props: {
  readonly label: string;
  readonly ariaLabel: string;
  readonly reason: string | null;
  readonly disabled: boolean;
  readonly pending: boolean;
  readonly onClick: () => void;
  readonly testId: string;
}): ReactNode {
  return (
    <TooltipWrapper
      // The scoped sentence whenever there is no reason to show instead, rather
      // than nothing: folded, it is the only naming a sighted hover gets.
      label={props.reason ?? props.ariaLabel}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="inline-flex min-w-0">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={
            props.reason === null
              ? props.ariaLabel
              : `${props.ariaLabel}. ${props.reason}`
          }
          disabled={props.disabled}
          onClick={props.onClick}
          // `shrink min-w-0` so the label below can truncate - see the two
          // paragraphs above for why the `shrink` is the load-bearing half. The
          // square shape and the dropped padding are what make the folded row's
          // icon-only button an icon-only button rather than a labelless one
          // with a label's padding. `pointer-coarse:min-*-9` is the thumb
          // target - a floor rather than a size, so the labelled wide button,
          // already far wider, is untouched by it, and it outranks the folded
          // width because Tailwind emits plain media queries after container
          // ones.
          className="min-w-0 shrink @max-[30rem]:w-7 @max-[30rem]:px-0 pointer-coarse:min-h-9 pointer-coarse:min-w-9"
          data-testid={props.testId}
        >
          {/* The spinner REPLACES a resting glyph rather than appearing beside
              the label, so the button keeps its width the moment a stop starts
              and the row's trailing cluster does not jump. Same shape as
              `StopButtonShell`. */}
          {props.pending ? (
            <AgentSpinningDots
              className="size-3"
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <Square aria-hidden className="size-3" />
          )}
          <span
            className="min-w-0 truncate @max-[30rem]:hidden"
            data-testid="home-focus-stop-label"
          >
            {props.label}
          </span>
        </Button>
      </span>
    </TooltipWrapper>
  );
}

/**
 * The agents the whole-row stop actually calls: every listed agent that no OTHER
 * listed agent parents.
 *
 * `FocusTaskRow.agents` is flat - parents and children alike - and each stop
 * cascades, so calling once per listed agent would issue N RPCs where the
 * first already tore the whole subtree down, and the rest would address agents
 * the host had just stopped (up to N-1 spurious "Couldn't stop agent." toasts
 * after a stop that fully succeeded). `parentId === null` means "root OR
 * unknown", so an agent whose parentage we cannot see is still stopped - the
 * safe direction.
 */
function stopAllRoots(
  agents: ReadonlyArray<FocusAgentRow>,
): ReadonlyArray<FocusAgentRow> {
  const listed = new Set(agents.map((agent) => agent.agentId));
  return agents.filter(
    (agent) => agent.parentId === null || !listed.has(agent.parentId),
  );
}

export function ActivityDot(props: {
  readonly tier: FocusAgentRow["tier"];
}): ReactNode {
  return (
    <span
      aria-hidden
      data-testid="home-focus-activity-dot"
      data-tier={props.tier}
      className={cn(
        "size-2 shrink-0 rounded-full",
        props.tier === "turn" ? "bg-primary" : "bg-muted-foreground",
      )}
    />
  );
}

/** A task's tier at a glance: any agent taking a turn makes the task a turn. */
function taskTier(agents: ReadonlyArray<FocusAgentRow>): FocusAgentRow["tier"] {
  return agents.some((agent) => agent.tier === "turn") ? "turn" : "background";
}

/**
 * What a cold task says about itself on the one row it is: a count, a tier,
 * and the caveat that this window is not the one the task is open in.
 *
 * Its agents are NOT rows underneath it. The activity plane knows their ids
 * and tiers but none of their names, and a list of rows all called `Agent`
 * told the reader nothing the count here does not - so this sentence, and the
 * the stop beside it, are the whole account until the task is opened here
 * and its chats have names.
 */
export function ColdTaskAgents(props: {
  readonly agents: ReadonlyArray<FocusAgentRow>;
}): ReactNode {
  const count = props.agents.length;
  const tier = taskTier(props.agents);
  return (
    <span
      className="flex min-w-0 items-center gap-1.5"
      data-testid="home-focus-cold-agents"
    >
      <ActivityDot tier={tier} />
      <span className="shrink-0 text-foreground">
        {count === 1 ? "1 agent" : `${count} agents`}
      </span>
      <span className="truncate text-ui-xs text-muted-foreground">
        {focusTierWord(tier)} · not open in this window
      </span>
    </span>
  );
}

/**
 * A task's stop control and the confirmation it may open, as one unit.
 *
 * The confirm state lives here rather than in the task row: the dialog belongs
 * to the decision, not to the shape of the row that offered it.
 */
export function HomeFocusTaskStopCluster(props: {
  readonly row: FocusTaskRow;
  readonly actions: HomeFocusRowActions;
  /** Named when this row is one machine's share of a task worked from several,
   * so the button says whose agents it ends. `null` when the row IS the task. */
  readonly hostLabel: string | null;
}): ReactNode {
  const { row, actions } = props;
  const [confirmingStopAll, setConfirmingStopAll] = useState<boolean>(false);
  return (
    <>
      <RowActionsCell>
        <TaskStopControl
          row={row}
          actions={actions}
          hostLabel={props.hostLabel}
          onRequestStopAll={() => setConfirmingStopAll(true)}
        />
      </RowActionsCell>
      <StopAllDialog
        row={row}
        open={confirmingStopAll}
        onOpenChange={setConfirmingStopAll}
        onConfirm={() => {
          setConfirmingStopAll(false);
          for (const agent of stopAllRoots(row.agents)) {
            actions.stopAgent({
              epicId: row.epicId,
              agentId: agent.agentId,
              hostId: agent.hostId,
              cascade: true,
            });
          }
        }}
      />
    </>
  );
}

/**
 * One running agent stops directly; several stop through a confirmation.
 *
 * The asymmetry is about the dialog, not the blast radius: every stop cascades
 * (`cascade: true`), the way every other stop in the app does, so a user who
 * learned the gesture in chat gets the same behaviour here. What the second
 * form adds is a list - it reaches subtrees the row does not name, and
 * the confirmation is where they are named.
 */
function TaskStopControl(props: {
  readonly row: FocusTaskRow;
  readonly actions: HomeFocusRowActions;
  readonly hostLabel: string | null;
  readonly onRequestStopAll: () => void;
}): ReactNode {
  const { row, actions } = props;
  const title = focusTaskTitleOf(row.taskTitle);
  if (row.agents.length === 0) return null;
  const reason = row.stoppable ? null : UNREACHABLE_STOP_REASON;
  const only = row.agents.length === 1 ? row.agents[0] : undefined;
  if (only !== undefined) {
    const pending = actions.stopping.has(only.agentId);
    return (
      <FocusStopButton
        label="Stop"
        ariaLabel={`Stop ${focusAgentDisplayName(only)} in ${title}`}
        reason={reason}
        disabled={pending || !row.stoppable}
        pending={pending}
        onClick={() =>
          actions.stopAgent({
            epicId: row.epicId,
            agentId: only.agentId,
            hostId: only.hostId,
            cascade: true,
          })
        }
        testId="home-focus-task-stop"
      />
    );
  }
  // Gated on the roots, because those are the calls this button issues.
  const pending = stopAllRoots(row.agents).some((agent) =>
    actions.stopping.has(agent.agentId),
  );
  // The label names the machine only when the row is one host's SHARE of a
  // task: two such buttons on two rows of the same task would otherwise
  // be indistinguishable, and each ends a different set of agents.
  const scope = props.hostLabel === null ? null : ` on ${props.hostLabel}`;
  const stop = `Stop ${row.agents.length} agents`;
  return (
    <FocusStopButton
      label={`${stop}${scope ?? ""}`}
      ariaLabel={`${stop} in ${title}${scope ?? ""}`}
      reason={reason}
      disabled={pending || !row.stoppable}
      pending={pending}
      onClick={props.onRequestStopAll}
      testId="home-focus-task-stop-all"
    />
  );
}

function StopAllDialog(props: {
  readonly row: FocusTaskRow;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const { row } = props;
  const title = focusTaskTitleOf(row.taskTitle);
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="flex flex-col"
        data-testid="home-focus-stop-all-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            Stop {row.agents.length} agents in {title}?
          </DialogTitle>
          <DialogDescription>
            This stops the agents below and anything they started.
          </DialogDescription>
        </DialogHeader>
        <ul
          className="flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto text-ui-sm text-foreground"
          data-testid="home-focus-stop-all-list"
        >
          {row.agents.map((agent) => (
            <li key={agent.agentId} className="flex items-center gap-2">
              <ActivityDot tier={agent.tier} />
              <span className="truncate">{focusAgentDisplayName(agent)}</span>
              <span className="shrink-0 text-ui-xs text-muted-foreground">
                {focusTierWord(agent.tier)}
              </span>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button
            type="button"
            variant="ghost"
            onClick={() => props.onOpenChange(false)}
            data-testid="home-focus-stop-all-cancel"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            onClick={props.onConfirm}
            data-testid="home-focus-stop-all-confirm"
          >
            Stop {row.agents.length} agents
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * One chat's own stop, for a chat row that IS an agent run.
 *
 * Cascades like every other stop in the app, so a user who learned the gesture
 * in chat gets the same behaviour here, and routes to the AGENT's host rather
 * than to whichever machine this window is pointing at.
 *
 * Not offered at all for a chat that is merely hosting durable work: that row
 * exists to parent its jobs, each of which carries its own stop below it, and a
 * `Stop` on the conversation would be a bigger, vaguer version of the button
 * one line down.
 */
export function HomeFocusAgentStop(props: {
  readonly epicId: string;
  readonly agent: FocusAgentRow;
  readonly taskTitle: string;
  readonly actions: HomeFocusRowActions;
}): ReactNode {
  const { agent, actions } = props;
  const pending = actions.stopping.has(agent.agentId);
  return (
    <FocusStopButton
      label="Stop"
      ariaLabel={`Stop ${focusAgentDisplayName(agent)} in ${props.taskTitle}`}
      reason={agent.stoppable ? null : UNREACHABLE_STOP_REASON}
      disabled={pending || !agent.stoppable}
      pending={pending}
      onClick={() =>
        actions.stopAgent({
          epicId: props.epicId,
          agentId: agent.agentId,
          hostId: agent.hostId,
          cascade: true,
        })
      }
      testId="home-focus-agent-stop"
    />
  );
}

/** One durable job's own stop. Disabled with a reason rather than hidden, so
 * the row still accounts for work it cannot end from here. */
export function HomeFocusJobStop(props: {
  readonly row: FocusBackgroundRow;
  readonly actions: HomeFocusRowActions;
}): ReactNode {
  const { row, actions } = props;
  const pending = actions.stopping.has(row.key);
  return (
    <FocusStopButton
      label="Stop"
      ariaLabel={`Stop ${row.label}`}
      reason={backgroundStopReason(row)}
      disabled={pending || !row.stoppable}
      pending={pending}
      onClick={() => actions.stopManagedCommand(row)}
      testId="home-focus-background-stop"
    />
  );
}

/**
 * What a browser tab IS: its page title, then the site it is on.
 *
 * Two nodes in two tones rather than one string, the same grammar every other
 * row follows - a title and a hostname run together read as one odd name. The
 * url host is dropped by the model when it would only repeat the title, which
 * is the stale-title case, so this renders whatever it is given.
 */
export function BrowserTabName(props: {
  readonly row: FocusBrowserRow;
}): ReactNode {
  return (
    <>
      <RowItemName testId="home-focus-row-name">{props.row.title}</RowItemName>
      {props.row.urlHost === null ? null : (
        <span
          className="min-w-0 shrink truncate text-ui-xs text-muted-foreground"
          data-testid="home-focus-browser-url-host"
        >
          {props.row.urlHost}
        </span>
      )}
    </>
  );
}

/** `driven by <agent>`, when a conversation is working this page right now. */
export function BrowserStatusDetail(props: {
  readonly row: FocusBrowserRow;
}): ReactNode {
  if (props.row.drivenByAgentName === null) return null;
  return <RowStatusNote text={`driven by ${props.row.drivenByAgentName}`} />;
}
