import {
  Fragment,
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronDown, ChevronUp } from "lucide-react";
import { useStore } from "zustand";
import type { ChatRequest } from "@traycer/protocol/host/agent/gui/subscribe";
import { deriveToolInputDetail } from "@traycer/protocol/host/agent/gui/tool-input-detail";
import {
  ChatAttachmentScopeContext,
  useChatAttachmentScope,
} from "@/components/chat/chat-attachment-scope-context";
import {
  ChatTileSessionContext,
  useChatTileSession,
} from "@/components/chat/chat-tile-session-context";
import { fileEditPathSummary } from "@traycer/protocol/host/agent/gui/approval-text";
import { ChatDockPhoneLineContext } from "@/components/chat/chat-dock-compact-context";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
  CHAT_DOCK_LIST_MAX_HEIGHT_CSS,
} from "@/components/chat/chat-dock-overlay-list";
import { OpenRequestsShownContext } from "@/components/chat/open-requests-shown";
import {
  RequestPermissionCard,
  type PermissionSubject,
} from "@/components/chat/segments/request-permission-card";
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
import { useEpicAgentOpenRef } from "@/hooks/epic/use-epic-agent-open-ref";
import { mentionRootsFromWorktreeBinding } from "@/hooks/composer/use-workspace-mention-roots";
import { useEpicTileNavigation } from "@/hooks/epic/use-epic-tile-navigation";
import { useSetAsideChat } from "@/lib/bots-in-tasks/use-set-aside-chat";
import { modifiersFromMouseEvent } from "@/lib/canvas/tile-open/intent";
import { shownPath } from "@traycer/protocol/host/agent/gui/path-display";
import { useChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { deriveToolInputSummary } from "@/lib/segment-summary";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";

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
      const card = approval.card;
      return card.description.length > 0 ? card.description : card.toolName;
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

/** The amber dot the chip leads with, as the warning role's solid mark. */
export function NeedsYouDot(): ReactNode {
  return (
    <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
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
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useListKeepsLineInPane(listRef);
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

/** What the list leaves between the dock's line and the pane's top edge. */
const LIST_LINE_MARGIN_PX = 8;

/**
 * Keeps the dock's line, and so the chip that opened the list, inside the
 * pane: everything under the line (a question card, the message box) takes
 * the height it takes, and the list gets what the pane has left, never more
 * than every chip's list keeps. Shrinking the list moves the line down by
 * the same amount, so one measure settles it.
 *
 * Measured whenever the lower stack as a whole changes height (whatever in
 * it grew: a card arriving, a child's card opening, the box growing) or the
 * pane does. The stack is a bottom-anchored block whose children reach it
 * through `display: contents` wrappers, and its height is what the transcript
 * insets itself by, so the list cannot simply be the one flex child that
 * shrinks. Written to the element's style rather than held in state: it is
 * the box's own geometry, and nothing reads it back.
 */
function useListKeepsLineInPane(
  listRef: RefObject<HTMLDivElement | null>,
): void {
  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return undefined;
    const pane = list.closest<HTMLElement>("[data-chat-pane]");
    const fit = (): void => {
      const dock = list.closest('[data-testid="chat-lower-dock"]');
      if (dock === null) return;
      const line = dock.querySelector<HTMLElement>(
        '[data-testid="chat-dock-chip-row"]',
      );
      if (line === null) return;
      const paneTop = pane === null ? 0 : pane.getBoundingClientRect().top;
      const spare =
        line.getBoundingClientRect().top - paneTop - LIST_LINE_MARGIN_PX;
      const room = Math.max(0, list.getBoundingClientRect().height + spare);
      list.style.maxHeight = `min(${CHAT_DOCK_LIST_MAX_HEIGHT_CSS}, ${room}px)`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    const stack = list.closest("[data-chat-lower-surfaces-overlay]");
    if (stack !== null) observer.observe(stack);
    if (pane !== null) observer.observe(pane);
    return () => {
      observer.disconnect();
    };
  }, [listRef]);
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
  readonly onSelect: (entry: OpenRequestEntry) => void;
}): ReactNode {
  return props.entries.map((entry, at) => (
    <Fragment key={entry.request.id}>
      <button
        type="button"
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
          "flex w-full min-w-0 flex-col gap-0.5 rounded-md px-2 py-1.5 text-start outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-foreground/8 pointer-coarse:min-h-11",
          props.current === at && "bg-foreground/8",
        )}
      >
        <span className="text-ui-xs font-semibold text-muted-foreground">
          {KIND_NOUN[entry.request.kind].label}
          {entry.childName === null ? null : ` · ${entry.childName}`}
        </span>
        <span className="text-ui-sm font-medium break-words text-foreground">
          {requestTitle(entry.request, props.workspaceRoots)}
        </span>
      </button>
      {entry.child !== null && props.expandedId === entry.request.id ? (
        <div className="min-w-0 px-1 pb-1">
          <ChildRequestCard entry={entry.child} />
        </div>
      ) : null}
    </Fragment>
  ));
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
  const parent = useChatTileSession();
  // ChildRequestSessions holds the child's ordinary lease. Keep the pane's
  // pre-live gate, then read only that lease under the child's address.
  const waiting = parent?.boundHandle === null;
  const childSession = useMemo(
    () => ({
      epicId,
      address: chat.id,
      hostId: chat.hostId,
      ...(waiting ? { boundHandle: null } : {}),
    }),
    [epicId, chat.id, chat.hostId, waiting],
  );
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
  const subject: PermissionSubject =
    approval.kind === "fileEdit"
      ? {
          kind: "fileEdit",
          paths: approval.card.paths,
          operation: approval.card.operation,
        }
      : {
          kind: "tool",
          segment: {
            id: request.blockId,
            kind: "approval",
            toolName: approval.card.toolName,
            description: approval.card.description,
            inputSummary: deriveToolInputSummary(
              approval.card.toolName,
              approval.card.input,
            ),
            inputDetail: deriveToolInputDetail(
              approval.card.toolName,
              approval.card.input,
            ),
            decision: null,
          },
        };
  return (
    <ChatTileSessionContext value={childSession}>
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
    </ChatTileSessionContext>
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

function ChildRequestSession(props: {
  readonly chatId: string;
  readonly hostId: string;
}): ReactNode {
  const setAside = useSetAsideChat(props.chatId, props.hostId);
  useChatSessionHandle(props.chatId, props.hostId, !setAside);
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
