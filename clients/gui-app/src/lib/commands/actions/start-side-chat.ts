import type { HostOwnerRead } from "@/lib/host/host-owner";
import { v4 as uuidv4 } from "uuid";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { CreateChatInitialMessageV15 } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";

import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import type { ExplicitTilePlacement } from "@/lib/canvas/tile-open/intent";
import {
  classifyRecoverableForkFailure,
  type RecoverableForkFailure,
} from "@/lib/chats/recoverable-fork-refusal";
import {
  sideChatTitle,
  type SideChatCommandName,
} from "@/lib/chats/side-chat-command";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  sendableOrTold,
  type SuppliedFiles,
} from "@/lib/composer/message-files";
import { extractPlainTextFromComposerJSONContent } from "@/lib/composer/tiptap-json-content";
import { isMobileApp } from "@/lib/mobile-app";
import { deriveWorkspaceMode } from "@/lib/worktree/workspace-mode";
import {
  recordDesktopDraftDeliveries,
  trackDesktopChatDraftSend,
  settleDesktopChatDraftSend,
  type DesktopDraftDelivery,
} from "@/lib/persist/landing-sends-port";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import {
  heldBackForNewOwner,
  tellHostOwnerChanged,
} from "@/lib/host/host-owner-notice";
import { paneTabRefs } from "@/stores/epics/canvas/actions";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  registerInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";

import {
  openCreatedChatWhenProjected,
  type CancelFn,
  type CreateChatCommand,
  type CreatedChatOpenIntent,
} from "./new-chat";
import type { RunHistoryOverride } from "@/stores/composer/composer-toolbar-store";
import { recordModelStandIn } from "@/stores/composer/model-stand-in-store";

/**
 * The `/btw` side chat (`lib/chats/side-chat-command.ts`): fork the source chat
 * at its latest checkpoint and ask `content` there, leaving the source
 * untouched - mid-turn included, which is the point.
 *
 * One `epic.createChat` does all of it: `forkSource: {boundary: "latest"}`
 * seeds the history (the host resolves the boundary itself and natively forks
 * the provider session on the fork's first turn), `initialMessage` starts that
 * first turn before the renderer has even subscribed, and `parentId` files the
 * side chat under the conversation it was asked from.
 *
 * ## The question is never lost
 *
 * With something to ask, the message rides the same initial-chat handoff the
 * in-Epic new-conversation modal uses: registered BEFORE the create so the
 * canvas eager-opens the tile at `placement`, and driven to a fallback `send`
 * by the tile if the host answers without `initialTurnStarted`. A bare `/btw`
 * has nothing to hand off and opens the fork once it projects, like the fork
 * dialog.
 *
 * The two ways a latest-checkpoint fork can be refused without anything being
 * wrong - the source has not replied yet, or the target host predates
 * `epic.createChat@1.1` - are the clone flow's two recoverable arms
 * (`classifyRecoverableForkFailure`), and get its recovery: retry EXACTLY once
 * without `forkSource`, so the question is still asked, just without history.
 * The shared create toast stays silent on those two by the same classifier.
 *
 * ## In a bot's chat, a thread
 *
 * Asked in a bot's or a thread's chat (`thread` set), the side conversation
 * is a new thread of that bot that is also the fork: the same create and
 * handoff, with `thread` beside `forkSource`. It works in the source's
 * folders as any fork does, takes the same prefixed `Side - ` / `BTW - ` title
 * (`sideChatTitle`), and opens in the task's side pane like any other thread. Its recovery is a thread
 * with none of the conversation.
 */
export interface StartSideChatArgs {
  readonly epicId: string;
  readonly tabId: string;
  /** The source tab's bound host, which the side chat is bound to for life. */
  readonly hostId: string;
  /** Who owned `hostId` when the question was pressed. */
  readonly hostOwner: HostOwnerRead | null;
  readonly userId: string;
  readonly sourceChatId: string;
  /** The source's RAW stored title (`""` when untitled), for the fallback. */
  readonly sourceChatTitle: string;
  /**
   * The owner this tile renders for the source chat, or `null` when it does
   * not know - the host's anti-squatting hint, never a guess (see the
   * `sourceOwnerUserId` docs on `epic.createChat`'s fork source).
   */
  readonly sourceOwnerUserId: string | null;
  readonly command: SideChatCommandName;
  /** The prompt with the command stripped; empty for a bare `/btw`. */
  readonly content: JsonContent;
  readonly files: SuppliedFiles;
  readonly browserAnnotations?: readonly BrowserAnnotationRecord[] | undefined;
  readonly settings: ChatRunSettings;
  /** The person's own pick where `settings` stand in for it. */
  readonly historyOverride: RunHistoryOverride | undefined;
  readonly draftDeliveries?: readonly DesktopDraftDelivery[];
  readonly accountContext: CreateChatInitialMessageV15["accountContext"];
  /** The source chat's visible workspace, so the fork works in the same place. */
  readonly worktreeIntent: WorktreeIntent | null;
  readonly placement: ExplicitTilePlacement | null;
  readonly createChat: CreateChatCommand;
  /** Fired right before the settings-only retry - the side chat still opens. */
  readonly onHistoryUnavailable: (reason: RecoverableForkFailure) => void;
  /** The bot whose thread the fork is, or `null` for a fork of its own. */
  readonly thread: SideChatThread | null;
}

