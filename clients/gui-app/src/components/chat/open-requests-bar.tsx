import {
  Fragment,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, ChevronUp, Reply } from "lucide-react";
import { useStore } from "zustand";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { approvalDisplay } from "@traycer/protocol/host/agent/gui/agent-runtime-accumulator";
import {
  ChatAttachmentScopeContext,
  useChatAttachmentScope,
} from "@/components/chat/chat-attachment-scope-context";
import { ChatSurfaceAttentionContext } from "@/components/chat/chat-surface-attention-context";
import { fileEditPathSummary } from "@traycer/protocol/host/agent/gui/approval-text";
import { ChatDockPhoneLineContext } from "@/components/chat/chat-dock-compact-context";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
  CHAT_DOCK_LIST_MAX_HEIGHT_CSS,
  useChatDockListFit,
} from "@/components/chat/chat-dock-overlay-list";
import { OpenRequestsShownContext } from "@/components/chat/open-requests-shown";
import {
  RequestPermissionCard,
  type PermissionSubject,
} from "@/components/chat/segments/request-permission-card";
import { questionReplyText } from "@/components/chat/segments/request-question-values";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { courierBotNameOf } from "@/components/courier/use-courier-chat-scope";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  KIND_NOUN,
  kindsText,
  openRequestsHeadline,
  requestsSegmentId,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import {
  useRequestJump,
  useScopedChatSession,
  type ChildChatRequest,
  type ChildRequestChat,
} from "@/components/chat/use-open-chat-requests";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import { useChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { cn } from "@/lib/utils";
import { ChatTranscriptPaneContext } from "@/components/chat/chat-transcript-pane-context";
import { coveredRequestShift } from "@/lib/chat/covered-request-shift";
import { nearestScrollContainer } from "@/lib/dom/nearest-scroll-container";
import { moveChatTimelineScroller } from "@/components/chat/chat-timeline-follow-latch";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import { setCourierReply } from "@/stores/courier/courier-reply-store";
import { NeedsYouDot } from "@/components/needs-you-dot";

type InputChatRequest = Extract<ChatRequest, { kind: "input" }>;

interface OpenRequestReplyAction {
  readonly chatId: string;
  readonly reply: (request: InputChatRequest) => void;
}

function useOpenRequestReply(): OpenRequestReplyAction | null {
  const courierSkin = useCourierSkin();
  const attachmentScope = useChatAttachmentScope();
  const botName = useMaybeEpicStore(
    (s) =>
      courierSkin && attachmentScope !== null
        ? courierBotNameOf(s, attachmentScope.chatId)
        : null,
    null,
  );
  if (attachmentScope === null || botName === null) return null;
  const { hostId, chatId } = attachmentScope;
  return {
    chatId,
    reply: (request) => {
      setCourierReply(
        { hostId, chatId },
        {
          author: botName,
          text: questionReplyText(request.payload),
          quoted: { kind: "block", blockId: request.blockId },
        },
      );
    },
  };
}

function requestTitle(
  request: ChatRequest,
  workspaceRoots: ReadonlyArray<string>,
): string {
  switch (request.kind) {
    case "input":
      return (
        request.payload.title ??
        request.payload.fields.at(0)?.label ??
        KIND_NOUN.input.label
      );
    case "permission": {
      const approval = request.payload.approval;
      if (approval.kind === "fileEdit") {
        return fileEditPathSummary(
          approval.card.operation,
          approval.card.paths.map((path) => shownPath(path, workspaceRoots)),
        );
      }
      const { toolName, description, input } = approval.card;
      const shown = approvalDisplay(toolName, description, input).description;
      return shown.length > 0 ? shown : toolName;
    }
    case "secret":
      return request.payload.name;
  }
}

/**
 * Says the count to a screen reader as requests open and settle. It is
 * mounted while the chip is not, so the first request is announced too.
 */
export function OpenRequestsAnnouncer(props: {
  readonly count: number;
}): ReactNode {
  return (
    <span role="status" className="sr-only">
      {props.count === 0 ? "" : openRequestsHeadline(props.count)}
    </span>
  );
}

/**
 * The open requests, as the list the "needs you" chip opens: one row per
 * request, its kind, the child it is for and its title. Our own request's row
 * lands on its card in the transcript; a child's row opens its card in place,
 * which is why the child cards' own stack gives way while this list is open.
 * Previous and next in its header step through them, by request, so a request
 * settling never moves the one stepped to. On a phone landing on our own card
 * closes the list so the card shows. Escape closes it and leaves focus on the
 * chip, unless something inside it (a denial's note) answered Escape first.
 * Capped at the height every chip's list keeps, and scrolls inside that.
 */
export function OpenRequestsList(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly listId: string;
  readonly onClose: () => void;
}): ReactNode {
  const { entries, listId, onClose } = props;
  const phone = useIsMobileViewport();
  // Under the phone's switcher the list is its selected tab's panel, named by
  // that tab.
  const phoneLine = use(ChatDockPhoneLineContext);
  const tab = phoneLine === null ? null : phoneLine.tab;
  const jumpToBlock = useRequestJump();
  const replyAction = useOpenRequestReply();
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  // The row landed on (and the card it opens) is brought into the list's
  // view, so Previous and Next never land on a row below its scroll.
  useEffect(() => {
    const list = listRef.current;
    if (list === null || currentId === null) return;
    const row = list.querySelector<HTMLElement>(
      `[data-request-row="${CSS.escape(currentId)}"]`,
    );
    if (row !== null) revealInList(list, row);
  }, [currentId, expandedId]);
  useChatDockListFit(listRef, CHAT_DOCK_LIST_MAX_HEIGHT_CSS);
  useOpenRequestStaysInView(listRef);
  const current = entries.findIndex((entry) => entry.request.id === currentId);
  const land = (entry: OpenRequestEntry): void => {
    setCurrentId(entry.request.id);
    if (entry.child === null) {
      if (phone) onClose();
      jumpToBlock(entry.request.blockId);
      return;
    }
    setExpandedId(entry.request.id);
  };
  const step = (delta: 1 | -1): void => {
    // Unstepped, Next lands on the first request and Previous on the last.
    const unstepped = delta === 1 ? -1 : 0;
    const from = current === -1 ? unstepped : current;
    land(entries[(from + delta + entries.length) % entries.length]);
  };
  return (
    <div
      ref={listRef}
      id={listId}
      role={tab === null ? "group" : "tabpanel"}
      aria-label={tab === null ? "Open requests" : undefined}
      aria-labelledby={tab ?? undefined}
      data-requests-list=""
      data-testid="open-requests-list"
      // On touch each row gets a finger-sized hit area.
      data-mobile-shell-touch-scope=""
      className={cn(
        "pointer-events-auto flex flex-col overflow-y-auto overscroll-contain p-1.25",
        CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
      )}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (useEpicDndStore.getState().activeSource !== null) return;
        event.preventDefault();
        const list = event.currentTarget;
        onClose();
        const segment =
          list.ownerDocument.getElementById(requestsSegmentId(listId)) ??
          list
            .closest('[data-testid="chat-lower-dock"]')
            ?.querySelector("[data-dock-phone-chip]");
        segment?.querySelector("button")?.focus();
      }}
    >
      {phone ? null : (
        <div className="flex items-center gap-2 ps-2">
          <span className="min-w-0 flex-1 truncate text-ui-xs font-medium text-muted-foreground">
            Open requests
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Previous request"
            onClick={() => step(-1)}
          >
            <ChevronUp aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label="Next request"
            onClick={() => step(1)}
          >
            <ChevronDown aria-hidden />
          </Button>
        </div>
      )}
      <OpenRequestRows
        entries={entries}
        workspaceRoots={mentionRootsFromWorktreeBinding(worktreeBinding)}
        current={current === -1 ? null : current}
        expandedId={expandedId}
        onReply={
          replyAction === null
            ? null
            : (request) => {
                replyAction.reply(request);
                onClose();
                focusIntroComposer(replyAction.chatId);
              }
        }
        onSelect={(entry) => {
          if (entry.child !== null && expandedId === entry.request.id) {
            setExpandedId(null);
            return;
          }
          land(entry);
        }}
      />
    </div>
  );
}

