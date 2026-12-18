import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronUp, Reply } from "lucide-react";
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
import {
  RequestPermissionCard,
  type PermissionSubject,
} from "@/components/chat/segments/request-permission-card";
import { questionReplyText } from "@/components/chat/segments/request-question-values";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { courierBotNameOf } from "@/components/courier/use-courier-chat-scope";
import { focusIntroComposer } from "@/components/task-bots/intro-choices";
import {
  useRequestJump,
  useScopedChatSession,
  type ChildChatRequest,
  type ChildRequestChat,
} from "@/components/chat/use-open-chat-requests";
import { Button } from "@/components/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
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
import { deriveToolInputSummary } from "@/lib/segment-summary";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import { setCourierReply } from "@/stores/courier/courier-reply-store";

const KIND_NOUN: Readonly<
  Record<ChatRequest["kind"], { plural: string; label: string }>
> = {
  input: { plural: "Questions", label: "Question" },
  permission: { plural: "Permissions", label: "Permission" },
  secret: { plural: "Secrets", label: "Secret" },
};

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

function openRequestsHeadline(count: number): string {
  return `${count} ${count === 1 ? "needs" : "need"} you`;
}

/**
 * Says the bar's count to a screen reader as requests open and settle. It is
 * mounted while the bar is not, so the first request is announced too.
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

/** A request on the bar, and the child agent it is for when it is not ours. */
interface BarEntry {
  readonly request: ChatRequest;
  readonly childName: string | null;
  /** The child's request with its chat, for the card the sheet expands to. */
  readonly child: ChildChatRequest | null;
}

/**
 * The thin bar above the composer while the chat has open requests: how many,
 * of which kinds, and previous/next to land on each card in the transcript. A
 * phone gets one button that opens the list instead. The agent carries on
 * while requests are open, so the bar never reads as a wait.
 *
 * A child agent's open permission has no card in this transcript: it is drawn
 * in a stack above the bar, answered from here, and stepping lands on it there.
 */