/** The thread a side conversation asked in a bot's or a thread's chat becomes. */
export interface SideChatThread {
  readonly botChatId: string;
  /** Opens the thread `chatId`'s tab as it is asked, marked as being created. */
  readonly open: (chatId: string, name: string) => void;
  /** Opens the thread `chatId` of a bare `/btw` once the host has made it. */
  readonly openCreated: (chatId: string, name: string) => void;
}

export interface StartedSideChat {
  readonly cancel: CancelFn;
  /**
   * Whether the host made the chat: `true` once it accepts the create, `false`
   * when it refuses or fails it (after the fork's one retry without history)
   * or the side chat is cancelled first. The composer keeps the question until
   * this says `true`, so a create that fails leaves it in place.
   */
  readonly created: Promise<boolean>;
}

/**
 * Starts the side chat, or answers `null` when its message could not be
 * saved: nothing is created then, and the composer keeps its draft.
 */
export function startSideChat(args: StartSideChatArgs): StartedSideChat | null {
  const content = sendableOrTold(args.content, args.files);
  if (content === null) return null;
  const chatId = uuidv4();
  const messageId = uuidv4();
  const clientActionId = uuidv4();
  const now = Date.now();
  const hasMessage = contentIsSubmittable(args.content);
  const thread = args.thread;
  const title = sideChatTitle(
    args.command,
    extractPlainTextFromComposerJSONContent(args.content),
    args.sourceChatTitle,
  );
  const worktreeIntent = args.worktreeIntent;
  const scope = {
    hostId: args.hostId,
    userId: args.userId,
    epicId: args.epicId,
  };
  const draftScope = {
    hostId: args.hostId,
    accountId: args.userId,
    epicId: args.epicId,
    chatId,
  };
  if (hasMessage) {
    const saved = registerInitialChatHandoff({
      ...scope,
      hostOwner: args.hostOwner,
      chatId,
      content: args.content,
      browserAnnotations: args.browserAnnotations,
      accountContext: args.accountContext,
      settings: args.settings,
      worktreeIntent,
      placement: thread === null ? args.placement : null,
      opensNewTask: false,
      messageId,
      clientActionId,
      createdAt: now,
      ...(args.draftDeliveries === undefined
        ? {}
        : { draftDeliveries: args.draftDeliveries }),
    });
    if (!saved) return null;
    if (
      !trackDesktopChatDraftSend(draftScope, messageId, args.draftDeliveries, {
        clientActionId,
        content: args.content,
        browserAnnotations: args.browserAnnotations,
        accountContext: args.accountContext,
        settings: args.settings,
        worktreeIntent,
      })
    ) {
      useInitialChatHandoffStore.getState().consume(scope);
      return null;
    }
    // Opened now, as the handoff would open a fork's tab, but where threads
    // open; the handoff finds it open and leaves it there.
    if (thread !== null) thread.open(chatId, title);
  }
  const initialMessage: CreateChatMutationInput["initialMessage"] = hasMessage
    ? {
        messageId,
        clientActionId,
        content,
        ...(args.browserAnnotations?.length
          ? { browserAnnotations: [...args.browserAnnotations] }
          : {}),
        sender: { type: "user", userId: args.userId },
        settings: args.settings,
        accountContext: args.accountContext,
        sentFromHostId: readLocalHostIdSnapshot(),
      }
    : null;

  let cancelled = false;
  let projectionCancel: CancelFn | null = null;
  let settleCreated: (made: boolean) => void = () => undefined;
  const created = new Promise<boolean>((resolve) => {
    settleCreated = resolve;
  });

  const attempt = (
    forkSource: CreateChatMutationInput["forkSource"] | null,
  ): void => {
    args.createChat(
      thread === null
        ? {
            epicId: args.epicId,
            hostId: args.hostId,
            hostOwner: args.hostOwner,
            parentId: args.sourceChatId,
            title,
            chatId,
            settings: args.settings,
            workspaceMode: deriveWorkspaceMode(
              worktreeIntent?.entries.length ?? 0,
              worktreeIntent,
            ),
            worktreeIntent,
            initialMessage,
            forkSource,
          }
        : {
            epicId: args.epicId,
            hostId: args.hostId,
            hostOwner: args.hostOwner,
            parentId: thread.botChatId,
            title,
            chatId,
            settings: args.settings,
            // With no folders of the source's, the host gives the thread its
            // bot's.
            ...(worktreeIntent === null
              ? {}
              : {
                  workspaceMode: deriveWorkspaceMode(
                    worktreeIntent.entries.length,
                    worktreeIntent,
                  ),
                  worktreeIntent,
                }),
            initialMessage,
            forkSource,
            thread: {
              botChatId: thread.botChatId,
              anchorMessageId: null,
              anchorAt: null,
            },
          },
      {
        onSuccess: (result) => {
          if ("refusal" in result && result.refusal !== undefined) {
            if (args.draftDeliveries !== undefined)
              settleDesktopChatDraftSend(draftScope, messageId, false);
            if (hasMessage) {
              useInitialChatHandoffStore
                .getState()
                .markFailedByAction(
                  scope,
                  chatId,
                  clientActionId,
                  "Couldn't start the side conversation.",
                );
            }
            settleCreated(false);
            return;
          }
          recordModelStandIn(chatId, args.settings, args.historyOverride);
          settleCreated(true);
          Analytics.getInstance().track(AnalyticsEvent.ChatForked, {
            source: "direct_ui",
            include_history: forkSource !== null,
          });
          if (hasMessage) {
            // The handoff owns the open and the send from here. Turn-overlap:
            // the host already started the turn from `initialMessage`, so the
            // tile's driver must not send it again.
            if (result.initialTurnStarted === true) {
              if (args.draftDeliveries !== undefined)
                settleDesktopChatDraftSend(draftScope, messageId, true);
              useInitialChatHandoffStore
                .getState()
                .markInitialTurnStarted(scope, chatId);
            }
            return;
          }
          recordDesktopDraftDeliveries(args.draftDeliveries);
          if (cancelled) return;
          if (thread !== null) {
            thread.openCreated(result.chatId, title);
            return;
          }
          projectionCancel = openCreatedChatWhenProjected(
            openIntentForPlacement(args, result.chatId),
          );
        },
        onError: (error: HostRpcError) => {
          if (forkSource !== null) {
            const recoverable = classifyRecoverableForkFailure(error);
            if (recoverable !== null) {
              if (!cancelled) args.onHistoryUnavailable(recoverable);
              attempt(null);
              return;
            }
          }
          // `markFailedByAction`, not `markFailed`: the handoff key is
          // {user, epic} only, so a later create in this epic may already have
          // replaced the entry; fail only the handoff still carrying these ids.
          // The toast (with the host's reason) is the shared create hook's.
          if (hasMessage) {
            if (hostWriteFailureOutcome(error, args.hostId) !== "unknown")
              settleDesktopChatDraftSend(draftScope, messageId, false);
            useInitialChatHandoffStore
              .getState()
              .markFailedByAction(
                scope,
                chatId,
                clientActionId,
                "Couldn't start the side conversation.",
              );
          }
          settleCreated(false);
          // The composer kept the question.
          if (heldBackForNewOwner(error, args.hostOwner, args.hostId))
            tellHostOwnerChanged();
        },
      },
    );
  };

  attempt({
    boundary: "latest",
    sourceChatId: args.sourceChatId,
    sourceOwnerUserId: args.sourceOwnerUserId,
  });

  const cancel = (): void => {
    if (cancelled) return;
    cancelled = true;
    settleCreated(false);
    if (projectionCancel !== null) {
      projectionCancel();
      projectionCancel = null;
    }
    // The handoff is registered BEFORE the create and lives in a global store,
    // so cancelling only the projection would leave it behind: a create answer
    // arriving after the source tile unmounted would still eager-open the tab
    // and send the question. `markFailedByAction` is terminal for exactly the
    // handoff carrying these ids - a later create in this epic has replaced the
    // {user, epic} entry with its own and must not be failed by this cancel.
    if (hasMessage) {
      useInitialChatHandoffStore
        .getState()
        .markFailedByAction(
          scope,
          chatId,
          clientActionId,
          "The side conversation was cancelled.",
        );
    }
  };
  return { cancel, created };
}