/** Space left between a request's card and the list that opened under it. */
const CARD_LIST_GAP_PX = 16;

/**
 * Opening the list covers the end of the conversation, and a child's request
 * opened in it, or a shorter pane, covers more. When that hides the foot of an
 * open request in view, where its buttons are, the conversation moves up by
 * what was covered (`coveredRequestShift`).
 */
function useOpenRequestStaysInView(
  listRef: RefObject<HTMLElement | null>,
): void {
  const transcriptPane = use(ChatTranscriptPaneContext);
  useEffect(() => {
    const list = listRef.current;
    const stack = list?.closest<HTMLElement>(
      "[data-chat-lower-surfaces-overlay]",
    );
    const pane =
      transcriptPane?.current ??
      stack?.closest<HTMLElement>("[data-chat-pane]");
    if (!list || !stack || !pane) return undefined;
    // From the pane's top, so a pane that moves with its cover moved nothing.
    const coverTop = (): number =>
      stack.getBoundingClientRect().top -
      pane.getBoundingClientRect().top -
      CARD_LIST_GAP_PX;
    let coverWas = coverTop() + list.getBoundingClientRect().height;
    let opening = true;
    const settle = (): void => {
      const paneTop = pane.getBoundingClientRect().top;
      const cards = Array.from(
        pane.querySelectorAll<HTMLElement>(
          "[data-request-card]:not([data-settled])",
        ),
      ).filter((card) => !stack.contains(card));
      const scroller =
        cards.length === 0 ? null : nearestScrollContainer(cards[0]);
      const coverNow = coverTop();
      const by =
        scroller === null
          ? 0
          : coveredRequestShift({
              cards: cards.map((card) => {
                const box = card.getBoundingClientRect();
                return {
                  top: box.top - paneTop,
                  bottom: box.bottom - paneTop,
                  focused: card.contains(card.ownerDocument.activeElement),
                };
              }),
              viewTop: scroller.getBoundingClientRect().top - paneTop,
              coverWas,
              coverNow,
              opening,
            });
      coverWas = coverNow;
      opening = false;
      if (scroller === null || by === 0) return;
      const target = scroller.scrollTop + by;
      moveChatTimelineScroller(scroller, target, () => {
        scroller.scrollTop = target;
      });
    };
    let frame = 0;
    const schedule = (): void => {
      window.cancelAnimationFrame(frame);
      // Two frames: the conversation takes its new end inset in the first.
      frame = window.requestAnimationFrame(() => {
        frame = window.requestAnimationFrame(settle);
      });
    };
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(stack);
    observer.observe(pane);
    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(frame);
    };
  }, [listRef, transcriptPane]);
}

