import { OpeningStopContext } from "@/components/chat/opening-stop-context";
import { ConfirmTurnStop } from "@/components/chat/confirm-turn-stop";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  getChatSessionRegistry,
  useExistingChatSessionHandle,
} from "@/lib/registries/chat-session-registry";
import {
  openingStopFor,
  matchesOpeningSeed,
  selectOpeningHandoff,
  localOpeningSeed,
  stopOpening,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  accessRefusesSend,
  connectionChatAccessVerdict,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import {
  chatAccessWait,
  type ChatAccessWait,
} from "@/stores/chats/chat-access-wait";
import type { OpeningTarget } from "@/stores/chats/opening-stop";
/**
 * A hosted chat record drawn before its task opens: a new task's first chat,
 * whose slot publishes geometry while the task's session handle is still on
 * its way (`TileSurfaceSlot`). The record draws the first message, the
 * message box and the chat's chrome from the handoff Send saved, and the live
 * chat takes each over as it draws its own: the box in place, the rest in
 * the commit the live chat first draws it in.
 */
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { jsonValuesEqual } from "@/lib/json-values-equal";
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { OpeningContextUsage } from "@/components/chat/context-usage-chip";
import { OpeningBotBoxContext } from "@/components/layout/voice/composer-call-context";
import { useHostRunsOlderTraycer } from "@/lib/bots-in-tasks/older-computer";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  OpeningChatComposerOwner,
  type OpeningComposerPreLive,
} from "@/components/chat/composer/opening-chat-composer";
import {
  OpeningBotContext,
  useCourierChatSkin,
  useIsCourierChat,
} from "@/components/courier/use-courier-chat";
import {
  openingPreviews,
  openingQueueItems,
  enqueueFollowUp,
  useOpeningPress,
  useChatTileOpening,
  type ChatTileOpening,
  type OpeningChat,
} from "@/components/epic-canvas/renderers/chat-tile-opening";
import { OpeningWorkspaceControls } from "@/components/epic-canvas/renderers/chat-tile-opening-body";
import {
  namesOpeningTile,
  type OpeningRecord,
} from "@/components/epic-canvas/surface-host/opening-record";
import type { TileSurfaceEnvironment } from "@/components/epic-canvas/surface-host/tile-surface-environment-registry";
import type { OpeningChatDraft } from "@/lib/composer/opening-chat-draft";
import {
  holdPendingTaskSelection,
  holdPendingTaskText,
  pendingTaskSelection,
  isTaskCreatePending,
  pendingTaskText,
  subscribeTaskReservations,
  taskReservationsSnapshot,
  useTaskCreatePending,
} from "@/stores/home/pending-task";

const CHAT_STILL_LOADS = "Loading conversation…";

interface OpeningChatRecordDockProps {
  readonly opening: OpeningRecord;
  readonly environment: TileSurfaceEnvironment;
  readonly presented: boolean;
  readonly focused: boolean;
  readonly composing: boolean;
  readonly children: ReactNode;
}

export function OpeningChatRecordDock(
  props: OpeningChatRecordDockProps,
): ReactNode {
  const { chat, tile } = props.opening;
  const { chatId, hostId } = chat;
  const owner = useAuthStore((state) => state.profile?.userId === chat.userId);
  const initial = useChatTileOpening(chat, true);
  const olderHost = useHostRunsOlderTraycer(hostId);
  // Both transcripts are children of this record. Keep the local previews
  // here while the live list acquires its own chat-scoped attachment URLs.
  const [images] = useState(() => {
    return owner && initial !== null
      ? openingPreviews(initial.rows.message)
      : null;
  });
  const previews =
    owner && namesOpeningTile(props.environment, tile) ? images : null;
  const openingBot = useMemo(
    () => ({ chatId, hostId, previews }),
    [chatId, hostId, previews],
  );
  return (
    <OpeningBotContext value={openingBot}>
      <OpeningBotBoxContext
        value={
          owner &&
          !olderHost &&
          props.environment?.presentation.readOnly !== true
            ? chat
            : null
        }
      >
        <OpeningChatDockOwner {...props} initial={initial} />
      </OpeningBotBoxContext>
    </OpeningBotContext>
  );
}

