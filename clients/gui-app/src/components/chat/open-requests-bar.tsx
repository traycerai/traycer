import {
  Fragment,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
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
import {
  askedPost,
  fileEditPathSummary,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { ChatDockPhoneLineContext } from "@/components/chat/chat-dock-compact-context";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
  CHAT_DOCK_LIST_MAX_HEIGHT_CSS,
  useChatDockListFit,
} from "@/components/chat/chat-dock-overlay-list";
import {
  OpenRequestsShownContext,
  placeIndex,
  standingChildIndex,
  steppedIndex,
  useOpenRequestPlace,
} from "@/components/chat/open-requests-shown";
import {
  listeningAsk,
  type PermissionSubject,
} from "@/components/chat/segments/request-card-text";
import { RequestPermissionCard } from "@/components/chat/segments/request-permission-card";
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
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import {
  chatDockKey,
  useChatDockOpenStore,
} from "@/stores/chats/chat-dock-open-store";
import { setCourierReply } from "@/stores/courier/courier-reply-store";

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
      const { approval, change, listening } = request.payload;
      if (change !== undefined) return change.question;
      if (listening !== undefined)
        return (
          askedPost(approval.card.toolName, approval.card.description)
            ?.question ?? listeningAsk(listening)
        );
      if (approval.kind === "fileEdit") {
        return fileEditPathSummary(
          approval.card.operation,
          approval.card.paths.map((path) => shownPath(path, workspaceRoots)),
        );
      }
      const { toolName, description, input } = approval.card;
      const shown =
        askedPost(toolName, description)?.question ??
        approvalDisplay(toolName, description, input).description;
      return shown.length > 0 ? shown : toolName;
    }
    case "secret":
      return request.payload.name;
  }
}

/**
 * Says the count to a screen reader as requests open and settle, and the
 * request stepped to as the person steps. It is mounted while the chip is
 * not, so the first request is announced too.
 */
export function OpenRequestsAnnouncer(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const { entries } = props;
  const at = placeIndex(entries, useOpenRequestPlace());
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  let words = "";
  if (at !== -1) {
    const { request, childName } = entries[at];
    const whose = childName === null ? "" : ` for ${childName}`;
    const title = requestTitle(
      request,
      mentionRootsFromWorktreeBinding(worktreeBinding),
    );
    words = `${at + 1} of ${entries.length}. ${KIND_NOUN[request.kind].label}${whose}: ${title}`;
  } else if (entries.length > 0) {
    words = openRequestsHeadline(entries.length);
  }
  return (
    <span role="status" className="sr-only">
      {words}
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
 * Takes the person to an open request: any list open above the message box
 * closes, so nothing covers what they land on, and the request becomes the
 * current one. Our own is scrolled to in the transcript; a child's card opens
 * above the message box (`ChildRequestSlot`), since it has no place here.
 */
function useLandOnRequest(): (
  entries: ReadonlyArray<OpenRequestEntry>,
  at: number,
) => void {
  const slot = use(OpenRequestsShownContext);
  const jumpToBlock = useRequestJump();
  return (entries, at) => {
    if (slot === null) return;
    const { request, child } = entries[at];
    slot.store.setState({ place: { id: request.id, at } });
    useChatDockOpenStore
      .getState()
      .closeList(chatDockKey(slot.epicId, slot.chatId));
    if (child === null) jumpToBlock(request.blockId);
  };
}

/**
 * Previous and next beside the "needs you" chip: each press takes the person
 * to one more open request, with no list over the conversation, passing over
 * the child's card that already stands at rest. With one request open there is
 * nothing to step between, so one button goes to it, and none where its card
 * stands already. The arrows keep focus, so the next press is the next
 * request.
 */
export function OpenRequestsStepper(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const { entries } = props;
  const phone = useIsMobileViewport();
  const place = useOpenRequestPlace();
  const land = useLandOnRequest();
  const several = entries.length > 1;
  const standing =
    place === null ? standingChildIndex(entries, place, phone) : -1;
  if (!several && !phone && entries[0].child !== null) return null;
  const step = (delta: 1 | -1): void => {
    const at = steppedIndex(entries, place, delta);
    land(
      entries,
      several && at === standing
        ? steppedIndex(entries, { id: entries[at].request.id, at }, delta)
        : at,
    );
  };
  const button = (label: string, delta: 1 | -1): ReactNode => (
    <Button
      type="button"
      size={phone ? "icon-touch" : "icon-xs"}
      variant="muted"
      aria-label={label}
      onClick={() => step(delta)}
    >
      {delta === -1 ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
    </Button>
  );
  return (
    <span
      data-requests-stepper=""
      className={cn("flex items-center", phone ? "-my-1.5" : "pe-0.5")}
    >
      {button(several ? "Previous request" : "Go to request", -1)}
      {several ? button("Next request", 1) : null}
    </span>
  );
}

/** How long a landing on a card may take before focus stays where it is. */
const LANDING_FOCUS_MS = 2_000;

/**
 * Puts focus on the first control of the card `card` selects in the chat's
 * pane, once it is there: a request far up may still be on its way in.
 */
function focusLandedCard(
  pane: ParentNode,
  card: string,
  giveUpAt: number,
): void {
  const control = pane.querySelector<HTMLElement>(
    `${card} :is(button, input, textarea):not(:disabled)`,
  );
  if (control !== null) {
    control.focus({ preventScroll: true });
    return;
  }
  if (performance.now() > giveUpAt) return;
  requestAnimationFrame(() => focusLandedCard(pane, card, giveUpAt));
}

/**
 * The open requests, as the list the "needs you" chip opens: one row per
 * request, its kind, the child it is for and its title, the current one
 * marked. It is where to see them all and pick one: picking closes the list
 * and lands on that request, as the arrows beside the chip do. Escape closes
 * it. Either way focus is back on the chip; a row picked from the keyboard
 * hands focus on to the card. Capped at the height every chip's list keeps,
 * and scrolls inside that.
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
  const replyAction = useOpenRequestReply();
  const land = useLandOnRequest();
  const current = placeIndex(entries, useOpenRequestPlace());
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Opened while stepping, it opens at the current row.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
    if (list && row) revealInList(list, row);
  }, []);
  useChatDockListFit(listRef, CHAT_DOCK_LIST_MAX_HEIGHT_CSS);
  const focusChip = (list: HTMLElement): void => {
    const segment =
      list.ownerDocument.getElementById(requestsSegmentId(listId)) ??
      list
        .closest('[data-testid="chat-lower-dock"]')
        ?.querySelector("[data-dock-phone-chip]");
    segment?.querySelector("button")?.focus();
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
        onClose();
        focusChip(event.currentTarget);
      }}
    >
      {phone ? null : (
        <span className="shrink-0 truncate px-2 py-0.5 text-ui-xs font-medium text-muted-foreground">
          Open requests
        </span>
      )}
      <OpenRequestRows
        entries={entries}
        workspaceRoots={mentionRootsFromWorktreeBinding(worktreeBinding)}
        current={current === -1 ? null : current}
        expanded={null}
        onReply={
          replyAction === null
            ? null
            : (request) => {
                replyAction.reply(request);
                onClose();
                focusIntroComposer(replyAction.chatId);
              }
        }
        onSelect={(entry, byKeyboard) => {
          const list = listRef.current;
          if (list === null) return;
          const pane = list.closest("[data-chat-pane]");
          focusChip(list);
          land(entries, entries.indexOf(entry));
          if (!byKeyboard || pane === null) return;
          focusLandedCard(
            pane,
            entry.child === null
              ? `[data-block-id="${CSS.escape(entry.request.blockId)}"][data-navigation-highlighted="true"] [data-request-card]`
              : '[data-testid="child-request-slot"] [data-request-card]',
            performance.now() + LANDING_FOCUS_MS,
          );
        }}
      />
    </div>
  );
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
  /**
   * In the sheet, which child request's card is open under its row, if any;
   * `null` in the list, whose rows open none.
   */
  readonly expanded: { readonly id: string | null } | null;
  readonly onReply: ((request: InputChatRequest) => void) | null;
  readonly onSelect: (entry: OpenRequestEntry, byKeyboard: boolean) => void;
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
              entry.child === null || props.expanded === null
                ? undefined
                : props.expanded.id === entry.request.id
            }
            onClick={(event) => {
              // A click the keyboard made carries no press count.
              props.onSelect(entry, event.detail === 0);
            }}
            className={cn(
              "flex min-w-0 flex-1 flex-col gap-0.5 rounded-md px-2 py-1.5 text-start outline-none hover:bg-foreground/5 focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-foreground/8 pointer-coarse:min-h-11",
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
        {entry.child !== null && props.expanded?.id === entry.request.id ? (
          <div className="min-w-0 px-1 pb-1">
            <ChildRequestCard entry={entry.child} />
          </div>
        ) : null}
      </Fragment>
    );
  });
}

