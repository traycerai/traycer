import {
  createContext,
  memo,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  defaultRangeExtractor,
  measureElement as measureRenderedElement,
  useVirtualizer,
  type Range,
  type Rect,
  type VirtualItem,
  type Virtualizer,
} from "@tanstack/react-virtual";
import { QueryClientContext, type Mutation } from "@tanstack/react-query";
import { Hourglass } from "lucide-react";
import { keepStopsClearOfChip } from "@/components/chat/chat-dock-stop-column";
import { AgentStopButton } from "@/components/chat/agent-stop-button";
import {
  CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
  CHAT_DOCK_LIST_MAX_HEIGHT_CSS,
  useChatDockListFit,
} from "@/components/chat/chat-dock-overlay-list";
import {
  ChatDockLineSegment,
  ChatDockPhoneChip,
  ChatDockPhoneRowLine,
  ChatDockPhoneSwitcher,
} from "@/components/chat/chat-dock-compact-strip";
import {
  ChatDockPhoneLineContext,
  chatDockPillClass,
} from "@/components/chat/chat-dock-compact-context";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  ChatRetirementHoldContext,
  RETIREMENT_HOLD_SHORT,
} from "@/components/chat/composer/chat-retirement-hold-context";
import {
  courierWorkingLineState,
  courierWorkingLineText,
  type CourierWorkingLineState,
} from "@/components/courier/courier-bot-doing";
import { useCourierBotDoing } from "@/components/courier/courier-skin-context";
import {
  NO_WORKER_MODELS,
  overlayWorkerModels,
  PreloadedWorkerModelsContext,
  workerModel,
  type CourierWorker,
  type CourierWorkerLists,
  type WorkerModels,
} from "@/components/courier/courier-worker-lists";
import { PROVIDER_ICON_CONFIG } from "@/components/home/data/harness-icon-map";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { WorkerMark } from "@/components/task-bots/worker-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { displayTitle } from "@/lib/display-title";
import type { AgentRow } from "@/hooks/agent/use-agent-stop-controls";
import { cn } from "@/lib/utils";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import {
  createVirtualRowPinStore,
  usePinnedRowKeys,
  VirtualRowPinContext,
} from "@/components/task-bots/task-panel/task-panel-virtual-row-pins";
import { useTaskChatNameDrag } from "@/components/task-bots/task-panel/use-task-panel-chat-drag";
import { MobileTileOpenTargetContext } from "@/lib/canvas/tile-open/mobile-tile-open-target-context";
import {
  setWorkerListOpen,
  useWorkerListOpen,
  type WorkerList,
} from "@/stores/task-bots/working-agents-open-store";
import { useListensIn } from "@/stores/task-bots/listening-agents-store";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import {
  courierWorkerSections,
  workerSegmentId,
} from "@/components/courier/courier-worker-sections";
import { WorkerModelsReader } from "@/components/courier/worker-models";
import { TabHostContext } from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useHostReachability } from "@/hooks/agent/use-host-reachability";
import { useHostClientFor } from "@/hooks/host/use-host-client-for";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  HostDirectoryReadingContext,
  useHostDirectoryReading,
} from "@/hooks/host/use-host-directory-reading";
import { useStableValue } from "@/hooks/ui/use-stable-value";
import { useMutationStateOf } from "@/hooks/use-mutation-state-of";
import { isUnknownHost } from "@/lib/host/constants";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { agentMutationKeys } from "@/lib/query-keys";

/**
 * The least time one wording of the line stays up, so a turn moving quickly
 * between steps reads as steps rather than flicker.
 */
const COURIER_WORKING_LINE_HOLD_MS = 600;

const LIST_NAMES: Readonly<Record<WorkerList, string>> = {
  working: "Workers working",
  failed: "Workers failed",
};

/**
 * A bot's or a thread's working line where the dock is not drawn (the
 * keyboard's one-row layout, a subagent's conversation): its three parts in
 * one row above the box, the segments in a pill of their own and the open
 * list on a line of its own under them. Where the dock is drawn, the parts
 * stand apart in the dock's line and frame instead (`ChatDockRowLead`).
 */
export function CourierWorkingLine(props: {
  readonly epicId: string;
  /** The bot's or thread's own chat, whose lists these are. */
  readonly chatId: string;
  /**
   * That chat's own agent, which the working list's Stop all stops; `null`
   * before it is known, when nothing is listed.
   */
  readonly self: AgentRow | null;
  readonly workers: CourierWorkerLists;
  /** The chat's own working descendants, each with the host its Stop goes to. */
  readonly stopTargets: ReadonlyArray<AgentRow>;
  /** Whether this chat's own turn is running, or a message is queued to start one. */
  readonly working: boolean;
  /** Whether the line says what the chat is doing. */
  readonly stepShown: boolean;
}) {
  const { epicId, chatId, workers } = props;
  const listId = useId();
  const phone = useIsMobileViewport();
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  useCardFitsPane(card);
  const open = useWorkerListOpen(epicId, chatId);
  const { self } = props;
  // The list asked for, while it has workers to list.
  const shownList = open !== null && workers[open].length > 0 ? open : null;
  const sections = courierWorkerSections({
    epicId,
    chatId,
    workers,
    shownList,
    listId,
  });
  const row = (
    // `contents`, so the line, the pill and the list lay out in the row that
    // holds them: the line takes the slack on the left, the pill stands at
    // the right end, and the list takes a line of its own under them.
    <div
      className="contents"
      data-testid="courier-working-line"
      // On touch each worker's Stop, 20-24px tall, gets a finger-sized hit
      // area.
      data-mobile-shell-touch-scope=""
    >
      <div className="pointer-events-none flex min-w-0 flex-1">
        {props.stepShown ? (
          <CourierWorkingStatus
            working={props.working}
            workers={workers.working.length}
          />
        ) : null}
      </div>
      {sections.length === 0 ? null : (
        <span className={chatDockPillClass("none")}>
          {/* On a phone, one chip here too. */}
          {phone ? (
            <ChatDockPhoneChip sections={sections} wordsShown={false} />
          ) : (
            sections.map((section) => (
              <ChatDockLineSegment
                key={section.key}
                section={section}
                wordsShown={false}
              />
            ))
          )}
        </span>
      )}
      {shownList === null || self === null ? null : (
        // A card of its own, with the phone's switcher over the two lists at
        // its top, no taller than the room its pane has left.
        <div
          ref={setCard}
          className="order-last flex max-h-(--row-card-room) basis-full flex-col overflow-hidden rounded-2xl border border-input bg-card"
        >
          <ChatDockPhoneSwitcher />
          <CourierWorkerList
            epicId={epicId}
            chatId={chatId}
            list={shownList}
            listId={listId}
            workers={workers[shownList]}
            stopTargets={props.stopTargets}
            self={self}
            surface="card"
          />
        </div>
      )}
    </div>
  );
  // On a phone the row's one chip opens one list; the switcher reaches the
  // other.
  return phone ? (
    <ChatDockPhoneRowLine sections={sections}>{row}</ChatDockPhoneRowLine>
  ) : (
    row
  );
}

/** Room kept clear above the row, so its chip is never flush with the pane. */
const ROW_CARD_TOP_GAP_PX = 8;

/**
 * Caps the row's card to the room its pane has left once everything else
 * below the conversation is drawn: with the keyboard up the pane can be under
 * 200px, and a list as tall as it likes would push the row's chip and the
 * switcher off the top of the screen. The list scrolls inside the card.
 */
