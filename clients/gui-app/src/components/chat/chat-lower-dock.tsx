import { useReadingWidthStyle, useRegionValues } from "@/lib/layout-overrides";
import {
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { AnimatePresence } from "motion/react";
import type {
  BackgroundItem,
  ChatActiveTurn,
  OpenChatQueuedItem,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import { PinnedTodoPanel } from "@/components/chat/chat-pinned-stack";
import { ChatCodexGoalPanel } from "@/components/chat/chat-codex-goal-panel";
import type { CodexGoal } from "@traycer/protocol/host/agent/gui/codex-goal";
import { ChatAccumulatedChangesPanel } from "@/components/chat/chat-accumulated-changes-panel";
import { ActiveAgentsPanel } from "@/components/chat/chat-active-agents-panel";
import { BackgroundItemsPanel } from "@/components/chat/chat-background-items-panel";
import { ChatSandboxesPanel } from "@/components/chat/chat-sandboxes-panel";
import type { ChatRestoreContextValue } from "@/components/chat/chat-restore-context-core";
import type { PinnedTodoSnapshot } from "@/components/chat/chat-pinned-todos";
import { ChatPullRequestsPanel } from "@/components/chat/chat-pull-requests-panel";
import type { OwnerPrItem } from "@/hooks/pr/use-owner-pr-references";
import type {
  ChatDockPanel,
  ChatDockSection,
} from "@/lib/chat/chat-dock-sections";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { QueuedMessagePanel } from "@/components/chat/queued-message-surface";
import { isOpeningQueueItem } from "@/components/chat/chat-queue-utils";
import { lowerScrollRegionMaxHeightClass } from "@/lib/chat/chat-lower-scroll-budget";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  chatDockKey,
  useChatDockOpenSection,
  useChatDockOpenStore,
  useChatDockLineListOpen,
  useChatQueueCollapsed,
} from "@/stores/chats/chat-dock-open-store";
import { useTabHostId } from "@/components/epic-canvas/hooks/use-tab-host-id";

import {
  ChatDockCompactStrip,
  ChatDockCompactStripProvider,
  ChatDockPhoneLineProvider,
  ChatDockPhoneSwitcher,
} from "@/components/chat/chat-dock-compact-strip";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  ChatDockAttachedPanelSlot,
  ChatDockPillActionsHostProvider,
} from "@/components/chat/chat-dock-attached-panel";
import { useChatQueueChip } from "@/components/chat/use-chat-queue-chip";
import { useOpenRequestsShown } from "@/components/chat/open-requests-shown";
import {
  ChatDockRowLeadContext,
  useChatDockCompactStrip,
  type ChatDockCompactStripValue,
  type ChatDockLineSection,
  type ChatDockPillJoin,
  type ChatDockRequestsLine,
  type ChatDockRowLead,
} from "@/components/chat/chat-dock-compact-context";
import { LAYOUT_CLUSTER_ATTRIBUTE } from "@/components/layout-editor/canvas/region-drag";
import { LayoutClusterContextMenu } from "@/components/layout-editor/region-quick-verbs";
import { dockMemberMaterialised } from "@/components/chat/chat-dock-fold";
import { cn } from "@/lib/utils";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import type { ChatPinnedStackTopSpacing } from "@/components/chat/chat-pinned-stack";
import { ComposerFocusLayoutContext } from "@/components/home/composer/composer-focus-layout-context";

/** One dock row's hotspot, registered by the tile regardless of which of the
 *  two anchors (the full row in the frame below, or the compact chip in the
 *  pill row above it) currently carries it. */
export interface DockRowHotspot {
  readonly hotspotRef: (node: HTMLElement | null) => void;
  /** The region's own Shown value - a hidden row draws neither row nor chip. */
  readonly shown: boolean;
  /** Whether this chat has live content for the row right now. */
  readonly hasContent: boolean;
  /** A hidden row materialising because the editor is pointing at it (L-14). */
  readonly ghost: boolean;
  /**
   * Give the row a measurable box during layout editing, including in the
   * sample workspace. At rest the panel owns the geometry and its wrapper
   * uses display: contents, which gives the outline and ring a zero rect.
   */
  readonly editing: boolean;
}

/**
 * The Message queue's place in the dock: its layout region, and whether it
 * stands as a chip. It has no Shown and no order, so none of a row's other
 * facts.
 */
export interface DockQueueRegion {
  /** `null` where the queue is not a region the editor can reach. */
  readonly hotspotRef: ((node: HTMLElement | null) => void) | null;
  readonly editing: boolean;
  readonly folded: boolean;
}

/**
 * The negative margin and missing bottom border join the composer with
 * its top corners squared. Panels supply top separators. Matching the
 * composer's width keeps the corner pill still when a list opens.
 *
 * Match the composer's foreground tint. AGENTS.md forbids bg-muted on
 * raised surfaces because dark themes can give muted and card the same
 * color.
 * Hide the empty frame when only chips keep the dock mounted.
 */