function localTarget(chat: OpeningChat): OpeningTarget | null {
  if (!chat.userId) return null;
  const row = localOpeningSeed(useInitialChatHandoffStore.getState(), chat);
  if (
    !row?.messageId ||
    !row.clientActionId ||
    row.chatId !== chat.chatId ||
    row.hostId !== chat.hostId
  )
    return null;
  return {
    ...chat,
    ...(row.opensNewTask ? {} : { sentDraftId: row.key }),
    userId: chat.userId,
    messageId: row.messageId,
    clientActionId: row.clientActionId,
  };
}

const subscribeToNothing = () => () => undefined;

function currentTarget(target: OpeningTarget): boolean {
  if (useAuthStore.getState().profile?.userId !== target.userId) return false;
  const state = useInitialChatHandoffStore.getState();
  const row = selectOpeningHandoff(state, target);
  if (row && !matchesOpeningSeed(target, row)) return false;
  const handle = getChatSessionRegistry().peek(
    target.epicId,
    target.chatId,
    target.hostId,
  );
  if (!handle) return row !== null;
  if (handle.userId !== target.userId || handle.servingHostId !== target.hostId)
    return false;
  const live = handle.store.getState();
  const verdict = connectionChatAccessVerdict(live);
  if (
    accessRefusesSend(verdict) ||
    (verdict.kind === "allowed" && live.access?.canAct === false)
  )
    return false;
  if (live.activeTurn)
    return live.activeTurn.userMessageId === target.messageId;
  const delivery = live.messageDelivery;
  if (delivery?.messageId === target.messageId)
    return (
      delivery.state.phase === "pending" || delivery.state.phase === "preparing"
    );
  return row !== null;
}

function sameTarget(
  target: OpeningTarget | null,
  pressed: OpeningTarget,
): boolean {
  return (
    target !== null &&
    target.sentDraftId === pressed.sentDraftId &&
    target.clientActionId === pressed.clientActionId &&
    target.messageId === pressed.messageId &&
    target.userId === pressed.userId &&
    target.epicId === pressed.epicId &&
    target.hostId === pressed.hostId &&
    target.chatId === pressed.chatId
  );
}

function presentsSender(props: OpeningChatRecordDockProps): boolean {
  const {
    environment,
    opening: { chat, tile },
  } = props;
  return (
    props.presented &&
    namesOpeningTile(environment, tile) &&
    (!environment || environment.identity.hostId === chat.hostId)
  );
}

/** The chat's access answer, heard from whichever session asks for it. */
function accessThroughSession(chat: OpeningChat): ChatAccessWait {
  return {
    onConfirmation: (confirm) => {
      const registry = getChatSessionRegistry();
      let handle: ChatSessionStoreHandle | null = null;
      let stopHearing = (): void => undefined;
      const follow = (): void => {
        const next = registry.peek(chat.epicId, chat.chatId, chat.hostId);
        if (next === handle) return;
        stopHearing();
        handle = next;
        stopHearing =
          next === null
            ? () => undefined
            : chatAccessWait(next.store).onConfirmation(confirm);
      };
      follow();
      const stopFollowing = registry.subscribe(follow);
      return () => {
        stopFollowing();
        stopHearing();
      };
    },
  };
}

/** What the box runs on before the live chat: what this browser kept of it, or its first message. */
function usePreLiveBox(
  opening: OpeningRecord,
  focused: boolean,
  firstMessage: OpeningComposerPreLive | null,
): OpeningComposerPreLive | null {
  const { chat, returning, tile } = opening;
  const awaitsAccess = useMemo(() => accessThroughSession(chat), [chat]);
  const kept = useMemo<OpeningComposerPreLive | null>(
    () =>
      returning === null
        ? null
        : {
            isActive: focused,
            awaitsAccess,
            settingsSeed: returning,
            workspaceControls: (
              <OpeningWorkspaceControls
                chat={chat}
                usageChip={
                  <OpeningContextUsage harnessId={returning.harnessId} />
                }
                viewTabId={tile.viewTabId}
              />
            ),
            onSubmitMessage: null,
            topSpacing: "connected",
            sendDisabled: true,
            sendDisabledHint: CHAT_STILL_LOADS,
            sendDisabledNotice: "tooltip",
            activeTurnStatus: null,
            stopDisabled: true,
          },
    [awaitsAccess, chat, focused, returning, tile.viewTabId],
  );
  return kept ?? firstMessage;
}