function useCardFitsPane(card: HTMLDivElement | null): void {
  useLayoutEffect(() => {
    if (card === null) return undefined;
    const pane = card.closest("[data-chat-pane]");
    const surfaces = card.closest("[data-chat-lower-surfaces-overlay]");
    if (pane === null || surfaces === null) return undefined;
    const fit = (): void => {
      // Everything the surfaces draw besides this card, which a capped card
      // does not change.
      const rest =
        surfaces.getBoundingClientRect().height -
        card.getBoundingClientRect().height;
      const room = pane.clientHeight - rest - ROW_CARD_TOP_GAP_PX;
      card.style.setProperty(
        "--row-card-room",
        `${String(Math.max(0, room))}px`,
      );
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(pane);
    observer.observe(surfaces);
    return () => {
      observer.disconnect();
    };
  }, [card]);
}

/**
 * What the chat is doing now ("Thinking", "Running a command", each followed
 * by typing dots), or, once its own turn has ended while its workers work, a
 * still "Waiting on workers"; nothing while it has nothing to say. In the
 * muted text colour, on one line, cut with an ellipsis where the line runs
 * out of room before the pill.
 *
 * It takes no pointer: the line it stands in lets the wheel and a press
 * through to the conversation behind it, and only the pill answers them.
 *
 * Not a live region: a screen reader is not told each step, and reads the
 * line where it stands.
 */
export function CourierWorkingStatus(props: {
  readonly working: boolean;
  /** How many of the chat's workers are working or waiting. */
  readonly workers: number;
}) {
  const botDoing = useCourierBotDoing();
  const retirementHeld = use(ChatRetirementHoldContext);
  const waitingForRetirement = retirementHeld && botDoing !== "stopping";
  const line = useHeldLine(
    courierWorkingLineState({
      working: props.working || waitingForRetirement,
      doing: waitingForRetirement ? "waiting" : botDoing,
      workers: props.workers,
    }),
    props.workers,
  );
  if (line.text === null) return null;
  return (
    <span
      data-testid="courier-working-status"
      data-waiting={line.waiting ? "" : undefined}
      aria-label={waitingForRetirement ? RETIREMENT_HOLD_SHORT : undefined}
      // Muted, as a chat app's typing indicator is: it says the chat is busy
      // without asking to be read.
      className="pointer-events-none flex max-w-full min-w-0 items-center gap-1 px-1.5 py-0.5 text-ui-sm font-medium text-muted-foreground"
    >
      {/* The chat's own work moves: its words, then typing dots after them.
          Waiting on its workers stands still, behind an hourglass. */}
      {line.waiting ? (
        <Hourglass className="size-3 shrink-0" aria-hidden />
      ) : null}
      <span className="min-w-0 truncate">{line.text}</span>
      {line.waiting ? null : (
        <AgentSpinningDots
          className="shrink-0"
          testId={undefined}
          variant="typing"
          restOpacity={STATUS_DOTS_REST_OPACITY}
        />
      )}
    </span>
  );
}

/**
 * How faint the line's typing dots get, at the bottom of their pulse and when
 * motion is reduced. At this floor they keep the same 4.5:1 against the
 * line's background as its words, in both themes, where the app's usual 0.3
 * falls below 2:1; they still pulse, and they stay in the muted colour.
 */
const STATUS_DOTS_REST_OPACITY = 0.9;

type WorkerVirtualizer = Virtualizer<HTMLDivElement, HTMLDivElement>;

/**
 * Short and medium lists mount their rows directly, keeping them free of
 * virtualizer observers; larger lists mount only the visible window and
 * overscan.
 */
const WORKER_LIST_WINDOW_THRESHOLD = 64;
const WORKER_ROW_OVERSCAN = 8;
const WORKER_ROW_ESTIMATE_PX = 32;
const WORKER_ROW_COARSE_ESTIMATE_PX = 44;
const WORKER_LIST_UNMEASURED_WIDTH_PX = 320;
const WORKER_LIST_UNMEASURED_VIEWPORT_PX = 360;

function defaultWorkerRowEstimatePx(): number {
  if (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches
  ) {
    return WORKER_ROW_COARSE_ESTIMATE_PX;
  }
  return WORKER_ROW_ESTIMATE_PX;
}

function observeWorkerListRect(
  instance: WorkerVirtualizer,
  cb: (rect: Rect) => void,
): void | (() => void) {
  const element = instance.scrollElement;
  if (element === null) return;
  const publish = (): void => {
    const width = element.clientWidth || element.offsetWidth;
    const height = element.clientHeight || element.offsetHeight;
    cb({
      width: width > 0 ? width : WORKER_LIST_UNMEASURED_WIDTH_PX,
      height: height > 0 ? height : WORKER_LIST_UNMEASURED_VIEWPORT_PX,
    });
  };
  publish();
  const targetWindow = instance.targetWindow;
  if (
    targetWindow === null ||
    typeof targetWindow.ResizeObserver !== "function"
  ) {
    return;
  }
  const observer = new targetWindow.ResizeObserver(publish);
  observer.observe(element);
  return () => observer.disconnect();
}

function scrollWorkerList(
  offset: number,
  options: {
    readonly adjustments?: number;
    readonly behavior?: "auto" | "smooth" | "instant";
  },
  instance: WorkerVirtualizer,
): void {
  const element = instance.scrollElement;
  if (element === null) return;
  const top = offset + (options.adjustments ?? 0);
  if (typeof element.scrollTo === "function") {
    element.scrollTo({
      top,
      behavior: options.behavior === "smooth" ? "smooth" : "auto",
    });
  }
  if (element.scrollTop === top) return;
  element.scrollTop = top;
  element.dispatchEvent(new Event("scroll"));
}

function measureWorkerRow(
  element: HTMLDivElement,
  entry: ResizeObserverEntry | undefined,
  instance: WorkerVirtualizer,
): number {
  const measured = measureRenderedElement(element, entry, instance);
  if (measured > 0) return measured;
  const index = instance.indexFromElement(element);
  return index < 0
    ? WORKER_ROW_ESTIMATE_PX
    : instance.options.estimateSize(index);
}

function sameActiveWorkerIds(
  left: ReadonlyArray<string> | null,
  right: ReadonlyArray<string> | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (left.length !== right.length) return false;
  return left.every((id, index) => id === right[index]);
}

function WorkerSpacer(props: { readonly height: number }): ReactNode {
  return (
    <div
      aria-hidden="true"
      className="col-span-full overflow-hidden"
      style={{ height: props.height }}
    />
  );
}

const WORKER_STOP_PADDING = "pr-[calc(0.25rem+var(--worker-stop-inset,0px))]";

function WorkerStopColumnSizer(): ReactNode {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "pointer-events-none invisible col-span-full grid h-0 grid-cols-subgrid overflow-hidden pl-2.5",
        WORKER_STOP_PADDING,
      )}
    >
      <span />
      <span />
      <span />
      <span className="inline-flex">
        <span className="inline-flex shrink-0 border border-transparent px-2">
          <span className="size-3" />
        </span>
      </span>
    </div>
  );
}

interface CourierWorkerListProps {
  readonly epicId: string;
  readonly chatId: string;
  readonly list: WorkerList;
  readonly listId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly stopTargets: ReadonlyArray<AgentRow>;
  /** The chat's own agent, which Stop all stops together with its workers. */
  readonly self: AgentRow;
  /**
   * What the list is drawn on: the row's own card, or the dock's frame. Stop
   * all's row is painted as it, so rows scrolling under it do not show.
   */
  readonly surface: WorkerListSurface;
}

/** One reading of the computers for the open list and every row in it. */
function WorkerHostDirectoryScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const inherited = use(HostDirectoryReadingContext);
  const queryClient = use(QueryClientContext);
  if (inherited !== null || queryClient === undefined) {
    return props.children;
  }
  return <LiveHostDirectoryScope>{props.children}</LiveHostDirectoryScope>;
}

function LiveHostDirectoryScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const reading = useHostDirectoryReading(true);
  return (
    <HostDirectoryReadingContext value={reading}>
      {props.children}
    </HostDirectoryReadingContext>
  );
}