const DOCK_FRAME_CLASS =
  "@container relative isolate -mb-px overflow-hidden rounded-t-lg border border-b-0 border-border bg-canvas empty:hidden before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-foreground/3";

/** The side gutter, the one `chat-composer.tsx` gives the box below. */
function dockGutter(oneRowBelow: boolean): string {
  return oneRowBelow ? "px-2" : "px-4";
}

const DOCK_TOP_PADDING: Readonly<Record<ChatPinnedStackTopSpacing, string>> = {
  compact: "pt-2",
  normal: "pt-4",
};

export interface ChatLowerDockProps {
  readonly snapshotLoaded: boolean;
  readonly epicId: string;
  /** The chat this dock belongs to - the strip's managed-command join key. */
  readonly chatId: string;
  readonly viewTabId: string;
  readonly selfAgent: AgentRow | null;
  readonly activeAgents: ReadonlyArray<AgentRow>;
  readonly todo: PinnedTodoSnapshot | null;
  /** A Codex chat's goal (`chat.subscribe@1.67`), or `null` when it has none. */
  readonly codexGoal: CodexGoal | null;
  readonly restore: ChatRestoreContextValue;
  /**
   * The queue as this dock should render it, which is not always the session's
   * whole queue: the Focused view leaves out what people did not write.
   */
  readonly queue: ChatSessionState["queue"];
  readonly queueRegion: DockQueueRegion;
  /**
   * Sections standing as a pill above the frame instead of as a row inside it.
   * Decided by the caller, which needs the same answer to size everything
   * below the dock.
   *
   * A pill-sized member is in here whether or not its panel is open (L-142):
   * an open pill's panel is the frame's TOPMOST, replaceable one, never a row
   * in dock order.
   */
  readonly folded: ReadonlySet<ChatDockSection>;
  /** The vertical order of the dock's members, Todo included. */
  readonly dockOrder: ReadonlyArray<ChatDockSection>;
  /** This tile's Customize hotspot for each dock member. */
  readonly hotspots: Readonly<Record<ChatDockSection, DockRowHotspot>>;
  readonly backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  /** The sandboxes this chat's agent created, oldest first. */
  readonly sandboxes: ReadonlyArray<SandboxSummary>;
  readonly pullRequests?: readonly OwnerPrItem[];
  /**
   * One sandbox's row in the Sandboxes panel. The surface's own, because a
   * row's Open and Stop act on a real sandbox in a chat and on nothing in the
   * sample workspace.
   */
  readonly sandboxRow: (sandbox: SandboxSummary) => ReactNode;
  /**
   * This chat's running managed commands, counted by the parent because the
   * surfaces around the dock size themselves from the same number - see
   * `chatBackgroundSectionVisible`.
   */
  readonly runningManagedCommandCount: number;
  /**
   * This chat's held shells, counted by the parent for the same reason - and
   * counted separately because the hold a human has to clear sits on a shell
   * that has FINISHED, which the running count above will never see. A chat
   * whose only background state is a hold opens the section on this alone.
   */
  readonly heldManagedCommandCount: number;
  /** This chat's port forwards, counted by the parent for the same reason. */
  readonly portForwardCount: number;
  readonly backgroundStopPendingTaskIds: ReadonlySet<string>;
  readonly backgroundStopAllPending: boolean;
  readonly backgroundSessionStopPending: boolean;
  readonly activeTurnStatus: ChatActiveTurn["status"] | null;
  readonly canAct: boolean;
  readonly readOnly: boolean;
  readonly editingQueueItemId: string | null;
  readonly topSpacing: ChatPinnedStackTopSpacing;
  readonly scrollRegionMaxHeightClass: string;
  readonly onQueueEdit: (item: OpenChatQueuedPromptItem) => void;
  readonly onQueueCancel: (item: OpenChatQueuedItem) => void;
  readonly onQueueAbortSteer: (item: OpenChatQueuedPromptItem) => void;
  readonly onQueueReorder: (
    item: OpenChatQueuedItem,
    beforeQueueItemId: string | null,
  ) => void;
  readonly onQueueLegacyResume: (() => string | null) | null;
  readonly onQueueSteerNow: (item: OpenChatQueuedPromptItem) => void;
  readonly onBackgroundItemClick: (item: BackgroundItem) => void;
  readonly onBackgroundItemStop: (taskId: string) => string | null;
  readonly onBackgroundItemsStopAll: () => string | null;
  readonly onBackgroundSessionStop: () => string | null;
}

interface DockRowPlan {
  readonly section: ChatDockSection;
  readonly hotspot: DockRowHotspot;
  readonly showRow: boolean;
}

