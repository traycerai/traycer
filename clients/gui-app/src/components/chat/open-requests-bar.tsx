import {
  use,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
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
import {
  CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
  ChatBlockNavigationAnchor,
  NavigationHighlightStoreContext,
  useNavigationHighlightStore,
} from "@/components/chat/chat-navigation-highlight";
import { ChatDockCompactChip } from "@/components/chat/chat-dock-compact-chip";
import {
  CHAT_DOCK_LIST_MAX_HEIGHT_CLASS,
  CHAT_DOCK_LIST_MAX_HEIGHT_CSS,
  useChatDockListFit,
} from "@/components/chat/chat-dock-overlay-list";
import {
  currentPlace,
  leaveRequests,
  OpenRequestsShownContext,
  placeIndex,
  placeWords,
  standingChild,
  steppedIndex,
  useOpenRequestPlace,
  useRequestsSheetOpen,
} from "@/components/chat/open-requests-shown";
import {
  focusCurrentCard,
  useLandOnRequest,
} from "@/components/chat/use-request-place";
import {
  listeningAsk,
  type PermissionSubject,
} from "@/components/chat/segments/request-card-text";
import { ChildApprovalCard } from "@/components/chat/segments/child-approval-card";
import {
  RequestPermissionCard,
  type ChildAgentLink,
} from "@/components/chat/segments/request-permission-card";
import { questionReplyText } from "@/components/chat/segments/request-question-values";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { courierBotNameOf } from "@/components/courier/use-courier-chat-scope";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  entryBlockId,
  KIND_NOUN,
  kindsText,
  openRequestsHeadline,
  openRequestsLabel,
  requestsSegmentId,
  type ChildRequestEntry,
  type OpenRequestEntry,
} from "@/components/chat/open-requests-text";
import {
  useScopedChatSession,
  type ChildChatApproval,
  type ChildChatRequest,
  type ChildRequestChat,
} from "@/components/chat/use-open-chat-requests";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import { Button } from "@/components/ui/button";
import { TooltipsOnVisibleFocusContext } from "@/components/ui/tooltip-wrapper";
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
import { isEditableEventTarget } from "@/lib/keybindings/editable-target";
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
type PermissionApproval = Extract<
  ChatRequest,
  { kind: "permission" }
>["payload"]["approval"];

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
      return approvalTitle(approval, workspaceRoots);
    }
    case "secret":
      return request.payload.name;
  }
}