interface WorkerStopAvailability {
  readonly tabHostId: string;
  readonly localEnabled: boolean;
  readonly enabledRemoteHostIds: ReadonlySet<string>;
  readonly pendingTargetKeys: ReadonlySet<string>;
}

const NO_STRING_SET: ReadonlySet<string> = new Set();
const NO_HOST_IDS: ReadonlyArray<string> = [];
const WorkerStopAvailabilityContext =
  createContext<WorkerStopAvailability | null>(null);

function pendingStopTargetKey(hostId: string, agentId: string): string {
  return `${encodeURIComponent(hostId)}:${agentId}`;
}

function selectMutationKey(mutation: Mutation): readonly unknown[] | undefined {
  return mutation.options.mutationKey;
}

function distinctPendingMoveRemoteHosts(
  tabHostId: string,
  workers: ReadonlyArray<CourierWorker>,
  stopTargets: ReadonlyArray<AgentRow>,
): ReadonlyArray<string> {
  const hostByWorkerId = new Map<string, string>();
  for (const target of stopTargets) {
    hostByWorkerId.set(target.id, target.hostId);
  }
  const remoteHostIds = new Set<string>();
  for (const worker of workers) {
    if (!worker.pendingMove) continue;
    const hostId = hostByWorkerId.get(worker.id);
    if (
      hostId !== undefined &&
      !isUnknownHost(hostId) &&
      hostId !== tabHostId
    ) {
      remoteHostIds.add(hostId);
    }
  }
  return remoteHostIds.size === 0 ? NO_HOST_IDS : [...remoteHostIds].sort();
}

function sameStringSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  if (left === right) return true;
  if (left.size !== right.size) return false;
  for (const item of left) {
    if (!right.has(item)) return false;
  }
  return true;
}

function RemoteHostStopAvailabilityReader(props: {
  readonly hostId: string;
  readonly onEnabledChange: (hostId: string, enabled: boolean) => void;
}): null {
  const { hostId, onEnabledChange } = props;
  const reachability = useHostReachability(hostId);
  const { entries } = useHostDirectoryReading(true);
  const entry = useMemo(
    () => entries?.find((item) => item.hostId === hostId) ?? null,
    [entries, hostId],
  );
  const client = useHostClientFor(entry);
  const enabled = reachability.status === "reachable" && client !== null;
  useLayoutEffect(() => {
    onEnabledChange(hostId, enabled);
    return () => {
      onEnabledChange(hostId, false);
    };
  }, [enabled, hostId, onEnabledChange]);
  return null;
}

function PendingMoveMutationAvailabilityReader(props: {
  readonly epicId: string;
  readonly onPendingKeysChange: (keys: ReadonlySet<string>) => void;
}): null {
  const { epicId, onPendingKeysChange } = props;
  const pendingMutationKeys = useMutationStateOf(
    { mutationKey: agentMutationKeys.stop(), status: "pending" },
    selectMutationKey,
  );
  const pendingTargetKeys = useMemo(() => {
    if (pendingMutationKeys.length === 0) return NO_STRING_SET;
    const keys = new Set<string>();
    for (const key of pendingMutationKeys) {
      if (
        key !== undefined &&
        key.length === 4 &&
        key[0] === "agent.stop" &&
        typeof key[1] === "string" &&
        key[2] === epicId &&
        typeof key[3] === "string"
      ) {
        keys.add(pendingStopTargetKey(key[1], key[3]));
      }
    }
    return keys.size === 0 ? NO_STRING_SET : keys;
  }, [epicId, pendingMutationKeys]);
  useLayoutEffect(() => {
    onPendingKeysChange(pendingTargetKeys);
    return () => {
      onPendingKeysChange(NO_STRING_SET);
    };
  }, [onPendingKeysChange, pendingTargetKeys]);
  return null;
}

function PendingMoveStopAvailabilityReaders(props: {
  readonly epicId: string;
  readonly tabHostId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly stopTargets: ReadonlyArray<AgentRow>;
  readonly onLocalEnabledChange: (enabled: boolean) => void;
  readonly onRemoteHostEnabledChange: (
    hostId: string,
    enabled: boolean,
  ) => void;
  readonly onPendingKeysChange: (keys: ReadonlySet<string>) => void;
}): ReactNode {
  const {
    epicId,
    tabHostId,
    workers,
    stopTargets,
    onLocalEnabledChange,
    onRemoteHostEnabledChange,
    onPendingKeysChange,
  } = props;
  const tabHostClient = useHostClientForHostId(tabHostId);
  const localEnabled = tabHostClient !== null;
  useLayoutEffect(() => {
    onLocalEnabledChange(localEnabled);
    return () => {
      onLocalEnabledChange(true);
    };
  }, [localEnabled, onLocalEnabledChange]);
  const remoteHostIds = useMemo(
    () => distinctPendingMoveRemoteHosts(tabHostId, workers, stopTargets),
    [stopTargets, tabHostId, workers],
  );
  return (
    <>
      <PendingMoveMutationAvailabilityReader
        epicId={epicId}
        onPendingKeysChange={onPendingKeysChange}
      />
      {remoteHostIds.map((hostId) => (
        <RemoteHostStopAvailabilityReader
          key={hostId}
          hostId={hostId}
          onEnabledChange={onRemoteHostEnabledChange}
        />
      ))}
    </>
  );
}

function WorkingStopAvailabilityScope(props: {
  readonly active: boolean;
  readonly epicId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly stopTargets: ReadonlyArray<AgentRow>;
  readonly children: ReactNode;
}): ReactNode {
  const tabHostId = use(TabHostContext);
  const queryClient = use(QueryClientContext);
  const [localEnabled, setLocalEnabled] = useState(true);
  const [enabledRemoteHostIds, setEnabledRemoteHostIds] =
    useState<ReadonlySet<string>>(NO_STRING_SET);
  const [pendingTargetKeys, setPendingTargetKeys] =
    useState<ReadonlySet<string>>(NO_STRING_SET);
  const onRemoteHostEnabledChange = useCallback(
    (hostId: string, enabled: boolean): void => {
      setEnabledRemoteHostIds((previous) => {
        const has = previous.has(hostId);
        if (enabled ? has : !has) return previous;
        const next = new Set(previous);
        if (enabled) next.add(hostId);
        else next.delete(hostId);
        return next.size === 0 ? NO_STRING_SET : next;
      });
    },
    [],
  );
  const onPendingKeysChange = useCallback(
    (nextKeys: ReadonlySet<string>): void => {
      setPendingTargetKeys((previous) =>
        sameStringSet(previous, nextKeys) ? previous : nextKeys,
      );
    },
    [],
  );
  const active =
    props.active && tabHostId !== null && queryClient !== undefined;
  const availability = useMemo((): WorkerStopAvailability | null => {
    if (!active) return null;
    return {
      tabHostId,
      localEnabled,
      enabledRemoteHostIds,
      pendingTargetKeys,
    };
  }, [
    active,
    enabledRemoteHostIds,
    localEnabled,
    pendingTargetKeys,
    tabHostId,
  ]);
  return (
    <WorkerStopAvailabilityContext value={availability}>
      {active ? (
        <PendingMoveStopAvailabilityReaders
          epicId={props.epicId}
          tabHostId={tabHostId}
          workers={props.workers}
          stopTargets={props.stopTargets}
          onLocalEnabledChange={setLocalEnabled}
          onRemoteHostEnabledChange={onRemoteHostEnabledChange}
          onPendingKeysChange={onPendingKeysChange}
        />
      ) : null}
      {props.children}
    </WorkerStopAvailabilityContext>
  );
}