export function OpenRequestsBar(props: {
  readonly requests: ReadonlyArray<ChatRequest>;
  readonly childRequests: ReadonlyArray<ChildChatRequest>;
}): ReactNode {
  const { requests, childRequests } = props;
  const jumpToBlock = useRequestJump();
  // One switch for both layouts: a phone's bar is the sheet's button, and its
  // child cards are in the sheet, not stacked above the bar.
  const phone = useIsMobileViewport();
  const store = useScopedChatSession();
  const worktreeBinding = useStore(store, (state) => state.worktreeBinding);
  const [index, setIndex] = useState<number | null>(null);
  const childCards = useRef(new Map<string, HTMLElement>());
  const entries: ReadonlyArray<BarEntry> = [
    ...requests.map((request) => ({ request, childName: null, child: null })),
    ...childRequests.map((entry) => ({
      request: entry.request,
      childName: entry.chat.name,
      child: entry,
    })),
  ];
  const headline = openRequestsHeadline(entries.length);
  const kinds = (["permission", "input", "secret"] as const)
    .map((kind) => ({
      kind,
      count: entries.filter((entry) => entry.request.kind === kind).length,
    }))
    .filter((entry) => entry.count > 0);
  const jumpTo = (entry: BarEntry): void => {
    if (entry.childName === null) {
      jumpToBlock(entry.request.blockId);
      return;
    }
    childCards.current
      .get(entry.request.id)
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
    // Padding, not margin, below: the slot around the bar paints the ground
    // under it, and a margin would leak out of that ground and show the
    // transcript through a strip above the message box.
    <div
      data-testid="open-requests-bar"
      className="flex flex-col gap-2 pb-2 @container"
    >
      {childRequests.length === 0 || phone ? null : (
        <div className="flex max-h-[28dvh] flex-col gap-2 overflow-y-auto overscroll-contain">
          {childRequests.map((entry) => (
            <div
              key={entry.request.id}
              ref={(node) => {
                if (node === null) return undefined;
                childCards.current.set(entry.request.id, node);
                return () => {
                  childCards.current.delete(entry.request.id);
                };
              }}
            >
              <ChildRequestCard entry={entry} />
            </div>
          ))}
        </div>
      )}
      {phone ? (
        <OpenRequestsSheet
          entries={entries}
          headline={headline}
          workspaceRoots={mentionRootsFromWorktreeBinding(worktreeBinding)}
          onSelect={jumpTo}
        />
      ) : (
        <div className="flex min-w-0 items-center gap-2 rounded-lg bg-foreground/3 py-1 pr-1.5 pl-3 text-ui-sm ring-1 ring-border ring-inset">
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full bg-warning"
          />
          <span className="shrink-0 font-medium text-warning-foreground">
            {headline}
          </span>
          {/* The kinds give way on a narrow column: the count and the steps stay. */}
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden @max-md:invisible">
            {kinds.map(({ kind, count }) => (
              <button
                key={kind}
                type="button"
                onClick={() => {
                  const at = entries.findIndex(
                    (entry) => entry.request.kind === kind,
                  );
                  setIndex(at);
                  jumpTo(entries[at]);
                }}
                className="inline-flex h-6 shrink-0 items-center rounded-full bg-foreground/6 px-2 text-ui-xs text-foreground/85 outline-none focus-visible:ring-3 focus-visible:ring-ring/40 pointer-fine:hover:bg-foreground/10"
              >
                {count === 1
                  ? KIND_NOUN[kind].label
                  : `${count} ${KIND_NOUN[kind].plural}`}
              </button>
            ))}
          </span>
          <span className="flex shrink-0 items-center gap-0.5">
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
          </span>
        </div>
      )}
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

/** The phone's bar: one button that lists the open requests in a sheet. */
function OpenRequestsSheet(props: {
  readonly entries: ReadonlyArray<BarEntry>;
  readonly headline: string;
  readonly workspaceRoots: ReadonlyArray<string>;
  readonly onSelect: (entry: BarEntry) => void;
}): ReactNode {
  const [open, setOpen] = useState(false);
  // A child's row opens its card in the sheet: it has no transcript block.
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const focusComposerOnClose = useRef(false);
  const courierSkin = useCourierSkin();
  const attachmentScope = useChatAttachmentScope();
  const botName = useMaybeEpicStore(
    (s) =>
      courierSkin && attachmentScope !== null
        ? courierBotNameOf(s, attachmentScope.chatId)
        : null,
    null,
  );
  // The drawer portals to <body>; re-assert the theme there, as every sheet
  // does (`TouchActionsSheet`).
  const { resolvedTheme, themePreset } = useResolvedTheme();
  return (
    <Drawer direction="bottom" open={open} onOpenChange={setOpen}>
      <div className="rounded-lg bg-foreground/3 ring-1 ring-border ring-inset">
        <DrawerTrigger asChild>
          <Button type="button" size="touch" variant="ghost" className="w-full">
            <span
              aria-hidden
              className="size-1.5 shrink-0 rounded-full bg-warning"
            />
            <span className="font-medium text-warning-foreground">
              {props.headline}
            </span>
          </Button>
        </DrawerTrigger>
      </div>
      <DrawerContent
        data-testid="open-requests-sheet"
        data-theme={themePreset}
        className={cn(resolvedTheme === "dark" && "dark")}
        onCloseAutoFocus={(event) => {
          if (!focusComposerOnClose.current || attachmentScope === null) return;
          focusComposerOnClose.current = false;
          event.preventDefault();
          focusIntroComposer(attachmentScope.chatId);
        }}
      >
        <DrawerHeader>
          <DrawerTitle>Open requests</DrawerTitle>
        </DrawerHeader>
        <div className="flex flex-col gap-3 px-4 pb-safe-bottom-gutter">
          {props.entries.map((entry) => {
            const title = requestTitle(entry.request, props.workspaceRoots);
            const replyableQuestion =
              entry.child === null &&
              entry.request.kind === "input" &&
              attachmentScope !== null &&
              botName !== null
                ? {
                    request: entry.request,
                    scope: attachmentScope,
                    author: botName,
                  }
                : null;
            return (
              <Fragment key={entry.request.id}>
                <div className="flex min-w-0 items-center gap-1.5">
                  <button
                    type="button"
                    aria-expanded={
                      entry.child === null
                        ? undefined
                        : expandedId === entry.request.id
                    }
                    onClick={() => {
                      if (entry.child !== null) {
                        setExpandedId(
                          expandedId === entry.request.id
                            ? null
                            : entry.request.id,
                        );
                        return;
                      }
                      setOpen(false);
                      props.onSelect(entry);
                    }}
                    className="flex min-h-11 min-w-0 flex-1 flex-col gap-0.5 rounded-md border border-border/70 px-3 py-2 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50 active:bg-foreground/8"
                  >
                    <span className="text-ui-xs font-semibold text-muted-foreground">
                      {KIND_NOUN[entry.request.kind].label}
                    </span>
                    {entry.childName === null ? null : (
                      <span className="text-ui-xs break-words text-muted-foreground">
                        {entry.childName}
                      </span>
                    )}
                    <span className="font-medium break-words text-foreground">
                      {title}
                    </span>
                  </button>
                  {replyableQuestion === null ? null : (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm-touch"
                      aria-label={`Reply to ${title}`}
                      onClick={() => {
                        setCourierReply(
                          {
                            hostId: replyableQuestion.scope.hostId,
                            chatId: replyableQuestion.scope.chatId,
                          },
                          {
                            author: replyableQuestion.author,
                            text: questionReplyText(
                              replyableQuestion.request.payload,
                            ),
                            quoted: {
                              kind: "block",
                              blockId: replyableQuestion.request.blockId,
                            },
                          },
                        );
                        focusComposerOnClose.current = true;
                        setOpen(false);
                      }}
                    >
                      <Reply className="size-4" aria-hidden />
                    </Button>
                  )}
                </div>
                {entry.child !== null && expandedId === entry.request.id ? (
                  <div className="min-w-0">
                    <ChildRequestCard entry={entry.child} />
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