function approvalTitle(
  approval: PermissionApproval,
  workspaceRoots: ReadonlyArray<string>,
): string {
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

function entryTitle(
  entry: OpenRequestEntry,
  workspaceRoots: ReadonlyArray<string>,
): string {
  return entry.request === null
    ? approvalTitle(entry.child, workspaceRoots)
    : requestTitle(entry.request, workspaceRoots);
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
  const place = currentPlace(useOpenRequestPlace());
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  let words = "";
  if (place !== null) {
    const { kind, childName } = place.entry;
    const whose = childName === null ? "" : ` for ${childName}`;
    const title = entryTitle(
      place.entry,
      mentionRootsFromWorktreeBinding(worktreeBinding),
    );
    words = `${place.at + 1} of ${place.among.length}. ${KIND_NOUN[kind].label}${whose}: ${title}`;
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
 * Previous and next beside the "needs you" chip: each press takes the person
 * to one more open request, with no list over the conversation, passing over
 * the child's card that already stands at rest. With one request open there is
 * nothing to step between, so one button goes to it, and none where its card
 * stands already. The arrows keep focus, so the next press is the next
 * request; the button after them, there for the keyboard and a screen reader,
 * goes on to the current one's card. Escape on any of them ends the stepping.
 */
export function OpenRequestsStepper(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const { entries } = props;
  const phone = useIsMobileViewport();
  const slot = use(OpenRequestsShownContext);
  const place = useOpenRequestPlace();
  const current = currentPlace(place);
  const land = useLandOnRequest();
  // Counts one just answered: the arrows stay while its answer is shown.
  const several = Math.max(entries.length, current?.among.length ?? 0) > 1;
  if (!several && !phone && entries[0].child !== null) return null;
  const step = (delta: 1 | -1): void => {
    let at = steppedIndex(entries, place, delta);
    const atRest =
      place === null && slot !== null
        ? standingChild(slot.store.getState(), phone)
        : null;
    if (several && entries[at].id === atRest?.id) {
      at = (at + delta + entries.length) % entries.length;
    }
    // On a phone the keyboard would cover what the step lands on.
    const focused = document.activeElement;
    if (
      phone &&
      focused instanceof HTMLElement &&
      isEditableEventTarget(focused)
    )
      focused.blur();
    land(entries, at);
  };
  const leaveOnEscape = (event: KeyboardEvent): void => {
    // An open list and a canvas drag take the key first.
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (current === null) return;
    if (useEpicDndStore.getState().activeSource !== null) return;
    event.preventDefault();
    event.stopPropagation();
    leaveRequests(slot);
  };
  const button = (label: string, delta: 1 | -1): ReactNode => (
    <Button
      type="button"
      size={phone ? "icon-line-touch" : "icon-xs"}
      variant="muted"
      aria-label={label}
      onClick={() => step(delta)}
      onKeyDown={leaveOnEscape}
    >
      {delta === -1 ? <ChevronUp aria-hidden /> : <ChevronDown aria-hidden />}
    </Button>
  );
  return (
    <span
      data-requests-stepper=""
      className={cn("flex items-center", !phone && "pe-0.5")}
    >
      {button(several ? "Previous request" : "Go to request", -1)}
      {several ? button("Next request", 1) : null}
      {current === null ? null : (
        <span className="sr-only focus-within:not-sr-only">
          <Button
            type="button"
            size="xs"
            variant="muted"
            onClick={(event) => {
              const pane =
                event.currentTarget.closest<HTMLElement>("[data-chat-pane]");
              if (pane !== null && slot !== null) focusCurrentCard(slot, pane);
            }}
            onKeyDown={leaveOnEscape}
          >
            Go to card
          </Button>
        </span>
      )}
    </span>
  );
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
  const slot = use(OpenRequestsShownContext);
  const land = useLandOnRequest();
  const current = placeIndex(entries, currentPlace(useOpenRequestPlace()));
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Opened while stepping, it opens at the current row.
  useEffect(() => {
    revealCurrentRow(listRef.current);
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
          const pane = list.closest<HTMLElement>("[data-chat-pane]");
          focusChip(list);
          land(entries, entries.indexOf(entry));
          if (byKeyboard && pane !== null && slot !== null)
            focusCurrentCard(slot, pane);
        }}
      />
    </div>
  );
}

/**
 * Scrolls `list` so the current request's row stands at its top when any of it
 * is outside the list's view; nothing when it is all in view. The list only:
 * the page and the panes around it never move.
 */
function revealCurrentRow(list: HTMLElement | null): void {
  const row = list?.querySelector<HTMLElement>('[aria-current="true"]');
  if (!list || !row) return;
  const box = list.getBoundingClientRect();
  const edge = row.getBoundingClientRect();
  if (edge.top >= box.top && edge.bottom <= box.bottom) return;
  list.scrollTop += edge.top - box.top;
}

/**
 * The rows of the open requests, in the list and in the phone's sheet: each
 * its kind, the child it is for and its title.
 */
function OpenRequestRows(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
  readonly workspaceRoots: ReadonlyArray<string>;
  /** The current request's row, or `null`. */
  readonly current: number | null;
  readonly onReply: ((request: InputChatRequest) => void) | null;
  readonly onSelect: (entry: OpenRequestEntry, byKeyboard: boolean) => void;
}): ReactNode {
  const phone = useIsMobileViewport();
  return props.entries.map((entry, at) => {
    const title = entryTitle(entry, props.workspaceRoots);
    const onReply = props.onReply;
    const inputRequest =
      onReply !== null && entry.child === null && entry.request.kind === "input"
        ? entry.request
        : null;
    return (
      <div key={entry.id} className="flex min-w-0 items-center gap-1">
        <button
          type="button"
          data-request-row={entry.id}
          aria-current={props.current === at ? "true" : undefined}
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
            {KIND_NOUN[entry.kind].label}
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
    );
  });
}

/**
 * What a child agent asks permission for, above the message box, drawn by the
 * card its own chat draws and answered there: one card at a time, the current
 * request's when it is a child's. It has a place of its own because it has none in this
 * chat's transcript. A landing on it flashes as one in the transcript does,
 * and it is marked for as long as it is the current one.
 */
export function ChildRequestSlot(props: {
  readonly entry: ChildRequestEntry;
}): ReactNode {
  const phone = useIsMobileViewport();
  const { id, child } = props.entry;
  const blockId = entryBlockId(props.entry);
  const slot = use(OpenRequestsShownContext);
  useLayoutEffect(() => {
    if (slot !== null) slot.store.setState({ stoodEntryId: id });
  }, [slot, id]);
  const place = currentPlace(useOpenRequestPlace());
  const landing = place !== null && place.entry.id === id ? place.landing : 0;
  const [faded, setFaded] = useState(0);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setFaded(landing),
      CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
    );
    return () => {
      window.clearTimeout(timer);
    };
  }, [landing]);
  const flash = useNavigationHighlightStore(
    landing === 0 || landing === faded ? null : child.chat.id,
    blockId,
    landing,
  );
  return (
    // The strip under the card covers the conversation in the gap above the
    // dock's line.
    <div
      data-testid="child-request-slot"
      className="relative after:absolute after:inset-x-0 after:top-full after:-mt-px after:h-4.75 after:bg-canvas after:content-['']"
    >
      <div
        className={cn(
          "overflow-y-auto overscroll-contain pb-2",
          // A phone's card stacks its buttons, and is there because the
          // person asked for it.
          phone ? "max-h-[min(50dvh,50cqh)]" : "max-h-[min(28dvh,30cqh)]",
        )}
      >
        <NavigationHighlightStoreContext value={flash}>
          <ChatBlockNavigationAnchor
            key={id}
            blockId={blockId}
            className="rounded-4xl"
          >
            <ChildRequestCard entry={child} />
          </ChatBlockNavigationAnchor>
        </NavigationHighlightStoreContext>
      </div>
    </div>
  );
}