/**
 * The open list. In the dock it fills the frame where a pill's list opens,
 * which draws its outline; where the dock is not drawn it stands in a card of
 * its own on a line under the row. Escape anywhere in it closes it
 * and leaves focus on the segment that opened it, in one press: a worker's
 * title shows a tooltip while it holds focus, and the tooltip's own dismissal
 * of the same key does not keep the list open.
 */
export function CourierWorkerList(props: CourierWorkerListProps): ReactNode {
  const scopeKey = `${props.epicId}\0${props.chatId}\0${props.list}`;
  const trackPendingMoveStops =
    props.list === "working" &&
    props.workers.length > WORKER_LIST_WINDOW_THRESHOLD &&
    props.stopTargets.length > 0 &&
    props.workers.some((worker) => worker.pendingMove);
  return (
    <WorkerHostDirectoryScope>
      <WorkingStopAvailabilityScope
        active={trackPendingMoveStops}
        epicId={props.epicId}
        workers={props.workers}
        stopTargets={props.stopTargets}
      >
        <CourierWorkerListScoped key={scopeKey} {...props} />
      </WorkingStopAvailabilityScope>
    </WorkerHostDirectoryScope>
  );
}

const NO_VIRTUAL_ITEMS: ReadonlyArray<VirtualItem> = [];

function useWorkerListEscape(input: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly epicId: string;
  readonly chatId: string;
  readonly listId: string;
  readonly list: WorkerList;
}): void {
  const { listRef, epicId, chatId, listId, list } = input;
  useEffect(() => {
    const listNode = listRef.current;
    if (listNode === null) return undefined;
    // Listened to on the list alone, so only a key pressed in it closes it; a
    // dialog elsewhere keeps its own Escape.
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      setWorkerListOpen(epicId, chatId, null);
      // Its own segment, or the phone's one chip, which stands for every
      // list: in the dock, or in the row drawn above the box where the dock
      // is not.
      const segment =
        listNode.ownerDocument.getElementById(workerSegmentId(listId, list)) ??
        listNode
          .closest(
            '[data-testid="chat-lower-dock"], [data-testid="courier-working-line"]',
          )
          ?.querySelector("[data-dock-phone-chip]");
      segment?.querySelector("button")?.focus();
    };
    listNode.addEventListener("keydown", onKeyDown);
    return () => {
      listNode.removeEventListener("keydown", onKeyDown);
    };
  }, [listRef, epicId, chatId, listId, list]);
}

interface WorkerFocusContext {
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly stopTargetsById: ReadonlyMap<string, AgentRow> | null;
  readonly stopAvailability: WorkerStopAvailability | null;
}

function isWorkerRowFocusable(
  worker: CourierWorker | undefined,
  context: WorkerFocusContext,
): boolean {
  if (worker === undefined) return false;
  if (!worker.pendingMove) return true;
  const target = context.stopTargetsById?.get(worker.id);
  if (target === undefined) return false;
  const { stopAvailability } = context;
  if (stopAvailability === null) return true;
  const targetHostId = isUnknownHost(target.hostId)
    ? stopAvailability.tabHostId
    : target.hostId;
  const hostEnabled =
    targetHostId === stopAvailability.tabHostId
      ? stopAvailability.localEnabled
      : stopAvailability.enabledRemoteHostIds.has(targetHostId);
  return (
    hostEnabled &&
    !stopAvailability.pendingTargetKeys.has(
      pendingStopTargetKey(targetHostId, target.id),
    )
  );
}

function findNeighborFocusableIndex(
  context: WorkerFocusContext,
  start: number,
  step: -1 | 1,
): number | null {
  for (
    let index = start + step;
    index >= 0 && index < context.workers.length;
    index += step
  ) {
    if (isWorkerRowFocusable(context.workers.at(index), context)) {
      return index;
    }
  }
  return null;
}

function extractPinnedWorkerRange(
  range: Range,
  focusedIndex: number | undefined,
  context: WorkerFocusContext,
  draggedIds: ReadonlySet<string>,
): number[] {
  const base = defaultRangeExtractor(range);
  if (focusedIndex === undefined && draggedIds.size === 0) return base;
  const pinned = new Set<number>(base);
  context.workers.forEach((worker, index) => {
    if (draggedIds.has(worker.id)) pinned.add(index);
  });
  if (focusedIndex === undefined) return sortedIndexes(pinned);
  pinned.add(focusedIndex);
  const before = findNeighborFocusableIndex(context, focusedIndex, -1);
  if (before !== null) pinned.add(before);
  const after = findNeighborFocusableIndex(context, focusedIndex, 1);
  if (after !== null) pinned.add(after);
  return sortedIndexes(pinned);
}

function sortedIndexes(indexes: ReadonlySet<number>): number[] {
  return [...indexes].sort((left, right) => left - right);
}

function resolveFocusedWorkerIndex(
  windowed: boolean,
  focusedWorkerId: string | null,
  workers: ReadonlyArray<CourierWorker>,
): number | undefined {
  if (!windowed || focusedWorkerId === null) return undefined;
  const found = workers.findIndex((worker) => worker.id === focusedWorkerId);
  return found >= 0 ? found : undefined;
}

function activeWorkerIdsForItems(
  windowed: boolean,
  workers: ReadonlyArray<CourierWorker>,
  virtualItems: ReadonlyArray<VirtualItem>,
): ReadonlyArray<string> | null {
  if (!windowed) return null;
  return virtualItems.flatMap((item) => {
    const worker = workers.at(item.index);
    return worker === undefined ? [] : [worker.id];
  });
}

function needsWorkerStopColumnSizer(input: {
  readonly windowed: boolean;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly virtualItems: ReadonlyArray<VirtualItem>;
  readonly stopTargetsById: ReadonlyMap<string, AgentRow> | null;
}): boolean {
  const { windowed, workers, virtualItems, stopTargetsById } = input;
  if (!windowed || stopTargetsById === null || stopTargetsById.size === 0) {
    return false;
  }
  const anyHasStop = workers.some((worker) => stopTargetsById.has(worker.id));
  if (!anyHasStop) return false;
  return !virtualItems.some((item) => {
    const worker = workers.at(item.index);
    return worker !== undefined && stopTargetsById.has(worker.id);
  });
}

function focusedWorkerIdFromTarget(
  container: HTMLElement,
  target: EventTarget | null,
): string | null {
  if (!(target instanceof Element)) return null;
  const row = target.closest<HTMLElement>("[data-worker-id]");
  if (row === null || !container.contains(row)) return null;
  return row.dataset.workerId ?? null;
}

/**
 * The directory's computers by id, without the bot's own (`botHostId`) and
 * those it has no name for: a row names its computer only where that is not
 * the bot's.
 */
function useOtherHostNames(botHostId: string): ReadonlyMap<string, string> {
  const entries = use(HostDirectoryReadingContext)?.entries;
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const { hostId, label } of entries ?? []) {
      const name = hostNameFromLabel(label, hostId);
      if (hostId !== botHostId && name !== UNNAMED_HOST_LABEL) {
        names.set(hostId, name);
      }
    }
    return names;
  }, [botHostId, entries]);
}

function workerHostName(
  hostNames: ReadonlyMap<string, string>,
  worker: CourierWorker,
): string | null {
  return worker.hostId === null ? null : (hostNames.get(worker.hostId) ?? null);
}

function buildDirectWorkerRows(input: {
  readonly epicId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly list: WorkerList;
  readonly models: WorkerModels;
  readonly hostNames: ReadonlyMap<string, string>;
  readonly stopTargetsById: ReadonlyMap<string, AgentRow> | null;
  readonly onOpenWorker: (worker: CourierWorker) => void;
}): ReactNode[] {
  return input.workers.map((worker) => (
    <CourierWorkerRow
      key={worker.id}
      epicId={input.epicId}
      worker={worker}
      list={input.list}
      index={null}
      measure={null}
      model={workerModel(input.models, worker)}
      hostName={workerHostName(input.hostNames, worker)}
      stopTarget={input.stopTargetsById?.get(worker.id) ?? null}
      onOpenWorker={input.onOpenWorker}
    />
  ));
}