function OpeningChatDockOwner(
  props: OpeningChatRecordDockProps & {
    readonly initial: ChatTileOpening | null;
  },
): ReactNode {
  const { opening, environment, focused, initial } = props;
  const { chat, tile } = opening;
  const settings = initial?.settings ?? null;
  const phone = useIsMobileViewport();
  const owner = useAuthStore((state) => state.profile?.userId === chat.userId);
  const heldStop = useInitialChatHandoffStore((state) =>
    openingStopFor(state, chat),
  );
  const [confirmation, confirm] = useState<OpeningTarget | null>(null);
  const handle = useExistingChatSessionHandle(
    chat.epicId,
    chat.chatId,
    chat.hostId,
  );
  const [target] = useState(() => localTarget(chat));
  const establishing = environment?.presentation.establishing === true;
  const available =
    owner &&
    presentsSender(props) &&
    (!environment?.presentation.readOnly || establishing);
  const eligible = useSyncExternalStore(
    handle?.store.subscribe ?? subscribeToNothing,
    () =>
      available &&
      target !== null &&
      chat.chatId === target.chatId &&
      chat.hostId === target.hostId &&
      chat.epicId === target.epicId &&
      currentTarget(target),
    () => false,
  );
  const stopping = heldStop !== undefined;
  const queueWhileStopping =
    eligible && heldStop !== undefined && sameTarget(target, heldStop.target);
  const request = useMemo(() => {
    if (!eligible || !target) return null;
    return () => {
      if (!currentTarget(target)) return null;
      if (phone) {
        confirm(target);
        return null;
      }
      return stopOpening(target).id;
    };
  }, [eligible, target, phone]);
  const offerChildren = useRef<((messageId: string) => boolean) | null>(null);
  const gate = useMemo(
    () => (request ? { confirm, offerChildren } : null),
    [request],
  );
  // A bot's working line stands on the box, and the queue's frame on it
  // where the chat's queue lists the follow-ups (`OpeningChatTranscript`).
  const lineDrawn = useIsCourierChat(chat.chatId);
  const steerByDefault = useCourierChatSkin(chat.chatId);
  const queued =
    initial !== null &&
    openingQueueItems(initial.rows.followUps, steerByDefault).length > 0;
  const waitingRef = useRef<WaitingDraft | null>(null);
  const unsent = useUnsentOpeningDraft(chat, waitingRef);
  const capturePress = useOpeningPress(chat, focused);
  // The box's own settings, folders and Enter, from the first message, until
  // the live chat's composer takes the box over.
  const firstMessageBox = useMemo<OpeningComposerPreLive | null>(
    () =>
      settings === null
        ? null
        : {
            isActive: focused,
            settingsSeed: settings,
            workspaceControls: (
              <OpeningWorkspaceControls
                chat={chat}
                usageChip={
                  <OpeningContextUsage harnessId={settings.harnessId} />
                }
                viewTabId={tile.viewTabId}
              />
            ),
            queueWhileStopping,
            onSubmitMessage: (input) => {
              if (queueWhileStopping && (!target || !currentTarget(target)))
                return false;
              const held = pendingTaskText(chat.epicId);
              if (held === null)
                return enqueueFollowUp(
                  chat,
                  input,
                  steerByDefault,
                  capturePress(null),
                );
              const press: WaitingDraft = {
                held,
                revision: null,
                merged: false,
              };
              waitingRef.current = press;
              const current = capturePress(
                () =>
                  waitingRef.current === press &&
                  (press.revision === null
                    ? pendingTaskText(chat.epicId) === held
                    : readComposerDraftSnapshot(chat).revision ===
                      press.revision),
              );
              return enqueueFollowUp(chat, input, steerByDefault, () => {
                if (!current()) return false;
                return press.merged ? "merged" : true;
              });
            },
            topSpacing: lineDrawn || queued ? "connected" : "normal",
            openingDraft: unsent,
            sendDisabled: false,
            sendDisabledHint: null,
            sendDisabledNotice: "toast",
            activeTurnStatus: stopping ? "stopping" : "running",
            stopDisabled: stopping,
            onStopTurn: request,
          },
    [
      capturePress,
      queueWhileStopping,
      target,
      stopping,
      request,
      chat,
      focused,
      lineDrawn,
      queued,
      settings,
      steerByDefault,
      tile.viewTabId,
      unsent,
    ],
  );
  const preLive = usePreLiveBox(opening, focused, firstMessageBox);
  return (
    <OpeningChatComposerOwner
      tile={tile}
      hostId={chat.hostId}
      returning={opening.returning !== null}
      preLive={preLive}
      topJoin={queued ? "frame" : null}
      routeMatches={namesOpeningTile(environment, tile)}
      presented={props.presented}
      liveReadOnly={environment?.presentation.readOnly === true}
      establishing={establishing}
      openingStop={request}
      stopping={stopping}
      composing={props.composing}
    >
      <OpeningStopContext value={gate}>{props.children}</OpeningStopContext>
      {confirmation ? (
        <ConfirmTurnStop
          open
          onOpenChange={(open) => {
            if (!open) confirm(null);
          }}
          onConfirm={() => {
            confirm(null);
            if (
              !eligible ||
              !sameTarget(target, confirmation) ||
              !currentTarget(confirmation)
            )
              return;
            const live = handle?.store.getState();
            if (live?.activeTurn) {
              if (live.activeTurn.userMessageId !== confirmation.messageId)
                return;
              if (offerChildren.current?.(confirmation.messageId)) return;
            }
            const stop = stopOpening(confirmation);
            live?.adoptOpeningStop(stop);
          }}
        />
      ) : null}
    </OpeningChatComposerOwner>
  );
}