/** The sample workspace uses the same panels and row plan as live chats. */
function planDockRow(
  section: ChatDockSection,
  hotspot: DockRowHotspot,
  folded: ReadonlySet<ChatDockSection>,
): DockRowPlan {
  const unfolded =
    dockMemberMaterialised({ shown: hotspot.shown, ghost: hotspot.ghost }) &&
    !folded.has(section);
  return { section, hotspot, showRow: unfolded && hotspot.hasContent };
}

export function ChatLowerDock(props: ChatLowerDockProps) {
  const strip = useChatDockCompactStrip();
  const rows = props.dockOrder.map((section) =>
    planDockRow(section, props.hotspots[section], props.folded),
  );
  const anyRowVisible = rows.some((row) => row.showRow);
  // The attached panel is built ONCE, here, and everything that claims a panel
  // is open follows THE NODE rather than the pill that asked for it.
  //
  // A pill exists on its member's content gate, and `dockPanelContent` can
  // still decline to draw the panel (Workers without a self record), so
  // "the pill is there" and "the panel has something to draw" are different
  // questions and the pill must not answer the second. Deriving `openSection`
  // from the node (`ChatDockStack`) closes that for every member at once: a
  // pressed pill pointing at an `aria-controls` id no element carries, and a
  // separator drawn under nothing, are both impossible by construction rather
  // than by each member remembering to keep two predicates equal.
  const openPill = strip === null ? null : strip.openSection;
  const attached =
    openPill === null
      ? null
      : dockPanel({
          section: openPill,
          attached: true,
          separated: false,
          editing: false,
          hotspotRef: null,
          dock: props,
        });
  return (
    <ChatDockStack
      epicId={props.epicId}
      chatId={props.chatId}
      snapshotLoaded={props.snapshotLoaded}
      topSpacing={props.topSpacing}
      attached={attached}
      rows={
        anyRowVisible
          ? dockRows({
              rows,
              // `false`: the rule between the panel and the first row is the
              // PANEL's own bottom border (L-150), so it collapses with it
              // instead of dropping a frame early. Rows still separate from
              // each other.
              separatedBefore: false,
              dock: props,
            })
          : null
      }
      queueRow={dockQueueRow(props, props.queueRegion, anyRowVisible)}
    />
  );
}

/**
 * The Message queue's full row, or `null` while it is a chip or empty. Never in
 * the dock's order: it is the frame's last child, directly on the composer
 * under every row and attached panel.
 */
function dockQueueRow(
  dock: DockQueueProps,
  region: DockQueueRegion,
  separated: boolean,
): ReactNode {
  if (region.folded || dock.queue.items.length === 0) return null;
  return (
    <span
      className={region.editing ? "block min-w-0" : "contents"}
      ref={region.hotspotRef}
    >
      <DockQueue dock={dock} separated={separated} />
    </span>
  );
}

/**
 * The dock's line over its joined frame, around lists its caller has built:
 * the one its open pill shows, its full rows, and the Message queue's row.
 */