function buildWindowedWorkerRows(input: {
  readonly epicId: string;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly list: WorkerList;
  readonly models: WorkerModels;
  readonly hostNames: ReadonlyMap<string, string>;
  readonly stopTargetsById: ReadonlyMap<string, AgentRow> | null;
  readonly onOpenWorker: (worker: CourierWorker) => void;
  readonly virtualItems: ReadonlyArray<VirtualItem>;
  readonly totalSize: number;
  readonly measure: (element: HTMLDivElement | null) => void;
}): ReactNode[] {
  const rows: ReactNode[] = [];
  let cursorPx = 0;
  let previousIndex = -2;
  for (const item of input.virtualItems) {
    const worker = input.workers.at(item.index);
    if (worker === undefined) continue;
    const gapPx = item.index === previousIndex + 1 ? 0 : item.start - cursorPx;
    if (gapPx > 0) {
      rows.push(
        <WorkerSpacer
          key={`spacer-before-${String(item.index)}`}
          height={gapPx}
        />,
      );
    }
    rows.push(
      <CourierWorkerRow
        key={worker.id}
        epicId={input.epicId}
        worker={worker}
        list={input.list}
        index={item.index}
        measure={input.measure}
        model={workerModel(input.models, worker)}
        hostName={workerHostName(input.hostNames, worker)}
        stopTarget={input.stopTargetsById?.get(worker.id) ?? null}
        onOpenWorker={input.onOpenWorker}
      />,
    );
    cursorPx = item.end;
    previousIndex = item.index;
  }
  const trailingPx = input.totalSize - cursorPx;
  if (trailingPx > 0) {
    rows.push(<WorkerSpacer key="spacer-after" height={trailingPx} />);
  }
  return rows;
}

function useWorkerListWindow(input: {
  readonly listRef: RefObject<HTMLDivElement | null>;
  readonly workers: ReadonlyArray<CourierWorker>;
  readonly windowed: boolean;
  readonly focusedWorkerId: string | null;
  readonly stopTargetsById: ReadonlyMap<string, AgentRow> | null;
  readonly stopAvailability: WorkerStopAvailability | null;
  /** The worker being dragged, which stays mounted wherever the list scrolls. */
  readonly draggedIds: ReadonlySet<string>;
}): {
  readonly virtualItems: ReadonlyArray<VirtualItem>;
  readonly totalSize: number;
  readonly measureElement: (element: HTMLDivElement | null) => void;
  readonly activeWorkerIds: ReadonlyArray<string> | null;
  readonly needsStopColumnSizer: boolean;
} {
  const {
    listRef,
    workers,
    windowed,
    focusedWorkerId,
    stopTargetsById,
    stopAvailability,
    draggedIds,
  } = input;
  const focusedIndex = useMemo(
    () => resolveFocusedWorkerIndex(windowed, focusedWorkerId, workers),
    [windowed, focusedWorkerId, workers],
  );
  const focusContext = useMemo(
    (): WorkerFocusContext => ({
      workers,
      stopTargetsById,
      stopAvailability,
    }),
    [workers, stopTargetsById, stopAvailability],
  );
  const extractWorkerRange = useCallback(
    (range: Range): number[] =>
      extractPinnedWorkerRange(range, focusedIndex, focusContext, draggedIds),
    [draggedIds, focusContext, focusedIndex],
  );
  const getScrollElement = useCallback(() => listRef.current, [listRef]);
  const getInitialScrollOffset = useCallback(
    () => listRef.current?.scrollTop ?? 0,
    [listRef],
  );
  const [rowEstimatePx] = useState(defaultWorkerRowEstimatePx);
  const estimateRowSize = useCallback(() => rowEstimatePx, [rowEstimatePx]);
  const getRowKey = useCallback(
    (index: number) => workers.at(index)?.id ?? index,
    [workers],
  );
  // `useVirtualizer` returns fresh function identities each render; this
  // hook memoizes its own derived inputs and row callbacks around it.
  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer<HTMLDivElement, HTMLDivElement>({
    count: windowed ? workers.length : 0,
    enabled: windowed,
    getScrollElement,
    initialOffset: getInitialScrollOffset,
    estimateSize: estimateRowSize,
    getItemKey: getRowKey,
    overscan: WORKER_ROW_OVERSCAN,
    rangeExtractor: extractWorkerRange,
    observeElementRect: observeWorkerListRect,
    measureElement: measureWorkerRow,
    scrollToFn: scrollWorkerList,
    useAnimationFrameWithResizeObserver: true,
    useFlushSync: false,
    initialRect: {
      width: WORKER_LIST_UNMEASURED_WIDTH_PX,
      height: WORKER_LIST_UNMEASURED_VIEWPORT_PX,
    },
  });
  const virtualItems = windowed
    ? virtualizer.getVirtualItems()
    : NO_VIRTUAL_ITEMS;
  const activeWorkerIds = useStableValue(
    activeWorkerIdsForItems(windowed, workers, virtualItems),
    sameActiveWorkerIds,
  );
  const needsStopColumnSizer = needsWorkerStopColumnSizer({
    windowed,
    workers,
    virtualItems,
    stopTargetsById,
  });
  return {
    virtualItems,
    totalSize: windowed ? virtualizer.getTotalSize() : 0,
    measureElement: virtualizer.measureElement,
    activeWorkerIds,
    needsStopColumnSizer,
  };
}