/**
 * A child agent's open permission above the message box, drawn by the card its
 * own chat draws and answered there: one card at a time, the current request's
 * when it is a child's. It has a place of its own because it has none in this
 * chat's transcript.
 */
export function ChildRequestSlot(props: {
  readonly entry: ChildChatRequest;
}): ReactNode {
  const phone = useIsMobileViewport();
  const slot = use(OpenRequestsShownContext);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // On a phone a tap in the conversation puts the card away, as it closes an
  // open list.
  useEffect(() => {
    const surfaces = cardRef.current?.closest(
      "[data-chat-lower-surfaces-overlay]",
    );
    const pane = surfaces?.closest<HTMLElement>("[data-chat-pane]");
    if (!phone || slot === null || !surfaces || !pane) return undefined;
    const onClick = (event: MouseEvent): void => {
      if (event.target instanceof Node && surfaces.contains(event.target))
        return;
      slot.store.setState({ place: null });
    };
    pane.addEventListener("click", onClick);
    return () => {
      pane.removeEventListener("click", onClick);
    };
  }, [phone, slot]);
  return (
    // The strip under the card covers the conversation in the gap above the
    // dock's line.
    <div
      ref={cardRef}
      data-testid="child-request-slot"
      className="relative after:absolute after:inset-x-0 after:top-full after:h-4.5 after:bg-canvas after:content-['']"
    >
      <div
        className={cn(
          "overflow-y-auto overscroll-contain pb-2",
          // A phone's card stacks its buttons, and is there because the
          // person asked for it.
          phone ? "max-h-[min(50dvh,50cqh)]" : "max-h-[min(28dvh,30cqh)]",
        )}
      >
        <ChildRequestCard key={props.entry.request.id} entry={props.entry} />
      </div>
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
      imageWaitsFor: null,
      client: null,
    };
  }, [chat.hostId, chat.id, scope]);
  const { approval, listening } = request.payload;
  let subject: PermissionSubject;
  if (listening !== undefined) {
    subject = { kind: "listening", listening };
  } else if (approval.kind === "fileEdit") {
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

const NOOP_ATTENTION_SUBSCRIBE = (): (() => void) => () => undefined;
const NOT_ATTENDING = (): boolean => false;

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
  const attending = useSyncExternalStore(
    attention?.subscribe ?? NOOP_ATTENTION_SUBSCRIBE,
    attention?.getAttending ?? NOT_ATTENDING,
    NOT_ATTENDING,
  );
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
            expanded={{ id: expandedId }}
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