function ChatDockStack(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly snapshotLoaded: boolean;
  readonly topSpacing: ChatPinnedStackTopSpacing;
  /** The open pill's panel, or `null` when none is open or it draws nothing. */
  readonly attached: ReactNode;
  /** The full rows, or `null` with none. */
  readonly rows: ReactNode;
  readonly queueRow: ReactNode;
}): ReactNode {
  const { attached, rows, queueRow } = props;
  // A fully compact chat still needs pills even with no full rows.
  const strip = useChatDockCompactStrip();
  const lead = use(ChatDockRowLeadContext);
  const shownRequests = useOpenRequestsShown();
  const requests = shownRequests === null ? null : shownRequests.line;
  // The sections ahead of the dock's own: the requests first, since they are
  // what waits on the person, then a bot's chat's workers.
  const lineSections = dockLineSections(requests, lead);
  const lineList = dockLineList(requests, lead);
  const courierSkin = useCourierSkin();
  const phone = useIsMobileViewport();
  // State rather than a ref: the phone's line reads the dock's box to tell a
  // tap outside it and to find its controls.
  const [dock, setDock] = useState<HTMLDivElement | null>(null);
  const lineListOpen = useChatDockLineListOpen(props.epicId, props.chatId);
  // The node an open pill's actions are portalled into. State rather than a
  // ref because the panels that fill it render in the same commit and must
  // re-render once it exists.
  const [pillActionsHost, setPillActionsHost] = useState<HTMLDivElement | null>(
    null,
  );
  // Render cannot tell whether a loaded snapshot and chips have committed.
  // The strip signals that first commit for both the pills' arrival ring
  // and the panel's grow animation.
  const [stripSettled, setStripSettled] = useState(false);
  const markStripSettled = useCallback(() => {
    setStripSettled(true);
  }, []);
  const pillShown = dockPillShown(strip, lineSections);
  // A row or the queue follows whatever opens at the frame's top.
  const separatedBelow = rows !== null || queueRow !== null;
  const openSection =
    strip === null || attached === null ? null : strip.openSection;
  const handleEscapeAttached = useCallback(() => {
    if (strip === null || openSection === null) return;
    const closingSection = openSection;
    strip.onToggle(closingSection);
    // Its own segment, or the phone's one chip, which stands for every
    // section.
    dock
      ?.querySelector<HTMLButtonElement>(
        `[data-testid="chat-dock-chip-${closingSection}"], [data-dock-phone-chip] button`,
      )
      ?.focus();
  }, [strip, openSection, dock]);
  // Keep one stable key so switching sections animates between heights.
  // AnimatePresence lets the slot collapse before empty:hidden removes
  // the frame in a chips-only chat.
  const attachedSlot =
    strip === null || openSection === null || attached === null ? null : (
      <ChatDockAttachedPanelSlot
        key="attached"
        section={openSection}
        panelId={strip.panelId}
        separated={separatedBelow}
        settled={stripSettled}
        onEscape={handleEscapeAttached}
        actionsRef={setPillActionsHost}
      >
        {attached}
      </ChatDockAttachedPanelSlot>
    );
  // The strip below reads the corrected answer, so the open pill's
  // `aria-pressed`, its `aria-controls` and the panels' own
  // `useChatDockSectionAttached` all agree with what was drawn.
  const drawnStrip = useMemo<ChatDockCompactStripValue | null>(
    () => (strip === null ? null : { ...strip, openSection }),
    [strip, openSection],
  );

  if (!pillShown && !separatedBelow && lead === null) return null;

  return (
    <ChatDockCompactStripProvider value={drawnStrip}>
      <ChatDockPillActionsHostProvider value={pillActionsHost}>
        <ChatDockPhoneLineProvider
          phone={phone}
          epicId={props.epicId}
          chatId={props.chatId}
          workerSections={lineSections}
          snapshotLoaded={props.snapshotLoaded}
          dock={dock}
        >
          <DockShell onDock={setDock} topSpacing={props.topSpacing}>
            {/* Keep the pill above the frame so the frame meets the composer.
              Keep the drag within its data-layout-cluster. Moving a
              member between the strip and frame would also resize it. */}
            <ChatDockLine
              lead={lead}
              sections={lineSections}
              passThrough={courierSkin}
              join={dockPillJoin(attachedSlot, lineList, separatedBelow)}
              snapshotLoaded={props.snapshotLoaded}
              onSettled={markStripSettled}
            />
            {/* One menu root serves the stack. Resolve the row under the
              pointer unless the target control owns a menu. */}
            <LayoutClusterContextMenu>
              <div
                {...{ [LAYOUT_CLUSTER_ATTRIBUTE]: "" }}
                data-testid="chat-dock-frame"
                // A list is open in it: on a phone on its side the dock's
                // strip makes room for one (`chat-tile-lower-surfaces.tsx`).
                data-dock-list-open={dockListOpenMark(attached, lineList)}
                className={dockFrameClass(pillShown)}
              >
                {/* Fixed rows stay next to the composer below the open panel.
                  Motion depends on pane visibility. Keep the presence root
                  mounted across tab changes to preserve panel scroll.
                  The dock key lets panels crossfade and collapse. Change it
                  for a worker or requests list so the groups swap in one
                  commit without overlapping exits. */}
                <ChatDockPhoneSwitcher />
                <AnimatePresence
                  key={lineListOpen ? "worker" : "dock"}
                  initial={false}
                >
                  {attachedSlot}
                </AnimatePresence>
                <DockLineList list={lineList} separated={separatedBelow} />
                {rows}
                {queueRow}
              </div>
            </LayoutClusterContextMenu>
          </DockShell>
        </ChatDockPhoneLineProvider>
      </ChatDockPillActionsHostProvider>
    </ChatDockCompactStripProvider>
  );
}

/**
 * The dock's column, which its line and its frame stand in, in the message
 * box's gutter and reading width.
 */