function CourierWorkerListScoped(props: CourierWorkerListProps): ReactNode {
  const { epicId, chatId, list, listId, workers, stopTargets } = props;
  const mobileTarget = use(MobileTileOpenTargetContext);
  // Under the phone's switcher the list is its selected tab's panel, named by
  // that tab.
  const phoneLine = use(ChatDockPhoneLineContext);
  const tab = phoneLine === null ? null : phoneLine.tab;
  const stopAvailability = use(WorkerStopAvailabilityContext);
  const preloaded = use(PreloadedWorkerModelsContext);
  const [fresh, setModels] = useState<WorkerModels>(NO_WORKER_MODELS);
  const models = useMemo(
    () => overlayWorkerModels(preloaded, fresh),
    [preloaded, fresh],
  );
  const hostNames = useOtherHostNames(props.self.hostId);
  const listRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    return list === "working"
      ? keepStopsClearOfChip(listRef.current)
      : undefined;
  }, [list]);
  const [focusedWorkerId, setFocusedWorkerId] = useState<string | null>(null);
  useChatDockListFit(listRef, CHAT_DOCK_LIST_MAX_HEIGHT_CSS);
  useWorkerListEscape({ listRef, epicId, chatId, listId, list });
  const onOpenWorker = useCallback(
    (worker: CourierWorker): void => {
      setWorkerListOpen(epicId, chatId, null);
      openTaskChat(epicId, worker.id, mobileTarget);
    },
    [epicId, chatId, mobileTarget],
  );
  const stopTargetsById = useMemo(
    () =>
      list === "working"
        ? new Map(stopTargets.map((agent) => [agent.id, agent]))
        : null,
    [list, stopTargets],
  );
  const windowed = workers.length > WORKER_LIST_WINDOW_THRESHOLD;
  const [rowPins] = useState(createVirtualRowPinStore);
  const draggedIds = usePinnedRowKeys(rowPins);
  const windowState = useWorkerListWindow({
    listRef,
    workers,
    windowed,
    focusedWorkerId,
    stopTargetsById,
    stopAvailability,
    draggedIds,
  });
  const renderedRows = windowed
    ? buildWindowedWorkerRows({
        epicId,
        workers,
        list,
        models,
        hostNames,
        stopTargetsById,
        onOpenWorker,
        virtualItems: windowState.virtualItems,
        totalSize: windowState.totalSize,
        measure: windowState.measureElement,
      })
    : buildDirectWorkerRows({
        epicId,
        workers,
        list,
        models,
        hostNames,
        stopTargetsById,
        onOpenWorker,
      });
  return (
    <div
      ref={listRef}
      id={listId}
      role={tab === null ? "group" : "tabpanel"}
      aria-label={tab === null ? LIST_NAMES[list] : undefined}
      aria-labelledby={tab ?? undefined}
      data-worker-list={list}
      // On touch each worker's Stop, 20-24px tall, gets a finger-sized hit
      // area.
      data-mobile-shell-touch-scope=""
      onFocusCapture={(event) => {
        const nextWorkerId = focusedWorkerIdFromTarget(
          event.currentTarget,
          event.target,
        );
        setFocusedWorkerId((previous) =>
          previous === nextWorkerId ? previous : nextWorkerId,
        );
      }}
      onBlurCapture={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
          setFocusedWorkerId((previous) =>
            previous === null ? previous : null,
          );
        }
      }}
      // Capped, and in the dock fitted to the room the pane has left, so a
      // long list leaves the conversation, its chip and the message box in
      // view and scrolls on its own. One grid whose columns every row
      // shares (each row is a subgrid of it): the harness icon; the title,
      // taking what is left; the state, as wide as its widest word
      // (`StateWords`) and never as what any row says, so every state starts
      // at one x whatever the states are; and, in the working list, Stop,
      // right after the state, whose column is there on every row so the
      // states do not move when it shows. The outer columns are
      // sized by their content: a row's own padding counts as a margin on its
      // first and last cells, and a fixed column would let it run into the
      // gap.
      className={cn(
        // On touch, where a row may take a second line for its model, a
        // scrollbar that takes room is kept room for while the list does not
        // scroll, so a list that comes to scroll moves no state. Overlay
        // scrollbars take no room.
        "pointer-events-auto grid content-start gap-x-2.5 overflow-y-auto p-1.25 pointer-coarse:[scrollbar-gutter:stable]",
        CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
        list === "working"
          ? "grid-cols-[auto_minmax(0,1fr)_auto_auto]"
          : "grid-cols-[auto_minmax(0,1fr)_auto]",
      )}
    >
      <WorkerModelsReader
        epicId={epicId}
        workers={workers}
        activeWorkerIds={windowState.activeWorkerIds}
        onModels={setModels}
      />
      {list === "working" ? (
        <WorkersStopAll
          epicId={epicId}
          self={props.self}
          surface={props.surface}
        />
      ) : null}
      {windowState.needsStopColumnSizer ? <WorkerStopColumnSizer /> : null}
      <VirtualRowPinContext value={rowPins}>
        {renderedRows}
      </VirtualRowPinContext>
    </div>
  );
}

/**
 * The working list's Stop all, at the top right of the open list as every
 * open list's actions are. It is the Stop all a chat's own agent row has
 * always had (`ActiveAgentsPanel`): one stop of the chat and everything under
 * it, which its host walks and holds to its own rules. Its tooltip says so.
 *
 * On touch it has a row of its own, a finger high, and a clear band under
 * that row: a phone moves a tap that lands on nothing onto the nearest
 * control, so a tap on the top of the first worker's row must not find Stop
 * all within reach.
 *
 * Its row stays at the top while the list scrolls, painted as the list's
 * surface, so a list scrolled part of the way never shows it cut by the top
 * edge.
 */
function WorkersStopAll(props: {
  readonly epicId: string;
  readonly self: AgentRow;
  readonly surface: WorkerListSurface;
}): ReactNode {
  return (
    <div
      className={cn(
        "sticky top-0 z-10 col-span-full flex items-center justify-end pr-[var(--worker-stop-inset,0px)] pointer-coarse:min-h-[calc(44px+0.75rem)] pointer-coarse:pb-3",
        STOP_ALL_SURFACE[props.surface],
      )}
      data-testid="courier-workers-stop-all-row"
    >
      <AgentStopButton
        epicId={props.epicId}
        agentId={props.self.id}
        hostId={props.self.hostId}
        label="Stop all"
        iconOnly={false}
        scope="this bot and its workers"
        testId="courier-workers-stop-all"
      />
    </div>
  );
}

export type WorkerListSurface = "card" | "dock";

/** Stop all's row painted as each surface the list is drawn on. */
const STOP_ALL_SURFACE: Readonly<Record<WorkerListSurface, string>> = {
  card: "bg-card",
  // The dock frame's own fill (`DOCK_FRAME_CLASS`): the canvas under a tint.
  dock: "isolate bg-canvas before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-foreground/3",
};

interface HeldLine {
  /** `null` while the line has nothing to say. */
  readonly text: string | null;
  readonly waiting: boolean;
}

/**
 * The line as drawn: a new wording replaces one that has been up for
 * {@link COURIER_WORKING_LINE_HOLD_MS}, and waits out the rest of that time
 * otherwise, landing on whatever is latest by then. "Working", the line
 * between steps, has to last that long itself before it shows, so the gap
 * between two steps, or between the chat's last step and its wait on its
 * workers, never flashes it.
 *
 * Three exceptions, none of which is a wording to hold. Having nothing to say
 * shows at once, and so does the first wording after it. And the wait goes
 * the moment the last worker does, since it describes the working chip beside
 * it and must never stand without it. Leaving the wait for the chat's own turn
 * waits only the rest of its time, so the muted line does not outlast it.
 */