/**
 * Scrolls `list` so `row` stands at its top when any of the row is outside
 * the list's view; nothing when it is all in view. The list only: the page
 * and the panes around it never move.
 */
function revealInList(list: HTMLElement, row: HTMLElement): void {
  const box = list.getBoundingClientRect();
  const edge = row.getBoundingClientRect();
  if (edge.top >= box.top && edge.bottom <= box.bottom) return;
  list.scrollTop += edge.top - box.top;
}

/**
 * The rows of the open requests, in the list and in the phone's sheet: each
 * its kind, the child it is for and its title. A child's row whose card is
 * expanded draws that card under it.
 */
function OpenRequestRows(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly workspaceRoots: ReadonlyArray<string>;
  /** The row last stepped to, or `null`. */
  readonly current: number | null;
  /** The child request whose card is open under its row, or `null`. */
  readonly expandedId: string | null;
  readonly onReply: ((request: InputChatRequest) => void) | null;
  readonly onSelect: (entry: OpenRequestEntry) => void;
}): ReactNode {
  const phone = useIsMobileViewport();
  return props.entries.map((entry, at) => {
    const title = requestTitle(entry.request, props.workspaceRoots);
    const onReply = props.onReply;
    const inputRequest =
      onReply !== null && entry.child === null && entry.request.kind === "input"
        ? entry.request
        : null;
    return (
      <Fragment key={entry.request.id}>
        <div className="flex min-w-0 items-center gap-1">
          <button
            type="button"
            data-request-row={entry.request.id}
            aria-current={props.current === at ? "true" : undefined}
            aria-expanded={
              entry.child === null
                ? undefined
                : props.expandedId === entry.request.id
            }
            onClick={() => {
              props.onSelect(entry);
            }}
            className={cn(
              "flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-2 py-1.5 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring active:bg-foreground/8 pointer-coarse:min-h-11",
              props.current === at && "bg-foreground/8",
            )}
          >
            <span className="text-ui-xs font-semibold text-muted-foreground">
              {KIND_NOUN[entry.request.kind].label}
              {entry.childName === null ? null : ` · ${entry.childName}`}
            </span>
            <span className="text-ui-sm font-medium break-words text-foreground">
              {title}
            </span>
          </button>
          {inputRequest === null || onReply === null ? null : (
            <Button
              type="button"
              variant="ghost"
              size={phone ? "icon-sm-touch" : "icon-xs"}
              aria-label={`Reply to ${title}`}
              onClick={() => {
                onReply(inputRequest);
              }}
            >
              <Reply className={phone ? "size-4" : "size-3.5"} aria-hidden />
            </Button>
          )}
        </div>
        {entry.child !== null && props.expandedId === entry.request.id ? (
          <div className="min-w-0 px-1 pb-1">
            <ChildRequestCard entry={entry.child} />
          </div>
        ) : null}
      </Fragment>
    );
  });
}