function DockShell(props: {
  readonly onDock: (element: HTMLDivElement | null) => void;
  readonly topSpacing: ChatPinnedStackTopSpacing;
  readonly children: ReactNode;
}): ReactNode {
  const { onDock, topSpacing, children } = props;
  const lead = use(ChatDockRowLeadContext);
  const courierSkin = useCourierSkin();
  const readingWidth = useReadingWidthStyle();
  // The composer below on its one row (a phone on its side keeps the dock
  // visible) takes the narrower gutter, and the frame standing on it takes
  // the same, so the two keep one width.
  const oneRowBelow = use(ComposerFocusLayoutContext);
  return (
    <div
      ref={onDock}
      className={cn("pointer-events-none", dockGutter(oneRowBelow))}
      data-testid="chat-lower-dock"
    >
      <div
        className={cn(
          // No gap: the pill stands on the frame, or on the composer
          // under an empty frame, as a tab on its top-right corner.
          "mx-auto flex w-full flex-col",
          // In the bots view, no fill and no pointer events of its own:
          // the conversation shows, and scrolls, through every part of
          // the dock that is not the line or the frame, each of which
          // paints itself. Every other chat keeps the dock on its own
          // ground.
          courierSkin ? "pointer-events-none" : "pointer-events-auto bg-canvas",
          readingWidth.className,
          // The transcript already leaves a half-rem above the working line.
          (lead === null || topSpacing === "compact") &&
            DOCK_TOP_PADDING[topSpacing],
        )}
        style={{ maxWidth: readingWidth.maxWidth }}
      >
        {children}
      </div>
    </div>
  );
}

const noDockElement = (): void => undefined;

const noQueueAction = (): void => undefined;

/** The queue's controls before the chat can act on them: drawn, inert. */
const OPENING_QUEUE_DOCK = {
  activeTurnStatus: "running",
  canAct: true,
  readOnly: false,
  editingQueueItemId: null,
  scrollRegionMaxHeightClass: lowerScrollRegionMaxHeightClass({
    pinnedStackVisible: false,
    queueVisible: true,
    backgroundVisible: false,
    activeAgentsVisible: false,
    sandboxesVisible: false,
    approvalVisible: false,
  }),
  onQueueLegacyResume: null,
  onQueueEdit: noQueueAction,
  onQueueCancel: noQueueAction,
  onQueueAbortSteer: noQueueAction,
  onQueueReorder: noQueueAction,
  onQueueSteerNow: noQueueAction,
} satisfies Partial<ChatLowerDockProps>;

/**
 * What a chat that waits for its computer says on its box, in the dock's own
 * column.
 */
export function ChatDockStatus(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <DockShell onDock={noDockElement} topSpacing="normal">
      {props.children}
    </DockShell>
  );
}

/** What the dock's Message queue draws from. */
type DockQueueProps = Pick<
  ChatLowerDockProps,
  keyof typeof OPENING_QUEUE_DOCK | "epicId" | "chatId" | "queue"
>;

/**
 * The dock with nothing in it but a bot's working line and the messages
 * queued behind the first one, drawn where the chat's own dock draws them and
 * in the shape Layout gives the Message queue there: a new task's chat before
 * its task opens (`OpeningChatTranscript`), which the chat's own dock replaces.
 */
export function ChatDockLeadLine(props: {
  readonly lead: ChatDockRowLead | null;
  readonly epicId: string;
  readonly chatId: string;
  readonly queued: ReadonlyArray<OpenChatQueuedPromptItem>;
}): ReactNode {
  const { lead, epicId, chatId, queued } = props;
  const queue = useMemo(
    () => ({ status: "running" as const, items: [...queued] }),
    [queued],
  );
  const folded = useRegionValues("messageQueue").size === "chip";
  const model = useChatQueueChip({ queue, hotspotRef: null });
  const chip = folded ? model : null;
  // The chat's own memory of its open list, so the list a person opens here is
  // still open when the chat's own dock takes over.
  const chatKey = chatDockKey(epicId, chatId);
  const storedOpenSection = useChatDockOpenSection(chatKey);
  const toggleSection = useChatDockOpenStore((state) => state.toggleSection);
  const panelId = useId();
  const strip = useMemo<ChatDockCompactStripValue>(
    () => ({
      chips: chip === null ? [] : [chip],
      openSection:
        chip !== null && storedOpenSection === "queue" ? "queue" : null,
      panelId,
      onToggle: (section) => {
        toggleSection(chatKey, section);
      },
    }),
    [chip, storedOpenSection, panelId, toggleSection, chatKey],
  );
  const dock = { ...OPENING_QUEUE_DOCK, epicId, chatId, queue };
  return (
    <ChatDockRowLeadContext value={lead}>
      <ChatDockCompactStripProvider value={strip}>
        <ChatDockStack
          epicId={epicId}
          chatId={chatId}
          snapshotLoaded
          topSpacing="normal"
          attached={
            strip.openSection === null ? null : (
              <DockQueue dock={dock} separated={false} />
            )
          }
          rows={null}
          queueRow={dockQueueRow(
            dock,
            { hotspotRef: null, editing: false, folded },
            false,
          )}
        />
      </ChatDockCompactStripProvider>
    </ChatDockRowLeadContext>
  );
}

/**
 * Marks the frame while a list is open in it: a section's, a worker's or the
 * requests'.
 */
function dockListOpenMark(
  attached: ReactNode,
  lineList: ReactNode,
): "" | undefined {
  return attached !== null || lineList !== null ? "" : undefined;
}