function openIntentForPlacement(
  args: StartSideChatArgs,
  chatId: string,
): CreatedChatOpenIntent {
  return {
    epicId: args.epicId,
    tabId: args.tabId,
    chatId,
    hostId: args.hostId,
    placement: args.placement,
    source: "direct_ui",
    provenance: "user",
  };
}

/**
 * Where a side chat asked from `sourceChatId`'s tile lands: BESIDE the pane
 * showing that tile, so the source keeps streaming in view - a side chat is
 * read beside its conversation, not instead of it. The "Side chats" placement
 * row decides how "beside" is drawn (a split to the pane's right, or a tab of
 * that pane); this only names the pane. Returns `null` - "place under the
 * Side chats row, unanchored" - when the source is not on this tab's canvas
 * (or on a phone, which shows one tile at a time), and the handoff degrades
 * the same way on its own if the pane closes before the fork projects.
 */
export function sideChatPlacementForTile(
  tabId: string,
  sourceChatId: string,
): ExplicitTilePlacement | null {
  if (isMobileApp()) return null;
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  if (canvas === undefined) return null;
  const pane = collectPanes(canvas.root).find((candidate) =>
    paneTabRefs(canvas, candidate).some(
      (ref) => ref.type === "chat" && ref.id === sourceChatId,
    ),
  );
  if (pane === undefined) return null;
  return { kind: "beside", paneId: pane.id, category: "side-chat" };
}