/**
 * The child agents' open permissions, each drawn by the card its own chat
 * draws, stacked above the dock's line so they are answered from here. A
 * phone draws none, nor does a desktop while the requests' list is open:
 * their rows in the list open them there.
 */
export function ChildRequestStack(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const children = props.entries.flatMap((entry) =>
    entry.child === null ? [] : [entry.child],
  );
  return (
    <div
      data-testid="child-request-stack"
      className="flex max-h-[min(28dvh,30cqh)] flex-col gap-2 overflow-y-auto overscroll-contain pb-2"
    >
      {children.map((entry) => (
        <ChildRequestCard key={entry.request.id} entry={entry} />
      ))}
    </div>
  );
}

/**
 * A child agent's open permission, drawn by the card its own chat draws,
 * under the child's chat scope: its session, its host, its owner.
 */
function ChildRequestCard(props: {
  readonly entry: ChildChatRequest;
}): ReactNode {
  const { request, chat } = props.entry;
  const scope = useChatAttachmentScope();
  const epicId = scope?.epicId ?? "";
  const { openTile } = useEpicTileNavigation();
  const buildOpenRef = useEpicAgentOpenRef({
    epicId,
    nodeId: chat.id,
    name: chat.name,
  });
  const childScope = useMemo(() => {
    if (scope === null) return null;
    if (chat.hostId === scope.hostId) return { ...scope, chatId: chat.id };
    // The parent's byte-read client is routed to the parent's host.
    return {
      ...scope,
      chatId: chat.id,
      hostId: chat.hostId,
      hostVersion: null,
      client: null,
    };
  }, [chat.hostId, chat.id, scope]);
  const approval = request.payload.approval;
  let subject: PermissionSubject;
  if (approval.kind === "fileEdit") {
    subject = {
      kind: "fileEdit",
      paths: approval.card.paths,
      operation: approval.card.operation,
    };
  } else {
    const { toolName } = approval.card;
    subject = {
      kind: "tool",
      segment: {
        id: request.blockId,
        kind: "approval",
        toolName,
        ...approvalDisplay(
          toolName,
          approval.card.description,
          approval.card.input,
        ),
        decision: null,
      },
    };
  }
  return (
    <ChatAttachmentScopeContext.Provider value={childScope}>
      <RequestPermissionCard
        subject={subject}
        stamp={{
          requestId: request.id,
          input: null,
          secret: null,
          settlement: null,
        }}
        forChild={{
          name: chat.name,
          onOpen: (event) => {
            openTile(
              {
                node: buildOpenRef(),
                target: { epicId },
                gesture: "explicit",
                modifiers: modifiersFromMouseEvent(event),
                placement: null,
                dedupe: true,
                source: "direct_ui",
              },
              "user",
            );
          },
        }}
      />
    </ChatAttachmentScopeContext.Provider>
  );
}

/**
 * Holds the chat session of each child that has a request open for the
 * person, as a child tile would, so its request can be drawn and answered
 * here. A chat set aside reads nothing.
 */
export function ChildRequestSessions(props: {
  readonly chats: ReadonlyArray<ChildRequestChat>;
}): ReactNode {
  return props.chats.map((chat) => (
    <ChildRequestSession key={chat.id} chatId={chat.id} hostId={chat.hostId} />
  ));
}