/**
 * The list open below the line in a list's place: the requests' or a
 * worker's, at most one at a time; `null` when neither is.
 */
function dockLineList(
  requests: ChatDockRequestsLine | null,
  lead: ChatDockRowLead | null,
): ReactNode {
  if (requests !== null && requests.list !== null) return requests.list;
  return lead === null ? null : lead.list;
}

/**
 * The line's sections ahead of the dock's own: the open requests, then a bot's
 * chat's worker lists; none when there are neither.
 */
function dockLineSections(
  requests: ChatDockRequestsLine | null,
  lead: ChatDockRowLead | null,
): ReadonlyArray<ChatDockLineSection> {
  const workers = lead === null ? [] : lead.workerSections;
  return requests === null ? workers : [requests.section, ...workers];
}

/** Whether the dock draws its pill: any section's segment. */
function dockPillShown(
  strip: ChatDockCompactStripValue | null,
  lineSections: ReadonlyArray<ChatDockLineSection>,
): boolean {
  if (strip !== null && strip.chips.length > 0) return true;
  return lineSections.length > 0;
}

/**
 * What the pill stands on: the frame while it holds something (an open
 * list, a row, the queue), the composer under an empty frame.
 */
function dockPillJoin(
  attachedSlot: ReactNode,
  lineList: ReactNode,
  separatedBelow: boolean,
): ChatDockPillJoin {
  if (attachedSlot !== null || separatedBelow) return "frame";
  return lineList === null ? "composer" : "frame";
}

/** The frame, square at the corner under the pill. */
function dockFrameClass(pillShown: boolean): string {
  return cn(
    DOCK_FRAME_CLASS,
    "pointer-events-auto",
    // The pill's sides continue the frame's border, at the line's end in
    // either direction. A logical corner would lose to `rounded-t-lg` in the
    // stylesheet's order; the direction variants come after it.
    pillShown && "ltr:rounded-tr-none rtl:rounded-tl-none",
  );
}

/**
 * The presses a pointer-transparent band must not let through: everything that
 * clicks, focuses, selects or opens a menu. The wheel and touch scrolling are
 * not among them, so they still reach the conversation behind the band.
 */
const SWALLOWED_PRESSES = [
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "click",
  "dblclick",
  "auxclick",
  "contextmenu",
] as const;

/**
 * The conversation the line is drawn over: the one in the nearest element
 * around the line that holds one. Where the dock is drawn decides nothing, so
 * a restored draft's dock, drawn in a pane of its own beside the chat's, finds
 * the same conversation as the chat's own dock.
 */
function coveredTranscript(line: HTMLElement): Element | null {
  for (
    let node = line.parentElement;
    node !== null;
    node = node.parentElement
  ) {
    const transcript = node.querySelector("[data-chat-transcript]");
    if (transcript !== null) return transcript;
  }
  return null;
}

/**
 * In the bots view the line takes no pointer, so the wheel and a touch scroll
 * over it still move the conversation behind it. A press there must not reach
 * that conversation, which the opaque line hides: this swallows, before anyone
 * else sees it, a press that lands inside the line's rectangle on something in
 * the conversation the line covers. The pill and anything drawn over the line
 * from elsewhere (a menu, a dialog) answer as usual.
 */
function useLineSwallowsPresses(
  line: HTMLDivElement | null,
  enabled: boolean,
): void {
  useEffect(() => {
    if (line === null || !enabled) return undefined;
    const doc = line.ownerDocument;
    const swallow = (event: MouseEvent): void => {
      // Only a real pointer lands somewhere; a scripted click (a file picker's
      // input, a synthetic test event) carries no place and is left alone.
      if (!event.isTrusted) return;
      const target = event.target;
      if (!(target instanceof Node)) return;
      const box = line.getBoundingClientRect();
      // A line without a box (hidden while empty) covers nothing.
      if (
        box.width === 0 ||
        box.height === 0 ||
        event.clientX < box.left ||
        event.clientX > box.right ||
        event.clientY < box.top ||
        event.clientY > box.bottom
      ) {
        return;
      }
      if (coveredTranscript(line)?.contains(target) !== true) return;
      event.preventDefault();
      event.stopPropagation();
    };
    for (const type of SWALLOWED_PRESSES) {
      doc.addEventListener(type, swallow, true);
    }
    return () => {
      for (const type of SWALLOWED_PRESSES) {
        doc.removeEventListener(type, swallow, true);
      }
    };
  }, [line, enabled]);
}