interface WaitingDraft {
  readonly held: JsonContent;
  revision: number | null;
  merged: boolean;
}

const mayAlwaysEdit = (): boolean => true;

/**
 * The box's draft while the task's create is out: nothing names the task to
 * a host or stores anything under it, so the text lives in the editor and in
 * the Send's own memory (`holdPendingTaskText`), which a quit loses. The
 * answer makes it the chat's draft (the Send writes it before the box hears),
 * in the same editor; a Send that ends without the task takes it back.
 * `undefined` once the create is answered.
 */
function useUnsentOpeningDraft(
  chat: OpeningChat,
  waitingRef: RefObject<WaitingDraft | null>,
): OpeningChatDraft | undefined {
  const { epicId, chatId } = chat;
  const pending = useTaskCreatePending(epicId);
  const confirmRef = useRef<(() => void) | null>(null);
  const draft = useMemo<OpeningChatDraft>(
    () => ({
      mayEdit: mayAlwaysEdit,
      onConfirmation: (confirm) => {
        confirmRef.current = confirm;
        return () => {
          if (confirmRef.current === confirm) confirmRef.current = null;
        };
      },
      unsent: {
        start: pendingTaskText(epicId),
        startSelection: pendingTaskSelection(epicId),
        hold: (content) => {
          waitingRef.current = null;
          holdPendingTaskText(epicId, content);
        },
        holdSelection: (selection) => {
          holdPendingTaskSelection(epicId, selection);
        },
        placeholder: null,
        sendOnly: false,
      },
    }),
    [epicId, waitingRef],
  );
  // Heard as the reservation turns from "reserved" to "adopted", before the
  // box re-renders out of this mode; a released one was not answered.
  useLayoutEffect(() => {
    let wasPending = isTaskCreatePending(epicId);
    return subscribeTaskReservations(() => {
      const nowPending = isTaskCreatePending(epicId);
      if (wasPending && !nowPending && createAnswered(epicId)) {
        // A waiting Enter follows only this edit into the exact revision
        // written by keepTyped. Retyping the same words is a different edit.
        const press = waitingRef.current;
        if (press) {
          const saved = readComposerDraftSnapshot({ epicId, chatId });
          press.revision = saved.revision;
          press.merged = !jsonValuesEqual(saved.content, press.held);
        }
        confirmRef.current?.();
      }
      wasPending = nowPending;
    });
  }, [waitingRef, epicId, chatId]);
  return pending ? draft : undefined;
}

function createAnswered(epicId: string): boolean {
  for (const reservation of taskReservationsSnapshot().values()) {
    if (reservation.epicId === epicId && reservation.state === "adopted")
      return true;
  }
  return false;
}
