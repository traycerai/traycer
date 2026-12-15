import {
  Fragment,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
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
  RequestPermissionCard,
  type PermissionSubject,
} from "@/components/chat/segments/request-permission-card";
import {
  CHILD_REQUEST_ATTRIBUTE,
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
 * request, its kind, the child it is for and its title. A row lands on the
 * request's card: our own in the transcript, a child's in the stack above the
 * line. Previous and next in its header step through them. On a phone a
 * child's row opens its card in place, there being no stack, and landing on
 * our own closes the list so the card shows. Escape closes it and leaves focus
 * on the chip.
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
  const [index, setIndex] = useState<number | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const listNode = listRef.current;
    if (listNode === null) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (useEpicDndStore.getState().activeSource !== null) return;
      event.preventDefault();
      onClose();
      const segment =
        listNode.ownerDocument.getElementById(requestsSegmentId(listId)) ??
        listNode
          .closest('[data-testid="chat-lower-dock"]')
          ?.querySelector("[data-dock-phone-chip]");
      segment?.querySelector("button")?.focus();
    };
    listNode.addEventListener("keydown", onKeyDown);
    return () => {
      listNode.removeEventListener("keydown", onKeyDown);
    };
  }, [listId, onClose]);
  const jumpTo = (entry: OpenRequestEntry): void => {
    if (entry.child === null) {
      jumpToBlock(entry.request.blockId);
      return;
    }
    // The child's card stands in this tile's stack above the line.
    listRef.current
      ?.closest("[data-chat-lower-surfaces]")
      ?.querySelector(
        `[${CHILD_REQUEST_ATTRIBUTE}="${CSS.escape(entry.request.id)}"]`,
      )
      ?.scrollIntoView({ block: "nearest" });
  };
  const step = (delta: 1 | -1): void => {
    // Unstepped, Next lands on the first request and Previous on the last.
    const from = index ?? (delta === 1 ? -1 : 0);
    const next = (from + delta + entries.length) % entries.length;
    setIndex(next);
    jumpTo(entries[next]);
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
      className="pointer-events-auto flex max-h-[40vh] flex-col overflow-y-auto p-1.25"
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
        current={index}
        expandedId={phone ? expandedId : null}
        onSelect={(entry, at) => {
          if (phone && entry.child !== null) {
            setExpandedId(
              expandedId === entry.request.id ? null : entry.request.id,
            );
            return;
          }
          setIndex(at);
          if (phone) onClose();
          jumpTo(entry);
        }}
      />
    </div>
  );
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
  readonly onSelect: (entry: OpenRequestEntry, at: number) => void;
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
          props.onSelect(entry, at);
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
 * phone draws none: their rows in the list open them.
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
      className="flex max-h-[28dvh] flex-col gap-2 overflow-y-auto overscroll-contain pb-2"
    >
      {children.map((entry) => (
        <div
          key={entry.request.id}
          {...{ [CHILD_REQUEST_ATTRIBUTE]: entry.request.id }}
        >
          <ChildRequestCard entry={entry} />
        </div>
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
 * sheet, as the line's list would.
 */
export function OpenRequestsSheetChip(props: {
  readonly entries: ReadonlyArray<OpenRequestEntry>;
}): ReactNode {
  const { entries } = props;
  const [open, setOpen] = useState(false);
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
        <div className="flex flex-col gap-1 px-4 pb-safe-bottom-gutter">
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