/**
 * The line: a bot's status text on the left, truncating before it
 * reaches the pill, and the pill at the right end. One line of one height,
 * whether or not the pill is there, so the conversation's inset never moves
 * as segments come and go. Opaque across its whole width, so no message shows
 * beside or under it, and in the bots view no pointer of its own outside the
 * pill, so the wheel over the status text still scrolls the conversation
 * (`useLineSwallowsPresses` keeps presses there off it). The status keeps a
 * readable minimum while it has words, and the pill's segments scroll before
 * it gives that up. A phone's one chip and its arrows do not scroll, so on a
 * screen too narrow for both the text gives way to them. Hidden when it holds
 * nothing; the strip stays mounted with the dock either way, since its arrival
 * latch is what keeps a chat opening from ringing every segment it opens with.
 */
function ChatDockLine(props: {
  readonly lead: ChatDockRowLead | null;
  readonly sections: ReadonlyArray<ChatDockLineSection>;
  readonly join: ChatDockPillJoin;
  /** The bots view, where the line lets the pointer through. */
  readonly passThrough: boolean;
  readonly snapshotLoaded: boolean;
  readonly onSettled: () => void;
}): ReactNode {
  const { lead } = props;
  const [line, setLine] = useState<HTMLDivElement | null>(null);
  useLineSwallowsPresses(line, props.passThrough);
  return (
    <div
      ref={setLine}
      data-testid="chat-dock-chip-row"
      className="flex h-7 min-w-0 items-end justify-end gap-2 bg-canvas empty:hidden"
    >
      {lead === null ? null : (
        <div
          data-testid="chat-dock-line-status"
          className="pointer-events-none flex min-w-0 flex-1 self-center has-[*]:min-w-[min(6rem,100vw-12rem)]"
        >
          {lead.status}
        </div>
      )}
      <ChatDockCompactStrip
        workerSections={props.sections}
        join={props.join}
        snapshotLoaded={props.snapshotLoaded}
        onSettled={props.onSettled}
      />
    </div>
  );
}

/**
 * The open requests' list or a bot's chat's open worker list, where a
 * section's list opens: one list at a time, so it and the attached slot never
 * draw together. It draws the rule under itself as the slot does, or the pixel
 * the frame's tuck takes.
 */
function DockLineList(props: {
  readonly list: ReactNode;
  readonly separated: boolean;
}): ReactNode {
  if (props.list === null) return null;
  return (
    <div className={props.separated ? "border-b border-border/50" : "pb-px"}>
      {props.list}
    </div>
  );
}

/**
 * Call these as plain functions. Passing `hotspotRef` as a prop here
 * triggers the React compiler's ref-safety check even though it is
 * just a callback.
 */
function dockRows(props: {
  readonly rows: ReadonlyArray<DockRowPlan>;
  readonly separatedBefore: boolean;
  readonly dock: ChatLowerDockProps;
}): ReactNode {
  let separated = props.separatedBefore;
  const nodes: ReactNode[] = [];
  for (const row of props.rows) {
    if (!row.showRow) continue;
    nodes.push(
      dockPanel({
        section: row.section,
        attached: false,
        separated,
        editing: row.hotspot.editing,
        hotspotRef: row.hotspot.hotspotRef,
        dock: props.dock,
      }),
    );
    separated = true;
  }
  return nodes;
}

/**
 * A member is either a pill or a fixed row. Both use the same panel,
 * which reads its presentation from strip context to avoid disagreement.
 */
function dockPanel(props: {
  readonly section: ChatDockPanel;
  readonly attached: boolean;
  readonly separated: boolean;
  readonly editing: boolean;
  readonly hotspotRef: ((node: HTMLElement | null) => void) | null;
  readonly dock: ChatLowerDockProps;
}): ReactNode {
  const { dock } = props;
  const panel = dockPanelContent(props.section, props.separated, dock);
  if (panel === null) return null;
  // No wrapper of its own: the attached panel goes straight into the slot,
  // which already keys the crossfade by section and carries the region, the
  // handle and the height. A `contents` span in between would only be one
  // more box for a `popLayout` ghost to be measured through.
  if (props.attached) return panel;
  return (
    <span
      key={props.section}
      className={props.editing ? "block min-w-0" : "contents"}
      ref={props.hotspotRef}
    >
      {panel}
    </span>
  );
}