/**
 * What a child agent asks permission for, drawn by the card its own chat
 * draws, under the child's chat scope: its session, its host, its owner.
 */
function ChildRequestCard(props: {
  readonly entry: ChildChatRequest | ChildChatApproval;
}): ReactNode {
  const { entry } = props;
  const { chat } = entry;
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
  const forChild: ChildAgentLink = {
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
  };
  return (
    <ChatAttachmentScopeContext.Provider value={childScope}>
      {"request" in entry ? (
        <RequestPermissionCard
          subject={permissionSubjectOf(entry.request)}
          stamp={{
            requestId: entry.request.id,
            input: null,
            secret: null,
            settlement: null,
          }}
          forChild={forChild}
        />
      ) : (
        <ChildApprovalCard entry={entry} forChild={forChild} />
      )}
    </ChatAttachmentScopeContext.Provider>
  );
}

function permissionSubjectOf(
  request: ChildChatRequest["request"],
): PermissionSubject {
  const { approval, listening } = request.payload;
  if (listening !== undefined) return { kind: "listening", listening };
  if (approval.kind === "fileEdit") {
    return {
      kind: "fileEdit",
      paths: approval.card.paths,
      operation: approval.card.operation,
    };
  }
  const { toolName } = approval.card;
  return {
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
  const open = useRequestsSheetOpen();
  const slot = use(OpenRequestsShownContext);
  const setOpen = (next: boolean): void => {
    if (slot !== null) slot.store.setState({ sheetOpen: next });
  };
  useEffect(() => {
    if (slot === null) return undefined;
    const chatKey = chatDockKey(slot.epicId, slot.chatId);
    return () => {
      if (!slot.store.getState().sheetOpen) return;
      slot.store.setState({ sheetOpen: false });
      useChatDockOpenStore.getState().setRequestsList(chatKey, true);
    };
  }, [slot]);
  const markRef = useRef<HTMLSpanElement | null>(null);
  // What takes focus once the sheet has closed, in place of the chip.
  const focusOnClose = useRef<"composer" | "card" | null>(null);
  const replyAction = useOpenRequestReply();
  const land = useLandOnRequest();
  const place = useOpenRequestPlace();
  const stepped = placeWords(place);
  const current = placeIndex(entries, currentPlace(place));
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  // The drawer portals to <body>; re-assert the theme there, as every sheet
  // does (`TouchActionsSheet`).
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const kinds = kindsText(entries);
  return (
    <Drawer direction="bottom" open={open} onOpenChange={setOpen}>
      <span ref={markRef} className="contents">
        <TooltipsOnVisibleFocusContext value>
          <ChatDockCompactChip
            caption={null}
            variant="pill"
            tone="attention"
            icon={<NeedsYouDot />}
            text={
              stepped === null
                ? `${entries.length}`
                : stepped.replace(" of ", "/")
            }
            working={false}
            lineDeltas={null}
            awake={false}
            label={openRequestsLabel(entries, stepped)}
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
        </TooltipsOnVisibleFocusContext>
      </span>
      <DrawerContent
        data-testid="open-requests-sheet"
        data-theme={themePreset}
        className={cn(resolvedTheme === "dark" && "dark")}
        onCloseAutoFocus={(event) => {
          const target = focusOnClose.current;
          focusOnClose.current = null;
          if (target === "composer" && replyAction !== null) {
            event.preventDefault();
            focusIntroComposer(replyAction.chatId);
          }
          const pane =
            markRef.current?.closest<HTMLElement>("[data-chat-pane]") ?? null;
          if (target === "card" && slot !== null && pane !== null) {
            event.preventDefault();
            focusCurrentCard(slot, pane);
          }
        }}
      >
        <DrawerHeader>
          <DrawerTitle>Open requests</DrawerTitle>
        </DrawerHeader>
        <div
          // Opened while stepping, it opens at the current row.
          ref={revealCurrentRow}
          className="flex max-h-[50svh] flex-col gap-1 overflow-y-auto overscroll-contain px-4 pb-safe-bottom-gutter"
        >
          <OpenRequestRows
            entries={entries}
            workspaceRoots={mentionRootsFromWorktreeBinding(worktreeBinding)}
            current={current === -1 ? null : current}
            onReply={
              replyAction === null
                ? null
                : (request) => {
                    replyAction.reply(request);
                    focusOnClose.current = "composer";
                    setOpen(false);
                  }
            }
            onSelect={(entry, byKeyboard) => {
              if (byKeyboard) focusOnClose.current = "card";
              land(entries, entries.indexOf(entry));
            }}
          />
        </div>
      </DrawerContent>
    </Drawer>
  );
}