/**
 * A child's card is answered from its parent's bar, so a person attending the
 * parent attends the child too: its host then holds the push and bell for it
 * as it does for the parent's own requests.
 */
function ChildRequestSession(props: {
  readonly chatId: string;
  readonly hostId: string;
}): ReactNode {
  const setAside = useSetAsideChat(props.chatId, props.hostId);
  const handle = useChatSessionHandle(props.chatId, props.hostId, !setAside);
  const attention = use(ChatSurfaceAttentionContext);
  const surfaceId =
    attention === null ? null : `child-requests:${attention.surfaceId}`;
  const attending = attention?.attending ?? false;
  useEffect(() => {
    if (handle === null || surfaceId === null || !attending) return undefined;
    handle.setSurfaceAttending(surfaceId, true);
    return () => {
      handle.setSurfaceAttending(surfaceId, false);
    };
  }, [handle, surfaceId, attending]);
  return null;
}

/**
 * The "needs you" chip on its own, where the dock is not drawn (a phone's
 * one-row layout with the keyboard up): it lists the open requests in a
 * sheet, as the line's list would. When the keyboard goes, this chip goes
 * with it, and a sheet still open hands over to the line's list. The rows
 * scroll inside half the visible height.
 */
export function OpenRequestsSheetChip(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const { entries } = props;
  const [open, setOpen] = useState(false);
  const slot = use(OpenRequestsShownContext);
  const openNow = useRef(false);
  useEffect(() => {
    openNow.current = open;
  }, [open]);
  useEffect(() => {
    if (slot === null) return undefined;
    const chatKey = chatDockKey(slot.epicId, slot.chatId);
    return () => {
      if (openNow.current) {
        useChatDockOpenStore.getState().setRequestsList(chatKey, true);
      }
    };
  }, [slot]);
  // A child's row opens its card in the sheet: it has no transcript block.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const focusComposerOnClose = useRef(false);
  const replyAction = useOpenRequestReply();
  const jumpToBlock = useRequestJump();
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  // The drawer portals to <body>; re-assert the theme there, as every sheet
  // does (`TouchActionsSheet`).
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const kinds = kindsText(entries);
  return (
    <Drawer direction="bottom" open={open} onOpenChange={setOpen}>
      <ChatDockCompactChip
        noun={null}
        caption={null}
        variant="pill"
        tone="attention"
        icon={<NeedsYouDot />}
        text={`${entries.length}`}
        working={false}
        lineDeltas={null}
        awake={false}
        label={`${openRequestsHeadline(entries.length)}: ${kinds}`}
        tooltipLines={{ name: "Needs you", detail: kinds }}
        pulseToken={null}
        expanded={open}
        controls={null}
        more={0}
        testId="open-requests-chip"
        onClick={() => {
          setOpen(true);
        }}
      />
      <DrawerContent
        data-testid="open-requests-sheet"
        data-theme={themePreset}
        className={cn(resolvedTheme === "dark" && "dark")}
        onCloseAutoFocus={(event) => {
          if (!focusComposerOnClose.current || replyAction === null) return;
          focusComposerOnClose.current = false;
          event.preventDefault();
          focusIntroComposer(replyAction.chatId);
        }}
      >
        <DrawerHeader>
          <DrawerTitle>Open requests</DrawerTitle>
        </DrawerHeader>
        <div className="flex max-h-[50svh] flex-col gap-1 overflow-y-auto overscroll-contain px-4 pb-safe-bottom-gutter">
          <OpenRequestRows
            entries={entries}
            workspaceRoots={mentionRootsFromWorktreeBinding(worktreeBinding)}
            current={null}
            expandedId={expandedId}
            onReply={
              replyAction === null
                ? null
                : (request) => {
                    replyAction.reply(request);
                    focusComposerOnClose.current = true;
                    setOpen(false);
                  }
            }
            onSelect={(entry) => {
              if (entry.child !== null) {
                setExpandedId(
                  expandedId === entry.request.id ? null : entry.request.id,
                );
                return;
              }
              setOpen(false);
              jumpToBlock(entry.request.blockId);
            }}
          />
        </div>
      </DrawerContent>
    </Drawer>
  );
}