function dockPanelContent(
  section: ChatDockPanel,
  separated: boolean,
  dock: ChatLowerDockProps,
): ReactNode {
  if (section === "pullRequests") {
    if (!dock.pullRequests?.length) return null;
    return <ChatPullRequestsPanel items={dock.pullRequests} />;
  }
  if (section === "queue") {
    if (dock.queue.items.length === 0) return null;
    return <DockQueue dock={dock} separated={separated} />;
  }
  if (section === "filesChanged") {
    return (
      <ChatAccumulatedChangesPanel
        restore={dock.restore}
        separated={separated}
        scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
      />
    );
  }
  if (section === "activeAgents") {
    if (dock.selfAgent === null) return null;
    return (
      <ActiveAgentsPanel
        epicId={dock.epicId}
        viewTabId={dock.viewTabId}
        self={dock.selfAgent}
        descendants={dock.activeAgents}
        scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
        separated={separated}
      />
    );
  }
  if (section === "todo" || section === "goal") {
    return pinnedPanel(section, separated, dock);
  }
  if (section === "sandboxes") {
    if (dock.sandboxes.length === 0) return null;
    return (
      <ChatSandboxesPanel
        sandboxes={dock.sandboxes}
        row={dock.sandboxRow}
        scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
        separated={separated}
      />
    );
  }
  // An undefined `backgroundItems` is "the host has not said yet"; the
  // managed-command rows come from a different stream and need not wait on it.
  const items = dock.backgroundItems ?? [];
  return (
    <BackgroundItemsPanel
      items={items}
      epicId={dock.epicId}
      chatId={dock.chatId}
      viewTabId={dock.viewTabId}
      canAct={dock.canAct}
      readOnly={dock.readOnly}
      pendingStopTaskIds={dock.backgroundStopPendingTaskIds}
      stopAllPending={dock.backgroundStopAllPending}
      sessionStopPending={dock.backgroundSessionStopPending}
      turnActive={dock.activeTurnStatus !== null}
      scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
      separated={separated}
      onItemClick={dock.onBackgroundItemClick}
      onStopItem={dock.onBackgroundItemStop}
      onStopAll={dock.onBackgroundItemsStopAll}
      onStopSession={dock.onBackgroundSessionStop}
    />
  );
}

/**
 * Todo's or the Goal's panel: drawn from the chat's snapshot, so nothing
 * before it has landed.
 */
function pinnedPanel(
  section: "todo" | "goal",
  separated: boolean,
  dock: ChatLowerDockProps,
): ReactNode {
  if (!dock.snapshotLoaded) return null;
  if (section === "goal") {
    if (dock.codexGoal === null) return null;
    const viewerOnly = !dock.canAct || dock.readOnly;
    return (
      <ChatCodexGoalPanel
        epicId={dock.epicId}
        chatId={dock.chatId}
        goal={dock.codexGoal}
        canAct={!viewerOnly}
        scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
        separated={separated}
      />
    );
  }
  if (dock.todo === null) return null;
  return (
    <PinnedTodoPanel
      todo={dock.todo}
      turnRunning={dock.activeTurnStatus !== null}
      scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
      separated={separated}
    />
  );
}

/**
 * The Message queue's list, as its full row or its chip's panel. While it
 * lists a message a new task queued before its chat's own queue holds it
 * (`isOpeningQueueItem`), it is drawn as the chat's own and nothing in it acts.
 */
function DockQueue(props: {
  readonly dock: DockQueueProps;
  readonly separated: boolean;
}): ReactNode {
  const { dock } = props;
  const awaitsChat = dock.queue.items.some(isOpeningQueueItem);
  return (
    <div inert={awaitsChat}>
      <ChatDockQueuePanel
        dock={awaitsChat ? { ...dock, canAct: true, readOnly: false } : dock}
        separated={props.separated}
      />
    </div>
  );
}

/**
 * The Message queue, with its full row's fold read from and written to the
 * store per (host, chat) (#2441): the panel unmounts every time the queue
 * drains, and a fold it kept itself came back open with the next queued
 * message.
 *
 * A component of its own, mounted only while the queue holds something, so
 * the tab's host is read where a queue exists - always inside a tab - and not
 * by every dock (a layout-editor picture can draw one with no tab around it).
 */
function ChatDockQueuePanel(props: {
  readonly dock: DockQueueProps;
  readonly separated: boolean;
}): ReactNode {
  const { dock } = props;
  const hostId = useTabHostId();
  const { epicId, chatId } = dock;
  const collapsed = useChatQueueCollapsed(hostId, epicId, chatId);
  const setQueueCollapsed = useChatDockOpenStore(
    (state) => state.setQueueCollapsed,
  );
  const onOpenChange = useCallback(
    (open: boolean) => {
      setQueueCollapsed(hostId, epicId, chatId, !open);
    },
    [hostId, epicId, chatId, setQueueCollapsed],
  );
  return (
    <QueuedMessagePanel
      queue={dock.queue}
      activeTurnStatus={dock.activeTurnStatus}
      canAct={dock.canAct}
      readOnly={dock.readOnly}
      editingQueueItemId={dock.editingQueueItemId}
      scrollRegionMaxHeightClass={dock.scrollRegionMaxHeightClass}
      separated={props.separated}
      open={!collapsed}
      onOpenChange={onOpenChange}
      onEdit={dock.onQueueEdit}
      onCancel={dock.onQueueCancel}
      onAbortSteer={dock.onQueueAbortSteer}
      onReorder={dock.onQueueReorder}
      onLegacyResume={dock.onQueueLegacyResume}
      onSteerNow={dock.onQueueSteerNow}
    />
  );
}
