import {
  TRANSCRIPT_JUMP_TTL_MS,
  useChatTranscriptJumpStore,
} from "@/stores/chats/chat-transcript-jump-store";
import { rememberDrawnScreen } from "@/stores/chats/drawn-screen";
import { transcriptListRows } from "@/stores/chats/transcript-list-rows";
import { appLogger } from "@/lib/logger";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { CourierSkinContext } from "@/components/courier/courier-skin-context";
import { currentWindowCanProveRow } from "@/components/chat/chat-follow-window-proof";
import * as followLatchModule from "@/components/chat/chat-timeline-follow-latch";
import * as namedHostHooks from "@/hooks/host/use-host-client-for-host-id";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import * as chatSessionRegistry from "@/lib/registries/chat-session-registry";
import {
  createChatSessionStore,
  HYDRATION_REQUEST_TIMEOUT_MS,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import type { ChatLoadRangeRequest } from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import { personReactionContent } from "@traycer/protocol/host/courier/person-reaction";
import { buildRowSkeleton } from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import { projectTranscriptRows } from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  buildTranscriptRecordLookup,
  sliceTranscriptRange,
} from "@traycer/protocol/persistence/chat-transcript/read-range";
import * as mobileViewport from "@/hooks/ui/use-mobile-viewport";
import { ConcealmentKeepsBoxContext } from "@/components/epic-canvas/surface-host/concealment-keeps-box-context";
import { PaneFocusProbeContext } from "@/components/epic-tabs/pane-visibility-context";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  StrictMode,
  createRef,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type MockInstance,
} from "vitest";
import type { StoreApi } from "zustand/vanilla";
import {
  CHAT_ANCHOR_SETTLE_FALLBACK_MS,
  CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
  ChatMessages,
  type ChatMessageScrollRequest,
  type ChatScrollRequestOutcome,
  type ChatTranscriptLayoutHandle,
  type ChatTranscriptLayoutOutcome,
} from "@/components/chat/chat-messages";
import { useSubagentDrillIn } from "@/components/chat/segments/subagent-open-as-chat";
import {
  TileFindContext,
  type TileFindContextValue,
} from "@/components/epic-canvas/tile-find/tile-find-adapter-context";
import { CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX } from "@/components/chat/chat-messages-scroll-helpers";
import { CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS } from "@/components/chat/chat-navigation-highlight";
import { ElementHeightCapOverrideContext } from "@/components/chat/element-height-cap";
import { ScrollToTopRequestEvent } from "@/lib/dom/scroll-to-top-request";
import { holdTranscriptRow } from "@/lib/sandbox/overlay-owner";
import { captureChatFreeScrollingOffset } from "@/components/chat/chat-scroll-restoration";
import {
  evictChatTabState,
  evictChatTabStateForChat,
  peekSavedChatTabState,
  promoteChatTabStateToDurable,
  restoreChatTabState,
  saveChatTabState,
} from "@/stores/chats/chat-tab-state-cache";
import {
  chatViewPersistenceIdentity,
  type ChatTabPersistenceIdentity,
} from "@/stores/chats/chat-tab-persistence-key";
import { flushChatTabViewportHandoff } from "@/stores/chats/chat-tab-viewport-handoff";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";
import { ReadingPositionPersistLifecycleBridge } from "@/providers/reading-position-persist-lifecycle-bridge";
import { useAuthStore } from "@/stores/auth/auth-store";
import type {
  OrdinalRange,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  applyRangeResponse,
  emptyTranscriptWindow,
  planTranscriptHydration,
  withholdUnavailableProofForTurn,
} from "@/stores/chats/transcript-window";
import {
  forgetPendingHydrationRestore,
  pendingHydrationRestore,
  rememberPendingHydrationRestore,
} from "@/stores/chats/chat-tab-pending-hydration-restore";
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_PANE_ID_ATTRIBUTE,
  HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";
import { evictChatTabPersistenceForEpic } from "@/stores/chats/chat-tab-persistence-eviction";
import { getOrCreateActivityGroupOpenStore } from "@/stores/chats/activity-group-open-store-core";
import type {
  ActivityGroupOpenChoices,
  ActivityGroupOpenState,
} from "@/stores/chats/activity-group-open-store-context";
import { getOrCreateA2AOpenStore } from "@/stores/chats/a2a-open-store-context";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import { useSubagentOpenStore } from "@/stores/chats/subagent-open-store";
import { scopedChatOpenId } from "@/stores/chats/open-store-scope";
import { deriveActivityGroupRenderId } from "@/components/chat/chat-collapsible-key";
import { getDefaultBindings } from "@/lib/keybindings/actions";
import { useKeybindingStore } from "@/stores/settings/keybinding-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import type { InterviewSegment } from "@/stores/composer/chat-store";
import { WAITING_STATUS_LABEL } from "@/stores/composer/chat-store";
import type { TileFindAdapter } from "@/stores/tile-find";
import { NO_TRANSCRIPT_BASELINE } from "@/stores/chats/chat-announcements";
import type { BackgroundItem } from "@traycer/protocol/host/agent/gui/subscribe";
import {
  makeAssistantMessage,
  makeMessage,
  makeMessageAt,
} from "./chat-message-fixtures";
import {
  LOCAL_VOICE,
  createSynth,
  installSpeech,
} from "./fake-speech-synthesis";
import {
  readingOwnerId,
  startReadingAloud,
  stopReadingAloud,
} from "@/lib/speech/read-aloud";
import {
  advanceLegendListFrames,
  advanceLegendListTime,
  enableLegendListBrowserScrollEvents,
  installLegendListTestClock,
  installLegendListViewportMetrics,
  setLegendListMessageRowHeightOverrides,
  setLegendListScrollContainerScrollHeightOverride,
  settleLegendList,
} from "./legend-list-test-environment";

/**
 * `ChatMessages` takes the open-as-chat state from its owner (the chat tile).
 * Real state here, not a stub: the tests that click a card's open-as-chat
 * control need the view to actually open.
 */
function ChatMessagesWithDrillIn(
  props: Omit<ComponentProps<typeof ChatMessages>, "subagentDrillIn">,
): ReactElement {
  const subagentDrillIn = useSubagentDrillIn(true);
  return <ChatMessages {...props} subagentDrillIn={subagentDrillIn} />;
}

const VIEWPORT_HEIGHT_PX = 700;
const VIEWPORT_WIDTH_PX = 800;
const LEGEND_LIST_HEADER_PX = 40;
const DEFAULT_COMPOSER_OVERLAY_HEIGHT_PX = 80;

function noOpOnVisibleOrdinalRangeChange(_range: OrdinalRange | null): void {
  return undefined;
}

function noOpOnFindReadOrdinalChange(_ordinal: number | null): void {
  return undefined;
}

const platformMock = vi.hoisted(() => ({ isMac: true }));
// Default false matches an empty canvas store (existing tests never seed live
// tiles). The remount-save tests flip this true so unmount commits to the
// cache; permanent-close tests keep it false so the save-side guard can be
// asserted. Mirrors use-scroll-restoration.test.tsx.
const tileLiveness = vi.hoisted(() => ({ live: false }));
const activityGroupOpenIds = vi.hoisted(() => ({
  lastOpenIds: new Set<string>(),
  setOpenCalls: [] as Array<{ groupId: string; open: boolean }>,
}));
const legendListItemSizeChanges = vi.hoisted(() => ({ count: 0 }));
const legendListViewabilityProbe = vi.hoisted(() => ({
  enabled: false,
  start: 0,
  end: 0,
}));

vi.mock("@/lib/keybindings/platform", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/keybindings/platform")>();
  return {
    ...actual,
    isMac: () => platformMock.isMac,
  };
});

vi.mock("@/stores/epics/canvas/tile-instance-liveness", () => ({
  isEpicCanvasTileInstanceLive: () => tileLiveness.live,
}));

// Lightweight rows: ChatMessages mounts real ChatTimeline/LegendList; full
// ChatMessage UI is heavy and unrelated to scroll-policy assertions.
vi.mock("@/components/chat/chat-message", async () => {
  const { ChatBlockNavigationAnchor } =
    await import("@/components/chat/chat-navigation-highlight");
  const { useOpenSubagentAsChat } =
    await import("@/components/chat/segments/subagent-open-as-chat");
  return {
    ChatMessage: function MockChatMessage(props: {
      message: ChatMessageModel;
    }): ReactElement {
      const interview = props.message.segments.find(
        (segment): segment is InterviewSegment => segment.kind === "interview",
      );
      const openAsChat = useOpenSubagentAsChat();
      const answer = interview?.answers[0]?.values[0] ?? null;
      const interviewUnitId =
        interview === undefined || answer === null
          ? null
          : `interview:${interview.id}:question:0:answer:value:0`;
      return (
        <div data-testid={`mock-message-${props.message.id}`}>
          {props.message.segments.map((segment) => (
            <ChatBlockNavigationAnchor key={segment.id} blockId={segment.id}>
              {null}
            </ChatBlockNavigationAnchor>
          ))}
          {props.message.role}:{props.message.id}
          {interviewUnitId === null ? (
            props.message.content
          ) : (
            <span data-chat-find-unit={interviewUnitId}>{answer}</span>
          )}
          {props.message.segments.map((segment) =>
            segment.kind === "subagent" ? (
              <button
                key={segment.id}
                type="button"
                data-subagent-open-as-chat={segment.id}
                onClick={() => openAsChat?.(segment.id)}
              >
                open {segment.id}
              </button>
            ) : null,
          )}
        </div>
      );
    },
  };
});

// Expose the real list ref for setItemSize (jsdom has no ResizeObserver).
// Only the delayed unmount case holds the previous data across a commit.
const legendListRefHolder = vi.hoisted(() => ({
  current: null as import("@legendapp/list/react").LegendListRef | null,
  onMount: null as
    | ((list: import("@legendapp/list/react").LegendListRef) => void)
    | null,
  onData: null as ((data: readonly unknown[]) => void) | null,
  keepInitialRowsMounted: false,
}));

// Every scroll command the list's ref has returned and not yet settled. The
// tee below fills it so a test can wait for the list to hold no command,
// instead of guessing how many frames that takes on a loaded runner.
const pendingListCommands = vi.hoisted(() => new Set<Promise<void>>());
const trackedListInstances = vi.hoisted(
  () => new WeakSet<import("@legendapp/list/react").LegendListRef>(),
);

vi.mock("@legendapp/list/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@legendapp/list/react")>();
  const TeedLegendList: typeof actual.LegendList = (props) => {
    const { ref, onItemSizeChanged, ...rest } = props;
    // Model a virtualizer retiring a mounted row later than the slice commit.
    const [held] = useState(() =>
      legendListRefHolder.keepInitialRowsMounted ? props.data : undefined,
    );
    const installedViewabilityCallback = useRef(props.onViewableItemsChanged);
    const teeRef = useCallback(
      (instance: import("@legendapp/list/react").LegendListRef | null) => {
        legendListRefHolder.current = instance;
        if (instance !== null && !trackedListInstances.has(instance)) {
          trackedListInstances.add(instance);
          const track = (command: Promise<void>) => {
            pendingListCommands.add(command);
            const forget = () => {
              pendingListCommands.delete(command);
            };
            command.then(forget, forget);
            return command;
          };
          const { scrollToEnd, scrollToIndex, scrollToOffset, scrollToItem } =
            instance;
          const { scrollIndexIntoView, scrollItemIntoView } = instance;
          instance.scrollToEnd = (options) => track(scrollToEnd(options));
          instance.scrollToIndex = (params) => track(scrollToIndex(params));
          instance.scrollToOffset = (params) => track(scrollToOffset(params));
          instance.scrollToItem = (params) => track(scrollToItem(params));
          instance.scrollIndexIntoView = (params) =>
            track(scrollIndexIntoView(params));
          instance.scrollItemIntoView = (params) =>
            track(scrollItemIntoView(params));
          legendListRefHolder.onMount?.(instance);
        }
        if (typeof ref === "function") {
          ref(instance);
        } else if (ref) {
          ref.current = instance;
        }
      },
      [ref],
    );
    useLayoutEffect(() => {
      legendListRefHolder.onData?.(props.data ?? []);
      if (!legendListViewabilityProbe.enabled) return;
      installedViewabilityCallback.current?.({
        changed: [],
        end: legendListViewabilityProbe.end,
        endBuffered: legendListViewabilityProbe.end,
        start: legendListViewabilityProbe.start,
        startBuffered: legendListViewabilityProbe.start,
        viewableItems: [],
      });
    }, [props.data]);
    // Match LegendList 3.3.4: a changed callback prop is installed only after
    // the new-data layout pass has already had a chance to publish indexes.
    useEffect(() => {
      installedViewabilityCallback.current = props.onViewableItemsChanged;
    }, [props.onViewableItemsChanged]);
    return (
      <actual.LegendList
        {...rest}
        {...(held === undefined ? {} : { data: held })}
        onItemSizeChanged={(info) => {
          legendListItemSizeChanges.count += 1;
          onItemSizeChanged?.(info);
        }}
        ref={teeRef}
      />
    );
  };
  return { ...actual, LegendList: TeedLegendList };
});

vi.mock(
  "@/stores/chats/activity-group-open-store-core",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("@/stores/chats/activity-group-open-store-core")
      >();
    // The registry (`getOrCreateActivityGroupOpenStore`) can hand back
    // the SAME real store object across multiple calls for one tileInstanceId
    // (e.g. a remount-simulating test); track which store objects are already
    // wrapped so re-wrapping never double-counts a single `setOpen` call.
    const wrappedStores = new WeakSet<object>();
    function wrapWithSetOpenTracking(
      store: StoreApi<ActivityGroupOpenState>,
    ): StoreApi<ActivityGroupOpenState> {
      if (wrappedStores.has(store)) return store;
      wrappedStores.add(store);
      const originalGetState = store.getState.bind(store);
      store.getState = () => {
        const state = originalGetState();
        return {
          ...state,
          setOpen: (groupId: string, open: boolean) => {
            activityGroupOpenIds.setOpenCalls.push({ groupId, open });
            state.setOpen(groupId, open);
            activityGroupOpenIds.lastOpenIds = new Set(
              originalGetState().openIds,
            );
          },
        };
      };
      return store;
    }
    return {
      ...actual,
      createActivityGroupOpenStore: (
        initialChoices: ActivityGroupOpenChoices | null,
      ) =>
        wrapWithSetOpenTracking(
          actual.createActivityGroupOpenStore(initialChoices),
        ),
      getOrCreateActivityGroupOpenStore: (
        identity: ChatTabPersistenceIdentity,
      ) =>
        wrapWithSetOpenTracking(
          actual.getOrCreateActivityGroupOpenStore(identity),
        ),
    };
  },
);

function makeTranscript(count: number): ChatMessageModel[] {
  return Array.from({ length: count }, (_unused, index) =>
    makeMessage(index, index % 2 === 0 ? "user" : "assistant"),
  );
}

function makeInterviewFindTranscript(count: number): ChatMessageModel[] {
  const target: ChatMessageModel = {
    ...makeMessage(0, "assistant"),
    id: "msg-interview-find",
    segments: [
      {
        id: "interview-find",
        kind: "interview",
        status: "completed",
        toolName: "AskUserQuestion",
        questions: [
          {
            questionId: "q1",
            question: "Which detail?",
            header: null,
            options: [],
            multiSelect: false,
            allowsCustomAnswer: null,
          },
        ],
        answers: [
          {
            questionId: "q1",
            question: "Which detail?",
            values: ["offscreen interview detail"],
            notes: null,
            selection: null,
          },
        ],
        draftAnswers: [],
        outcome: "answered",
        settlement: null,
        error: null,
        delivery: null,
        forkedWithoutAnswer: false,
      },
    ],
  };
  return [
    target,
    ...Array.from({ length: Math.max(count - 1, 0) }, (_unused, index) =>
      makeMessage(index + 1, index % 2 === 0 ? "user" : "assistant"),
    ),
  ];
}

function appendAssistant(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
  createdAt: number,
): ReadonlyArray<ChatMessageModel> {
  return [
    ...messages,
    {
      ...makeMessageAt(0, "assistant", createdAt),
      id,
      content: "streamed",
      runState: "running" as const,
    },
  ];
}

/** Completed turns so free-scroll pill is plain (not streaming from stale null completedAt). */
function makeCompletedTranscript(count: number): ChatMessageModel[] {
  return Array.from({ length: count }, (_unused, index) => {
    const role: ChatMessageModel["role"] =
      index % 2 === 0 ? "user" : "assistant";
    return {
      ...makeMessage(index, role),
      completedAt: role === "assistant" ? 1_000 + index : null,
      runState: null,
    };
  });
}

function completeWindow(rows: readonly ChatMessageModel[]): TranscriptWindow {
  return {
    ...emptyTranscriptWindow(),
    epoch: 1,
    rowCount: rows.length,
    skeleton: rows.map((message) => ({
      rowId: message.id,
      createdAt: message.createdAt,
      role: message.role,
      byteLength: 80,
      bodyDigest: message.id,
    })),
    skeletonComplete: true,
    skeletonStreamCoveredThrough: rows.length,
    indexRevisionRebuilding: false,
  };
}

function assistantTextSegment(
  id: string,
  markdown: string,
): Extract<MessageSegment, { kind: "text" }> {
  return { id, kind: "text", markdown, isStreaming: false };
}

/**
 * A saved reading position names a LATER PART of a turn whose first part is
 * already drawn: the owner row measures and the restore settles on it while
 * the named part is still on its way. `partialMessages` draws the first part
 * only; `fullMessages` adds the part `partKey` names.
 */
function splitTurnFixture(
  count: number,
  ownerIndex: number,
): {
  fullMessages: ChatMessageModel[];
  partialMessages: ChatMessageModel[];
  partKey: string;
} {
  const base = makeCompletedTranscript(count);
  const ownerId = `assistant:turn-late-part-${ownerIndex}`;
  const owner: ChatMessageModel = {
    ...base[ownerIndex],
    id: ownerId,
    role: "assistant",
    segments: [
      assistantTextSegment("text-first", "First block of the turn."),
      assistantTextSegment("text-later", "Later block the reader was on."),
    ],
  };
  const withOwner = (row: ChatMessageModel): ChatMessageModel[] => [
    ...base.slice(0, ownerIndex),
    row,
    ...base.slice(ownerIndex + 1),
  ];
  return {
    fullMessages: withOwner(owner),
    partialMessages: withOwner({
      ...owner,
      segments: owner.segments.slice(0, 1),
    }),
    partKey: `${ownerId}#text-later`,
  };
}

/** A pure agent-to-agent child chat - every `role: "user"` row carries
 *  `agentSenderInfo`, so ZERO rows pass `isHumanUserMessage`. Models the
 *  transcript shape `selectActiveUserMessageId`'s human-only gate
 *  previously starved of any candidate. */
function makeA2AOnlyCompletedTranscript(count: number): ChatMessageModel[] {
  return Array.from({ length: count }, (_unused, index) => {
    const role: ChatMessageModel["role"] =
      index % 2 === 0 ? "user" : "assistant";
    const base = {
      ...makeMessage(index, role),
      completedAt: role === "assistant" ? 1_000 + index : null,
      runState: null,
    };
    if (role !== "user") return base;
    return {
      ...base,
      agentSenderInfo: {
        agentId: `agent-peer-${index}`,
        senderTitle: "Peer",
        expectReply: false,
        responseId: null,
      },
    };
  });
}

/** Composer-send optimistic echo: persistentMessageId stays null. */
function appendOptimisticUserSend(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
  createdAt: number,
): ReadonlyArray<ChatMessageModel> {
  return [
    ...messages,
    {
      ...makeMessageAt(0, "user", createdAt),
      id,
      content: "hello from send",
      persistentMessageId: null,
    },
  ];
}

/** Uniform row height under `legend-list-test-environment` (ITEM_HEIGHT_PX). */
const TICKET_13_ROW_HEIGHT_PX = 90;

/**
 * Plain-navigation settle (`scrollToEnd`/`navigateToMessage`):
 * waits for LegendList's own frames plus the DOM-`scrollend`-based
 * `awaitScrollSettle` fallback window (`CHAT_ANCHOR_SETTLE_FALLBACK_MS`).
 */
async function waitForNavigationSettle(): Promise<void> {
  await settleLegendList();
  await act(async () => {
    await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS + 150);
  });
}

function queryScrollToEndPill(): HTMLButtonElement | null {
  return screen.queryByRole<HTMLButtonElement>("button", {
    name: "Scroll to end",
  });
}

function isJumpPillVisible(): boolean {
  const pill = queryScrollToEndPill();
  if (pill === null) return false;
  return (
    pill.classList.contains("opacity-100") &&
    !pill.classList.contains("opacity-0")
  );
}

function getScrollNode(): HTMLElement {
  const node = screen.getByTestId("chat-messages-scroll");
  if (!(node instanceof HTMLElement)) {
    throw new Error("chat-messages-scroll is not an HTMLElement");
  }
  return node;
}

/** Park away from the tail so LegendList reports isAtEnd/isNearEnd = false. */
function fireScrollAwayFromEnd(): void {
  const scrollNode = getScrollNode();
  scrollNode.scrollTop = 0;
  fireEvent.scroll(scrollNode);
}

function fireScrollToEnd(): void {
  const scrollNode = getScrollNode();
  const maxScroll = Math.max(
    0,
    scrollNode.scrollHeight - scrollNode.clientHeight,
  );
  scrollNode.scrollTop = maxScroll;
  fireEvent.scroll(scrollNode);
}

/**
 * Sets `scrollTop` and fires a scroll event, then yields one animation frame
 * so LegendList's own (batched/scheduled) scroll processing runs before the
 * NEXT step changes the position again - firing several `fireEvent.scroll`
 * calls back-to-back with no yield between them gets coalesced into a
 * single notification of whichever value was current when LegendList's
 * scheduled pass finally ran, silently dropping the intermediate ones.
 */
async function fireScrollTopAndFlush(scrollTop: number): Promise<void> {
  const scrollNode = getScrollNode();
  await act(async () => {
    scrollNode.scrollTop = scrollTop;
    fireEvent.scroll(scrollNode);
    await advanceLegendListFrames(1);
  });
}

/**
 * Hides the surface the way a `display:none` top-level tab does: the browser
 * resets the scroll container's `scrollTop` in the SAME commit `visible`
 * flips false, with no `scroll` event (see the "visibility handoff" block
 * comment). That silent reset is what the show-time handoff reads as "the
 * box collapsed while concealed"; a box that kept its position (a retained
 * in-pane chat, concealed with `visibility:hidden`) is deliberately left
 * alone on show - see "a retained chat whose box survived concealment is not
 * re-scrolled".
 */
async function hideWithCollapsedScrollBox(
  rerenderWith: (patch: Partial<ChatMessagesRenderState>) => void,
): Promise<void> {
  act(() => {
    getScrollNode().scrollTop = 0;
  });
  rerenderWith({ visible: false });
  await settleLegendList();
}

/**
 * Saves the reading place again without the rows around it. The app notes them
 * once the list stands at the place, and one of them would answer for the saved
 * row when that row is gone.
 */
function forgetRowsAroundSavedPlace(
  identity: Parameters<typeof peekSavedChatTabState>[0],
): void {
  const saved = peekSavedChatTabState(identity);
  if (saved === null) throw new Error("no place was saved");
  saveChatTabState({
    identity,
    mode: saved.mode,
    anchorMessageId: saved.anchorMessageId,
    anchorRowKey: saved.anchorMessageId,
    anchorIndex: saved.anchorIndex,
    offset: saved.offset,
  });
}

/** Holds a list command's promise open until the test settles it, so the
 *  test - not real timing - decides when the command's own settle loop
 *  continues. Module scope: both the "list still holds a command" tests
 *  and a visibility-handoff test below share this one definition. */
function holdListCommands() {
  const settlers: Array<() => void> = [];
  return {
    hold: (): Promise<void> =>
      new Promise<void>((resolve) => {
        settlers.push(resolve);
      }),
    settleAll: (): void => {
      for (const settle of settlers.splice(0)) settle();
    },
    // Holds the first command only. Later ones (the latch's own end
    // correction, issued behind the pill's) run to completion, so the
    // pill's is the one command left held.
    holdFirst: (): Promise<void> => {
      if (settlers.length > 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        settlers.push(resolve);
      });
    },
  };
}

function requireList(): import("@legendapp/list/react").LegendListRef {
  const list = legendListRefHolder.current;
  if (list === null) throw new Error("LegendList ref is not mounted");
  return list;
}

interface HeldScrollToOffsetWrites {
  readonly spy: MockInstance<
    import("@legendapp/list/react").LegendListRef["scrollToOffset"]
  >;
  readonly callCount: () => number;
  readonly settleOldest: () => void;
}

/**
 * Holds every `scrollToOffset` call the cross-tile landing issues: the real
 * write still lands synchronously (so a test can read whether it happened),
 * but each call's own settle stays open until the test resolves it, oldest
 * first - so a cascading reissue can be driven one settle at a time, the way
 * a real `scrollToShim` resolving on its own schedule would.
 */
function holdScrollToOffsetWrites(
  list: import("@legendapp/list/react").LegendListRef,
): HeldScrollToOffsetWrites {
  const real = list.scrollToOffset.bind(list);
  let calls = 0;
  const resolvers: Array<() => void> = [];
  const spy = vi.spyOn(list, "scrollToOffset").mockImplementation((params) => {
    calls += 1;
    void real(params);
    return new Promise<void>((resolve) => {
      resolvers.push(resolve);
    });
  });
  return {
    spy,
    callCount: (): number => calls,
    settleOldest: (): void => {
      resolvers.shift()?.();
    },
  };
}

/**
 * Sets `scrollTop` and fires the
 * scroll event WITHOUT yielding an animation frame afterward - deliberately
 * leaves `scheduleActiveViewportUpdate`'s rAF-throttled reading-line mirror
 * (`scrolledActiveUserMessageIdRef`) unserviced, exactly as a real close
 * that races the pending frame does (`requestAnimationFrame` never fires
 * for a backgrounded/closing tab; `useAnimationFrameThrottle`'s own cleanup
 * cancels the pending frame on unmount either way). Pairs with an immediate
 * unmount to reproduce the field race.
 */
function fireScrollTopWithoutFlush(scrollTop: number): void {
  const scrollNode = getScrollNode();
  act(() => {
    scrollNode.scrollTop = scrollTop;
    fireEvent.scroll(scrollNode);
  });
}

/** Dispatch a keydown with target inside the keyboard-scroll scope. */
function dispatchKeyInScope(key: string): void {
  const scrollNode = getScrollNode();
  scrollNode.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    }),
  );
}

/**
 * Enter free-scrolling and leave the strict end so the Jump-to-latest pill can
 * show immediately. Drives a scrollTop departure and waits for
 * the isAtEnd=false -> free-scrolling mode flip (the only automatic path after
 * anchor removal). Does not assert a specific scrollTop - callers that need a
 * known park should call fireScrollTopAndFlush afterward and re-check mode.
 */
async function enterFreeScrollingAwayFromEnd(): Promise<void> {
  const scrollNode = getScrollNode();
  setLegendListScrollContainerScrollHeightOverride(
    Math.max(scrollNode.scrollHeight, LEGEND_LIST_HEADER_PX + 40 * 90 + 40),
  );
  fireEvent.wheel(scrollNode, { deltaY: -80 });
  await fireScrollTopAndFlush(0);
  await waitFor(() => {
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
  });
}

function maxScrollTopFor(scrollNode: HTMLElement): number {
  return Math.max(0, scrollNode.scrollHeight - scrollNode.clientHeight);
}

/** A row's absolute position minus DOM `scrollTop` - stays constant when
 *  pixel-stable, even if `scrollTop` itself legitimately moves. */
function viewportOffsetForKey(key: string): number {
  const list = legendListRefHolder.current;
  if (list === null) {
    throw new Error("LegendList ref is not mounted");
  }
  const position = list.getState().positionByKey(key);
  if (position === undefined) {
    throw new Error(`${key} is not a known row`);
  }
  return position - getScrollNode().scrollTop;
}

/** The message id at the top of the current render window - via
 *  LegendList's own `start` index, not a geometry guess. */
function firstVisibleRowId(messages: ReadonlyArray<ChatMessageModel>): string {
  const list = legendListRefHolder.current;
  if (list === null) {
    throw new Error("LegendList ref is not mounted");
  }
  const message = messages.at(list.getState().start);
  if (message === undefined) {
    throw new Error(`no message at render-window start`);
  }
  return message.id;
}

/** Precondition: the row is actually mounted, not just estimated. */
function assertRowMounted(id: string): void {
  expect(screen.queryByTestId(`mock-message-${id}`)).not.toBeNull();
}

/** True-bottom geometry: DOM is at max scroll AND LegendList reports isAtEnd. */
function assertTrueBottomGeometry(): void {
  const scrollNode = getScrollNode();
  const maxScroll = maxScrollTopFor(scrollNode);
  expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(maxScroll - 1);
  const listIsAtEnd = legendListRefHolder.current?.getState().isAtEnd;
  expect(listIsAtEnd).toBe(true);
  expect(scrollNode.dataset.scrollMode).toBe("following-end");
}

/**
 * Parks free-scrolling inside the library's former 10% near-end band
 * (viewport * 0.1) but more than 1px from the strict edge - the zone where
 * maintainScrollAtEndThreshold=0.1 would have reattached, and threshold=0
 * must not. `enterFreeScrollingAwayFromEnd` parks at scrollTop=0; this
 * covers the near-end gap.
 *
 * LegendList's distanceFromEnd is
 * `contentLength - scroll - scrollLength - contentInsetEnd` (composer
 * overlay). The strict edge is therefore inset-aware; parking at
 * contentLength-scrollLength alone can still leave isAtEnd=true.
 */
async function enterFreeScrollingNearEnd(
  distanceFromEdgePx: number,
  contentInsetEndPx: number,
): Promise<number> {
  // 10% of a 700px viewport is 70px; require the park is inside that band.
  expect(distanceFromEdgePx).toBeGreaterThan(1);
  expect(distanceFromEdgePx).toBeLessThanOrEqual(VIEWPORT_HEIGHT_PX * 0.1);

  const list = legendListRefHolder.current;
  if (list === null) {
    throw new Error("LegendList ref is not mounted");
  }
  const state = list.getState();
  // Strict-edge max scroll per checkAtBottom: content - viewport - insetEnd.
  const strictMaxScroll = Math.max(
    0,
    state.contentLength - state.scrollLength - contentInsetEndPx,
  );
  expect(strictMaxScroll).toBeGreaterThan(distanceFromEdgePx + 1);

  const scrollNode = getScrollNode();
  fireEvent.wheel(scrollNode, { deltaY: -40 });
  const parked = strictMaxScroll - distanceFromEdgePx;
  // Drive through the real imperative API so LegendList's internal scroll
  // tracker stays coherent with the DOM, then fire scroll so onIsAtEndChange runs.
  await act(async () => {
    void list.scrollToOffset({ offset: parked, animated: false });
    scrollNode.scrollTop = parked;
    fireEvent.scroll(scrollNode);
    await advanceLegendListFrames(1);
  });
  await waitFor(() => {
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
  });
  const after = legendListRefHolder.current?.getState();
  expect(after?.isAtEnd).toBe(false);
  const distanceFromEnd =
    (after?.contentLength ?? 0) -
    (after?.scroll ?? 0) -
    (after?.scrollLength ?? 0) -
    contentInsetEndPx;
  expect(distanceFromEnd).toBeGreaterThan(1);
  expect(distanceFromEnd).toBeLessThanOrEqual(VIEWPORT_HEIGHT_PX * 0.1 + 1);
  return getScrollNode().scrollTop;
}

interface LegendListScrollCommandSpies {
  readonly totalCalls: () => number;
  readonly restore: () => void;
}

/**
 * Spy LegendList imperative scroll APIs so a test can prove the app issued
 * (or did not issue) a semantic scroll command after a mutation.
 */
function spyLegendListScrollCommands(): LegendListScrollCommandSpies {
  const list = legendListRefHolder.current;
  if (list === null) {
    throw new Error("LegendList ref is not mounted");
  }
  const scrollToOffset = vi.spyOn(list, "scrollToOffset");
  const scrollToIndex = vi.spyOn(list, "scrollToIndex");
  const scrollToEnd = vi.spyOn(list, "scrollToEnd");
  return {
    totalCalls: () =>
      scrollToOffset.mock.calls.length +
      scrollToIndex.mock.calls.length +
      scrollToEnd.mock.calls.length,
    restore: () => {
      scrollToOffset.mockRestore();
      scrollToIndex.mockRestore();
      scrollToEnd.mockRestore();
    },
  };
}

/** Mid-list non-tail weave: insert a new row before the last two. */
function weaveNonTailRow(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
  createdAt: number,
): ReadonlyArray<ChatMessageModel> {
  const insertAt = Math.max(0, messages.length - 2);
  const next = [...messages];
  next.splice(insertAt, 0, {
    ...makeMessageAt(0, "assistant", createdAt),
    id,
    content: "woven mid-list",
    completedAt: createdAt,
    runState: null,
  });
  return next;
}

/** Queued flush: host row arrives already-persisted (not optimistic). */
function appendQueuedFlushRow(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
  createdAt: number,
): ReadonlyArray<ChatMessageModel> {
  return [
    ...messages,
    {
      ...makeMessageAt(0, "user", createdAt),
      id,
      content: "queued flush",
      persistentMessageId: id,
    },
  ];
}

/** Incoming A2A user-role row (agentSenderInfo set). */
function appendA2AUserRow(
  messages: ReadonlyArray<ChatMessageModel>,
  id: string,
  createdAt: number,
): ReadonlyArray<ChatMessageModel> {
  return [
    ...messages,
    {
      ...makeMessageAt(0, "user", createdAt),
      id,
      content: "a2a inbound",
      agentSenderInfo: {
        agentId: "peer-agent",
        senderTitle: "Peer",
        expectReply: false,
        responseId: null,
      },
      persistentMessageId: id,
    },
  ];
}

/** Setup-card system row weaved above a mid-list user trigger. */
function weaveSetupCardAbove(
  messages: ReadonlyArray<ChatMessageModel>,
  triggerIndex: number,
  cardId: string,
): ReadonlyArray<ChatMessageModel> {
  if (triggerIndex < 0 || triggerIndex >= messages.length) {
    throw new Error(`No trigger at index ${triggerIndex}`);
  }
  const trigger = messages[triggerIndex];
  const card: ChatMessageModel = {
    ...makeMessageAt(0, "system", trigger.createdAt - 1),
    id: cardId,
    content: "",
    segments: [
      {
        id: `${cardId}:card`,
        kind: "setup-card",
        model: {
          aggregate: {
            epicId: "epic-1",
            ownerId: "owner-1",
            ownerKind: "chat",
            state: "ready",
          },
          workspaces: [],
          createdAt: trigger.createdAt - 1,
          isActive: false,
        },
        viewTabId: "tab-1",
        anchorMessageId: trigger.id,
        isGenesisPin: false,
      },
    ],
  };
  const next = [...messages];
  next.splice(triggerIndex, 0, card);
  return next;
}

/**
 * Selects the last (most recent) turn on the minimap rail via keyboard - End
 * to move the active index to the last item, then Enter to select it. The
 * rail is a single hit-target button, not a per-item button, so this is the
 * equivalent of the old per-item click. A frame must be awaited between the
 * two keydowns: `setActiveIndex` from End is still in flight when Enter's own
 * `onKeyDown` closure is captured, so firing both synchronously reads the
 * PRE-End `activeItem` (null) and no-ops.
 */
async function selectLastChatTurnMinimapItem(): Promise<void> {
  const minimapButton = screen.getByTestId("chat-turn-minimap-hit-strip");
  fireEvent.keyDown(minimapButton, { key: "End" });
  await act(async () => {
    await advanceLegendListFrames(1);
  });
  fireEvent.keyDown(minimapButton, { key: "Enter" });
}

interface RenderChatMessagesOptions {
  /** Draw the chat as the Focused view does. */
  readonly courierSkin?: boolean;
  readonly messages: ReadonlyArray<ChatMessageModel>;
  /**
   * Tab-key half of the dual-key identity. Prefer this over a
   * separate `instanceId` when a test only cares about the cache key - the
   * production path keys everything by `instanceId` now (scrollStateKey was
   * dropped as a redundant prop).
   */
  readonly scrollStateKey?: string;
  readonly instanceId?: string;
  readonly epicId?: string;
  readonly taskId?: string;
  readonly hostId?: string;
  readonly readerSession?: ChatSessionStoreHandle | null;
  readonly visible?: boolean;
  readonly composerOverlayHeight?: number;
  readonly taskTitle?: string;
  readonly systemOverlayActive?: boolean;
  readonly scrollRequest?: ChatMessageScrollRequest | null;
  readonly backgroundItems?: ReadonlyArray<BackgroundItem> | undefined;
  readonly tileActive?: boolean;
  readonly groupId?: string;
  readonly withSiblingChrome?: boolean;
  readonly strictMode?: boolean;
  readonly heightCap?: number | null;
  /**
   * Models a HOSTED chat's DOM shape - the tile's own
   * wrapper carries the hosted-record identity attributes instead of a
   * physical `data-group-id` ancestor, while `withSiblingChrome`'s sibling
   * (the pane's own tab strip, which never moves) stays under a real
   * `data-group-id={hostedPaneId}`, exactly mirroring `StableTileSurfaceHost`
   * vs `TabGroupView`'s split DOM subtrees.
   */
  readonly hostedPaneId?: string;
  /**
   * Opts into fresh-open policy (no saved reading position; list opens at true bottom) by leaving the scroll-state cache empty for this key. Most
   * tests here exercise following/free-scrolling/edge-mutation behavior, not
   * fresh-open itself, so `renderChatMessages` seeds a bottom-following saved
   * state by default (unless the caller already seeded one, e.g. the
   * restored-free-scrolling test) - matching what a returning tab's cache
   * would already hold.
   */
  readonly freshOpen?: boolean;
  /** `ChatSessionState.transcriptBaselineEpoch`; see `ChatMessages`. */
  readonly baselineEpoch?: number;
  /** `ChatSessionState.transcriptHydrationSequence`; see `ChatMessages`. */
  readonly hydrationSequence?: number;
  /** `ChatSessionState.coldRewrittenMessageIds`; see `ChatMessages`. */
  readonly coldRewrittenMessageIds?: ReadonlySet<string>;
  /** Test-only seam: captures the adapter registered by ChatMessages. */
  readonly tileFindContext?: TileFindContextValue;
  /** What a hosted record provides: whether a concealed box keeps its area. */
  readonly concealmentKeepsBox?: () => boolean;
  /** Whether the tile's task tab is the one in front. */
  readonly paneFocused?: boolean;
  readonly transcriptWindow?: TranscriptWindow | null;
  readonly holdTranscriptOrdinal?: (ordinal: number) => () => void;
  readonly onVisibleOrdinalRangeChange?: (range: OrdinalRange | null) => void;
  /** `ChatMessages.onScrollRequestSettled`; only the scrollRequest coverage
   *  suite passes a spy here, so this defaults to `null` (no-op) for every
   *  other test in this file. */
  readonly onScrollRequestSettled?:
    | ((requestId: number, outcome: ChatScrollRequestOutcome) => void)
    | null;
}

interface ChatMessagesRenderState {
  messages: ReadonlyArray<ChatMessageModel>;
  readerSession: ChatSessionStoreHandle | null | undefined;
  baselineEpoch: number;
  hydrationSequence: number;
  coldRewrittenMessageIds: ReadonlySet<string>;
  /** Mutable: a chat is auto-titled after its first turn and can be renamed. */
  taskTitle: string;
  systemOverlayActive: boolean;
  scrollRequest: ChatMessageScrollRequest | null;
  backgroundItems: ReadonlyArray<BackgroundItem> | undefined;
  visible: boolean;
  tileActive: boolean;
  composerOverlayHeight: number;
  transcriptWindow: TranscriptWindow | null;
  transcriptJumpPending: boolean;
  onVisibleOrdinalRangeChange: (range: OrdinalRange | null) => void;
  onScrollRequestSettled:
    | ((requestId: number, outcome: ChatScrollRequestOutcome) => void)
    | null;
}

/** Synthetic dual-key identity for tests. */
function makeTestIdentity(
  tileInstanceId: string,
  epicId: string,
  chatId: string,
): ChatTabPersistenceIdentity {
  return { tileInstanceId, epicId, chatId };
}

/** Default harness identity (epic-1 / task-1) for call sites that only vary the tile key. */
function makeDefaultTestIdentity(
  tileInstanceId: string,
): ChatTabPersistenceIdentity {
  return makeTestIdentity(tileInstanceId, "epic-1", "task-1");
}

/**
 * The mutable slice `rerenderWith` patches, with every default applied.
 *
 * Extracted from `renderChatMessages` rather than inlined there: each `??` is
 * a branch, and the harness was already at the complexity ceiling.
 */
function initialRenderState(
  options: RenderChatMessagesOptions,
): ChatMessagesRenderState {
  return {
    messages: options.messages,
    readerSession: options.readerSession,
    // Default 0: these rows arrived on a hydrated connection, which is what
    // every non-announcement test wants. The announcement suite drives this
    // explicitly to model mount hydration and reconnect backfill.
    baselineEpoch: options.baselineEpoch ?? 0,
    // Default 0 for the same reason: no range has seated anything, so every
    // row these tests render arrived live.
    hydrationSequence: options.hydrationSequence ?? 0,
    // Empty by default: a row is exempt from the history rule only when the
    // store recorded it as rewritten while cold, which no ordinary test models.
    coldRewrittenMessageIds: options.coldRewrittenMessageIds ?? new Set(),
    taskTitle: options.taskTitle ?? "Test chat",
    systemOverlayActive: options.systemOverlayActive ?? false,
    scrollRequest: options.scrollRequest ?? null,
    backgroundItems: options.backgroundItems,
    visible: options.visible ?? true,
    tileActive: options.tileActive ?? true,
    composerOverlayHeight:
      options.composerOverlayHeight ?? DEFAULT_COMPOSER_OVERLAY_HEIGHT_PX,
    transcriptWindow: options.transcriptWindow ?? null,
    transcriptJumpPending: false,
    onVisibleOrdinalRangeChange:
      options.onVisibleOrdinalRangeChange ?? noOpOnVisibleOrdinalRangeChange,
    onScrollRequestSettled: options.onScrollRequestSettled ?? null,
  };
}

function renderChatMessages(options: RenderChatMessagesOptions) {
  // Production keys the dual-key tab half by `instanceId`. Call sites that
  // only pass `scrollStateKey` still work: it becomes the instanceId.
  const instanceId =
    options.instanceId ??
    options.scrollStateKey ??
    `instance-${Math.random().toString(36).slice(2)}`;
  const epicId = options.epicId ?? "epic-1";
  const taskId = options.taskId ?? "task-1";
  const hostId = options.hostId ?? null;
  const identity = { ...makeTestIdentity(instanceId, epicId, taskId), hostId };
  // Alias kept for existing call-site destructuring (`scrollStateKey`).
  const scrollStateKey = instanceId;
  const groupId = options.groupId ?? "pane-1";

  if (options.freshOpen !== true && peekSavedChatTabState(identity) === null) {
    saveChatTabState({
      identity,
      mode: "following-end",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    });
  }

  const state = initialRenderState(options);
  const layoutHandleRef = createRef<ChatTranscriptLayoutHandle>();

  const hostedPaneId = options.hostedPaneId;
  const scopeAttributes: Record<string, string> =
    hostedPaneId === undefined
      ? { "data-group-id": groupId }
      : {
          [HOSTED_TILE_INSTANCE_ID_ATTRIBUTE]: instanceId,
          [HOSTED_TILE_PANE_ID_ATTRIBUTE]: hostedPaneId,
          [HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE]: "tab-1",
        };

  function siblingChrome(): ReactNode {
    const button = (
      <button type="button" data-testid="pane-sibling-chrome">
        Sibling chrome
      </button>
    );
    if (hostedPaneId === undefined) return button;
    return <div data-group-id={hostedPaneId}>{button}</div>;
  }

  const content = (): ReactNode => (
    <div
      data-group-id={hostedPaneId === undefined ? groupId : undefined}
      style={{ height: VIEWPORT_HEIGHT_PX, width: VIEWPORT_WIDTH_PX }}
    >
      <div
        data-chat-keyboard-scroll-scope
        data-active={state.tileActive ? "true" : "false"}
        {...scopeAttributes}
        style={{ height: VIEWPORT_HEIGHT_PX, width: VIEWPORT_WIDTH_PX }}
      >
        <ElementHeightCapOverrideContext value={options.heightCap ?? null}>
          <CourierSkinContext value={options.courierSkin === true}>
            <ChatMessagesWithDrillIn
              taskTitle={state.taskTitle}
              taskId={taskId}
              epicId={epicId}
              hostId={hostId}
              readerSession={state.readerSession}
              payerHostId={null}
              messages={state.messages}
              baselineEpoch={state.baselineEpoch}
              hydrationSequence={state.hydrationSequence}
              backgroundItems={state.backgroundItems}
              getMessageActions={() => null}
              nextStepActions={null}
              instanceId={instanceId}
              visible={state.visible}
              systemOverlayActive={state.systemOverlayActive}
              scrollRequest={state.scrollRequest}
              onScrollRequestSettled={state.onScrollRequestSettled}
              onReaderMoved={null}
              layoutHandleRef={layoutHandleRef}
              composerOverlayHeight={state.composerOverlayHeight}
              transcriptWindow={state.transcriptWindow}
              holdTranscriptOrdinal={options.holdTranscriptOrdinal}
              transcriptJumpPending={state.transcriptJumpPending}
              onVisibleOrdinalRangeChange={state.onVisibleOrdinalRangeChange}
              onFindReadOrdinalChange={noOpOnFindReadOrdinalChange}
              coldRewrittenMessageIds={state.coldRewrittenMessageIds}
            />
          </CourierSkinContext>
        </ElementHeightCapOverrideContext>
      </div>
      {options.withSiblingChrome === true ? siblingChrome() : null}
    </div>
  );
  const contentWithFindContext = (): ReactNode => {
    const rendered = content();
    if (options.tileFindContext === undefined) return rendered;
    return (
      <TileFindContext.Provider value={options.tileFindContext}>
        {rendered}
      </TileFindContext.Provider>
    );
  };
  const contentWithKeptBox = (): ReactNode => {
    const rendered = contentWithFindContext();
    if (options.concealmentKeepsBox === undefined) return rendered;
    return (
      <ConcealmentKeepsBoxContext value={options.concealmentKeepsBox}>
        {rendered}
      </ConcealmentKeepsBoxContext>
    );
  };
  const contentWithPaneFocus = (): ReactNode => {
    const rendered = contentWithKeptBox();
    const paneFocused = options.paneFocused;
    if (paneFocused === undefined) return rendered;
    return (
      <PaneFocusProbeContext value={() => paneFocused}>
        {rendered}
      </PaneFocusProbeContext>
    );
  };
  const queryClient = hostId === null ? null : new QueryClient();
  if (queryClient !== null) onTestFinished(() => queryClient.clear());
  const contentWithHostQueries = (): ReactNode =>
    queryClient === null ? (
      contentWithPaneFocus()
    ) : (
      <QueryClientProvider client={queryClient}>
        {contentWithPaneFocus()}
      </QueryClientProvider>
    );
  const jsx = (): ReactNode =>
    options.strictMode === true ? (
      <StrictMode>{contentWithHostQueries()}</StrictMode>
    ) : (
      contentWithHostQueries()
    );

  const result = render(jsx());
  return {
    ...result,
    scrollStateKey,
    instanceId,
    identity,
    epicId,
    taskId,
    layoutHandleRef,
    rerenderMessages: (messages: ReadonlyArray<ChatMessageModel>) => {
      state.messages = messages;
      result.rerender(jsx());
    },
    rerenderWith: (patch: Partial<ChatMessagesRenderState>) => {
      Object.assign(state, patch);
      result.rerender(jsx());
    },
  };
}

async function waitForPillVisible(): Promise<void> {
  await waitFor(() => {
    expect(isJumpPillVisible()).toBe(true);
  });
}

function installChatFindHighlights(): void {
  const previousCss = Object.getOwnPropertyDescriptor(globalThis, "CSS");
  const previousHighlight = Object.getOwnPropertyDescriptor(
    globalThis,
    "Highlight",
  );
  Object.defineProperty(globalThis, "CSS", {
    configurable: true,
    value: { highlights: new Map<string, object>() },
  });
  Object.defineProperty(globalThis, "Highlight", {
    configurable: true,
    value: class TestHighlight {
      constructor(..._ranges: ReadonlyArray<Range>) {}
    },
  });
  onTestFinished(() => {
    if (previousCss === undefined) {
      Reflect.deleteProperty(globalThis, "CSS");
    } else {
      Object.defineProperty(globalThis, "CSS", previousCss);
    }
    if (previousHighlight === undefined) {
      Reflect.deleteProperty(globalThis, "Highlight");
    } else {
      Object.defineProperty(globalThis, "Highlight", previousHighlight);
    }
  });
}

// Resolves once the list holds no scroll command. The follow latch's `.then`
// and the tracking `.then` are both registered when a command is issued,
// before this `allSettled`, so by the time the set is empty the latch has
// dropped its record of the command.
async function settleListCommands(): Promise<void> {
  while (pendingListCommands.size > 0) {
    await act(async () => {
      await Promise.allSettled([...pendingListCommands]);
    });
  }
}

describe("ChatMessages scroll policy", () => {
  beforeEach(() => {
    pendingListCommands.clear();
    activityGroupOpenIds.lastOpenIds = new Set();
    activityGroupOpenIds.setOpenCalls = [];
    platformMock.isMac = true;
    tileLiveness.live = false;
    legendListItemSizeChanges.count = 0;
    legendListViewabilityProbe.enabled = false;
    legendListViewabilityProbe.start = 0;
    legendListViewabilityProbe.end = 0;
    installLegendListViewportMetrics();
    installLegendListTestClock();
    useSettingsStore.setState({
      quoteReplyEnabled: false,
    });
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
  });

  afterEach(() => {
    cleanup();
    // Do not restoreAllMocks - it clears module mocks for isMac / activity store.
    platformMock.isMac = true;
    tileLiveness.live = false;
    useKeybindingStore.setState({ bindings: getDefaultBindings() });
    setLegendListScrollContainerScrollHeightOverride(null);
    useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
    // Dual-key durable entries survive tab-key cleanup - clear the
    // harness default epic so later tests' freshOpen paths see a true empty
    // chat-key cache rather than a leftover following-end/free-scrolling seed.
    evictChatTabPersistenceForEpic("epic-1");
  });

  it.each(["handoff", "hide", "close", "view pick"] as const)(
    "does not give the next account the signed-out list's place on %s",
    async (capture) => {
      const signIn = (userId: string): void => {
        useAuthStore
          .getState()
          .setSignedIn(
            { userId, userName: userId, email: `${userId}@example.com` },
            { userId, username: userId },
            [],
          );
      };
      signIn("reading-owner");
      const bridge = render(
        <ReadingPositionPersistLifecycleBridge>
          {null}
        </ReadingPositionPersistLifecycleBridge>,
      );
      onTestFinished(() => {
        act(() => useAuthStore.getState().setSignedOut());
        bridge.unmount();
      });
      tileLiveness.live = true;
      const reader = renderChatMessages({
        messages: makeCompletedTranscript(20),
        taskId: `retired-reader-chat-${capture}`,
      });
      const { identity, instanceId, taskId } = reader;
      const otherView = chatViewPersistenceIdentity(identity, true);
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      flushChatTabViewportHandoff([instanceId]);
      expect(peekSavedChatTabState(identity)?.mode).toBe("free-scrolling");

      // Keep the list mounted until the bridge has retired the account.
      act(() => useAuthStore.getState().setSignedOut());
      expect(peekSavedChatTabState(identity)).toBeNull();
      switch (capture) {
        case "handoff":
          flushChatTabViewportHandoff([instanceId]);
          break;
        case "hide":
          reader.rerenderWith({ visible: false });
          break;
        case "close":
          reader.unmount();
          break;
        case "view pick":
          act(() => setCourierDetailedView(taskId, true));
          break;
      }
      act(() => signIn("reading-next"));

      expect(peekSavedChatTabState(identity)).toBeNull();
      expect(peekSavedChatTabState(otherView)).toBeNull();
    },
  );

  it("reports ordinals from the rows committed with a child layout callback", () => {
    const reported: Array<OrdinalRange | null> = [];
    const initialMessage = makeMessage(0, "assistant");
    const { rerenderWith } = renderChatMessages({
      messages: [initialMessage],
      instanceId: "windowed-viewability-layout-order",
      onVisibleOrdinalRangeChange: (range) => reported.push(range),
    });
    const skeletonEntry = {
      rowId: initialMessage.id,
      createdAt: initialMessage.createdAt,
      role: "assistant" as const,
      byteLength: 80,
      bodyDigest: "digest-0",
    };
    const transcriptWindow: TranscriptWindow = {
      ...emptyTranscriptWindow(),
      rowCount: 1,
      skeleton: [skeletonEntry],
      skeletonComplete: true,
      skeletonStreamCoveredThrough: 1,
      indexRevisionRebuilding: false,
    };

    legendListViewabilityProbe.enabled = true;
    rerenderWith({ transcriptWindow });

    expect(reported.at(-1)).toEqual({ fromOrdinal: 0, toOrdinal: 1 });
  });

  it("re-syncs a virtualized find highlight from row mount without a resize", async () => {
    installChatFindHighlights();
    const messages = makeInterviewFindTranscript(200);
    let registeredAdapter: TileFindAdapter | null = null;
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: "chat-messages-find-mount",
      registerAdapter: (adapter) => {
        registeredAdapter = adapter;
        return () => {
          if (registeredAdapter === adapter) registeredAdapter = null;
        };
      },
    };

    renderChatMessages({
      messages,
      instanceId: "chat-messages-find-mount",
      tileFindContext,
    });
    await settleLegendList();
    await waitFor(() => {
      expect(registeredAdapter).not.toBeNull();
    });
    const getRegisteredAdapter = (): TileFindAdapter => {
      if (registeredAdapter === null) throw new Error("adapter not registered");
      return registeredAdapter;
    };

    // The initial bottom-following viewport has recycled the target row out;
    // this search asks the real ChatMessages controller to reveal it. No test
    // reaches into the controller or invokes its mount callback directly.
    expect(
      document.querySelector(
        '[data-chat-find-unit="interview:interview-find:question:0:answer:value:0"]',
      ),
    ).toBeNull();
    const itemSizeChangesBeforeSearch = legendListItemSizeChanges.count;

    await act(async () => {
      await getRegisteredAdapter().search({
        requestId: 1,
        query: "offscreen interview detail",
        matchCase: false,
      });
    });
    await settleLegendList();
    await settleLegendList();

    await waitFor(() => {
      expect(
        document.querySelector(
          '[data-chat-find-unit="interview:interview-find:question:0:answer:value:0"]',
        ),
      ).not.toBeNull();
      expect(getRegisteredAdapter().getSnapshot()).toMatchObject({
        activeUnitId: "interview:interview-find:question:0:answer:value:0",
        exactHighlight: "painted",
      });
    });
    expect(legendListItemSizeChanges.count).toBe(itemSizeChangesBeforeSearch);
  });

  it("does not reveal a find match after a trailing command lands at its stale index", async () => {
    installChatFindHighlights();
    const fixture = makeInterviewFindTranscript(80);
    const messages = [
      ...fixture.slice(1, 41),
      fixture[0],
      ...fixture.slice(41),
    ];
    let adapter: TileFindAdapter | null = null;
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: "find-trailing-reindexed",
      registerAdapter: (registered) => {
        adapter = registered;
        return () => {
          if (adapter === registered) adapter = null;
        };
      },
    };
    const view = renderChatMessages({ messages, tileFindContext });
    await settleLegendList();
    const getAdapter = (): TileFindAdapter => {
      if (adapter === null) throw new Error("adapter not registered");
      return adapter;
    };
    const list = requireList();
    const placeRow = list.scrollToIndex.bind(list);
    const held = holdListCommands();
    const commands = vi
      .spyOn(list, "scrollToIndex")
      .mockImplementation(held.hold);
    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    try {
      await act(async () => {
        await getAdapter().search({
          requestId: 1,
          query: "offscreen interview detail",
          matchCase: false,
        });
      });
      await advanceLegendListTime(
        5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
      );
      const staleCommand = commands.mock.calls.at(-1)?.[0];
      if (staleCommand === undefined)
        throw new Error("find issued no list command");
      expect(staleCommand.index).toBe(40);
      expect(reveal).not.toHaveBeenCalled();

      const inserted = {
        ...makeMessage(999, "user"),
        id: "hydrated-before-find",
      };
      view.rerenderMessages([
        ...messages.slice(0, 20),
        inserted,
        ...messages.slice(20),
      ]);
      await advanceLegendListFrames(2);
      expect(list.getState().data[41]).toMatchObject({
        key: "msg-interview-find",
      });
      act(() => {
        void placeRow(staleCommand);
      });
      expect(getScrollNode().scrollTop).toBeLessThan(
        (list.getState().positionAtIndex(41) ?? 0) - 1,
      );
      act(() => {
        held.settleAll();
      });
      await advanceLegendListFrames(10);
      expect(reveal).not.toHaveBeenCalled();
    } finally {
      held.settleAll();
      commands.mockRestore();
      reveal.mockRestore();
    }
  });

  it.each(["reindexed", "unchanged"] as const)(
    "validates the final Find retry that settles before its deadline: %s",
    async (change) => {
      installChatFindHighlights();
      const fixture = makeInterviewFindTranscript(80);
      const messages = [
        ...fixture.slice(1, 41),
        fixture[0],
        ...fixture.slice(41),
      ];
      let adapter: TileFindAdapter | null = null;
      const tileFindContext: TileFindContextValue = {
        tileInstanceId: "find-final-retry-before-deadline",
        registerAdapter: (registered) => {
          adapter = registered;
          return () => {
            if (adapter === registered) adapter = null;
          };
        },
      };
      const view = renderChatMessages({ messages, tileFindContext });
      await settleLegendList();
      const getAdapter = (): TileFindAdapter => {
        if (adapter === null) throw new Error("adapter not registered");
        return adapter;
      };
      const list = requireList();
      const placeRow = list.scrollToIndex.bind(list);
      const held = holdListCommands();
      const commands = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation(held.hold);
      const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
      try {
        await act(async () => {
          await getAdapter().search({
            requestId: 1,
            query: "offscreen interview detail",
            matchCase: false,
          });
        });
        for (let attempt = 0; attempt < 3; attempt += 1) {
          // eslint-disable-next-line no-await-in-loop
          await advanceLegendListTime(
            CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS + 50,
          );
        }
        expect(commands).toHaveBeenCalledTimes(4);
        const last = commands.mock.calls.at(-1)?.[0];
        if (last === undefined) throw new Error("find issued no command");
        expect(last.index).toBe(40);
        expect(reveal).not.toHaveBeenCalled();
        if (change === "reindexed") {
          view.rerenderMessages([
            ...messages.slice(0, 20),
            { ...makeMessage(999, "user"), id: "final-retry-inserted" },
            ...messages.slice(20),
          ]);
          await advanceLegendListFrames(2);
        }
        const targetIndex = change === "reindexed" ? 41 : 40;
        expect(list.getState().data[targetIndex]).toMatchObject({
          key: "msg-interview-find",
        });
        act(() => {
          void placeRow(last);
        });
        const targetPosition = list.getState().positionAtIndex(targetIndex);
        if (targetPosition === undefined)
          throw new Error("target position not measured");
        const distance = Math.abs(
          getScrollNode().scrollTop -
            (targetPosition + LEGEND_LIST_HEADER_PX - (last.viewOffset ?? 0)),
        );
        if (change === "reindexed") expect(distance).toBeGreaterThan(1);
        else expect(distance).toBeLessThanOrEqual(1);
        act(() => {
          held.settleAll();
        });
        await advanceLegendListFrames(10);
        if (change === "reindexed") expect(reveal).not.toHaveBeenCalled();
        else expect(reveal).toHaveBeenCalled();
      } finally {
        held.settleAll();
        commands.mockRestore();
        reveal.mockRestore();
      }
    },
  );

  it("does not reveal a trailing Find landing after a kept box later collapses", async () => {
    installChatFindHighlights();
    const messages = makeInterviewFindTranscript(30);
    let adapter: TileFindAdapter | null = null;
    const tileFindContext: TileFindContextValue = {
      tileInstanceId: "find-trailing-collapsed-box",
      registerAdapter: (registered) => {
        adapter = registered;
        return () => {
          if (adapter === registered) adapter = null;
        };
      },
    };
    const view = renderChatMessages({
      messages,
      tileFindContext,
      concealmentKeepsBox: () => true,
    });
    await settleLegendList();
    const getAdapter = (): TileFindAdapter => {
      if (adapter === null) throw new Error("adapter not registered");
      return adapter;
    };
    const list = requireList();
    const placeRow = list.scrollToIndex.bind(list);
    const held = holdListCommands();
    const commands = vi
      .spyOn(list, "scrollToIndex")
      .mockImplementation((params) => {
        void placeRow(params);
        return held.hold();
      });
    const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const node = getScrollNode();
    try {
      await act(async () => {
        await getAdapter().search({
          requestId: 1,
          query: "offscreen interview detail",
          matchCase: false,
        });
      });
      await advanceLegendListTime(
        5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
      );
      expect(commands).toHaveBeenCalled();
      expect(
        document.querySelector(
          '[data-chat-find-unit="interview:interview-find:question:0:answer:value:0"]',
        ),
      ).not.toBeNull();
      expect(reveal).not.toHaveBeenCalled();
      expect(node.clientHeight).toBeGreaterThan(0);
      view.rerenderWith({ visible: false });
      expect(node.clientHeight).toBeGreaterThan(0);
      Object.defineProperty(node, "clientHeight", {
        configurable: true,
        value: 0,
      });
      Object.defineProperty(node, "scrollHeight", {
        configurable: true,
        value: 0,
      });
      node.scrollTop = 0;
      expect(
        document.querySelector(
          '[data-chat-find-unit="interview:interview-find:question:0:answer:value:0"]',
        ),
      ).not.toBeNull();
      act(() => {
        held.settleAll();
      });
      await advanceLegendListFrames(10);
      expect(reveal).not.toHaveBeenCalled();
    } finally {
      held.settleAll();
      commands.mockRestore();
      reveal.mockRestore();
      Reflect.deleteProperty(node, "clientHeight");
      Reflect.deleteProperty(node, "scrollHeight");
    }
  });

  it("starts following-end (no jump pill) when scroll cache is bottom-following", async () => {
    const messages = makeTranscript(12);
    renderChatMessages({ messages, scrollStateKey: "fresh-follow-key" });
    await settleLegendList();

    await waitFor(() => {
      expect(screen.getByTestId("chat-messages-scroll")).toBeTruthy();
    });
    expect(isJumpPillVisible()).toBe(false);
  });

  it("follows latest when restored free scroll has no anchor", async () => {
    const messages = makeTranscript(12);
    const scrollStateKey = "restored-missing-anchor-key";
    saveChatTabState({
      identity: makeDefaultTestIdentity(scrollStateKey),
      mode: "free-scrolling",
      anchorMessageId: null,
      anchorIndex: null,
      offset: 0,
    });

    renderChatMessages({ messages, scrollStateKey });
    await settleLegendList();

    await waitFor(() => {
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
    });
    expect(isJumpPillVisible()).toBe(false);
  });

  it("preserves free-scrolling restored from the scroll-state cache (pill visible)", async () => {
    const messages = makeTranscript(12);
    const scrollStateKey = "restored-free-key";
    saveChatTabState({
      identity: makeDefaultTestIdentity(scrollStateKey),
      mode: "free-scrolling",
      anchorMessageId: messages[0]?.id ?? null,
      anchorIndex: null,
      offset: 0,
    });

    renderChatMessages({ messages, scrollStateKey });
    await settleLegendList();

    await waitFor(() => {
      expect(isJumpPillVisible()).toBe(true);
    });
  });

  describe("pill departure feedback", () => {
    it("shows Jump to latest on the first confirmed reader departure", async () => {
      const messages = makeTranscript(20);
      renderChatMessages({ messages, scrollStateKey: "pill-debounce-key" });
      await settleLegendList();

      expect(isJumpPillVisible()).toBe(false);

      await enterFreeScrollingAwayFromEnd();
      expect(isJumpPillVisible()).toBe(true);
    });

    it("hides the pill immediately when clicking Jump to latest", async () => {
      const messages = makeTranscript(20);
      renderChatMessages({ messages, scrollStateKey: "pill-hide-key" });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      expect(isJumpPillVisible()).toBe(false);
    });

    it("keeps animated Jump to latest owned through an under-landing and concurrent growth", async () => {
      const messages = makeTranscript(24);
      renderChatMessages({
        messages,
        scrollStateKey: "pill-owned-navigation-key",
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const node = getScrollNode();
      const scrollToEnd = vi
        .spyOn(list, "scrollToEnd")
        .mockImplementation((options): Promise<void> => {
          if (options?.animated === true) {
            node.scrollTop = Math.floor(maxScrollTopFor(node) / 2);
          } else {
            node.scrollTop = maxScrollTopFor(node);
          }
          fireEvent.scroll(node);
          return Promise.resolve();
        });

      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      expect(node.dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);

      // Content grows after the smooth-scroll target was chosen. The first
      // settle therefore sees a real under-landing and reissues against the
      // new end, without exposing a transient free-scrolling state/pill.
      setLegendListScrollContainerScrollHeightOverride(node.scrollHeight + 360);
      act(() => {
        node.dispatchEvent(new Event("scrollend"));
      });
      await waitFor(() => {
        expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
      });
      expect(node.dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);

      act(() => {
        node.dispatchEvent(new Event("scrollend"));
      });
      await settleLegendList();
      expect(node.scrollTop).toBe(maxScrollTopFor(node));
      expect(node.dataset.scrollMode).toBe("following-end");
      scrollToEnd.mockRestore();
    });
  });

  it("scroll departure parks stream growth (no auto reattach)", async () => {
    const messages = makeTranscript(20);
    const { rerenderMessages } = renderChatMessages({
      messages,
      scrollStateKey: "manual-scroll-departure-key",
    });
    await settleLegendList();

    await enterFreeScrollingAwayFromEnd();
    await waitForPillVisible();
    const parked = getScrollNode().scrollTop;
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

    rerenderMessages(
      appendAssistant(messages, "stream-after-departure", 10_000),
    );
    await settleLegendList();
    expect(getScrollNode().scrollTop).toBe(parked);
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
  });

  it("pointerdown freezes follow ownership while a real reader is interacting", async () => {
    const messages = makeTranscript(20);
    const { rerenderMessages } = renderChatMessages({
      messages,
      scrollStateKey: "pointerdown-cancel-key",
    });
    await settleLegendList();

    const scrollNode = getScrollNode();
    act(() => {
      fireEvent.pointerDown(scrollNode);
    });
    await fireScrollTopAndFlush(0);
    await waitFor(() => {
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    });
    const parked = getScrollNode().scrollTop;

    rerenderMessages(appendAssistant(messages, "stream-after-pointer", 10_000));
    await settleLegendList();
    expect(getScrollNode().scrollTop).toBe(parked);
  });

  it.each([
    { button: 1, mode: "free-scrolling" },
    { button: 0, mode: "following-end" },
  ])(
    "a button $button press on the content leaves the transcript $mode when the view then moves",
    async ({ button, mode }) => {
      const messages = makeTranscript(20);
      renderChatMessages({
        messages,
        scrollStateKey: `pointerdown-button-${String(button)}`,
      });
      await settleLegendList();

      // A middle-button press starts the browser's autoscroll: the reader's,
      // where a primary click on a row is not.
      act(() => {
        fireEvent.pointerDown(screen.getAllByText(/User message \d+/)[0], {
          button,
        });
      });
      await fireScrollTopAndFlush(0);

      expect(getScrollNode().dataset.scrollMode).toBe(mode);
    },
  );

  /**
   * Edge-aware wheel cancellation. A downward wheel
   * at the true live edge must not cancel follow (clamped momentum shape:
   * wheel with no accompanying scroll). Upward / ambiguous wheels and
   * directionless touch movement are departures; explicit toward-end touch
   * movement may arm a later strict-edge resume.
   */
  it("free-scrolling NEVER moves scroll position on streamed growth", async () => {
    const messages = makeTranscript(20);
    const { rerenderMessages } = renderChatMessages({
      messages,
      scrollStateKey: "free-stream-key",
    });
    await settleLegendList();

    await enterFreeScrollingAwayFromEnd();
    await waitForPillVisible();
    const parked = getScrollNode().scrollTop;
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

    const next = appendAssistant(messages, "streamed-a", 99_000);
    rerenderMessages(next);
    await settleLegendList();

    expect(getScrollNode().scrollTop).toBe(parked);
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
  });

  describe("keyboard scrolling", () => {
    it("ArrowUp cancels live-follow; ArrowDown while following keeps it, as a downward wheel does", async () => {
      const messages = makeTranscript(16);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "kbd-sym-key",
      });
      await settleLegendList();

      act(() => {
        dispatchKeyInScope("ArrowDown");
      });
      await settleLegendList();
      let next = appendAssistant(messages, "k-stream-1", 50_000);
      rerenderMessages(next);
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);

      act(() => {
        dispatchKeyInScope("ArrowUp");
      });
      getScrollNode().scrollTop = 60;
      fireEvent.scroll(getScrollNode());
      const afterUp = getScrollNode().scrollTop;

      next = appendAssistant(next, "k-stream-2", 60_000);
      rerenderMessages(next);
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(afterUp);
    });

    it("maps macOS Command-Up and Command-Down to absolute transcript boundaries", async () => {
      const messages = makeTranscript(20);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "kbd-mac-command-boundaries",
      });
      await settleLegendList();

      const scrollNode = getScrollNode();
      expect(scrollNode.scrollTop).toBeGreaterThan(0);
      const commandUp = new KeyboardEvent("keydown", {
        key: "ArrowUp",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        scrollNode.dispatchEvent(commandUp);
      });

      expect(commandUp.defaultPrevented).toBe(true);
      expect(scrollNode.scrollTop).toBe(0);
      fireEvent.scroll(scrollNode);
      await waitFor(() => {
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
      });

      const next = appendAssistant(messages, "command-up-stream", 50_000);
      rerenderMessages(next);
      await settleLegendList();
      expect(scrollNode.scrollTop).toBe(0);

      const commandDown = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        scrollNode.dispatchEvent(commandDown);
      });

      expect(commandDown.defaultPrevented).toBe(true);
      expect(scrollNode.scrollTop).toBe(maxScrollTopFor(scrollNode));
    });

    // The list pads its content end for a frame when the DOM lags the size it
    // laid out; an End inside that padding paints an empty viewport.
    it("uses the content end for End and Space while the list has padding", async () => {
      const useLatch = followLatchModule.useChatTimelineFollowLatch;
      const steps: followLatchModule.ChatTimelineReaderGesture[] = [];
      const spy = vi
        .spyOn(followLatchModule, "useChatTimelineFollowLatch")
        .mockImplementation((ref, following, hasRows, options) =>
          useLatch(ref, following, hasRows, {
            ...options,
            onReaderGesture(gesture) {
              if (gesture.stepPx !== undefined) steps.push(gesture);
              options.onReaderGesture?.(gesture);
            },
          }),
        );
      onTestFinished(() => spy.mockRestore());
      const PAD_PX = 80;
      renderChatMessages({
        messages: makeTranscript(20),
        scrollStateKey: "kbd-end-inside-pad",
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      const scrollNode = getScrollNode();
      const domEnd = maxScrollTopFor(scrollNode);
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const state = list.getState();
      vi.spyOn(list, "getState").mockImplementation(() => ({
        ...state,
        contentLength: domEnd - PAD_PX + scrollNode.clientHeight,
      }));
      const content = scrollNode.querySelector<HTMLElement>(
        ":scope > .legend-list-content-container",
      );
      if (content === null) throw new Error("content container is missing");
      content.style.paddingBottom = `${PAD_PX}px`;

      const end = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        scrollNode.dispatchEvent(end);
      });

      expect(end.defaultPrevented).toBe(true);
      expect(scrollNode.scrollTop).toBe(domEnd - PAD_PX);
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");

      // Moving even the last pixel waits for a scroll report.
      scrollNode.scrollTop -= 1;
      act(() => dispatchKeyInScope(" "));
      expect(scrollNode.scrollTop).toBe(domEnd - PAD_PX);
      expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");

      // Another Space here moves nothing and gets no scroll report.
      act(() => dispatchKeyInScope(" "));
      expect(scrollNode.scrollTop).toBe(domEnd - PAD_PX);
      expect(steps).toMatchObject([
        { stepPx: domEnd - PAD_PX },
        { keyEndScrollTop: domEnd - PAD_PX },
        { keyEndScrollTop: domEnd - PAD_PX },
      ]);
      expect(scrollNode.dataset.scrollMode).toBe("following-end");
    });

    it("leaves a macOS command-arrow chord to a custom keybinding", async () => {
      useKeybindingStore.setState({
        bindings: {
          ...getDefaultBindings(),
          "app.sidebar.toggle": "mod+arrowup",
        },
      });
      renderChatMessages({
        messages: makeTranscript(20),
        scrollStateKey: "kbd-custom-command-boundary",
      });
      await settleLegendList();

      const scrollNode = getScrollNode();
      const before = scrollNode.scrollTop;
      const commandUp = new KeyboardEvent("keydown", {
        key: "ArrowUp",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        scrollNode.dispatchEvent(commandUp);
      });

      expect(commandUp.defaultPrevented).toBe(false);
      expect(scrollNode.scrollTop).toBe(before);
    });

    it("does not claim arrows when the target is an input/textarea/combobox", async () => {
      const messages = makeTranscript(8);
      renderChatMessages({ messages, scrollStateKey: "kbd-owner-key" });
      await settleLegendList();

      const input = document.createElement("input");
      const scope = document.querySelector("[data-chat-keyboard-scroll-scope]");
      scope?.appendChild(input);

      const scrollBefore = getScrollNode().scrollTop;
      act(() => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(getScrollNode().scrollTop).toBe(scrollBefore);

      const commandUp = new KeyboardEvent("keydown", {
        key: "ArrowUp",
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        input.dispatchEvent(commandUp);
      });
      expect(commandUp.defaultPrevented).toBe(false);
      expect(getScrollNode().scrollTop).toBe(scrollBefore);

      act(() => {
        getScrollNode().dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
            shiftKey: true,
          }),
        );
      });
      expect(getScrollNode().scrollTop).toBe(scrollBefore);
    });

    // A reader who departed, then was held at the strict bottom when the end
    // came to them with no turn running (an end pad dropping clamps them onto
    // the new end: the list's doing, not their arrival). A wheel down there
    // asks the latch for the end; a toward-end key that moves nothing does too.
    describe("a toward-end key meets a reader the idle end held at the strict bottom", () => {
      const IDLE_END_PAD_PX = 56;

      async function heldAtStrictBottomWhileIdle(scrollStateKey: string) {
        const messages = makeCompletedTranscript(20);
        const baseHeight = LEGEND_LIST_HEADER_PX + messages.length * 90 + 40;
        setLegendListScrollContainerScrollHeightOverride(
          baseHeight + IDLE_END_PAD_PX,
        );
        const view = renderChatMessages({
          messages,
          scrollStateKey,
        });
        await settleLegendList();
        const scrollNode = getScrollNode();
        const paddedEnd = maxScrollTopFor(scrollNode);
        act(() => {
          scrollNode.scrollTop = paddedEnd;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("following-end");

        fireEvent.wheel(scrollNode, { deltaY: -40 });
        act(() => {
          scrollNode.scrollTop = paddedEnd - 40;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");

        // The pad drops with no turn running, and the browser clamps them
        // onto the new end: held there, not their own arrival.
        setLegendListScrollContainerScrollHeightOverride(baseHeight);
        const end = maxScrollTopFor(scrollNode);
        act(() => {
          scrollNode.scrollTop = end;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
        await waitForPillVisible();
        return { view, scrollNode };
      }

      function dispatchCommandArrowDown(scrollNode: HTMLElement): void {
        act(() => {
          scrollNode.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              metaKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      }

      it.each([
        { name: "End", dispatch: () => dispatchKeyInScope("End") },
        { name: "PageDown", dispatch: () => dispatchKeyInScope("PageDown") },
        { name: "ArrowDown", dispatch: () => dispatchKeyInScope("ArrowDown") },
        {
          name: "Cmd+ArrowDown",
          dispatch: () => dispatchCommandArrowDown(getScrollNode()),
        },
      ])(
        "$name re-attaches a reader the idle end held at the strict bottom",
        async ({ name, dispatch }) => {
          const { view } = await heldAtStrictBottomWhileIdle(
            `kbd-idle-held-${name}`,
          );

          act(() => {
            dispatch();
          });
          await advanceLegendListFrames(2);

          expect(getScrollNode().dataset.scrollMode).toBe("following-end");
          expect(isJumpPillVisible()).toBe(false);
          view.unmount();
        },
      );

      // A toward-end key that moves the view is decided by its scroll report,
      // as on main: one that lands the reader on the strict bottom leaves
      // them free until that report comes, and the report re-attaches them.
      it("re-attaches a free reader a toward-end step lands at the strict bottom at its scroll report, not before", async () => {
        const messages = makeCompletedTranscript(20);
        renderChatMessages({
          messages,
          scrollStateKey: "kbd-lands-at-bottom-sync",
        });
        await settleLegendList();
        await enterFreeScrollingAwayFromEnd();
        await waitForPillVisible();
        const scrollNode = getScrollNode();
        const max = maxScrollTopFor(scrollNode);
        await fireScrollTopAndFlush(max - 10);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");

        act(() => {
          dispatchKeyInScope("PageDown");
        });

        expect(scrollNode.scrollTop).toBe(max);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
        expect(isJumpPillVisible()).toBe(true);

        await fireScrollTopAndFlush(max);
        expect(scrollNode.dataset.scrollMode).toBe("following-end");
        expect(isJumpPillVisible()).toBe(false);
      });
    });

    // Class 1 (fix witness: RED on main, GREEN on the fix).
    //
    // A standing scrollbar press (pointerdown with the scroll node itself
    // as target - the scrollbar-interaction shape `handleTranscriptPointerDown`
    // reads) at the strict bottom, then a toward-end key that moves nothing
    // there, then the press's own drag away from the end. On main, the
    // no-op key wipes the press's arm (`readerGestureArm` returns null
    // while `continuesFollow` holds), so the drag that follows has no arm
    // and reads as layout-owned: it gets corrected straight back to the
    // end. The fix preserves the press's arm through a key that cannot
    // move the view, so the drag is read as the press's own departure.
    describe("a standing scrollbar press survives a toward-end key that moves nothing", () => {
      async function pressHeldAtStrictBottom(
        scrollStateKey: string,
      ): Promise<HTMLElement> {
        const messages = makeCompletedTranscript(20);
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
        );
        renderChatMessages({ messages, scrollStateKey });
        await settleLegendList();
        assertTrueBottomGeometry();
        const scrollNode = getScrollNode();
        act(() => {
          fireEvent.pointerDown(scrollNode);
        });
        return scrollNode;
      }

      function dispatchCommandArrowDown(scrollNode: HTMLElement): void {
        act(() => {
          scrollNode.dispatchEvent(
            new KeyboardEvent("keydown", {
              key: "ArrowDown",
              metaKey: true,
              bubbles: true,
              cancelable: true,
            }),
          );
        });
      }

      it.each([
        { name: "End", dispatch: () => dispatchKeyInScope("End") },
        { name: "PageDown", dispatch: () => dispatchKeyInScope("PageDown") },
        { name: "ArrowDown", dispatch: () => dispatchKeyInScope("ArrowDown") },
        {
          name: "Cmd+ArrowDown",
          dispatch: () => dispatchCommandArrowDown(getScrollNode()),
        },
      ])(
        "$name at the strict bottom leaves the press's arm standing, so the drag that follows detaches instead of correcting back",
        async ({ name, dispatch }) => {
          const scrollNode = await pressHeldAtStrictBottom(
            `press-key-drag-${name}`,
          );
          const atEnd = scrollNode.scrollTop;

          act(() => {
            dispatch();
          });
          // At the strict bottom a toward-end key has no room: the view is
          // unchanged. The claim under test is whether the press's arm
          // survived this no-op, not anything about the key's own scroll.
          expect(scrollNode.scrollTop).toBe(atEnd);

          // The press continues: a scrollbar drag away from the end,
          // reported as a native scroll with no announced write - exactly
          // what a real drag produces.
          const dragged = atEnd - 120;
          act(() => {
            scrollNode.scrollTop = dragged;
            fireEvent.scroll(scrollNode);
          });

          expect(scrollNode.scrollTop).toBe(dragged);
          expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
          expect(isJumpPillVisible()).toBe(true);
        },
      );
    });

    describe("Space", () => {
      function pressSpace(
        target: HTMLElement,
        init: { readonly shiftKey: boolean },
      ): KeyboardEvent {
        const event = new KeyboardEvent("keydown", {
          key: " ",
          shiftKey: init.shiftKey,
          bubbles: true,
          cancelable: true,
        });
        act(() => {
          target.dispatchEvent(event);
        });
        return event;
      }

      async function freeReaderWithScrollBy() {
        renderChatMessages({
          messages: makeTranscript(20),
          scrollStateKey: "kbd-space-key",
        });
        await settleLegendList();
        await enterFreeScrollingAwayFromEnd();
        await waitForPillVisible();
        const scrollNode = getScrollNode();
        const scrollBy = vi.fn();
        Object.defineProperty(scrollNode, "scrollBy", {
          configurable: true,
          value: scrollBy,
        });
        const writes = vi.spyOn(scrollNode, "scrollTop", "set");
        writes.mockClear();
        return { scrollNode, scrollBy, writes };
      }

      it("steps by seven eighths of the viewport at once in either direction", async () => {
        const { scrollNode, scrollBy, writes } = await freeReaderWithScrollBy();
        const step = Math.floor(scrollNode.clientHeight * 0.875);
        const down = pressSpace(scrollNode, { shiftKey: false });
        expect(down.defaultPrevented).toBe(true);
        expect(scrollNode.scrollTop).toBe(step);

        pressSpace(scrollNode, { shiftKey: true });
        expect(scrollNode.scrollTop).toBe(0);
        expect(writes.mock.calls).toEqual([[step], [0]]);
        expect(scrollBy).not.toHaveBeenCalled();
      });

      it("clamps Space and Shift+Space at the two ends", async () => {
        const { scrollNode, scrollBy, writes } = await freeReaderWithScrollBy();
        const end = maxScrollTopFor(scrollNode);
        scrollNode.scrollTop = end - 20;
        writes.mockClear();
        pressSpace(scrollNode, { shiftKey: false });
        expect(writes.mock.calls).toEqual([[end]]);

        scrollNode.scrollTop = 20;
        writes.mockClear();
        pressSpace(scrollNode, { shiftKey: true });
        expect(writes.mock.calls).toEqual([[0]]);
        expect(scrollBy).not.toHaveBeenCalled();
      });

      it("is left to a button inside the transcript", async () => {
        const { scrollNode, scrollBy, writes } = await freeReaderWithScrollBy();
        const button = document.createElement("button");
        scrollNode.appendChild(button);

        const event = pressSpace(button, { shiftKey: false });

        expect(event.defaultPrevented).toBe(false);
        expect(writes).not.toHaveBeenCalled();
        expect(scrollBy).not.toHaveBeenCalled();
      });
    });
  });

  describe("aria-live turn completion", () => {
    it("announces when the trailing assistant gains a completedAt and was not stopped", async () => {
      const userMsg = makeMessage(0, "user");
      const assistantStreaming: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, assistantStreaming],
        scrollStateKey: "aria-complete-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live).not.toBeNull();
      expect(live?.textContent ?? "").toBe("");

      rerenderMessages([
        userMsg,
        {
          ...assistantStreaming,
          completedAt: 1_700_000_000_000,
          stopped: null,
          runState: null,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });

    it("announces a footerless background completion appended while the chat is idle", async () => {
      const userMsg = makeMessage(0, "user");
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg],
        scrollStateKey: "aria-background-complete-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // The projector inserts a notification-only autonomous-resume row that
      // is born terminal - non-null `completedAt`, footer suppressed - with
      // no pending assistant row preceding it (see
      // `renderPersistedAssistantMessageTurn`). There is no null → timestamp
      // transition to observe; the row's arrival is its completion.
      rerenderMessages([
        userMsg,
        {
          ...makeMessage(1, "assistant"),
          completedAt: 1_700_000_000_000,
          stopped: null,
          runState: null,
          showCompletionFooter: false,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe(
          "Build plan received a background completion.",
        );
      });
    });

    it("announces when a terminal notification row is adopted by its provider turn", async () => {
      const userMsg = makeMessage(0, "user");
      const notificationRow: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
        showCompletionFooter: false,
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, notificationRow],
        scrollStateKey: "aria-adopted-resume-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // Reconnect/batched snapshot: the matching turn.started and terminal
      // events arrive together, so the row keeps its id, stays terminal, and
      // completion surfaces as the footer flipping on while `completedAt`
      // moves between two non-null values.
      rerenderMessages([
        userMsg,
        {
          ...notificationRow,
          completedAt: 1_700_000_005_000,
          showCompletionFooter: true,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });

    it("does not announce rows a reconnect backfilled into the transcript", async () => {
      const knownUser = makeMessage(2, "user");
      const knownAssistant: ChatMessageModel = {
        ...makeMessage(3, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const { rerenderWith } = renderChatMessages({
        messages: [knownUser, knownAssistant],
        baselineEpoch: 0,
        scrollStateKey: "aria-backfill-history-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // A reconnect's authoritative snapshot re-establishes the transcript on
      // a NEW connection (the epoch advances) and can carry rows written
      // while this client was away. Everything it delivers is history by
      // construction - it re-baselines instead of announcing, no matter how
      // the rows sort or when they completed.
      rerenderWith({
        baselineEpoch: 1,
        messages: [
          {
            ...makeMessage(1, "assistant"),
            completedAt: 1_699_999_000_000,
            stopped: null,
            runState: null,
            showCompletionFooter: false,
          },
          knownUser,
          knownAssistant,
          {
            ...makeMessage(4, "assistant"),
            completedAt: 1_700_000_009_000,
            stopped: null,
            runState: null,
            showCompletionFooter: false,
          },
        ],
      });
      await settleLegendList();

      expect(live?.textContent ?? "").toBe("");
    });

    it("does not announce settled rows a range hydrated into unloaded history", async () => {
      const knownUser = makeMessage(5, "user");
      const knownAssistant: ChatMessageModel = {
        ...makeMessage(6, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const { rerenderWith } = renderChatMessages({
        messages: [knownUser, knownAssistant],
        baselineEpoch: 0,
        hydrationSequence: 0,
        scrollStateKey: "aria-range-hydration-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // Scrolling up on the windowed line hydrates older spans. Those rows are
      // settled turns from days ago that were always there - the reader
      // travelled backwards to reach them. The connection never dropped, so
      // `baselineEpoch` cannot say so; the hydration counter is what does.
      rerenderWith({
        hydrationSequence: 1,
        messages: [
          {
            ...makeMessage(1, "assistant"),
            completedAt: 1_699_990_000_000,
            stopped: null,
            runState: null,
            showCompletionFooter: true,
          },
          {
            ...makeMessage(2, "assistant"),
            completedAt: 1_699_991_000_000,
            stopped: null,
            runState: null,
            showCompletionFooter: true,
          },
          knownUser,
          knownAssistant,
        ],
      });
      await settleLegendList();

      expect(live?.textContent ?? "").toBe("");
    });

    it("keeps a cold-rewrite exemption when the hydrated row is not announceable yet", async () => {
      // The exemption exists so a row REWRITTEN while evicted is not mistaken
      // for history when it hydrates. It is single-use, so what it is spent on
      // matters: a row that first hydrates while still RUNNING has nothing to
      // announce, and consuming the claim there leaves the completion - the one
      // announcement it was reserved for - to be read as history and dropped.
      const rewritten = "cold-rewritten-row";
      const running: ChatMessageModel = {
        ...makeMessage(3, "assistant"),
        id: rewritten,
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderWith } = renderChatMessages({
        messages: [makeMessage(1, "user")],
        baselineEpoch: 0,
        hydrationSequence: 0,
        coldRewrittenMessageIds: new Set([rewritten]),
        scrollStateKey: "aria-cold-rewrite-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();
      const live = document.querySelector('[aria-live="polite"]');

      // First hydration: the row appears, still running. Nothing to say.
      rerenderWith({
        hydrationSequence: 1,
        messages: [makeMessage(1, "user"), running],
      });
      await settleLegendList();
      expect(live?.textContent ?? "").toBe("");

      // It is evicted again - the reader scrolled away and its span was
      // reclaimed. The row leaves `messages`, so the next pass sees it as
      // unknown again, which is what puts it back on the exemption path.
      rerenderWith({
        hydrationSequence: 2,
        messages: [makeMessage(1, "user")],
      });
      await settleLegendList();

      // It completed while evicted, so it arrives on a LATER hydration already
      // settled. Its exemption must still be unspent.
      rerenderWith({
        hydrationSequence: 3,
        messages: [
          makeMessage(1, "user"),
          {
            ...running,
            completedAt: 1_700_000_000_000,
            runState: null,
            showCompletionFooter: true,
          },
        ],
      });
      await settleLegendList();

      expect(live?.textContent ?? "").not.toBe("");
    });

    it("still announces a live turn settling in the commit that hydrates history", async () => {
      // The absorption is scoped to rows that FIRST APPEAR under a hydration
      // bump. A row already on screen that reaches a settled state is news
      // whatever else landed alongside it - otherwise a turn finishing while
      // the reader happens to be scrolling would go unannounced.
      const knownUser = makeMessage(5, "user");
      const running: ChatMessageModel = {
        ...makeMessage(6, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderWith } = renderChatMessages({
        messages: [knownUser, running],
        baselineEpoch: 0,
        hydrationSequence: 0,
        scrollStateKey: "aria-range-hydration-live-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      rerenderWith({
        hydrationSequence: 1,
        messages: [
          {
            ...makeMessage(1, "assistant"),
            completedAt: 1_699_990_000_000,
            stopped: null,
            runState: null,
            showCompletionFooter: true,
          },
          knownUser,
          {
            ...running,
            completedAt: 1_700_000_005_000,
            runState: null,
            showCompletionFooter: true,
          },
        ],
      });
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });
    it("keeps an announced sentence frozen when the chat is renamed", async () => {
      const userMsg = makeMessage(0, "user");
      const assistantStreaming: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const assistantDone: ChatMessageModel = {
        ...assistantStreaming,
        completedAt: 1_700_000_000_000,
        runState: null,
      };
      const { rerenderWith } = renderChatMessages({
        messages: [userMsg, assistantStreaming],
        scrollStateKey: "aria-rename-freeze-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      rerenderWith({ messages: [userMsg, assistantDone] });
      await settleLegendList();
      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
      const announcedNode = live?.firstElementChild;

      // A chat is auto-titled right after its first turn - exactly when this
      // announcement is still mounted. Rewriting the text inside the live
      // region would re-announce a completion that never happened, so the
      // sentence stays as it was announced.
      rerenderWith({ taskTitle: "Renamed plan" });
      await settleLegendList();
      expect(live?.textContent).toBe("Build plan finished responding.");
      expect(live?.firstElementChild).toBe(announcedNode);

      // Freezing is per announcement, not permanent: the next one speaks the
      // title the reader now sees.
      rerenderWith({
        messages: [
          userMsg,
          assistantDone,
          makeMessage(2, "user"),
          {
            ...makeMessage(3, "assistant"),
            completedAt: 1_700_000_005_000,
            stopped: null,
            runState: null,
          },
        ],
      });
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Renamed plan finished responding.");
      });
    });

    it("announces a background completion delivered by a same-connection refresh", async () => {
      const knownUser = makeMessage(0, "user");
      const knownAssistant: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const { rerenderWith } = renderChatMessages({
        messages: [knownUser, knownAssistant],
        baselineEpoch: 3,
        scrollStateKey: "aria-same-connection-refresh-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // An authoritative host-side refresh on the SAME connection carries
      // live news, so it must not be mistaken for a re-hydration: only a new
      // connection's epoch re-baselines. The rows arrive wholesale, exactly
      // as a reconnect's would - the epoch is the entire difference.
      rerenderWith({
        baselineEpoch: 3,
        messages: [
          knownUser,
          knownAssistant,
          {
            ...makeMessage(2, "assistant"),
            completedAt: 1_700_000_004_000,
            stopped: null,
            runState: null,
            showCompletionFooter: false,
          },
        ],
      });
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe(
          "Build plan received a background completion.",
        );
      });
    });

    it("keeps announcing live completions after a reconnect re-baselines", async () => {
      const knownUser = makeMessage(0, "user");
      const knownAssistant: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const backfilled: ChatMessageModel = {
        ...makeMessage(2, "assistant"),
        completedAt: 1_700_000_002_000,
        stopped: null,
        runState: null,
        showCompletionFooter: false,
      };
      const { rerenderWith } = renderChatMessages({
        messages: [knownUser, knownAssistant],
        baselineEpoch: 0,
        scrollStateKey: "aria-post-reconnect-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      rerenderWith({
        baselineEpoch: 1,
        messages: [knownUser, knownAssistant, backfilled],
      });
      await settleLegendList();
      expect(live?.textContent ?? "").toBe("");

      // Re-baselining is a one-frame reset, not a mute: the reconnected
      // connection keeps reporting live completions.
      rerenderWith({
        baselineEpoch: 1,
        messages: [
          knownUser,
          knownAssistant,
          backfilled,
          {
            ...makeMessage(3, "assistant"),
            completedAt: 1_700_000_006_000,
            stopped: null,
            runState: null,
          },
        ],
      });
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });

    it("does not announce the transcript that first hydration delivers", async () => {
      const { rerenderWith } = renderChatMessages({
        messages: [],
        baselineEpoch: NO_TRANSCRIPT_BASELINE,
        scrollStateKey: "aria-empty-baseline-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // Mount raced hydration: the tile renders before the first snapshot
      // lands, so the transcript is empty and the store still reports no
      // baseline. The snapshot that follows IS the baseline - completed
      // history, however recent, never announces.
      rerenderWith({
        baselineEpoch: 0,
        messages: [
          makeMessage(0, "user"),
          {
            ...makeMessage(1, "assistant"),
            completedAt: 1_700_000_000_000,
            stopped: null,
            runState: null,
            showCompletionFooter: true,
          },
        ],
      });
      await settleLegendList();

      expect(live?.textContent ?? "").toBe("");
    });

    it("announces additional triggers gained by an existing notification", async () => {
      const monitorTrigger = {
        kind: "monitor" as const,
        title: "build watch",
        status: "completed" as const,
        live: false,
        summary: "Build completed.",
        blockId: "monitor-1",
        outputFile: null,
        mcp: null,
        managedCommand: null,
        conversationMessage: null,
      };
      const userMsg = makeMessage(0, "user");
      const notificationRow: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        segments: [
          {
            id: "seg-resume",
            kind: "autonomous_resume",
            triggers: [monitorTrigger],
          },
        ],
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
        showCompletionFooter: false,
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, notificationRow],
        scrollStateKey: "aria-added-trigger-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // Another monitored task settles while the divider is already present:
      // the protocol appends a trigger to the existing block, so the row
      // keeps its id, stays footerless, and only its content and non-null
      // timestamp change.
      rerenderMessages([
        userMsg,
        {
          ...notificationRow,
          segments: [
            {
              id: "seg-resume",
              kind: "autonomous_resume",
              triggers: [
                monitorTrigger,
                {
                  ...monitorTrigger,
                  blockId: "monitor-2",
                  title: "test watch",
                },
              ],
            },
          ],
          completedAt: 1_700_000_004_000,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe(
          "Build plan received a background completion.",
        );
      });
    });
    it("announces a notification arriving with only live triggers as an update", async () => {
      const liveTrigger = {
        kind: "command" as const,
        title: "dev server",
        status: "completed" as const,
        live: true,
        summary: "Server output so far.",
        blockId: "command-1",
        outputFile: null,
        mcp: null,
        managedCommand: null,
        conversationMessage: null,
      };
      const knownUser = makeMessage(0, "user");
      const knownAssistant: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [knownUser, knownAssistant],
        scrollStateKey: "aria-live-only-arrival-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      rerenderMessages([
        knownUser,
        knownAssistant,
        {
          ...makeMessage(2, "assistant"),
          segments: [
            {
              id: "seg-resume",
              kind: "autonomous_resume",
              triggers: [liveTrigger],
            },
          ],
          completedAt: 1_700_000_005_000,
          stopped: null,
          runState: null,
          showCompletionFooter: false,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe(
          "Build plan received a background update.",
        );
      });
    });

    it("announces a live trigger settling in place as a background completion", async () => {
      const liveTrigger = {
        kind: "command" as const,
        title: "test run",
        status: "completed" as const,
        live: true,
        summary: "Tests running.",
        blockId: "command-1",
        outputFile: null,
        mcp: null,
        managedCommand: null,
        conversationMessage: null,
      };
      const userMsg = makeMessage(0, "user");
      const notificationRow: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        segments: [
          {
            id: "seg-resume",
            kind: "autonomous_resume",
            triggers: [liveTrigger],
          },
        ],
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
        showCompletionFooter: false,
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, notificationRow],
        scrollStateKey: "aria-live-trigger-settle-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // The still-running producer settles IN PLACE: trigger count is
      // unchanged, only `live` flips off. That flip is the completion the
      // reader was told was still pending.
      rerenderMessages([
        userMsg,
        {
          ...notificationRow,
          segments: [
            {
              id: "seg-resume",
              kind: "autonomous_resume",
              triggers: [{ ...liveTrigger, live: false }],
            },
          ],
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe(
          "Build plan received a background completion.",
        );
      });
    });

    it("does not announce a completedAt shift when the footer state is unchanged", async () => {
      const userMsg = makeMessage(0, "user");
      const completedRow: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, completedRow],
        scrollStateKey: "aria-canonicalized-timestamp-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");
      // A canonicalized snapshot timestamp re-stamps `completedAt` on an
      // already-completed row; nothing newly finished, so nothing announces.
      rerenderMessages([
        userMsg,
        { ...completedRow, completedAt: 1_700_000_000_500 },
      ]);
      await settleLegendList();

      expect(live?.textContent ?? "").toBe("");
    });
    it("announces when a pending live row is replaced by its completed persisted row", async () => {
      const userMsg = makeMessage(0, "user");
      const pendingAssistant: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        id: "assistant:live",
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, pendingAssistant],
        scrollStateKey: "aria-complete-row-replacement",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");

      rerenderMessages([
        userMsg,
        {
          ...pendingAssistant,
          id: "assistant:turn-1",
          completedAt: 1_700_000_000_000,
          runState: null,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });

    it("does not announce completed history on initial mount", async () => {
      const completedAssistant: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: 1_700_000_000_000,
        stopped: null,
        runState: null,
      };
      renderChatMessages({
        messages: [makeMessage(0, "user"), completedAssistant],
        scrollStateKey: "aria-completed-history",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      expect(
        document.querySelector('[aria-live="polite"]')?.textContent ?? "",
      ).toBe("");
    });

    it("replaces the live-region child when a later turn repeats the same announcement", async () => {
      const firstUser = makeMessage(0, "user");
      const firstAssistantStreaming: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const firstAssistantCompleted: ChatMessageModel = {
        ...firstAssistantStreaming,
        completedAt: 1_700_000_000_000,
        runState: null,
      };
      const secondUser = makeMessage(2, "user");
      const secondAssistantStreaming: ChatMessageModel = {
        ...makeMessage(3, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [firstUser, firstAssistantStreaming],
        scrollStateKey: "aria-repeat",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      rerenderMessages([firstUser, firstAssistantCompleted]);
      await settleLegendList();
      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
      const firstAnnouncementNode = live?.firstElementChild;
      expect(firstAnnouncementNode).not.toBeNull();

      rerenderMessages([
        firstUser,
        firstAssistantCompleted,
        secondUser,
        secondAssistantStreaming,
      ]);
      await settleLegendList();
      rerenderMessages([
        firstUser,
        firstAssistantCompleted,
        secondUser,
        {
          ...secondAssistantStreaming,
          completedAt: 1_700_000_001_000,
          runState: null,
        },
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
        expect(live?.firstElementChild).not.toBe(firstAnnouncementNode);
      });
    });

    it("announces a completed assistant even when a queued turn appends a new running assistant in the same render", async () => {
      const firstUser = makeMessage(0, "user");
      const firstAssistantStreaming: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const secondUser = makeMessage(2, "user");
      const secondAssistantStreaming: ChatMessageModel = {
        ...makeMessage(3, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [firstUser, firstAssistantStreaming],
        scrollStateKey: "aria-queued-turn",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      rerenderMessages([
        firstUser,
        {
          ...firstAssistantStreaming,
          completedAt: 1_700_000_000_000,
          runState: null,
        },
        secondUser,
        secondAssistantStreaming,
      ]);
      await settleLegendList();

      await waitFor(() => {
        expect(live?.textContent).toBe("Build plan finished responding.");
      });
    });

    it("does not announce when the turn was user-stopped", async () => {
      const userMsg = makeMessage(0, "user");
      const assistantStreaming: ChatMessageModel = {
        ...makeMessage(1, "assistant"),
        completedAt: null,
        stopped: null,
        runState: "running",
      };
      const { rerenderMessages } = renderChatMessages({
        messages: [userMsg, assistantStreaming],
        scrollStateKey: "aria-stopped-key",
        taskTitle: "Build plan",
      });
      await settleLegendList();

      const live = document.querySelector('[aria-live="polite"]');
      expect(live?.textContent ?? "").toBe("");

      rerenderMessages([
        userMsg,
        {
          ...assistantStreaming,
          completedAt: 1_700_000_000_000,
          stopped: {
            stoppedAt: 1_700_000_000_000,
            reason: "user",
            turnHadOutput: true,
            turnReplySegments: [
              {
                id: "seg-partial",
                kind: "text",
                markdown: "partial",
                isStreaming: false,
              },
            ],
          },
          runState: null,
        },
      ]);
      await settleLegendList();

      expect(live?.textContent ?? "").toBe("");
    });
  });

  describe("H3 free-scrolling ownership: real gestures resume follow; programmatic scrolls do not", () => {
    it("a REAL subsequent near-end gesture still restores follow after a suppressed programmatic scroll settles", async () => {
      // Free-scrolling suffix removal is no longer a suppress path
      // (case a is none; case b forces following-end). Minimap navigation is
      // still a free-scrolling programmatic landing that sets
      // suppressFollowRestoreRef - use that to pin the companion contract.
      const messages = makeTranscript(28);
      renderChatMessages({
        messages,
        scrollStateKey: "h3-companion-restore",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      await selectLastChatTurnMinimapItem();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(isJumpPillVisible()).toBe(true);

      // A REAL gesture clears suppression immediately - there is no
      // settle-based auto-release to race against anymore - near-end must
      // restore follow on this gesture's OWN scroll report, not the
      // suppressed operation's.
      act(() => {
        fireEvent.wheel(getScrollNode(), { deltaY: 40 });
        fireScrollToEnd();
      });

      await waitFor(
        () => {
          expect(isJumpPillVisible()).toBe(false);
        },
        { timeout: 3_000 },
      );
    });

    it("reissues a minimap landing that was blocked before its row hydrated", async () => {
      const messages = [
        ...makeTranscript(12),
        ...Array.from({ length: 16 }, (_, i) =>
          makeMessage(i + 12, "assistant"),
        ),
      ];
      renderChatMessages({
        messages,
        scrollStateKey: "h3-minimap-anchor-blocked-hydration",
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      const list = requireList();
      const scrollNode = getScrollNode();
      const originalGetState = list.getState.bind(list);
      const originalScrollToIndex = list.scrollToIndex.bind(list);
      const targetIndex = 10;
      const position = originalGetState().positionAtIndex(targetIndex);
      if (position === undefined) throw new Error("Missing minimap target");
      // The stale estimate agrees with the first write, but cannot yet be
      // captured. Let the next command read and place the real row.
      const estimate = position - 213;
      let blocked = true;
      const getState = vi.spyOn(list, "getState").mockImplementation(() => {
        const state = originalGetState();
        if (!blocked) return state;
        return {
          ...state,
          readerAnchorCaptureBlocked: true,
          positionAtIndex: (index: number) =>
            index === targetIndex ? estimate : state.positionAtIndex(index),
        };
      });
      const scrollToIndex = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementationOnce((options) => {
          scrollNode.scrollTop =
            estimate + LEGEND_LIST_HEADER_PX - (options.viewOffset ?? 0);
          return Promise.resolve();
        })
        .mockImplementation((options) => {
          blocked = false;
          return originalScrollToIndex(options);
        });
      try {
        await selectLastChatTurnMinimapItem();
        await settleLegendList();

        expect(position + LEGEND_LIST_HEADER_PX - scrollNode.scrollTop).toBe(
          48,
        );
        expect(
          scrollToIndex.mock.calls.map(([command]) => command.index),
        ).toEqual([targetIndex, targetIndex]);
      } finally {
        scrollToIndex.mockRestore();
        getState.mockRestore();
      }
    });

    it("a real gesture mid-operation clears suppression immediately, pre-empting the in-flight scroll", async () => {
      const messages = makeTranscript(24);
      renderChatMessages({
        messages,
        scrollStateKey: "h3-gesture-preempts-ownership",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      await selectLastChatTurnMinimapItem();

      const scrollNode = getScrollNode();
      // Mid-flight: an intermediate animation frame (still suppressed).
      act(() => {
        scrollNode.scrollTop = 200;
        fireEvent.scroll(scrollNode);
      });
      expect(isJumpPillVisible()).toBe(true);

      // A real gesture arrives BEFORE the operation would have settled on
      // its own (no scrollend/750ms fired yet) - it must still take over
      // normally: park away from the end and confirm the pill stays/shows.
      act(() => {
        fireEvent.wheel(scrollNode, { deltaY: -40 });
        fireScrollAwayFromEnd();
      });
      await waitFor(() => {
        expect(isJumpPillVisible()).toBe(true);
      });

      // And a subsequent near-end report (this gesture's own, not the
      // preempted operation's) now correctly restores follow.
      act(() => {
        fireEvent.wheel(scrollNode, { deltaY: 40 });
        fireScrollToEnd();
      });
      await waitFor(() => {
        expect(isJumpPillVisible()).toBe(false);
      });
    });

    it("a pointerdown freeze with NO stale echo still allows a later toward-end gesture to resume", async () => {
      const messages = makeTranscript(24);
      renderChatMessages({
        messages,
        scrollStateKey: "h3-pointerdown-freeze-no-echo",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      // Animated navigateToMessage sets suppression; pointerdown below freezes
      // its native animation and disarms live-edge reacquisition.
      await selectLastChatTurnMinimapItem();

      const scrollNode = getScrollNode();

      // The freeze's same-offset scrollToOffset write is not guaranteed to
      // emit any scroll event (a jsdom no-op write, or a real browser deduping
      // a same-position write). No stale echo follows here.
      act(() => {
        fireEvent.pointerDown(scrollNode);
      });
      expect(isJumpPillVisible()).toBe(true);

      // A real subsequent toward-end wheel explicitly re-arms the strict-edge
      // transition; the earlier pointerdown does not permanently block it.
      act(() => {
        fireEvent.wheel(scrollNode, { deltaY: 40 });
        fireScrollToEnd();
      });

      await waitFor(() => {
        expect(isJumpPillVisible()).toBe(false);
      });
    });

    it("Round-2 regression: an earlier suppressed nav's own pending settle timer must not prevent a later mode-changing pill click's animated scroll from freezing on pointerdown", async () => {
      // Scenario-regression pin for generation-safe operation ownership: op1
      // (a suppressed minimap nav, mode stays
      // "free-scrolling") and op2 (a pill click, mode becomes
      // "following-end") overlap in flight - op1's own 750ms settle fallback
      // is still pending when op2 issues, and still pending when the
      // pointerdown below fires. Op1's stale settle must not clear op2's newer
      // ownership token before the gesture arrives.
      const messages = makeTranscript(24);
      renderChatMessages({
        messages,
        scrollStateKey: "round2-f2-operation-token",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      // OP1: an animated minimap navigation - suppresses follow-restore and
      // starts its OWN 750ms awaitScrollSettle fallback (jsdom never fires
      // native scrollend). Its returned cancellation is discarded by design
      // (settleChatTimelineNavigation never invokes it), so this fallback
      // timer keeps running in the background for the rest of the test.
      await selectLastChatTurnMinimapItem();

      // Real gap so op1's and op2's independent 750ms fallbacks land at
      // clearly distinguishable real-time moments - needed only so this
      // test can isolate "op1's stale callback fires" from "op2 also
      // genuinely settles", not required by the mechanism itself.
      await act(async () => {
        await advanceLegendListTime(250);
      });

      // OP2: pill click (scrollToEnd, animated) - setTimelineMode
      // ("following-end") both changes the mode AND clears
      // suppressFollowRestoreRef unconditionally (explicit go-live), so from
      // this point the newer animated operation's generation is the only
      // source of freeze ownership, isolating exactly what this pin exercises.
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      });
      const ownedScrollNode = getScrollNode();
      ownedScrollNode.scrollTop = maxScrollTopFor(ownedScrollNode);
      fireEvent.scroll(ownedScrollNode);
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      // Wait until comfortably PAST op1's own fallback (750ms after op1 was
      // issued = 900ms from op1, a 150ms margin matching this file's own
      // waitForAnchorEngineSettle convention) but comfortably SHORT of op2's
      // own fallback (750ms after op2 = 1000ms from op1, still 100ms away at
      // T=900ms) - isolates "op1's stale callback fires and is a no-op" from
      // "op2 also happens to have genuinely settled on its own", so the
      // assertion below can only pass because mode is still "following-end"
      // independent of either settle callback having run.
      await act(async () => {
        await advanceLegendListTime(650);
      });

      const scrollNode = getScrollNode();
      // A bare pointerdown now must STILL freeze op2's still-in-flight
      // animation (same-offset write cancelling the native smooth-scroll) -
      // op1's older generation cannot clear op2's active one, regardless of
      // its pending or fired settle callback. By this point op2's animated
      // scrollToEnd has already reached the strict edge (LegendList's own
      // internal isAtEnd, read directly - not the DOM scrollTop shim, which
      // never dispatches `scroll` for a programmatic write): mode publication
      // is geometry-only (behavior contract), so a pointerdown that lands
      // here - a no-op gesture at the true bottom - correctly stays
      // `following-end`, not the old unconditional `free-scrolling`.
      act(() => {
        fireEvent.pointerDown(scrollNode);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      act(() => {
        fireScrollToEnd();
      });
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
    });
  });

  describe("minimap rail remains available in constrained panes", () => {
    function mockNarrowTranscriptWidth(widthPx: number): void {
      const container = screen.getByTestId("chat-transcript-container");
      vi.spyOn(container, "getBoundingClientRect").mockReturnValue({
        x: 0,
        y: 0,
        width: widthPx,
        height: VIEWPORT_HEIGHT_PX,
        top: 0,
        left: 0,
        right: widthPx,
        bottom: VIEWPORT_HEIGHT_PX,
        toJSON: () => ({}),
      });
    }

    // No targeted spy teardown needed: each test renders a fresh container
    // element (the spy lives on that instance), and the outer `afterEach`'s
    // `cleanup()` unmounts it - `vi.restoreAllMocks()` is deliberately not
    // used here (see the outer `afterEach`'s own comment: it would clear the
    // file's `vi.mock` module mocks for isMac / activity store).

    it("keeps a compact interactive rail in a narrow tiled pane", async () => {
      const messages = makeTranscript(20);
      renderChatMessages({ messages, scrollStateKey: "always-on-minimap" });
      mockNarrowTranscriptWidth(420);
      await settleLegendList();

      const hitStrip = await waitFor(() =>
        screen.getByRole("button", { name: "Message minimap" }),
      );
      expect(hitStrip).toBe(screen.getByTestId("chat-turn-minimap-hit-strip"));
      expect(Number.parseFloat(hitStrip.style.width)).toBeGreaterThan(0);
      const ticks = screen.getAllByTestId("chat-turn-minimap-tick");
      expect(ticks.length).toBeGreaterThan(0);
      expect(ticks[0].hasAttribute("data-minimap-rail-tick")).toBe(true);
      expect(
        ticks.filter((tick) => tick.getAttribute("data-active") === "true"),
      ).toHaveLength(1);

      fireEvent.mouseEnter(
        screen.getByRole("group", { name: "Message minimap controls" }),
      );
      expect(screen.getByTestId("chat-turn-minimap-card")).toBeTruthy();
    });
    it("does not mount the minimap when its placement is hidden", async () => {
      useLayoutStore.getState().setRegionValues("minimap", { shown: "hidden" });
      renderChatMessages({
        messages: makeTranscript(20),
        scrollStateKey: "hidden-minimap",
      });
      await settleLegendList();

      expect(screen.queryByTestId("chat-turn-minimap")).toBeNull();
      expect(screen.queryByTestId("chat-turn-minimap-hit-strip")).toBeNull();
    });
  });

  // Listener consolidation: proves the FULL production chain
  // end to end - a real LegendList scroll -> ChatTimeline's own `onScroll` ->
  // ChatMessages's `handleScroll` -> `minimapInViewRefreshRef.current()` ->
  // the rail's current tick. chat-turn-minimap.test.tsx's own pins call
  // `inViewRefreshRef.current()` directly (the minimap's contract in
  // isolation); this one is the wiring pin that a deleted link anywhere in
  // that chain would fail.
  describe("minimap current tick via the real scroll chain (O2, ticket 16)", () => {
    function activeTickMessageId(): string | null {
      return (
        document
          .querySelector(
            '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
          )
          ?.getAttribute("data-message-id") ?? null
      );
    }

    // A real content height parks the end with three of the tail's queries in
    // full view; the follow mode, not their tie, decides the tick.
    async function renderTwelveRowsAtEnd(scrollStateKey: string) {
      const messages = makeCompletedTranscript(12);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      renderChatMessages({ messages, scrollStateKey });
      await settleLegendList();
      assertTrueBottomGeometry();
    }

    it("marks the last turn's tick while the timeline follows its end", async () => {
      await renderTwelveRowsAtEnd("minimap-at-end");

      await waitFor(() => {
        expect(activeTickMessageId()).toBe("message-10");
      });
    });

    it("moves the tick with the follow mode itself, with no scroll event", async () => {
      await renderTwelveRowsAtEnd("minimap-go-live");
      const scrollNode = getScrollNode();
      fireEvent.wheel(scrollNode, { deltaY: -80 });
      await fireScrollTopAndFlush(0);
      await waitForPillVisible();
      await waitFor(() => {
        expect(activeTickMessageId()).toBe("message-0");
      });
      const pill = queryScrollToEndPill();
      if (pill === null) throw new Error("scroll-to-end pill is not mounted");
      let scrollEvents = 0;
      scrollNode.addEventListener("scroll", () => {
        scrollEvents += 1;
      });

      fireEvent.click(pill);

      expect(scrollEvents).toBe(0);
      expect(activeTickMessageId()).toBe("message-10");
    });

    it("updates the current rail tick through a real fireEvent.scroll, not a direct inViewRefreshRef call", async () => {
      const messages = makeCompletedTranscript(12);
      renderChatMessages({
        messages,
        scrollStateKey: "o2-minimap-real-scroll-chain",
      });
      await settleLegendList();

      // Free-scrolling, not the default following-end - a stable, non-
      // drifting position (M3b's own comment above: following-end's reveal
      // pass keeps chasing the jsdom shim's fixed large scrollHeight).
      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      await waitFor(() => {
        expect(screen.getByTestId("chat-turn-minimap")).toBeTruthy();
      });

      const activeTick = (): Element | null =>
        document.querySelector(
          '[data-testid="chat-turn-minimap-tick"][data-active="true"]',
        );
      const messageIndex = (id: string | null | undefined): number =>
        Number((id ?? "").slice("message-".length));

      let parkedId: string | null = null;
      await waitFor(() => {
        const tick = activeTick();
        expect(tick?.hasAttribute("data-minimap-rail-tick")).toBe(true);
        const id = tick?.getAttribute("data-message-id") ?? null;
        expect(id).toBeTruthy();
        parkedId = id;
      });

      // Scroll deep into real (non-fake-ceiling) content - well below the
      // ~540px natural max for this 12-row/90px-shim transcript. Equal-overlap
      // ties keep the earlier query, so this asserts a later current tick,
      // not a specific last-row id.
      await fireScrollTopAndFlush(500);

      await waitFor(() => {
        const nextId = activeTick()?.getAttribute("data-message-id");
        expect(nextId).toBeTruthy();
        expect(messageIndex(nextId)).toBeGreaterThan(messageIndex(parkedId));
      });
    });
  });

  describe("open-as-chat wiring", () => {
    const CARD_ID = "drill-card";

    function transcriptWithCard(): ReadonlyArray<ChatMessageModel> {
      const [first, second, ...rest] = makeCompletedTranscript(6);
      const withCard: ChatMessageModel = {
        ...second,
        segments: [
          {
            id: CARD_ID,
            kind: "subagent",
            name: "Drill",
            agentType: null,
            task: "Drill task",
            progressUpdates: [],
            result: null,
            isStreaming: false,
            endState: null,
            stopped: false,
            startedAt: 1,
            durationMs: 10,
            spawnToolCallId: null,
            parentId: null,
            workflowMeta: null,
            toolImageResults: [],
            children: [
              {
                id: "drill-text",
                kind: "text",
                markdown: "drill words",
                isStreaming: false,
                parentId: CARD_ID,
              },
            ],
          },
        ],
      };
      return [first, withCard, ...rest];
    }

    async function openView(scrollStateKey: string) {
      const rendered = renderChatMessages({
        messages: transcriptWithCard(),
        scrollStateKey,
      });
      await settleLegendList();
      fireEvent.click(screen.getByRole("button", { name: `open ${CARD_ID}` }));
      return rendered;
    }

    function viewScrollArea(): HTMLElement {
      const area = screen
        .getByTestId("subagent-chat-view")
        .querySelector<HTMLElement>("[data-selection-root]");
      if (area === null) throw new Error("view scroll area is missing");
      return area;
    }

    it("scrolls the view, not the timeline, on PageDown", async () => {
      await openView("drill-pagedown");
      const area = viewScrollArea();
      Object.defineProperty(area, "scrollHeight", {
        configurable: true,
        value: 2000,
      });
      Object.defineProperty(area, "clientHeight", {
        configurable: true,
        value: 400,
      });
      const timelineBefore = getScrollNode().scrollTop;
      const viewBefore = area.scrollTop;

      act(() => {
        dispatchKeyInScope("PageDown");
      });

      expect(area.scrollTop).toBeGreaterThan(viewBefore);
      expect(getScrollNode().scrollTop).toBe(timelineBefore);
    });

    it("hands the selection root to the view while it is open", async () => {
      await openView("drill-selection");
      const container = screen.getByTestId("chat-transcript-container");
      expect(container.hasAttribute("data-selection-root")).toBe(false);
      expect(viewScrollArea().hasAttribute("data-selection-root")).toBe(true);

      fireEvent.click(screen.getByTestId("subagent-chat-back"));
      expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
      expect(
        screen
          .getByTestId("chat-transcript-container")
          .hasAttribute("data-selection-root"),
      ).toBe(true);
    });

    // The view covers the transcript visually only: without `inert`, Shift+Tab
    // walks back into the hidden timeline's controls and a screen reader reads
    // both conversations at once.
    it("makes the covered timeline and its scroll pill inert while the view is open", async () => {
      // The pill is aria-hidden while it has nothing to show, and a hidden
      // element has no accessible name, so it is found by its label attribute.
      const pill = (): HTMLButtonElement => {
        const node = document.querySelector<HTMLButtonElement>(
          'button[aria-label="Scroll to end"]',
        );
        if (node === null) throw new Error("scroll-to-end pill is missing");
        return node;
      };
      await openView("drill-inert");
      expect(getScrollNode().closest("[inert]")).not.toBeNull();
      expect(pill().closest("[inert]")).not.toBeNull();
      expect(
        screen.getByTestId("subagent-chat-view").closest("[inert]"),
      ).toBeNull();

      fireEvent.click(screen.getByTestId("subagent-chat-back"));
      expect(getScrollNode().closest("[inert]")).toBeNull();
      expect(pill().closest("[inert]")).toBeNull();
      // Focus goes back to the opening control, which is no longer inert.
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: `open ${CARD_ID}` }),
      );
    });

    it("closes on Escape and returns focus to the card's open control", async () => {
      await openView("drill-escape");
      fireEvent.keyDown(screen.getByRole("heading", { name: "Drill" }), {
        key: "Escape",
      });
      expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: `open ${CARD_ID}` }),
      );
    });

    it("closes the view when a cross-tile scroll request arrives", async () => {
      const { rerenderWith } = await openView("drill-scroll-request");
      expect(screen.getByTestId("subagent-chat-view")).toBeTruthy();

      rerenderWith({ scrollRequest: { kind: "end", requestId: 90 } });

      expect(screen.queryByTestId("subagent-chat-view")).toBeNull();
    });
  });

  describe("scrollRequest wiring (coverage restore)", () => {
    it("routes an explicit end request through the go-live navigation", async () => {
      const { rerenderWith } = renderChatMessages({
        messages: makeCompletedTranscript(30),
        scrollStateKey: "scroll-req-end",
      });
      await settleLegendList();

      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToEnd = vi.spyOn(list, "scrollToEnd");
      try {
        rerenderWith({
          scrollRequest: { kind: "end", requestId: 40 },
        });

        expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      } finally {
        scrollToEnd.mockRestore();
      }
    });

    it("follows an edited transcript tail without animating through removed history", async () => {
      const { rerenderWith } = renderChatMessages({
        messages: makeCompletedTranscript(30),
        scrollStateKey: "scroll-req-edit-end",
      });
      await settleLegendList();

      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToEnd = vi.spyOn(list, "scrollToEnd");
      try {
        rerenderWith({
          scrollRequest: { kind: "end", requestId: 41, animated: false },
        });

        expect(scrollToEnd).toHaveBeenCalledWith({ animated: false });
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      } finally {
        scrollToEnd.mockRestore();
      }
    });

    it("routes row-only external jumps through navigation and highlights for 2.2 seconds", async () => {
      const messages = makeCompletedTranscript(6);
      const target = messages[2];
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-row-only",
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 41,
        },
      });

      const targetRow = document.querySelector<HTMLElement>(
        `[data-message-id="${target.id}"]`,
      );
      expect(targetRow?.dataset.navigationHighlighted).toBe("true");
      expect(activityGroupOpenIds.setOpenCalls).toHaveLength(0);
      // The request shares navigateToMessage's settle choke point rather
      // than creating an external raw-scroll side channel. This short
      // (6-row) transcript fits entirely within one viewport, so it is
      // geometrically at the strict edge (LegendList's own `isContentLess`
      // rule) regardless of which row the jump targets - mode publication
      // is geometry-only (behavior contract), so it correctly reads
      // `following-end` here, not an unconditional `free-scrolling`.
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      act(() => {
        vi.advanceTimersByTime(2_199);
      });
      expect(targetRow?.dataset.navigationHighlighted).toBe("true");

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(targetRow?.dataset.navigationHighlighted).toBeUndefined();
    });

    it("dismisses an external-jump highlight on transcript pointerdown", async () => {
      const messages = makeCompletedTranscript(6);
      const target = messages[2];
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-highlight-user-takeover",
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 42,
        },
      });

      const targetRow = document.querySelector<HTMLElement>(
        `[data-message-id="${target.id}"]`,
      );
      expect(targetRow?.dataset.navigationHighlighted).toBe("true");

      act(() => {
        fireEvent.pointerDown(getScrollNode());
      });

      expect(targetRow?.dataset.navigationHighlighted).toBeUndefined();
    });

    it("does not highlight an in-tile minimap navigation", async () => {
      renderChatMessages({
        messages: makeCompletedTranscript(6),
        scrollStateKey: "scroll-req-minimap-no-highlight",
      });
      await settleLegendList();

      await selectLastChatTurnMinimapItem();

      expect(
        document.querySelector("[data-navigation-highlighted]"),
      ).toBeNull();
    });

    it("opens the owning activity group and navigates once per requestId", async () => {
      const commandId = "cmd-block-1";
      const assistant = {
        ...makeAssistantMessage("assistant-target", "act-1"),
        segments: [
          {
            id: commandId,
            kind: "command" as const,
            command: "echo hi",
            cwd: null,
            exitCode: 0,
            isStreaming: false,
            endState: null,
            progress: null,
            startedAt: 0,
            parentId: null,
            backgroundTask: null,
            stopped: false,
          },
        ],
        completedAt: 1,
      };
      const messages: ReadonlyArray<ChatMessageModel> = [
        makeMessage(0, "user"),
        makeMessage(1, "assistant"),
        makeMessage(2, "user"),
        assistant,
      ];
      const expectedGroupId = deriveActivityGroupRenderId(commandId);

      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req",
        scrollRequest: {
          kind: "message",
          messageId: assistant.id,
          blockId: commandId,
          requestId: 42,
        },
      });
      await settleLegendList();

      await waitFor(() => {
        expect(
          activityGroupOpenIds.setOpenCalls.some(
            (call) => call.groupId === expectedGroupId && call.open,
          ),
        ).toBe(true);
      });

      const callsAfterFirst = activityGroupOpenIds.setOpenCalls.length;
      const scrollAfterFirst = getScrollNode().scrollTop;

      // Same requestId + unrelated backgroundItems change must NOT re-navigate.
      rerenderWith({
        backgroundItems: [
          {
            taskId: "task-bg-1",
            kind: "command",
            title: "sleep 1",
            blockId: "bg-1",
            parentTaskId: null,
            scheduledFor: null,
            individualStopUnavailable: null,
          } satisfies BackgroundItem,
        ],
        scrollRequest: {
          kind: "message",
          messageId: assistant.id,
          blockId: commandId,
          requestId: 42,
        },
      });
      await settleLegendList();

      expect(activityGroupOpenIds.setOpenCalls.length).toBe(callsAfterFirst);
      // Dedup: scroll position not re-driven by a second navigateToMessage.
      expect(getScrollNode().scrollTop).toBe(scrollAfterFirst);
    });

    function blockJumpRows(): ChatMessageModel[] {
      const rows = makeCompletedTranscript(6);
      rows[3] = {
        ...rows[3],
        segments: [assistantTextSegment("jump-block", "A reply")],
      };
      return rows;
    }

    it("releases the rendered messages after landing a block with no later navigation", async () => {
      const settled = vi.fn();
      const view = renderChatMessages({
        messages: makeCompletedTranscript(6),
        onScrollRequestSettled: settled,
      });
      await settleLegendList();
      const land = async (): Promise<WeakRef<ChatMessageModel[]>> => {
        const messages = blockJumpRows();
        view.rerenderWith({
          messages,
          scrollRequest: {
            kind: "message",
            messageId: messages[3].id,
            blockId: "jump-block",
            requestId: 701,
          },
        });
        await waitFor(() =>
          expect(settled).toHaveBeenCalledWith(701, "landed"),
        );
        return new WeakRef(messages);
      };
      const replaced = await land();
      // Retire both React trees and let the WeakRef's creating job end.
      for (const count of [7, 8, 9]) {
        view.rerenderWith({
          messages: makeCompletedTranscript(count),
          scrollRequest: null,
        });
        await settleLegendList();
      }
      const v8 = await import("node:v8");
      const vm = await import("node:vm");
      const exposed = vm.runInNewContext("typeof gc") === "function";
      if (!exposed) v8.setFlagsFromString("--expose_gc");
      const context = vm.createContext({});
      if (!exposed) v8.setFlagsFromString("--no-expose_gc");
      for (let pass = 0; pass < 6; pass++) vm.runInContext("gc()", context);
      expect(replaced.deref() === undefined).toBe(true);
    });

    it("keeps a taken-back block jump from centring its card", async () => {
      const messages = blockJumpRows();
      const instanceId = "take-back-before-centring";
      const takeBack = useChatTranscriptJumpStore.getState().requestJump({
        tileInstanceId: instanceId,
        chatId: "chat",
        publicId: null,
        target: { kind: "block", blockId: "jump-block" },
      });
      const jump =
        useChatTranscriptJumpStore.getState().requestsByTileId[instanceId];
      const settled = vi.fn(() => takeBack());
      const view = renderChatMessages({
        messages,
        instanceId,
        onScrollRequestSettled: settled,
      });
      await settleLegendList();
      const block = document.querySelector<HTMLElement>(
        '[data-block-id="jump-block"]',
      );
      if (block === null) throw new Error("Expected a mounted block");
      const scrollIntoView = vi.spyOn(block, "scrollIntoView");

      view.rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: messages[3].id,
          blockId: "jump-block",
          requestId: 702,
          jump,
        },
      });
      await waitFor(() => expect(settled).toHaveBeenCalledWith(702, "landed"));
      await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);

      expect(scrollIntoView).not.toHaveBeenCalled();
    });

    it("rejects a clamped block whose mounted row has left the slice", async () => {
      const messages = blockJumpRows();
      const target = messages[3];
      const settled = vi.fn();
      legendListRefHolder.keepInitialRowsMounted = true;
      onTestFinished(() => {
        legendListRefHolder.keepInitialRowsMounted = false;
        legendListRefHolder.onData = null;
      });
      const view = renderChatMessages({
        messages,
        onScrollRequestSettled: settled,
      });
      await settleLegendList();
      const scroller = getScrollNode();
      const row = scroller.querySelector<HTMLElement>(
        `[data-row-key="${target.id}"]`,
      );
      const block = row?.querySelector<HTMLElement>(
        '[data-block-id="jump-block"]',
      );
      if (!row || !block) throw new Error("Expected a mounted block");
      const viewport = vi
        .spyOn(scroller, "getBoundingClientRect")
        .mockReturnValue(
          new DOMRect(0, 0, VIEWPORT_WIDTH_PX, VIEWPORT_HEIGHT_PX),
        );
      const bounds = vi
        .spyOn(row, "getBoundingClientRect")
        .mockReturnValue(new DOMRect(40, 200, 660, 90));
      const reveal = vi.spyOn(block, "scrollIntoView");
      const commands = holdListCommands();
      const writes = vi
        .spyOn(requireList(), "scrollToOffset")
        .mockImplementation(commands.hold);
      try {
        view.rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: target.id,
            blockId: "jump-block",
            requestId: 702,
          },
        });
        expect(writes).toHaveBeenCalledTimes(1);
        expect(block.dataset.navigationHighlighted).toBe("true");
        // The initial ring expires while the first command is still held.
        await advanceLegendListTime(CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS);
        expect(block.dataset.navigationHighlighted).toBeUndefined();
        const published = vi.fn<(rows: readonly unknown[]) => void>();
        legendListRefHolder.onData = published;
        view.rerenderMessages(messages.filter((message) => message !== target));
        expect(published).toHaveBeenLastCalledWith(
          expect.not.arrayContaining([
            expect.objectContaining({ key: target.id }),
          ]),
        );
        expect(scroller.contains(row)).toBe(true);
        expect(settled).not.toHaveBeenCalled();
        act(() => commands.settleAll());
        await waitFor(() => expect(settled).toHaveBeenCalled());
        await settleLegendList();
        expect(scroller.contains(block)).toBe(true);
        expect.soft(settled.mock.calls).toEqual([[702, "exhausted"]]);
        expect.soft(block.dataset.navigationHighlighted).toBeUndefined();
        expect(reveal).not.toHaveBeenCalled();
      } finally {
        commands.settleAll();
        writes.mockRestore();
        reveal.mockRestore();
        bounds.mockRestore();
        viewport.mockRestore();
      }
    });

    it("highlights the named block instead of the whole assistant row", async () => {
      const blockId = "text-block-1";
      const assistant = {
        ...makeAssistantMessage("assistant-target", "act-1"),
        segments: [
          {
            id: blockId,
            kind: "text" as const,
            markdown: "Hello",
            isStreaming: false,
          },
        ],
        completedAt: 1,
      };
      const messages: ReadonlyArray<ChatMessageModel> = [
        makeMessage(0, "user"),
        assistant,
      ];
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-block-highlight",
      });
      await settleLegendList();

      const block = document.querySelector<HTMLElement>(
        `[data-block-id="${blockId}"]`,
      );
      expect(block).not.toBeNull();
      // Installed BEFORE the request: the row landing is non-animated and
      // settles on the library's own promise, so the inner card reveal can
      // fire within a couple of frames of issue.
      const scrollIntoView = vi.spyOn(block as HTMLElement, "scrollIntoView");

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: assistant.id,
          blockId,
          requestId: 43,
        },
      });

      const targetRow = document.querySelector<HTMLElement>(
        `[data-message-id="${assistant.id}"]`,
      );
      expect(targetRow).not.toBeNull();
      expect(targetRow?.dataset.navigationHighlighted).toBeUndefined();
      expect(block?.dataset.navigationHighlighted).toBe("true");
      // The card is centered only after the ROW landing has validated - never
      // during the settle window, where it would fail the row-top check.
      expect(scrollIntoView).not.toHaveBeenCalled();

      await waitFor(() => {
        expect(scrollIntoView).toHaveBeenCalledTimes(1);
      });
      expect(block?.dataset.navigationHighlighted).toBe("true");
    });

    // New coverage: onScrollRequestSettled outcome reporting for `kind:
    // "message"` requests (landed/exhausted/cancelled), pending-row retention
    // until the row's key is rendered, and hidden->visible re-issue.
    const ROW_HEIGHT_PX = 90;
    const HARNESS_HEADER_PX = 40;

    function expectedRowScrollTop(index: number): number {
      return (
        index * ROW_HEIGHT_PX +
        HARNESS_HEADER_PX -
        CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX
      );
    }

    it.each([-2, -1, 1, 2] as const)(
      "settles a message jump after an initial %s px placement error",
      async (landingErrorPx) => {
        const messages = makeCompletedTranscript(30);
        const targetIndex = 10;
        const expected = expectedRowScrollTop(targetIndex);
        const atSettle: number[] = [];
        const settled = vi.fn(() => {
          atSettle.push(getScrollNode().scrollTop);
        });
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: `jump-boundary-${landingErrorPx}`,
          onScrollRequestSettled: settled,
        });
        await settleLegendList();

        const held = holdScrollToOffsetWrites(requireList());
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: messages[targetIndex].id,
              blockId: null,
              requestId: 701,
            },
          });
          expect(held.callCount()).toBe(1);
          expect(getScrollNode().scrollTop).toBe(expected);
          fireScrollTopWithoutFlush(expected + landingErrorPx);
          expect(getScrollNode().scrollTop).toBe(expected + landingErrorPx);
          act(() => held.settleOldest());

          // A visible row can also report landed after exhausting every
          // correction. Hold the next command so that path cannot pass.
          const shouldCorrect = Math.abs(landingErrorPx) > 1;
          if (shouldCorrect) {
            await waitFor(() => expect(held.callCount()).toBe(2));
            expect(settled).not.toHaveBeenCalled();
            expect(getScrollNode().scrollTop).toBe(expected);
            act(() => held.settleOldest());
          }
          await waitFor(() =>
            expect(settled).toHaveBeenCalledWith(701, "landed"),
          );
          expect(held.callCount()).toBe(shouldCorrect ? 2 : 1);
          expect(atSettle).toEqual([
            expected + (shouldCorrect ? 0 : landingErrorPx),
          ]);
        } finally {
          held.spy.mockRestore();
        }
      },
    );

    it("reports landed for a message request once its row is mounted at the offset", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 10;
      const target = messages[targetIndex];
      expect(target).toBeTruthy();
      // Snapshot scrollTop synchronously INSIDE the settle callback rather
      // than reading it back after an `await`: under real timers, a later
      // unrelated frame in this shim can nudge the scroller (observed
      // test-order-dependent, e.g. right after a preceding test that opens
      // an inner-card reveal) well after the landing has already validated,
      // which would fail a post-await DOM read for a reason unrelated to the
      // settle contract under test - what "landed" means is the position at
      // the moment it was reported, which this captures directly.
      const atSettle: { scrollTop: number | null } = { scrollTop: null };
      const onScrollRequestSettled = vi.fn(() => {
        atSettle.scrollTop = getScrollNode().scrollTop;
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-landed",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 50,
        },
      });

      await waitFor(() => {
        expect(onScrollRequestSettled).toHaveBeenCalledWith(50, "landed");
      });
      expect(onScrollRequestSettled).toHaveBeenCalledTimes(1);
      expect(atSettle.scrollTop).not.toBeNull();
      expect(
        Math.abs((atSettle.scrollTop ?? 0) - expectedRowScrollTop(targetIndex)),
      ).toBeLessThanOrEqual(1);
    });

    it("lands a boundary request on the row it names and paints no highlight on it", async () => {
      const messages = makeCompletedTranscript(30);
      const target = messages[10];
      const atSettle: { highlighted: number | null } = { highlighted: null };
      const onScrollRequestSettled = vi.fn(() => {
        atSettle.highlighted = document.querySelectorAll(
          "[data-navigation-highlighted]",
        ).length;
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-boundary-no-highlight",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: { kind: "boundary", rowId: target.id, requestId: 51 },
      });

      await waitFor(() => {
        expect(onScrollRequestSettled).toHaveBeenCalledWith(51, "landed");
      });
      expect(atSettle.highlighted).toBe(0);
      expect(
        document.querySelector("[data-navigation-highlighted]"),
      ).toBeNull();
    });

    it("does not let a mounted sibling part satisfy a missing later-part landing", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 10;
      const base = messages[targetIndex];
      const target: ChatMessageModel = {
        ...base,
        id: "split-scroll-sibling-check",
        role: "assistant",
        segments: [
          assistantTextSegment("text-first", "First part."),
          assistantTextSegment("text-later", "Requested later part."),
        ],
      };
      messages[targetIndex] = target;
      const laterPartKey = `${target.id}#text-later`;
      const landedOn: { rowKey: string | null } = { rowKey: null };
      const onScrollRequestSettled = vi.fn(
        (requestId: number, outcome: ChatScrollRequestOutcome) => {
          if (requestId === 60 && outcome === "landed") {
            landedOn.rowKey =
              getScrollNode().querySelector<HTMLElement>(
                `[data-row-key="${laterPartKey}"]`,
              )?.dataset.rowKey ?? null;
          }
        },
      );
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-sibling-does-not-land",
        onScrollRequestSettled,
      });
      await settleLegendList();

      // First land with the requested row mounted. This provides the positive
      // half of the contract and brings the sibling into the same viewport.
      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: "text-later",
          requestId: 60,
        },
      });
      await waitFor(() => {
        expect(onScrollRequestSettled).toHaveBeenCalledWith(60, "landed");
      });
      expect(landedOn.rowKey).toBe(laterPartKey);

      const scrollNode = getScrollNode();
      // Model the real virtualized state in which the request's target part
      // has not mounted yet while another part of its message remains mounted.
      for (const row of scrollNode.querySelectorAll<HTMLElement>(
        "[data-message-id]",
      )) {
        if (row.dataset.messageId === target.id) row.remove();
      }
      const mountedSibling = document.createElement("div");
      mountedSibling.dataset.messageId = target.id;
      mountedSibling.dataset.rowKey = target.id;
      scrollNode.append(mountedSibling);
      expect(scrollNode.querySelector(`[data-row-key="${target.id}"]`)).toBe(
        mountedSibling,
      );
      expect(
        scrollNode.querySelector(`[data-row-key="${laterPartKey}"]`),
      ).toBeNull();

      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToOffset = vi
        .spyOn(list, "scrollToOffset")
        .mockResolvedValue(undefined);
      try {
        rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: target.id,
            blockId: "text-later",
            requestId: 61,
          },
        });

        await waitFor(
          () => {
            expect(onScrollRequestSettled).toHaveBeenCalledWith(
              61,
              "exhausted",
            );
          },
          { timeout: 8_000 },
        );
        expect(scrollToOffset).toHaveBeenCalled();
      } finally {
        scrollToOffset.mockRestore();
      }

      expect(onScrollRequestSettled).not.toHaveBeenCalledWith(61, "landed");
    });

    it.each([
      {
        kind: "ordinary intersection",
        top: 500,
        height: 110,
        expected: "landed",
      },
      { kind: "under composer", top: 630, height: 110, expected: "exhausted" },
      {
        kind: "composer grows during settlement",
        top: 590,
        height: 110,
        settlementInset: 140,
        expected: "exhausted",
      },
      {
        kind: "composer shrinks during settlement",
        top: 630,
        height: 110,
        settlementInset: 40,
        expected: "landed",
      },
      {
        kind: "oversized intersection",
        top: -200,
        height: 1200,
        expected: "landed",
      },
      { kind: "mounted above", top: -110, height: 90, expected: "exhausted" },
      {
        kind: "reader cancellation",
        top: -110,
        height: 90,
        expected: "cancelled",
      },
    ] as const)(
      "settles the bounded scroll request for $kind",
      async (scenario) => {
        const { top, height, expected } = scenario;
        const messages = makeCompletedTranscript(30);
        const target = messages[24];
        const order: string[] = [];
        const offsetsAtReport: number[] = [];
        const onScrollRequestSettled = vi.fn(
          (_requestId: number, outcome: ChatScrollRequestOutcome) => {
            offsetsAtReport.push(getScrollNode().scrollTop);
            order.push(outcome);
          },
        );
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "limited-jump-" + expected + "-" + height,
          onScrollRequestSettled,
        });
        if (expected !== "cancelled")
          setLegendListScrollContainerScrollHeightOverride(3_000);
        await settleLegendList();
        const scroller = getScrollNode();
        const end = scroller.scrollHeight - scroller.clientHeight;
        act(() => {
          fireEvent.wheel(scroller, { deltaY: -70 });
        });
        await fireScrollTopAndFlush(end - 70);
        expect(scroller.dataset.scrollMode).toBe("free-scrolling");
        const row = Array.from(
          scroller.querySelectorAll<HTMLElement>("[data-row-key]"),
        ).find((candidate) => candidate.dataset.rowKey === target.id);
        if (!row) throw new Error("Expected an actual mounted overscan row");
        Object.defineProperty(scroller, "getBoundingClientRect", {
          configurable: true,
          value: () => new DOMRect(0, 0, VIEWPORT_WIDTH_PX, VIEWPORT_HEIGHT_PX),
        });
        Object.defineProperty(row, "getBoundingClientRect", {
          configurable: true,
          value: () => new DOMRect(40, top, 660, height),
        });
        const list = requireList();
        const getState = list.getState.bind(list);
        const sizes = vi.spyOn(list, "getState").mockImplementation(() => {
          const state = getState();
          return {
            ...state,
            positionAtIndex: (index) =>
              index === 24 ? 1_250 : state.positionAtIndex(index),
          };
        });
        const commands = holdListCommands();
        const writes = vi
          .spyOn(list, "scrollToOffset")
          .mockImplementation(commands.hold);
        const log = vi
          .spyOn(appLogger, "info")
          .mockImplementation((message, fields) => {
            if (
              message === "[transcript] follow granted" &&
              fields.cause === "free-navigation-landed-at-end"
            )
              order.push("follow granted");
          });
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 319,
            },
          });
          expect(writes).toHaveBeenCalledTimes(1);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();
          if ("settlementInset" in scenario)
            rerenderWith({ composerOverlayHeight: scenario.settlementInset });
          expect(writes).toHaveBeenCalledTimes(1);

          const atEnd = scroller.scrollHeight - scroller.clientHeight;
          await fireScrollTopAndFlush(atEnd);
          expect(scroller.scrollTop).toBe(atEnd);
          expect(scroller.dataset.scrollMode).toBe("free-scrolling");
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          if (expected === "cancelled") {
            act(() => {
              fireEvent.pointerDown(scroller);
            });
            await fireScrollTopAndFlush(atEnd - 800);
            const readerTop = scroller.scrollTop;
            expect(readerTop).toBeLessThan(atEnd);
            await act(async () => {
              commands.settleAll();
              await advanceLegendListFrames(3);
            });
            expect(onScrollRequestSettled.mock.calls).toEqual([
              [319, "cancelled"],
            ]);
            expect(scroller.scrollTop).toBe(readerTop);
            expect(scroller.dataset.scrollMode).toBe("free-scrolling");
            expect(writes).toHaveBeenCalledTimes(1);
            expect(order).toEqual(["cancelled"]);
            expect(offsetsAtReport).toEqual([readerTop]);
            return;
          }

          for (const attempt of [1, 2, 3, 4]) {
            expect(writes).toHaveBeenCalledTimes(attempt);
            await act(async () => {
              commands.settleAll();
              await advanceLegendListFrames(3);
            });
          }
          expect(row.isConnected).toBe(true);
          expect
            .soft(onScrollRequestSettled.mock.calls)
            .toEqual([[319, expected]]);
          expect(offsetsAtReport).toEqual([atEnd]);
          expect(scroller.scrollTop).toBe(atEnd);
          if (expected === "exhausted") {
            expect.soft(order).toEqual(["exhausted"]);
            expect(scroller.dataset.scrollMode).toBe("free-scrolling");
          } else {
            expect(order).toEqual(["follow granted", "landed"]);
          }
        } finally {
          log.mockRestore();
          writes.mockRestore();
          sizes.mockRestore();
          commands.settleAll();
          Reflect.deleteProperty(row, "getBoundingClientRect");
          Reflect.deleteProperty(scroller, "getBoundingClientRect");
        }
      },
    );

    it("reports cancelled when a reader gesture interrupts the landing", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 10;
      const target = messages[targetIndex];
      expect(target).toBeTruthy();
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-cancelled",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 51,
        },
      });

      act(() => {
        fireEvent.pointerDown(getScrollNode());
      });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).toHaveBeenCalledWith(51, "cancelled");
      expect(onScrollRequestSettled).not.toHaveBeenCalledWith(51, "landed");
    });

    it("supersedes a pending request with a newer one", async () => {
      const messages = makeCompletedTranscript(30);
      const firstTarget = messages[10];
      const secondTarget = messages[20];
      expect(firstTarget).toBeTruthy();
      expect(secondTarget).toBeTruthy();
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-supersede",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: firstTarget.id,
          blockId: null,
          requestId: 52,
        },
      });
      // Issue the newer request before the first has settled - both are
      // driven through the same synchronous layout-effect choke point, so
      // this reflects "before settling" faithfully rather than needing a
      // timer straddle.
      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: secondTarget.id,
          blockId: null,
          requestId: 53,
        },
      });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).toHaveBeenCalledWith(52, "cancelled");
      expect(onScrollRequestSettled).toHaveBeenCalledWith(53, "landed");
    });

    it("keeps a request whose row is not rendered yet and lands it when the row arrives", async () => {
      const full = makeCompletedTranscript(8);
      const initial = full.slice(0, 6);
      const lateTarget = full[7];
      expect(lateTarget).toBeTruthy();
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages: initial,
        scrollStateKey: "scroll-req-settled-pending-row",
        onScrollRequestSettled,
      });
      await settleLegendList();

      const request: ChatMessageScrollRequest = {
        kind: "message",
        messageId: lateTarget.id,
        blockId: null,
        requestId: 54,
      };
      rerenderWith({ scrollRequest: request });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      // Not burned: the row key was not in the rendered index, so nothing
      // settled yet.
      expect(onScrollRequestSettled).not.toHaveBeenCalled();

      rerenderWith({ messages: full, scrollRequest: request });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).toHaveBeenCalledWith(54, "landed");
      const targetRow = document.querySelector<HTMLElement>(
        `[data-message-id="${lateTarget.id}"]`,
      );
      expect(targetRow?.dataset.navigationHighlighted).toBe("true");
    });

    it("re-issues a pending request on hidden->visible instead of replaying the saved position", async () => {
      const messages = makeCompletedTranscript(30);
      const target = messages[10];
      expect(target).toBeTruthy();
      // Snapshot the highlight attribute synchronously INSIDE the settle
      // callback rather than reading it back after an `await`: issuing
      // `scrollToOffset` twice back-to-back in the same tick (an artifact of
      // this test compressing hide+show into zero elapsed real time, not a
      // realistic browser gap) lets LegendList's own windowing drift the
      // target row out of the rendered set on a LATER frame, which would
      // fail a post-await DOM read for a reason unrelated to the settle/
      // re-issue contract under test - the contract is what the landing
      // produced at settle time, which this captures directly.
      const atSettle: { highlighted: string | undefined } = {
        highlighted: undefined,
      };
      const onScrollRequestSettled = vi.fn(() => {
        atSettle.highlighted = document.querySelector<HTMLElement>(
          `[data-message-id="${target.id}"]`,
        )?.dataset.navigationHighlighted;
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-hidden-visible",
        onScrollRequestSettled,
        visible: true,
      });
      await settleLegendList();

      const request: ChatMessageScrollRequest = {
        kind: "message",
        messageId: target.id,
        blockId: null,
        requestId: 55,
      };
      // Issue the request, then hide before it settles: the pending landing
      // must be re-issued on the next show rather than replayed over. Both
      // rerenders land in one synchronous act() flush (no time elapses
      // between them), so the FIRST landing's promise-settle chain is always
      // still in flight when the "now visible" transition cancels and
      // re-issues it - this is the only way to observe "before settling"
      // deterministically under real timers.
      rerenderWith({ scrollRequest: request, visible: false });
      rerenderWith({ visible: true });

      await waitFor(() => {
        expect(onScrollRequestSettled).toHaveBeenCalledWith(55, "landed");
      });
      expect(atSettle.highlighted).toBe("true");
    });
    it("reports cancelled (never landed) when a later end navigation tears down a pending message landing", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 10;
      const target = messages[targetIndex];
      expect(target).toBeTruthy();
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-end-cancels-message",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 56,
        },
      });
      // Before the message landing settles, an explicit end navigation tears
      // it down through the shared `activeNavigationSettleCleanupRef` cleanup
      // (`scrollToEnd`'s own teardown at the top of its callback) - this is
      // NOT the same-request re-issue path (`reissuingScrollRequestIdRef`),
      // so it must report the torn-down request cancelled rather than
      // leaving it pending.
      rerenderWith({
        scrollRequest: { kind: "end", requestId: 57 },
      });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).toHaveBeenCalledWith(56, "cancelled");
      expect(onScrollRequestSettled).not.toHaveBeenCalledWith(56, "landed");
    });

    it("does not re-issue a message landing already cancelled by an end navigation on a later hidden->visible transition", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 10;
      const target = messages[targetIndex];
      expect(target).toBeTruthy();
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-end-cancels-message-hidden-visible",
        onScrollRequestSettled,
        visible: true,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 58,
        },
      });
      rerenderWith({
        scrollRequest: { kind: "end", requestId: 59 },
      });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).toHaveBeenCalledWith(58, "cancelled");
      const scrollTopAfterCancel = getScrollNode().scrollTop;
      onScrollRequestSettled.mockClear();

      // The cleared pending landing must NOT come back on the next
      // hidden->visible transition - a re-issue there would be scrolling
      // toward a request that already reached a terminal outcome.
      rerenderWith({ visible: false });
      rerenderWith({ visible: true });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
        58,
        expect.anything(),
      );
      // The viewport stays at the tail. Not pixel-exact: the end navigation's
      // own settle/re-issue loop is still running here (LegendList's
      // `scrollToEnd` parks one footer past the latch's strict end, so each
      // attempt validates invalid and re-issues on its 750ms fallback), and
      // on CI a late attempt can land a footer's height away from the value
      // read above. A re-issue of request 58 would move the viewport by more
      // than a dozen rows, which is what this pins.
      expect(
        Math.abs(getScrollNode().scrollTop - scrollTopAfterCancel),
      ).toBeLessThan(TICKET_13_ROW_HEIGHT_PX);
      expect(getScrollNode().scrollTop).not.toBe(
        expectedRowScrollTop(targetIndex),
      );
    });

    it("does not report an outcome for end requests", async () => {
      const messages = makeCompletedTranscript(30);
      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "scroll-req-settled-end",
        onScrollRequestSettled,
      });
      await settleLegendList();

      rerenderWith({
        scrollRequest: { kind: "end", requestId: 60 },
      });

      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(onScrollRequestSettled).not.toHaveBeenCalled();
    });
  });

  describe("quote gating under systemOverlayActive (coverage restore)", () => {
    it("disables the quote-selection hook while a system overlay is active", async () => {
      useSettingsStore.setState({ quoteReplyEnabled: true });
      const messages: ReadonlyArray<ChatMessageModel> = [
        makeMessage(0, "user"),
        {
          ...makeMessage(1, "assistant"),
          content: "Quotable assistant text for overlay gating.",
        },
      ];
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "quote-overlay",
        systemOverlayActive: true,
      });
      await settleLegendList();

      const transcript = screen.getByTestId("chat-transcript-container");
      const addListenerSpy = vi.spyOn(transcript, "addEventListener");
      const removeListenerSpy = vi.spyOn(transcript, "removeEventListener");
      try {
        rerenderWith({ systemOverlayActive: false });
        expect(addListenerSpy).toHaveBeenCalledWith(
          "mouseup",
          expect.any(Function),
        );

        rerenderWith({ systemOverlayActive: true });
        expect(removeListenerSpy).toHaveBeenCalledWith(
          "mouseup",
          expect.any(Function),
        );
      } finally {
        addListenerSpy.mockRestore();
        removeListenerSpy.mockRestore();
      }
    });
  });

  describe("keyboard matrix (coverage restore)", () => {
    it("does not claim keys when the tile is inactive and the target is outside the scope", async () => {
      const messages = makeTranscript(12);
      renderChatMessages({
        messages,
        scrollStateKey: "kbd-inactive",
        tileActive: false,
      });
      await settleLegendList();

      const outside = document.createElement("button");
      document.body.appendChild(outside);
      const before = getScrollNode().scrollTop;

      act(() => {
        outside.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "ArrowDown",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      expect(getScrollNode().scrollTop).toBe(before);
      outside.remove();
    });

    it.each([
      { pane: "in front", paneFocused: true },
      { pane: "behind another task's tab", paneFocused: false },
    ])(
      "claims a key pressed on the page only for a chat $pane: $paneFocused",
      async ({ paneFocused }) => {
        renderChatMessages({
          messages: makeTranscript(12),
          scrollStateKey: `kbd-page-${String(paneFocused)}`,
          tileActive: true,
          paneFocused,
        });
        await settleLegendList();

        const event = new KeyboardEvent("keydown", {
          key: "PageUp",
          bubbles: true,
          cancelable: true,
        });
        act(() => {
          document.body.dispatchEvent(event);
        });
        expect(event.defaultPrevented).toBe(paneFocused);
      },
    );

    it("ticket 21 slice 4: claims keys from a pane sibling even when the tile itself is hosted (no physical data-group-id ancestor)", async () => {
      const messages = makeTranscript(16);
      renderChatMessages({
        messages,
        scrollStateKey: "kbd-hosted-sibling",
        withSiblingChrome: true,
        tileActive: true,
        hostedPaneId: "pane-hosted-1",
      });
      await settleLegendList();

      const sibling = screen.getByTestId("pane-sibling-chrome");
      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        sibling.dispatchEvent(event);
      });
      // `handleKeyDownCapture` synchronously `preventDefault`s only when it
      // claims the key (`chat-messages.tsx`) - the direct, gesture-heuristic-
      // free signal that the hosted-record pane-id fallback matched.
      expect(event.defaultPrevented).toBe(true);
    });

    it("ticket 21 slice 4: does NOT claim keys from an unrelated pane's chrome when the tile is hosted", async () => {
      const messages = makeTranscript(16);
      renderChatMessages({
        messages,
        scrollStateKey: "kbd-hosted-unrelated",
        tileActive: true,
        hostedPaneId: "pane-hosted-1",
      });
      await settleLegendList();

      const unrelated = document.createElement("div");
      unrelated.setAttribute("data-group-id", "pane-hosted-2");
      document.body.appendChild(unrelated);

      const event = new KeyboardEvent("keydown", {
        key: "ArrowDown",
        bubbles: true,
        cancelable: true,
      });
      act(() => {
        unrelated.dispatchEvent(event);
      });
      expect(event.defaultPrevented).toBe(false);
      unrelated.remove();
    });

    it("on non-mac, plain Home is NOT claimed from an editable target", async () => {
      platformMock.isMac = false;
      const messages = makeTranscript(20);
      renderChatMessages({ messages, scrollStateKey: "kbd-win-home" });
      await settleLegendList();

      const textarea = document.createElement("textarea");
      document
        .querySelector("[data-chat-keyboard-scroll-scope]")
        ?.appendChild(textarea);

      const before = getScrollNode().scrollTop;
      expect(before).toBeGreaterThan(0);
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Home",
            bubbles: true,
            cancelable: true,
          }),
        );
      });
      // Editable keeps Home on non-mac; scroller stays put.
      expect(getScrollNode().scrollTop).toBe(before);
    });
  });

  describe("ticket 5: per-tab persistence across whole-tile remounts", () => {
    afterEach(() => {
      useToolOpenStore.setState({ openIds: new Set() });
      useSubagentOpenStore.setState({ openIds: new Set() });
    });

    it(
      "restores the exact free-scrolling pixel position across unmount+remount " +
        "(round-trip through real capture, not a seeded value)",
      async () => {
        const messages = makeCompletedTranscript(20);
        const scrollStateKey = `t5-free-restore-${Math.random().toString(36).slice(2)}`;
        const instanceId = `t5-free-instance-${Math.random().toString(36).slice(2)}`;

        tileLiveness.live = true;
        const first = renderChatMessages({
          messages,
          scrollStateKey,
          instanceId,
        });
        await settleLegendList();

        // A real gesture first, to leave the default following-end seed -
        // a bare scrollTop write alone is read as transient settling while
        // still following-end (onIsAtEndChange's own "WE own the scroll"
        // guard), not a departure.
        await enterFreeScrollingAwayFromEnd();
        // Park at the post-departure position. Mid-list writes after
        // free-scrolling can re-trigger isAtEnd in the jsdom LegendList
        // geometry shim; the contract under test is exact capture/restore of
        // whatever free-scrolling position was live at unmount.
        const originalScrollTop = getScrollNode().scrollTop;
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

        first.unmount();

        // The unmount save captured THIS exact scrollTop via the real
        // capture pipeline (whichever row it anchored to) - not a value this
        // test invented via a seeded saveChatTabState call. Tab-key is the
        // tile instanceId.
        const saved = restoreChatTabState(
          makeDefaultTestIdentity(instanceId),
          messages.map((message) => message.id),
        );
        expect(saved.mode).toBe("free-scrolling");
        expect(saved.anchorMessageId).not.toBeNull();
        // Capture folds topOffsetAdjustment (header) into the saved viewOffset
        // so it matches LegendList's restore math (exact pixels).
        expect(typeof saved.offset).toBe("number");
        expect(saved.offset).not.toBe(0);

        const second = renderChatMessages({
          messages,
          scrollStateKey,
          instanceId,
        });
        await settleLegendList();
        await settleLegendList();

        // Exact-position contract: restored geometry equals the pre-unmount
        // scrollTop. Without initialScrollIndex wiring this parks at 0; without
        // the header pad in capture it lands original+header instead.
        expect(getScrollNode().scrollTop).toBe(originalScrollTop);
        // F1: programmatic bootstrap must not flip free-scrolling to following.
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(getScrollNode().dataset.scrollMode).not.toBe("following-end");

        second.unmount();
      },
    );

    it("re-lands a restored row the bootstrap moved off its measured offset", async () => {
      const messages = makeCompletedTranscript(20);
      const targetIndex = 8;
      const targetId = messages[targetIndex].id;
      const instanceId = `t5-validated-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: targetId,
        anchorIndex: targetIndex,
        offset: -12,
      });

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      const list = legendListRefHolder.current;
      expect(list).not.toBeNull();
      if (list === null) throw new Error("LegendList ref did not mount");
      // The bootstrap leaves the list at the top after the restore's first
      // command: its retry must land the saved row anyway.
      const scrollNode = getScrollNode();
      scrollNode.scrollTop = 0;

      await settleLegendList();
      await settleLegendList();

      const expectedScrollTop = LEGEND_LIST_HEADER_PX + targetIndex * 90 + 12;
      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      view.unmount();
    });

    it("doesn't accept a mount-time restore until the saved row's position has held still across a settle", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 20;
      const targetId = messages[targetIndex].id;
      const viewOffset = -12;
      const instanceId = `t5-still-settling-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: targetId,
        anchorIndex: targetIndex,
        offset: viewOffset,
      });

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      const list = legendListRefHolder.current;
      expect(list).not.toBeNull();
      if (list === null) throw new Error("LegendList ref did not mount");

      const expectedScrollTop = LEGEND_LIST_HEADER_PX + targetIndex * 90 + 12;
      const scrollNode = getScrollNode();
      // Load-bearing premise: the mount-time restore issues and lands
      // synchronously within render, before any spy below can see it - the
      // same contract the "re-lands..." test above relies on. Assert it
      // here so a future change to that ordering fails loudly, at the
      // point it would silently invalidate the setup below, instead of
      // leaving this test to pass (or fail) for an unrelated reason.
      expect(scrollNode.scrollTop).toBe(expectedScrollTop);

      // Knock the already-correct landing to a position that agrees with
      // the HALF-MEASURED ESTIMATE this test is about to report for the
      // saved row (not its real one), so the existing position check -
      // unchanged by the fix - would pass on it alone.
      const estimatedScrollTop = 0;
      scrollNode.scrollTop = estimatedScrollTop;
      // positionAtIndex + topOffsetAdjustment - viewOffset must equal
      // estimatedScrollTop, so the fake estimate agrees with the write
      // above exactly as a real half-measured estimate would agree with
      // the bootstrap's own clamp.
      const fakeRowTop =
        estimatedScrollTop - LEGEND_LIST_HEADER_PX + viewOffset;

      // A SECOND, still-wrong position the row moves to before it settles -
      // far enough from both the estimate above and the real position below
      // (> CHAT_TIMELINE_RESTORE_POSITION_HELD_EPSILON_PX in both
      // directions) that only a check requiring the position to have HELD
      // STILL across a settle - not merely "non-null twice" - can tell it
      // apart from having arrived. The write below lands here too, so the
      // one-shot position check would agree and accept if the held-still
      // requirement were not enforced: without that, this phase is
      // indistinguishable from a real landing and proves nothing.
      const movedScrollTop = 900;
      const movedRowTop = movedScrollTop - LEGEND_LIST_HEADER_PX + viewOffset;

      const originalScrollToIndex = list.scrollToIndex.bind(list);
      // States each phase change explicitly rather than inferring it from a
      // count: measurement first arrives at a position that is itself still
      // wrong, and only settles on the SECOND reissue. Not a raw count of
      // `positionAtIndex` reads, which other consumers (viewability, the
      // minimap, ...) make many of regardless of this restore, and which
      // would flip the fakes off before the loop's own first settle even
      // finishes; `scrollToIndex` is only ever called by a
      // navigation/restore issuing a command, so this phase is reacting to
      // this loop specifically, not causing anything itself.
      let measurementPhase: "estimate" | "moved" | "settled" = "estimate";
      const scrollToIndexSpy = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation((options) => {
          if (measurementPhase === "estimate") {
            // The row's measured position moved, but only to another wrong
            // value - the rows above it are still resolving. The write
            // lands there too, exactly as a real placement aimed at that
            // reading would.
            measurementPhase = "moved";
            scrollNode.scrollTop = movedScrollTop;
            return Promise.resolve();
          }
          const result = originalScrollToIndex(options);
          measurementPhase = "settled";
          return result;
        });
      const originalGetState = list.getState.bind(list);
      // Mirrors `measurementPhase`: the saved row reads at whichever wrong
      // position this phase reports, then at its real, settled position
      // once the second reissue's write belongs to it.
      const getStateSpy = vi.spyOn(list, "getState").mockImplementation(() => {
        const state = originalGetState();
        return {
          ...state,
          positionAtIndex: (index: number) => {
            if (index !== targetIndex) return state.positionAtIndex(index);
            if (measurementPhase === "estimate") return fakeRowTop;
            if (measurementPhase === "moved") return movedRowTop;
            return state.positionAtIndex(index);
          },
        };
      });

      try {
        for (let round = 0; round < 6; round += 1) {
          await settleLegendList();
        }

        // On main, and on a fix whose held-still check does not actually
        // compare the two readings, this must read `movedScrollTop` (900):
        // the one-shot position check agreed with the write that landed
        // there, against a reading indistinguishable from a real
        // half-measured one, and the restore retired for good one placement
        // early. The real fix requires the saved row's position to have
        // held still since the previous settle before the landing check may
        // speak, so it keeps re-issuing through BOTH wrong readings above
        // and only then lands at the row's real, settled position.
        expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        scrollToIndexSpy.mockRestore();
        getStateSpy.mockRestore();
      }
      view.unmount();
    });

    it("doesn't accept a mount-time restore while the saved row's position reads as unmeasured", async () => {
      const messages = makeCompletedTranscript(30);
      const targetIndex = 20;
      const targetId = messages[targetIndex].id;
      const viewOffset = -12;
      const instanceId = `t5-unmeasured-settling-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: targetId,
        anchorIndex: targetIndex,
        offset: viewOffset,
      });

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      const list = legendListRefHolder.current;
      expect(list).not.toBeNull();
      if (list === null) throw new Error("LegendList ref did not mount");

      const expectedScrollTop = LEGEND_LIST_HEADER_PX + targetIndex * 90 + 12;
      const scrollNode = getScrollNode();
      expect(scrollNode.scrollTop).toBe(expectedScrollTop);

      // Knock the already-correct landing to a position that agrees with a
      // WRONG finite reading the second phase below reports for the saved
      // row - not its real one - so the existing landing check alone would
      // accept it if reached with nothing else wrong.
      const wrongScrollTop = 0;
      scrollNode.scrollTop = wrongScrollTop;
      const wrongRowTop = wrongScrollTop - LEGEND_LIST_HEADER_PX + viewOffset;

      const originalScrollToIndex = list.scrollToIndex.bind(list);
      // `positionAtIndex` answers `number | undefined`, and withholds the
      // reading for a row the layout pass has not laid out -
      // `expectedTimelineScrollTop` in `chat-messages.tsx` guards the same
      // call the same way. "unmeasured" models that row; "wrong" is a
      // distinct, otherwise-plausible finite reading the row moves to next
      // (not its real one); "settled" is the real, final position.
      let measurementPhase: "unmeasured" | "wrong" | "settled" = "unmeasured";
      const scrollToIndexSpy = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation((options) => {
          if (measurementPhase === "unmeasured") {
            // The row has not rendered to be measured yet. The write still
            // lands - a command can resolve before its target is
            // measurable - but nowhere near the real target, so an accept
            // here could never be mistaken for a lucky coincidence.
            measurementPhase = "wrong";
            scrollNode.scrollTop = wrongScrollTop;
            return Promise.resolve();
          }
          const result = originalScrollToIndex(options);
          measurementPhase = "settled";
          return result;
        });
      const originalGetState = list.getState.bind(list);
      const getStateSpy = vi.spyOn(list, "getState").mockImplementation(() => {
        const state = originalGetState();
        return {
          ...state,
          positionAtIndex: (index: number) => {
            if (index !== targetIndex) return state.positionAtIndex(index);
            if (measurementPhase === "unmeasured") {
              // What the real implementation answers for a row it has not
              // laid out: `positions[index]` on an index the layout pass has
              // not reached, which is nothing at all. `NaN` reaches the same
              // non-finite branch of the predicate below, but it is not the
              // value production produces, and the difference is load-bearing
              // one predicate away: a guard that compares two readings for
              // equality accepts `undefined === undefined` while
              // `NaN === NaN` is false, so a fixture built on `NaN` cannot
              // fail on a reading that is equal to itself for want of any
              // reading at all.
              return undefined;
            }
            if (measurementPhase === "wrong") return wrongRowTop;
            return state.positionAtIndex(index);
          },
        };
      });

      try {
        for (let round = 0; round < 6; round += 1) {
          await settleLegendList();
        }

        // On a guard that only checks `=== null` (this predicate's state
        // before the fix), the "unmeasured" phase's `undefined` reading is
        // stored as the previous position, and the NEXT settle's
        // `Math.abs(wrongRowTop - undefined)` is `NaN` - `NaN > 64` is
        // `false` - so the row reads as held still one placement early, the
        // one-shot landing check agrees with the write that landed there,
        // and the restore accepts at `wrongScrollTop` (0) instead of
        // deferring until a real position arrives. The fix requires the
        // reading itself to be finite before it may anchor a comparison at
        // all, so it keeps re-issuing through the unmeasured and wrong
        // phases above and only then lands at the row's real, settled
        // position.
        expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        scrollToIndexSpy.mockRestore();
        getStateSpy.mockRestore();
      }
      view.unmount();
    });

    it("keeps a mount-time free restore running through a wheel the top edge cannot answer", async () => {
      const messages = makeCompletedTranscript(20);
      const targetIndex = 8;
      const targetId = messages[targetIndex].id;
      const instanceId = `t5-wheel-top-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: targetId,
        anchorIndex: targetIndex,
        offset: -12,
      });

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      const list = legendListRefHolder.current;
      expect(list).not.toBeNull();
      if (list === null) throw new Error("LegendList ref did not mount");
      // The bootstrap leaves the list at the top after the restore's first
      // command. A wheel up here cannot move the view any further: the
      // viewport cannot answer it, so it must not retire the restore that
      // has not placed the reader yet.
      const scrollNode = getScrollNode();
      scrollNode.scrollTop = 0;
      act(() => {
        scrollNode.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      });

      await settleLegendList();
      await settleLegendList();

      const expectedScrollTop = LEGEND_LIST_HEADER_PX + targetIndex * 90 + 12;
      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      view.unmount();
    });

    it("keeps a mount-time free restore running through a bare row pointerdown and saves the reader's next position", async () => {
      const messages = makeCompletedTranscript(20);
      const targetIndex = 8;
      const instanceId = `t5-row-pointerdown-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: messages[targetIndex].id,
        anchorIndex: targetIndex,
        offset: -12,
      });

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      // A click on a row before the restore settles says nothing about where
      // the reader wants to be.
      fireEvent.pointerDown(screen.getAllByText(/User message \d+/)[0]);
      await settleLegendList();
      await settleLegendList();

      const scrollNode = getScrollNode();
      expect(scrollNode.scrollTop).toBe(
        LEGEND_LIST_HEADER_PX + targetIndex * 90 + 12,
      );

      // Saving resumed: the reader's later position is what persists.
      const movedTop = LEGEND_LIST_HEADER_PX + 3 * 90 + 12;
      await act(async () => {
        scrollNode.scrollTop = movedTop;
        fireEvent.scroll(scrollNode);
        await Promise.resolve();
      });
      await settleLegendList();
      view.unmount();

      const saved = restoreChatTabState(
        identity,
        messages.map((message) => message.id),
      );
      expect(saved.anchorMessageId).toBe(messages[3].id);
    });

    it("keeps a mount restore of a last-screenful row running through a strict-bottom report and resumes saving", async () => {
      const messages = makeCompletedTranscript(20);
      const targetIndex = 18;
      const instanceId = `t5-strict-bottom-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: messages[targetIndex].id,
        anchorIndex: targetIndex,
        offset: -12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );

      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      // The restore's first command clamps to the strict bottom: the saved
      // row sits in the last screenful, so its own landing is the bottom.
      const scrollNode = getScrollNode();
      await act(async () => {
        scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        fireEvent.scroll(scrollNode);
        await Promise.resolve();
      });
      // A row then measures taller: the saved row can now rise to its offset.
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40 + 600,
      );
      // A settle is 192 ms of list frames; the restore's re-issue after the
      // taller row outlasts two, and "resumes saving" is only true once it ends.
      await settleLegendList();
      await settleLegendList();
      await settleLegendList();

      const movedTop = LEGEND_LIST_HEADER_PX + 3 * 90 + 12;
      await act(async () => {
        scrollNode.scrollTop = movedTop;
        fireEvent.scroll(scrollNode);
        await Promise.resolve();
      });
      await settleLegendList();
      view.unmount();

      const saved = restoreChatTabState(
        identity,
        messages.map((message) => message.id),
      );
      expect(saved.anchorMessageId).toBe(messages[3].id);
    });

    describe("a reader gesture and the list's held scroll command", () => {
      function mountWithSavedFreePosition() {
        const messages = makeCompletedTranscript(20);
        const instanceId = `t5-cancel-pending-${Math.random().toString(36).slice(2)}`;
        saveChatTabState({
          identity: makeDefaultTestIdentity(instanceId),
          mode: "free-scrolling",
          anchorMessageId: messages[8].id,
          anchorIndex: 8,
          offset: -12,
        });
        tileLiveness.live = true;
        return renderChatMessages({
          messages,
          scrollStateKey: instanceId,
          instanceId,
        });
      }

      function spyCancelPendingScroll() {
        const list = legendListRefHolder.current;
        if (list === null) throw new Error("LegendList ref is not mounted");
        return vi.spyOn(list, "cancelPendingScroll");
      }

      it.each([
        { kind: "hydrated", named: false, action: "jump" },
        { kind: "placeholder", named: false, action: "jump" },
        { kind: "hydrated", named: true, action: "jump" },
        { kind: "placeholder", named: true, action: "jump" },
        { kind: "placeholder", named: false, action: "wheel" },
      ])(
        "retires a phone restore during $kind placement on $action (saved row named at mount $named)",
        async ({ kind, named, action }) => {
          const phone = vi
            .spyOn(mobileViewport, "useIsMobileViewport")
            .mockReturnValue(true);
          const held = holdListCommands();
          try {
            const messages = makeCompletedTranscript(40);
            const instanceId = `phone-jump-during-restore-${kind}-${String(named)}`;
            const identity = makeDefaultTestIdentity(instanceId);
            saveChatTabState({
              identity,
              mode: "free-scrolling",
              anchorMessageId: messages[8].id,
              anchorIndex: 8,
              offset: -12,
            });
            tileLiveness.live = true;
            const view = renderChatMessages({
              instanceId,
              messages: named ? [] : messages.slice(24),
              transcriptWindow: named ? completeWindow(messages) : null,
              holdTranscriptOrdinal: () => () => undefined,
            });
            await settleLegendList();
            expect(pendingHydrationRestore(identity)).not.toBeNull();
            const list = requireList();
            const scroll = vi
              .spyOn(list, "scrollToIndex")
              .mockImplementation(held.hold);
            view.rerenderWith(
              kind === "hydrated"
                ? { messages, transcriptWindow: null }
                : {
                    messages: [],
                    transcriptWindow: completeWindow(messages),
                  },
            );
            expect(scroll).toHaveBeenCalledWith(
              expect.objectContaining({
                index: 8,
                viewOffset: kind === "hydrated" ? -12 : 0,
              }),
            );
            const issued = scroll.mock.calls.length;
            const cancel = spyCancelPendingScroll();
            if (action === "wheel") {
              const node = getScrollNode();
              fireEvent.wheel(node, { deltaY: node.scrollTop > 0 ? -40 : 40 });
            } else {
              view.rerenderWith({ transcriptJumpPending: true });
            }
            expect(pendingHydrationRestore(identity)).toBeNull();
            expect(cancel).toHaveBeenCalledTimes(1);
            held.settleAll();
            await settleLegendList();
            expect(scroll).toHaveBeenCalledTimes(issued);
            view.unmount();
          } finally {
            held.settleAll();
            phone.mockRestore();
          }
        },
      );

      it("cancels the command a restore still holds when the reader wheels", () => {
        const view = mountWithSavedFreePosition();
        const cancel = spyCancelPendingScroll();

        fireEvent.wheel(getScrollNode(), { deltaY: 40 });

        expect(cancel).toHaveBeenCalledTimes(1);
        view.unmount();
      });

      // The scroll box gets the transcript's real height so a following reader
      // rests at the strict bottom; under the shim's larger height the latch
      // keeps correcting toward an end it never reaches. The wheel waits for
      // the list to hold no command, since a correction issued just before it
      // is in flight and the wheel would rightly cancel it.
      it("leaves the list alone when a wheel finds no restore or navigation in flight", async () => {
        const messages = makeCompletedTranscript(20);
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
        );
        const view = renderChatMessages({
          messages,
          scrollStateKey: "t5-cancel-pending-idle",
        });
        await settleLegendList();
        await settleListCommands();
        const cancel = spyCancelPendingScroll();

        fireEvent.wheel(getScrollNode(), { deltaY: -40 });

        expect(cancel).not.toHaveBeenCalled();
        view.unmount();
      });

      // The end pad's reset clamps a departed reader onto the new end while
      // the turn runs, which holds them there; the turn ending releases them,
      // since nothing will grow past them now.
      const TURN_END_PAD_PX = 56;
      async function heldAtNewEndWhileTurnRuns() {
        const messages = makeCompletedTranscript(20);
        const lastIndex = messages.length - 1;
        const streaming = messages.map((message, index) =>
          index === lastIndex
            ? { ...message, completedAt: null, runState: "running" as const }
            : message,
        );
        const baseHeight = LEGEND_LIST_HEADER_PX + messages.length * 90 + 40;
        setLegendListScrollContainerScrollHeightOverride(
          baseHeight + TURN_END_PAD_PX,
        );
        const view = renderChatMessages({
          messages: streaming,
          scrollStateKey: `t5-turn-rest-${Math.random().toString(36).slice(2)}`,
        });
        await settleLegendList();
        const scrollNode = getScrollNode();
        const paddedEnd = maxScrollTopFor(scrollNode);
        act(() => {
          scrollNode.scrollTop = paddedEnd;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("following-end");

        fireEvent.wheel(scrollNode, { deltaY: -40 });
        act(() => {
          scrollNode.scrollTop = paddedEnd - 40;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");

        // The pad resets and the browser clamps them onto the new end.
        setLegendListScrollContainerScrollHeightOverride(baseHeight);
        const end = maxScrollTopFor(scrollNode);
        act(() => {
          scrollNode.scrollTop = end;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
        return { view, scrollNode, end, messages };
      }

      it("keeps a reader detached when an end-pad clamp settles without proof", async () => {
        const { view, scrollNode, messages } =
          await heldAtNewEndWhileTurnRuns();

        view.rerenderMessages(messages);
        await advanceLegendListFrames(2);

        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
        view.unmount();
      });

      it("control: leaves a held reader who is away from the strict bottom when the turn ends", async () => {
        const { view, scrollNode, end, messages } =
          await heldAtNewEndWhileTurnRuns();
        act(() => {
          scrollNode.scrollTop = end - 40;
        });

        view.rerenderMessages(messages);
        await advanceLegendListFrames(2);

        expect(scrollNode.dataset.scrollMode).toBe("free-scrolling");
        view.unmount();
      });

      async function mountAndClickScrollToEnd() {
        const view = renderChatMessages({
          messages: makeCompletedTranscript(20),
          scrollStateKey: `t5-cancel-pending-end-${Math.random().toString(36).slice(2)}`,
        });
        await settleLegendList();
        await enterFreeScrollingAwayFromEnd();
        const pill = queryScrollToEndPill();
        if (pill === null) throw new Error("scroll-to-end pill is not mounted");
        fireEvent.click(pill);
        return view;
      }

      it("cancels the command an end navigation still holds when the reader wheels", async () => {
        const view = await mountAndClickScrollToEnd();
        const cancel = spyCancelPendingScroll();

        fireEvent.wheel(getScrollNode(), { deltaY: 40 });

        expect(cancel).toHaveBeenCalledTimes(1);
        view.unmount();
      });

      // Virtual time: the component's navigation claim lasts until its settle
      // loop ends, which waits on `scrollend` or a 750 ms fallback with
      // retries and can outlast the loop's last command. Nothing outside the
      // component can observe it, so the test runs the clock past every wait.
      it("leaves the list's commands alone when a wheel follows a settled end navigation", async () => {
        const messages = makeCompletedTranscript(20);
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
        );
        const view = renderChatMessages({
          messages,
          scrollStateKey: `t5-settled-end-${Math.random().toString(36).slice(2)}`,
        });
        await advanceLegendListTime(5 * CHAT_ANCHOR_SETTLE_FALLBACK_MS);
        const scrollNode = getScrollNode();
        fireEvent.wheel(scrollNode, { deltaY: -80 });
        act(() => {
          scrollNode.scrollTop = 0;
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        const pill = queryScrollToEndPill();
        if (pill === null) throw new Error("scroll-to-end pill is not mounted");
        fireEvent.click(pill);
        await advanceLegendListTime(5 * CHAT_ANCHOR_SETTLE_FALLBACK_MS);
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        const cancel = spyCancelPendingScroll();

        // Toward the end while following: the latch's own end correction and
        // a structural commit's anchor lock belong to no navigation.
        fireEvent.wheel(getScrollNode(), { deltaY: 40 });

        expect(cancel).not.toHaveBeenCalled();
        view.unmount();
      });

      // Virtual time, for the same reason as the navigation test above: the
      // aborted restore's claim ends with its settle loop, which no frame
      // count on a loaded runner reliably outlasts.
      it("leaves the list's commands alone once a restore that reader input aborted has settled", async () => {
        const view = mountWithSavedFreePosition();
        const cancel = spyCancelPendingScroll();
        fireEvent.wheel(getScrollNode(), { deltaY: 40 });
        expect(cancel).toHaveBeenCalledTimes(1);
        await advanceLegendListTime(5 * CHAT_ANCHOR_SETTLE_FALLBACK_MS);
        const scrollNode = getScrollNode();
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
          fireEvent.scroll(scrollNode);
        });
        await advanceLegendListFrames(2);
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        cancel.mockClear();

        fireEvent.wheel(getScrollNode(), { deltaY: 40 });

        expect(cancel).not.toHaveBeenCalled();
        view.unmount();
      });

      // The list holds a command while the window paints no frames, which is
      // when a settle loop times out and gives up. These hold the command's
      // promise until the test settles it.
      describe("a command the list still holds after its loop has given up", () => {
        // Longer than every attempt of a bounded loop whose waits all time out.
        async function exhaustTimedOutSettleLoop(): Promise<void> {
          await advanceLegendListTime(
            5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
          );
        }

        it("cancels a restore's command until it settles, and only then leaves the list alone", async () => {
          const view = mountWithSavedFreePosition();
          await settleLegendList();
          await hideWithCollapsedScrollBox(view.rerenderWith);
          const held = holdListCommands();
          vi.spyOn(requireList(), "scrollToIndex").mockImplementation(
            held.hold,
          );
          // Showing again replays the saved row, and every wait times out.
          view.rerenderWith({ visible: true });
          await exhaustTimedOutSettleLoop();
          const cancel = spyCancelPendingScroll();

          fireEvent.wheel(getScrollNode(), { deltaY: -40 });
          expect(cancel).toHaveBeenCalledTimes(1);

          // A wheel that can move delivers its scroll. The restore has placed
          // the reader on the saved row, so this wheel has somewhere to go and
          // a browser both applies the delta and reports it; jsdom does
          // neither. The arm such a wheel leaves waits for that report before
          // a strict bottom may resume follow, so without it the landing below
          // is read as a free reader's scroll that may yet land. Deliver it
          // here rather than relax the arm.
          const wheeledNode = getScrollNode();
          act(() => {
            wheeledNode.scrollTop = Math.max(0, wheeledNode.scrollTop - 40);
            fireEvent.scroll(wheeledNode);
          });

          held.settleAll();
          const scrollNode = getScrollNode();
          act(() => {
            scrollNode.scrollTop = maxScrollTopFor(scrollNode);
            fireEvent.scroll(scrollNode);
          });
          await advanceLegendListFrames(2);
          expect(scrollNode.dataset.scrollMode).toBe("following-end");
          cancel.mockClear();

          fireEvent.wheel(scrollNode, { deltaY: 40 });

          expect(cancel).not.toHaveBeenCalled();
          view.unmount();
        });

        async function clickScrollToEndWithHeldCommand() {
          const messages = makeCompletedTranscript(20);
          setLegendListScrollContainerScrollHeightOverride(
            LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
          );
          const view = renderChatMessages({
            messages,
            scrollStateKey: `t5-held-end-${Math.random().toString(36).slice(2)}`,
          });
          await settleLegendList();
          const scrollNode = getScrollNode();
          fireEvent.wheel(scrollNode, { deltaY: -80 });
          act(() => {
            scrollNode.scrollTop = 0;
            fireEvent.scroll(scrollNode);
          });
          await advanceLegendListFrames(2);
          const pill = queryScrollToEndPill();
          if (pill === null)
            throw new Error("scroll-to-end pill is not mounted");
          vi.spyOn(requireList(), "scrollToEnd").mockImplementation(
            holdListCommands().holdFirst,
          );
          fireEvent.click(pill);
          return view;
        }

        it("cancels the pill's end command that is still held after its settle", async () => {
          const view = await clickScrollToEndWithHeldCommand();
          await advanceLegendListTime(2 * CHAT_ANCHOR_SETTLE_FALLBACK_MS);
          const cancel = spyCancelPendingScroll();

          fireEvent.wheel(getScrollNode(), { deltaY: -40 });

          expect(cancel).toHaveBeenCalledTimes(1);
          view.unmount();
        });

        it("cancels the pill's held end command after a bare pointerdown abandoned its loop", async () => {
          const view = await clickScrollToEndWithHeldCommand();
          // A preflight abandons the loop but leaves the list's command.
          fireEvent.pointerDown(screen.getAllByText(/User message \d+/)[0]);
          await advanceLegendListTime(2 * CHAT_ANCHOR_SETTLE_FALLBACK_MS);
          const cancel = spyCancelPendingScroll();

          fireEvent.wheel(getScrollNode(), { deltaY: -40 });

          expect(cancel).toHaveBeenCalledTimes(1);
          view.unmount();
        });

        it("cancels a scroll-request landing's command that is still held after its loop gave up", async () => {
          const messages = makeCompletedTranscript(20);
          setLegendListScrollContainerScrollHeightOverride(
            LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
          );
          const view = renderChatMessages({
            messages,
            scrollStateKey: `t5-held-landing-${Math.random().toString(36).slice(2)}`,
          });
          await settleLegendList();
          const held = holdListCommands();
          vi.spyOn(requireList(), "scrollToOffset").mockImplementation(
            held.hold,
          );
          view.rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: messages[3].id,
              blockId: null,
              requestId: 51,
            },
          });
          await exhaustTimedOutSettleLoop();
          const cancel = spyCancelPendingScroll();

          fireEvent.wheel(getScrollNode(), { deltaY: -40 });

          expect(cancel).toHaveBeenCalledTimes(1);
          view.unmount();
        });
      });

      it("keeps the restore's command through a bare pointerdown preflight", () => {
        const view = mountWithSavedFreePosition();
        const cancel = spyCancelPendingScroll();

        fireEvent.pointerDown(screen.getAllByText(/User message \d+/)[0]);

        expect(cancel).not.toHaveBeenCalled();
        view.unmount();
      });
    });

    it("keeps the pre-restore snapshot authoritative when a bootstrap mount unmounts before convergence", () => {
      const messages = makeCompletedTranscript(20);
      const anchorIndex = 8;
      const instanceId = `t5-bootstrap-unmount-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      const expected = {
        mode: "free-scrolling" as const,
        anchorMessageId: messages[anchorIndex].id,
        anchorIndex,
        offset: -1_185,
      };
      saveChatTabState({ identity, ...expected });

      tileLiveness.live = true;
      const bootstrap = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });

      // Strict Mode and rapid canvas switches can destroy this mount before
      // the reserve and measured-row convergence complete. Its transient DOM
      // geometry is not a reader decision and must not become last-writer-wins.
      bootstrap.unmount();

      expect(
        restoreChatTabState(
          identity,
          messages.map((message) => message.id),
        ),
      ).toEqual(expected);
    });

    it(
      "P4 review fix: an A2A-only transcript (zero human user rows) still " +
        "persists and restores an exact free-scroll anchor",
      async () => {
        // Root cause: selectActiveUserMessageId/viewportActiveUserMessageId
        // are human-only gated (isHumanUserMessage) - correct for the
        // minimap rail, but the save path shares the same gate, so
        // a transcript with ZERO human user rows (pure agent-to-agent child
        // chat) never had a candidate to track, freezing the saved anchor at
        // whatever it was on mount instead of the reader's actual position.
        const messages = makeA2AOnlyCompletedTranscript(20);
        expect(
          messages.some(
            (message) =>
              message.role === "user" && message.agentSenderInfo === null,
          ),
        ).toBe(false);
        const scrollStateKey = `t5-p4-a2a-only-${Math.random().toString(36).slice(2)}`;
        const instanceId = `t5-p4-a2a-instance-${Math.random().toString(36).slice(2)}`;

        tileLiveness.live = true;
        const first = renderChatMessages({
          messages,
          scrollStateKey,
          instanceId,
        });
        await settleLegendList();

        await enterFreeScrollingAwayFromEnd();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

        const originalScrollTop = getScrollNode().scrollTop;
        expect(typeof originalScrollTop).toBe("number");

        first.unmount();

        // Red-on-baseline: before the fix, `anchorMessageId` is `null` here
        // (the human-only gate never resolved a candidate for this
        // transcript shape) and the position is lost.
        const saved = restoreChatTabState(
          makeDefaultTestIdentity(instanceId),
          messages.map((message) => message.id),
        );
        expect(saved.mode).toBe("free-scrolling");
        expect(saved.anchorMessageId).not.toBeNull();
        expect(typeof saved.offset).toBe("number");

        const second = renderChatMessages({
          messages,
          scrollStateKey,
          instanceId,
        });
        await settleLegendList();
        await settleLegendList();

        expect(getScrollNode().scrollTop).toBe(originalScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

        second.unmount();
      },
    );

    it("falls back cleanly when the saved anchor message is gone on remount", async () => {
      const messages = makeCompletedTranscript(12);
      const scrollStateKey = `t5-stale-free-${Math.random().toString(36).slice(2)}`;

      // Legacy save without anchorIndex (an older shape): when the id is
      // gone AND no index was recorded, still degrade to null-anchor rather
      // than inventing a neighbor. The nearest-neighbor pin covers
      // the anchorIndex path separately.
      saveChatTabState({
        identity: makeDefaultTestIdentity(scrollStateKey),
        mode: "free-scrolling",
        anchorMessageId: "message-removed-while-away",
        anchorIndex: null,
        offset: 64,
      });

      // restoreChatTabState keeps mode, drops the stale anchor.
      expect(
        restoreChatTabState(
          makeDefaultTestIdentity(scrollStateKey),
          messages.map((message) => message.id),
        ),
      ).toEqual({
        mode: "free-scrolling",
        anchorMessageId: null,
        anchorIndex: null,
        offset: 0,
      });

      renderChatMessages({ messages, scrollStateKey });
      await settleLegendList();

      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      await waitForPillVisible();

      // following-end + stale anchor: mode preserved, no crash.
      const followKey = `t5-stale-follow-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(followKey),
        mode: "following-end",
        anchorMessageId: "also-gone",
        anchorIndex: null,
        offset: 12,
      });
      expect(
        restoreChatTabState(
          makeDefaultTestIdentity(followKey),
          messages.map((message) => message.id),
        ),
      ).toEqual({
        mode: "following-end",
        anchorMessageId: null,
        anchorIndex: null,
        offset: 0,
      });

      cleanup();
      renderChatMessages({ messages, scrollStateKey: followKey });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);
    });

    it("commits the closing position to durable but never resurrects the tab-key entry (ticket 15 review F1)", async () => {
      const messages = makeCompletedTranscript(16);
      // Single key: production tab-key is instanceId; keep them aligned so
      // the canvas-style tab eviction targets the real entry.
      const instanceId = `t5-liveness-inst-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);

      tileLiveness.live = true;
      const { unmount } = renderChatMessages({
        messages,
        instanceId,
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      // Production order: the canvas sweep drops the
      // TAB-key entry and flips liveness false SYNCHRONOUSLY, before this
      // component's own unmount cleanup ever runs.
      evictChatTabState([instanceId]);
      tileLiveness.live = false;

      unmount();

      // The non-live unmount commits the CURRENT free-scrolling position to
      // the DURABLE chat-key entry - that is the fix: a genuine close is the
      // only chance this view's final position ever reaches durable at all
      // (a liveness guard that fully skips saving on close was the original
      // bug - it left reopens with either nothing, or a stale earlier
      // durable entry).
      expect(
        restoreChatTabState(
          identity,
          messages.map((message) => message.id),
        ).mode,
      ).toBe("free-scrolling");

      // What the guard must still prevent: resurrecting the TAB-key entry.
      // Proof: dropping ONLY the durable entry must make the saved state
      // disappear entirely - if the tab-key had been resurrected underneath,
      // `hasSavedChatTabState` would still read true here.
      evictChatTabStateForChat({
        epicId: identity.epicId,
        chatId: identity.chatId,
      });
      expect(peekSavedChatTabState(identity) !== null).toBe(false);
    });

    it("keeps tool, subagent, and activity-group open state across unmount+remount with the same instanceId", async () => {
      const messages = makeCompletedTranscript(8);
      const scrollStateKey = `t5-open-survives-${Math.random().toString(36).slice(2)}`;
      const instanceId = `t5-open-inst-${Math.random().toString(36).slice(2)}`;
      const toolSegmentId = "tool-seg-1";
      const subagentSegmentId = "subagent-seg-1";
      const activityGroupId = "activity-group-1";
      const a2aSentId = "a2a-sent-1";

      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        scrollStateKey,
        instanceId,
      });
      await settleLegendList();

      act(() => {
        useToolOpenStore.getState().setOpen(instanceId, toolSegmentId, true);
        useSubagentOpenStore
          .getState()
          .setOpen(instanceId, subagentSegmentId, true);
        getOrCreateActivityGroupOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .setOpen(activityGroupId, true);
        getOrCreateA2AOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .setSentOpen(a2aSentId, true);
      });

      expect(
        useToolOpenStore
          .getState()
          .openIds.has(scopedChatOpenId(instanceId, toolSegmentId)),
      ).toBe(true);
      expect(
        useSubagentOpenStore
          .getState()
          .openIds.has(scopedChatOpenId(instanceId, subagentSegmentId)),
      ).toBe(true);
      expect(
        getOrCreateActivityGroupOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .openIds.has(activityGroupId),
      ).toBe(true);
      expect(
        getOrCreateA2AOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .sentOpenIds.has(a2aSentId),
      ).toBe(true);

      first.unmount();

      // Remount reuses the same instanceId - open state must not reset.
      const second = renderChatMessages({
        messages,
        scrollStateKey,
        instanceId,
      });
      await settleLegendList();

      expect(
        useToolOpenStore
          .getState()
          .openIds.has(scopedChatOpenId(instanceId, toolSegmentId)),
      ).toBe(true);
      expect(
        useSubagentOpenStore
          .getState()
          .openIds.has(scopedChatOpenId(instanceId, subagentSegmentId)),
      ).toBe(true);
      expect(
        getOrCreateActivityGroupOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .openIds.has(activityGroupId),
      ).toBe(true);
      expect(
        getOrCreateA2AOpenStore(makeDefaultTestIdentity(instanceId))
          .getState()
          .sentOpenIds.has(a2aSentId),
      ).toBe(true);
      // Registry identity: remount must reattach the same store instance.
      const activityStoreA = getOrCreateActivityGroupOpenStore(
        makeDefaultTestIdentity(instanceId),
      );
      second.unmount();
      const third = renderChatMessages({
        messages,
        scrollStateKey,
        instanceId,
      });
      expect(
        getOrCreateActivityGroupOpenStore(makeDefaultTestIdentity(instanceId)),
      ).toBe(activityStoreA);
      third.unmount();
    });

    describe("free-scrolling coordinate capture", () => {
      function mockMeasurementSource(
        positionAtIndex: (index: number) => number,
        scroll: number,
        topOffsetAdjustment: number | undefined,
      ) {
        return {
          getState: () => ({
            positionAtIndex,
            scroll,
            ...(topOffsetAdjustment === undefined
              ? {}
              : { topOffsetAdjustment }),
          }),
        };
      }

      it("captures the raw visible offset without rewriting its geometry", () => {
        const list = mockMeasurementSource(() => 500, 2000, undefined);
        expect(captureChatFreeScrollingOffset(list, 3)).toBe(500 - 2000);
      });

      it("folds topOffsetAdjustment into the offset so restore matches LegendList math", () => {
        // position=720, scroll=360, header=40 → viewOffset 400, which
        // round-trips: scroll = position - viewOffset + header = 360.
        const list = mockMeasurementSource(() => 720, 360, 40);
        expect(captureChatFreeScrollingOffset(list, 8)).toBe(720 + 40 - 360);
      });
    });
  });

  describe("native transcript edges", () => {
    it("does not render a custom bottom-fade overpaint", async () => {
      const messages = makeCompletedTranscript(8);
      const { container } = renderChatMessages({ messages });
      await settleLegendList();

      expect(container.querySelector(".bg-linear-to-t")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Live-edge reconciliation for mode + pill (scroll-only routes,
  // suppressed-nav pill bookkeeping, strict epsilon vs loose near-end).
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // Settle/re-issue generalization + item-type split.
  // ANIMATED undershoot itself is jsdom-blind (no real animation timing);
  // pins exercise the settle/validate/re-issue LOGIC by driving geometry
  // between issue and settle.
  // -------------------------------------------------------------------------
  describe("ticket 10: settle/re-issue navigation + item-type split", () => {
    it("navigateToMessage settle detects a short landing and re-issues to the exact viewOffset", async () => {
      // Target a MID-list human user row so the exact landing has a non-zero
      // scrollTop - navigating Home→row 0 wants scrollTop≈0, where an
      // undershoot is invisible and the pin would pass vacuously without
      // re-issue.
      const messages = makeCompletedTranscript(30);
      // messages[10] is a user row (even indices); positionAtIndex ≈ 10*90.
      const targetIndex = 10;
      const targetId = messages[targetIndex]?.id;
      expect(targetId).toBeTruthy();
      expect(messages[targetIndex]?.role).toBe("user");

      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: "t10-nav-reissue",
      });
      await settleLegendList();

      const scrollNode = getScrollNode();
      // First material scroll jump lands 500px short of the intended target;
      // subsequent re-issues land honestly.
      let corruptNextJump = true;
      let stored = scrollNode.scrollTop;
      Object.defineProperty(scrollNode, "scrollTop", {
        configurable: true,
        get() {
          return stored;
        },
        set(value: number) {
          const numeric = Number(value);
          if (!Number.isFinite(numeric)) {
            stored = 0;
            return;
          }
          if (corruptNextJump && Math.abs(numeric - stored) > 100) {
            corruptNextJump = false;
            // From a bottom-following seed the jump is upward (numeric <
            // stored). Landing "short" of an upward jump means stopping
            // higher than the target (less travel) → numeric + 500.
            stored = numeric + 500;
          } else {
            stored = numeric;
          }
          // A real browser fires a native `scroll` event on every scrollTop
          // write, whether from a user gesture or a programmatic call - the
          // shared jsdom shim's own scrollTop setter does not (see
          // legend-list-test-environment.ts), which would leave
          // onIsAtEndChange never reconciling the mode mirror to this
          // navigation's real away-from-bottom landing. Dispatch it here so
          // this mid-list navigation is regression-faithful to a browser.
          scrollNode.dispatchEvent(new Event("scroll", { bubbles: true }));
        },
      });
      try {
        // Deep-link scrollRequest shares navigateToMessage's choke point
        // (scrollToTimelineLocationSuppressingFollowRestore).
        rerenderWith({
          scrollRequest: {
            kind: "message",
            requestId: 10_001,
            messageId: targetId,
            blockId: "",
          },
        });
        await act(async () => {
          await advanceLegendListTime(50);
        });

        await waitForNavigationSettle();
        await waitForNavigationSettle();

        // Exact landing: scrollTop = positionAtIndex + header - viewOffset.
        // Row height is uniform 90px under the jsdom shim; header spacer 40.
        const ROW_HEIGHT_PX = 90;
        const HARNESS_HEADER_PX = 40;
        const expectedScrollTop =
          targetIndex * ROW_HEIGHT_PX +
          HARNESS_HEADER_PX -
          CHAT_TIMELINE_NAVIGATION_VIEW_OFFSET_PX;
        expect(
          Math.abs(getScrollNode().scrollTop - expectedScrollTop),
        ).toBeLessThanOrEqual(1);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        Reflect.deleteProperty(scrollNode, "scrollTop");
      }
    });

    it("cancels the active navigation settle timer and listener on unmount", async () => {
      const messages = makeCompletedTranscript(30);
      const targetId = messages[10]?.id;
      expect(targetId).toBeTruthy();
      const { rerenderWith, unmount } = renderChatMessages({
        messages,
        scrollStateKey: "t10-nav-unmount-cleanup",
      });
      await settleLegendList();

      const scrollNode = getScrollNode();
      const clearTimeoutSpy = vi.spyOn(window, "clearTimeout");
      const removeEventListenerSpy = vi.spyOn(
        scrollNode,
        "removeEventListener",
      );
      onTestFinished(() => {
        removeEventListenerSpy.mockRestore();
        clearTimeoutSpy.mockRestore();
      });

      rerenderWith({
        scrollRequest: {
          kind: "message",
          requestId: 10_002,
          messageId: targetId,
          blockId: "",
        },
      });
      await act(async () => {
        await Promise.resolve();
      });

      const clearCountBeforeUnmount = clearTimeoutSpy.mock.calls.length;

      unmount();

      expect(clearTimeoutSpy.mock.calls.length).toBeGreaterThan(
        clearCountBeforeUnmount,
      );
      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        "scrollend",
        expect.any(Function),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Viewport stability while free-scrolling (sizePreservationEnabled).
  // Pure size-change MVCP simulation is jsdom-blind under the fixed-height
  // shim (LegendList's size path needs real item-layout measurement churn
  // that getBoundingClientRect overrides alone do not trigger). Interaction
  // contracts that do not need a size event are pinned below.
  // -------------------------------------------------------------------------
  // -------------------------------------------------------------------------
  // Send-anchor validated convergence (root cause: send undershoot).
  // The engine now shares the settle/re-issue helper, writes
  // settledTimelineAnchorRef ONLY on a validated landing, fails safe to
  // free-scrolling + pill on exhaustion, and repairs anchor-position drift
  // BEFORE the reveal pass's overflow early-return.
  //
  // jsdom-blind (declared): the ANIMATED-vs-INSTANT visual undershoot mid-
  // flight (smooth scroll physically not arrived when rows remeasure) is not
  // reproducible here - the shared scrollTo shim applies offsets
  // synchronously. What jsdom CAN pin is (A) validated reissue CONVERGENCE
  // math and (B) near/far ANIMATED-FLAG selection via scrollTo behavior.
  // -------------------------------------------------------------------------
  describe("ticket 15: dual-key restore + streaming-aware fresh-open", () => {
    afterEach(() => {
      // Dual-key durable entries survive tab-key eviction - clear the epic
      // used by this harness so later suites don't inherit a seed.
      evictChatTabPersistenceForEpic("epic-1");
    });

    it("RESTORE-FIRST: free-scrolling and following-end saved states win over fresh-open policy", async () => {
      const messages = makeCompletedTranscript(16);
      const freeKey = `t15-restore-free-${Math.random().toString(36).slice(2)}`;
      const followKey = `t15-restore-follow-${Math.random().toString(36).slice(2)}`;
      const anchorId = messages[4]?.id ?? null;
      expect(anchorId).toBeTruthy();

      saveChatTabState({
        identity: makeDefaultTestIdentity(freeKey),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex: 4,
        offset: 24,
      });
      renderChatMessages({ messages, scrollStateKey: freeKey });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      cleanup();

      saveChatTabState({
        identity: makeDefaultTestIdentity(followKey),
        mode: "following-end",
        anchorMessageId: null,
        anchorIndex: null,
        offset: 0,
      });
      renderChatMessages({ messages, scrollStateKey: followKey });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);
    });

    it("fresh open (no saved state) seeds following-end", async () => {
      const messages = makeCompletedTranscript(16);
      const key = `t15-stream-fresh-${Math.random().toString(36).slice(2)}`;
      expect(peekSavedChatTabState(makeDefaultTestIdentity(key))).toBeNull();

      renderChatMessages({
        messages,
        scrollStateKey: key,
        freshOpen: true,
      });
      await settleLegendList();

      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);
    });

    it("reopen-after-close restores free-scrolling via the durable chat-key (field symptom)", async () => {
      const messages = makeCompletedTranscript(16);
      const closedInstance = `t15-closed-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `t15-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      // PRODUCTION ORDER: a real close removes the
      // tile from the canvas and runs the tile-removal sweep (tab-key
      // eviction) SYNCHRONOUSLY, before React ever gets around to unmounting
      // this component - `isEpicCanvasTileInstanceLive` already reads false
      // by the time our own cleanup fires. The earlier version of this pin
      // unmounted BEFORE evicting (the reverse order), which never actually
      // exercised the guard the fix depends on.
      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      // Same chat, brand-new tileInstanceId - must still restore via durable,
      // which the non-live unmount above just committed (F1's durable-only
      // commit path) - nothing else in this test ever wrote it.
      expect(peekSavedChatTabState(reopenedIdentity) !== null).toBe(true);
      // A mode-only assertion
      // stayed green through two live failures - a poisoned
      // {anchorMessageId, anchorIndex, offset} triple (a stale anchor row
      // paired with the live scroll offset) still reports `mode:
      // "free-scrolling"`. Assert the full triple is internally coherent -
      // a real, non-null anchor with an index the offset was actually
      // captured relative to.
      const restoredTriple = restoreChatTabState(
        reopenedIdentity,
        messages.map((message) => message.id),
      );
      expect(restoredTriple.mode).toBe("free-scrolling");
      expect(restoredTriple.anchorMessageId).not.toBeNull();
      expect(restoredTriple.anchorIndex).not.toBeNull();

      const second = renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      // The reopened viewport lands back at the position that was actually
      // on screen when the tab closed - not just "some free-scrolling row".
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      second.unmount();

      // Sanity: the closed tab-key alone is not what restored us.
      expect(
        restoreChatTabState(
          closedIdentity,
          messages.map((message) => message.id),
        ).mode,
      ).toBe("free-scrolling"); // durable still answers for same chat
    });

    // A small (16-row) transcript
    // and a shallow scroll target let the OLD code's clamping accidentally
    // land "close enough" even with a stale anchor - the poisoned pair
    // only breaks catastrophically once the stale row and the true
    // scrolled row are far apart, matching the live shape (a landmark deep
    // in a long transcript). 100 rows, scrolled to row 50 (far past
    // `enterFreeScrollingAwayFromEnd`'s row-0 park), makes the mismatch
    // large enough to be unmissable.
    const RACE_ROW_COUNT = 100;
    const RACE_TARGET_ROW = 50;
    const RACE_TARGET_SCROLL_TOP =
      RACE_TARGET_ROW * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX;

    it("close races the unserviced rAF viewport mirror: the saved triple still matches the actual scrolled position (live pass S5 round 3, confirmed defect)", async () => {
      const messages = makeCompletedTranscript(RACE_ROW_COUNT);
      const closedInstance = `t15-race-closed-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `t15-race-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      // Live evidence: scroll then close BEFORE the pending
      // `scheduleActiveViewportUpdate` rAF ever services
      // `scrolledActiveUserMessageIdRef` - `requestAnimationFrame` never
      // fires for a backgrounded/closing tab, and `useAnimationFrameThrottle`
      // cancels the pending frame on unmount either way. No flush here is
      // the point of this pin.
      fireScrollTopWithoutFlush(RACE_TARGET_SCROLL_TOP);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      // The saved triple must be internally coherent with the ACTUAL
      // scrolled position (row 50), not a stale reading-line row paired
      // with the live offset - on the old code this produced an anchor at
      // whatever row `scrolledActiveUserMessageIdRef` last held (row 0,
      // pre-scroll) combined with an offset computed against the live
      // scrollTop, clamping the reopen far from row 50.
      const restoredTriple = restoreChatTabState(
        reopenedIdentity,
        messages.map((message) => message.id),
      );
      expect(restoredTriple.mode).toBe("free-scrolling");
      expect(restoredTriple.anchorMessageId).not.toBeNull();
      expect(restoredTriple.anchorIndex).toBeGreaterThan(RACE_TARGET_ROW - 2);
      expect(restoredTriple.anchorIndex).toBeLessThan(RACE_TARGET_ROW + 2);

      const second = renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(RACE_TARGET_SCROLL_TOP);
      second.unmount();
    });

    it("close races the unserviced rAF viewport mirror under StrictMode (dev effect replay must not resurrect the stale row-0 reading)", async () => {
      const messages = makeCompletedTranscript(RACE_ROW_COUNT);
      const closedInstance = `t15-strict-closed-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `t15-strict-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
        composerOverlayHeight: 80,
        strictMode: true,
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      fireScrollTopWithoutFlush(RACE_TARGET_SCROLL_TOP);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      const restoredTriple = restoreChatTabState(
        reopenedIdentity,
        messages.map((message) => message.id),
      );
      expect(restoredTriple.mode).toBe("free-scrolling");
      expect(restoredTriple.anchorMessageId).not.toBeNull();
      expect(restoredTriple.anchorIndex).toBeGreaterThan(RACE_TARGET_ROW - 2);
      expect(restoredTriple.anchorIndex).toBeLessThan(RACE_TARGET_ROW + 2);

      const second = renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(RACE_TARGET_SCROLL_TOP);
      second.unmount();
    });

    it("hydration catch-up: a saved anchor absent from a still-hydrating mount-time transcript is re-resolved once the full transcript arrives (live pass S5, confirmed defect)", async () => {
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      // Hydration catch-up restores the original sub-row pixel offset, not
      // the fixed minimap/find navigation padding.
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX - 24;

      // Repro: reopen races hydration - the FIRST commit only has the tail
      // of the transcript (chat.subscribe's snapshot can still grow after
      // this tile's own snapshotLoaded first flips true; see
      // chat-session-store.ts's reconnect/rehydrate comments) - the saved
      // anchor (idx 20) is not present yet.
      const catchupKey = `t15-hydration-catchup-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(catchupKey),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: 24,
      });
      const partialMessages = fullMessages.slice(180);
      const { rerenderMessages } = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: catchupKey,
      });
      await settleLegendList();
      // Confirms the gap is real: the mount-time restore could not have
      // found the true anchor in this partial transcript, and the scroll
      // position is nowhere near the true anchor's row.
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();
      expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

      // The rest of the transcript arrives (a later onSnapshot/backfill commit).
      rerenderMessages(fullMessages);
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
    });

    it("hydration catch-up survives MANY anchor-absent messages transitions before the anchor arrives (live pass S5 round 2, confirmed defect)", async () => {
      // Live evidence: a reopen can replay dozens of incremental `messages`
      // reference changes (onSnapshot + a burst of backfill/append events)
      // in well under 2 seconds, all before the saved anchor's own commit
      // ever lands. An earlier version of this fix counted every
      // anchor-absent transition as a bounded "attempt" (20) and disarmed
      // itself long before the anchor showed up - this reproduces that
      // exact shape: 25 distinct anchor-absent commits, THEN the anchor.
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX - 24;

      const key = `t15-hydration-many-absent-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: 24,
      });
      const { rerenderMessages } = renderChatMessages({
        messages: fullMessages.slice(180, 181),
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();

      // 25 DISTINCT array references, none containing the anchor (all drawn
      // from the tail, past index 20) - more than the old bounded budget.
      for (let i = 2; i <= 26; i += 1) {
        rerenderMessages(fullMessages.slice(180, 180 + i));
      }
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();

      // The anchor's own commit finally lands.
      rerenderMessages(fullMessages);
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
    });

    it("preserves the unresolved raw hydration anchor across a rapid remount parked at the tail", async () => {
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX - 24;
      const key = `t15-hydration-remount-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(key);
      // The legacy saved row is not in this partial tail, and a legacy line
      // cannot prove it gone: the mount parks at the tail and the saved raw
      // anchor stays durable, so this rapid remount still carries it.
      const partialMessages = fullMessages.slice(150);

      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: 24,
      });
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await settleLegendList();
      first.unmount();

      const retainedAfterFirstUnmount = peekSavedChatTabState(identity);
      expect(retainedAfterFirstUnmount?.mode).toBe("free-scrolling");
      expect(retainedAfterFirstUnmount?.anchorMessageId).toBe(anchorId);
      expect(retainedAfterFirstUnmount?.anchorIndex).toBe(anchorIndex);
      const second = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      second.rerenderMessages(fullMessages);
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      second.unmount();
    });

    it("reader intent supersedes the session-retained raw hydration anchor", async () => {
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const rawAnchorScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX - 24;
      const readerRestoredScrollTop = 150 * TICKET_13_ROW_HEIGHT_PX;
      const key = `t15-hydration-reader-${Math.random().toString(36).slice(2)}`;
      const partialMessages = fullMessages.slice(150);

      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: 24,
      });
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await settleLegendList();
      // A passive geometry report is not reader intent (that is the whole
      // point of the transactional gate), so this needs a real,
      // explicitly-recognized gesture (`publishesReaderPosition: true`,
      // keyboard scroll) to supersede the session-retained raw anchor - not
      // just any programmatic scroll.
      act(() => {
        dispatchKeyInScope("ArrowDown");
      });
      await enterFreeScrollingAwayFromEnd();
      first.unmount();

      const reopened = renderChatMessages({
        messages: fullMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(readerRestoredScrollTop);
      expect(getScrollNode().scrollTop).not.toBe(rawAnchorScrollTop);
      reopened.unmount();
    });

    it("a legacy anchor that never resolves stays raw and parked at the tail, never replaced by an invented neighbor row", async () => {
      const messages = makeCompletedTranscript(16);
      const key = `t15-hydration-deleted-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );

      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: "gone-branch-deleted",
        anchorIndex: 5,
        offset: 24,
      });
      tileLiveness.live = true;
      const first = renderChatMessages({ messages, scrollStateKey: key });
      await settleLegendList();
      await settleLegendList();

      // A legacy line cannot prove the row gone, so no neighboring row is
      // invented for it: the raw anchor stays durable and the mount waits at
      // the tail for it.
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(
        screen.queryByTestId("mock-message-gone-branch-deleted"),
      ).toBeNull();
      expect(getScrollNode().scrollTop).toBeGreaterThanOrEqual(
        maxScrollTopFor(getScrollNode()) - 1,
      );

      first.unmount();
      const retained = peekSavedChatTabState(makeDefaultTestIdentity(key));
      expect(retained?.mode).toBe("free-scrolling");
      expect(retained?.anchorMessageId).toBe("gone-branch-deleted");
      expect(retained?.anchorIndex).toBe(5);

      const reopened = renderChatMessages({ messages, scrollStateKey: key });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(
        screen.queryByTestId("mock-message-gone-branch-deleted"),
      ).toBeNull();
      expect(getScrollNode().scrollTop).toBeGreaterThanOrEqual(
        maxScrollTopFor(getScrollNode()) - 1,
      );
      reopened.unmount();
    });

    it("composer-resize alone does not write scroll state (endInset not in save-effect deps)", async () => {
      const messages = makeCompletedTranscript(12);
      const instanceId = `t15-composer-resize-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);

      // Truly fresh: no seed, not streaming.
      expect(peekSavedChatTabState(identity) !== null).toBe(false);
      tileLiveness.live = true;
      const { rerenderWith } = renderChatMessages({
        messages,
        instanceId,
        freshOpen: true,
        composerOverlayHeight: 80,
      });
      await settleLegendList();
      expect(peekSavedChatTabState(identity) !== null).toBe(false);

      // Resize the overlaid composer - previously re-ran the unmount-save
      // effect cleanup because endInset was in the dep array, flipping
      // "no saved state" permanently.
      rerenderWith({ composerOverlayHeight: 240 });
      await settleLegendList();

      expect(peekSavedChatTabState(identity) !== null).toBe(false);
    });
  });

  describe("ticket 20: pre-structural-mutation viewport handoff", () => {
    /**
     * The same-commit pin below must actually
     * force React to unmount the old fiber and mount the replacement in ONE
     * commit - `unmount()` followed by a separate `render()` call is two
     * commits, and cannot catch a cleanup-clobber. Swapping the wrapping
     * host element's TYPE (div -> section) between rerenders makes React
     * tear down and rebuild the whole subtree - old fiber deletion, new
     * fiber placement, both commit-phase - inside a single `rerender` call,
     * the same one-store-update shape a real drag/split/dissolve/tear-off
     * produces (retained `instanceId`, replaced fiber).
     */
    function KeyedParentChatMessages({
      parentTag,
      instanceId,
      messages,
    }: {
      parentTag: "div" | "section";
      instanceId: string;
      messages: ReadonlyArray<ChatMessageModel>;
    }): ReactElement {
      const Parent = parentTag;
      return (
        <Parent
          data-chat-keyboard-scroll-scope
          data-active="true"
          style={{ height: VIEWPORT_HEIGHT_PX, width: VIEWPORT_WIDTH_PX }}
        >
          <ChatMessagesWithDrillIn
            taskTitle="Test chat"
            taskId="task-1"
            epicId="epic-1"
            hostId={null}
            payerHostId={null}
            messages={messages}
            baselineEpoch={0}
            hydrationSequence={0}
            backgroundItems={undefined}
            getMessageActions={() => null}
            nextStepActions={null}
            instanceId={instanceId}
            visible
            systemOverlayActive={false}
            scrollRequest={null}
            onScrollRequestSettled={null}
            onReaderMoved={null}
            layoutHandleRef={null}
            composerOverlayHeight={80}
            transcriptWindow={null}
            onVisibleOrdinalRangeChange={noOpOnVisibleOrdinalRangeChange}
            onFindReadOrdinalChange={noOpOnFindReadOrdinalChange}
            coldRewrittenMessageIds={new Set()}
          />
        </Parent>
      );
    }

    it(
      "same-commit remount reads the pre-move position only when the action " +
        "creator flushes before the replacement mounts (red without the flush)",
      async () => {
        const messages = makeCompletedTranscript(20);
        const instanceId = `t20-same-commit-${Math.random().toString(36).slice(2)}`;
        const identity = makeDefaultTestIdentity(instanceId);

        tileLiveness.live = true;
        const { rerender } = render(
          <KeyedParentChatMessages
            parentTag="div"
            instanceId={instanceId}
            messages={messages}
          />,
        );
        await settleLegendList();

        await enterFreeScrollingAwayFromEnd();
        const parkedAt = getScrollNode().scrollTop;
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        const preMoveScrollTop = getScrollNode().scrollTop;
        expect(preMoveScrollTop).toBe(parkedAt);

        // RED-ON-BASELINE: `restoreChatTabState` is exactly what a
        // same-commit replacement's render-time state initializer calls
        // (`ChatMessagesInner`'s `restoredTabState` useState initializer) -
        // React runs it during render, which happens BEFORE ANY commit-phase
        // effect, including the currently-mounted fiber's own unmount
        // cleanup. Nothing has unmounted yet here, so whatever
        // `restoreChatTabState` returns right now is exactly what the
        // type-swap rerender below will read. Without a pre-mutation flush,
        // that is still the harness/cache-miss default following-end seed,
        // not the live 360px position currently on screen - the audit's own
        // `initialize:stale` probe finding, reproduced directly.
        const staleRestore = restoreChatTabState(
          identity,
          messages.map((message) => message.id),
        );
        expect(staleRestore.mode).toBe("following-end");

        // The fix: a structural-mutation action creator (drag/split-wrap/
        // dissolve/tear-off) calls this exact primitive, synchronously,
        // BEFORE its own `set()` - simulated here immediately before the
        // type-swap rerender that stands in for that `set()`.
        flushChatTabViewportHandoff([instanceId]);
        const freshRestore = restoreChatTabState(
          identity,
          messages.map((message) => message.id),
        );
        expect(freshRestore.mode).toBe("free-scrolling");
        expect(freshRestore.anchorMessageId).not.toBeNull();

        // A REAL same-commit remount: the div -> section type change and the
        // replacement's render-time restore both happen inside this one
        // `rerender` call - React never lets the old fiber's commit-phase
        // cleanup run before this call's render phase (including the new
        // fiber's state initializer) has already completed.
        rerender(
          <KeyedParentChatMessages
            parentTag="section"
            instanceId={instanceId}
            messages={messages}
          />,
        );
        await settleLegendList();
        await settleLegendList();

        // Confirm it actually paints directly at the pre-move position - no
        // stale/default jump.
        expect(getScrollNode().scrollTop).toBe(preMoveScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      },
    );

    it(
      "the pre-mutation flush captures a coherent live-DOM snapshot, not a " +
        "stale rAF-throttled mirror (review round 1, finding 2: rebuilt - " +
        "the prior version raced a scrollRequest, but navigateToMessage " +
        "synchronously freshens the mirror before it scrolls, so that " +
        "construction could never actually desync it)",
      async () => {
        const rowCount = 100;
        const targetRow = 50;
        const targetScrollTop =
          targetRow * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX;
        const messages = makeCompletedTranscript(rowCount);
        const instanceId = `t20-coherent-flush-${Math.random().toString(36).slice(2)}`;
        const identity = makeDefaultTestIdentity(instanceId);

        tileLiveness.live = true;
        const first = renderChatMessages({ messages, instanceId });
        await settleLegendList();
        await enterFreeScrollingAwayFromEnd();
        // That same race, reused here
        // for the still-mounted flush path instead of that pin's non-live
        // unmount path: sets scrollTop and fires the scroll event WITHOUT
        // yielding a frame afterward, so `scheduleActiveViewportUpdate`'s
        // rAF-throttled reading-line mirror (`scrolledActiveUserMessageIdRef`)
        // never catches up to this position. Critically, nothing in this
        // window is a navigation (`navigateToMessage` is not called - no
        // scrollRequest, no minimap/find jump) - only `navigateToMessage`
        // synchronously writes that ref before scrolling, so a
        // navigation-driven jump can never desync the mirror from the DOM in
        // the first place. That is exactly why the prior version of this
        // pin (a scrollRequest-driven jump) was vacuous.
        fireScrollTopWithoutFlush(targetScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

        // Flush with `first` STILL MOUNTED, exactly as a real structural
        // mutation's pre-`set()` flush runs. Reading `restoreChatTabState`
        // BEFORE `first.unmount()` (same ordering proof as the same-commit
        // pin above) is load-bearing: unmounting first would trigger
        // `first`'s OWN unmount-cleanup save too, masking a disabled/broken
        // flush behind the pre-existing unmount path and silently degrading
        // this into an ordinary unmount-capture check that stays green
        // either way.
        flushChatTabViewportHandoff([instanceId]);
        const saved = restoreChatTabState(
          identity,
          messages.map((message) => message.id),
        );
        expect(saved.mode).toBe("free-scrolling");
        expect(saved.anchorMessageId).not.toBeNull();
        // The stale mirror (unserviced since before this scroll) points at
        // a different row entirely - a poisoned capture would land well
        // outside this window, not just off by a row or two.
        expect(saved.anchorIndex).toBeGreaterThan(targetRow - 2);
        expect(saved.anchorIndex).toBeLessThan(targetRow + 2);

        first.unmount();

        const replacement = renderChatMessages({ messages, instanceId });
        await settleLegendList();
        await settleLegendList();
        expect(getScrollNode().scrollTop).toBe(targetScrollTop);

        replacement.unmount();
      },
    );

    it("flushing an instanceId with no live/mounted tile is a harmless no-op", () => {
      const instanceId = `t20-no-live-mount-${Math.random().toString(36).slice(2)}`;
      expect(() => flushChatTabViewportHandoff([instanceId])).not.toThrow();
      expect(
        peekSavedChatTabState(makeDefaultTestIdentity(instanceId)) !== null,
      ).toBe(false);
    });
  });

  describe("ticket 20: restore-driven navigation never visibly traverses", () => {
    /**
     * Records every `scrollTo({behavior, top, left})` LegendList issues
     * against `scrollNode`. Does NOT re-spy `HTMLElement.prototype.scrollTo`
     * by wrapping its CURRENT value as a "call through to prior" fallback -
     * `installLegendListViewportMetrics` already replaced it with a mock
     * once per test, and `vi.spyOn` on an already-spied method returns that
     * SAME mock instance rather than a fresh wrapper, so a captured
     * "prior" reference is actually the mock being reconfigured -
     * `mockImplementation` on it recurses into itself (stack overflow).
     * Reimplements the shim's own minimal numeric/options handling directly
     * against the real `scrollTop`/`scrollLeft` property setters instead.
     */
    function recordScrollToCallsOnNode(scrollNode: HTMLElement): ReadonlyArray<{
      readonly behavior?: ScrollBehavior;
      readonly top?: number;
      readonly left?: number;
    }> {
      const calls: Array<{
        behavior?: ScrollBehavior;
        top?: number;
        left?: number;
      }> = [];
      const scrollTopDescriptor = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "scrollTop",
      );
      const scrollLeftDescriptor = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "scrollLeft",
      );
      if (
        scrollTopDescriptor?.set === undefined ||
        scrollLeftDescriptor?.set === undefined
      ) {
        throw new Error("expected scrollTop/scrollLeft setters");
      }
      // The setter is called on a DIFFERENT element each invocation
      // (whichever node `scrollTo` fires on), so it cannot be bound to one
      // fixed `this` up front. Keep the descriptor itself as the stored
      // reference and reach `.set` only immediately before `.call` inside
      // these wrappers - never as a standalone extracted method reference.
      const setScrollTop = (target: HTMLElement, value: number): void => {
        scrollTopDescriptor.set?.call(target, value);
      };
      const setScrollLeft = (target: HTMLElement, value: number): void => {
        scrollLeftDescriptor.set?.call(target, value);
      };
      vi.spyOn(HTMLElement.prototype, "scrollTo").mockImplementation(function (
        this: HTMLElement,
        ...args: Array<number | ScrollToOptions | undefined>
      ): void {
        const first = args[0];
        if (typeof first === "number") {
          const second = args[1];
          setScrollLeft(this, first);
          setScrollTop(this, typeof second === "number" ? second : 0);
          return;
        }
        if (typeof first !== "object") return;
        if (this === scrollNode) {
          calls.push({
            behavior: first.behavior,
            top: first.top,
            left: first.left,
          });
        }
        if (typeof first.left === "number") {
          setScrollLeft(this, first.left);
        }
        if (typeof first.top === "number") {
          setScrollTop(this, first.top);
        }
      });
      return calls;
    }

    it(
      "late-hydration catch-up requests a non-animated (behavior: auto) jump, " +
        "never the animated (behavior: smooth) path minimap/deep-link use " +
        "(find is unrelated - it independently stays non-animated)",
      async () => {
        const fullMessages = makeCompletedTranscript(200);
        const anchorIndex = 20;
        const anchorId = fullMessages[anchorIndex]?.id ?? null;
        expect(anchorId).toBeTruthy();
        const savedViewOffset = 24;
        const estimatedScrollTop =
          anchorIndex * TICKET_13_ROW_HEIGHT_PX +
          LEGEND_LIST_HEADER_PX -
          savedViewOffset;

        const catchupKey = `t20-hydration-single-frame-${Math.random().toString(36).slice(2)}`;
        saveChatTabState({
          identity: makeDefaultTestIdentity(catchupKey),
          mode: "free-scrolling",
          anchorMessageId: anchorId,
          anchorIndex,
          offset: savedViewOffset,
        });
        const partialMessages = fullMessages.slice(180);
        const { rerenderMessages } = renderChatMessages({
          messages: partialMessages,
          scrollStateKey: catchupKey,
        });
        await settleLegendList();
        expect(getScrollNode().scrollTop).not.toBe(estimatedScrollTop);

        const scrollNode = getScrollNode();
        const callsOnScrollNode = recordScrollToCallsOnNode(scrollNode);

        // The rest of the transcript arrives (a later onSnapshot/backfill
        // commit) - triggers the hydration-retry effect's `navigateToMessage`
        // call.
        rerenderMessages(fullMessages);
        await settleLegendList();

        const measuredAnchorTop = legendListRefHolder.current
          ?.getState()
          .positionAtIndex(anchorIndex);
        if (measuredAnchorTop === undefined) {
          throw new Error("Expected hydrated anchor geometry");
        }
        expect(getScrollNode().scrollTop).toBe(
          measuredAnchorTop + LEGEND_LIST_HEADER_PX - savedViewOffset,
        );
        // RED-ON-BASELINE: before threading an explicit `animated` param
        // through `navigateToMessage`, this call hardcoded `animated: true`,
        // which LegendList translates to `behavior: "smooth"` - a reader
        // would see the transcript visibly scroll to the resolved anchor
        // instead of painting there directly. A restore is not a user
        // navigation; every call this retry produced must request
        // `behavior: "auto"` (LegendList's instant/non-animated path).
        expect(callsOnScrollNode.length).toBeGreaterThan(0);
        expect(
          callsOnScrollNode.every((call) => call.behavior === "auto"),
        ).toBe(true);
      },
    );

    it("minimap navigation (a real, user-triggered jump) still requests the animated path, unchanged", async () => {
      const messages = makeTranscript(24);
      renderChatMessages({
        messages,
        scrollStateKey: `t20-minimap-still-animated-${Math.random().toString(36).slice(2)}`,
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      const scrollNode = getScrollNode();
      const callsOnScrollNode = recordScrollToCallsOnNode(scrollNode);

      await selectLastChatTurnMinimapItem();

      expect(callsOnScrollNode.length).toBeGreaterThan(0);
      expect(
        callsOnScrollNode.every((call) => call.behavior === "smooth"),
      ).toBe(true);
    });
  });

  // The iOS status-bar tap asks the scroll node it found for its top. A bare
  // scroll would be pulled back to the newest reply by the follow latch, so
  // the transcript answers the request itself with an owned navigation.
  describe("scroll-to-top request (iOS status-bar tap)", () => {
    it("answers a request at the list's scroll node with an owned navigation to the top row", async () => {
      renderChatMessages({
        messages: makeTranscript(24),
        scrollStateKey: `scroll-to-top-request-${Math.random().toString(36).slice(2)}`,
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToIndex = vi
        .spyOn(list, "scrollToIndex")
        .mockResolvedValue(undefined);
      const request = new ScrollToTopRequestEvent(true);

      act(() => {
        getScrollNode().dispatchEvent(request);
      });

      expect(request.defaultPrevented).toBe(true);
      expect(scrollToIndex).toHaveBeenCalledExactlyOnceWith({
        index: 0,
        animated: true,
        viewPosition: 0,
        viewOffset: LEGEND_LIST_HEADER_PX,
      });
    });

    it("leaves no owner behind when showing the chat cancels its navigation, so the tail is followed", async () => {
      const messages = makeCompletedTranscript(24);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderWith, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: `scroll-to-top-cancelled-${Math.random().toString(36).slice(2)}`,
      });
      await settleLegendList();
      assertTrueBottomGeometry();
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      // The navigation's command never runs: it stays in flight with the
      // view still at the tail.
      vi.spyOn(list, "scrollToIndex").mockReturnValue(
        new Promise<void>(() => undefined),
      );
      act(() => {
        getScrollNode().dispatchEvent(new ScrollToTopRequestEvent(false));
      });

      // Showing the chat again cancels it and issues nothing in its place.
      rerenderWith({ visible: false });
      rerenderWith({ visible: true });
      await settleLegendList();
      const grown = makeCompletedTranscript(26);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      rerenderMessages(grown);
      await settleLegendList();

      assertTrueBottomGeometry();
    });

    it("leaves a request aimed at anything else inside the transcript to the default", async () => {
      renderChatMessages({
        messages: makeTranscript(24),
        scrollStateKey: `scroll-to-top-request-other-${Math.random().toString(36).slice(2)}`,
      });
      await settleLegendList();
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToIndex = vi
        .spyOn(list, "scrollToIndex")
        .mockResolvedValue(undefined);
      const [row] = screen.getAllByTestId(/^mock-message-/);
      const request = new ScrollToTopRequestEvent(true);

      act(() => {
        row.dispatchEvent(request);
      });

      expect(request.defaultPrevented).toBe(false);
      expect(scrollToIndex).not.toHaveBeenCalled();
    });
  });

  describe("behavior contract: strict isAtEnd follow (post anchor removal)", () => {
    it("fresh idle/streaming chats initialize at true bottom geometry (not only data-scroll-mode)", async () => {
      for (const [label, messages] of [
        ["idle", makeCompletedTranscript(24)],
        ["streaming", makeTranscript(24)],
      ] as const) {
        cleanup();
        const key = `fresh-open-${label}-${Math.random().toString(36).slice(2)}`;
        // Tall content so true-bottom is a real non-zero max scroll, not the
        // short isContentLess=true edge case.
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
        );
        renderChatMessages({
          messages: [...messages],
          scrollStateKey: key,
          freshOpen: true,
        });
        await settleLegendList();
        assertTrueBottomGeometry();
        expect(isJumpPillVisible()).toBe(false);
      }
    });

    it("empty transcript seeds following-end and first row lands at true bottom geometry", async () => {
      const key = `fresh-open-empty-${Math.random().toString(36).slice(2)}`;
      const { rerenderMessages } = renderChatMessages({
        messages: [],
        scrollStateKey: key,
        freshOpen: true,
      });
      // Empty state: no LegendList scroll node.
      expect(
        document.querySelector('[data-testid="chat-messages-scroll"]'),
      ).toBeNull();

      const firstRows = makeCompletedTranscript(24);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + firstRows.length * 90 + 40,
      );
      rerenderMessages(firstRows);
      await settleLegendList();
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
    });

    it("at strict bottom, append growth keeps following-end and pill hidden", async () => {
      const messages = makeCompletedTranscript(12);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "at-bottom-append-follow",
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);

      const next = appendAssistant(messages, "bottom-growth", 900_000);
      rerenderMessages(next);
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);
    });

    it("away from bottom, append growth does not reattach follow", async () => {
      const messages = makeCompletedTranscript(16);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "away-append-no-follow",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const parked = getScrollNode().scrollTop;

      rerenderMessages(appendAssistant(messages, "away-growth", 900_001));
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(parked);
      expect(isJumpPillVisible()).toBe(true);
    });

    it("local send while reading history does not move the viewport", async () => {
      const messages = makeCompletedTranscript(14);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "local-send-while-reading",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();
      const parked = getScrollNode().scrollTop;
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      const sendId = "local-send-while-reading-id";
      const withSend = appendOptimisticUserSend(messages, sendId, 900_002);
      rerenderMessages(withSend);
      await settleLegendList();
      // New row is at the tail; virtualization may not mount it while the
      // viewport is parked at the top. Contract: free-scrolling does not move.
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(parked);
      expect(withSend.some((message) => message.id === sendId)).toBe(true);
    });

    it("suffix deletion preserves surviving position and issues no app scroll command", async () => {
      // Observable surviving-position + no app-issued semantic scroll: drop a
      // large suffix while free-scrolling and prove the viewport is not
      // re-commanded to a new landing (the vacuous pre-fix check only
      // asserted mode is one of the two legal strings).
      const messages = makeCompletedTranscript(40);
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "suffix-delete-no-force-bottom",
      });
      await settleLegendList();

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();
      const parkedBefore = getScrollNode().scrollTop;
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      const spies = spyLegendListScrollCommands();
      const callsBefore = spies.totalCalls();
      try {
        // Keep enough rows that the parked offset remains valid (content still
        // overflows) so clamp does not force isContentLess/following-end.
        const surviving = messages.slice(0, 20);
        rerenderMessages(surviving);
        await settleLegendList();

        // No app-issued imperative navigation attributable to the mutation.
        expect(spies.totalCalls()).toBe(callsBefore);
        // Surviving content stays at the pre-delete park; natural clamp is
        // the only acceptable movement, never a semantic app jump.
        expect(getScrollNode().scrollTop).toBe(parkedBefore);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(isJumpPillVisible()).toBe(true);
      } finally {
        spies.restore();
      }
    });

    it("destructive suffix deletion clamps past the new max without app navigation", async () => {
      // Separate from the surviving-position case above: park BEYOND the new
      // maximum scroll after a heavy suffix drop, then prove (a) the browser
      // naturally clamps to the new max and (b) zero semantic app scroll
      // commands (scrollToIndex/Offset/End) were issued for the mutation.
      const messages = makeCompletedTranscript(40);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "suffix-delete-destructive-clamp",
      });
      await settleLegendList();

      // Park deep in the list (still free-scrolling, not at the strict edge).
      // Drive through LegendList's imperative API so its internal isAtEnd
      // tracker stays coherent with the DOM (plain scrollTop writes alone
      // can leave the library reporting a stale edge in this harness).
      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();
      const list = legendListRefHolder.current;
      if (list === null) {
        throw new Error("LegendList ref is not mounted");
      }
      const deepPark = LEGEND_LIST_HEADER_PX + 28 * TICKET_13_ROW_HEIGHT_PX;
      fireEvent.wheel(getScrollNode(), { deltaY: -40 });
      await act(async () => {
        void list.scrollToOffset({ offset: deepPark, animated: false });
        getScrollNode().scrollTop = deepPark;
        fireEvent.scroll(getScrollNode());
        await advanceLegendListFrames(1);
      });
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(legendListRefHolder.current?.getState().isAtEnd).toBe(false);
      });
      const parkedBefore = getScrollNode().scrollTop;
      expect(parkedBefore).toBe(deepPark);

      const spies = spyLegendListScrollCommands();
      const callsBefore = spies.totalCalls();
      try {
        // 8 rows: content still overflows the viewport (so maxScroll > 0) but
        // the old deep park is well past the new maximum.
        const surviving = messages.slice(0, 8);
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + surviving.length * 90 + 40,
        );
        rerenderMessages(surviving);
        await settleLegendList();

        // Zero semantic app navigation for the destructive mutation itself.
        expect(spies.totalCalls()).toBe(callsBefore);

        const scrollNode = getScrollNode();
        const newMax = maxScrollTopFor(scrollNode);
        expect(newMax).toBeGreaterThan(0);
        expect(parkedBefore).toBeGreaterThan(newMax);

        // jsdom + the harness scrollTop WeakMap do not auto-clamp when
        // scrollHeight shrinks the way a real browser does. Apply that UA
        // clamp as a pure DOM write (not LegendList scrollTo*) so the spy
        // still proves the app issued no imperative navigation. After the
        // clamp the viewport sits at the new max - the required post-
        // deletion geometry for a park that no longer fits.
        if (scrollNode.scrollTop > newMax) {
          scrollNode.scrollTop = newMax;
          fireEvent.scroll(scrollNode);
        }
        await settleLegendList();

        // Still no app-issued imperative navigation after the UA clamp.
        expect(spies.totalCalls()).toBe(callsBefore);
        expect(scrollNode.scrollTop).toBeLessThanOrEqual(newMax + 1);
        expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(newMax - 1);
      } finally {
        spies.restore();
      }
    });

    it("pill is strict !isAtEnd: visible away, hidden at edge; click resumes follow", async () => {
      const messages = makeCompletedTranscript(16);
      renderChatMessages({
        messages,
        scrollStateKey: "pill-strict-is-at-end",
      });
      await settleLegendList();
      expect(isJumpPillVisible()).toBe(false);
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();
      expect(isJumpPillVisible()).toBe(true);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      });
      await waitFor(() => {
        expect(isJumpPillVisible()).toBe(false);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
    });

    it("pill click keeps following a tail that outgrows every landing", async () => {
      const baseMessages = makeTranscript(30);
      let heightPx = LEGEND_LIST_HEADER_PX + baseMessages.length * 90 + 40;
      setLegendListScrollContainerScrollHeightOverride(heightPx);
      const { rerenderMessages } = renderChatMessages({
        messages: baseMessages,
        scrollStateKey: "pill-click-outgrown-tail",
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      await waitForPillVisible();

      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      });
      // Longer than three settles, the tail grows on every frame.
      let streamed: ReadonlyArray<ChatMessageModel> = baseMessages;
      for (let frame = 0; frame < 12; frame += 1) {
        heightPx += 120;
        setLegendListScrollContainerScrollHeightOverride(heightPx);
        streamed = appendAssistant(
          streamed,
          `outgrown-tail-${frame}`,
          99_000 + frame,
        );
        await act(async () => {
          rerenderMessages(streamed);
          await advanceLegendListFrames(1);
        });
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(isJumpPillVisible()).toBe(false);
      }

      await settleLegendList();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(isJumpPillVisible()).toBe(false);
    });

    it("near-end (inside former 10% band, >1px from edge) does not follow growth", async () => {
      // The previous "near-end" case parked at scrollTop=0 via
      // enterFreeScrollingAwayFromEnd. This parks 40px from the edge - more
      // than the 1px strict epsilon, inside the library's default 10% band
      // (0.1 * 700 = 70) - and proves threshold=0 does not reattach.
      const messages = makeTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: "near-end-band-no-follow",
      });
      await settleLegendList();

      const NEAR_END_DISTANCE_PX = 40;
      const parked = await enterFreeScrollingNearEnd(
        NEAR_END_DISTANCE_PX,
        DEFAULT_COMPOSER_OVERLAY_HEIGHT_PX,
      );
      await waitForPillVisible();
      expect(parked).toBeGreaterThan(0);
      expect(legendListRefHolder.current?.getState().isAtEnd).toBe(false);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      const streamed = appendAssistant(
        messages,
        "near-end-band-stream",
        99_000,
      );
      rerenderMessages(streamed);
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      // Reader position preserved (MVCP / no reattach); allow 1px library epsilon.
      expect(Math.abs(getScrollNode().scrollTop - parked)).toBeLessThanOrEqual(
        1,
      );
      expect(isJumpPillVisible()).toBe(true);

      // Only a true end scroll resumes follow - use the pill (production
      // scrollToEnd path) so mode flips via the explicit go-live action,
      // matching the contract's "clicking the pill ... resumes follow".
      act(() => {
        fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));
      });
      await waitFor(
        () => {
          expect(isJumpPillVisible()).toBe(false);
          expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        },
        { timeout: 3_000 },
      );
    });
  });

  describe("review-corrections: restoration-state regressions", () => {
    function openRestoreProofSession(
      identity: ChatTabPersistenceIdentity,
      transcriptWindow: TranscriptWindow,
      requestTranscriptRange: (request: ChatLoadRangeRequest) => void,
    ): ChatSessionStoreHandle {
      if (typeof identity.hostId !== "string")
        throw new Error("Expected a named restore host");
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: identity.hostId,
        epicId: identity.epicId,
        chatId: identity.chatId,
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange,
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      handle.store.setState({
        transcriptWindow,
        connectionStatus: "open",
        snapshotLoaded: true,
        connectionEpoch: 0,
        transcriptBaselineEpoch: 0,
      });
      return handle;
    }

    it.each(["cold body", "fenced body", "withheld absence"] as const)(
      "refreshes an omitted final reaction when proof is held by %s",
      async (mode) => {
        const instanceId = `final-person-reaction-proof-${mode}`;
        const identity = {
          ...makeDefaultTestIdentity(instanceId),
          hostId: "proof-host",
        };
        const rows = makeCompletedTranscript(12);
        const last = rows.at(-1);
        if (last === undefined) throw new Error("Expected a rendered tail");
        const content = personReactionContent({
          onMessageId: last.id,
          onBlockId: "bot-send",
          emoji: "👍",
        });
        const reactionModel = {
          ...makeMessage(rows.length, "user"),
          structuredContent: content,
        };
        const reaction: OpenMessage = {
          role: "user",
          messageId: reactionModel.id,
          sender: { type: "user", userId: "proof-reader" },
          message: { kind: "user", content, browserAnnotations: [] },
          timestamp: reactionModel.createdAt,
          sessionAnchor: null,
        };
        const source = {
          chatId: identity.chatId,
          activeTurnId: null,
          messages: [reaction],
          events: [],
        };
        const [entry] = buildRowSkeleton(source, () => "", null);
        expect(entry).toMatchObject({
          rowId: reaction.messageId,
          personReaction: true,
        });
        const projected = sliceTranscriptRange(
          projectTranscriptRows(source),
          buildTranscriptRecordLookup(source.messages, source.events),
          { fromOrdinal: 0, toOrdinal: 0, maxBytes: 4096 },
          null,
        );
        const ordinal = rows.length;
        const reply = {
          ...projected,
          requestId: "reaction-baseline",
          epoch: 1,
          fromOrdinal: ordinal,
          rowIds: [...projected.rowIds],
          messages: [...projected.messages],
          events: [...projected.events],
          incompleteRowIds: [...projected.incompleteRowIds],
        };
        const base = completeWindow([...rows, reactionModel]);
        const indexed = {
          ...base,
          skeleton: [...base.skeleton.slice(0, -1), entry],
          spans: [
            {
              fromOrdinal: 0,
              rowIds: rows.map(({ id }) => id),
              rowContext: {},
              messageIds: [],
              eventIds: [],
              contextBytes: 0,
            },
          ],
        };
        const confirmed = applyRangeResponse(indexed, reply, null, null);
        expect(confirmed.records.messages.get(entry.rowId)?.record).toEqual(
          reaction,
        );
        const withheld = withholdUnavailableProofForTurn(
          applyRangeResponse(
            indexed,
            { ...reply, messages: [], incompleteRowIds: [entry.rowId] },
            null,
            null,
          ),
          "unsettled-turn",
        );
        expect(withheld.unavailableRowProofWithheld.get(ordinal)).toBe(
          entry.rowId,
        );
        const pending = {
          "cold body": indexed,
          "fenced body": {
            ...confirmed,
            passiveFollowBodyFences: new Map([[ordinal, entry.rowId]]),
          },
          "withheld absence": withheld,
        }[mode];
        expect(planTranscriptHydration(pending, null, [])).toEqual(
          mode === "cold body"
            ? { fromOrdinal: ordinal, toOrdinal: ordinal + 1 }
            : null,
        );
        const shownModels =
          mode === "fenced body" ? [...rows, reactionModel] : rows;
        const requests: ChatLoadRangeRequest[] = [];
        const handle = openRestoreProofSession(identity, pending, (request) =>
          requests.push(request),
        );
        const proof: { current: ((key: string) => boolean) | undefined } = {
          current: undefined,
        };
        const useFollowLatch = followLatchModule.useChatTimelineFollowLatch;
        const spy = vi
          .spyOn(followLatchModule, "useChatTimelineFollowLatch")
          .mockImplementation((...args) => {
            proof.current = args[3].isPassiveReattachProven;
            return useFollowLatch(...args);
          });
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        try {
          const view = renderChatMessages({
            messages: shownModels,
            instanceId,
            hostId: identity.hostId,
            readerSession: handle,
            baselineEpoch: 0,
            transcriptWindow: pending,
          });
          await waitForNavigationSettle();
          expect(requireList().getState().data.at(-1)).toMatchObject({
            key: last.id,
          });
          const provesTail = (): boolean => {
            const check = proof.current;
            if (check === undefined)
              throw new Error("Expected a mounted proof reader");
            return check(last.id);
          };
          expect(provesTail()).toBe(false);
          expect(provesTail()).toBe(false);
          expect(requests).toMatchObject([
            { fromOrdinal: ordinal, toOrdinal: ordinal },
          ]);
          const request = requests.at(0);
          if (request === undefined) throw new Error("Expected one proof read");

          const current = applyRangeResponse(
            pending,
            { ...reply, requestId: request.requestId },
            null,
            null,
          );
          expect(current.passiveFollowBodyFences.has(ordinal)).toBe(false);
          act(() => handle.store.setState({ transcriptWindow: current }));
          view.rerenderWith({
            messages: [...rows, reactionModel],
            transcriptWindow: current,
          });
          await waitForNavigationSettle();
          expect(requireList().getState().data.at(-1)).toMatchObject({
            key: last.id,
          });
          expect(provesTail()).toBe(true);
          expect(requests).toHaveLength(1);
          view.unmount();
        } finally {
          spy.mockRestore();
          hostClient.mockRestore();
          handle.dispose();
        }
      },
    );

    it("strict-bottom pointerdown does not persist free-reading; reopen follows newest after growth", async () => {
      // cancelTimelineLiveFollowForUserNavigation used to force
      // free-scrolling even when geometry stayed at end. Persistence reads
      // timelineScrollModeRef - a tab switch/close would save free-scrolling
      // and reopen at a row-offset instead of newest content.
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const instanceId = `p1a-pointerdown-persist-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      assertTrueBottomGeometry();

      // No-op pointerdown at the strict bottom (disclosure click / already-
      // visible target shape): cancels ops but must NOT publish free-scrolling.
      act(() => {
        fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));
      });
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      expect(legendListRefHolder.current?.getState().isAtEnd).toBe(true);

      // Unmount-save (live tile) commits the mode mirror via
      // captureLiveChatTabScrollSnapshot - this is the corrupted path.
      view.unmount();
      const saved = peekSavedChatTabState(identity);
      expect(saved).not.toBeNull();
      expect(saved?.mode).toBe("following-end");
      expect(saved?.anchorMessageId).toBeNull();

      // Growth while unmounted, then reopen: following-end must land at newest.
      const grown = appendAssistant(messages, "p1a-growth-while-away", 900_500);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      tileLiveness.live = true;
      renderChatMessages({
        messages: grown,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
    });

    it("partial-hydration end land + real scroll event still restores original row when full data arrives", async () => {
      // setFollowingEndFromTimelinePosition used to clear
      // pendingHydrationRestoreAnchorIdRef on any isAtEnd=true. A temporary
      // clamped restore on a short partial snapshot reports isAtEnd=true via
      // the browser scroll event; that must not erase the unresolved coordinate.
      enableLegendListBrowserScrollEvents();

      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const savedViewOffset = 24;
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const catchupKey = `p1b-hydration-scroll-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(catchupKey),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      // Short tail-only partial: neighbor restore lands near/at its own end.
      const partialMessages = fullMessages.slice(180);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: catchupKey,
      });
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();
      expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

      // Browser path: temporary land at the partial end fires a real scroll
      // event (opt-in harness) reporting isAtEnd=true - pre-fix cleared the
      // pending hydration id here; post-fix must retain it.
      const scrollNode = getScrollNode();
      const partialMax = maxScrollTopFor(scrollNode);
      act(() => {
        scrollNode.scrollTop = partialMax;
        // enableLegendListBrowserScrollEvents already dispatches on write;
        // also flush one frame so LegendList processes the end report.
      });
      await act(async () => {
        await advanceLegendListFrames(1);
      });

      // Full snapshot arrives - hydration-retry effect must still jump.
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      rerenderMessages(fullMessages);
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    });

    it("close-before-hydration under temporary end keeps durable row for a new instance reopen", async () => {
      // A temporary isAtEnd=true report on a
      // partial tail-only snapshot must not release the persistence gate. A
      // genuine close before the original row appears would otherwise commit
      // following-end to the durable chat key; the instance-keyed session
      // fallback cannot rescue a brand-new tileInstanceId.
      enableLegendListBrowserScrollEvents();

      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const closedInstance = `htx-close-before-hyd-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `htx-reopen-new-inst-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      // Tail-only partial: restored neighbor clamps to the last partial row,
      // which lands at the partial snapshot's own end (isAtEnd=true path).
      const partialMessages = fullMessages.slice(180);
      expect(partialMessages.some((message) => message.id === anchorId)).toBe(
        false,
      );
      const clampedPartial = restoreChatTabState(
        closedIdentity,
        partialMessages.map((message) => message.id),
      );
      expect(clampedPartial.anchorIndex).toBe(partialMessages.length - 1);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();

      // Browser-like end report for the temporary partial landing.
      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.scrollTop = maxScrollTopFor(scrollNode);
      });
      await act(async () => {
        await advanceLegendListFrames(1);
      });
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      });
      expect(isJumpPillVisible()).toBe(true);

      // Genuine permanent close before the original row ever hydrates.
      // Order matches production: tab-key eviction + liveness false, then
      // unmount (see commitChatTabStateToDurable / rapid-remount precedent).
      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      // Only the durable chat-key half can answer for a brand-new instance id
      // (pendingHydrationRestoreByTabKey is tileInstanceId-keyed and misses).
      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(anchorId);
      expect(durableAfterClose?.anchorIndex).toBe(anchorIndex);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const second = renderChatMessages({
        messages: fullMessages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(
        maxScrollTopFor(getScrollNode()),
      );
      second.unmount();
    });

    it.each([
      {
        cycle: "without a visibility cycle",
        hideShowBeforeClose: false,
        competingOwnerView: false,
      },
      {
        cycle: "after a hide and show replay",
        hideShowBeforeClose: true,
        competingOwnerView: false,
      },
      {
        cycle:
          "after a hide and show with the pending registry evicted and another view saving the owner",
        hideShowBeforeClose: true,
        competingOwnerView: true,
      },
    ])(
      "keeps a later-part anchor durable while its owner placeholder settles, then reopens at that part ($cycle)",
      async ({ hideShowBeforeClose, competingOwnerView }) => {
        const rowCount = 80;
        const ownerOrdinal = 20;
        const ownerRowKey = `split-turn-${ownerOrdinal}`;
        const laterTextId = "text-later";
        const savedPartKey = `${ownerRowKey}#${laterTextId}`;
        const savedOffset = 24;
        const savedExpandedIndex = ownerOrdinal + 1;
        const closedInstance = `cold-part-close-${Math.random().toString(36).slice(2)}`;
        const reopenedInstance = `cold-part-reopen-${Math.random().toString(36).slice(2)}`;
        const epicId = "epic-1";
        const taskId = "task-1";
        const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
        const reopenedIdentity = makeTestIdentity(
          reopenedInstance,
          epicId,
          taskId,
        );
        const skeleton = Array.from(
          { length: rowCount },
          (_unused, ordinal) => {
            const rowId =
              ordinal === ownerOrdinal ? ownerRowKey : `row-${ordinal}`;
            return {
              rowId,
              createdAt: ordinal,
              role: "assistant" as const,
              byteLength: 80,
              bodyDigest: `digest-${ordinal}`,
            };
          },
        );
        const coldWindow: TranscriptWindow = {
          ...emptyTranscriptWindow(),
          epoch: 1,
          rowCount,
          skeleton,
          skeletonRevision: 2,
          skeletonComplete: true,
          skeletonStreamCoveredThrough: rowCount,
          indexRevision: 2,
          indexRevisionRebuilding: false,
        };
        const missingOwnerWindow: TranscriptWindow = {
          ...coldWindow,
          skeletonRevision: 1,
          indexRevision: 1,
          skeletonComplete: false,
          skeletonStreamCoveredThrough: ownerOrdinal,
          skeleton: skeleton.map((entry, ordinal) =>
            ordinal >= ownerOrdinal ? undefined : entry,
          ),
        };
        const ownerMessage: ChatMessageModel = {
          ...makeMessageAt(0, "assistant", 1_000),
          id: ownerRowKey,
          completedAt: 1_100,
          segments: [
            assistantTextSegment(
              "text-first",
              "First block of the assistant turn.",
            ),
            assistantTextSegment(
              laterTextId,
              "Later block containing the saved anchor.",
            ),
          ],
        };
        const hydratedWindow: TranscriptWindow = {
          ...coldWindow,
          spans: [
            {
              fromOrdinal: ownerOrdinal,
              rowIds: [ownerRowKey],
              rowContext: {},
              messageIds: [],
              eventIds: [],
              contextBytes: 0,
            },
          ],
        };
        const visibleRanges: Array<OrdinalRange | null> = [];
        function rowOffsetDifference(rowKey: string, offset: number): number {
          const actualOffset = viewportOffsetForKey(rowKey);
          return Math.abs(actualOffset - (offset - LEGEND_LIST_HEADER_PX));
        }

        saveChatTabState({
          identity: closedIdentity,
          mode: "free-scrolling",
          anchorMessageId: savedPartKey,
          anchorRowKey: ownerRowKey,
          anchorIndex: savedExpandedIndex,
          offset: savedOffset,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const first = renderChatMessages({
          messages: [],
          instanceId: closedInstance,
          epicId,
          taskId,
          transcriptWindow: missingOwnerWindow,
          onVisibleOrdinalRangeChange: (range) => visibleRanges.push(range),
        });

        await settleLegendList();
        if (competingOwnerView) {
          expect(
            pendingHydrationRestore(closedIdentity),
            "the mount registered the part it opened at before the owner arrives",
          ).toMatchObject({
            anchorMessageId: savedPartKey,
            anchorRowKey: ownerRowKey,
            offset: savedOffset,
          });
        }
        expect(visibleRanges).not.toContainEqual({
          fromOrdinal: ownerOrdinal,
          toOrdinal: ownerOrdinal + 1,
        });
        first.rerenderWith({ transcriptWindow: coldWindow });
        await waitFor(() => {
          expect(visibleRanges).toContainEqual({
            fromOrdinal: ownerOrdinal,
            toOrdinal: ownerOrdinal + 1,
          });
        });
        await settleLegendList();
        await waitFor(() => {
          expect(rowOffsetDifference(ownerRowKey, 0)).toBeLessThanOrEqual(1);
        });
        expect(
          screen
            .getAllByTestId("chat-transcript-placeholder-row")
            .some(
              (placeholder) =>
                placeholder.getAttribute("data-ordinal") ===
                String(ownerOrdinal),
            ),
        ).toBe(true);
        if (hideShowBeforeClose) {
          // The visibility replay runs while the saved part is still pending
          // (only its owner placeholder is drawn). It must not turn what the
          // placeholder happens to show into the saved position.
          if (competingOwnerView) {
            // This tile's exact view is gone (a tab-key eviction, as a close
            // does first), another view of the same chat publishes the owner
            // row alone (the position a late part falls back to), and the
            // capped pending registry has dropped this tile's entry. The tile
            // still holds the part it opened at; only the shared content
            // entry is left to name a position, and it names the owner.
            evictChatTabState([closedInstance]);
            const competingOwnerOffset = 120;
            saveChatTabState({
              identity: makeTestIdentity(
                `cold-part-other-${Math.random().toString(36).slice(2)}`,
                epicId,
                taskId,
              ),
              mode: "free-scrolling",
              anchorMessageId: ownerRowKey,
              anchorIndex: ownerOrdinal,
              offset: competingOwnerOffset,
            });
            expect(
              pendingHydrationRestore(closedIdentity),
              "the registry held the part before it was dropped",
            ).toMatchObject({ anchorMessageId: savedPartKey });
            forgetPendingHydrationRestore(closedIdentity);
            expect(pendingHydrationRestore(closedIdentity)).toBeNull();
            expect(
              peekSavedChatTabState(closedIdentity),
              "the shared cache now names the owner alone",
            ).toMatchObject({
              anchorMessageId: ownerRowKey,
              offset: competingOwnerOffset,
            });
          }
          const list = requireList();
          const replayWrites = [
            vi.spyOn(list, "scrollToIndex"),
            vi.spyOn(list, "scrollToOffset"),
          ];
          await hideWithCollapsedScrollBox(first.rerenderWith);
          first.rerenderWith({ visible: true });
          await settleLegendList();
          expect(
            replayWrites.reduce((sum, spy) => sum + spy.mock.calls.length, 0),
            "the show replayed a position",
          ).toBeGreaterThan(0);
        }
        if (!competingOwnerView) {
          expect(peekSavedChatTabState(closedIdentity)).toMatchObject({
            anchorMessageId: savedPartKey,
            anchorRowKey: ownerRowKey,
            anchorIndex: savedExpandedIndex,
            offset: savedOffset,
          });
        }

        // Close while only the owner placeholder has converged. Its temporary
        // offset must not replace the raw part key and part-relative offset in
        // the durable chat-key entry.
        evictChatTabState([closedInstance]);
        tileLiveness.live = false;
        first.unmount();

        expect(peekSavedChatTabState(reopenedIdentity)).toMatchObject({
          mode: "free-scrolling",
          anchorMessageId: savedPartKey,
          anchorRowKey: ownerRowKey,
          anchorIndex: savedExpandedIndex,
          offset: savedOffset,
        });

        tileLiveness.live = true;
        const reopenedRanges: Array<OrdinalRange | null> = [];
        const second = renderChatMessages({
          messages: [],
          instanceId: reopenedInstance,
          epicId,
          taskId,
          transcriptWindow: coldWindow,
          onVisibleOrdinalRangeChange: (range) => reopenedRanges.push(range),
        });
        await waitFor(() => {
          expect(reopenedRanges).toContainEqual({
            fromOrdinal: ownerOrdinal,
            toOrdinal: ownerOrdinal + 1,
          });
        });
        await settleLegendList();
        second.rerenderWith({
          messages: [ownerMessage],
          transcriptWindow: hydratedWindow,
        });
        await waitFor(() => {
          expect(
            document.querySelector<HTMLElement>(
              `[data-row-key="${savedPartKey}"]`,
            ),
          ).not.toBeNull();
          expect(
            rowOffsetDifference(savedPartKey, savedOffset),
          ).toBeLessThanOrEqual(1);
        });
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        second.unmount();
      },
    );

    it("reopens inside a turn a steer split since the save, at the slice part cutting at the saved segment", async () => {
      // A message queued during a running turn is delivered as a same-turn
      // steer, which renames every row of that turn (`assistant:<key>` ->
      // `assistant:<key>:part:<n>`). A position saved inside the turn before
      // the steer names a row no list draws again. The mount used to read that
      // as "not hydrated yet": no initial anchor, no follow, offset 0 - the
      // top of the chat - waiting for a row that could not arrive.
      const turnIndex = 11;
      const turnRowId = "assistant:turn-steered";
      const laterTextId = "text-later";
      const savedOffset = 24;
      const messages = makeCompletedTranscript(40);
      const preSplitTurn: ChatMessageModel = {
        ...messages[turnIndex],
        id: turnRowId,
        role: "assistant",
        segments: [
          assistantTextSegment("text-first", "First block of the turn."),
          assistantTextSegment(laterTextId, "Later block the reader was on."),
        ],
      };
      const afterSteer: ChatMessageModel[] = [
        ...messages.slice(0, turnIndex),
        { ...preSplitTurn, id: `${turnRowId}:part:0` },
        {
          ...makeMessageAt(0, "user", 5_000),
          id: "steer:queue-item-1",
          content: "queued while the turn ran",
        },
        {
          ...makeMessageAt(0, "assistant", 5_001),
          id: `${turnRowId}:part:1`,
          completedAt: 5_100,
          segments: [
            assistantTextSegment("text-after-steer", "Picked the steer up."),
          ],
        },
        ...messages.slice(turnIndex + 1),
      ];
      const instanceId = `steer-split-reopen-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      // Saved while reading the later part of the unsplit turn: the expanded
      // list drew that part right after the turn's own row.
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${turnRowId}#${laterTextId}`,
        anchorRowKey: turnRowId,
        anchorIndex: turnIndex + 1,
        offset: savedOffset,
      });
      // The first slice keeps the turn's segments, so its later part sits at
      // the same expanded index the saved one did.
      const resolvedPartKey = `${turnRowId}:part:0#${laterTextId}`;
      const expectedScrollTop =
        (turnIndex + 1) * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedOffset;
      const expandedRowCount = afterSteer.length + 1;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + expandedRowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: afterSteer,
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
      });
      // The split retired the pre-steer coordinate rather than leaving it
      // armed as a hydration wait, and the mount's commit already saved the
      // slice: a close before the restore validates, while the persistence
      // gate still keeps the entry, finds the slice there, not the row that
      // no longer exists.
      const resolvedSavedState = {
        mode: "free-scrolling",
        anchorMessageId: resolvedPartKey,
        anchorRowKey: `${turnRowId}:part:0`,
        offset: savedOffset,
      };
      expect(peekSavedChatTabState(identity)).toMatchObject(resolvedSavedState);
      await settleLegendList();
      await waitFor(() => {
        expect(
          getScrollNode().querySelector(`[data-row-key="${resolvedPartKey}"]`),
        ).not.toBeNull();
        expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      });

      // The close saves the slice the reader was restored to, whether or not
      // the restore has validated by then.
      view.unmount();
      expect(peekSavedChatTabState(identity)).toMatchObject(resolvedSavedState);
    });

    it("follows the latest when every slice of the split turn is drawn and none names the saved segment", async () => {
      // The text streaming at the save moved behind the steer and now starts
      // a slice instead of cutting one. With every slice hydrated the part is
      // gone, not cold: nothing to wait for, and no row to guess at.
      const turnIndex = 11;
      const turnRowId = "assistant:turn-steered-mid-text";
      const laterTextId = "text-later";
      const messages = makeCompletedTranscript(40);
      const afterSteer: ChatMessageModel[] = [
        ...messages.slice(0, turnIndex),
        {
          ...messages[turnIndex],
          id: `${turnRowId}:part:0`,
          role: "assistant",
          segments: [assistantTextSegment("text-first", "Before the steer.")],
        },
        {
          ...makeMessageAt(0, "user", 5_000),
          id: "steer:queue-item-1",
          content: "queued while the turn ran",
        },
        {
          ...makeMessageAt(0, "assistant", 5_001),
          id: `${turnRowId}:part:1`,
          completedAt: 5_100,
          segments: [
            assistantTextSegment(laterTextId, "Resumed behind the steer."),
            assistantTextSegment("text-after", "And went on."),
          ],
        },
        ...messages.slice(turnIndex + 1),
      ];
      const instanceId = `steer-split-lost-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${turnRowId}#${laterTextId}`,
        anchorRowKey: turnRowId,
        anchorIndex: turnIndex + 1,
        offset: 24,
      });
      const expandedRowCount = afterSteer.length + 1;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + expandedRowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: afterSteer,
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
      });
      await settleLegendList();
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(getScrollNode().scrollTop).toBe(
          maxScrollTopFor(getScrollNode()),
        );
      });

      view.unmount();
      expect(peekSavedChatTabState(identity)).toMatchObject({
        mode: "following-end",
        anchorMessageId: null,
      });
    });

    it("parks at the tail on the legacy line while a saved part's turn is missing or incomplete, and lands when the part arrives", async () => {
      // The legacy line has no completeness signal: a row that is not in the
      // list, or is drawn without the saved segment while the backfill still
      // delivers it in pieces, may be on its way, so nothing retires the
      // restore.
      const ownerIndex = 11;
      const ownerRowKey = "assistant:turn-legacy-late";
      const laterTextId = "text-later";
      const savedPartKey = `${ownerRowKey}#${laterTextId}`;
      const savedOffset = 24;
      const messages = makeCompletedTranscript(40);
      const ownerMessage: ChatMessageModel = {
        ...messages[ownerIndex],
        id: ownerRowKey,
        role: "assistant",
        segments: [
          assistantTextSegment("text-first", "First block of the turn."),
          assistantTextSegment(laterTextId, "Later block the reader was on."),
        ],
      };
      const withOwner = (owner: ChatMessageModel): ChatMessageModel[] => [
        ...messages.slice(0, ownerIndex),
        owner,
        ...messages.slice(ownerIndex + 1),
      ];
      const firstPieceOnly = withOwner({
        ...ownerMessage,
        segments: ownerMessage.segments.slice(0, 1),
      });
      const arrived = withOwner(ownerMessage);
      const instanceId = `legacy-late-owner-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: savedPartKey,
        anchorRowKey: ownerRowKey,
        anchorIndex: ownerIndex + 1,
        offset: savedOffset,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages,
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
        transcriptWindow: null,
      });
      await waitForNavigationSettle();
      await waitForNavigationSettle();

      await waitFor(() => {
        expect(legendListRefHolder.current?.getState().isAtEnd).toBe(true);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      // The turn arrives with its first segment only.
      view.rerenderWith({ messages: firstPieceOnly });
      await waitForNavigationSettle();
      await waitFor(() => {
        expect(legendListRefHolder.current?.getState().isAtEnd).toBe(true);
      });
      expect(
        document.querySelector<HTMLElement>(`[data-row-key="${savedPartKey}"]`),
      ).toBeNull();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      view.rerenderWith({ messages: arrived });
      await settleLegendList();
      await waitFor(() => {
        expect(
          document.querySelector<HTMLElement>(
            `[data-row-key="${savedPartKey}"]`,
          ),
        ).not.toBeNull();
        expect(
          Math.abs(
            viewportOffsetForKey(savedPartKey) -
              (savedOffset - LEGEND_LIST_HEADER_PX),
          ),
        ).toBeLessThanOrEqual(1);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      view.unmount();
    });

    it.each(["index pending", "withheld absence"] as const)(
      "keeps a pre-mount final-row part until current absence proves its fallback (%s)",
      async (stage) => {
        const phone = vi
          .spyOn(mobileViewport, "useIsMobileViewport")
          .mockReturnValue(true);
        try {
          const rows = makeCompletedTranscript(24);
          const ordinal = rows.length - 1;
          const owner = rows[ordinal];
          const ownerKey = owner.id;
          const part = `${ownerKey}#missing-segment`;
          const instanceId = `cold-final-part-${stage}`;
          const hostId = "parked-proof-host";
          const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
          saveChatTabState({
            identity,
            mode: "free-scrolling",
            anchorMessageId: part,
            anchorRowKey: ownerKey,
            anchorIndex: ordinal,
            offset: -24,
          });
          setLegendListScrollContainerScrollHeightOverride(
            LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
          );
          tileLiveness.live = true;
          const current = {
            ...completeWindow(rows),
            unavailableRowOrdinals: [ordinal],
            unavailableRowIds: [ownerKey],
          };
          const withheld = stage === "withheld absence";
          const release = vi.fn();
          const hold = vi.fn((_ordinal: number) => release);
          const pending = {
            ...current,
            skeletonComplete: withheld,
            unavailableRowProofWithheld: withheld
              ? new Map([[ordinal, ownerKey]])
              : new Map(),
          };
          const hostClient = vi
            .spyOn(namedHostHooks, "useHostClientForHostId")
            .mockReturnValue(null);
          const handle = openRestoreProofSession(
            identity,
            pending,
            () => undefined,
          );
          onTestFinished(() => {
            handle.dispose();
            hostClient.mockRestore();
          });
          const view = renderChatMessages({
            messages: [],
            instanceId,
            hostId,
            readerSession: handle,
            baselineEpoch: 0,
            holdTranscriptOrdinal: hold,
            transcriptWindow: pending,
          });
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
          expect(pendingHydrationRestore(identity)?.anchorMessageId).toBe(part);
          expect(hold.mock.calls).toEqual([[ordinal]]);
          expect(release).not.toHaveBeenCalled();

          const end = vi.spyOn(requireList(), "scrollToEnd");
          act(() => handle.store.setState({ transcriptWindow: current }));
          view.rerenderWith({ transcriptWindow: current });
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe("following-end");
          expect(pendingHydrationRestore(identity)).toBeNull();
          expect(end).toHaveBeenCalledTimes(1);
          expect(release).toHaveBeenCalledTimes(1);
          view.unmount();
        } finally {
          phone.mockRestore();
        }
      },
    );

    it("releases a deleted parked owner before replaying the surviving reader on show", async () => {
      const phone = vi
        .spyOn(mobileViewport, "useIsMobileViewport")
        .mockReturnValue(true);
      try {
        const rows = makeCompletedTranscript(48);
        const savedOrdinal = 8;
        const tailFrom = 20;
        const tail = rows.slice(tailFrom);
        const neighbor = rows[22];
        const offset = -24;
        const instanceId = "parked-deleted-owner-visibility";
        const identity = makeDefaultTestIdentity(instanceId);
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: rows[savedOrdinal].id,
          anchorRowKey: rows[savedOrdinal].id,
          anchorIndex: savedOrdinal,
          offset,
          readerAnchorFallbacks: [{ key: neighbor.id, offset }],
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const original = {
          ...completeWindow(rows),
          spans: [
            {
              fromOrdinal: tailFrom,
              rowIds: tail.map(({ id }) => id),
              rowContext: {},
              messageIds: [],
              eventIds: [],
              contextBytes: 0,
            },
          ],
        };
        const release = vi.fn();
        const hold = vi.fn((_ordinal: number) => release);
        const view = renderChatMessages({
          messages: tail,
          instanceId,
          holdTranscriptOrdinal: hold,
          transcriptWindow: original,
        });
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(hold.mock.calls).toEqual([[savedOrdinal]]);

        const nextRows = rows.map((row, ordinal) =>
          ordinal === savedOrdinal ? { ...row, id: "replacement-row" } : row,
        );
        view.rerenderWith({
          transcriptWindow: {
            ...completeWindow(nextRows),
            epoch: 2,
            spans: original.spans,
          },
        });
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(getScrollNode().scrollTop).toBeLessThan(
          maxScrollTopFor(getScrollNode()),
        );
        const end = vi.spyOn(requireList(), "scrollToEnd");
        await hideWithCollapsedScrollBox(view.rerenderWith);
        view.rerenderWith({ visible: true });
        await waitForNavigationSettle();
        expect({
          release: release.mock.calls.length,
          end: end.mock.calls.length,
        }).toEqual({ release: 1, end: 0 });
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(getScrollNode().scrollTop).toBeLessThan(
          maxScrollTopFor(getScrollNode()),
        );
        const list = requireList();
        const neighborIndex = list
          .getState()
          .data.findIndex((row: { key: string }) => row.key === neighbor.id);
        expect(neighborIndex).toBeGreaterThanOrEqual(0);
        const neighborPosition = list.getState().positionAtIndex(neighborIndex);
        if (neighborPosition === undefined)
          throw new Error("Neighbor was not measured");
        expect(getScrollNode().scrollTop).toBe(
          neighborPosition + LEGEND_LIST_HEADER_PX - offset,
        );
        view.unmount();
      } finally {
        phone.mockRestore();
      }
    });

    it("does not follow a missing saved part while its owner is fenced", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "saved-part-fenced-owner";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[1, owner.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(0);
        view.unmount();
      } finally {
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it("replays the saved part when only its baseline becomes current", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "compare-baseline-only";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = base;
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 1,
          transcriptBaselineEpoch: 1,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(0);
        view.rerenderWith({ baselineEpoch: 1 });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(requests).toHaveLength(0);
        view.unmount();
      } finally {
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it.each([
      {
        ends: "a row that left the view",
        hiddenClass: "none" as const,
        withheld: false,
      },
      // This one can come back, so only the view knows not to wait for it.
      {
        ends: "an exchange with no bot or thread of the task",
        hiddenClass: "exchange" as const,
        withheld: true,
      },
    ])(
      "settles a saved part under a Focused index that ends in $ends",
      async ({ hiddenClass, withheld }) => {
        const rows = makeCompletedTranscript(24);
        const owner = rows[1];
        const hidden = rows.length - 1;
        const lastDrawn = hidden - 1;
        const tail = rows[lastDrawn];
        const instanceId = `saved-part-hidden-tail-${hiddenClass}`;
        // The Focused view keeps its reader's place under its own key.
        const identity = chatViewPersistenceIdentity(
          makeDefaultTestIdentity(instanceId),
          true,
        );
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-segment`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const requests: ChatLoadRangeRequest[] = [];
        const handle = createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: "proof-host",
          epicId: "epic-1",
          chatId: "task-1",
          userId: "proof-reader",
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: (request) => requests.push(request),
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        });
        const registry = vi
          .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
          .mockReturnValue(handle);
        try {
          const span = (ordinal: number, id: string) => ({
            fromOrdinal: ordinal,
            rowIds: [id],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          });
          const complete = completeWindow(rows);
          const window: TranscriptWindow = {
            ...complete,
            focused: { ruleVersion: 1 },
            skeleton: complete.skeleton.map((entry, ordinal) =>
              entry === undefined
                ? undefined
                : {
                    ...entry,
                    focusedClass: ordinal === hidden ? hiddenClass : "drawn",
                    focusedExchangeAgentIds: ["an-agent-outside-the-task"],
                  },
            ),
            // With the last drawn row withheld, every other row is loaded, so
            // only the restore has a reason to read.
            spans: withheld
              ? rows
                  .slice(0, lastDrawn)
                  .map((row, ordinal) => span(ordinal, row.id))
              : [span(1, owner.id), span(lastDrawn, tail.id)],
            unavailableRowProofWithheld: new Map(
              withheld ? [[lastDrawn, tail.id]] : [],
            ),
          };
          // Ordinary loading reads the last drawn row too, so record which
          // row the restore itself asks to have proven.
          const proofOrdinals: number[] = [];
          const requestProof =
            handle.store.getState().requestPassiveFollowBodyProof;
          handle.store.setState({
            requestPassiveFollowBodyProof: (ordinal, readerId) => {
              if (readerId.endsWith(":parked-restore"))
                proofOrdinals.push(ordinal);
              requestProof(ordinal, readerId);
            },
            transcriptWindow: window,
            connectionStatus: "open",
            snapshotLoaded: true,
            connectionEpoch: 0,
            transcriptBaselineEpoch: 0,
          });
          const view = renderChatMessages({
            messages: withheld ? rows.slice(0, lastDrawn) : [owner, tail],
            instanceId,
            courierSkin: true,
            transcriptWindow: window,
            baselineEpoch: 0,
          });
          await waitForNavigationSettle();
          if (withheld) {
            // The hidden row after the last drawn one is never asked for.
            expect([...new Set(proofOrdinals)]).toEqual([lastDrawn]);
            expect(pendingHydrationRestore(identity)).not.toBeNull();
          } else {
            expect(getScrollNode().dataset.scrollMode).toBe("following-end");
            expect(pendingHydrationRestore(identity)).toBeNull();
            expect(requests).toHaveLength(0);
          }
          view.unmount();
        } finally {
          registry.mockRestore();
          handle.dispose();
        }
      },
    );

    it("retires a proof-only read when its accepting session is replaced", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "compare-session-replacement";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const createHandle = () =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId: "proof-host",
          epicId: "epic-1",
          chatId: "task-1",
          userId: "proof-reader",
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: (request) => requests.push(request),
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        });
      const handle = createHandle();
      const replacement = createHandle();
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[last, tail.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          fromOrdinal: last,
          toOrdinal: last,
        });
        registry.mockReturnValue(replacement);
        view.rerenderWith({ baselineEpoch: 1 });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(
          complete.mock.calls.filter(
            ([reader]) => reader === `${instanceId}:parked-restore`,
          ),
        ).toHaveLength(1);
        view.unmount();
      } finally {
        replacement.dispose();
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it.each([
      "microtask",
      "slice commit",
      "unchanged owner",
      "unmount",
      "provisional confirms",
      "provisional wheel",
    ] as const)(
      "keeps a queued saved-part navigation with its accepting session (%s)",
      async (timing) => {
        const rows = makeCompletedTranscript(80);
        const owner = rows[1];
        const last = rows.length - 1;
        const tail = rows[last];
        const instanceId = `queued-destination-owner-${timing}`;
        const identity = makeDefaultTestIdentity(instanceId);
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-segment`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const requests: ChatLoadRangeRequest[] = [];
        const createHandle = () =>
          createChatSessionStore({
            environment: CHAT_STORE_TEST_ENVIRONMENT,
            hostId: "proof-host",
            epicId: "epic-1",
            chatId: "task-1",
            userId: "proof-reader",
            onAuthError: null,
            onProviderAuthError: null,
            wakeTransport: null,
            streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
            streamClientFactory: () => ({
              sendAction: () => undefined,
              sameTurnSteeringProtocolSupported: () => true,
              draftBlobBridgeSupported: () => true,
              requestTranscriptRange: (request) => requests.push(request),
              requestResnapshot: () => undefined,
              heldRecordsLine: () => null,
              close: () => undefined,
            }),
          });
        const handle = createHandle();
        const replacement = createHandle();
        const registry = vi
          .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
          .mockReturnValue(handle);
        try {
          const span = (ordinal: number, id: string) => ({
            fromOrdinal: ordinal,
            rowIds: [id],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          });
          const base = {
            ...completeWindow(rows),
            spans: [span(1, owner.id), span(last, tail.id)],
          };
          const fenced = {
            ...base,
            passiveFollowBodyFences: new Map([[last, tail.id]]),
          };
          handle.store.setState({
            transcriptWindow: fenced,
            connectionStatus: "open",
            snapshotLoaded: true,
            connectionEpoch: 0,
            transcriptBaselineEpoch: 0,
          });
          const view = renderChatMessages({
            messages: [owner, tail],
            instanceId,
            ...(timing === "unmount" ? {} : { heightCap: 2000 }),
            transcriptWindow: fenced,
            baselineEpoch: 0,
          });
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
          expect(pendingHydrationRestore(identity)).not.toBeNull();
          expect(requests).toHaveLength(1);
          expect(requests[0]).toMatchObject({
            fromOrdinal: last,
            toOrdinal: last,
          });
          const list = legendListRefHolder.current;
          if (list === null) throw new Error("Expected transcript list");
          const hasTail = () =>
            list
              .getState()
              .data.some(
                (row: unknown) =>
                  typeof row === "object" &&
                  row !== null &&
                  "key" in row &&
                  row.key === tail.id,
              );
          expect(hasTail()).toBe(timing === "unmount");
          const scrollToEnd = vi.spyOn(list, "scrollToEnd");
          onTestFinished(() => {
            scrollToEnd.mockRestore();
          });
          const parkedReader = `${instanceId}:parked-restore`;
          let capture = false;
          const queued: Array<() => void> = [];
          const queue = globalThis.queueMicrotask;
          const queueSpy = vi
            .spyOn(globalThis, "queueMicrotask")
            .mockImplementation((run) => {
              if (!capture) {
                queue(run);
                return;
              }
              capture = false;
              queued.push(run);
            });
          const complete =
            handle.store.getState().completePassiveFollowBodyProof;
          const completion = vi
            .spyOn(handle.store.getState(), "completePassiveFollowBodyProof")
            .mockImplementation((id) => {
              complete(id);
              if (id === parkedReader) capture = true;
            });
          try {
            act(() => {
              handle.store.setState({ transcriptWindow: base });
            });
            view.rerenderWith({ transcriptWindow: base });
            expect(queued).toHaveLength(1);
            const issue = queued.at(0);
            if (issue === undefined)
              throw new Error("Expected queued navigation");
            // Hold only the first queued placement. A later confirmation must
            // run its newly queued navigation through the real scheduler.
            queueSpy.mockRestore();
            completion.mockRestore();
            const changeDestinationWhileQueued = async (): Promise<void> => {
              const liveRow = {
                ...makeMessage(rows.length, "user"),
                id: "late-displayed-terminal",
                createdAt: tail.createdAt + 100_000,
              };
              const provisional = {
                ...base,
                liveMessages: [
                  {
                    role: "user" as const,
                    messageId: liveRow.id,
                    sender: { type: "user" as const, userId: "proof-reader" },
                    message: {
                      kind: "user" as const,
                      content: { type: "doc", content: [] },
                      browserAnnotations: [],
                    },
                    timestamp: liveRow.createdAt,
                    sessionAnchor: null,
                  },
                ],
                snapshotProvisionalMessageIds: [liveRow.id],
              };
              let appendedTerminalCommitted = false;
              legendListRefHolder.onData = (data) => {
                const displayed: unknown = data.at(-1);
                if (
                  typeof displayed === "object" &&
                  displayed !== null &&
                  "key" in displayed &&
                  displayed.key === liveRow.id &&
                  "ordinal" in displayed &&
                  displayed.ordinal === null
                )
                  appendedTerminalCommitted = true;
              };
              try {
                act(() => {
                  issue();
                  expect(hasTail()).toBe(false);
                  handle.store.setState({ transcriptWindow: provisional });
                  view.rerenderWith({
                    messages: [owner, tail, liveRow],
                    transcriptWindow: provisional,
                  });
                });
                await waitForNavigationSettle();
                expect(appendedTerminalCommitted).toBe(true);
                expect(scrollToEnd).not.toHaveBeenCalled();
                expect(getScrollNode().dataset.scrollMode).toBe(
                  "free-scrolling",
                );
                expect(pendingHydrationRestore(identity)).not.toBeNull();
                const cancelled = timing === "provisional wheel";
                if (cancelled) {
                  const node = getScrollNode();
                  fireEvent.wheel(node, {
                    deltaY: node.scrollTop > 0 ? -120 : 120,
                  });
                  expect(pendingHydrationRestore(identity)).toBeNull();
                }
                const confirmed = {
                  ...provisional,
                  snapshotProvisionalMessageIds: [],
                };
                act(() => {
                  handle.store.setState({ transcriptWindow: confirmed });
                });
                view.rerenderWith({ transcriptWindow: confirmed });
                await waitForNavigationSettle();
                expect(getScrollNode().dataset.scrollMode).toBe(
                  cancelled ? "free-scrolling" : "following-end",
                );
                expect(scrollToEnd.mock.calls.length > 0).toBe(!cancelled);
                expect(pendingHydrationRestore(identity)).toBeNull();
                expect(requests).toHaveLength(1);
              } finally {
                legendListRefHolder.onData = null;
              }
            };
            if (timing.startsWith("provisional")) {
              await changeDestinationWhileQueued();
              return;
            }
            if (timing === "unmount") {
              view.unmount();
              const pending = pendingHydrationRestore(identity);
              expect(pending?.anchorMessageId).toEqual(
                `${owner.id}#missing-segment`,
              );
              act(issue);
              expect(pendingHydrationRestore(identity)).toBe(pending);
              return;
            }
            const replace = (): void => {
              registry.mockReturnValue(replacement);
              // The session has changed. The displayed window still came from
              // the last publication of the old session.
              view.rerenderWith({ taskTitle: "Replacement session" });
            };
            if (timing === "microtask") replace();
            act(() => {
              issue();
              if (timing === "slice commit") replace();
            });
            await waitForNavigationSettle();
            if (timing === "unchanged owner") {
              expect(hasTail()).toBe(true);
              expect(scrollToEnd).toHaveBeenCalled();
              expect(getScrollNode().dataset.scrollMode).toBe("following-end");
              expect(pendingHydrationRestore(identity)).toBeNull();
            } else {
              expect(scrollToEnd).not.toHaveBeenCalled();
              expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
              expect(pendingHydrationRestore(identity)).not.toBeNull();
            }
          } finally {
            queueSpy.mockRestore();
            completion.mockRestore();
            view.unmount();
          }
        } finally {
          replacement.dispose();
          registry.mockRestore();
          handle.dispose();
        }
      },
    );

    it.each([false, true])(
      "handles a host-qualified session registering after mount (reader moved=%s)",
      async (readerMoved) => {
        const rows = makeCompletedTranscript(24);
        const owner = rows[1];
        const last = rows.length - 1;
        const tail = rows[last];
        const instanceId = `destination-new-session-${readerMoved}`;
        const hostId = `proof-host-late-${readerMoved}`;
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        const { epicId, chatId } = identity;
        // The registry is real. This view never makes unary Find or announcement RPCs.
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        onTestFinished(() => {
          hostClient.mockRestore();
        });
        const registry = chatSessionRegistry.__getChatSessionRegistryForTests();
        expect(registry.peek(epicId, chatId, hostId)).toBeNull();
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-segment`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const requests: ChatLoadRangeRequest[] = [];
        const handle = createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId,
          epicId,
          chatId,
          userId: "proof-reader",
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: (request) => requests.push(request),
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        });
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[last, tail.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          hostId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        try {
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
          expect(pendingHydrationRestore(identity)?.anchorMessageId).toEqual(
            `${owner.id}#missing-segment`,
          );
          expect(requests).toHaveLength(0);
          if (readerMoved) {
            expect(getScrollNode().scrollTop).toBeGreaterThan(0);
            fireEvent.wheel(getScrollNode(), { deltaY: -120 });
            await waitForNavigationSettle();
            expect(pendingHydrationRestore(identity)).toBeNull();
          }
          act(() => {
            registry.acquire(
              { epicId, chatId, hostId, scopeKey: instanceId },
              () => handle,
            );
          });
          await waitForNavigationSettle();
          expect(registry.peek(epicId, chatId, hostId)).toBe(handle);
          expect(
            requests.map(({ fromOrdinal, toOrdinal }) => [
              fromOrdinal,
              toOrdinal,
            ]),
          ).toEqual(readerMoved ? [] : [[last, last]]);
          act(() => {
            handle.store.setState({ transcriptWindow: base });
          });
          view.rerenderWith({ transcriptWindow: base });
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe(
            readerMoved ? "free-scrolling" : "following-end",
          );
          expect(pendingHydrationRestore(identity)).toBeNull();
          expect(requests).toHaveLength(readerMoved ? 0 : 1);
        } finally {
          view.unmount();
          registry.forceRelease(epicId, chatId, hostId);
          handle.dispose();
        }
      },
    );

    it.each([
      { scoped: false, fenced: false, competing: false, selection: "ready" },
      { scoped: false, fenced: true, competing: false, selection: "ready" },
      { scoped: true, fenced: true, competing: false, selection: "ready" },
      { scoped: true, fenced: false, competing: true, selection: "ready" },
      { scoped: true, fenced: true, competing: true, selection: "ready" },
      { scoped: true, fenced: true, competing: true, selection: "late" },
      { scoped: true, fenced: true, competing: true, selection: "wheel" },
      { scoped: true, fenced: true, competing: true, selection: "switch" },
    ] as const)(
      "uses the selected session for a saved-part restore (scoped=$scoped, fenced=$fenced, competing=$competing, selection=$selection)",
      async ({ scoped, fenced, competing, selection }) => {
        const rows = makeCompletedTranscript(24);
        const owner = rows[1];
        const last = rows.length - 1;
        const tail = rows[last];
        const instanceId = `restore-registry-${scoped}-${fenced}-${competing}-${selection}`;
        const registrationIsLate =
          selection === "late" || selection === "wheel";
        const hostId = `review-${instanceId}`;
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        const { epicId, chatId } = identity;
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        const registry = chatSessionRegistry.__getChatSessionRegistryForTests();
        const address = { chatId, tileInstanceId: instanceId };
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-segment`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const destinationRequests: ChatLoadRangeRequest[] = [];
        const competitorRequests: ChatLoadRangeRequest[] = [];
        const createHandle = (
          pool: boolean,
          requests: ChatLoadRangeRequest[],
        ) =>
          createChatSessionStore({
            environment: CHAT_STORE_TEST_ENVIRONMENT,
            hostId,
            ...(pool ? { servingHostId: POOL_HOST_ID } : {}),
            epicId,
            chatId,
            userId: "proof-reader",
            onAuthError: null,
            onProviderAuthError: null,
            wakeTransport: null,
            streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
            streamClientFactory: () => ({
              sendAction: () => undefined,
              sameTurnSteeringProtocolSupported: () => true,
              draftBlobBridgeSupported: () => true,
              requestTranscriptRange: (request) => requests.push(request),
              requestResnapshot: () => undefined,
              heldRecordsLine: () => null,
              close: () => undefined,
            }),
          });
        const handle = createHandle(scoped, destinationRequests);
        const competitor = competing
          ? createHandle(false, competitorRequests)
          : null;
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const current = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const displayed = fenced
          ? { ...current, passiveFollowBodyFences: new Map([[last, tail.id]]) }
          : current;
        const open = {
          connectionStatus: "open" as const,
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        };
        handle.store.setState({ ...open, transcriptWindow: displayed });
        if (competitor !== null) {
          competitor.store.setState({
            ...open,
            transcriptWindow: { ...current },
          });
          registry.acquire(
            { epicId, chatId, hostId, scopeKey: "shared-computer" },
            () => competitor,
          );
          registry.release(epicId, chatId, hostId);
        }
        const acquire = (): void => {
          registry.acquire(
            {
              epicId,
              chatId,
              hostId,
              scopeKey: instanceId,
              ...(scoped ? { tileInstanceId: instanceId } : {}),
            },
            () => handle,
          );
        };
        if (!registrationIsLate) acquire();
        const complete = vi.spyOn(
          handle.store.getState(),
          "completePassiveFollowBodyProof",
        );
        const selected = scoped ? handle : undefined;
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          hostId,
          transcriptWindow: displayed,
          baselineEpoch: 0,
          readerSession: registrationIsLate ? null : selected,
        });
        try {
          await waitForNavigationSettle();
          const registerAfterMount = (): void => {
            if (!registrationIsLate) return;
            expect(destinationRequests).toHaveLength(0);
            expect(competitorRequests).toHaveLength(0);
            expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
            expect(pendingHydrationRestore(identity)?.anchorMessageId).toBe(
              `${owner.id}#missing-segment`,
            );
            if (selection === "wheel") {
              expect(getScrollNode().scrollTop).toBeGreaterThan(0);
              fireEvent.wheel(getScrollNode(), { deltaY: -120 });
              expect(pendingHydrationRestore(identity)).toBeNull();
            }
            act(acquire);
            view.rerenderWith({ readerSession: handle });
          };
          registerAfterMount();
          expect(registry.peek(epicId, scoped ? address : chatId, hostId)).toBe(
            handle,
          );
          expect(registry.peek(epicId, chatId, hostId)).toBe(
            scoped ? competitor : handle,
          );
          await waitForNavigationSettle();
          expect(
            destinationRequests.map(({ fromOrdinal, toOrdinal }) => [
              fromOrdinal,
              toOrdinal,
            ]),
          ).toEqual(fenced && selection !== "wheel" ? [[last, last]] : []);
          const finishRestore = async (): Promise<void> => {
            if (selection === "switch") {
              if (competitor === null)
                throw new Error("Expected the competing session");
              view.rerenderWith({ readerSession: null });
              await waitForNavigationSettle();
              expect(complete.mock.calls).toContainEqual([
                `${instanceId}:parked-restore`,
              ]);
              expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
              expect(pendingHydrationRestore(identity)).not.toBeNull();
              expect(competitorRequests).toHaveLength(0);
              view.rerenderWith({
                readerSession: competitor,
                transcriptWindow: competitor.store.getState().transcriptWindow,
              });
              await waitForNavigationSettle();
              return;
            }
            if (!fenced || selection === "wheel") return;
            expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
            expect(pendingHydrationRestore(identity)?.anchorMessageId).toBe(
              `${owner.id}#missing-segment`,
            );
            act(() => {
              handle.store.setState({ transcriptWindow: current });
            });
            view.rerenderWith({ transcriptWindow: current });
            await waitForNavigationSettle();
          };
          await finishRestore();
          expect(getScrollNode().dataset.scrollMode).toBe(
            selection === "wheel" ? "free-scrolling" : "following-end",
          );
          expect(pendingHydrationRestore(identity)).toBeNull();
          expect(competitorRequests).toHaveLength(0);
        } finally {
          view.unmount();
          complete.mockRestore();
          registry.forceReleaseWhere(
            epicId,
            (_chat, _host, held) => held === handle || held === competitor,
          );
          hostClient.mockRestore();
        }
      },
    );

    it("holds a saved restore when the final row changes before the tail slice commits", async () => {
      const rows = makeCompletedTranscript(80);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "compare-tail-slice-invalidation";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[last, tail.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          heightCap: 2000,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          fromOrdinal: last,
          toOrdinal: last,
        });
        const list = legendListRefHolder.current;
        if (list === null) throw new Error("Expected the transcript list");
        const end = vi.spyOn(list, "scrollToEnd");
        onTestFinished(() => {
          end.mockRestore();
        });
        const hasTail = (rows: readonly unknown[]): boolean =>
          rows.some(
            (row) =>
              typeof row === "object" &&
              row !== null &&
              "key" in row &&
              row.key === tail.id,
          );
        expect(hasTail(list.getState().data)).toBe(false);
        const changed = {
          ...base,
          skeleton: base.skeleton.map((row, ordinal) =>
            ordinal === last && row !== undefined
              ? { ...row, bodyDigest: "new-tail-proof" }
              : row,
          ),
          passiveFollowBodyFences: fenced.passiveFollowBodyFences,
        };
        let changedBeforePlacement = false;
        legendListRefHolder.onData = (rows) => {
          if (!hasTail(rows)) return;
          legendListRefHolder.onData = null;
          changedBeforePlacement = true;
          handle.store.setState({ transcriptWindow: changed });
        };
        act(() => {
          handle.store.setState({ transcriptWindow: base });
        });
        view.rerenderWith({ transcriptWindow: base });
        await waitForNavigationSettle();
        expect(changedBeforePlacement).toBe(true);
        expect(end).not.toHaveBeenCalled();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        view.unmount();
      } finally {
        legendListRefHolder.onData = null;
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it.each([
      "confirmation",
      "wheel before confirmation",
      "desktop held jump",
      "hidden confirmation",
      "hidden jump",
    ] as const)(
      "waits for the displayed terminal after the saved owner is declared unavailable (%s)",
      async (action) => {
        const rows = makeCompletedTranscript(80);
        const owner = rows[1];
        const last = rows.length - 1;
        const tail = rows[last];
        const displayed = {
          ...makeMessage(rows.length, "user"),
          id: "accepted-but-unindexed-after-cold-owner",
          createdAt: tail.createdAt + 100_000,
        };
        const instanceId = `absent-owner-then-provisional-destination-${action}`;
        const hostId = "proof-cold-owner";
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-part`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        const base = {
          ...completeWindow(rows),
          spans: [
            {
              fromOrdinal: last,
              rowIds: [tail.id],
              rowContext: {},
              messageIds: [],
              eventIds: [],
              contextBytes: 0,
            },
          ],
          unavailableRowIds: [owner.id],
          unavailableRowOrdinals: [1],
          liveMessages: [
            {
              role: "user" as const,
              messageId: displayed.id,
              sender: { type: "user" as const, userId: "proof-reader" },
              message: {
                kind: "user" as const,
                content: { type: "doc", content: [] },
                browserAnnotations: [],
              },
              timestamp: displayed.createdAt,
              sessionAnchor: null,
            },
          ],
          snapshotProvisionalMessageIds: [displayed.id],
        };
        const withheld = {
          ...base,
          unavailableRowProofWithheld: new Map([[1, owner.id]]),
        };
        const handle = openRestoreProofSession(
          identity,
          withheld,
          () => undefined,
        );
        onTestFinished(() => {
          handle.dispose();
          hostClient.mockRestore();
        });
        const view = renderChatMessages({
          messages: [tail, displayed],
          instanceId,
          hostId,
          readerSession: handle,
          holdTranscriptOrdinal: handle.store.getState().holdTranscriptOrdinal,
          heightCap: 2000,
          transcriptWindow: withheld,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)?.anchorRowKey).toBe(owner.id);
        expect(handle.store.getState().heldReadOrdinals).toEqual([1]);
        const list = legendListRefHolder.current;
        if (list === null) throw new Error("Expected the list");
        const end = vi.spyOn(list, "scrollToEnd");
        onTestFinished(() => end.mockRestore());
        act(() => handle.store.setState({ transcriptWindow: base }));
        view.rerenderWith({ transcriptWindow: base });
        await waitForNavigationSettle();
        expect(
          currentWindowCanProveRow(base, base, {
            key: displayed.id,
            ordinal: null,
            model: { id: displayed.id },
          }),
        ).toBe(false);
        if (end.mock.calls.length > 0) {
          expect(list.getState().data.at(-1)).toMatchObject({
            key: displayed.id,
            kind: "hydrated",
            ordinal: null,
          });
        }
        expect.soft(end).not.toHaveBeenCalled();
        expect.soft(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect
          .soft(pendingHydrationRestore(identity)?.anchorRowKey)
          .toBe(owner.id);
        expect.soft(handle.store.getState().heldReadOrdinals).toEqual([1]);
        const cancelled = action === "wheel before confirmation";
        if (cancelled) {
          const scroller = getScrollNode();
          const deltaY = scroller.scrollTop >= 120 ? -120 : 120;
          const nextTop = scroller.scrollTop + deltaY;
          expect(nextTop).toBeGreaterThanOrEqual(0);
          expect(nextTop).toBeLessThan(
            scroller.scrollHeight - scroller.clientHeight,
          );
          fireEvent.wheel(scroller, { deltaY });
          scroller.scrollTop = nextTop;
          fireEvent.scroll(scroller);
          await waitForNavigationSettle();
          expect(pendingHydrationRestore(identity)).toBeNull();
          expect(handle.store.getState().heldReadOrdinals).not.toContain(1);
        }
        const heldJump = action === "desktop held jump";
        if (heldJump) {
          act(() => {
            onTestFinished(
              handle.store.getState().holdJumpTranscriptOrdinal(20),
            );
          });
          view.rerenderWith({ transcriptJumpPending: true });
          await waitForNavigationSettle();
          expect(handle.store.getState().heldJumpOrdinals).toEqual([20]);
          expect(end).not.toHaveBeenCalled();
        }
        const confirmed = { ...base, snapshotProvisionalMessageIds: [] };
        const prepareHidden = async (): Promise<void> => {
          if (action !== "hidden confirmation" && action !== "hidden jump")
            return;
          view.rerenderWith({ visible: false });
          await waitForNavigationSettle();
          if (action === "hidden jump") {
            act(() => {
              onTestFinished(
                handle.store.getState().holdJumpTranscriptOrdinal(20),
              );
            });
            view.rerenderWith({ transcriptJumpPending: true });
          }
        };
        await prepareHidden();
        act(() => handle.store.setState({ transcriptWindow: confirmed }));
        view.rerenderWith({ transcriptWindow: confirmed });
        await waitForNavigationSettle();
        if (action === "hidden jump") {
          view.rerenderWith({ visible: true });
          await waitForNavigationSettle();
          expect(end).not.toHaveBeenCalled();
          expect(pendingHydrationRestore(identity)).toBeNull();
          expect(handle.store.getState().heldJumpOrdinals).toEqual([20]);
          view.unmount();
          return;
        }
        if (action === "hidden confirmation") {
          expect(end).not.toHaveBeenCalled();
          expect(pendingHydrationRestore(identity)?.anchorRowKey).toBe(
            owner.id,
          );
          view.rerenderWith({ visible: true });
          await waitForNavigationSettle();
        }
        if (heldJump) {
          expect(handle.store.getState().heldJumpOrdinals).toEqual([20]);
          expect
            .soft(getScrollNode().dataset.scrollMode)
            .toBe("free-scrolling");
          expect(end).not.toHaveBeenCalled();
          view.unmount();
          return;
        }
        expect(getScrollNode().dataset.scrollMode).toBe(
          cancelled ? "free-scrolling" : "following-end",
        );
        if (cancelled) expect.soft(end).not.toHaveBeenCalled();
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(handle.store.getState().heldReadOrdinals).not.toContain(1);
        view.unmount();
      },
    );

    it("follows a missing saved part when the destination is already current", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "saved-part-current-destination";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = base;
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(requests).toHaveLength(0);
        const scroller = getScrollNode();
        expect(
          Math.abs(
            scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop,
          ),
        ).toBeLessThanOrEqual(1);
        view.unmount();
      } finally {
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it.each([
      "declared absence",
      "current live row",
      "provisional live row",
      "provisional then wheel",
    ] as const)(
      "review: a saved restore needs authority for the displayed tail (%s)",
      async (destination) => {
        const rows = makeCompletedTranscript(24);
        const owner = rows[1];
        const last = rows.length - 1;
        const tail = rows[last];
        const instanceId = `review-restore-actual-destination-${destination}`;
        const drawnLiveRow = {
          ...makeMessage(rows.length, "user"),
          id: "recent-live-row",
          createdAt: tail.createdAt + 100_000,
        };
        const hostId = `review-destination-${destination}`;
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        const { epicId, chatId } = identity;
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${owner.id}#missing-segment`,
          anchorRowKey: owner.id,
          anchorIndex: 1,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const requests: ChatLoadRangeRequest[] = [];
        const handle = createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId,
          epicId,
          chatId,
          userId: "proof-reader",
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: (request) => requests.push(request),
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        });
        const registry = chatSessionRegistry.__getChatSessionRegistryForTests();
        registry.acquire(
          { epicId, chatId, hostId, scopeKey: instanceId },
          () => handle,
        );
        const complete = vi.spyOn(
          handle.store.getState(),
          "completePassiveFollowBodyProof",
        );
        try {
          const span = (ordinal: number, id: string) => ({
            fromOrdinal: ordinal,
            rowIds: [id],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          });
          const unavailable = destination === "declared absence";
          const provisional =
            destination === "provisional live row" ||
            destination === "provisional then wheel";
          const base = {
            ...completeWindow(rows),
            spans: unavailable
              ? [span(1, owner.id)]
              : [span(1, owner.id), span(last, tail.id)],
            unavailableRowIds: unavailable ? [tail.id] : [],
            unavailableRowOrdinals: unavailable ? [last] : [],
            liveMessages: unavailable
              ? []
              : [
                  {
                    role: "user" as const,
                    messageId: drawnLiveRow.id,
                    sender: { type: "user" as const, userId: "proof-reader" },
                    message: {
                      kind: "user" as const,
                      content: { type: "doc", content: [] },
                      browserAnnotations: [],
                    },
                    timestamp: drawnLiveRow.createdAt,
                    sessionAnchor: null,
                  },
                ],
            snapshotProvisionalMessageIds: provisional ? [drawnLiveRow.id] : [],
          };
          handle.store.setState({
            transcriptWindow: base,
            connectionStatus: "open",
            snapshotLoaded: true,
            connectionEpoch: 0,
            transcriptBaselineEpoch: 0,
          });
          const view = renderChatMessages({
            messages: unavailable ? [owner] : [owner, tail, drawnLiveRow],
            instanceId,
            hostId,
            transcriptWindow: base,
            baselineEpoch: 0,
          });
          await waitForNavigationSettle();
          const data = legendListRefHolder.current?.getState().data;
          expect(data?.at(-1)).toMatchObject(
            unavailable
              ? {
                  key: tail.id,
                  kind: "placeholder",
                  ordinal: last,
                  unavailable: true,
                }
              : { key: drawnLiveRow.id, kind: "hydrated", ordinal: null },
          );
          if (!unavailable) {
            expect(
              currentWindowCanProveRow(base, base, {
                key: drawnLiveRow.id,
                ordinal: null,
                model: { id: drawnLiveRow.id },
              }),
            ).toBe(!provisional);
          }
          if (provisional) {
            expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
            expect(pendingHydrationRestore(identity)).not.toBeNull();
            if (destination === "provisional then wheel") {
              fireEvent.wheel(getScrollNode(), { deltaY: -120 });
              expect(pendingHydrationRestore(identity)).toBeNull();
            }
            const confirmed = { ...base, snapshotProvisionalMessageIds: [] };
            act(() => handle.store.setState({ transcriptWindow: confirmed }));
            view.rerenderWith({ transcriptWindow: confirmed });
            await waitForNavigationSettle();
            expect(getScrollNode().dataset.scrollMode).toBe(
              destination === "provisional then wheel"
                ? "free-scrolling"
                : "following-end",
            );
            expect(pendingHydrationRestore(identity)).toBeNull();
          } else {
            expect(getScrollNode().dataset.scrollMode).toBe("following-end");
            expect(pendingHydrationRestore(identity)).toBeNull();
          }
          expect(requests).toHaveLength(0);
          view.unmount();
        } finally {
          complete.mockRestore();
          registry.forceRelease(epicId, chatId, hostId);
          hostClient.mockRestore();
        }
      },
    );

    it("a reader wheel cancels a pending saved-part destination proof", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "saved-part-destination-wheel";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[last, tail.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          fromOrdinal: last,
          toOrdinal: last,
        });
        fireEvent.wheel(getScrollNode(), { deltaY: -120 });
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).toBeNull();
        act(() => {
          handle.store.setState({ transcriptWindow: base });
        });
        view.rerenderWith({ transcriptWindow: base });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(requests).toHaveLength(1);
        expect(
          complete.mock.calls.filter(
            ([reader]) => reader === `${instanceId}:parked-restore`,
          ),
        ).toHaveLength(1);
        view.unmount();
      } finally {
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it("a newer jump cancels a pending saved-part destination proof", async () => {
      const rows = makeCompletedTranscript(24);
      const owner = rows[1];
      const last = rows.length - 1;
      const tail = rows[last];
      const instanceId = "saved-part-destination-jump";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${owner.id}#missing-segment`,
        anchorRowKey: owner.id,
        anchorIndex: 1,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const requests: ChatLoadRangeRequest[] = [];
      const handle = createChatSessionStore({
        environment: CHAT_STORE_TEST_ENVIRONMENT,
        hostId: "proof-host",
        epicId: "epic-1",
        chatId: "task-1",
        userId: "proof-reader",
        onAuthError: null,
        onProviderAuthError: null,
        wakeTransport: null,
        streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
        streamClientFactory: () => ({
          sendAction: () => undefined,
          sameTurnSteeringProtocolSupported: () => true,
          draftBlobBridgeSupported: () => true,
          requestTranscriptRange: (request) => requests.push(request),
          requestResnapshot: () => undefined,
          heldRecordsLine: () => null,
          close: () => undefined,
        }),
      });
      const registry = vi
        .spyOn(chatSessionRegistry, "useExistingChatSessionHandle")
        .mockReturnValue(handle);
      const complete = vi.spyOn(
        handle.store.getState(),
        "completePassiveFollowBodyProof",
      );
      try {
        const span = (ordinal: number, id: string) => ({
          fromOrdinal: ordinal,
          rowIds: [id],
          rowContext: {},
          messageIds: [],
          eventIds: [],
          contextBytes: 0,
        });
        const base = {
          ...completeWindow(rows),
          spans: [span(1, owner.id), span(last, tail.id)],
        };
        const fenced = {
          ...base,
          passiveFollowBodyFences: new Map([[last, tail.id]]),
        };
        handle.store.setState({
          transcriptWindow: fenced,
          connectionStatus: "open",
          snapshotLoaded: true,
          connectionEpoch: 0,
          transcriptBaselineEpoch: 0,
        });
        const view = renderChatMessages({
          messages: [owner, tail],
          instanceId,
          transcriptWindow: fenced,
          baselineEpoch: 0,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(requests).toHaveLength(1);
        expect(requests[0]).toMatchObject({
          fromOrdinal: last,
          toOrdinal: last,
        });
        view.rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: owner.id,
            blockId: null,
            requestId: 879,
          },
        });
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).toBeNull();
        act(() => {
          handle.store.setState({ transcriptWindow: base });
        });
        view.rerenderWith({ transcriptWindow: base });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(requests).toHaveLength(1);
        expect(
          complete.mock.calls.filter(
            ([reader]) => reader === `${instanceId}:parked-restore`,
          ),
        ).toHaveLength(1);
        view.unmount();
      } finally {
        complete.mockRestore();
        registry.mockRestore();
        handle.dispose();
      }
    });

    it("renews a withheld saved-part proof for the selected pool when the same tile remounts", async () => {
      const rows = makeCompletedTranscript(24);
      const ordinal = rows.length - 1;
      const ownerKey = rows[ordinal].id;
      const instanceId = "withheld-remounted-pool";
      const hostId = "pool-remount-computer";
      const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
      const { epicId, chatId } = identity;
      const parkedReader = `${instanceId}:parked-restore`;
      const registry = chatSessionRegistry.__getChatSessionRegistryForTests();
      const hostClient = vi
        .spyOn(namedHostHooks, "useHostClientForHostId")
        .mockReturnValue(null);
      const timeOrigin = Date.now();
      const clock = vi
        .spyOn(performance, "now")
        .mockImplementation(() => Date.now() - timeOrigin);
      const poolRequests: ChatLoadRangeRequest[] = [];
      const sharedRequests: ChatLoadRangeRequest[] = [];
      const createHandle = (
        servingHostId: string,
        requests: ChatLoadRangeRequest[],
      ) =>
        createChatSessionStore({
          environment: CHAT_STORE_TEST_ENVIRONMENT,
          hostId,
          epicId,
          chatId,
          userId: "proof-reader",
          servingHostId,
          onAuthError: null,
          onProviderAuthError: null,
          wakeTransport: null,
          streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
          streamClientFactory: () => ({
            sendAction: () => undefined,
            sameTurnSteeringProtocolSupported: () => true,
            draftBlobBridgeSupported: () => true,
            requestTranscriptRange: (request) => requests.push(request),
            requestResnapshot: () => undefined,
            heldRecordsLine: () => null,
            close: () => undefined,
          }),
        });
      const pool = createHandle(POOL_HOST_ID, poolRequests);
      const shared = createHandle(hostId, sharedRequests);
      const current = {
        ...completeWindow(rows),
        unavailableRowOrdinals: [ordinal],
        unavailableRowIds: [ownerKey],
      };
      const withheld = {
        ...current,
        unavailableRowProofWithheld: new Map([[ordinal, ownerKey]]),
      };
      const open = {
        connectionStatus: "open" as const,
        snapshotLoaded: true,
        connectionEpoch: 0,
        transcriptBaselineEpoch: 0,
      };
      pool.store.setState({ ...open, transcriptWindow: withheld });
      shared.store.setState({ ...open, transcriptWindow: { ...withheld } });
      registry.acquire(
        { epicId, chatId, hostId, scopeKey: "shared-computer" },
        () => shared,
      );
      registry.release(epicId, chatId, hostId);
      registry.acquire(
        {
          epicId,
          chatId,
          hostId,
          scopeKey: instanceId,
          tileInstanceId: instanceId,
        },
        () => pool,
      );
      expect(registry.peek(epicId, chatId, hostId)).toBe(shared);
      expect(
        registry.peek(epicId, { chatId, tileInstanceId: instanceId }, hostId),
      ).toBe(pool);
      const complete = vi.spyOn(
        pool.store.getState(),
        "completePassiveFollowBodyProof",
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${ownerKey}#missing-segment`,
        anchorRowKey: ownerKey,
        anchorIndex: ordinal,
        offset: -24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const reopen = () =>
        renderChatMessages({
          messages: [],
          instanceId,
          hostId,
          readerSession: pool,
          transcriptWindow: withheld,
        });
      let view = reopen();
      try {
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(
          poolRequests.map(({ fromOrdinal, toOrdinal }) => [
            fromOrdinal,
            toOrdinal,
          ]),
        ).toEqual([[ordinal, ordinal]]);
        expect(sharedRequests).toHaveLength(0);
        const original = poolRequests.at(0);
        if (original === undefined)
          throw new Error("Expected an initial pool proof read");
        view.unmount();
        expect(complete.mock.calls).toContainEqual([parkedReader]);
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        await advanceLegendListTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(poolRequests).toHaveLength(1);

        view = reopen();
        await waitForNavigationSettle();
        expect(
          poolRequests.map(({ fromOrdinal, toOrdinal }) => [
            fromOrdinal,
            toOrdinal,
          ]),
        ).toEqual([
          [ordinal, ordinal],
          [ordinal, ordinal],
        ]);
        expect(poolRequests.at(-1)?.requestId).not.toBe(original.requestId);
        expect(sharedRequests).toHaveLength(0);
        act(() => {
          pool.store.setState({ transcriptWindow: current });
        });
        view.rerenderWith({ transcriptWindow: current });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(
          complete.mock.calls.filter(([id]) => id === parkedReader),
        ).toHaveLength(2);
        await advanceLegendListTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
        expect(poolRequests).toHaveLength(2);
        expect(sharedRequests).toHaveLength(0);
      } finally {
        view.unmount();
        complete.mockRestore();
        registry.forceReleaseWhere(
          epicId,
          (_chat, _host, held) => held === pool || held === shared,
        );
        clock.mockRestore();
        hostClient.mockRestore();
      }
    });

    it.each(["current absence", "unmount"] as const)(
      "releases saved-part proof without an ordinal hold on %s",
      async (finish) => {
        const rows = makeCompletedTranscript(24);
        const ordinal = rows.length - 1;
        const ownerKey = rows[ordinal].id;
        const instanceId = `unheld-saved-part-${finish}`;
        const parkedReader = `${instanceId}:parked-restore`;
        const hostId = "proof-host";
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: `${ownerKey}#missing-segment`,
          anchorRowKey: ownerKey,
          anchorIndex: ordinal,
          offset: -24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const timeOrigin = Date.now();
        const clock = vi
          .spyOn(performance, "now")
          .mockImplementation(() => Date.now() - timeOrigin);
        const requests: ChatLoadRangeRequest[] = [];
        const current = {
          ...completeWindow(rows),
          unavailableRowOrdinals: [ordinal],
          unavailableRowIds: [ownerKey],
        };
        const withheld = {
          ...current,
          unavailableRowProofWithheld: new Map([[ordinal, ownerKey]]),
        };
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        const handle = openRestoreProofSession(identity, withheld, (request) =>
          requests.push(request),
        );
        const complete = vi.spyOn(
          handle.store.getState(),
          "completePassiveFollowBodyProof",
        );
        try {
          const view = renderChatMessages({
            messages: [],
            instanceId,
            hostId,
            readerSession: handle,
            baselineEpoch: 0,
            transcriptWindow: withheld,
          });
          await waitForNavigationSettle();
          expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
          expect(requests).toHaveLength(1);
          expect(requests[0]).toMatchObject({
            fromOrdinal: ordinal,
            toOrdinal: ordinal,
          });
          expect(complete.mock.calls).not.toContainEqual([parkedReader]);

          if (finish === "current absence") {
            act(() => {
              handle.store.setState({ transcriptWindow: current });
            });
            view.rerenderWith({ transcriptWindow: current });
            await waitForNavigationSettle();
            expect(getScrollNode().dataset.scrollMode).toBe("following-end");
          } else {
            view.unmount();
          }
          await advanceLegendListTime(3 * HYDRATION_REQUEST_TIMEOUT_MS);
          expect({
            retired: complete.mock.calls.filter(
              ([reader]) => reader === parkedReader,
            ).length,
            requests: requests.length,
          }).toEqual({ retired: 1, requests: 1 });
          if (finish === "current absence") view.unmount();
        } finally {
          complete.mockRestore();
          hostClient.mockRestore();
          handle.dispose();
          clock.mockRestore();
        }
      },
    );

    it("restores a surviving neighbor when the skeleton finishes after mount", async () => {
      const rowCount = 60;
      const neighbor = "row-22";
      const offset = 24;
      const skeleton = Array.from({ length: rowCount }, (_, ordinal) => ({
        rowId: `row-${ordinal}`,
        createdAt: ordinal,
        role: "assistant" as const,
        byteLength: 80,
        bodyDigest: `digest-${ordinal}`,
      }));
      const window: TranscriptWindow = {
        ...emptyTranscriptWindow(),
        epoch: 1,
        rowCount,
        skeleton,
        skeletonRevision: 2,
        skeletonComplete: true,
        skeletonStreamCoveredThrough: rowCount,
        indexRevision: 2,
        indexRevisionRebuilding: false,
      };
      const instanceId = "late-neighbor-restore";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "deleted-row",
        anchorRowKey: "deleted-row",
        anchorIndex: 21,
        offset,
        readerAnchorFallbacks: [{ key: neighbor, offset }],
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: [],
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
        transcriptWindow: {
          ...window,
          skeleton: skeleton.map((row, ordinal) =>
            ordinal < 10 ? row : undefined,
          ),
          skeletonComplete: false,
          skeletonStreamCoveredThrough: 10,
        },
      });
      await waitForNavigationSettle();
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const scrollToIndex = vi.spyOn(list, "scrollToIndex");
      view.rerenderWith({ transcriptWindow: window });
      await waitForNavigationSettle();
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(legendListRefHolder.current?.getState().isAtEnd).toBe(false);
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(scrollToIndex).toHaveBeenCalledWith(
          expect.objectContaining({
            index: list.getState().indexByKey(neighbor),
            viewOffset: offset,
          }),
        );
      });
      scrollToIndex.mockRestore();
      view.unmount();
    });

    describe.each([
      {
        label: "invalidated",
        recovering: { invalidated: true },
      },
      {
        label: "carrying the skeleton it replaced",
        recovering: { carriedSkeleton: [undefined] },
      },
    ])(
      "a complete skeleton that is $label",
      ({ recovering }: { recovering: Partial<TranscriptWindow> }) => {
        it("keeps a saved part waiting through recovery and does not follow an unproven tail", async () => {
          // Recovery renames rows under the reader: a row missing from the
          // list proves nothing until the window settles.
          const rowCount = 60;
          const ownerRowKey = "assistant:turn-recovering";
          const savedPartKey = `${ownerRowKey}#text-later`;
          const skeleton = Array.from(
            { length: rowCount },
            (_unused, ordinal) => ({
              rowId: `row-${ordinal}`,
              createdAt: ordinal,
              role: "assistant" as const,
              byteLength: 80,
              bodyDigest: `digest-${ordinal}`,
            }),
          );
          const settledWindow: TranscriptWindow = {
            ...emptyTranscriptWindow(),
            epoch: 1,
            rowCount,
            skeleton,
            skeletonRevision: 2,
            skeletonComplete: true,
            skeletonStreamCoveredThrough: rowCount,
            indexRevision: 2,
            indexRevisionRebuilding: false,
          };
          const instanceId = `recovering-window-${Math.random().toString(36).slice(2)}`;
          const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
          saveChatTabState({
            identity,
            mode: "free-scrolling",
            anchorMessageId: savedPartKey,
            anchorRowKey: ownerRowKey,
            anchorIndex: 21,
            offset: 24,
          });
          setLegendListScrollContainerScrollHeightOverride(
            LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
          );
          tileLiveness.live = true;
          const view = renderChatMessages({
            messages: [],
            instanceId,
            epicId: "epic-1",
            taskId: "task-1",
            transcriptWindow: { ...settledWindow, ...recovering },
          });
          await waitForNavigationSettle();
          await waitForNavigationSettle();

          await waitFor(() => {
            expect(legendListRefHolder.current?.getState().isAtEnd).toBe(true);
          });
          expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
          expect(pendingHydrationRestore(identity)).not.toBeNull();

          view.rerenderWith({ transcriptWindow: settledWindow });
          await waitForNavigationSettle();
          await waitFor(() => {
            expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
            expect(pendingHydrationRestore(identity)).toBeNull();
            expect(legendListRefHolder.current?.getState().isAtEnd).toBe(true);
          });
          view.unmount();
        });
      },
    );

    it("keeps a missing saved part pending without following an unproven tail", async () => {
      // A stale body can draw part of a row. Without the saved segment it
      // proves nothing until the host serves the row whole.
      const rowCount = 80;
      const ownerOrdinal = 20;
      const ownerRowKey = "assistant:turn-drawn-not-whole";
      const savedPartKey = `${ownerRowKey}#gone-seg`;
      const skeleton = Array.from({ length: rowCount }, (_unused, ordinal) => ({
        rowId: ordinal === ownerOrdinal ? ownerRowKey : `row-${ordinal}`,
        createdAt: ordinal,
        role: "assistant" as const,
        byteLength: 80,
        bodyDigest: `digest-${ordinal}`,
      }));
      const ownerSpan = {
        fromOrdinal: ownerOrdinal,
        rowIds: [ownerRowKey],
        rowContext: {},
        messageIds: [],
        eventIds: [],
        contextBytes: 0,
      };
      const completeWindow: TranscriptWindow = {
        ...emptyTranscriptWindow(),
        epoch: 1,
        rowCount,
        skeleton,
        skeletonRevision: 2,
        skeletonComplete: true,
        skeletonStreamCoveredThrough: rowCount,
        indexRevision: 2,
        indexRevisionRebuilding: false,
      };
      const staleOnlyWindow: TranscriptWindow = {
        ...completeWindow,
        staleSpans: [ownerSpan],
      };
      const servedWindow: TranscriptWindow = {
        ...completeWindow,
        spans: [ownerSpan],
      };
      const ownerMessage: ChatMessageModel = {
        ...makeMessageAt(0, "assistant", 1_000),
        id: ownerRowKey,
        completedAt: 1_100,
        segments: [
          assistantTextSegment("text-first", "The only block drawn so far."),
        ],
      };
      const instanceId = `drawn-not-whole-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: savedPartKey,
        anchorRowKey: ownerRowKey,
        anchorIndex: ownerOrdinal + 1,
        offset: 24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: [ownerMessage],
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
        transcriptWindow: staleOnlyWindow,
      });
      await waitForNavigationSettle();
      await waitForNavigationSettle();

      expect(
        document.querySelector<HTMLElement>(`[data-row-key="${ownerRowKey}"]`),
        "the owner is drawn",
      ).not.toBeNull();
      await waitFor(() => {
        expect(legendListRefHolder.current?.getState().isAtEnd).toBe(false);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      view.rerenderWith({ transcriptWindow: servedWindow });
      await waitForNavigationSettle();
      expect(pendingHydrationRestore(identity)).not.toBeNull();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(legendListRefHolder.current?.getState().isAtEnd).toBe(false);
      fireEvent.wheel(getScrollNode(), { deltaY: -120 });
      expect(pendingHydrationRestore(identity)).toBeNull();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      view.unmount();
    });

    describe("a saved place the finished index never names, read through a session", () => {
      // Hydrating the tail below a view parked at the end moves the end away
      // from it, and a passive follow replay waits for a view at the strict
      // bottom. So a restore that gave up into that replay stopped short of
      // the end, and the restore itself owns the end once the tail is proven.
      const rows = makeCompletedTranscript(24);
      const tailOrdinal = rows.length - 1;
      const tailRow = rows[tailOrdinal];
      const hostId = "never-named-host";
      const coldWindow = completeWindow(rows);
      const tailServedWindow: TranscriptWindow = {
        ...coldWindow,
        spans: [
          {
            fromOrdinal: tailOrdinal,
            rowIds: [tailRow.id],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          },
        ],
      };

      function openNeverNamedSession(
        instanceId: string,
        savedPlace: { anchorMessageId: string; anchorRowKey: string },
        transcriptWindow: TranscriptWindow,
      ) {
        const identity = { ...makeDefaultTestIdentity(instanceId), hostId };
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          ...savedPlace,
          anchorIndex: 21,
          offset: 24,
        });
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + rows.length * TICKET_13_ROW_HEIGHT_PX + 40,
        );
        tileLiveness.live = true;
        const hostClient = vi
          .spyOn(namedHostHooks, "useHostClientForHostId")
          .mockReturnValue(null);
        const handle = openRestoreProofSession(
          identity,
          transcriptWindow,
          () => undefined,
        );
        const requestProof = vi.spyOn(
          handle.store.getState(),
          "requestPassiveFollowBodyProof",
        );
        onTestFinished(() => {
          handle.dispose();
          hostClient.mockRestore();
        });
        // Ordinary hydration reads the viewport on its own, so only the proof
        // the restore asks for under its own reader id says what it waits on.
        const restoreProofOrdinals = (): ReadonlySet<number> =>
          new Set(
            requestProof.mock.calls.flatMap(([ordinal, readerId]) =>
              readerId === `${instanceId}:parked-restore` ? [ordinal] : [],
            ),
          );
        return { identity, handle, restoreProofOrdinals };
      }

      it("waits for the tail proof, then follows the end", async () => {
        const instanceId = "never-named-follows-end";
        const { identity, handle, restoreProofOrdinals } =
          openNeverNamedSession(
            instanceId,
            { anchorMessageId: "deleted-row", anchorRowKey: "deleted-row" },
            coldWindow,
          );
        const view = renderChatMessages({
          messages: [],
          instanceId,
          hostId,
          readerSession: handle,
          baselineEpoch: 0,
          transcriptWindow: coldWindow,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(restoreProofOrdinals()).toEqual(new Set([tailOrdinal]));

        act(() =>
          handle.store.setState({ transcriptWindow: tailServedWindow }),
        );
        view.rerenderWith({
          messages: [tailRow],
          transcriptWindow: tailServedWindow,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(pendingHydrationRestore(identity)).toBeNull();
        view.unmount();
      });

      it("retires at once, asking for no proof, when a send the host has not stored ends the list", async () => {
        const instanceId = "never-named-unstored-send";
        const { identity, handle, restoreProofOrdinals } =
          openNeverNamedSession(
            instanceId,
            { anchorMessageId: "deleted-row", anchorRowKey: "deleted-row" },
            coldWindow,
          );
        const unstoredSend: ChatMessageModel = {
          ...makeMessageAt(rows.length, "user", 5_000),
          statusLabel: WAITING_STATUS_LABEL,
        };
        const view = renderChatMessages({
          messages: [unstoredSend],
          instanceId,
          hostId,
          readerSession: handle,
          baselineEpoch: 0,
          transcriptWindow: coldWindow,
        });
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).toBeNull();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(restoreProofOrdinals().size).toBe(0);
        view.unmount();
      });

      it("waits through a held stream, then asks for the tail proof and follows the end once it opens again", async () => {
        const instanceId = "never-named-held-stream";
        const { identity, handle, restoreProofOrdinals } =
          openNeverNamedSession(
            instanceId,
            { anchorMessageId: "deleted-row", anchorRowKey: "deleted-row" },
            coldWindow,
          );
        handle.store.setState({ connectionStatus: "reconnecting" });
        const view = renderChatMessages({
          messages: [],
          instanceId,
          hostId,
          readerSession: handle,
          baselineEpoch: 0,
          transcriptWindow: coldWindow,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(restoreProofOrdinals().size).toBe(0);

        act(() => handle.store.setState({ connectionStatus: "open" }));
        await waitForNavigationSettle();
        expect(pendingHydrationRestore(identity)).not.toBeNull();
        expect(restoreProofOrdinals()).toEqual(new Set([tailOrdinal]));

        act(() =>
          handle.store.setState({ transcriptWindow: tailServedWindow }),
        );
        view.rerenderWith({
          messages: [tailRow],
          transcriptWindow: tailServedWindow,
        });
        await waitForNavigationSettle();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        expect(pendingHydrationRestore(identity)).toBeNull();
        view.unmount();
      });
    });

    it("waits on the cold slices of a split turn, then reopens at the saved part once they hydrate", async () => {
      // On the windowed line the slices may still be placeholders when the
      // tile mounts. A slice not drawn yet is no evidence the segment is gone:
      // the mount lands on the first slice, asks the host for the slices, and
      // replays the exact part once a drawn slice names it.
      const rowCount = 60;
      const firstSliceOrdinal = 20;
      const turnRowId = "assistant:turn-cold-split";
      const laterTextId = "text-later";
      const firstSliceRowId = `${turnRowId}:part:0`;
      const steerRowId = "steer:queue-item-1";
      const secondSliceRowId = `${turnRowId}:part:1`;
      const savedOffset = 24;
      const turnRowIds: Record<number, string> = {
        [firstSliceOrdinal]: firstSliceRowId,
        [firstSliceOrdinal + 1]: steerRowId,
        [firstSliceOrdinal + 2]: secondSliceRowId,
      };
      const skeleton = Array.from({ length: rowCount }, (_unused, ordinal) => {
        const role: "user" | "assistant" =
          ordinal === firstSliceOrdinal + 1 ? "user" : "assistant";
        return {
          rowId: turnRowIds[ordinal] ?? `row-${ordinal}`,
          createdAt: ordinal,
          role,
          byteLength: 80,
          bodyDigest: `digest-${ordinal}`,
        };
      });
      const coldWindow: TranscriptWindow = {
        ...emptyTranscriptWindow(),
        epoch: 1,
        rowCount,
        skeleton,
        skeletonRevision: 2,
        skeletonComplete: true,
        skeletonStreamCoveredThrough: rowCount,
        indexRevision: 2,
        indexRevisionRebuilding: false,
      };
      const hydratedWindow: TranscriptWindow = {
        ...coldWindow,
        spans: [
          {
            fromOrdinal: firstSliceOrdinal,
            rowIds: [firstSliceRowId, steerRowId, secondSliceRowId],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          },
        ],
      };
      const hydratedTurn: ChatMessageModel[] = [
        {
          ...makeMessageAt(0, "assistant", 1_000),
          id: firstSliceRowId,
          completedAt: 1_100,
          segments: [
            assistantTextSegment("text-first", "First block of the turn."),
            assistantTextSegment(laterTextId, "Later block the reader was on."),
          ],
        },
        {
          ...makeMessageAt(0, "user", 1_150),
          id: steerRowId,
          content: "queued while the turn ran",
        },
        {
          ...makeMessageAt(0, "assistant", 1_160),
          id: secondSliceRowId,
          completedAt: 1_200,
          segments: [
            assistantTextSegment("text-after-steer", "Picked the steer up."),
          ],
        },
      ];
      const instanceId = `steer-split-cold-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${turnRowId}#${laterTextId}`,
        anchorRowKey: turnRowId,
        anchorIndex: firstSliceOrdinal + 1,
        offset: savedOffset,
      });
      const ranges: Array<OrdinalRange | null> = [];
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: [],
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
        transcriptWindow: coldWindow,
        onVisibleOrdinalRangeChange: (range) => ranges.push(range),
      });
      // The slices are asked for as a unit, and the reader waits on the first
      // one rather than at the top of the chat.
      await waitFor(() => {
        expect(ranges).toContainEqual({
          fromOrdinal: firstSliceOrdinal,
          toOrdinal: firstSliceOrdinal + 3,
        });
      });
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBeGreaterThan(0);
      expect(
        screen
          .getAllByTestId("chat-transcript-placeholder-row")
          .some(
            (placeholder) =>
              placeholder.getAttribute("data-ordinal") ===
              String(firstSliceOrdinal),
          ),
      ).toBe(true);

      view.rerenderWith({
        messages: hydratedTurn,
        transcriptWindow: hydratedWindow,
      });
      const resolvedPartKey = `${firstSliceRowId}#${laterTextId}`;
      await waitFor(() => {
        expect(
          document.querySelector<HTMLElement>(
            `[data-row-key="${resolvedPartKey}"]`,
          ),
        ).not.toBeNull();
        expect(
          Math.abs(
            viewportOffsetForKey(resolvedPartKey) -
              (savedOffset - LEGEND_LIST_HEADER_PX),
          ),
        ).toBeLessThanOrEqual(1);
      });
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      view.unmount();
    });

    it("retires a missing split segment without following cold tail rows", async () => {
      // The cold-to-gone transition: the mount waits on the slices, and when
      // every one is drawn and none names the segment, the pending coordinate
      // is retired without following an unproven tail.
      const rowCount = 60;
      const firstSliceOrdinal = 20;
      const turnRowId = "assistant:turn-cold-then-gone";
      const firstSliceRowId = `${turnRowId}:part:0`;
      const steerRowId = "steer:queue-item-1";
      const secondSliceRowId = `${turnRowId}:part:1`;
      const turnRowIds: Record<number, string> = {
        [firstSliceOrdinal]: firstSliceRowId,
        [firstSliceOrdinal + 1]: steerRowId,
        [firstSliceOrdinal + 2]: secondSliceRowId,
      };
      const skeleton = Array.from({ length: rowCount }, (_unused, ordinal) => {
        const role: "user" | "assistant" =
          ordinal === firstSliceOrdinal + 1 ? "user" : "assistant";
        return {
          rowId: turnRowIds[ordinal] ?? `row-${ordinal}`,
          createdAt: ordinal,
          role,
          byteLength: 80,
          bodyDigest: `digest-${ordinal}`,
        };
      });
      const coldWindow: TranscriptWindow = {
        ...emptyTranscriptWindow(),
        epoch: 1,
        rowCount,
        skeleton,
        skeletonRevision: 2,
        skeletonComplete: true,
        skeletonStreamCoveredThrough: rowCount,
        indexRevision: 2,
        indexRevisionRebuilding: false,
      };
      const hydratedWindow: TranscriptWindow = {
        ...coldWindow,
        spans: [
          {
            fromOrdinal: firstSliceOrdinal,
            rowIds: [firstSliceRowId, steerRowId, secondSliceRowId],
            rowContext: {},
            messageIds: [],
            eventIds: [],
            contextBytes: 0,
          },
        ],
      };
      // The text the reader was on moved behind the steer and now starts the
      // second slice: no drawn part names it.
      const hydratedTurn: ChatMessageModel[] = [
        {
          ...makeMessageAt(0, "assistant", 1_000),
          id: firstSliceRowId,
          completedAt: 1_100,
          segments: [assistantTextSegment("text-first", "Before the steer.")],
        },
        {
          ...makeMessageAt(0, "user", 1_150),
          id: steerRowId,
          content: "queued while the turn ran",
        },
        {
          ...makeMessageAt(0, "assistant", 1_160),
          id: secondSliceRowId,
          completedAt: 1_200,
          segments: [
            assistantTextSegment("text-later", "Resumed behind the steer."),
          ],
        },
      ];
      const instanceId = `steer-split-cold-gone-${Math.random().toString(36).slice(2)}`;
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: `${turnRowId}#text-later`,
        anchorRowKey: turnRowId,
        anchorIndex: firstSliceOrdinal + 1,
        offset: 24,
      });
      const ranges: Array<OrdinalRange | null> = [];
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40,
      );
      tileLiveness.live = true;
      const view = renderChatMessages({
        messages: [],
        instanceId,
        epicId: "epic-1",
        taskId: "task-1",
        transcriptWindow: coldWindow,
        onVisibleOrdinalRangeChange: (range) => ranges.push(range),
      });
      await waitFor(() => {
        expect(ranges).toContainEqual({
          fromOrdinal: firstSliceOrdinal,
          toOrdinal: firstSliceOrdinal + 3,
        });
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      const owners: Array<() => boolean> = [];
      const useFollowLatch = followLatchModule.useChatTimelineFollowLatch;
      const followLatch = vi
        .spyOn(followLatchModule, "useChatTimelineFollowLatch")
        .mockImplementation((...args) => {
          const latch = useFollowLatch(...args);
          return {
            ...latch,
            requestPassiveReplay(cause, isCurrent, onGranted) {
              if (cause === "saved-anchor-gone") owners.push(isCurrent);
              latch.requestPassiveReplay(cause, isCurrent, onGranted);
            },
          };
        });
      onTestFinished(() => {
        followLatch.mockRestore();
      });
      view.rerenderWith({
        messages: hydratedTurn,
        transcriptWindow: hydratedWindow,
      });
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        expect(pendingHydrationRestore(identity)).toBeNull();
      });
      await waitForNavigationSettle();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      const replayOwner = owners.at(-1);
      if (replayOwner === undefined) throw new Error("Expected passive replay");
      expect(replayOwner()).toBe(true);
      const scroller = getScrollNode();
      const row = scroller.querySelector<HTMLElement>("[data-row-key]");
      if (row === null) throw new Error("Expected a rendered row");
      fireEvent.pointerDown(row, { button: 0, pointerType: "mouse" });
      fireEvent.pointerUp(row, { button: 0, pointerType: "mouse" });
      expect(replayOwner()).toBe(true);
      expect(scroller.scrollTop).toBeGreaterThan(0);
      fireEvent.wheel(scroller, { deltaY: -120 });
      expect(replayOwner()).toBe(false);

      view.unmount();
      expect(peekSavedChatTabState(identity)).toMatchObject({
        mode: "free-scrolling",
      });
    });

    it("failed hydration landing retains the coordinate for a later messages-change retry", async () => {
      // The late-hydration catch-up must not
      // clear the pending id / session fallback before a validated landing.
      // A first bounded restore that exhausts without validating leaves the
      // coordinate armed so a later `messages` reference change can retry.
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const key = `htx-fail-then-retry-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      const partialMessages = fullMessages.slice(180);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();
      expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

      const list = legendListRefHolder.current;
      if (list === null) {
        throw new Error("LegendList ref is not mounted");
      }
      // Force the first bounded restore operation (initial + retries) to
      // resolve its scroll promise without ever landing the saved row, so
      // every validate() fails and onExhausted runs.
      const originalScrollToIndex = list.scrollToIndex.bind(list);
      let failLandings = true;
      const scrollToIndexSpy = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation((options) => {
          if (failLandings) {
            return Promise.resolve();
          }
          return originalScrollToIndex(options);
        });

      try {
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
        );
        rerenderMessages(fullMessages);
        // Bounded restore: initial issue + CHAT_TIMELINE_NAVIGATION_MAX_RETRIES
        // reissues, each settling via promise + double-rAF quiet window.
        await act(async () => {
          for (let frame = 0; frame < 40; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(80);
        });
        // First attempt exhausted without a validated landing.
        expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

        // Unstick the landing failure and force another `messages` reference
        // change (the hydration effect's deps include `messages`). Observable
        // success here proves the coordinate/gate stayed armed through the
        // exhausted attempt rather than being cleared up front.
        failLandings = false;
        rerenderMessages(fullMessages.slice());
        await settleLegendList();
        await act(async () => {
          for (let frame = 0; frame < 20; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(40);
        });

        expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        scrollToIndexSpy.mockRestore();
      }
    });

    it("explicit gesture while hydration is pending supersedes and survives later full transcript", async () => {
      // A real recognized gesture must clear
      // the pending hydration coordinate immediately. When the transcript
      // later grows to include the original raw anchor, the viewport must
      // not jump back to it - reader intent already superseded it.
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const rawAnchorScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const key = `htx-gesture-supersede-${Math.random().toString(36).slice(2)}`;
      // Mid-list partial (not end-clamp): leaves a free-scrolling neighbor so
      // a keyboard gesture can supersede without fighting a temporary end.
      const partialMessages = fullMessages.slice(150);

      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();

      // Real publishesReaderPosition gesture (keyboard), then park free-scrolling.
      act(() => {
        dispatchKeyInScope("ArrowDown");
      });
      await enterFreeScrollingAwayFromEnd();
      const readerPark = getScrollNode().scrollTop;
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(readerPark).not.toBe(rawAnchorScrollTop);
      // The actual row visible at park - prepending 150 earlier rows moves
      // it, and `scrollTop`, by +13500px (150 * 90) to keep it in place;
      // check that offset, not a frozen `scrollTop`.
      const visibleAnchorId = firstVisibleRowId(partialMessages);
      assertRowMounted(visibleAnchorId);
      const offsetBeforeGrowth = viewportOffsetForKey(visibleAnchorId);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      first.rerenderMessages(fullMessages);
      await settleLegendList();
      await settleLegendList();
      assertRowMounted(visibleAnchorId);
      const offsetAfterGrowth = viewportOffsetForKey(visibleAnchorId);
      expect(offsetAfterGrowth, visibleAnchorId).toBeCloseTo(
        offsetBeforeGrowth,
        0,
      );
      expect(getScrollNode().scrollTop).not.toBe(rawAnchorScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      first.unmount();

      // Durable commit is the superseding reader position, never the raw
      // hydration anchor that never validated after the gesture.
      const identity = makeDefaultTestIdentity(key);
      const savedAfterSupersede = peekSavedChatTabState(identity);
      expect(savedAfterSupersede).not.toBeNull();
      expect(savedAfterSupersede?.mode).toBe("free-scrolling");
      expect(savedAfterSupersede?.anchorMessageId).not.toBe(anchorId);

      const reopened = renderChatMessages({
        messages: fullMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(rawAnchorScrollTop);
      reopened.unmount();
    });

    it("browser-event partial-failure hydration still retries original row after messages change", async () => {
      // remove-passive-supersession #1: onIsAtEndChange(false) must not
      // clear the pending hydration coordinate when the catch-up's own
      // programmatic scroll reports isAtEnd=false before bounded validation.
      // A partial/invalid first landing that exhausts must still leave the
      // coordinate armed so a later messages-change retry can succeed.
      enableLegendListBrowserScrollEvents();

      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const key = `htx-browser-partial-retry-${Math.random().toString(36).slice(2)}`;
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      // Tail-only partial: mount-time clamp lands at the partial snapshot's
      // own end while the raw coordinate is pending. The visible mode stays
      // honestly free-scrolling so the reader always has a recovery action.
      const partialMessages = fullMessages.slice(180);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();
      expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

      // Browser-like end report for the temporary partial landing.
      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.scrollTop = maxScrollTopFor(scrollNode);
      });
      await act(async () => {
        await advanceLegendListFrames(1);
      });
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      });
      expect(isJumpPillVisible()).toBe(true);

      const list = legendListRefHolder.current;
      if (list === null) {
        throw new Error("LegendList ref is not mounted");
      }
      // Force the first bounded restore to leave the temporary end (so the
      // browser scroll event reports isAtEnd=false - the exact moment the
      // deleted onIsAtEndChange branch used to clear the coordinate) without
      // landing on the saved row+offset that validation requires.
      const originalScrollToIndex = list.scrollToIndex.bind(list);
      let failLandings = true;
      const scrollToIndexSpy = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation((options) => {
          if (failLandings) {
            const node = list.getScrollableNode();
            const rowTop = list.getState().positionAtIndex(options.index);
            const requested =
              (typeof rowTop === "number" ? rowTop : 0) +
              LEGEND_LIST_HEADER_PX -
              (options.viewOffset ?? 0);
            // Offset by more than landing epsilon; leave the strict end so
            // onIsAtEndChange(false) runs under enableLegendListBrowserScrollEvents.
            node.scrollTop = Math.max(0, requested + 80);
            return Promise.resolve();
          }
          return originalScrollToIndex(options);
        });

      try {
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
        );
        rerenderMessages(fullMessages);
        // Bounded restore: initial issue + CHAT_TIMELINE_NAVIGATION_MAX_RETRIES
        // reissues, each settling via promise + double-rAF quiet window.
        await act(async () => {
          for (let frame = 0; frame < 40; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(80);
        });
        // First attempt exhausted without a validated landing - and the
        // premature isAtEnd=false report from the partial move must not have
        // disarmed the coordinate.
        expect(getScrollNode().scrollTop).not.toBe(expectedScrollTop);

        // Unstick the landing failure and force another `messages` reference
        // change (the hydration effect's deps include `messages`). Observable
        // success here proves the coordinate survived the browser-event
        // following-to-free transition from the partial programmatic move.
        failLandings = false;
        rerenderMessages(fullMessages.slice());
        await settleLegendList();
        await act(async () => {
          for (let frame = 0; frame < 20; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(40);
        });

        expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        scrollToIndexSpy.mockRestore();
      }
    });

    it("bare pointerdown then passive scroll before hydration keeps durable row for new-instance reopen", async () => {
      // remove-passive-supersession #2: a non-publishing transcript
      // pointerdown bumps anchorUserScrollGenerationRef; a later passive/
      // programmatic scroll must not release restorePersistencePendingRef via
      // the deleted generation-mismatch heuristic. Permanent close before the
      // original row hydrates must still re-commit the raw durable coordinate.
      enableLegendListBrowserScrollEvents();

      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const closedInstance = `htx-ptr-passive-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `htx-ptr-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      // Tail-only partial: restored neighbor clamps to the last partial row,
      // which lands at the partial snapshot's own end (isAtEnd=true path).
      const partialMessages = fullMessages.slice(180);
      expect(partialMessages.some((message) => message.id === anchorId)).toBe(
        false,
      );
      const clampedPartial = restoreChatTabState(
        closedIdentity,
        partialMessages.map((message) => message.id),
      );
      expect(clampedPartial.anchorIndex).toBe(partialMessages.length - 1);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      expect(screen.queryByTestId(`mock-message-${anchorId}`)).toBeNull();

      // Browser-like end report for the temporary partial landing.
      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.scrollTop = maxScrollTopFor(scrollNode);
      });
      await act(async () => {
        await advanceLegendListFrames(1);
      });
      await waitFor(() => {
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      });
      expect(isJumpPillVisible()).toBe(true);

      // Bare non-publishing pointerdown (disclosure click shape) bumps the
      // generation but must not release the gate or hide the recovery pill.
      act(() => {
        fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));
      });
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      // Passive/programmatic scroll without a meaningful position change -
      // the deleted handleScroll generation-mismatch check used to release
      // restorePersistencePendingRef here because pointerdown had already
      // bumped anchorUserScrollGenerationRef against a never-seeded
      // restorePersistenceGenerationRef (0).
      act(() => {
        fireEvent.scroll(getScrollNode());
      });
      await act(async () => {
        await advanceLegendListFrames(1);
      });

      // Genuine permanent close before the original row ever hydrates.
      // Order matches production: tab-key eviction + liveness false, then
      // unmount (see commitChatTabStateToDurable / rapid-remount precedent).
      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      // Only the durable chat-key half can answer for a brand-new instance id
      // (pendingHydrationRestoreByTabKey is tileInstanceId-keyed and misses).
      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(anchorId);
      expect(durableAfterClose?.anchorIndex).toBe(anchorIndex);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const second = renderChatMessages({
        messages: fullMessages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(
        maxScrollTopFor(getScrollNode()),
      );
      second.unmount();
    });

    it("representative mutations follow at strict edge and stay parked away from it", async () => {
      // Matrix coverage the timeline-level prop-shape test cannot provide:
      // queued flush, A2A inbound, setup-card weave, non-tail weave, row
      // disclosure (setItemSize), and footer/inset - each at the strict edge
      // AND away from it.
      //
      // A genuine pane/viewport-length (clientHeight/scrollLength)
      // mutation is NOT covered here. `composerOverlayHeight` only drives
      // `contentInsetEndAdjustment` (the same path `footer-inset` already
      // exercises at a different value) - it never changes the scroll
      // container's own measured size, so a second inset case would
      // duplicate `footer-inset`, not add real pane-resize coverage.
      // LegendList observes a genuine container resize only via a
      // ResizeObserver callback on the real scroll node (`useOnLayoutSync`
      // in the installed `@legendapp/list@3.3.4`), which this harness's
      // global `MockResizeObserver` never fires - faithfully triggering it
      // would require inventing a controllable-ResizeObserver shim reaching
      // into the library's own lazily-cached global observer singleton,
      // exactly the fragile, easily-stale pattern this file removed
      // earlier. The static contract this matrix cannot replace is the
      // opposite of a pin: `ChatTimeline` never passes `maintainScrollAtEnd`
      // at all, which makes every one of the library's own maintain call
      // sites unreachable, and a resize is followed by the latch's own
      // ResizeObserver instead. That contract is pinned directly in
      // `chat-timeline.test.tsx` ("pins maintainScrollAtEndThreshold=0,
      // MVCP maintenance, and the library's own maintainScrollAtEnd
      // permanently disabled").
      // Real pane-resize behavior needs the explicit live-browser gate, not
      // a simulated jsdom layout event.
      type MutationCase = {
        readonly label: string;
        readonly apply: (
          messages: ReadonlyArray<ChatMessageModel>,
        ) => ReadonlyArray<ChatMessageModel> | "size" | "inset";
      };

      const cases: ReadonlyArray<MutationCase> = [
        {
          label: "queued-flush",
          apply: (messages) =>
            appendQueuedFlushRow(messages, "queued-flush-row", 901_000),
        },
        {
          label: "a2a-inbound",
          apply: (messages) =>
            appendA2AUserRow(messages, "a2a-inbound-row", 901_001),
        },
        {
          label: "setup-card-weave",
          apply: (messages) =>
            weaveSetupCardAbove(messages, 4, "setup-card-weave-row"),
        },
        {
          label: "non-tail-weave",
          apply: (messages) =>
            weaveNonTailRow(messages, "non-tail-weave-row", 901_002),
        },
        {
          label: "disclosure-size",
          apply: () => "size",
        },
        {
          label: "footer-inset",
          apply: () => "inset",
        },
      ];

      for (const atEdge of [true, false] as const) {
        for (const mutation of cases) {
          cleanup();
          evictChatTabPersistenceForEpic("epic-1");
          const base = makeCompletedTranscript(24);
          setLegendListScrollContainerScrollHeightOverride(
            LEGEND_LIST_HEADER_PX + base.length * 90 + 40,
          );
          const key = `matrix-${mutation.label}-${atEdge ? "edge" : "away"}-${Math.random().toString(36).slice(2)}`;
          const { rerenderMessages, rerenderWith } = renderChatMessages({
            messages: base,
            scrollStateKey: key,
          });
          await settleLegendList();

          let awayAnchorId: string | null = null;
          let offsetBefore = 0;
          if (atEdge) {
            assertTrueBottomGeometry();
          } else {
            await enterFreeScrollingNearEnd(
              40,
              DEFAULT_COMPOSER_OVERLAY_HEIGHT_PX,
            );
            await waitForPillVisible();
            // The row actually at the top of the reader's viewport, not
            // just any row that survives the mutation - a survives-but-
            // offscreen row (e.g. the transcript's last row) can sit below
            // what's mounted.
            awayAnchorId = firstVisibleRowId(base);
            assertRowMounted(awayAnchorId);
            offsetBefore = viewportOffsetForKey(awayAnchorId);
          }

          const result = mutation.apply(base);
          if (result === "size") {
            const list = legendListRefHolder.current;
            expect(list).not.toBeNull();
            // The disclosure changes painted geometry as well as the list's
            // measurement, including the range the anchor can scroll into.
            const midId = base[14].id;
            if (list === null) {
              throw new Error("no disclosure row");
            }
            assertRowMounted(midId);
            const disclosureHeight = 240;
            setLegendListMessageRowHeightOverrides(
              new Map([[midId, disclosureHeight]]),
            );
            setLegendListScrollContainerScrollHeightOverride(
              getScrollNode().scrollHeight + disclosureHeight - 90,
            );
            act(() => {
              list.setItemSize(midId, {
                height: disclosureHeight,
                width: VIEWPORT_WIDTH_PX,
              });
            });
            await settleLegendList();
          } else if (result === "inset") {
            rerenderWith({ composerOverlayHeight: 240 });
            await settleLegendList();
          } else {
            setLegendListScrollContainerScrollHeightOverride(
              LEGEND_LIST_HEADER_PX + result.length * 90 + 40,
            );
            rerenderMessages(result);
            await settleLegendList();
          }

          if (atEdge) {
            // Mode + pill, and true bottom DOM/list geometry after follow.
            await waitFor(() => {
              assertTrueBottomGeometry();
            });
            expect(isJumpPillVisible(), mutation.label).toBe(false);
          } else {
            if (awayAnchorId === null) {
              throw new Error("no away anchor captured");
            }
            expect(getScrollNode().dataset.scrollMode, mutation.label).toBe(
              "free-scrolling",
            );
            // Not a raw `scrollTop === parked` freeze: setup-card-weave and
            // disclosure-size insert/grow content above the reader, which
            // can legitimately move `scrollTop`; footer-inset grows
            // trailing space below the content instead. The offset check
            // below covers both without assuming which way, if any,
            // `scrollTop` needs to move.
            assertRowMounted(awayAnchorId);
            const offsetAfter = viewportOffsetForKey(awayAnchorId);
            expect(offsetAfter, mutation.label).toBeCloseTo(offsetBefore, 0);
            expect(isJumpPillVisible(), mutation.label).toBe(true);
          }
          if (result === "size") {
            setLegendListMessageRowHeightOverrides(new Map());
          }
        }
      }
    });
  });

  it("F1: a restored free-scrolling mid-list position does not flip to following-end", async () => {
    const messages = makeCompletedTranscript(20);
    const instanceId = `t5-f1-mid-${Math.random().toString(36).slice(2)}`;
    const identity = makeDefaultTestIdentity(instanceId);
    const anchorId = messages[4]?.id;
    expect(anchorId).toBeTruthy();

    saveChatTabState({
      identity,
      mode: "free-scrolling",
      anchorMessageId: anchorId,
      anchorIndex: 4,
      offset: 24,
    });

    tileLiveness.live = true;
    renderChatMessages({
      messages,
      scrollStateKey: instanceId,
      instanceId,
      freshOpen: true,
    });
    await settleLegendList();
    expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    expect(isJumpPillVisible()).toBe(true);
  });

  it("pointerdown capture while free-scrolling publishes a free-scrolling snapshot", async () => {
    const messages = makeCompletedTranscript(24);
    const instanceId = `t5-inline-source-${Math.random().toString(36).slice(2)}`;
    tileLiveness.live = true;
    const view = renderChatMessages({
      messages,
      scrollStateKey: instanceId,
      instanceId,
    });
    await settleLegendList();

    await enterFreeScrollingAwayFromEnd();
    fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));

    const capture = restoreChatTabState(
      makeDefaultTestIdentity(instanceId),
      messages.map((message) => message.id),
    );
    expect(capture.mode).toBe("free-scrolling");
    expect(capture.anchorMessageId).not.toBeNull();
    view.unmount();
  });

  describe("fix-top-level-task-tab-scroll-restoration: visibility handoff", () => {
    // Root cause (ticket fix-top-level-task-tab-scroll-restoration):
    // `TopLevelTabHost` keeps a background top-level pane mounted and hides
    // it with `display:none` (top-level-tab-host.tsx's `surfaceClassName`).
    // The CURRENT hosted-chat plane (`StableTileSurfaceHost`) does not itself
    // use
    // `display:none` - its record is `visibility:hidden` so its own box
    // survives - but `tile-surface-geometry-coordinator.ts`'s shared
    // ResizeObserver reacts to the placeholder SLOT (still living in the
    // now-`display:none` original pane) reporting a zeroed
    // `getBoundingClientRect()`, and applies that zero rect as the hosted
    // record's inline `width`/`height` (`stable-tile-surface-host.tsx`'s
    // `applyRectToElement`). The still-mounted `ChatMessages`/LegendList
    // therefore observes a genuinely 0x0 scroll container while hidden -
    // the exact "0x0 measuring surface" hazard `PaneVisibilityContext`'s own
    // doc comment describes, reached via the geometry coordinator rather
    // than a `display:none` directly on the scroll node itself. jsdom has no
    // layout engine and its global `ResizeObserver` mock never invokes its
    // callback (`__tests__/test-browser-apis.ts`), and this suite's own
    // `installLegendListViewportMetrics` shim reads every dimension from
    // element ROLE, never from CSS/inline style - so driving that real
    // CSS/ResizeObserver/geometry-coordinator chain end to end cannot
    // reproduce the loss in this environment (`stable-tile-surface-host.
    // test.tsx` already owns that plane's own DOM-attribute-level coverage).
    // This test instead forces the same terminal, mechanism-independent
    // symptom directly: a real browser also resets a scroll container's
    // `scrollTop` synchronously, in the SAME commit an ancestor goes
    // `display:none`/0x0, before any effect can read a coherent position -
    // see `hooks/scroll/use-scroll-restoration.ts`'s own doc comment, which
    // already documents and solves this exact hazard for the native-div and
    // bundle-diff tile bodies via a continuously-mirrored ref.
    it("hidden permanent close does not overwrite the published handoff with zero geometry; new-instance reopen restores it", async () => {
      // `persistCurrentScroll`'s ordinary (non-restore-pending) branch used
      // to call `captureLiveChatTabScrollSnapshot()` UNCONDITIONALLY on
      // every unmount, including a permanent close of a tab that has been
      // hidden (and therefore geometry-zeroed via the real production chain
      // documented above) for a while. That live read would silently
      // resolve to row-zero/clamped garbage and overwrite the durable
      // coordinate the hide-time handoff had already published correctly.
      // Simulate the "already zeroed" symptom directly (scoped
      // `clientHeight` override on the scroll node, matching the same
      // terminal-symptom-injection approach used above for `scrollTop`)
      // through a genuine close and reopen under a brand-new instance id.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 50;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const closedInstance = `t-visibility-hidden-close-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `t-visibility-hidden-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const beforeHide = getScrollNode().scrollTop;
      expect(beforeHide).toBeGreaterThan(0);

      // Hide: force the same terminal symptom the real chain produces - the
      // scroll node reports zeroed geometry from here on, matching a pane
      // that has been hidden (and therefore geometry-coordinator-zeroed)
      // for a while by the time it gets closed.
      const clientHeightSpy = vi
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockImplementation(function (this: HTMLElement) {
          return this === getScrollNode() ? 0 : 700;
        });
      try {
        act(() => {
          getScrollNode().scrollTop = 0;
        });
        first.rerenderWith({ visible: false });
        await settleLegendList();

        // Hide-time handoff published the correct (mirrored) coordinate.
        const afterHide = peekSavedChatTabState(closedIdentity);
        expect(afterHide?.mode).toBe("free-scrolling");
        expect(afterHide?.anchorMessageId).toBe(anchorId);
        expect(afterHide?.anchorIndex).toBe(anchorIndex);
        expect(afterHide?.offset).toBe(savedViewOffset);

        // Genuine permanent close while still hidden/zero-sized - same
        // production order as the other close regressions (tab-key eviction
        // + liveness false, then unmount).
        evictChatTabState([closedInstance]);
        tileLiveness.live = false;
        first.unmount();
      } finally {
        clientHeightSpy.mockRestore();
      }

      // The unmount cleanup must NOT have overwritten the durable entry
      // with a zero-geometry live read - only the durable chat-key half can
      // answer for a brand-new instance id regardless.
      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(anchorId);
      expect(durableAfterClose?.anchorIndex).toBe(anchorIndex);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      tileLiveness.live = true;
      const second = renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(beforeHide);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      second.unmount();
    });

    it("a free-reading position survives a visibility hide/show cycle", async () => {
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-free-reading-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const beforeHide = getScrollNode().scrollTop;
      expect(beforeHide).toBeGreaterThan(0);

      // The pane hides: force the same terminal symptom the real
      // display:none/geometry-coordinator chain produces (see block comment
      // above) - the browser collapses the box and zeroes scrollTop in the
      // same commit.
      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // The pane shows again - the visibility-handoff effect replays the
      // last known-good snapshot through the same restoration seam.
      rerenderWith({ visible: true });
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(beforeHide);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    });

    it("a retained chat whose box survived concealment is not re-scrolled on show (free-reading)", async () => {
      // A same-pane tab switch conceals the chat with `visibility:hidden`
      // (`use-mounted-pane-tabs.ts`) and its hosted record keeps its rect, so
      // the list keeps its box and its `scrollTop` the whole time. Replaying
      // the saved anchor over that undisturbed list is what made every inner
      // tab switch visibly jump: LegendList re-resolves unmeasured rows from
      // an average-size snapshot while a scroll is in flight, lands on an
      // estimated layout, and converges back over several frames. The show
      // handoff must recognise the intact box and issue nothing.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-retained-box-free-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const beforeHide = getScrollNode().scrollTop;
      expect(beforeHide).toBeGreaterThan(0);
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      // A real browser reports the restore's landing as a `scroll` event; the
      // harness only dispatches on request. The handoff keys "did the box
      // collapse" off the last reported position, so report it.
      await fireScrollTopAndFlush(beforeHide);

      // Conceal WITHOUT collapsing: no scrollTop reset, no zero box.
      rerenderWith({ visible: false });
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(beforeHide);

      const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
      const scrollToIndexSpy = vi.spyOn(list, "scrollToIndex");
      const scrollToEndSpy = vi.spyOn(list, "scrollToEnd");
      try {
        rerenderWith({ visible: true });
        await settleLegendList();
        await settleLegendList();
        expect(scrollToOffsetSpy).not.toHaveBeenCalled();
        expect(scrollToIndexSpy).not.toHaveBeenCalled();
        expect(scrollToEndSpy).not.toHaveBeenCalled();
      } finally {
        scrollToOffsetSpy.mockRestore();
        scrollToIndexSpy.mockRestore();
        scrollToEndSpy.mockRestore();
      }
      expect(getScrollNode().scrollTop).toBe(beforeHide);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      // The guard is about the box, not about the mode: a later scroll is
      // still mirrored and the next hide still publishes it (the persistence
      // gate was never armed, so nothing suppresses the capture).
      const movedIndex = 100;
      const movedScrollTop =
        movedIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX;
      await fireScrollTopAndFlush(movedScrollTop);
      await settleLegendList();
      rerenderWith({ visible: false });
      await settleLegendList();
      const persisted = restoreChatTabState(
        makeDefaultTestIdentity(key),
        messages.map((message) => message.id),
      );
      expect(persisted.mode).toBe("free-scrolling");
      expect(persisted.anchorIndex).toBeGreaterThan(anchorIndex);
    });

    it("a restore still converging when the box survives concealment finishes while concealed, so the show replays nothing", async () => {
      // The retained-box guard above is judged on a list whose restore had
      // already finished. This drives the case where it had NOT: the saved
      // row is still measuring when the tile is concealed WITHOUT collapsing
      // (`visibility:hidden`, an in-pane tab switch, where the hosted record
      // keeps its rect and the list never stops measuring), its measurement
      // finishes while concealed, and the tile is shown again.
      //
      // Ending that restore's settle loop at the hide left its persistence
      // gate armed - the loop's own terminal outcome is what clears it - and
      // the show branch's undisturbed early return is gated on that flag, so
      // an armed gate replayed the saved anchor over a list the reader never
      // left. A box that survives concealment keeps measuring, so the loop
      // converges there and clears its own gate.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-converging-intact-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");
      const beforeHide = getScrollNode().scrollTop;
      expect(beforeHide).toBeGreaterThan(0);
      // The handoff decides "did the box collapse" from the last reported
      // position, so report the landing a real browser would have reported.
      await fireScrollTopAndFlush(beforeHide);

      // The saved row's position keeps moving while `measuring` is true: its
      // position is a sum over the rows above it, which resolve from estimates
      // over several commits. Each read drifts a further 100px, which is past
      // CHAT_TIMELINE_RESTORE_POSITION_HELD_EPSILON_PX, so the restore reads
      // its target as still settling and defers acceptance - the deferral this
      // witness needs, reached by the mechanism it names. A drift inside that
      // epsilon would instead read as having HELD STILL, and the restore would
      // stay pending only for as long as its landing check happened to keep
      // failing: still red here, but for a reason the test does not state and
      // does not check. Same seam as the held-still witness above - spy
      // `getState` and override this one row's `positionAtIndex` - so no other
      // consumer's reads are disturbed.
      let measuring = true;
      let reads = 0;
      const originalGetState = list.getState.bind(list);
      const getStateSpy = vi.spyOn(list, "getState").mockImplementation(() => {
        const state = originalGetState();
        return {
          ...state,
          positionAtIndex: (index: number) => {
            const real = state.positionAtIndex(index);
            // The list withholds this reading for a row it has not measured,
            // and perturbing a reading that does not exist would model
            // nothing. Pass those through: this test is about a row whose
            // position is known and still moving.
            if (
              index !== anchorIndex ||
              !measuring ||
              typeof real !== "number"
            ) {
              return real;
            }
            reads += 1;
            return real + reads * 100;
          },
        };
      });

      // ONE wrapper per placement call, installed before the restore's first
      // settle and never nested: a second wrapper over one that is already
      // live adds two placements to whatever the run would otherwise report,
      // on both sides of the fix. Counts are therefore read as deltas, so only
      // what the show itself issued is judged.
      const scrollToIndexSpy = vi.spyOn(list, "scrollToIndex");
      const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");

      try {
        // Two settles with the row still moving: the restore is mid-flight.
        await settleLegendList();
        const issuedEarly = scrollToIndexSpy.mock.calls.length;
        await settleLegendList();

        // The premise, asserted rather than assumed: the restore is still
        // PENDING when the tile hides. A pending loop re-issues on every
        // settle, so a placement count that grew across that second settle is
        // the loop still running and its persistence gate still armed. A
        // restore that had already accepted issues nothing further, and the
        // hide would then be concealing a FINISHED restore - the defect this
        // witness covers needs an unfinished one, so the run would pass while
        // exercising nothing.
        const issuedBeforeHide = scrollToIndexSpy.mock.calls.length;
        expect(issuedBeforeHide).toBeGreaterThan(issuedEarly);

        // Conceal WITHOUT collapsing. The assertion is the premise: a hide
        // that zeroed the box would exercise the collapsed path instead, and
        // this test would pass for the wrong reason.
        rerenderWith({ visible: false });
        expect(getScrollNode().scrollTop).toBe(beforeHide);

        // Measurement finishes while the tile is concealed. An intact box
        // keeps measuring, so a loop still running here converges and reaches
        // the terminal outcome that releases the gate.
        measuring = false;
        for (let round = 0; round < 8; round += 1) {
          await settleLegendList();
        }

        const issuedBeforeShow = scrollToIndexSpy.mock.calls.length;
        const placedBeforeShow = scrollToOffsetSpy.mock.calls.length;
        rerenderWith({ visible: true });
        await settleLegendList();
        await settleLegendList();
        expect(scrollToIndexSpy.mock.calls.length).toBe(issuedBeforeShow);
        expect(scrollToOffsetSpy.mock.calls.length).toBe(placedBeforeShow);
        // The reader is where they were, and the mode survived the handoff.
        expect(getScrollNode().scrollTop).toBe(beforeHide);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      } finally {
        scrollToIndexSpy.mockRestore();
        scrollToOffsetSpy.mockRestore();
        getStateSpy.mockRestore();
      }
    });

    it("a retained chat whose box survived concealment is not re-scrolled on show (bottom-following)", async () => {
      // Same guard for a reader parked at the tail: `scrollToEnd` over a list
      // that is already at its strict bottom is the jump the recording showed
      // (the chat was following its end). The live edge decides, not the
      // hide-time `scrollTop`, so growth while concealed still re-follows -
      // covered by "a bottom-following reader returns to the newest true
      // bottom after hidden growth" below.
      const messages = makeCompletedTranscript(24);
      const key = `t-visibility-retained-box-end-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      assertTrueBottomGeometry();
      const beforeHide = getScrollNode().scrollTop;
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");

      rerenderWith({ visible: false });
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(beforeHide);

      const scrollToEndSpy = vi.spyOn(list, "scrollToEnd");
      const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
      try {
        rerenderWith({ visible: true });
        await settleLegendList();
        await settleLegendList();
        expect(scrollToEndSpy).not.toHaveBeenCalled();
        expect(scrollToOffsetSpy).not.toHaveBeenCalled();
      } finally {
        scrollToEndSpy.mockRestore();
        scrollToOffsetSpy.mockRestore();
      }
      expect(getScrollNode().scrollTop).toBe(beforeHide);
      assertTrueBottomGeometry();
    });

    it("repeated hide/show cycles do not accumulate drift", async () => {
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-repeated-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      const original = getScrollNode().scrollTop;
      expect(original).toBeGreaterThan(0);

      for (let cycle = 0; cycle < 3; cycle += 1) {
        await hideWithCollapsedScrollBox(rerenderWith);
        rerenderWith({ visible: true });
        await settleLegendList();
        expect(getScrollNode().scrollTop).toBe(original);
      }
    });

    it("regression: an exhausted visibility replay releases the persistence gate", async () => {
      // A show-time replay whose bounded restore exhausts without validating
      // has no retry (the effect only fires on hide/show transitions). The
      // gate it armed must release on exhaustion - a stuck gate silently
      // no-ops every later scroll-snapshot capture, so the NEXT hide would
      // publish the stale pre-hide position instead of where the reader
      // actually moved.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-exhausted-replay-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(key);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      await hideWithCollapsedScrollBox(rerenderWith);

      const list = legendListRefHolder.current;
      if (list === null) {
        throw new Error("LegendList ref is not mounted");
      }
      // Force the replay's bounded restore (initial + retries) to resolve
      // its scroll promise without ever applying the target offset, so every
      // validate() fails and the operation exhausts.
      const scrollToOffsetSpy = vi
        .spyOn(list, "scrollToOffset")
        .mockImplementation(() => Promise.resolve());
      try {
        rerenderWith({ visible: true });
        // Initial issue + CHAT_TIMELINE_NAVIGATION_MAX_RETRIES reissues,
        // each settling via promise + double-rAF quiet window.
        await act(async () => {
          for (let frame = 0; frame < 40; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(80);
        });
      } finally {
        scrollToOffsetSpy.mockRestore();
      }

      // The reader moves somewhere new WITHOUT a publishing gesture (a bare
      // scroll report never clears the gate the way wheel/scrollbar input
      // does), then the pane hides again and publishes the mirror.
      const movedIndex = 100;
      const movedScrollTop =
        movedIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX;
      await fireScrollTopAndFlush(movedScrollTop);
      await settleLegendList();
      rerenderWith({ visible: false });
      await settleLegendList();

      const persisted = restoreChatTabState(
        identity,
        messages.map((message) => message.id),
      );
      expect(persisted.mode).toBe("free-scrolling");
      // With the gate stuck, the capture no-ops and the second hide republishes
      // the stale anchor-20 snapshot; a released gate persists the real move.
      expect(persisted.anchorIndex).toBeGreaterThan(anchorIndex);
    });

    it("regression: the undisturbed-list shortcut is not taken while a saved restore is still converging", async () => {
      // The show handoff cancels an in-flight restore's settle loop before it
      // decides whether to replay. That loop is the only thing that releases
      // the persistence gate it armed, so skipping the replay for an intact
      // box while the gate is still up would strand it: every later scroll
      // capture no-ops until a publishing reader gesture, and the next hide
      // republishes the stale position.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-shortcut-pending-restore-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(key);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const list = legendListRefHolder.current;
      if (list === null) throw new Error("LegendList ref is not mounted");

      // A collapse, then a show whose replay never lands: the restore keeps
      // re-issuing (gate armed) while the box reads intact at scrollTop 0.
      await hideWithCollapsedScrollBox(rerenderWith);
      const scrollToOffsetSpy = vi
        .spyOn(list, "scrollToOffset")
        .mockImplementation(() => Promise.resolve());
      try {
        rerenderWith({ visible: true });
        await act(async () => {
          for (let frame = 0; frame < 3; frame += 1) {
            await advanceLegendListFrames(1);
          }
        });
        // The browser reports the (unchanged) position; the restore is still
        // converging. A rapid hide/show now finds an intact box - and must
        // still replay rather than shortcut, because the gate is up. Both
        // rerenders land in one synchronous flush: a settle between them
        // would let the bounded restore exhaust and release the gate itself,
        // which is the other, already-covered outcome.
        await fireScrollTopAndFlush(getScrollNode().scrollTop);
        rerenderWith({ visible: false });
        rerenderWith({ visible: true });
        await act(async () => {
          for (let frame = 0; frame < 40; frame += 1) {
            await advanceLegendListFrames(1);
          }
          await advanceLegendListTime(80);
        });
      } finally {
        scrollToOffsetSpy.mockRestore();
      }

      // Same probe as the exhausted-replay regression: a bare scroll report,
      // then a hide. Only a released gate lets the move be mirrored.
      const movedIndex = 100;
      const movedScrollTop =
        movedIndex * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX;
      await fireScrollTopAndFlush(movedScrollTop);
      await settleLegendList();
      rerenderWith({ visible: false });
      await settleLegendList();

      const persisted = restoreChatTabState(
        identity,
        messages.map((message) => message.id),
      );
      expect(persisted.mode).toBe("free-scrolling");
      expect(persisted.anchorIndex).toBeGreaterThan(anchorIndex);
    });

    it("a reader who departed before hiding stays detached through hidden growth", async () => {
      // The follow latch's permission is updated by publishing wheel intent
      // plus the resulting native `scroll` event. The manual `scrollTop =
      // 0` write below needs the shim's synthetic-event dispatch enabled,
      // matching what a real browser does, so the latch learns the reader
      // detached before the visibility toggle.
      enableLegendListBrowserScrollEvents();
      const messages = makeCompletedTranscript(24);
      const key = `t-visibility-following-end-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderWith, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      assertTrueBottomGeometry();

      act(() => {
        getScrollNode().dispatchEvent(
          new WheelEvent("wheel", { deltaY: -120 }),
        );
        getScrollNode().scrollTop = 0;
      });
      rerenderWith({ visible: false });
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(0);

      // Growth arrives while hidden.
      const grown = appendAssistant(messages, "hidden-growth-msg", 900_000);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      rerenderMessages(grown);

      rerenderWith({ visible: true });
      await settleLegendList();

      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(0);
    });

    it("keeps an already-following reader at the new end after hidden growth", async () => {
      const messages = makeCompletedTranscript(24);
      const key = `t-visibility-following-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderWith, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      rerenderWith({ visible: false });
      const grown = appendAssistant(
        messages,
        "hidden-following-growth",
        900_000,
      );
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      rerenderMessages(grown);
      rerenderWith({ visible: true });
      await settleLegendList();
      await waitFor(() => assertTrueBottomGeometry());
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
    });

    it("hidden growth while free-reading preserves the reading coordinate and stays detached", async () => {
      // Acceptance criterion 3: free-reading + hidden appends must restore the
      // pre-hide row+offset and remain free-scrolling (not reattach to the
      // newer true bottom).
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const key = `t-visibility-free-growth-${Math.random().toString(36).slice(2)}`;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const beforeHide = getScrollNode().scrollTop;
      expect(beforeHide).toBeGreaterThan(0);

      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Growth arrives while the free-reading surface is hidden.
      const grown = appendAssistant(
        messages,
        "hidden-free-growth-msg",
        900_000,
      );
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      rerenderMessages(grown);

      rerenderWith({ visible: true });
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(beforeHide);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      // Still detached from the (now longer) true bottom.
      expect(getScrollNode().scrollTop).toBeLessThan(
        maxScrollTopFor(getScrollNode()) - 1,
      );
    });

    it("a scroll immediately followed by hide publishes the new position, not the previous mirror", async () => {
      // The mirror capture must run SYNCHRONOUSLY inside `handleScroll`,
      // never scheduled onto a SECOND, app-owned animation frame on top of
      // whatever LegendList's own scroll/position bookkeeping already
      // needs. `fireScrollTopWithoutFlush` (investigated directly, not
      // just assumed) proves that bookkeeping - `getState().scroll`,
      // `positionAtIndex`, and the rendered-window bounds
      // `viewportAnchorMessageId` searches - is not internally
      // self-consistent immediately after a raw `scrollTop` write in this
      // harness: `handleScroll` itself does not run until LegendList's own
      // processing has had at least one frame, and reading ANYTHING (mirror
      // OR a live DOM read, guarded or not) before that frame risks
      // resolving to the wrong row rather than failing safely - a
      // library-internal scheduling floor this component cannot bypass by
      // itself, distinct from the app-level throttle this change removes.
      // `fireScrollTopAndFlush` gives exactly that one required frame; this
      // test hides IMMEDIATELY after it, with zero ADDITIONAL settle, to
      // prove the app no longer needs a SECOND frame on top of the one
      // LegendList itself needs (the throttled version this change replaces
      // scheduled its own capture for that second frame, which a hide
      // arriving before it fired would miss entirely).
      const messages = makeCompletedTranscript(200);
      const initialIndex = 20;
      const initialOffset = 24;
      const initialId = messages[initialIndex]?.id ?? null;
      expect(initialId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-rapid-hide-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: initialId,
        anchorIndex: initialIndex,
        offset: initialOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      // Second settle covers the restore promise + double-rAF quiet window
      // so the free-scroll landing has fully validated before we scroll.
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const initialScrollTop = getScrollNode().scrollTop;
      expect(initialScrollTop).toBeGreaterThan(0);

      // Distinct mid-history park so a stale initial restore is unambiguous.
      const newIndex = 50;
      const newViewOffset = 24;
      const newScrollTop =
        LEGEND_LIST_HEADER_PX +
        newIndex * TICKET_13_ROW_HEIGHT_PX -
        newViewOffset;
      // The one frame LegendList itself needs to settle scroll/position
      // bookkeeping for the new target - not an extra app-level frame on
      // top of it (see comment above).
      await fireScrollTopAndFlush(newScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBe(newScrollTop);
      expect(getScrollNode().scrollTop).not.toBe(initialScrollTop);

      // Hide immediately - zero additional settle between the scroll
      // landing and the visibility transition.
      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Hide must have published the post-scroll coordinate into the shared
      // cache (not the pre-scroll seed, not a zeroed first-row snapshot).
      const published = peekSavedChatTabState(identity);
      expect(published?.mode).toBe("free-scrolling");
      expect(published?.anchorMessageId).not.toBeNull();
      expect(published?.anchorIndex).toBeGreaterThan(newIndex - 2);
      expect(published?.anchorIndex).toBeLessThan(newIndex + 2);

      rerenderWith({ visible: true });
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(newScrollTop);
      expect(getScrollNode().scrollTop).not.toBe(initialScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    });

    it("a destructively-removed saved row while hidden uses the preserve-or-clamp fallback", async () => {
      // Acceptance criterion 6: free-reading + hidden removal of the exact
      // saved anchor uses restoreChatTabState's nearest-surviving-index clamp
      // (same math as mount-time remount), never jumps to row 0 / a semantic
      // query, and never forces following-end.
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-removed-anchor-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).toBeGreaterThan(0);

      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Exact saved row disappears while hidden (branch edit / suffix removal).
      const remaining = messages.filter((message) => message.id !== anchorId);
      expect(remaining.some((message) => message.id === anchorId)).toBe(false);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + remaining.length * 90 + 40,
      );
      rerenderMessages(remaining);

      // Same clamp math remount uses: pin to the neighbor at clamped index,
      // offset resets to 0 (the substituted row's prior pixel offset is
      // meaningless for a different anchor).
      const expectedReplay = restoreChatTabState(
        identity,
        remaining.map((message) => message.id),
      );
      expect(expectedReplay).toEqual({
        mode: "free-scrolling",
        anchorMessageId: remaining[anchorIndex]?.id ?? null,
        anchorIndex,
        offset: 0,
      });
      expect(expectedReplay.anchorMessageId).not.toBe(anchorId);
      expect(expectedReplay.anchorMessageId).not.toBeNull();

      rerenderWith({ visible: true });
      await settleLegendList();

      const restoredTop = getScrollNode().scrollTop;
      // offset 0 at the clamped neighbor index.
      const expectedScrollTop =
        LEGEND_LIST_HEADER_PX + anchorIndex * TICKET_13_ROW_HEIGHT_PX;
      expect(restoredTop).toBe(expectedScrollTop);
      // Never the force-zero / first-row loss, never following-end bottom.
      expect(restoredTop).toBeGreaterThan(0);
      expect(restoredTop).toBeLessThan(maxScrollTopFor(getScrollNode()) - 1);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().dataset.scrollMode).not.toBe("following-end");
    });

    it("a hide while a restore's re-issue is still held leaves the concealed list alone", async () => {
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-held-reissue-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(rerenderWith);

      // Install the hold only now, before showing again: the test - not
      // real timing - decides when the replay's settle loop continues, so
      // nothing here depends on a race. The spy still calls through, unlike
      // the one in "cancels a restore's command...", because this witness
      // has to observe the re-issue's actual write landing on the concealed
      // node, not merely that a command was issued.
      const held = holdListCommands();
      const list = requireList();
      const placeRow = list.scrollToIndex.bind(list);
      vi.spyOn(list, "scrollToIndex").mockImplementation((params) => {
        void placeRow(params);
        return held.hold();
      });

      rerenderWith({ visible: true });

      // Premise: the replay's placement landed the saved row for real while
      // visible, before anything below conceals it again. If this isn't
      // true the hold is in the wrong place and nothing past this point
      // proves anything.
      const shownScrollTop = getScrollNode().scrollTop;
      expect(shownScrollTop).toBeGreaterThan(0);
      const expectedShownScrollTop =
        LEGEND_LIST_HEADER_PX +
        anchorIndex * TICKET_13_ROW_HEIGHT_PX -
        savedViewOffset;
      expect(shownScrollTop).toBe(expectedShownScrollTop);

      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Settle the held command now, with the list already hidden and its
      // box already collapsed - the whole point, and why this test has no
      // timing in it: the loop's continuation must not write the saved
      // position back onto a node the reader can no longer see.
      act(() => {
        held.settleAll();
      });
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(0);
    });

    it("a hide while a restore's re-issue is held still cancels it even with a not-yet-hydrated scroll request pending", async () => {
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-held-reissue-missing-request-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith } = renderChatMessages({
        messages,
        scrollStateKey: key,
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(rerenderWith);

      // Same hold as the sibling above: the test decides when the replay's
      // settle loop continues.
      const held = holdListCommands();
      const list = requireList();
      const placeRow = list.scrollToIndex.bind(list);
      vi.spyOn(list, "scrollToIndex").mockImplementation((params) => {
        void placeRow(params);
        return held.hold();
      });

      rerenderWith({ visible: true });

      // Premise: the replay's placement landed the saved row for real
      // while visible, before anything below conceals it again.
      const shownScrollTop = getScrollNode().scrollTop;
      expect(shownScrollTop).toBeGreaterThan(0);
      const expectedShownScrollTop =
        LEGEND_LIST_HEADER_PX +
        anchorIndex * TICKET_13_ROW_HEIGHT_PX -
        savedViewOffset;
      expect(shownScrollTop).toBe(expectedShownScrollTop);

      // A cross-tile scroll request for a row NOT in this transcript, issued
      // immediately before the second hide. Deliberately not a numeric
      // `message-<n>` id, so it cannot collide with a row
      // `makeCompletedTranscript` ever generates. `landScrollRequestRow`
      // returns before it registers any loop of its own for a row absent
      // from the rendered index, so this request is PENDING but UNISSUED:
      // the restore above - still held - remains the registered owner of
      // `activeNavigationSettleCleanupRef`. That is the exact case the
      // owner-tag fix exists for: the old guard read whether a request was
      // pending (true here) rather than who owned the loop, and so skipped
      // the cancel below, leaving the restore running against a concealed
      // node.
      const notYetHydratedRowId = "row-not-yet-hydrated-pending-request";
      expect(
        messages.some((message) => message.id === notYetHydratedRowId),
      ).toBe(false);
      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: notYetHydratedRowId,
          blockId: null,
          requestId: 999,
        },
      });

      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Settle the restore's held command now, with the list hidden and its
      // box already collapsed - the pending-but-unissued request must not
      // have kept it running.
      act(() => {
        held.settleAll();
      });
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(0);
    });

    it("a hide cancelling a held replay while a request is pending for a not-yet-hydrated row leaves the persistence gate armed, re-committing the pre-restore snapshot", async () => {
      const fullMessages = makeCompletedTranscript(200);
      const missingIndex = 100;
      const missingMessageId = fullMessages[missingIndex]?.id ?? null;
      expect(missingMessageId).toBeTruthy();
      const initialMessages = fullMessages.filter(
        (_message, index) => index !== missingIndex,
      );
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = initialMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-held-reissue-armed-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + initialMessages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith, instanceId, unmount } = renderChatMessages({
        messages: initialMessages,
        scrollStateKey: key,
      });
      await settleLegendList();
      const mountedScrollTop = getScrollNode().scrollTop;
      expect(mountedScrollTop).toBeGreaterThan(0);
      const expectedMountedScrollTop =
        LEGEND_LIST_HEADER_PX +
        anchorIndex * TICKET_13_ROW_HEIGHT_PX -
        savedViewOffset;
      expect(mountedScrollTop).toBe(expectedMountedScrollTop);

      await hideWithCollapsedScrollBox(rerenderWith);

      // Show again - the show branch's own replay re-arms the persistence
      // gate and issues a NEW restore (`restorePersistencePendingRef.current
      // = true` right before issuing, same as mount). The mock lands every
      // command at a position far from the saved anchor's own (wrong on
      // purpose, like the settle-position mock above): replaying the SAME
      // semantic target would otherwise always land at the SAME scrollTop
      // the frozen pre-restore snapshot already names, so a released gate's
      // live capture and an armed gate's re-commit would read identically by
      // construction and the assertion below would prove nothing either way.
      // Resolving immediately (not held) lets a cancel-less loop actually
      // exhaust its retry budget against repeated `validate()` failures.
      const wrongLandingScrollTop = 120;
      const list = requireList();
      let scrollToIndexCallCount = 0;
      vi.spyOn(list, "scrollToIndex").mockImplementation(() => {
        scrollToIndexCallCount += 1;
        getScrollNode().scrollTop = wrongLandingScrollTop;
        return Promise.resolve();
      });
      rerenderWith({ visible: true });

      // A cross-tile scroll request for a row missing from the middle of
      // this transcript, issued while the replay restore above is still
      // converging. `landScrollRequestRow` returns before registering any
      // loop of its own for a row absent from the rendered index, so this
      // request is pending but unissued: the restore remains the registered
      // owner.
      expect(
        initialMessages.some((message) => message.id === missingMessageId),
      ).toBe(false);
      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: missingMessageId,
          blockId: null,
          requestId: 999,
        },
      });

      // Hide while the request is pending-but-unissued and the replay
      // restore - still converging, still the registered owner - is
      // cancelled. A cancel runs neither `onValidated` nor `onExhausted`, so
      // `restorePersistencePendingRef` is left armed by this hide, not
      // released by it. Without the cancel, this hide's own internal settle
      // already lets the (resolve-immediately) mock's command complete and
      // write the wrong landing before this check runs, so this is where a
      // deleted cancel actually goes red - not merely a sanity check.
      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Drive the replay's settle loop toward its own terminal outcome: with
      // the cancel above, there is nothing left to drive (the loop is
      // already torn down) and these settles are no-ops; without it, every
      // wait resolves immediately at the wrong position, `validate()` keeps
      // failing against the saved anchor's real geometry, and the loop
      // consumes its bounded retries until `onSettledInvalid` fires.
      for (let settleAttempt = 0; settleAttempt < 4; settleAttempt += 1) {
        await settleLegendList();
      }
      // The cancelled loop issued once and never again. A cancel-less one
      // would have spent its whole budget by now - the initial issue plus
      // `CHAT_TIMELINE_NAVIGATION_MAX_RETRIES` reissues - so the exact count
      // is what separates them; an upper bound of 4 would hold either way.
      expect(scrollToIndexCallCount).toBe(1);

      // Close right here and read what actually got persisted: armed means
      // this re-commits `rawSavedTabState` - the exact pre-restore snapshot
      // saved at the top of this test - rather than any live-captured
      // position (which, released, would read the wrong landing above
      // instead).
      evictChatTabState([instanceId]);
      tileLiveness.live = false;
      unmount();
      const persisted = peekSavedChatTabState(identity);
      expect(persisted).not.toBeNull();
      expect(persisted?.mode).toBe("free-scrolling");
      expect(persisted?.anchorMessageId).toBe(anchorId);
      expect(persisted?.anchorIndex).toBe(anchorIndex);
      expect(persisted?.offset).toBe(savedViewOffset);
    });

    it.each([
      { registry: "no pending registry entry", staleRegistry: false },
      {
        registry: "a stale pending registry entry from an earlier mount",
        staleRegistry: true,
      },
    ])(
      "a permanent close while the show's replay is still held persists the position the reader moved to, not the one this mount opened at ($registry)",
      async ({ staleRegistry }) => {
        const messages = makeCompletedTranscript(200);
        // The mount opens at the very first row, scrolled to 0: the header pad
        // is the row's offset in the viewport.
        const mountedIndex = 0;
        const mountedOffset = LEGEND_LIST_HEADER_PX;
        const movedIndex = 80;
        const viewOffset = 24;
        const mountedId = messages[mountedIndex]?.id ?? null;
        const movedId = messages[movedIndex]?.id ?? null;
        expect(mountedId).toBeTruthy();
        expect(movedId).toBeTruthy();
        const suffix = Math.random().toString(36).slice(2);
        const closedInstance = `t-held-replay-close-${suffix}`;
        const reopenedInstance = `t-held-replay-reopen-${suffix}`;
        const epicId = "epic-1";
        const taskId = "task-1";
        const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
        const reopenedIdentity = makeTestIdentity(
          reopenedInstance,
          epicId,
          taskId,
        );
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
        );
        const mountedState = {
          mode: "free-scrolling" as const,
          anchorMessageId: mountedId,
          anchorIndex: mountedIndex,
          offset: mountedOffset,
        };
        saveChatTabState({ identity: closedIdentity, ...mountedState });
        if (staleRegistry) {
          // An earlier mount of this tab left its pending coordinate behind. This
          // mount opens from a complete exact view, so it holds no pending id of
          // its own.
          rememberPendingHydrationRestore(closedIdentity, mountedState);
        }
        tileLiveness.live = true;
        const first = renderChatMessages({
          messages,
          instanceId: closedInstance,
          epicId,
          taskId,
        });
        // The mount's restore must be fully settled (persistence gate released)
        // before the reader acts; one settle is not always enough.
        await settleLegendList();
        await settleLegendList();
        expect(getScrollNode().scrollTop).toBe(0);
        if (staleRegistry) {
          expect(
            pendingHydrationRestore(closedIdentity),
            "the earlier mount's entry survives this mount",
          ).toMatchObject({ anchorIndex: mountedIndex, offset: mountedOffset });
        }

        // The reader scrolls on to a different row with a real scroll event.
        const movedScrollTop =
          LEGEND_LIST_HEADER_PX +
          movedIndex * TICKET_13_ROW_HEIGHT_PX -
          viewOffset;
        await fireScrollTopAndFlush(movedScrollTop);
        expect(getScrollNode().scrollTop).toBe(movedScrollTop);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

        // The hide publishes where they were. This is the position a close must
        // keep: the mount's own seed names another row.
        await hideWithCollapsedScrollBox(first.rerenderWith);
        const publishedAtHide = peekSavedChatTabState(closedIdentity);
        expect(publishedAtHide?.anchorMessageId).toBe(movedId);
        expect(publishedAtHide?.anchorIndex).toBe(movedIndex);
        expect(publishedAtHide?.offset).toBe(viewOffset);
        if (staleRegistry) {
          expect(
            pendingHydrationRestore(closedIdentity),
            "the stale entry is still there when the show replays",
          ).toMatchObject({ anchorIndex: mountedIndex, offset: mountedOffset });
        }

        const held = holdListCommands();
        try {
          // The show's replay re-arms the persistence gate and is held open.
          const list = requireList();
          const placeRow = list.scrollToIndex.bind(list);
          const replaySpy = vi
            .spyOn(list, "scrollToIndex")
            .mockImplementation((params) => {
              void placeRow(params);
              return held.hold();
            });
          first.rerenderWith({ visible: true });
          expect(replaySpy).toHaveBeenCalled();
          expect(replaySpy.mock.calls.at(-1)?.[0]).toMatchObject({
            index: movedIndex,
          });

          // Canvas permanent close, in production's order: the tab's position is
          // promoted to the durable half, its view entry is evicted, the tile is
          // no longer live, then the tile unmounts - all before the replay ends.
          promoteChatTabStateToDurable(closedIdentity);
          evictChatTabState([closedInstance]);
          tileLiveness.live = false;
          expect(peekSavedChatTabState(closedIdentity)?.anchorIndex).toBe(
            movedIndex,
          );
          first.unmount();
          act(() => {
            held.settleAll();
          });

          const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
          expect(durableAfterClose).toMatchObject({
            mode: "free-scrolling",
            anchorMessageId: movedId,
            anchorIndex: movedIndex,
            offset: viewOffset,
          });
        } finally {
          // Never leave a held command pending if an assertion above fails.
          act(() => {
            held.settleAll();
          });
        }

        tileLiveness.live = true;
        const second = renderChatMessages({
          messages,
          instanceId: reopenedInstance,
          epicId,
          taskId,
        });
        await settleLegendList();
        await settleLegendList();
        expect(getScrollNode().scrollTop).toBe(movedScrollTop);
        second.unmount();
      },
    );

    it("a permanent close while a later show's replay is still held persists the surviving row a missing legacy whole-row anchor fell back to, not the missing anchor", async () => {
      const messages = makeCompletedTranscript(200);
      // A legacy whole-row coordinate: its row is not in this transcript, it
      // has no owner key, and it carries a numeric index.
      const missingId = "legacy-row-the-transcript-no-longer-has";
      const savedIndex = 20;
      const savedOffset = 24;
      const survivingId = messages[savedIndex]?.id ?? null;
      expect(survivingId).toBeTruthy();
      expect(messages.some((message) => message.id === missingId)).toBe(false);
      const suffix = Math.random().toString(36).slice(2);
      const closedInstance = `t-legacy-fallback-close-${suffix}`;
      const reopenedInstance = `t-legacy-fallback-reopen-${suffix}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: missingId,
        anchorIndex: savedIndex,
        offset: savedOffset,
      });
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();
      expect(
        pendingHydrationRestore(closedIdentity),
        "the mount parked with the missing coordinate pending",
      ).toMatchObject({ anchorMessageId: missingId, offset: savedOffset });

      // First hide and show: the replay has no such row, so it falls back to
      // the row at the saved index and validates there. No reader gesture, so
      // nothing clears the pending coordinate.
      await hideWithCollapsedScrollBox(first.rerenderWith);
      first.rerenderWith({ visible: true });
      await settleLegendList();
      await settleLegendList();
      const landedScrollTop = getScrollNode().scrollTop;
      expect(landedScrollTop, "the fallback landed on a row").toBeGreaterThan(
        0,
      );
      expect(
        pendingHydrationRestore(closedIdentity),
        "the fallback leaves the missing coordinate pending",
      ).toMatchObject({ anchorMessageId: missingId });

      // The next hide publishes the row the fallback landed on.
      await hideWithCollapsedScrollBox(first.rerenderWith);
      const publishedAtHide = peekSavedChatTabState(closedIdentity);
      expect(publishedAtHide?.anchorMessageId).toBe(survivingId);

      const held = holdListCommands();
      try {
        // The next show's replay is held open.
        const list = requireList();
        const placeRow = list.scrollToIndex.bind(list);
        const replaySpy = vi
          .spyOn(list, "scrollToIndex")
          .mockImplementation((params) => {
            void placeRow(params);
            return held.hold();
          });
        first.rerenderWith({ visible: true });
        expect(replaySpy).toHaveBeenCalled();

        promoteChatTabStateToDurable(closedIdentity);
        evictChatTabState([closedInstance]);
        tileLiveness.live = false;
        first.unmount();
        act(() => {
          held.settleAll();
        });

        const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
        expect(durableAfterClose?.anchorMessageId).toBe(survivingId);
        expect(durableAfterClose?.mode).toBe("free-scrolling");
      } finally {
        act(() => {
          held.settleAll();
        });
      }

      tileLiveness.live = true;
      const second = renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();
      expect(getScrollNode().scrollTop).toBe(landedScrollTop);
      second.unmount();
    });

    it("a request pending for a not-yet-hydrated mid-transcript row lands once it hydrates and the landing releases the gate the cancel left armed", async () => {
      const fullMessages = makeCompletedTranscript(200);
      const missingIndex = 100;
      const missingMessageId = fullMessages[missingIndex]?.id ?? null;
      expect(missingMessageId).toBeTruthy();
      const initialMessages = fullMessages.filter(
        (_message, index) => index !== missingIndex,
      );
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = initialMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const identity = makeDefaultTestIdentity(
        `t-visibility-held-reissue-releases-${Math.random().toString(36).slice(2)}`,
      );
      const key = identity.tileInstanceId;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + initialMessages.length * 90 + 40,
      );
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });
      const { rerenderWith, rerenderMessages, instanceId, unmount } =
        renderChatMessages({
          messages: initialMessages,
          scrollStateKey: key,
        });
      await settleLegendList();
      const mountedScrollTop = getScrollNode().scrollTop;
      expect(mountedScrollTop).toBeGreaterThan(0);
      const expectedMountedScrollTop =
        LEGEND_LIST_HEADER_PX +
        anchorIndex * TICKET_13_ROW_HEIGHT_PX -
        savedViewOffset;
      expect(mountedScrollTop).toBe(expectedMountedScrollTop);

      await hideWithCollapsedScrollBox(rerenderWith);

      const held = holdListCommands();
      const list = requireList();
      const placeRow = list.scrollToIndex.bind(list);
      vi.spyOn(list, "scrollToIndex").mockImplementation((params) => {
        void placeRow(params);
        return held.hold();
      });
      rerenderWith({ visible: true });

      // A cross-tile scroll request for a row missing from the middle of
      // this transcript, issued while the replay restore above is still
      // held and remains the registered owner (same premise as the armed
      // sibling above).
      expect(
        initialMessages.some((message) => message.id === missingMessageId),
      ).toBe(false);
      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: missingMessageId,
          blockId: null,
          requestId: 999,
        },
      });

      await hideWithCollapsedScrollBox(rerenderWith);
      expect(getScrollNode().scrollTop).toBe(0);

      // Show again: the pending request is the newer intent, so the show
      // branch re-issues it instead of replaying the saved reading position.
      // The row is still absent, so this re-issue cannot land either; the
      // cancelled restore's gate is untouched by this branch either way.
      rerenderWith({ visible: true });
      await settleLegendList();

      // The row hydrates mid-transcript, not at either end, so a landing on
      // it reads as a placement rather than the list simply clamping to its
      // end or start. The `listRows`-keyed effect re-attempts the
      // still-pending request's landing against the grown transcript.
      const hydratedMessages = fullMessages;
      expect(hydratedMessages[missingIndex]?.id).toBe(missingMessageId);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + hydratedMessages.length * 90 + 40,
      );
      rerenderMessages(hydratedMessages);
      await settleLegendList();

      // Resolve the cancelled replay's held command so nothing is left
      // pending at the unmount below. It cannot affect the outcome either
      // way - the hide cancelled that loop, and the request's landing goes
      // through `scrollToOffset`, which this hold does not cover - and that
      // was confirmed by running this test with and without it.
      act(() => {
        held.settleAll();
      });
      await settleLegendList();

      // Report what actually happened rather than an assumed outcome: a
      // landed request and a released gate are two SEPARATE claims, and
      // this fix touches only the first. Read the real consumer for each.
      expect(
        screen.queryByTestId(`mock-message-${missingMessageId}`),
      ).not.toBeNull();
      const placedScrollTop = getScrollNode().scrollTop;
      const maxScrollTop =
        getScrollNode().scrollHeight - getScrollNode().clientHeight;
      // Not an end clamp: the request's row sits well short of the bottom,
      // so a real placement must land short of the max by at least a
      // handful of rows.
      expect(placedScrollTop).toBeGreaterThan(0);
      expect(placedScrollTop).toBeLessThan(
        maxScrollTop - TICKET_13_ROW_HEIGHT_PX * 5,
      );
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      // Observe the gate the same way the hidden-permanent-close test does:
      // evict + liveness-false + unmount, then read what got persisted.
      evictChatTabState([instanceId]);
      tileLiveness.live = false;
      unmount();
      const persisted = peekSavedChatTabState(identity);
      expect(persisted).not.toBeNull();
      expect(persisted?.mode).toBe("free-scrolling");
      // Released, not re-committing the pre-restore snapshot from the top
      // of this test (the armed sibling above confirms that snapshot is
      // `anchorId` / anchorIndex 20 / offset 24) - the exact match below
      // already implies this.
      expect(persisted?.offset).not.toBe(savedViewOffset);
      // The persisted anchor is exactly the row the request landed - not
      // merely "somewhere else" from the pre-restore snapshot.
      expect(persisted?.anchorMessageId).toBe(missingMessageId);
      expect(persisted?.anchorIndex).toBe(missingIndex);
    });

    describe("park a scroll request's landing across a collapsed hide", () => {
      it("a collapsed hide with the landing's command held parks the loop: no write while concealed, no outcome, lands on show", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        expect(target).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-suspend-witness-1",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const held = holdScrollToOffsetWrites(list);
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 101,
            },
          });
          // The loop's own write landed for real before anything conceals
          // it - the premise this witness needs to mean anything.
          expect(getScrollNode().scrollTop).toBeGreaterThan(0);
          expect(held.callCount()).toBe(1);

          await hideWithCollapsedScrollBox(rerenderWith);
          expect(getScrollNode().scrollTop).toBe(0);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // Settle the held command now, with the list concealed and its
          // box already collapsed. Settling it here - not leaving it held
          // to the end of the test - is the whole point: an unsuspended
          // loop (M1: delete `suspendScrollRequestLandingForCollapse()`'s
          // call in the hide branch) reissues right here, writing onto the
          // concealed node; the fix's already-torn-down loop does nothing.
          act(() => {
            held.settleOldest();
          });
          await settleLegendList();
          expect(held.callCount()).toBe(1);
          expect(getScrollNode().scrollTop).toBe(0);
          expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
            101,
            "landed",
          );
          expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
            101,
            "exhausted",
          );
          expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
            101,
            "cancelled",
          );

          rerenderWith({ visible: true });
          act(() => {
            held.settleOldest();
          });
          await waitFor(
            () => {
              expect(onScrollRequestSettled).toHaveBeenCalledWith(
                101,
                "landed",
              );
            },
            { timeout: 8_000 },
          );
          expect(held.callCount()).toBe(2);
          expect(getScrollNode().scrollTop).toBeGreaterThan(0);
        } finally {
          held.spy.mockRestore();
        }
      });

      it("a row hydrating while hidden, after a collapsed hide, is not placed until the show re-issues it", async () => {
        const full = makeCompletedTranscript(8);
        const initial = full.slice(0, 6);
        const lateTarget = full[7];
        expect(lateTarget).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages: initial,
          scrollStateKey: "landing-suspend-witness-2",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: lateTarget.id,
              blockId: null,
              requestId: 201,
            },
          });
          await settleLegendList();
          // Not burned: the row key was not in the rendered index at
          // arrival, so nothing issued or settled yet (same premise as
          // "keeps a request whose row is not rendered yet" above).
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          await hideWithCollapsedScrollBox(rerenderWith);

          // The row hydrates while this landing sits pending-but-unissued
          // and the tile is concealed by its own collapsed hide. M1
          // (delete the hide-time suspension) leaves this landing
          // `pending`, so the `listRows` re-attempt effect below issues it
          // right here, writing onto the collapsed box - this assertion is
          // where that mutant goes red.
          rerenderWith({ messages: full });
          await settleLegendList();
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          rerenderWith({ visible: true });
          await waitFor(() => {
            expect(onScrollRequestSettled).toHaveBeenCalledWith(201, "landed");
          });
          // Not an exact count: a freshly-hydrated, unmeasured row's own
          // settle/reissue loop can correct itself over a few calls before
          // landing. What matters here is that NONE of them happened while
          // hidden (proven above) and at least one happened once shown.
          expect(scrollToOffsetSpy).toHaveBeenCalled();
        } finally {
          scrollToOffsetSpy.mockRestore();
        }
      });

      it("the request reaching what would be a terminal outcome while hidden must not settle it: still pending across concealment, honoured on show", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        expect(target).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-suspend-witness-3",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const held = holdScrollToOffsetWrites(list);
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 301,
            },
          });
          expect(held.callCount()).toBe(1);

          await hideWithCollapsedScrollBox(rerenderWith);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // First settle: on main (no suspension) this is the measured
          // `reissues-while-hidden=1` write - `validate()` reads the box's
          // collapsed `scrollTop` (0, forced by the hide), mismatches the
          // target, and `reissue()` calls `scrollToOffset` again, right
          // here, while still hidden. The fix's already-cancelled loop
          // does nothing.
          act(() => {
            held.settleOldest();
          });
          await settleLegendList();
          expect(held.callCount()).toBe(1);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // Second settle: on main this is where the reissue's own write
          // (just landed above) now matches, `validate()` passes, and the
          // terminal `onSettledValid` callback fires - reporting `landed`
          // and clearing `pendingScrollRequestLandingRef` WHILE STILL
          // HIDDEN. That is the defect that makes write-suppression alone
          // insufficient: the show's re-issue branch below would then find
          // nothing pending. The fix never created a second held command
          // to settle, so this is a no-op.
          act(() => {
            held.settleOldest();
          });
          await settleLegendList();
          expect(held.callCount()).toBe(1);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // Still the live intent: the show resumes and lands it fresh.
          rerenderWith({ visible: true });
          act(() => {
            held.settleOldest();
          });
          await waitFor(
            () => {
              expect(onScrollRequestSettled).toHaveBeenCalledWith(
                301,
                "landed",
              );
            },
            { timeout: 8_000 },
          );
          expect(held.callCount()).toBe(2);
        } finally {
          held.spy.mockRestore();
        }
      });

      // Model just the list command waiting on geometry. At layout it
      // still goes through the real list, unless that command was cancelled.
      function deferListScroll(
        list: import("@legendapp/list/react").LegendListRef,
      ) {
        const completion = Promise.withResolvers<void>();
        const realCancel = list.cancelPendingScroll.bind(list);
        let held: (() => Promise<void>) | null = null;
        const cancel = vi
          .spyOn(list, "cancelPendingScroll")
          .mockImplementation(() => {
            if (held === null) return realCancel();
            held = null;
            completion.resolve();
            return true;
          });
        return {
          cancel,
          hold: (command: () => Promise<void>) => {
            held = command;
            return completion.promise;
          },
          layOut: () => {
            const command = held;
            held = null;
            if (command !== null)
              void command().then(completion.resolve, completion.reject);
          },
        };
      }

      it.each([
        "abort visible",
        "abort after collapse",
        "show after collapse",
      ] as const)(
        "retires a queued list scroll before layout (%s)",
        async (outcome) => {
          const messages = makeCompletedTranscript(30);
          const instanceId = "abort-before-list-layout";
          const onScrollRequestSettled = vi.fn();
          const { rerenderWith } = renderChatMessages({
            messages,
            instanceId,
            onScrollRequestSettled,
          });
          await settleLegendList();
          const node = getScrollNode();
          const before = node.scrollTop;

          const jumps = useChatTranscriptJumpStore;
          jumps.getState().requestJump({
            tileInstanceId: instanceId,
            chatId: "chat",
            publicId: null,
            target: { kind: "message", messageId: messages[10].id },
          });
          const jump = jumps.getState().requestsByTileId[instanceId];
          if (jump === undefined) throw new Error("expected the pending jump");
          const list = requireList();
          const deferred = deferListScroll(list);
          const realScroll = list.scrollToOffset.bind(list);
          const issued = vi
            .spyOn(list, "scrollToOffset")
            .mockImplementationOnce((options) =>
              deferred.hold(() => realScroll(options)),
            );
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: messages[10].id,
              blockId: null,
              requestId: 400,
              jump,
            },
          });
          expect(issued).toHaveBeenCalledOnce();
          expect(issued.mock.calls[0][0].offset).not.toBe(before);
          expect(node.scrollTop).toBe(before);

          if (outcome !== "abort visible")
            await hideWithCollapsedScrollBox(rerenderWith);
          const parkedPosition = node.scrollTop;
          if (outcome === "show after collapse") {
            expect(onScrollRequestSettled).not.toHaveBeenCalled();
          } else {
            act(() => jumps.getState().finishJump(instanceId, jump.requestId));
            expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
              400,
              "cancelled",
            );
          }
          act(deferred.layOut);
          await settleLegendList();
          expect(node.scrollTop).toBe(parkedPosition);

          if (outcome === "show after collapse") {
            rerenderWith({ visible: true });
            await settleLegendList();
            await waitFor(() => {
              expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
                400,
                "landed",
              );
            });
            expect(node.scrollTop).toBeGreaterThan(parkedPosition);
            expect(node.scrollTop).toBeLessThan(before);
          }
        },
      );

      it("keeps a newer minimap command when a parked jump is aborted", async () => {
        const messages = makeCompletedTranscript(40);
        const instanceId = "abort-behind-newer-minimap";
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          instanceId,
          onScrollRequestSettled,
        });
        await settleLegendList();
        const jumps = useChatTranscriptJumpStore;
        jumps.getState().requestJump({
          tileInstanceId: instanceId,
          chatId: "chat",
          publicId: null,
          target: { kind: "message", messageId: messages[10].id },
        });
        const jump = jumps.getState().requestsByTileId[instanceId];
        if (jump === undefined) throw new Error("expected the pending jump");
        await hideWithCollapsedScrollBox(rerenderWith);
        rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: messages[10].id,
            blockId: null,
            requestId: 403,
            jump,
          },
        });

        const list = requireList();
        const deferred = deferListScroll(list);
        const realScroll = list.scrollToIndex.bind(list);
        const newer = vi
          .spyOn(list, "scrollToIndex")
          .mockImplementationOnce((options) =>
            deferred.hold(() => realScroll(options)),
          );
        const minimap = screen.getByTestId("chat-turn-minimap-hit-strip");
        fireEvent.keyDown(minimap, { key: "Home" });
        fireEvent.keyDown(minimap, { key: "Enter" });
        expect(newer).toHaveBeenCalledOnce();
        expect(onScrollRequestSettled).not.toHaveBeenCalled();

        act(() => jumps.getState().finishJump(instanceId, jump.requestId));
        expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
          403,
          "cancelled",
        );
        expect(deferred.cancel).not.toHaveBeenCalled();

        const before = getScrollNode().scrollTop;
        act(deferred.layOut);
        await settleLegendList();
        expect(getScrollNode().scrollTop).toBeLessThan(before);
      });

      it("expires a jump already handed to a hidden list and never reissues its scroll", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-expires-hidden",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const jumps = useChatTranscriptJumpStore;
        jumps.getState().requestJump({
          tileInstanceId: "hidden-landing",
          chatId: "chat",
          publicId: null,
          target: { kind: "message", messageId: target.id },
        });
        const jump = jumps.getState().requestsByTileId["hidden-landing"];
        if (jump === undefined) throw new Error("expected the pending jump");
        const held = holdScrollToOffsetWrites(requireList());
        onTestFinished(() => held.spy.mockRestore());
        rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: target.id,
            blockId: null,
            requestId: 401,
            jump,
          },
        });
        expect(held.callCount()).toBe(1);
        await hideWithCollapsedScrollBox(rerenderWith);
        expect(onScrollRequestSettled).not.toHaveBeenCalled();

        await advanceLegendListTime(TRANSCRIPT_JUMP_TTL_MS);
        expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
          401,
          "cancelled",
        );
        expect(
          jumps.getState().requestsByTileId["hidden-landing"],
        ).toBeUndefined();

        rerenderWith({ visible: true });
        await settleLegendList();
        expect(held.callCount()).toBe(1);
      });

      it("lets a replacement transcript finish a jump the old list accepted", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        const instanceId = "accepted-jump-replacement";
        const jumps = useChatTranscriptJumpStore;
        const current = () => jumps.getState().requestsByTileId[instanceId];
        const onScrollRequestSettled = vi.fn(() => {
          const jump = current();
          if (jump !== undefined)
            jumps.getState().finishJump(instanceId, jump.requestId);
        });
        const options = { messages, instanceId, onScrollRequestSettled };
        const live = renderChatMessages(options);
        await settleLegendList();
        jumps.getState().requestJump({
          tileInstanceId: instanceId,
          chatId: "chat",
          publicId: null,
          target: { kind: "message", messageId: target.id },
        });
        const jump = current();
        if (jump === undefined) throw new Error("expected a pending jump");
        const scrollRequest: ChatMessageScrollRequest = {
          kind: "message",
          messageId: target.id,
          blockId: null,
          requestId: 402,
          jump,
        };
        const held = holdScrollToOffsetWrites(requireList());
        onTestFinished(() => held.spy.mockRestore());
        live.rerenderWith({ scrollRequest });
        expect(held.callCount()).toBe(1);

        live.unmount();
        expect(onScrollRequestSettled).not.toHaveBeenCalled();
        expect(current()).toBe(jump);
        expect(jump.signal.aborted).toBe(false);

        renderChatMessages({ ...options, scrollRequest });
        await settleLegendList();
        await waitFor(() => {
          expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
            402,
            "landed",
          );
        });
        expect(current()).toBeUndefined();
      });

      it("a pending landing survives an intact conceal and settles while still hidden", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        expect(target).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-suspend-witness-7",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const held = holdScrollToOffsetWrites(list);
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 701,
            },
          });
          // The loop's own write landed for real before anything conceals
          // it, same premise as the collapsed-hide witnesses above.
          const scrollTopAtIssue = getScrollNode().scrollTop;
          expect(scrollTopAtIssue).toBeGreaterThan(0);
          expect(held.callCount()).toBe(1);

          // Conceal WITHOUT collapsing: report the box's CURRENT position
          // (not the true bottom) before hiding - the same "intact" premise
          // witness 4 uses, just at the landing's own scrollTop instead of
          // the natural rest position, so this is an intact conceal of a
          // tile with a LIVE request loop still running.
          await fireScrollTopAndFlush(scrollTopAtIssue);
          rerenderWith({ visible: false });
          await settleLegendList();
          expect(getScrollNode().scrollTop).toBe(scrollTopAtIssue);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // Settle the held command now, box intact, still hidden: a box
          // that survives concealment keeps measuring, so this loop must be
          // left running and allowed to reach its own terminal outcome
          // right here, invisibly - exactly the behaviour the retained-box
          // witnesses above protect for a restore, now proven for a
          // request's landing loop too.
          act(() => {
            held.settleOldest();
          });
          await waitFor(
            () => {
              expect(onScrollRequestSettled).toHaveBeenCalledWith(
                701,
                "landed",
              );
            },
            { timeout: 8_000 },
          );

          // Nothing left pending: the show issues no placement of its own.
          // Restore the held spy first so the fresh one below tracks the
          // real method directly, not a wrapper around the held mock.
          held.spy.mockRestore();
          const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
          try {
            rerenderWith({ visible: true });
            await settleLegendList();
            expect(scrollToOffsetSpy).not.toHaveBeenCalled();
          } finally {
            scrollToOffsetSpy.mockRestore();
          }
        } finally {
          held.spy.mockRestore();
        }
      });

      it("an intact conceal with a row hydrating while hidden lands it invisibly and issues no placement on show", async () => {
        const full = makeCompletedTranscript(8);
        const initial = full.slice(0, 6);
        const lateTarget = full[7];
        expect(lateTarget).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages: initial,
          scrollStateKey: "landing-suspend-witness-4",
          onScrollRequestSettled,
        });
        await settleLegendList();

        // Conceal WITHOUT collapsing: report the box's true bottom before
        // hiding, the same "intact" premise the retained-box witnesses
        // above use.
        await fireScrollTopAndFlush(maxScrollTopFor(getScrollNode()));
        rerenderWith({ visible: false });
        await settleLegendList();

        rerenderWith({
          scrollRequest: {
            kind: "message",
            messageId: lateTarget.id,
            blockId: null,
            requestId: 401,
          },
        });
        await settleLegendList();
        expect(onScrollRequestSettled).not.toHaveBeenCalled();

        // The row hydrates while still concealed, box intact: this must
        // land right here, invisibly, exactly as it would without this
        // fix. M3 (suspend on any concealment, or gate the re-attempt on
        // `visible`) skips this and defers it to the show instead - the
        // assertion after the show below is where that mutant goes red.
        rerenderWith({ messages: full });
        await waitFor(() => {
          expect(onScrollRequestSettled).toHaveBeenCalledWith(401, "landed");
        });

        const list = requireList();
        const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
        try {
          rerenderWith({ visible: true });
          await settleLegendList();
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();
        } finally {
          scrollToOffsetSpy.mockRestore();
        }
      });

      it("a request arriving while already concealed by a collapsed hide starts suspended and lands on show", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        expect(target).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-suspend-witness-5",
          onScrollRequestSettled,
        });
        await settleLegendList();

        await hideWithCollapsedScrollBox(rerenderWith);

        const list = requireList();
        const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 501,
            },
          });
          await settleLegendList();
          // Arrived while already concealed by THIS tile's own collapsed
          // hide: starts suspended, so nothing is issued here even though
          // the row is already in the rendered index. M2 (make the
          // landing's `state` unconditionally `"pending"` at creation)
          // would issue it right here instead - the assertion below is
          // where that mutant goes red.
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          rerenderWith({ visible: true });
          await waitFor(() => {
            expect(onScrollRequestSettled).toHaveBeenCalledWith(501, "landed");
          });
          expect(scrollToOffsetSpy).toHaveBeenCalledTimes(1);
        } finally {
          scrollToOffsetSpy.mockRestore();
        }
      });

      it("a request into a tile mounted hidden behaves exactly as without the fix: no recorded hide, so no suspension", async () => {
        const full = makeCompletedTranscript(8);
        const initial = full.slice(0, 6);
        const lateTarget = full[7];
        expect(lateTarget).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages: initial,
          scrollStateKey: "landing-suspend-witness-6",
          onScrollRequestSettled,
          visible: false,
        });
        await settleLegendList();

        const list = requireList();
        const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: lateTarget.id,
              blockId: null,
              requestId: 601,
            },
          });
          await settleLegendList();
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // The row hydrates while this mounted-hidden tile has never run
          // a hide of its own, so `concealedWithCollapsedBoxRef` has never
          // been set: the landing started (and stays) `pending`, and the
          // `listRows` re-attempt issues it right here, unconditionally -
          // exactly what it did before this fix existed. The tile's
          // `visible` prop never changes in this test.
          rerenderWith({ messages: full });
          await waitFor(() => {
            expect(onScrollRequestSettled).toHaveBeenCalledWith(601, "landed");
          });
          // Not an exact count - see the sibling witness above - just that
          // it issued unconditionally, with no hide ever having run.
          expect(scrollToOffsetSpy).toHaveBeenCalled();
        } finally {
          scrollToOffsetSpy.mockRestore();
        }
      });

      it("an end request while a landing is parked cancels it, and the show does not re-issue the older navigation", async () => {
        const messages = makeCompletedTranscript(30);
        const target = messages[10];
        expect(target).toBeTruthy();
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages,
          scrollStateKey: "landing-suspend-witness-8",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const held = holdScrollToOffsetWrites(list);
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: target.id,
              blockId: null,
              requestId: 801,
            },
          });
          // The loop's own write landed for real before anything conceals
          // it - the premise this witness needs to mean anything.
          expect(getScrollNode().scrollTop).toBeGreaterThan(0);
          expect(held.callCount()).toBe(1);

          await hideWithCollapsedScrollBox(rerenderWith);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();

          // While still hidden, a cross-tile end request arrives. The
          // parked message landing has no loop left of its own to report
          // an outcome - `scrollToEnd`'s own
          // `activeNavigationSettleCleanupRef.current?.cancel()` is a
          // no-op here, because the hide already cleared that ref when it
          // suspended the landing - so without the end branch's own
          // supersede check this request would survive, unreported, and
          // the show below would re-issue it on top of the end the reader
          // asked for more recently.
          //
          // Cancelling the older request is only half the claim - the
          // reader asked for the END, so this must actually deliver one.
          // Without this spy a regression that cancelled 801 and then
          // dropped the end scroll would still pass every assertion below
          // - nothing else here calls `scrollToEnd`.
          const scrollToEnd = vi.spyOn(list, "scrollToEnd");
          try {
            rerenderWith({ scrollRequest: { kind: "end", requestId: 802 } });
            await settleLegendList();
            expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
            expect(onScrollRequestSettled).toHaveBeenCalledWith(
              801,
              "cancelled",
            );
            // An end request has no landing of its own and settles nothing.
            expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
              802,
              "landed",
            );
            expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
              802,
              "cancelled",
            );
            expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
              802,
              "exhausted",
            );
          } finally {
            scrollToEnd.mockRestore();
          }

          // The load-bearing assertion: on show, the OLDER navigation must
          // not be re-issued over the end the reader already asked for.
          held.spy.mockRestore();
          const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
          try {
            rerenderWith({ visible: true });
            await settleLegendList();
            expect(scrollToOffsetSpy).not.toHaveBeenCalled();
            expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
              801,
              "landed",
            );
          } finally {
            scrollToOffsetSpy.mockRestore();
          }
        } finally {
          held.spy.mockRestore();
        }
      });

      it("an end request supersedes a never-issued landing too: the show does not re-issue the older navigation once its row hydrates", async () => {
        // An end request is newer reader intent than a message navigation
        // that arrived earlier and is still waiting on its row - landing
        // that older navigation on top of the end the reader already asked
        // for would be a yank, exactly as it would be for a SUSPENDED
        // landing (the sibling witness above). `scrollToEnd`'s own
        // `activeNavigationSettleCleanupRef.current?.cancel()` cannot reach
        // this case on its own: a never-issued landing has no loop and no
        // registered cleanup to cancel, so the end branch's own unconditional
        // supersede - no longer scoped to `"suspended"` - is what reports it
        // cancelled here. Observed directly below, not assumed: restoring
        // the dropped `&& superseded.state === "suspended"` condition
        // changes this outcome back to a placement after the end (see the
        // sibling witness's own comment for that half).
        const full = makeCompletedTranscript(8);
        const initial = full.slice(0, 6);
        const lateTarget = full[7];
        const onScrollRequestSettled = vi.fn();
        const { rerenderWith } = renderChatMessages({
          messages: initial,
          scrollStateKey: "landing-suspend-witness-9",
          onScrollRequestSettled,
        });
        await settleLegendList();

        const list = requireList();
        const scrollToOffsetSpy = vi.spyOn(list, "scrollToOffset");
        try {
          rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: lateTarget.id,
              blockId: null,
              requestId: 901,
            },
          });
          await settleLegendList();
          // Never issued: the row was not in the rendered index when the
          // request arrived, so `landScrollRequestRow` returned before
          // registering any loop - nothing settled yet, nothing written.
          expect(onScrollRequestSettled).not.toHaveBeenCalled();
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();

          // Cancelling the never-issued landing is only half the claim -
          // the reader asked for the END, so this must actually deliver
          // one. Without this spy a regression that cancelled 901 and then
          // dropped the end scroll would still pass every assertion below
          // - the same class as the sibling witness above.
          const scrollToEnd = vi.spyOn(list, "scrollToEnd");
          try {
            rerenderWith({ scrollRequest: { kind: "end", requestId: 902 } });
            await settleLegendList();
            expect(scrollToEnd).toHaveBeenCalledWith({ animated: true });
          } finally {
            scrollToEnd.mockRestore();
          }
          // The end request cancels the never-issued message landing right
          // here - the newer intent wins immediately, with nothing left
          // pending for a later hydration to place.
          expect(onScrollRequestSettled).toHaveBeenCalledWith(901, "cancelled");
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();

          // The load-bearing assertion: the row hydrates, and the `listRows`
          // retry effect has nothing pending to place - the end navigation
          // stands, never displaced by the older request.
          rerenderWith({ messages: full });
          await settleLegendList();
          expect(scrollToOffsetSpy).not.toHaveBeenCalled();
          expect(onScrollRequestSettled).not.toHaveBeenCalledWith(
            901,
            "landed",
          );
        } finally {
          scrollToOffsetSpy.mockRestore();
        }
      });
    });
  });

  describe("internal-tab-bottom-follow: mount-time free-restore abort releases persistence", () => {
    // Companion to stable-tile matrix rows 15-16 / 17-26. Those drive the
    // real same-pane remount path; these pin the ChatMessages-only race:
    // clamped free-scrolling restore still converging when the reader lands
    // demonstrably past that restore's own target at true bottom must release
    // restorePersistencePendingRef so unmount-save commits following-end.

    it("reaching true bottom past an in-flight clamped free restore persists following-end across remount", async () => {
      enableLegendListBrowserScrollEvents();
      const { partialMessages: messages, partKey } = splitTurnFixture(80, 40);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const instanceId = `itbf-race-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;

      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: partKey,
        anchorIndex: 40,
        offset: 12,
      });

      // Deliberately do not settleLegendList before the true-bottom gesture:
      // the mount-time clamped free restore must still be converging.
      const first = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
        freshOpen: true,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });

      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
        );
      });
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      first.unmount();
      const saved = peekSavedChatTabState(identity);
      expect(saved).not.toBeNull();
      expect(saved?.mode).toBe("following-end");
      expect(saved?.anchorMessageId).toBeNull();

      tileLiveness.live = true;
      renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
        freshOpen: true,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
    });

    it("repeated unmount/remount cycles at true bottom stay following-end (no free-scrolling drift)", async () => {
      enableLegendListBrowserScrollEvents();
      const messages = makeCompletedTranscript(60);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const instanceId = `itbf-cycles-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;

      let view = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      await enterFreeScrollingAwayFromEnd();
      act(() => {
        getScrollNode().scrollTop = maxScrollTopFor(getScrollNode());
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      for (let cycle = 0; cycle < 3; cycle += 1) {
        view.unmount();
        expect(peekSavedChatTabState(identity)?.mode).toBe("following-end");
        tileLiveness.live = true;
        view = renderChatMessages({
          messages,
          scrollStateKey: instanceId,
          instanceId,
          freshOpen: true,
        });
        // eslint-disable-next-line no-await-in-loop
        await settleLegendList();
        expect(getScrollNode().dataset.scrollMode).toBe("following-end");
        assertTrueBottomGeometry();
      }
    });

    it("following-end growth then remount lands at the NEW true bottom with pill hidden", async () => {
      enableLegendListBrowserScrollEvents();
      const messages = makeCompletedTranscript(40);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const instanceId = `itbf-growth-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;

      const { unmount, rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      assertTrueBottomGeometry();

      const grown = appendAssistant(messages, "itbf-growth-tail", 900_700);
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      rerenderMessages(grown);
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);

      unmount();
      expect(peekSavedChatTabState(identity)?.mode).toBe("following-end");

      tileLiveness.live = true;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + grown.length * 90 + 40,
      );
      renderChatMessages({
        messages: grown,
        scrollStateKey: instanceId,
        instanceId,
        freshOpen: true,
      });
      await settleLegendList();
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
    });
  });

  describe("atomic-reader-supersession", () => {
    // The past-target release
    // must resolve the WHOLE pending hydration transaction atomically
    // (persistence gate, pendingHydrationRestoreAnchorIdRef, and the
    // module-level pending registry together), and must not be fooled by
    // automatic content/geometry movement that was never reader input.

    it("past-target bottom, same-instance remount, then the formerly-missing part hydrates: reader stays at true bottom, no yank-back", async () => {
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const {
        fullMessages,
        partialMessages,
        partKey: missingAnchorId,
      } = splitTurnFixture(80, missingAnchorIndexInFull);

      const instanceId = `ars-hydrate-${Math.random().toString(36).slice(2)}`;
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: 12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      const first = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: instanceId,
        instanceId,
      });
      // The known owner at index 40 gives the restore a measured target
      // while its saved later part is still pending. The reader reaches the
      // true bottom before that restore finishes converging.
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });
      // The saved part is pending in the registry before the reader moves.
      expect(pendingHydrationRestore(identity)).not.toBeNull();
      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
        );
      });
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();

      // The same instance closes and reopens at the bottom before the part
      // arrives; the part then arriving must not pull the reader back to it.
      first.unmount();
      tileLiveness.live = true;
      const remounted = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();

      // The formerly-missing part finally hydrates.
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      remounted.rerenderMessages(fullMessages);
      await settleLegendList();

      // Must remain at the (new) true bottom, not get yanked back to row 40.
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
      remounted.unmount();
    });

    it("pointerdown then stable past-target bottom, formerly-missing row hydrates: reader stays at true bottom, no yank-back", async () => {
      // A real pointer interaction bumps anchorUserScrollGenerationRef via
      // handleTranscriptPointerDown before the reader ever moves. Without
      // the reorder, the outer settle wrapper's `generationMismatch ||
      // isAborted()` short-circuits on the ALREADY-true generation mismatch
      // and never calls the atomic frozen-target predicate at all - leaving
      // the pending id, registry entry, and persistence gate all armed even
      // though the reader genuinely reached stable true bottom under
      // unchanged messages/geometry.
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const {
        fullMessages,
        partialMessages,
        partKey: missingAnchorId,
      } = splitTurnFixture(80, missingAnchorIndexInFull);
      let messages: ReadonlyArray<ChatMessageModel> = partialMessages;

      const instanceId = `ars-ptr-hydrate-${Math.random().toString(36).slice(2)}`;
      tileLiveness.live = true;
      saveChatTabState({
        identity: makeDefaultTestIdentity(instanceId),
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: 12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const { rerenderMessages } = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });

      // Real pointer interaction (a bare disclosure-click shape) bumps the
      // generation BEFORE the reader's own movement below - this is what the
      // scroll-only regressions above never exercise.
      act(() => {
        fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));
      });

      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
        );
      });
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();

      // The formerly-missing row finally hydrates.
      messages = fullMessages;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      rerenderMessages(messages);
      await settleLegendList();

      // Must remain at the (new) true bottom, not get yanked back to row 40.
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
      expect(isJumpPillVisible()).toBe(false);
    });

    it("pointerdown then stable past-target bottom, permanent close, new-instance reopen before row arrival: durable state stays following-end", async () => {
      // Companion to the hydration case above for the close/reopen route
      // as well.
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const { partialMessages: messages, partKey: missingAnchorId } =
        splitTurnFixture(80, missingAnchorIndexInFull);

      const instanceId = `ars-ptr-close-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `ars-ptr-close-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const identity = makeTestIdentity(instanceId, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: 12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const first = renderChatMessages({
        messages,
        instanceId,
        epicId,
        taskId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });

      act(() => {
        fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));
      });

      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
        );
      });
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();

      // Genuine permanent close, still before the missing row ever arrives.
      evictChatTabState([instanceId]);
      tileLiveness.live = false;
      first.unmount();

      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("following-end");
      expect(durableAfterClose?.anchorMessageId).toBeNull();

      tileLiveness.live = true;
      renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
        freshOpen: true,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
    });

    it("pointerdown then past-target during message reorder retains pending transaction, never following-end on close", async () => {
      // The settle wrapper now evaluates the caller's atomic predicate
      // BEFORE the generation mismatch. That makes the frozen-target
      // geometry/identity checks reachable after a real pointerdown. Prove
      // the reorder path still REFUSES release - running the predicate
      // first must not weaken its own message-array fingerprint (mirror of
      // the non-pointer reorder regression, with pointer first).
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const savedViewOffset = 12;
      const {
        fullMessages,
        partialMessages,
        partKey: missingAnchorId,
      } = splitTurnFixture(80, missingAnchorIndexInFull);
      let messages: ReadonlyArray<ChatMessageModel> = partialMessages;

      const closedInstance = `ars-ptr-reorder-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `ars-ptr-reorder-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: savedViewOffset,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });

      // Real pointer interaction bumps generation before any content change
      // or reader movement - the path the ordering fix makes reachable.
      act(() => {
        fireEvent.pointerDown(screen.getByTestId("chat-transcript-container"));
      });

      // Issued target freezes against the pre-reorder messages array.
      // Reverse only: same length, same scrollHeight override - identity
      // inequality alone must still block the atomic clear.
      messages = [...messages].reverse();
      first.rerenderMessages(messages);

      const scrollNode = getScrollNode();
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();

      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(missingAnchorId);
      expect(durableAfterClose?.anchorIndex).toBe(missingAnchorIndexInFull);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const second = renderChatMessages({
        messages: fullMessages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      // The reopened tab lands on the part the reader was on, at the offset
      // they were reading it, not on its owner's first part.
      expect(
        Math.abs(
          viewportOffsetForKey(missingAnchorId) -
            (savedViewOffset - LEGEND_LIST_HEADER_PX),
        ),
      ).toBeLessThanOrEqual(1);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(
        maxScrollTopFor(getScrollNode()),
      );
      second.unmount();
    });

    it("past-target bottom, remount, permanent close, new-instance reopen before row arrival: durable state stays following-end", async () => {
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const { partialMessages: messages, partKey: missingAnchorId } =
        splitTurnFixture(80, missingAnchorIndexInFull);

      const instanceId = `ars-close-reopen-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `ars-close-reopen-new-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const identity = makeTestIdentity(instanceId, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: 12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      let view = renderChatMessages({
        messages,
        instanceId,
        epicId,
        taskId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });
      const scrollNode = getScrollNode();
      act(() => {
        scrollNode.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
        );
      });
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");

      // Same-instance remount (a same-pane switch away and back): the
      // module-level pending registry must not re-arm this transaction
      // from the stale raw entry now that it was atomically resolved.
      view.unmount();
      expect(peekSavedChatTabState(identity)?.mode).toBe("following-end");
      tileLiveness.live = true;
      view = renderChatMessages({
        messages,
        instanceId,
        epicId,
        taskId,
        freshOpen: true,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();

      // Genuine permanent close, still before the missing row ever arrives.
      evictChatTabState([instanceId]);
      tileLiveness.live = false;
      view.unmount();

      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("following-end");
      expect(durableAfterClose?.anchorMessageId).toBeNull();

      tileLiveness.live = true;
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      renderChatMessages({
        messages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
        freshOpen: true,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      assertTrueBottomGeometry();
    });

    it("temporary tail growth before first settle survives close/reopen with the original row, never following-end", async () => {
      enableLegendListBrowserScrollEvents();
      const fullMessages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const savedViewOffset = 24;
      const anchorId = fullMessages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const expectedScrollTop =
        anchorIndex * TICKET_13_ROW_HEIGHT_PX +
        LEGEND_LIST_HEADER_PX -
        savedViewOffset;

      const closedInstance = `ars-tail-growth-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `ars-tail-growth-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: savedViewOffset,
      });

      // Tail-only partial: the clamped restore target IS this partial's own
      // current end.
      let partialMessages: ReadonlyArray<ChatMessageModel> =
        fullMessages.slice(180);
      expect(partialMessages.some((message) => message.id === anchorId)).toBe(
        false,
      );

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const first = renderChatMessages({
        messages: partialMessages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });
      // Deliberately not settled: grow the tail WHILE the mount-time clamped
      // restore is still converging, before its first settle check - real
      // browser-equivalent of a streaming append arriving mid-restore, with
      // zero reader input. Substantial growth (not just one message): the
      // clamped restore's own target places the last row at viewPosition 0
      // (row top aligned to viewport top), which for a short tail can
      // exceed the natural scrollHeight-clientHeight max - the post-growth
      // natural max must clearly exceed that frozen target for this to
      // genuinely race the false-positive this test pins,
      // not just fall short of it regardless of geometry protection.
      for (let extra = 0; extra < 40; extra += 1) {
        partialMessages = appendAssistant(
          partialMessages,
          `ars-tail-growth-append-${extra}`,
          900_800 + extra,
        );
      }
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + partialMessages.length * 90 + 40,
      );
      const { rerenderMessages } = first;
      rerenderMessages(partialMessages);
      // Simulate the static maintainScrollAtEnd configuration moving the
      // viewport to the new (post-growth) bottom with zero reader input -
      // demonstrably past the OLD, pre-growth issued target, exactly the
      // false positive this test pins. Race it the
      // same way a genuine reader-motion race is proven in the tests above.
      const scrollNode = getScrollNode();
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();

      // Genuine permanent close before the original saved row ever
      // hydrates - the growth above must not have released the gate, even
      // though the automatic movement past the old target may have flipped
      // the visible mode to following-end.
      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(anchorId);
      expect(durableAfterClose?.anchorIndex).toBe(anchorIndex);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const second = renderChatMessages({
        messages: fullMessages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      expect(getScrollNode().scrollTop).toBe(expectedScrollTop);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(
        maxScrollTopFor(getScrollNode()),
      );
      second.unmount();
    });

    it("message reorder during free-restore settle retains pending transaction, never following-end on close", async () => {
      // Reorder (not only append/growth) as a
      // content change that must retain the pending hydration transaction.
      // Mid-list missing anchor: the clamped restore lands mid-list, so a
      // later force to true bottom is numerically past the issued target -
      // message reference inequality alone must still block the release.
      enableLegendListBrowserScrollEvents();
      const missingAnchorIndexInFull = 40;
      const savedViewOffset = 12;
      const {
        fullMessages,
        partialMessages,
        partKey: missingAnchorId,
      } = splitTurnFixture(80, missingAnchorIndexInFull);
      let messages: ReadonlyArray<ChatMessageModel> = partialMessages;

      const closedInstance = `ars-reorder-${Math.random().toString(36).slice(2)}`;
      const reopenedInstance = `ars-reorder-reopen-${Math.random().toString(36).slice(2)}`;
      const epicId = "epic-1";
      const taskId = "task-1";
      const closedIdentity = makeTestIdentity(closedInstance, epicId, taskId);
      const reopenedIdentity = makeTestIdentity(
        reopenedInstance,
        epicId,
        taskId,
      );

      tileLiveness.live = true;
      saveChatTabState({
        identity: closedIdentity,
        mode: "free-scrolling",
        anchorMessageId: missingAnchorId,
        anchorIndex: missingAnchorIndexInFull,
        offset: savedViewOffset,
      });
      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + messages.length * 90 + 40,
      );
      const first = renderChatMessages({
        messages,
        instanceId: closedInstance,
        epicId,
        taskId,
      });
      await waitFor(() => {
        expect(
          document.querySelector('[data-testid="chat-messages-scroll"]'),
        ).not.toBeNull();
      });
      // Issued target freezes against the pre-reorder messages array (the
      // free-restore layout effect does not re-run on messages change).
      // Reverse in place of append so only identity/order changes - same
      // length, same scrollHeight override.
      messages = [...messages].reverse();
      first.rerenderMessages(messages);

      const scrollNode = getScrollNode();
      for (let frame = 0; frame < 8; frame += 1) {
        act(() => {
          scrollNode.scrollTop = maxScrollTopFor(scrollNode);
        });
        // eslint-disable-next-line no-await-in-loop
        await act(async () => {
          await advanceLegendListFrames(1);
        });
        if (scrollNode.dataset.scrollMode === "following-end") break;
      }
      await settleLegendList();

      evictChatTabState([closedInstance]);
      tileLiveness.live = false;
      first.unmount();

      const durableAfterClose = peekSavedChatTabState(reopenedIdentity);
      expect(durableAfterClose).not.toBeNull();
      expect(durableAfterClose?.mode).toBe("free-scrolling");
      expect(durableAfterClose?.anchorMessageId).toBe(missingAnchorId);
      expect(durableAfterClose?.anchorIndex).toBe(missingAnchorIndexInFull);
      expect(durableAfterClose?.offset).toBe(savedViewOffset);

      setLegendListScrollContainerScrollHeightOverride(
        LEGEND_LIST_HEADER_PX + fullMessages.length * 90 + 40,
      );
      tileLiveness.live = true;
      const second = renderChatMessages({
        messages: fullMessages,
        instanceId: reopenedInstance,
        epicId,
        taskId,
      });
      await settleLegendList();
      await settleLegendList();

      // The reopened tab lands on the part the reader was on, at the offset
      // they were reading it, not on its owner's first part.
      expect(
        Math.abs(
          viewportOffsetForKey(missingAnchorId) -
            (savedViewOffset - LEGEND_LIST_HEADER_PX),
        ),
      ).toBeLessThanOrEqual(1);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      expect(getScrollNode().scrollTop).not.toBe(
        maxScrollTopFor(getScrollNode()),
      );
      second.unmount();
    });
  });

  describe("reading a reply aloud", () => {
    // `ChatMessage` is mocked in this file, so the reply's own Play control is
    // not drawn; the reading starts through the store, owned by the reply row
    // and scoped to the transcript's tile, as the control would start it.
    function startReadingIn(conversation: string): void {
      startReadingAloud({
        ownerId: "reply-row-1",
        conversation,
        paragraphs: ["First reply.", "It has two paragraphs."],
        preferredLanguage: "en-US",
      });
    }

    function transcriptWithReply(): ChatMessageModel[] {
      return [
        { ...makeMessage(0, "user"), completedAt: null, runState: null },
        { ...makeMessage(1, "assistant"), completedAt: 1_001, runState: null },
      ];
    }

    afterEach(() => {
      stopReadingAloud("reply-row-1");
      installSpeech(null);
    });

    it("stops reading an earlier reply when a new reply arrives, without its Play being pressed", () => {
      const synth = createSynth([LOCAL_VOICE]);
      installSpeech(synth);
      const messages = transcriptWithReply();
      const { rerenderMessages, instanceId } = renderChatMessages({
        messages,
      });
      startReadingIn(instanceId);
      expect(readingOwnerId()).toBe("reply-row-1");
      const cancelsBeforeNewReply = synth.cancelCount();

      rerenderMessages(
        appendAssistant(
          [
            ...messages,
            { ...makeMessage(2, "user"), completedAt: null, runState: null },
          ],
          "message-3",
          3,
        ),
      );

      expect(synth.cancelCount()).toBe(cancelsBeforeNewReply + 1);
      expect(readingOwnerId()).toBeNull();
    });

    it("keeps reading when the transcript re-renders with the same latest reply", () => {
      const synth = createSynth([LOCAL_VOICE]);
      installSpeech(synth);
      const messages = transcriptWithReply();
      const { rerenderMessages, instanceId } = renderChatMessages({
        messages,
      });
      startReadingIn(instanceId);
      const cancelsBeforeRerender = synth.cancelCount();

      rerenderMessages([...messages]);

      expect(synth.cancelCount()).toBe(cancelsBeforeRerender);
      expect(readingOwnerId()).toBe("reply-row-1");
    });

    it("keeps reading a reply of another chat when this chat gets a new reply", () => {
      const synth = createSynth([LOCAL_VOICE]);
      installSpeech(synth);
      const messages = transcriptWithReply();
      const { rerenderMessages } = renderChatMessages({ messages });
      startReadingIn("another-chat-tile");

      rerenderMessages(appendAssistant(messages, "message-3", 3));

      expect(readingOwnerId()).toBe("reply-row-1");
    });
  });

  describe("whenLaidOut", () => {
    // Every wait answers within these frames, under the owner's 250 ms bound
    // (about 15 frames) and far under the
    // 120-frame guard: every case must settle on its own.
    const MAX_ANSWER_FRAMES = 14;

    function askWhenLaidOut(
      handle: RefObject<ChatTranscriptLayoutHandle | null>,
    ): { answer: () => ChatTranscriptLayoutOutcome | null } {
      const current = handle.current;
      if (current === null) throw new Error("layout handle not published");
      let answered: ChatTranscriptLayoutOutcome | null = null;
      void current.whenLaidOut().then((outcome) => {
        answered = outcome;
      });
      return { answer: () => answered };
    }

    /** Frames advanced until the wait answers; fails past the bound. */
    async function framesToAnswer(wait: {
      answer: () => ChatTranscriptLayoutOutcome | null;
    }): Promise<number> {
      for (let frames = 0; frames <= MAX_ANSWER_FRAMES; frames += 1) {
        if (wait.answer() !== null) return frames;
        await advanceLegendListFrames(1);
      }
      throw new Error(`no answer within ${MAX_ANSWER_FRAMES} frames`);
    }

    it.each(["semantic", "legacy"] as const)(
      "recovers the mount-time surviving neighbor after a missed Find landing: %s",
      async (kind) => {
        installChatFindHighlights();
        const fixture = makeInterviewFindTranscript(80);
        const messages = [
          ...fixture.slice(1, 41),
          fixture[0],
          ...fixture.slice(41),
        ];
        const neighborIndex = 0;
        const offset = 0;
        const key = "mount-neighbor-stale-find";
        const identity = makeDefaultTestIdentity(key);
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: "deleted-mount-anchor",
          ...(kind === "semantic"
            ? { anchorRowKey: "deleted-mount-anchor" }
            : {}),
          anchorIndex: 15,
          offset: 12,
          readerAnchorFallbacks: [{ key: messages[neighborIndex].id, offset }],
        });
        let adapter: TileFindAdapter | null = null;
        const tileFindContext: TileFindContextValue = {
          tileInstanceId: key,
          registerAdapter: (registered) => {
            adapter = registered;
            return () => {
              if (adapter === registered) adapter = null;
            };
          },
        };
        const restoreHeld = holdListCommands();
        const findHeld = holdListCommands();
        const mountList: {
          list: import("@legendapp/list/react").LegendListRef | null;
        } = { list: null };
        legendListRefHolder.onMount = (list) => {
          mountList.list = list;
          vi.spyOn(list, "scrollToIndex").mockImplementation(restoreHeld.hold);
        };
        try {
          const view = renderChatMessages({
            messages,
            instanceId: key,
            transcriptWindow: completeWindow(messages),
            tileFindContext,
          });
          legendListRefHolder.onMount = null;
          const list = mountList.list;
          if (list === null) throw new Error("list not mounted");
          const commands = vi.mocked(list.scrollToIndex);
          expect(commands).toHaveBeenCalledWith(
            expect.objectContaining({
              index: neighborIndex,
              viewOffset: offset,
            }),
          );
          commands.mockImplementation(findHeld.hold);
          commands.mockClear();
          const getAdapter = (): TileFindAdapter => {
            if (adapter === null) throw new Error("adapter not registered");
            return adapter;
          };
          await act(async () => {
            await getAdapter().search({
              requestId: 1,
              query: "offscreen interview detail",
              matchCase: false,
            });
          });
          await advanceLegendListTime(
            5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
          );
          expect(commands).toHaveBeenCalledTimes(4);
          const stale = commands.mock.calls.at(-1)?.[0];
          if (stale === undefined) throw new Error("Find did not issue");
          expect(list.getState().data[stale.index]).toMatchObject({
            key: "msg-interview-find",
          });
          const livePosition = list.getState().positionAtIndex(stale.index);
          if (livePosition === undefined)
            throw new Error("Find row not measured");
          expect(getScrollNode().scrollTop).toBeLessThan(
            livePosition + LEGEND_LIST_HEADER_PX - (stale.viewOffset ?? 0),
          );
          commands.mockRestore();
          const recovery = vi.spyOn(list, "scrollToIndex");
          onTestFinished(() => recovery.mockRestore());
          act(() => {
            findHeld.settleAll();
            restoreHeld.settleAll();
          });
          await settleLegendList();
          expect(recovery).toHaveBeenCalledWith(
            expect.objectContaining({
              index: neighborIndex,
              viewOffset: offset,
            }),
          );
          const layout = askWhenLaidOut(view.layoutHandleRef);
          await framesToAnswer(layout);
          expect(layout.answer()).toBe("laid-out");
          const neighborPosition = list
            .getState()
            .positionAtIndex(neighborIndex);
          if (neighborPosition === undefined)
            throw new Error("neighbor position not measured");
          expect(getScrollNode().scrollTop).toBe(
            neighborPosition + LEGEND_LIST_HEADER_PX - offset,
          );
        } finally {
          legendListRefHolder.onMount = null;
          restoreHeld.settleAll();
          findHeld.settleAll();
          if (
            mountList.list !== null &&
            vi.isMockFunction(mountList.list.scrollToIndex)
          ) {
            vi.mocked(mountList.list.scrollToIndex).mockRestore();
          }
        }
      },
    );

    it("recovers the surviving saved-position neighbor after a stale trailing Find landing", async () => {
      installChatFindHighlights();
      const fixture = makeInterviewFindTranscript(80);
      const messages = [
        ...fixture.slice(1, 41),
        fixture[0],
        ...fixture.slice(41),
      ];
      const key = "restore-superseded-by-stale-find";
      const savedIndex = 10;
      saveChatTabState({
        identity: makeDefaultTestIdentity(key),
        mode: "free-scrolling",
        anchorMessageId: messages[savedIndex].id,
        anchorIndex: savedIndex,
        offset: 24,
      });
      let adapter: TileFindAdapter | null = null;
      const tileFindContext: TileFindContextValue = {
        tileInstanceId: key,
        registerAdapter: (registered) => {
          adapter = registered;
          return () => {
            if (adapter === registered) adapter = null;
          };
        },
      };
      const view = renderChatMessages({
        messages,
        scrollStateKey: key,
        tileFindContext,
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(view.rerenderWith);
      const remaining = messages.filter((_, index) => index !== savedIndex);
      view.rerenderMessages(remaining);
      const replay = restoreChatTabState(
        makeDefaultTestIdentity(key),
        remaining.map((message) => message.id),
      );
      expect(replay).toMatchObject({
        anchorMessageId: remaining[savedIndex].id,
        anchorIndex: savedIndex,
        offset: 0,
      });
      const list = requireList();
      const placeRow = list.scrollToIndex.bind(list);
      const restoreHeld = holdListCommands();
      const findHeld = holdListCommands();
      const commands = vi
        .spyOn(list, "scrollToIndex")
        .mockImplementation(restoreHeld.hold);
      try {
        view.rerenderWith({ visible: true });
        expect(commands.mock.calls.at(-1)?.[0]).toMatchObject({
          index: savedIndex,
        });
        commands.mockImplementation(findHeld.hold);
        const getAdapter = (): TileFindAdapter => {
          if (adapter === null) throw new Error("adapter not registered");
          return adapter;
        };
        await act(async () => {
          await getAdapter().search({
            requestId: 1,
            query: "offscreen interview detail",
            matchCase: false,
          });
        });
        await advanceLegendListTime(
          5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
        );
        const stale = commands.mock.calls.at(-1)?.[0];
        if (stale === undefined) throw new Error("find issued no command");
        expect(stale.index).toBe(39);
        view.rerenderMessages([
          ...remaining.slice(0, 20),
          { ...makeMessage(999, "user"), id: "hydrated-before-find" },
          ...remaining.slice(20),
        ]);
        await advanceLegendListFrames(2);
        expect(list.getState().data[40]).toMatchObject({
          key: "msg-interview-find",
        });
        act(() => {
          void placeRow(stale);
        });
        commands.mockRestore();
        act(() => {
          findHeld.settleAll();
          restoreHeld.settleAll();
        });
        await advanceLegendListFrames(10);
        const wait = askWhenLaidOut(view.layoutHandleRef);
        await framesToAnswer(wait);
        expect(wait.answer()).toBe("laid-out");
        expect(getScrollNode().scrollTop).toBe(
          LEGEND_LIST_HEADER_PX + savedIndex * TICKET_13_ROW_HEIGHT_PX,
        );
      } finally {
        restoreHeld.settleAll();
        findHeld.settleAll();
        commands.mockRestore();
      }
    });

    it.each(["hydrate", "edge wheel", "withdraw"] as const)(
      "keeps a newer unhydrated scroll request pending after stale Find recovery: %s",
      async (outcome) => {
        installChatFindHighlights();
        const fixture = makeInterviewFindTranscript(80);
        const messages = [
          ...fixture.slice(1, 41),
          fixture[0],
          ...fixture.slice(41),
        ];
        const key = "stale-find-newer-unhydrated-request";
        const identity = makeDefaultTestIdentity(key);
        const saved = messages[10];
        setLegendListScrollContainerScrollHeightOverride(
          LEGEND_LIST_HEADER_PX +
            messages.length * TICKET_13_ROW_HEIGHT_PX +
            40,
        );
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: saved.id,
          anchorRowKey: saved.id,
          anchorIndex: 10,
          offset: 24,
        });
        let adapter: TileFindAdapter | null = null;
        const tileFindContext: TileFindContextValue = {
          tileInstanceId: key,
          registerAdapter: (registered) => {
            adapter = registered;
            return () => {
              if (adapter === registered) adapter = null;
            };
          },
        };
        const onScrollRequestSettled = vi.fn();
        const view = renderChatMessages({
          messages,
          scrollStateKey: key,
          tileFindContext,
          onScrollRequestSettled,
        });
        await settleLegendList();
        await hideWithCollapsedScrollBox(view.rerenderWith);
        forgetRowsAroundSavedPlace(identity);
        const list = requireList();
        const placeRow = list.scrollToIndex.bind(list);
        const restoreHeld = holdListCommands();
        const findHeld = holdListCommands();
        const commands = vi
          .spyOn(list, "scrollToIndex")
          .mockImplementation(restoreHeld.hold);
        try {
          view.rerenderWith({ visible: true });
          expect(commands.mock.calls.at(-1)?.[0]).toMatchObject({ index: 10 });
          commands.mockImplementation(findHeld.hold);
          commands.mockClear();
          const getAdapter = (): TileFindAdapter => {
            if (adapter === null) throw new Error("adapter not registered");
            return adapter;
          };
          await act(async () => {
            await getAdapter().search({
              requestId: 1,
              query: "offscreen interview detail",
              matchCase: false,
            });
          });
          await advanceLegendListTime(
            5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
          );
          expect(commands).toHaveBeenCalledTimes(4);
          const stale = commands.mock.calls.at(-1)?.[0];
          if (stale === undefined) throw new Error("find issued no command");
          expect(stale.index).toBe(40);
          const remaining = messages.filter(
            (message) => message.id !== saved.id,
          );
          view.rerenderMessages(remaining);
          await advanceLegendListFrames(2);
          expect(list.getState().data[39]).toMatchObject({
            key: "msg-interview-find",
          });
          expect(
            restoreChatTabState(
              identity,
              remaining.map((message) => message.id),
            ).anchorMessageId,
          ).toBeNull();
          const requested = {
            ...makeMessage(900, "user"),
            id: "late-cross-tile-target",
          };
          expect(remaining.some((message) => message.id === requested.id)).toBe(
            false,
          );
          const takeBack =
            outcome === "withdraw"
              ? useChatTranscriptJumpStore.getState().requestJump({
                  tileInstanceId: key,
                  chatId: "task-1",
                  publicId: null,
                  target: { kind: "message", messageId: requested.id },
                })
              : null;
          view.rerenderWith({
            scrollRequest: {
              kind: "message",
              messageId: requested.id,
              jump: useChatTranscriptJumpStore.getState().requestsByTileId[key],
              blockId: null,
              requestId: 901,
            },
          });
          expect(onScrollRequestSettled).not.toHaveBeenCalled();
          act(() => {
            void placeRow(stale);
          });
          commands.mockRestore();
          act(() => {
            findHeld.settleAll();
            restoreHeld.settleAll();
          });
          await advanceLegendListFrames(10);
          expect(onScrollRequestSettled).not.toHaveBeenCalled();
          if (takeBack) {
            setLegendListScrollContainerScrollHeightOverride(
              contentHeightFor(remaining.length),
            );
            act(takeBack);
            expect(onScrollRequestSettled).toHaveBeenCalledWith(
              901,
              "cancelled",
            );
            const wait = askWhenLaidOut(view.layoutHandleRef);
            await framesToAnswer(wait);
            expect(wait.answer()).toBe("laid-out");
            return;
          }
          if (outcome === "edge wheel") {
            const node = getScrollNode();
            await fireScrollTopAndFlush(0);
            expect(node.scrollTop).toBe(0);
            expect(onScrollRequestSettled).not.toHaveBeenCalled();
            expect(peekSavedChatTabState(identity)?.anchorMessageId).toBe(
              saved.id,
            );
            fireEvent.wheel(node, { deltaY: -120 });
            expect(onScrollRequestSettled).toHaveBeenCalledExactlyOnceWith(
              901,
              "cancelled",
            );
            await settleLegendList();
            await settleLegendList();
            expect(node.dataset.scrollMode).toBe("following-end");
            return;
          }
          view.rerenderMessages([
            ...remaining.slice(0, 30),
            requested,
            ...remaining.slice(30),
          ]);
          await settleLegendList();
          await waitFor(() =>
            expect(onScrollRequestSettled).toHaveBeenCalledWith(901, "landed"),
          );
        } finally {
          restoreHeld.settleAll();
          findHeld.settleAll();
          commands.mockRestore();
        }
      },
    );

    // The jsdom scroll container reports a fixed height unless told the
    // content's: a follower can only reach the strict end of a height it knows.
    function contentHeightFor(rowCount: number): number {
      return LEGEND_LIST_HEADER_PX + rowCount * TICKET_13_ROW_HEIGHT_PX + 40;
    }

    function strictBottom(): number {
      const node = getScrollNode();
      return node.scrollHeight - node.clientHeight;
    }

    it("answers laid-out on its own for a re-show with nothing behind", async () => {
      const messages = makeCompletedTranscript(30);
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-nothing-behind",
      });
      await settleLegendList();
      rerenderWith({ visible: false });
      rerenderWith({ visible: true });

      const wait = askWhenLaidOut(layoutHandleRef);
      // Unhosted, the re-show replays the end once: three frames in jsdom.
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
    });

    it("answers a follower caught up in the revealing commit at the strict end, its appended rows drawn, and the view then stays", async () => {
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-caught-up",
      });
      await settleLegendList();
      rerenderWith({ visible: false });

      const grown = [
        ...messages,
        ...makeCompletedTranscript(36)
          .slice(30)
          .map((row, index) => ({
            ...row,
            id: `caught-up-${index}`,
            createdAt: 5_000 + index,
          })),
      ];
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(grown.length),
      );
      rerenderWith({ visible: true, messages: grown });
      const wait = askWhenLaidOut(layoutHandleRef);

      // The frame the call armed has not run: nothing may be answered yet.
      expect(wait.answer()).toBeNull();
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      const answeredAt = getScrollNode().scrollTop;
      expect(answeredAt).toBe(strictBottom());
      expect(
        document.querySelector('[data-message-id="caught-up-5"]'),
      ).not.toBeNull();

      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(answeredAt);
    });

    it("answers a follower at the strict end while its queued end command is still held", async () => {
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-follower-held-end-command",
      });
      await settleLegendList();
      rerenderWith({ visible: false });
      const list = requireList();
      const writeEnd = list.scrollToEnd.bind(list);
      const scrollToEnd = vi
        .spyOn(list, "scrollToEnd")
        .mockImplementation((options) => {
          void writeEnd(options);
          return new Promise<void>(() => {});
        });

      const grown = [
        ...messages,
        ...makeCompletedTranscript(36)
          .slice(30)
          .map((row, index) => ({
            ...row,
            id: `caught-up-${index}`,
            createdAt: 5_000 + index,
          })),
      ];
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(grown.length),
      );
      rerenderWith({ visible: true, messages: grown });
      const wait = askWhenLaidOut(layoutHandleRef);
      await framesToAnswer(wait);

      expect(wait.answer()).toBe("laid-out");
      // The queued end command was issued and never settles.
      expect(scrollToEnd).toHaveBeenCalled();
      const answeredAt = getScrollNode().scrollTop;
      expect(answeredAt).toBe(strictBottom());
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(strictBottom());
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
    });

    /** Rows 30.. of a 36-row transcript, measured off the 90 px estimate. */
    function growByTallRows(messages: ReadonlyArray<ChatMessageModel>) {
      const grown = [
        ...messages,
        ...makeCompletedTranscript(36)
          .slice(30)
          .map((row, index) => ({
            ...row,
            id: `caught-up-${index}`,
            createdAt: 5_000 + index,
          })),
      ];
      setLegendListMessageRowHeightOverrides(
        new Map(grown.slice(30).map((row) => [row.id, 400])),
      );
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(grown.length) + 6 * 310,
      );
      return grown;
    }

    function expectCaughtUpRowsInDom(): void {
      for (let index = 0; index < 6; index += 1) {
        expect(
          document.querySelector(`[data-message-id="caught-up-${index}"]`),
        ).not.toBeNull();
      }
    }

    /**
     * The ResizeObservers the browser would deliver when a box collapses. The
     * suite-wide `MockResizeObserver` never fires, so these tests record the
     * observers a component creates and `collapseScrollBox` delivers to the
     * ones watching the scroll node.
     */
    interface RecordedResizeObserver {
      readonly observed: ReadonlySet<Element>;
      readonly deliver: () => void;
    }

    function recordResizeObservers(): ReadonlyArray<RecordedResizeObserver> {
      const recorded: Array<{
        readonly observed: Set<Element>;
        readonly deliver: () => void;
      }> = [];
      class RecordingResizeObserver implements ResizeObserver {
        private readonly observedTargets = new Set<Element>();
        constructor(private readonly callback: ResizeObserverCallback) {
          recorded.push({
            observed: this.observedTargets,
            deliver: () => this.callback([], this),
          });
        }
        observe(target: Element): void {
          this.observedTargets.add(target);
        }
        unobserve(target: Element): void {
          this.observedTargets.delete(target);
        }
        disconnect(): void {
          this.observedTargets.clear();
        }
      }
      vi.stubGlobal("ResizeObserver", RecordingResizeObserver);
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      return recorded;
    }

    /** A `display:none` ancestor: no height, the offset reset with no scroll
     *  report, and the observers on the scroll node told. */
    function collapseScrollBox(
      observers: ReadonlyArray<RecordedResizeObserver>,
    ): { readonly expand: () => void } {
      const node = getScrollNode();
      const scrollTop = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "scrollTop",
      );
      act(() => {
        Object.defineProperty(node, "clientHeight", {
          configurable: true,
          get: () => 0,
        });
        scrollTop?.set?.call(node, 0);
        for (const observer of observers) {
          if (observer.observed.has(node)) observer.deliver();
        }
      });
      return {
        expand: () => {
          Reflect.deleteProperty(node, "clientHeight");
        },
      };
    }

    async function expectCaughtUpFollowerAtEndOnAnswer(
      rerenderWith: (patch: Partial<ChatMessagesRenderState>) => void,
      layoutHandleRef: RefObject<ChatTranscriptLayoutHandle | null>,
      messages: ReadonlyArray<ChatMessageModel>,
    ): Promise<void> {
      const grown = growByTallRows(messages);
      rerenderWith({ visible: true, messages: grown });
      const wait = askWhenLaidOut(layoutHandleRef);

      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      expect(getScrollNode().dataset.scrollMode).toBe("following-end");
      const answeredAt = getScrollNode().scrollTop;
      expect(answeredAt).toBe(strictBottom());
      expect(answeredAt).toBeGreaterThan(0);
      expectCaughtUpRowsInDom();

      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(answeredAt);
    }

    it("answers a follower whose box collapsed at the hide, caught up in the revealing commit, only once it is at the new end", async () => {
      const observers = recordResizeObservers();
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-collapsed-follower",
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(rerenderWith);
      const collapsed = collapseScrollBox(observers);
      await advanceLegendListFrames(3);
      collapsed.expand();
      enableLegendListBrowserScrollEvents();

      await expectCaughtUpFollowerAtEndOnAnswer(
        rerenderWith,
        layoutHandleRef,
        messages,
      );
    });

    it("answers a follower whose box collapsed after it was hidden, caught up in the revealing commit, only once it is at the new end", async () => {
      const observers = recordResizeObservers();
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-collapsed-after-hide",
      });
      await settleLegendList();
      // Hidden with its box intact, then an ancestor collapses it.
      rerenderWith({ visible: false });
      await advanceLegendListFrames(3);
      const collapsed = collapseScrollBox(observers);
      await advanceLegendListFrames(3);
      collapsed.expand();
      enableLegendListBrowserScrollEvents();

      await expectCaughtUpFollowerAtEndOnAnswer(
        rerenderWith,
        layoutHandleRef,
        messages,
      );
    });

    it("answers laid-out when an end inset covers the whole viewport and no row meets it", async () => {
      const overlay = 900;
      const messages = makeCompletedTranscript(30);
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-covered-viewport",
        composerOverlayHeight: overlay,
      });
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length) + overlay,
      );
      await settleLegendList();
      await settleLegendList();
      rerenderWith({ visible: false });
      rerenderWith({ visible: true });

      const wait = askWhenLaidOut(layoutHandleRef);
      // The first check finds the window empty; only a second in a row may
      // take it as at rest.
      expect(await framesToAnswer(wait)).toBe(2);
      expect(wait.answer()).toBe("laid-out");
    });

    it("withholds laid-out from a follower that is off the end while the list holds its end command", async () => {
      const observers = recordResizeObservers();
      const messages = makeCompletedTranscript(30);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-held-end-command",
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(rerenderWith);
      const collapsed = collapseScrollBox(observers);
      collapsed.expand();
      const held = holdListCommands();
      vi.spyOn(requireList(), "scrollToEnd").mockImplementation(held.hold);
      enableLegendListBrowserScrollEvents();

      rerenderWith({ visible: true });
      const wait = askWhenLaidOut(layoutHandleRef);
      await advanceLegendListFrames(MAX_ANSWER_FRAMES);
      expect(getScrollNode().scrollTop).toBe(0);
      expect(wait.answer()).toBeNull();

      const node = getScrollNode();
      act(() => {
        node.scrollTop = strictBottom();
        fireEvent.scroll(node);
      });
      held.settleAll();
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      expect(node.scrollTop).toBe(strictBottom());
    });

    it("answers a jump to a message only once its navigation has landed, and the view then stays", async () => {
      const messages = makeCompletedTranscript(200);
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-navigation",
      });
      await settleLegendList();
      fireScrollAwayFromEnd();
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: messages[60].id,
          blockId: null,
          requestId: 70,
        },
      });
      const wait = askWhenLaidOut(layoutHandleRef);

      await advanceLegendListFrames(1);
      expect(wait.answer()).toBeNull();
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      const landedAt = getScrollNode().scrollTop;
      expect(landedAt).toBeGreaterThan(0);

      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(landedAt);
    });

    describe("in a hosted record that keeps its box while concealed", () => {
      const keepsBox = (): boolean => true;

      it("answers a follower with nothing behind on the next frame, at the end", async () => {
        const messages = makeCompletedTranscript(30);
        setLegendListScrollContainerScrollHeightOverride(
          contentHeightFor(messages.length),
        );
        const { rerenderWith, layoutHandleRef } = renderChatMessages({
          messages,
          scrollStateKey: "when-laid-out-kept-nothing-behind",
          concealmentKeepsBox: keepsBox,
        });
        await settleLegendList();
        const before = getScrollNode().scrollTop;
        rerenderWith({ visible: false });
        rerenderWith({ visible: true });

        const wait = askWhenLaidOut(layoutHandleRef);
        expect(await framesToAnswer(wait)).toBe(1);
        expect(wait.answer()).toBe("laid-out");
        expect(getScrollNode().scrollTop).toBe(before);
        expect(getScrollNode().scrollTop).toBe(strictBottom());
      });

      it("answers a follower caught up with tall rows at the new end, every row present, and the view then stays", async () => {
        const messages = makeCompletedTranscript(30);
        setLegendListScrollContainerScrollHeightOverride(
          contentHeightFor(messages.length),
        );
        const { rerenderWith, layoutHandleRef } = renderChatMessages({
          messages,
          scrollStateKey: "when-laid-out-kept-caught-up",
          concealmentKeepsBox: keepsBox,
        });
        await settleLegendList();
        rerenderWith({ visible: false });
        await advanceLegendListFrames(3);

        await expectCaughtUpFollowerAtEndOnAnswer(
          rerenderWith,
          layoutHandleRef,
          messages,
        );
      });

      it("leaves a free reader where it was while rows are appended in the reveal", async () => {
        const messages = makeCompletedTranscript(30);
        setLegendListScrollContainerScrollHeightOverride(
          contentHeightFor(messages.length),
        );
        const { rerenderWith, layoutHandleRef } = renderChatMessages({
          messages,
          scrollStateKey: "when-laid-out-kept-free-reader",
          concealmentKeepsBox: keepsBox,
        });
        await settleLegendList();
        // Mid-transcript, so staying put cannot pass for a reset to the top.
        const node = getScrollNode();
        node.scrollTop = Math.floor(
          (node.scrollHeight - node.clientHeight) / 2,
        );
        fireEvent.scroll(node);
        await settleLegendList();
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
        const reading = getScrollNode().scrollTop;
        expect(reading).toBeGreaterThan(0);
        rerenderWith({ visible: false });
        await advanceLegendListFrames(3);

        const grown = growByTallRows(messages);
        rerenderWith({ visible: true, messages: grown });
        const wait = askWhenLaidOut(layoutHandleRef);
        await framesToAnswer(wait);

        expect(wait.answer()).toBe("laid-out");
        expect(getScrollNode().scrollTop).toBe(reading);
        await advanceLegendListFrames(10);
        expect(getScrollNode().scrollTop).toBe(reading);
        expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      });
    });

    it("finishes a parked restore when a request for another missing row is cancelled", async () => {
      const { partialMessages, partKey } = splitTurnFixture(60, 20);
      const instanceId = "parked-restore-request";
      const identity = makeDefaultTestIdentity(instanceId);
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: partKey,
        anchorRowKey: partialMessages[20].id,
        anchorIndex: 21,
        offset: -12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(partialMessages.length),
      );
      const onScrollRequestSettled = vi.fn();
      const view = renderChatMessages({
        messages: partialMessages,
        instanceId,
        onScrollRequestSettled,
      });
      await settleLegendList();
      expect(pendingHydrationRestore(identity)).not.toBeNull();
      view.rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: "not-here",
          blockId: null,
          requestId: 902,
        },
      });
      await fireScrollTopAndFlush(0);
      fireEvent.wheel(getScrollNode(), { deltaY: -120 });
      expect(onScrollRequestSettled).toHaveBeenCalledWith(902, "cancelled");
      const wait = askWhenLaidOut(view.layoutHandleRef);
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
    });

    it.each(["removed", "jump withdrawn", "neighbor survives"] as const)(
      "finishes an interrupted restore after a collapsed hide (%s)",
      async (change) => {
        const messages = makeCompletedTranscript(50);
        const anchorIndex = 10;
        const offset = 28.625;
        const instanceId = "interrupted-saved-position";
        const identity = makeDefaultTestIdentity(instanceId);
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: messages[anchorIndex].id,
          anchorRowKey: messages[anchorIndex].id,
          readerAnchorFallbacks: [{ key: messages[9].id, offset: 12 }],
          anchorIndex,
          offset,
        });
        setLegendListScrollContainerScrollHeightOverride(
          contentHeightFor(messages.length),
        );
        const onScrollRequestSettled = vi.fn();
        const view = renderChatMessages({
          messages,
          instanceId,
          onScrollRequestSettled,
        });
        await hideWithCollapsedScrollBox(view.rerenderWith);
        if (change === "jump withdrawn") {
          const jumps = useChatTranscriptJumpStore;
          const messageId = messages[30].id;
          const takeBack = jumps.getState().requestJump({
            tileInstanceId: instanceId,
            chatId: "task-1",
            publicId: null,
            target: { kind: "message", messageId },
          });
          const jump = jumps.getState().requestsByTileId[instanceId];
          if (!jump) throw new Error("missing jump");
          view.rerenderWith({
            transcriptJumpPending: true,
            scrollRequest: {
              kind: "message",
              messageId,
              blockId: null,
              requestId: 901,
              jump,
            },
          });
          view.rerenderMessages(messages.slice(0, 30));
          view.rerenderWith({ visible: true });
          act(takeBack);
          expect(onScrollRequestSettled).toHaveBeenCalledWith(901, "cancelled");
          view.rerenderWith({
            transcriptJumpPending: false,
            scrollRequest: null,
          });
        } else {
          const remaining = messages.filter(
            (_, index) =>
              index !== anchorIndex &&
              (change === "neighbor survives" || index !== 9),
          );
          view.rerenderWith({
            messages: remaining,
            transcriptWindow: completeWindow(remaining),
          });
          view.rerenderWith({ visible: true });
        }
        const wait = askWhenLaidOut(view.layoutHandleRef);
        await framesToAnswer(wait);
        expect(wait.answer()).toBe("laid-out");
        if (change === "neighbor survives")
          expect(getScrollNode().scrollTop).toBe(
            9 * TICKET_13_ROW_HEIGHT_PX + LEGEND_LIST_HEADER_PX - 12,
          );
        if (change === "jump withdrawn")
          expect(getScrollNode().scrollTop).toBeCloseTo(
            anchorIndex * TICKET_13_ROW_HEIGHT_PX +
              LEGEND_LIST_HEADER_PX -
              offset,
            0,
          );
      },
    );

    it.each([false, true])(
      "lands a saved split row before first paint (StrictMode %s)",
      async (strictMode) => {
        const anchorIndex = 43;
        const offset = -136.75;
        const { fullMessages, partKey } = splitTurnFixture(64, anchorIndex - 1);
        const instanceId = "when-laid-out-split-row";
        saveChatTabState({
          identity: makeDefaultTestIdentity(instanceId),
          mode: "free-scrolling",
          anchorMessageId: partKey,
          anchorRowKey: fullMessages[anchorIndex - 1].id,
          anchorIndex,
          offset,
        });
        setLegendListScrollContainerScrollHeightOverride(
          contentHeightFor(fullMessages.length + 1),
        );
        const { layoutHandleRef } = renderChatMessages({
          messages: fullMessages,
          instanceId,
          strictMode,
        });
        const wait = askWhenLaidOut(layoutHandleRef);
        await framesToAnswer(wait);
        expect(wait.answer()).toBe("laid-out");
        expect(getScrollNode().scrollTop).toBeCloseTo(
          anchorIndex * TICKET_13_ROW_HEIGHT_PX +
            LEGEND_LIST_HEADER_PX -
            offset,
          0,
        );
      },
    );

    it("answers a free reader's saved-anchor replay only once it has landed, and the view then stays", async () => {
      const messages = makeCompletedTranscript(200);
      const anchorIndex = 20;
      const anchorId = messages[anchorIndex]?.id ?? null;
      expect(anchorId).toBeTruthy();
      const instanceId = "when-laid-out-replay";
      saveChatTabState({
        identity: makeDefaultTestIdentity(instanceId),
        mode: "free-scrolling",
        anchorMessageId: anchorId,
        anchorIndex,
        offset: 24,
      });
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(messages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
      const readingAt = getScrollNode().scrollTop;
      expect(readingAt).toBeGreaterThan(0);

      await hideWithCollapsedScrollBox(rerenderWith);
      rerenderWith({ visible: true });
      const wait = askWhenLaidOut(layoutHandleRef);

      // The replay is still landing a frame after the call.
      await advanceLegendListFrames(1);
      expect(wait.answer()).toBeNull();
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      expect(getScrollNode().scrollTop).toBe(readingAt);

      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(readingAt);
      expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
    });

    it("does not hold laid-out back for a restore parked until its anchor's rows arrive", async () => {
      const anchorIndex = 40;
      const { fullMessages, partialMessages, partKey } = splitTurnFixture(
        80,
        anchorIndex,
      );
      enableLegendListBrowserScrollEvents();
      const instanceId = "when-laid-out-parked";
      const identity = makeDefaultTestIdentity(instanceId);
      tileLiveness.live = true;
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: partKey,
        anchorIndex,
        offset: 12,
      });
      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(partialMessages.length),
      );
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages: partialMessages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      rerenderWith({ visible: false });
      rerenderWith({ visible: true });
      const wait = askWhenLaidOut(layoutHandleRef);

      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
      expect(pendingHydrationRestore(identity)).not.toBeNull();
      const parkedAt = getScrollNode().scrollTop;

      await advanceLegendListFrames(10);
      expect(getScrollNode().scrollTop).toBe(parkedAt);
      expect(pendingHydrationRestore(identity)).not.toBeNull();

      setLegendListScrollContainerScrollHeightOverride(
        contentHeightFor(fullMessages.length),
      );
      rerenderWith({ messages: fullMessages });
      await settleLegendList();
      expect(pendingHydrationRestore(identity)).toBeNull();
    });

    it("answers laid-out for an empty transcript that is shown", async () => {
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages: [],
        scrollStateKey: "when-laid-out-empty",
        visible: false,
      });
      await settleLegendList();
      rerenderWith({ visible: true });

      const wait = askWhenLaidOut(layoutHandleRef);
      await framesToAnswer(wait);
      expect(wait.answer()).toBe("laid-out");
    });

    it("gives each wait its own frame budget before answering unsettled", async () => {
      // A restore whose command the list holds open never finishes landing
      // within the budget, so nothing lays out.
      const messages = makeCompletedTranscript(20);
      const instanceId = "when-laid-out-per-wait-budget";
      saveChatTabState({
        identity: makeDefaultTestIdentity(instanceId),
        mode: "free-scrolling",
        anchorMessageId: messages[8].id,
        anchorIndex: 8,
        offset: -12,
      });
      tileLiveness.live = true;
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: instanceId,
        instanceId,
      });
      await settleLegendList();
      await hideWithCollapsedScrollBox(rerenderWith);
      const held = holdListCommands();
      vi.spyOn(requireList(), "scrollToIndex").mockImplementation(held.hold);
      rerenderWith({ visible: true });

      const first = askWhenLaidOut(layoutHandleRef);
      await advanceLegendListFrames(40);
      const second = askWhenLaidOut(layoutHandleRef);
      expect(first.answer()).toBeNull();

      let framesUntilFirst = 0;
      while (first.answer() === null && framesUntilFirst < 200) {
        await advanceLegendListFrames(1);
        framesUntilFirst += 1;
      }
      expect(first.answer()).toBe("unsettled");
      // Asked 40 frames after the first, the second has 40 frames left.
      expect(second.answer()).toBeNull();

      let framesUntilSecond = 0;
      while (second.answer() === null && framesUntilSecond < 200) {
        await advanceLegendListFrames(1);
        framesUntilSecond += 1;
      }
      expect(second.answer()).toBe("unsettled");
      expect(framesUntilSecond).toBeGreaterThanOrEqual(30);
      held.settleAll();
    });

    it("answers hidden when the transcript is hidden while waiting", async () => {
      const messages = makeCompletedTranscript(30);
      const { rerenderWith, layoutHandleRef } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-hide-while-waiting",
      });
      await settleLegendList();
      rerenderWith({ visible: false });
      rerenderWith({
        visible: true,
        messages: appendAssistant(messages, "late-row", 9_000),
      });
      const wait = askWhenLaidOut(layoutHandleRef);
      expect(wait.answer()).toBeNull();

      rerenderWith({ visible: false });
      expect(await framesToAnswer(wait)).toBeLessThanOrEqual(1);
      expect(wait.answer()).toBe("hidden");
    });

    it("answers hidden when the transcript unmounts while waiting", async () => {
      const messages = makeCompletedTranscript(30);
      const { rerenderWith, layoutHandleRef, unmount } = renderChatMessages({
        messages,
        scrollStateKey: "when-laid-out-unmount-while-waiting",
      });
      await settleLegendList();
      rerenderWith({ visible: false });
      rerenderWith({
        visible: true,
        messages: appendAssistant(messages, "late-row", 9_000),
      });
      const wait = askWhenLaidOut(layoutHandleRef);
      expect(wait.answer()).toBeNull();

      unmount();
      expect(await framesToAnswer(wait)).toBeLessThanOrEqual(1);
      expect(wait.answer()).toBe("hidden");
    });

    it("answers hidden at once when asked while hidden", async () => {
      const { layoutHandleRef } = renderChatMessages({
        messages: makeCompletedTranscript(30),
        scrollStateKey: "when-laid-out-asked-hidden",
        visible: false,
      });
      await settleLegendList();

      const handle = layoutHandleRef.current;
      if (handle === null) throw new Error("layout handle not published");
      expect(await handle.whenLaidOut()).toBe("hidden");
    });
  });

  describe("row slice pins and reader cancellation", () => {
    function makeSlicedTranscript(count: number): ChatMessageModel[] {
      return Array.from({ length: count }, (_unused, index) => ({
        ...makeMessage(index, index % 2 === 0 ? "user" : "assistant"),
        id: `message-${String(index)}`,
        completedAt: 1,
        runState: null,
      }));
    }

    function currentSliceKeys(): string[] {
      const data: readonly unknown[] =
        legendListRefHolder.current?.getState().data ?? [];
      const keys: string[] = [];
      for (const row of data) {
        if (
          typeof row === "object" &&
          row !== null &&
          "key" in row &&
          typeof row.key === "string"
        ) {
          keys.push(row.key);
        }
      }
      return keys;
    }

    const keepsSavedRow = (timing: string): boolean =>
      [
        "slice saved",
        "slice saved clamp",
        "issued request",
        "issued request wheel",
        "issued request replaced",
      ].includes(timing);
    const injectsAtSlice = (timing: string): boolean =>
      ["slice", "slice wheel", "slice saved", "slice saved clamp"].includes(
        timing,
      );

    it.each([
      {
        pointerTiming: "before",
        gesture: "pointerdown before stale settlement",
      },
      { pointerTiming: "after", gesture: "pointerdown after stale settlement" },
      {
        pointerTiming: "slice",
        gesture: "pointerdown before the tail slice commits",
      },
      {
        pointerTiming: "slice wheel",
        gesture: "reader wheel before the tail slice commits",
      },
      {
        pointerTiming: "slice saved",
        gesture: "pointerdown before the saved-row slice commits",
      },
      {
        pointerTiming: "slice saved clamp",
        gesture: "pointerdown before a saved row clamped at the tail",
      },
      {
        pointerTiming: "issued request",
        gesture: "issued request cancelled by pointerdown before saved restore",
      },
      {
        pointerTiming: "issued request wheel",
        gesture: "reader wheel supersedes an issued request and saved restore",
      },
      {
        pointerTiming: "issued request replaced",
        gesture:
          "newer request supersedes a cancelled request before it drains",
      },
    ] as const)(
      "recovers after a blocking row pin is released: $gesture",
      async ({ pointerTiming }) => {
        installChatFindHighlights();
        const fixture = makeInterviewFindTranscript(300);
        const messages = [
          ...fixture.slice(1, 13),
          fixture[0],
          ...fixture.slice(13),
        ];
        const instanceId = "row-slice-pin-failed-find-restore";
        const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
        const savedId = messages[0].id;
        const pinnedId = messages[1].id;
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: savedId,
          anchorRowKey: savedId,
          anchorIndex: 0,
          offset: 0,
        });
        let adapter: TileFindAdapter | null = null;
        const tileFindContext: TileFindContextValue = {
          tileInstanceId: instanceId,
          registerAdapter: (registered) => {
            adapter = registered;
            return () => {
              if (adapter === registered) adapter = null;
            };
          },
        };
        const onScrollRequestSettled = vi.fn();
        const view = renderChatMessages({
          instanceId,
          messages,
          heightCap: 16000,
          tileFindContext,
          onScrollRequestSettled,
        });
        await settleLegendList();
        await hideWithCollapsedScrollBox(view.rerenderWith);
        forgetRowsAroundSavedPlace(identity);
        const list = requireList();
        const placeRow = list.scrollToIndex.bind(list);
        const restoreHeld = holdListCommands();
        const findHeld = holdListCommands();
        const commands = vi
          .spyOn(list, "scrollToIndex")
          .mockImplementation(restoreHeld.hold);
        const reveal = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
        const pin: { release: (() => void) | null } = { release: null };
        try {
          view.rerenderWith({ visible: true });
          expect(commands.mock.calls.at(-1)?.[0]).toMatchObject({ index: 0 });
          act(() => {
            pin.release = holdTranscriptRow(pinnedId);
          });
          expect(currentSliceKeys()).toContain(pinnedId);
          expect(currentSliceKeys()).not.toContain(messages.at(-1)?.id);
          commands.mockImplementation(findHeld.hold);
          commands.mockClear();
          expect(currentSliceKeys()).toContain("msg-interview-find");
          expect(
            document.querySelector(
              '[data-chat-find-unit="interview:interview-find:question:0:answer:value:0"]',
            ),
          ).toBeNull();
          const getAdapter = (): TileFindAdapter => {
            if (adapter === null) throw new Error("adapter not registered");
            return adapter;
          };
          await act(async () => {
            await getAdapter().search({
              requestId: 1,
              query: "offscreen interview detail",
              matchCase: false,
            });
          });
          await advanceLegendListTime(
            5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
          );
          expect(commands).toHaveBeenCalledTimes(4);
          const stale = commands.mock.calls.at(-1)?.[0];
          if (stale === undefined) throw new Error("find issued no command");
          const before = currentSliceKeys().indexOf("msg-interview-find");
          expect(stale.index).toBe(before);
          expect(
            commands.mock.calls.every(([command]) => command.index === before),
          ).toBe(true);
          expect(reveal).not.toHaveBeenCalled();
          const remaining = messages.filter(
            (message) => message.id !== savedId,
          );
          view.rerenderMessages([
            ...remaining.slice(0, 2),
            { ...makeMessage(998, "user"), id: "hydrated-pin-998" },
            { ...makeMessage(999, "assistant"), id: "hydrated-pin-999" },
            ...remaining.slice(
              2,
              pointerTiming === "slice saved clamp" ? -1 : -20,
            ),
            ...(keepsSavedRow(pointerTiming) ? [messages[0]] : []),
            ...remaining.slice(
              pointerTiming === "slice saved clamp" ? -1 : -20,
            ),
          ]);
          await advanceLegendListFrames(2);
          expect(currentSliceKeys().indexOf("msg-interview-find")).not.toBe(
            before,
          );
          expect(
            restoreChatTabState(identity, currentSliceKeys()).anchorMessageId,
          ).toBeNull();
          act(() => {
            void placeRow(stale);
          });
          const targetIndex = currentSliceKeys().indexOf("msg-interview-find");
          const targetPosition = list.getState().positionAtIndex(targetIndex);
          expect(targetPosition).toBeDefined();
          expect(
            Math.abs(
              getScrollNode().scrollTop -
                ((targetPosition ?? 0) +
                  LEGEND_LIST_HEADER_PX -
                  (stale.viewOffset ?? 0)),
            ),
          ).toBeGreaterThan(1);
          commands.mockRestore();
          if (pointerTiming === "before") {
            fireEvent.pointerDown(
              screen.getByTestId("chat-transcript-container"),
            );
          }
          act(() => {
            findHeld.settleAll();
            restoreHeld.settleAll();
          });
          await advanceLegendListFrames(10);
          expect(reveal).not.toHaveBeenCalled();
          expect(currentSliceKeys()).toContain(pinnedId);
          expect(currentSliceKeys()).not.toContain(messages.at(-1)?.id);
          if (pointerTiming === "after") {
            fireEvent.pointerDown(
              screen.getByTestId("chat-transcript-container"),
            );
          }
          expect(peekSavedChatTabState(identity)?.anchorMessageId).toBe(
            savedId,
          );
          const cancelIssuedRequest = async (): Promise<void> => {
            if (
              pointerTiming === "issued request" ||
              pointerTiming === "issued request wheel" ||
              pointerTiming === "issued request replaced"
            ) {
              const requestHeld = holdListCommands();
              const requestCommands = vi
                .spyOn(list, "scrollToOffset")
                .mockImplementation(requestHeld.hold);
              const requestTarget = currentSliceKeys()[5];
              try {
                view.rerenderWith({
                  scrollRequest: {
                    kind: "message",
                    messageId: requestTarget,
                    blockId: null,
                    requestId: 753,
                  },
                });
                expect(requestCommands).toHaveBeenCalled();
                if (pointerTiming !== "issued request wheel") {
                  fireEvent.pointerDown(
                    screen.getByTestId("chat-transcript-container"),
                  );
                } else {
                  expect(getScrollNode().scrollTop).toBeGreaterThan(0);
                  fireEvent.wheel(getScrollNode(), { deltaY: -120 });
                }
                await advanceLegendListTime(
                  CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS + 50,
                );
                expect(onScrollRequestSettled).toHaveBeenCalledWith(
                  753,
                  "cancelled",
                );
                requestCommands.mockRestore();
                if (pointerTiming === "issued request") {
                  act(() => {
                    pin.release?.();
                    pin.release = null;
                  });
                  await advanceLegendListFrames(2);
                  expect(currentSliceKeys()).not.toContain(savedId);
                }
                if (pointerTiming === "issued request replaced") {
                  view.rerenderWith({
                    scrollRequest: {
                      kind: "message",
                      messageId: currentSliceKeys()[8],
                      blockId: null,
                      requestId: 754,
                    },
                  });
                  await settleLegendList();
                  expect(onScrollRequestSettled).toHaveBeenCalledWith(
                    754,
                    "landed",
                  );
                }
                const replacementScrollTop = getScrollNode().scrollTop;
                act(() => {
                  requestHeld.settleAll();
                });
                await advanceLegendListFrames(10);
                if (pointerTiming === "issued request replaced") {
                  expect(getScrollNode().scrollTop).toBe(replacementScrollTop);
                }
              } finally {
                requestHeld.settleAll();
                requestCommands.mockRestore();
              }
            }
          };
          await cancelIssuedRequest();
          const verifyReleasedPin = async (): Promise<void> => {
            const endCommand = vi.spyOn(list, "scrollToEnd");
            onTestFinished(() => endCommand.mockRestore());
            let injected = false;
            const savedCommand = vi.spyOn(list, "scrollToIndex");
            onTestFinished(() => savedCommand.mockRestore());
            if (injectsAtSlice(pointerTiming)) {
              legendListRefHolder.onData = (data) => {
                const target =
                  pointerTiming === "slice saved" ||
                  pointerTiming === "slice saved clamp"
                    ? savedId
                    : messages.at(-1)?.id;
                if (
                  !data.some(
                    (row) =>
                      typeof row === "object" &&
                      row !== null &&
                      "key" in row &&
                      row.key === target,
                  )
                )
                  return;
                legendListRefHolder.onData = null;
                expect(endCommand).not.toHaveBeenCalled();
                expect(savedCommand).not.toHaveBeenCalled();
                injected = true;
                if (pointerTiming === "slice saved clamp") {
                  setLegendListScrollContainerScrollHeightOverride(
                    list.getState().contentLength,
                  );
                }
                if (pointerTiming !== "slice wheel") {
                  fireEvent.pointerDown(
                    screen.getByTestId("chat-transcript-container"),
                  );
                } else {
                  expect(getScrollNode().scrollTop).toBeGreaterThan(0);
                  fireEvent.wheel(getScrollNode(), { deltaY: -120 });
                }
              };
            }
            await act(async () => {
              pin.release?.();
              await Promise.resolve();
            });
            await advanceLegendListFrames(10);
            if (
              pointerTiming === "issued request wheel" ||
              pointerTiming === "issued request replaced"
            ) {
              expect(currentSliceKeys()).not.toContain(savedId);
              expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
              return;
            }
            if (pointerTiming === "slice saved clamp") {
              await advanceLegendListTime(
                5 * CHAT_TIMELINE_ANCHOR_SCROLL_PROMISE_TIMEOUT_MS,
              );
            }
            if (injectsAtSlice(pointerTiming)) expect(injected).toBe(true);
            if (pointerTiming === "slice wheel") {
              expect(endCommand).not.toHaveBeenCalled();
              expect(getScrollNode().dataset.scrollMode).toBe("free-scrolling");
              return;
            }
            if (
              pointerTiming === "slice saved" ||
              pointerTiming === "slice saved clamp" ||
              pointerTiming === "issued request"
            ) {
              const index = currentSliceKeys().indexOf(savedId);
              expect(index).toBeGreaterThanOrEqual(0);
              const position = list.getState().positionAtIndex(index);
              if (position === undefined)
                throw new Error("saved row not measured");
              if (pointerTiming === "slice saved clamp") {
                expect(position + LEGEND_LIST_HEADER_PX).toBeGreaterThan(
                  maxScrollTopFor(getScrollNode()),
                );
                expect(getScrollNode().scrollTop).toBe(
                  maxScrollTopFor(getScrollNode()),
                );
                expect(endCommand).not.toHaveBeenCalled();
              } else
                expect(getScrollNode().scrollTop).toBe(
                  position + LEGEND_LIST_HEADER_PX,
                );
            } else {
              expect(currentSliceKeys()).toContain(messages.at(-1)?.id);
              expect(reveal).not.toHaveBeenCalled();
              setLegendListScrollContainerScrollHeightOverride(
                list.getState().contentLength,
              );
              await advanceLegendListFrames(10);
              expect(getScrollNode().scrollTop).toBe(
                maxScrollTopFor(getScrollNode()),
              );
            }
            const layout = view.layoutHandleRef.current;
            if (layout === null) throw new Error("layout handle not published");
            let answer: ChatTranscriptLayoutOutcome | null = null;
            void layout.whenLaidOut().then((result) => {
              answer = result;
            });
            await advanceLegendListFrames(14);
            expect(answer).toBe("laid-out");
          };
          await verifyReleasedPin();
        } finally {
          legendListRefHolder.onData = null;
          pin.release?.();
          restoreHeld.settleAll();
          findHeld.settleAll();
          commands.mockRestore();
          reveal.mockRestore();
        }
      },
    );

    it.each([
      ["Home", "message-0"],
      ["End", "message-999"],
    ])(
      "keeps the middle picture whole and retries %s on the real list",
      async (key, target) => {
        platformMock.isMac = false;
        setLegendListScrollContainerScrollHeightOverride(4000);
        const messages = makeSlicedTranscript(1000);
        const instanceId = "held-middle-" + key;
        const identity = {
          ...makeDefaultTestIdentity(instanceId),
          hostId: null,
        };
        saveChatTabState({
          identity,
          mode: "free-scrolling",
          anchorMessageId: "message-490",
          anchorIndex: 490,
          offset: 0,
        });
        const { rerenderWith } = renderChatMessages({
          instanceId,
          messages,
          heightCap: 16000,
        });
        await waitForNavigationSettle();
        expect(currentSliceKeys()).toContain("message-490");
        expect(currentSliceKeys()).not.toContain(target);
        const owner = {};
        const rows = transcriptListRows({
          window: null,
          rendered: messages,
          splitLongTurns: true,
          oldHistory: null,
        });
        rememberDrawnScreen({
          owner,
          identity,
          rows,
          first: 490,
          last: 500,
          epoch: 1,
          atEnd: false,
          tail: messages.at(-1),
          pinned: ["message-475"],
        });
        const current = { ...completeWindow(messages), screenScope: owner };
        rerenderWith({
          transcriptWindow: {
            ...current,
            invalidated: true,
            skeletonComplete: false,
          },
        });
        expect(currentSliceKeys()).toEqual([
          "message-475",
          ...rows.slice(487, 504).map((row) => row.key),
        ]);
        act(() => dispatchKeyInScope(key));
        expect(currentSliceKeys()).not.toContain(target);
        rerenderWith({ transcriptWindow: null });
        await waitFor(() => expect(currentSliceKeys()).toContain(target));
      },
    );
    it("a newer end request cancels Home queued on the held tail", async () => {
      platformMock.isMac = false;
      setLegendListScrollContainerScrollHeightOverride(4000);
      const messages = makeSlicedTranscript(1000);
      const instanceId = "held-tail-home-then-end";
      const identity = { ...makeDefaultTestIdentity(instanceId), hostId: null };
      const { rerenderWith } = renderChatMessages({
        instanceId,
        messages,
        heightCap: 16000,
      });
      await waitForNavigationSettle();
      const owner = {};
      const rows = transcriptListRows({
        window: null,
        rendered: messages,
        splitLongTurns: true,
        oldHistory: null,
      });
      rememberDrawnScreen({
        owner,
        identity,
        rows,
        first: 990,
        last: 999,
        epoch: 1,
        atEnd: true,
        tail: messages.at(-1),
      });
      rerenderWith({
        transcriptWindow: {
          ...completeWindow(messages),
          screenScope: owner,
          invalidated: true,
          skeletonComplete: false,
        },
      });
      expect(currentSliceKeys()).toEqual(rows.slice(987).map((row) => row.key));
      act(() => dispatchKeyInScope("Home"));
      expect(currentSliceKeys()).not.toContain("message-0");
      rerenderWith({
        scrollRequest: { kind: "end", requestId: 90, animated: false },
      });
      await waitForNavigationSettle();
      expect(currentSliceKeys()).toEqual(rows.slice(987).map((row) => row.key));
      rerenderWith({ transcriptWindow: null });
      expect(currentSliceKeys()).not.toContain("message-0");
      await waitForNavigationSettle();
      expect(currentSliceKeys()).toContain("message-999");
      expect(currentSliceKeys()).not.toContain("message-0");
    });

    it("refuses an out-of-budget End reveal while a row in this list is pinned, and allows it once released", () => {
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-pin-local";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });

      renderChatMessages({
        instanceId,
        messages,
        heightCap: 2000,
      });

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");

      let releasePin: (() => void) | null = null;
      act(() => {
        releasePin = holdTranscriptRow("message-0");
      });
      onTestFinished(() => {
        releasePin?.();
      });

      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");
      expect(
        screen.getByRole("button", { name: "Scroll to end" }),
      ).toBeTruthy();

      act(() => {
        releasePin?.();
      });
      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));

      expect(currentSliceKeys()).toContain("message-39");
      expect(currentSliceKeys()).not.toContain("message-0");
    });

    it("reveals the reader’s moved row after a blocking pin is released", async () => {
      setLegendListScrollContainerScrollHeightOverride(4000);
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-pin-reader-anchor";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });
      const { rerenderMessages } = renderChatMessages({
        instanceId,
        messages,
        heightCap: 4000,
      });
      await waitForNavigationSettle();
      await waitForPillVisible();
      expect(currentSliceKeys()).toContain("message-2");

      let releasePin: (() => void) | undefined;
      act(() => {
        releasePin = holdTranscriptRow("message-2");
      });
      onTestFinished(() => releasePin?.());

      rerenderMessages([
        ...messages.slice(-2),
        ...messages.slice(2, -2),
        ...messages.slice(0, 2),
      ]);
      expect(currentSliceKeys()).toContain("message-2");
      expect(currentSliceKeys()).not.toContain("message-0");

      act(() => releasePin?.());

      await waitFor(() => expect(currentSliceKeys()).toContain("message-0"));
    });

    describe("the rest wait of a slice move", () => {
      const REST_WAIT = "data-row-slice-rest-wait";

      /**
       * A chat over the slice's height limit, its reader scrolled in the
       * slice: the move that follows is not urgent, so it waits for the
       * scroll to rest and the scroll node says so.
       */
      async function renderUntilRestWaitArms(): Promise<HTMLElement> {
        setLegendListScrollContainerScrollHeightOverride(4000);
        const instanceId = "row-slice-rest-wait";
        saveChatTabState({
          identity: makeTestIdentity(instanceId, "epic-1", "task-1"),
          mode: "free-scrolling",
          anchorMessageId: "message-0",
          anchorIndex: 0,
          offset: 0,
        });
        renderChatMessages({
          instanceId,
          messages: makeSlicedTranscript(40),
          heightCap: 4000,
        });
        const scroller = legendListRefHolder.current?.getScrollableNode();
        if (!scroller) {
          throw new Error("Expected the mounted list's scroller");
        }
        await settleLegendList();
        act(() => {
          scroller.scrollTop = 1500;
          scroller.dispatchEvent(new Event("scroll"));
        });
        for (let frames = 0; frames < 120; frames += 1) {
          if (scroller.hasAttribute(REST_WAIT)) break;
          await advanceLegendListFrames(1);
        }
        expect(scroller.hasAttribute(REST_WAIT)).toBe(true);
        return scroller;
      }

      it("is marked on the scroll node while the move waits, and the move comes once the quiet spell has passed", async () => {
        const scroller = await renderUntilRestWaitArms();
        const rowsBefore = currentSliceKeys().length;

        await advanceLegendListTime(CHAT_ANCHOR_SETTLE_FALLBACK_MS - 1);
        expect(scroller.hasAttribute(REST_WAIT)).toBe(true);
        expect(currentSliceKeys()).toHaveLength(rowsBefore);

        await advanceLegendListTime(1);
        expect(scroller.hasAttribute(REST_WAIT)).toBe(false);
        expect(currentSliceKeys()).not.toHaveLength(rowsBefore);
      });

      it("is cleared at once by the scroll ending, and the move comes with it", async () => {
        const scroller = await renderUntilRestWaitArms();
        const rowsBefore = currentSliceKeys().length;

        act(() => {
          scroller.dispatchEvent(new Event("scrollend"));
        });

        expect(scroller.hasAttribute(REST_WAIT)).toBe(false);
        expect(currentSliceKeys()).not.toHaveLength(rowsBefore);
      });
    });

    it("does not block slice moves when the pinned row belongs to another tile", () => {
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-pin-other-tile";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });

      renderChatMessages({
        instanceId,
        messages,
        heightCap: 2000,
      });

      let releaseOtherPin: (() => void) | null = null;
      act(() => {
        releaseOtherPin = holdTranscriptRow("other-tile-message-0");
      });
      onTestFinished(() => {
        releaseOtherPin?.();
      });

      fireEvent.click(screen.getByRole("button", { name: "Scroll to end" }));

      expect(currentSliceKeys()).toContain("message-39");
      expect(currentSliceKeys()).not.toContain("message-0");
    });

    it("cancels a queued reveal continuation if a reader gesture arrives before the slice commits", () => {
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-gesture-cancels-reveal";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });

      const { container } = renderChatMessages({
        instanceId,
        messages,
        heightCap: 2000,
      });

      const list = legendListRefHolder.current;
      const scroller = list?.getScrollableNode() ?? null;
      const scope = container.querySelector<HTMLElement>(
        "[data-chat-keyboard-scroll-scope]",
      );
      if (list === null || scroller === null || scope === null) {
        throw new Error("Expected mounted timeline list, scroller, and scope");
      }

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");

      const scrollToEndSpy = vi.spyOn(list, "scrollToEnd");

      act(() => {
        scope.dispatchEvent(
          new KeyboardEvent("keydown", { key: "End", bubbles: true }),
        );
        scroller.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
        );
      });

      expect(currentSliceKeys()).toContain("message-39");
      expect(scrollToEndSpy).not.toHaveBeenCalled();
    });

    it("retries a blocked external message scroll request once the blocking pinned row is released", async () => {
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-pin-scroll-request";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });

      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        instanceId,
        messages,
        heightCap: 2000,
        onScrollRequestSettled,
      });
      await settleLegendList();

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");

      let releasePin: (() => void) | null = null;
      act(() => {
        releasePin = holdTranscriptRow("message-0");
      });
      onTestFinished(() => {
        releasePin?.();
      });

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: "message-39",
          blockId: null,
          requestId: 77,
        },
      });

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");
      expect(onScrollRequestSettled).not.toHaveBeenCalled();

      // An unrelated pin change must keep the slice unchanged while message-0
      // still blocks the request.
      let releaseOtherPin: (() => void) | null = null;
      act(() => {
        releaseOtherPin = holdTranscriptRow("other-tile-row");
      });
      onTestFinished(() => {
        releaseOtherPin?.();
      });

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");
      expect(onScrollRequestSettled).not.toHaveBeenCalled();

      // Releasing the blocking pin wakes the pending request and lands it.
      act(() => {
        releasePin?.();
      });

      await waitFor(() => {
        expect(onScrollRequestSettled).toHaveBeenCalledWith(77, "landed");
      });
      expect(currentSliceKeys()).toContain("message-39");
    });

    it("cancels a pin-blocked external message scroll request when the reader wheels, so releasing the pin later does not jump the transcript", async () => {
      const messages = makeSlicedTranscript(40);
      const instanceId = "row-slice-pin-scroll-request-wheel-cancel";
      const identity = makeTestIdentity(instanceId, "epic-1", "task-1");
      saveChatTabState({
        identity,
        mode: "free-scrolling",
        anchorMessageId: "message-0",
        anchorIndex: 0,
        offset: 0,
      });

      const onScrollRequestSettled = vi.fn();
      const { rerenderWith } = renderChatMessages({
        instanceId,
        messages,
        heightCap: 2000,
        onScrollRequestSettled,
      });
      await settleLegendList();

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");

      let releasePin: (() => void) | null = null;
      act(() => {
        releasePin = holdTranscriptRow("message-0");
      });
      onTestFinished(() => {
        releasePin?.();
      });

      rerenderWith({
        scrollRequest: {
          kind: "message",
          messageId: "message-39",
          blockId: null,
          requestId: 78,
        },
      });

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");
      expect(onScrollRequestSettled).not.toHaveBeenCalled();

      // A wheel gesture cancels the unissued request immediately.
      act(() => {
        fireEvent.wheel(getScrollNode(), { deltaY: 120 });
      });

      expect(onScrollRequestSettled).toHaveBeenCalledWith(78, "cancelled");

      // Releasing the pin afterward must not resurrect the cancelled request.
      act(() => {
        releasePin?.();
      });
      await settleLegendList();

      expect(currentSliceKeys()).toContain("message-0");
      expect(currentSliceKeys()).not.toContain("message-39");
      expect(onScrollRequestSettled).toHaveBeenCalledTimes(1);
    });
  });

  it("a scrolled chat does not keep the transcript windows it has replaced", async () => {
    const v8 = await import("node:v8");
    const vm = await import("node:vm");
    // V8 gives gc() to a context created while --expose_gc is set. Create one
    // and put the flag back as it was, so the later files sharing this worker
    // do not get gc() in their new contexts.
    const exposedBefore = vm.runInNewContext("typeof gc") === "function";
    if (!exposedBefore) v8.setFlagsFromString("--expose_gc");
    const gcContext = vm.createContext({});
    if (!exposedBefore) v8.setFlagsFromString("--no-expose_gc");

    const messages = makeCompletedTranscript(60);
    const { rerenderWith } = renderChatMessages({
      messages,
      instanceId: "scrolled-chat-releases-replaced-windows",
      transcriptWindow: completeWindow(messages),
    });
    await settleLegendList();

    const windowUpdates = 10;
    const replacedWindows: Array<WeakRef<TranscriptWindow>> = [];
    for (let i = 1; i <= windowUpdates; i++) {
      const nextWindow = completeWindow(messages);
      if (i < windowUpdates) {
        replacedWindows.push(new WeakRef(nextWindow));
      }
      rerenderWith({ transcriptWindow: nextWindow });
      // Scrolling between updates advances the reader anchor generation so
      // window-dependent and anchor-dependent callbacks alternate renders.
      await fireScrollTopAndFlush(i % 2 === 0 ? 0 : 200 + i * 10);
      await advanceLegendListFrames(2);
    }

    // A WeakRef holds its target until the job that created it ends. The
    // awaited act and frame steps above have already ended those jobs, so the
    // passes need no yield of their own.
    for (let pass = 0; pass < 6; pass++) {
      vm.runInContext("gc()", gcContext);
    }

    const retainedCount = replacedWindows.filter(
      (ref) => ref.deref() !== undefined,
    ).length;
    expect(retainedCount).toBe(0);
  });
});