function useHeldLine(
  state: CourierWorkingLineState,
  workers: number,
): HeldLine {
  const text = courierWorkingLineText(state);
  const waiting = state.kind === "waiting";
  const between = state.kind === "bot" && state.doing === "working";
  const [shown, setShown] = useState<HeldLine>(() => ({ text, waiting }));
  if (
    shown.text !== text &&
    (text === null || shown.text === null || (shown.waiting && workers === 0))
  ) {
    setShown({ text, waiting });
  }
  const shownAtRef = useRef<number | null>(null);
  useEffect(() => {
    shownAtRef.current = Date.now();
  }, [shown.text]);
  const leavingWait = shown.waiting;
  useEffect(() => {
    if (text === shown.text) return undefined;
    const shownAt = shownAtRef.current ?? Date.now();
    const rest = Math.max(
      0,
      COURIER_WORKING_LINE_HOLD_MS - (Date.now() - shownAt),
    );
    const timer = setTimeout(
      () => {
        setShown({ text, waiting });
      },
      between && !leavingWait ? COURIER_WORKING_LINE_HOLD_MS : rest,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [text, waiting, between, shown.text, leavingWait]);
  return shown;
}

const CourierWorkerRow = memo(function CourierWorkerRow(props: {
  readonly epicId: string;
  readonly worker: CourierWorker;
  readonly list: WorkerList;
  readonly index: number | null;
  readonly measure: ((element: HTMLDivElement | null) => void) | null;
  /** The model it runs, by name, once its host has said; else `null`. */
  readonly model: string | null;
  /** The computer it runs on, by name, where that is not the bot's. */
  readonly hostName: string | null;
  /**
   * The worker as this chat could always stop it, with the host its Stop goes
   * to; `null` draws no Stop.
   */
  readonly stopTarget: AgentRow | null;
  readonly onOpenWorker: (worker: CourierWorker) => void;
}) {
  const { epicId, worker, list, index, measure, stopTarget } = props;
  const { model, hostName } = props;
  const name = displayTitle(worker.title, "agent");
  const listensIn = useListensIn(worker.id);
  const title = (
    <>
      {listensIn === null ? null : (
        <ExternalProviderMark provider={listensIn} />
      )}
      <span className="truncate">{name}</span>
    </>
  );
  const press = useRowPress();
  const drag = useTaskChatNameDrag({
    chatId: worker.id,
    hostId: worker.hostId,
    jump: null,
  });
  const dragRef = drag.setNodeRef;
  const bind = useCallback(
    (element: HTMLDivElement | null) => {
      measure?.(element);
      dragRef(element);
    },
    [dragRef, measure],
  );
  return (
    // A row of the list's shared columns. Every cell is at least the row's
    // height and centres its content in it, and the row aligns them at the
    // top: with a mouse a row is one line of one height. On touch the title
    // is one line with the model on a line under it, and the state may take
    // two lines; the row grows to its tallest, never over the next row, and
    // the icon, both first lines and Stop stay level. A touch row is at least 44px
    // and its first line sits in the middle of that, so the 44px a finger gets
    // around its title and its Stop stays inside it: a tap never reaches the
    // next row's worker.
    //
    // A press on the row's open area (anything but its title and Stop) opens
    // the worker, as its title does: see `useRowPress` for what counts as one.
    // It is a pointer's shortcut to the title: the title stays the row's one
    // control for the keyboard and a screen reader, which is why the row
    // itself takes no role, and while the title holds keyboard focus the row
    // lights up as it does under the pointer.
    <div
      ref={bind}
      data-index={index === null ? undefined : index}
      data-worker-id={worker.id}
      role="presentation"
      className={cn(
        "group/agent-row col-span-full grid grid-cols-subgrid items-start rounded-md pl-2.5 hover:bg-foreground/5 has-[[data-worker-open]:focus-visible]:bg-foreground/5",
        list === "working" ? null : "pr-1",
        worker.pendingMove ? undefined : "cursor-pointer",
        drag.cursorClass,
        drag.isDragging && "opacity-60",
      )}
      data-testid="courier-worker-row"
      data-worker-state={workerState(worker, list)}
      onPointerDown={(event) => {
        press.onPointerDown(event);
        if (!inStopCell(event.target)) drag.onPointerDown?.(event);
      }}
      onPointerUp={press.onPointerUp}
      onPointerCancel={press.onPointerCancel}
      onClick={(event) => {
        if (!press.isRowPress(event)) return;
        if (worker.pendingMove) return;
        props.onOpenWorker(worker);
      }}
    >
      <span className={ROW_CELL}>
        <WorkerHarnessIcon harnessId={worker.harnessId} />
      </span>
      <span
        className={cn(
          ROW_CELL,
          // On touch the model takes a line of its own under the name.
          "min-w-0 pointer-coarse:flex-col pointer-coarse:items-start",
          TOUCH_TITLE_PAD,
        )}
      >
        <TooltipWrapper
          label={
            // A worker whose chat is still being moved cannot be opened yet,
            // so its label does not offer to. Its button is disabled and takes
            // no pointer, so the label hangs on a box around it. Either names
            // another computer, which a narrow row cuts.
            worker.pendingMove && hostName === null ? (
              name
            ) : (
              <span className="flex flex-col">
                <span>{name}</span>
                {hostName === null ? null : <span>On {hostName}</span>}
                {worker.pendingMove ? null : <span>Open this worker</span>}
              </span>
            )
          }
          side="top"
          sideOffset={undefined}
          align="start"
        >
          {worker.pendingMove ? (
            <span
              className="flex max-w-full min-w-0 shrink-0"
              data-testid="courier-worker-pending-title"
            >
              {workerTitleButton(title, true, null, () => {
                props.onOpenWorker(worker);
              })}
            </span>
          ) : (
            // The button itself, not a component around it: the tooltip's
            // trigger hands its hover and focus handlers to this element.
            workerTitleButton(title, false, drag.cursorClass, () => {
              props.onOpenWorker(worker);
            })
          )}
        </TooltipWrapper>
        {/* Its model, and its computer where that is not the bot's, after it,
            in quieter text, cut and then gone before the name is cut. */}
        {model === null && hostName === null ? null : (
          <WorkerDetailsText model={model} hostName={hostName} />
        )}
      </span>
      <WorkerStateText worker={worker} list={list} />
      {list === "working" ? (
        <WorkerStopCell epicId={epicId} stopTarget={stopTarget} />
      ) : null}
    </div>
  );
});

/**
 * The working list's last cell: the worker's Stop, or nothing where this chat
 * could not always stop it. Stop's cell is Stop's, at its full height, also
 * while Stop is disabled waiting on its reply (a disabled button takes no
 * pointer, so a second press would land here): a press in it never opens the
 * worker.
 */
function WorkerStopCell(props: {
  readonly epicId: string;
  readonly stopTarget: AgentRow | null;
}): ReactNode {
  const { stopTarget } = props;
  // The inset belongs to the stop cell, outside the row's open and drag area.
  return (
    <span
      className={cn("self-stretch cursor-default", WORKER_STOP_PADDING)}
      data-row-control=""
    >
      {stopTarget === null ? null : (
        <span
          className={cn(
            ROW_CELL,
            "opacity-0 transition-opacity group-hover/agent-row:opacity-100 group-focus-within/agent-row:opacity-100 pointer-coarse:opacity-100",
          )}
        >
          <AgentStopButton
            epicId={props.epicId}
            agentId={stopTarget.id}
            hostId={stopTarget.hostId}
            label="Stop"
            iconOnly
            scope={null}
            testId={undefined}
          />
        </span>
      )}
    </span>
  );
}

/**
 * The worker's title, opening its chat. One line, cut with an
 * ellipsis where it runs out of room; the whole name is its tooltip and what a
 * screen reader reads.
 */
function workerTitleButton(
  title: ReactNode,
  disabled: boolean,
  cursorClass: string | null,
  onOpen: () => void,
): ReactNode {
  return (
    <Button
      type="button"
      variant="ghost"
      size="inline-xs"
      className={cn("max-w-full min-w-0 shrink-0 justify-start", cursorClass)}
      disabled={disabled}
      onClick={onOpen}
      data-worker-open=""
    >
      {title}
    </Button>
  );
}

/**
 * The worker's model, and its computer where that is not the bot's, in the
 * state column's quiet text.
 *
 * With a mouse it follows the name on its line. The name does not shrink for
 * it: it takes the room the name leaves, cut with an ellipsis, and where that
 * room is under a few characters it is not shown at all. Its box is one line
 * high and clips: the text wraps onto a second line there, past an empty
 * anchor on the first, rather than show a sliver. Its gap sits inside that
 * box, so once it is gone the name may use the whole cell. Its 1px padding
 * matches the title button's border, so the two lines of text sit level.
 *
 * On touch, where the name has one line and no tooltip, it has a line of its
 * own under the name, as wide as the cell and cut with an ellipsis, so every
 * worker's details show; its 1px inset matches the name's under the button's
 * border.
 */
function WorkerDetailsText(props: {
  readonly model: string | null;
  readonly hostName: string | null;
}): ReactNode {
  const { model, hostName } = props;
  return (
    <span className="flex h-[calc(1rem+2px)] min-w-0 flex-wrap gap-y-2 overflow-hidden py-px pointer-coarse:h-auto pointer-coarse:max-w-full pointer-coarse:px-px pointer-coarse:py-0">
      <span className="h-4 w-0 pointer-coarse:hidden" aria-hidden />
      <span
        className="ml-1.5 h-4 max-w-max min-w-10 flex-1 basis-0 truncate text-ui-xs text-muted-foreground pointer-coarse:ml-0 pointer-coarse:min-w-0 pointer-coarse:basis-auto"
        data-testid="courier-worker-details"
      >
        {model === null ? null : (
          <span data-testid="courier-worker-model">{model}</span>
        )}
        {model === null || hostName === null ? null : " · "}
        {hostName === null ? null : (
          <span data-testid="courier-worker-host">{hostName}</span>
        )}
      </span>
    </span>
  );
}

/** What a press on a worker's row is not the row's own on. */
const ROW_CONTROL_SELECTOR =
  "button, a, input, [role='button'], [data-row-control]";

/**
 * How far a mouse or a pen may move between press and release and still
 * click a row.
 */
const ROW_PRESS_SLOP_PX = 4;

/**
 * Whether a pointer event on a worker's row is on the row's open area: inside
 * the row's own DOM (not bubbled through React from something portalled out
 * of it), not on a control or Stop's cell, and not under an open tooltip. The
 * app lets a click through a tooltip to what it covers, and a tooltip hangs
 * over the row above; a press aimed at the hint does not open that row.
 */
function onRowOpenArea(event: ReactPointerEvent<HTMLDivElement>): boolean {
  const { target } = event;
  if (!(target instanceof Element)) return false;
  if (!event.currentTarget.contains(target)) return false;
  if (target.closest(ROW_CONTROL_SELECTOR) !== null) return false;
  return !underOpenTooltip(target.ownerDocument, event.clientX, event.clientY);
}

/** A press on Stop's cell stops a worker; it never picks up the row. */
function inStopCell(target: EventTarget): boolean {
  return (
    target instanceof Element && target.closest("[data-row-control]") !== null
  );
}

function underOpenTooltip(doc: Document, x: number, y: number): boolean {
  for (const tooltip of doc.querySelectorAll('[data-slot="tooltip-content"]')) {
    const box = tooltip.getBoundingClientRect();
    if (x >= box.left && x <= box.right && y >= box.top && y <= box.bottom) {
      return true;
    }
  }
  return false;
}

/**
 * Decides a row's open on the press, not on the click: a click lands on the
 * nearest element both its press and its release were in, so a press that
 * began on Stop and was let go of on the row, or a drag across the row's
 * text, would otherwise arrive as a click on the row. The row opens only for
 * a primary press that began on its open area and was let go of there, with
 * a mouse that stayed within {@link ROW_PRESS_SLOP_PX} (a finger that moves
 * further is a scroll, which the browser cancels). A click with no press of
 * its own (the keyboard, on the title) is never the row's.
 */
function useRowPress(): {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerCancel: () => void;
  readonly isRowPress: (event: MouseEvent<HTMLDivElement>) => boolean;
} {
  const pressRef = useRef<{
    readonly x: number;
    readonly y: number;
    readonly mouse: boolean;
  } | null>(null);
  return {
    onPointerDown: (event) => {
      pressRef.current =
        event.button === 0 && onRowOpenArea(event)
          ? {
              x: event.clientX,
              y: event.clientY,
              mouse: event.pointerType !== "touch",
            }
          : null;
    },
    onPointerUp: (event) => {
      if (!onRowOpenArea(event)) pressRef.current = null;
    },
    onPointerCancel: () => {
      pressRef.current = null;
    },
    isRowPress: (event) => {
      const press = pressRef.current;
      pressRef.current = null;
      if (press === null) return false;
      if (!press.mouse) return true;
      return (
        Math.hypot(event.clientX - press.x, event.clientY - press.y) <=
        ROW_PRESS_SLOP_PX
      );
    },
  };
}

/**
 * A cell of a worker's row: the row's height, its content centred in it. With
 * a mouse that is the dock's own row height (`min-h-8`, as every list in the
 * dock), so it scales with the app's text size. On touch it is 44 CSS pixels
 * at any text size: the 44px a finger gets around a control is measured in
 * pixels, and a row any shorter would let it reach the next row's.
 */
const ROW_CELL = "flex min-h-8 items-center pointer-coarse:min-h-[44px]";

/**
 * On touch, the padding that puts a cell's first 1rem line in the middle of
 * the row's first 44px, level with the cells {@link ROW_CELL} centres.
 */
const TOUCH_FIRST_LINE_PAD = "pointer-coarse:py-[calc((44px-1rem)/2)]";

/**
 * {@link TOUCH_FIRST_LINE_PAD} for the title, less the 1px border its button
 * draws around its line, so its text sits level with the state's.
 */
const TOUCH_TITLE_PAD = "pointer-coarse:py-[calc((44px-1rem)/2-1px)]";

/**
 * The width of the typing dots (three 0.1875rem dots, 2.5px apart, as
 * `.working-dots` in index.css draws them), for a spacer that stands where
 * they would at every text size.
 */
const TYPING_DOTS_WIDTH = "w-[calc(0.5625rem+5px)]";

/** The worker's harness, or the worker mark where it names none this app draws. */
function WorkerHarnessIcon(props: { readonly harnessId: string | null }) {
  const { harnessId } = props;
  if (harnessId !== null && Object.hasOwn(PROVIDER_ICON_CONFIG, harnessId)) {
    return <HarnessIcon harnessId={harnessId} className="size-4 shrink-0" />;
  }
  return <WorkerMark className="size-4 shrink-0" />;
}

/**
 * A row's state cell: its first line level with the row's other cells (a 1rem
 * line padded to the row's 2rem, or to 44px on touch), its text starting at
 * the column's start so every row's state starts at one x.
 */
const STATE_CELL = cn(
  "flex min-w-0 items-start py-2 text-ui-xs",
  TOUCH_FIRST_LINE_PAD,
);

/**
 * What a row says of its worker, in the state column: in the working list,
 * typing dots and "Working" while it is in a turn, else "Waiting"; in the
 * failed list, "Failed". Never the step a worker is on: only a bot's own line
 * names that.
 */
function WorkerStateText(props: {
  readonly worker: CourierWorker;
  readonly list: WorkerList;
}) {
  const state = workerState(props.worker, props.list);
  if (state === "failed") {
    return (
      <span className={cn(STATE_CELL, "text-destructive")}>
        <small className="min-w-0 truncate text-ui-xs">Failed</small>
      </span>
    );
  }
  if (state === "waiting") {
    return (
      <span className={cn(STATE_CELL, "gap-1.5 text-muted-foreground")}>
        {/* Where a working row's typing dots stand, so its word lines up
            with theirs. */}
        <span className={cn(TYPING_DOTS_WIDTH, "shrink-0")} aria-hidden />
        <StateWords>
          <small className={STATE_WORDS}>Waiting</small>
        </StateWords>
      </span>
    );
  }
  return (
    <span className={cn(STATE_CELL, "gap-1.5 text-muted-foreground")}>
      <span className="flex h-4 shrink-0 items-center">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant="typing"
        />
      </span>
      <StateWords>
        <small className={STATE_WORDS}>Working</small>
      </StateWords>
    </span>
  );
}

/**
 * The state's words, in a box as wide as the wider of the two words the
 * working list says ("Working", "Waiting") and no wider: the shown word
 * counts for no width (`contain: inline-size`), so the column keeps one width
 * whichever word its rows say. The two words are drawn invisibly by the box's
 * own pseudo-elements, so they are no text of the row.
 */
function StateWords(props: { readonly children: ReactNode }): ReactNode {
  return (
    <span className="grid min-w-0 flex-1 text-ui-xs before:invisible before:col-start-1 before:row-start-1 before:h-0 before:content-['Working'] after:invisible after:col-start-1 after:row-start-1 after:h-0 after:content-['Waiting']">
      {props.children}
    </span>
  );
}

const STATE_WORDS =
  "col-start-1 row-start-1 min-w-0 truncate text-ui-xs [contain:inline-size]";

function workerState(
  worker: CourierWorker,
  list: WorkerList,
): "working" | "waiting" | "failed" {
  if (list === "failed") return "failed";
  return worker.activity === "working" ? "working" : "waiting";
}
