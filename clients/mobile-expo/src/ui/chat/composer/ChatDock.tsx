import {
  memo,
  type Ref,
  use,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatRunSettings,
  OpenChatQueuedPromptItem,
} from "@traycer/protocol/host/agent/gui/subscribe";
import {
  type SideChatCommandSplit,
  splitLeadingSideChatCommand,
} from "@/lib/chats/side-chat-command";
import { contentIsSubmittable } from "@/lib/composer/composer-content";
import {
  subscribeComposerMentions,
  takeComposerMention,
} from "@/lib/composer/composer-mention-request";
import { chatNoun } from "@/lib/display-title";
import { takeRequestsFromQueue } from "@/lib/factory-dashboard/drafted-requests";
import {
  bindComposerDraftHost,
  unbindComposerDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { queuedPromptHasBegun } from "@/stores/chats/chat-effective-queue";
import {
  composerTurnStatus,
  resolvedTurnStatus,
} from "@/stores/chats/chat-run-activity";
import type { ChatSessionState } from "@/stores/chats/chat-session-store";
import {
  discardAppMessageDraft,
  useAppMessageDraftName,
} from "@/stores/composer/app-message-draft-store";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { Chat, ComputerClient, Thread } from "../../../client";
import { CreateRefused } from "../../create/creation";
import { RestingLine, useRestingChat } from "../../create/sandbox/resting";
import { useAppearance } from "../../appearance";
import { holdDraftMirror } from "../../drafts";
import { AppText, Symbol, toast } from "../../parts";
import { useNavigator, useStage } from "../../shell/navigator";
import { useScreenActive } from "../../shell/stack";
import { MoveSetup } from "../../task/move";
import type { Source } from "../../task/place/ChangeComputer";
import { Surface } from "../Chrome";
import { type ChatRoot, useFolderGate } from "../folders/gate";
import { Banner, BannerButton } from "../pickers/Banner";
import { rememberSent, type RunChange, useRun } from "../pickers/run";
import { PendingCards, useFieldReplaced } from "../segments/cards";
import { useOwnerName } from "../segments/cards/people";
import { useChatState } from "../segments/cards/session";
import type { ReplyTarget } from "../TranscriptScope";
import { WorkspaceRow } from "../WorkspaceRow";
import {
  closedFieldKey,
  closedFieldOf,
  sendRefusal,
  titleKind,
} from "./access";
import {
  AwayField,
  ClosedNotice,
  MessageBot,
  OlderActions,
} from "./ClosedNotice";
import {
  Composer,
  type ComposerHandle,
  type ComposerMessage,
} from "./Composer";
import { ContextRing, PinnedContext } from "./ContextRing";
import { chatKey } from "./draft-port";
import {
  clearsLater,
  EDIT_WAITS,
  type FieldEdit,
  holdsSent,
  mayEditMessage,
  mayModify,
  type QueuedEdit,
  sendEdit,
  type SentEdit,
} from "./editing";
import { useKeptRun } from "./kept-picks";
import { MoveFailed, useChatMove } from "./MoveLine";
import { useNotices } from "./notices";
import { type QueueActions, QueueList } from "./QueueList";
import { ChatRefusedContext } from "./refused";
import { startSideChat } from "./side-chat";
import { steerNow, useSteerQuestions } from "./steer";
import { confirmStop } from "./stop";
import { TeamLine } from "./TeamLine";
import { ImageMissing } from "./uploads";
import type { WorkPlace } from "./work/data";
import { WorkChip } from "./work/WorkChip";

export interface DockHandle {
  readonly reply: (target: ReplyTarget) => void;
  /** Sends words the person picked rather than typed. False when it did not go. */
  readonly sendText: (text: string) => boolean;
  /** Opens a message the person sent, to send it again in its place. */
  readonly edit: (message: ChatMessage) => void;
}

const NO_ROOTS: readonly ChatRoot[] = [];

/** An edit, and the field that shows it. */
type OpenEdit = FieldEdit & { readonly field: ComposerHandle };

const AUTO_WAITS = "Turning on Auto. Try again in a moment.";

/** A second tap on a button that just became Stop stops nothing. */
const STOP_GUARD_MS = 500;

const unchanged = ({ field, loaded }: OpenEdit): boolean =>
  JSON.stringify(field.read()) === JSON.stringify(loaded);

function notSent(): false {
  toast({
    message: "Not sent. Your message is still here. Try again.",
    tone: "error",
  });
  return false;
}

const isRunning = (state: ChatSessionState) =>
  resolvedTurnStatus(state, composerTurnStatus(state.runStatus));

/** Keeps the chat's draft on its computer too, so other devices can open it. */
function useMirroredDraft(
  computer: ComputerClient,
  hostId: string,
  epicId: string,
  chatId: string,
  title: string,
): void {
  useEffect(() => {
    const address = { epicId, chatId };
    bindComposerDraftHost(address, hostId);
    const release = holdDraftMirror(computer);
    return () => {
      release();
      unbindComposerDraftHost(address, hostId);
    };
  }, [computer, hostId, epicId, chatId]);
  const draftId = useComposerDraftStore(
    ({ drafts }) =>
      selectComposerDraft(drafts, { epicId, chatId })?.draftId ?? null,
  );
  useEffect(() => {
    if (draftId !== null)
      useComposerDraftStore
        .getState()
        .setComposerDraftTitles({ epicId, chatId }, title || null, null);
  }, [draftId, epicId, chatId, title]);
}

/** Everything over the end of a chat: what waits on the person, and the field. */
export const ChatDock = memo(function ChatDock({
  handle,
  computer,
  hostId,
  taskId,
  chat,
  thread,
  roots,
  detailed,
  onSent,
}: {
  handle: Ref<DockHandle>;
  computer: ComputerClient;
  hostId: string;
  taskId: string;
  chat: Chat;
  thread: Thread | null;
  /** Where the chat's files are, null until it has said. */
  roots: readonly ChatRoot[] | null;
  detailed: boolean;
  onSent: () => void;
}) {
  const session = thread?.session ?? null;
  const active = useScreenActive();
  const go = useNavigator();
  const { computer: serving, task: shown } = useStage();
  const taskTitle = shown?.id === taskId ? shown.title : "";
  const task = useMemo(
    () => ({ id: taskId, title: taskTitle }),
    [taskId, taskTitle],
  );
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const kind = titleKind(chat);
  const noun = chatNoun(kind);
  const [initiatorId] = useState(() => globalThis.crypto.randomUUID());
  useNotices(session, active);
  useMirroredDraft(computer, hostId, taskId, chat.id, chat.title);
  useSteerQuestions(session, initiatorId, noun);

  const resting = useRestingChat({ taskId, chat, session });
  const shut = closedFieldOf(
    useChatState(session, (state) => closedFieldKey(state, hostId, kind), ""),
  );
  const move = useChatMove(session, taskId, chat.id, hostId);
  // A chat on a sleeping sandbox takes a message and starts the sandbox for it.
  // One on its way to another computer keeps what is typed until it is there.
  const closed =
    shut?.action === "message-bot" || (resting === null && move.moving === null)
      ? shut
      : null;
  const overCopy =
    session?.servingHostId === POOL_HOST_ID && hostId !== POOL_HOST_ID;
  const refusedHere = use(ChatRefusedContext);
  const source = useMemo<Source>(
    () => ({ computer: serving, task, chat, kind, hostId }),
    [serving, task, chat, kind, hostId],
  );
  const loaded = useChatState(session, (state) => state.snapshotLoaded, false);
  const refusal = useChatState(
    session,
    sendRefusal,
    "Wait for the chat to load.",
  );
  const turnStatus = useChatState(session, isRunning, null);
  const stopping = useChatState(
    session,
    (state) =>
      state.activeTurn?.status === "stopping" ||
      Object.values(state.pendingActions).some(
        (action) => action.action === "stop",
      ),
    false,
  );
  const viewing = useChatState(
    session,
    (state) => state.subscriberMayAct === false,
    false,
  );
  const mine = useChatState(
    session,
    ({ access }) => access === null || access.role === "owner",
    true,
  );
  const offline = useChatState(
    session,
    (state) => state.snapshotLoaded && state.connectionStatus !== "open",
    false,
  );
  const unconfirmed = useChatState(
    session,
    (state) => state.unconfirmedSendActionIds.size > 0,
    false,
  );
  const byHash = useChatState(
    session,
    (state) => state.draftBlobBridgeSupported,
    false,
  );
  const kept = useKeptRun({
    session,
    remote: computer.remote,
    epicId: taskId,
    chatId: chat.id,
    hostId,
    asleep: resting !== null,
  });
  const auto = useChatState(
    session,
    (state) => state.autoPermissionModeProtocolSupported,
    null,
  );
  const ultracode = useChatState(
    session,
    (state) => state.ultracodeProtocolSupported,
    false,
  );
  const line = useMemo(
    () => (auto === null ? null : { auto, ultracode }),
    [auto, ultracode],
  );

  const [edit, setEdit] = useState<OpenEdit | null>(null);
  /** An edited message is on its way in place of the first one. */
  const [saving, setSaving] = useState(false);
  const queuedEdit = edit?.kind === "queued" ? edit : null;
  const sentEdit = edit?.kind === "sent" ? edit : null;
  const modifiable = useChatState(
    session,
    (state) => sentEdit === null || mayModify(state),
    false,
  );
  const clears = useChatState(
    session,
    (state) => sentEdit !== null && clearsLater(state, sentEdit.messageId),
    false,
  );
  const composer = useRef<ComposerHandle>(null);
  const draftKey = chatKey(taskId, chat.id);
  const gate = useFolderGate({
    computer,
    hostId,
    chat,
    session,
    edit: queuedEdit,
    active,
  });
  const { mayLeave } = gate;
  // The sample has no computer to answer for its folders.
  const sendable = computer.remote === null ? null : gate.blocked;
  const blocked =
    move.moving ??
    (resting !== null && edit?.kind !== "sent"
      ? resting.refusal
      : (refusal ??
        (kept.auto === "waits" ? AUTO_WAITS : null) ??
        (modifiable ? sendable : EDIT_WAITS)));
  const { pick } = kept;
  const run = useRun({
    computer,
    target: { kind: "chat", epicId: taskId, chatId: chat.id, line },
    settings: kept.settings,
    settingsPending: !loaded,
    accountChosen: true,
    active,
    sandbox: resting === null ? null : "resting",
    onSettings: useCallback(
      (change: RunChange) =>
        pick(change.settings, queuedEdit?.queueItemId ?? null),
      [pick, queuedEdit],
    ),
  });

  const ownerName = useOwnerName();
  // A refused message comes back to an empty field. Over a newer draft its
  // words are said instead, and can be copied.
  const refused = useChatState(
    session,
    (state) => state.failedSendRestoration,
    null,
  );
  const replaced = useFieldReplaced();
  const open = closed === null && !replaced;
  useEffect(() => {
    if (refused === null || session === null || !open) return;
    const field = composer.current;
    if (field === null) return;
    const state = session.store.getState();
    if (edit !== null || !field.isEmpty())
      state.stateFailedSendRestoration(refused.clientActionId);
    else {
      field.restore(refused.content);
      state.ackFailedSendRestoration(refused.clientActionId);
    }
  }, [refused, session, open, edit]);

  // Another chat of the task asked for a mention of it here.
  useEffect(() => {
    if (!open || !active || edit !== null) return;
    const address = { epicId: taskId, chatId: chat.id };
    const take = () => {
      const field = composer.current;
      const mention = field === null ? null : takeComposerMention(address);
      if (mention !== null) field?.mention(mention);
    };
    take();
    return subscribeComposerMentions(address, take);
  }, [open, active, edit, taskId, chat.id]);

  const beginEdit = useCallback(
    (item: OpenChatQueuedPromptItem) => {
      const field = composer.current;
      if (field === null || session === null || saving) return;
      const { content } = item.message;
      if (item.delivery === "same_turn") {
        if (session.store.getState().queueCancel(item.queueItemId) === null)
          return;
        field.edit(content, content, false);
        field.keepEdit();
        setEdit(null);
        field.focus();
        return;
      }
      field.edit(content, content, false);
      setEdit({
        kind: "queued",
        queueItemId: item.queueItemId,
        messageId: item.messageId,
        sessionId: globalThis.crypto.randomUUID(),
        loaded: field.read(),
        field,
      });
      field.focus();
    },
    [session, saving],
  );
  const editSent = useCallback(
    (message: ChatMessage) => {
      const field = composer.current;
      const { persistentMessageId: messageId, structuredContent } = message;
      if (
        field === null ||
        session === null ||
        messageId === null ||
        structuredContent === null ||
        saving
      )
        return;
      if (edit !== null && !unchanged(edit))
        return toast({ message: "Finish or cancel the edit you started." });
      if (!mayEditMessage(session.store.getState(), message))
        return toast({ message: EDIT_WAITS });
      field.edit(structuredContent, structuredContent, true);
      setEdit({
        kind: "sent",
        messageId,
        original: structuredContent,
        loaded: field.read(),
        field,
      });
      field.focus();
    },
    [session, edit, saving],
  );
  const endEdit = useCallback(() => {
    edit?.field.endEdit();
    setEdit(null);
  }, [edit]);

  // A card stood in for the field for a while: the new field takes up the edit.
  useEffect(() => {
    const field = composer.current;
    if (!open || edit === null || field === null || field === edit.field)
      return;
    field.edit(edit.field.read(), edit.loaded, edit.kind === "sent");
    setEdit({ ...edit, field });
  }, [open, edit]);

  // The edited message left the queue or the chat, so nothing can save the edit.
  const gone = useChatState(
    session,
    (state) =>
      (queuedEdit !== null &&
        !state.queue.items.some(
          (item) => item.queueItemId === queuedEdit.queueItemId,
        )) ||
      (sentEdit !== null &&
        !saving &&
        state.snapshotLoaded &&
        !holdsSent(state, sentEdit.messageId)),
    false,
  );
  useEffect(() => {
    if (!gone || edit === null || session === null) return;
    if (unchanged(edit)) edit.field.endEdit();
    else {
      edit.field.keepEdit();
      toast({
        message:
          edit.kind === "queued" &&
          queuedPromptHasBegun(session.store.getState(), edit.messageId)
            ? "This message started before your edit was saved. Your changes are in the composer."
            : "This message was removed before your edit was saved. Your changes are in the composer.",
      });
    }
    setEdit(null);
  }, [gone, edit, session]);

  const queueActions = useMemo<QueueActions>(
    () => ({
      edit: beginEdit,
      steer: (item) => {
        if (session !== null)
          steerNow(session, item, run.read(), initiatorId, noun);
      },
      remove: (item) => {
        if (session?.store.getState().queueCancel(item.queueItemId) == null)
          return;
        if (item.kind === "prompt")
          takeRequestsFromQueue(taskId, item.message.content, null);
        if (queuedEdit?.queueItemId === item.queueItemId) endEdit();
      },
    }),
    [beginEdit, session, run, initiatorId, noun, queuedEdit, endEdit, taskId],
  );

  const sentAt = useRef(0);
  const send = useCallback(
    (message: ComposerMessage, again: () => void): boolean => {
      if (resting !== null) return resting.send(message);
      if (thread === null || session === null || !mayLeave(again)) return false;
      const first = session.store.getState().messages.length === 0;
      if (thread.submit({ ...message, detailed: false }) === null)
        return notSent();
      if (first && kind === "bot") rememberSent(run, taskId);
      sentAt.current = Date.now();
      onSent();
      return true;
    },
    [resting, thread, session, kind, run, taskId, onSent, mayLeave],
  );

  const saveQueued = useCallback(
    (item: QueuedEdit, message: ComposerMessage): boolean => {
      if (session === null) return false;
      const state = session.store.getState();
      const queued = state.queue.items.find(
        ({ queueItemId }) => queueItemId === item.queueItemId,
      );
      const saved = state.submitQueueEdit({
        queueItemId: item.queueItemId,
        editSessionId: item.sessionId,
        content: message.content,
        restore: { content: message.typed, browserAnnotations: [] },
        settings: message.settings,
        intent: "save",
        steerRestartConfirmed: false,
        steerInitiatorId: initiatorId,
      });
      if (saved === null) return notSent();
      if (queued?.kind === "prompt")
        takeRequestsFromQueue(taskId, queued.message.content, message.content);
      setEdit(null);
      return true;
    },
    [session, initiatorId, taskId],
  );

  const replaceSent = useCallback(
    async (
      item: OpenEdit & SentEdit,
      message: ComposerMessage,
    ): Promise<boolean> => {
      if (thread === null) return false;
      setSaving(true);
      try {
        const taken = await sendEdit({
          navigator: go,
          thread,
          edit: item,
          message,
          draftKey,
        });
        if (!taken) return false;
        // The field that sent it shows the draft again by itself.
        if (composer.current !== item.field) composer.current?.endEdit();
        setEdit(null);
        sentAt.current = Date.now();
        onSent();
        return true;
      } finally {
        setSaving(false);
      }
    },
    [thread, go, draftKey, onSent],
  );

  useImperativeHandle(
    handle,
    () => ({
      reply: ({ author, text, messageId, blockId }) =>
        composer.current?.reply({
          author,
          text,
          quoted:
            blockId !== null
              ? { kind: "block", blockId }
              : { kind: "message", messageId: messageId ?? "" },
        }),
      edit: editSent,
      sendText(text) {
        const chosen = run.read();
        if (chosen === null || session === null) return false;
        const why =
          resting === null
            ? (sendRefusal(session.store.getState()) ?? sendable)
            : resting.refusal;
        if (why !== null) {
          toast({ message: why, tone: "error" });
          return false;
        }
        const content: JsonContent = {
          type: "doc",
          content: text.split(/\r?\n/).map((words) => ({
            type: "paragraph",
            content: words ? [{ type: "text", text: words }] : [],
          })),
        };
        const message: ComposerMessage = {
          content,
          typed: content,
          settings: chosen,
          source: "enter",
        };
        const go = (): boolean => send(message, go);
        return go();
      },
    }),
    [resting, run, session, send, editSent, sendable],
  );

  const askAside = useCallback(
    async (split: SideChatCommandSplit, settings: ChatRunSettings) => {
      if (session === null) return false;
      if (resting !== null) {
        resting.start();
        return false;
      }
      try {
        const made = await startSideChat({
          serving,
          owner: computer,
          taskId,
          chat,
          session,
          edit: queuedEdit,
          split,
          draftKey,
          settings,
          onHistoryUnavailable: (reason) =>
            toast({
              message:
                reason === "no-checkpoint"
                  ? `This ${noun} hasn't replied yet, so the side conversation starts without its history.`
                  : "This host can't fork conversation history yet, so the side conversation starts without it.",
            }),
        });
        // The question takes the place of the waiting message it was typed over.
        if (queuedEdit !== null) {
          if (contentIsSubmittable(split.rest))
            session.store.getState().queueCancel(queuedEdit.queueItemId);
          setEdit(null);
        }
        if (here.current) go.openChat(task, made, null);
        return true;
      } catch (error) {
        toast({
          message:
            error instanceof CreateRefused || error instanceof ImageMissing
              ? error.message
              : "Couldn't start the side conversation. Try again.",
          tone: "error",
        });
        return false;
      }
    },
    [
      session,
      resting,
      serving,
      computer,
      taskId,
      task,
      chat,
      draftKey,
      noun,
      queuedEdit,
      go,
    ],
  );

  const submitTyped = useCallback(
    (message: ComposerMessage) => {
      const again = () => composer.current?.submit(message.source);
      const split =
        edit?.kind === "sent" || computer.remote === null
          ? null
          : splitLeadingSideChatCommand(message.content);
      if (split !== null) return askAside(split, message.settings);
      if (edit === null) return send(message, again);
      // Only its own sandbox can save a waiting message.
      if (resting !== null && edit.kind === "queued") {
        resting.start();
        return false;
      }
      if (!mayLeave(again)) return false;
      return edit.kind === "queued"
        ? saveQueued(edit, message)
        : replaceSent(edit, message);
    },
    [
      edit,
      computer,
      resting,
      send,
      askAside,
      saveQueued,
      replaceSent,
      mayLeave,
    ],
  );
  const turn = useMemo(
    () =>
      turnStatus === null || session === null
        ? null
        : {
            locked: stopping || turnStatus === "stopping" || offline,
            onStop: () => {
              if (Date.now() - sentAt.current > STOP_GUARD_MS)
                confirmStop(session, computer, noun);
            },
          },
    [turnStatus, stopping, offline, session, computer, noun],
  );
  const { height } = useWindowDimensions();
  const place = useMemo<WorkPlace>(
    () => ({ computer, hostId, taskId, task, chat, noun, detailed }),
    [computer, hostId, taskId, task, chat, noun, detailed],
  );
  const work = <WorkChip place={place} session={session} />;
  const queue = (
    <QueueList
      session={session}
      focused={kind !== "agent" && kind !== "chat" && !detailed}
      canAct={closed === null && !offline}
      turnRunning={turnStatus === "running"}
      editing={queuedEdit?.queueItemId ?? null}
      actions={queueActions}
    />
  );
  if (closed !== null)
    return (
      <>
        <PendingCards />
        <RestingLine taskId={taskId} chat={chat} session={session} />
        {move.moving !== null && <StatusLine text={move.moving} />}
        {move.failed !== null && (
          <MoveFailed move={move.failed} source={source} />
        )}
        <MoveSetup computer={serving} task={task} />
        {work}
        {queue}
        {overCopy && closed.action === "view-only" ? (
          <AwayField
            source={source}
            owner={mine ? "viewer" : { name: ownerName }}
            refused={refusedHere}
          />
        ) : (
          <ClosedNotice symbol="lock" text={closed.text}>
            {closed.action === "retry" ? (
              <BannerButton
                label="Try again"
                onPress={() =>
                  session?.store.getState().fatalClose == null
                    ? session?.store.getState().retryKeepingTranscript()
                    : session.store.getState().retryFromUser()
                }
              />
            ) : closed.action === "older" ? (
              <OlderActions source={source} />
            ) : closed.action === "message-bot" ? (
              <>
                {turn !== null && !viewing && (
                  <BannerButton
                    label={stopping ? "Stopping" : "Stop"}
                    disabled={turn.locked}
                    onPress={turn.onStop}
                  />
                )}
                <MessageBot
                  computer={serving}
                  taskId={taskId}
                  taskTitle={taskTitle}
                  chat={chat}
                />
              </>
            ) : null}
          </ClosedNotice>
        )}
      </>
    );
  if (!open) return <PendingCards />;
  return (
    <Composer
      handle={composer}
      variant="dock"
      computer={computer}
      taskId={taskId}
      taskTitle={taskTitle}
      chatId={chat.id}
      draftKey={draftKey}
      placeholder={kind === "thread" ? "Reply in thread…" : "Message…"}
      folders={roots ?? NO_ROOTS}
      run={run}
      blocked={blocked}
      turn={turn}
      sideChats={sentEdit !== null || computer.remote === null ? null : kind}
      picturesByHash={byHash}
      filesWait={resting !== null}
      onSubmit={submitTyped}
      onFocus={null}
      above={
        <View pointerEvents="box-none" style={{ maxHeight: height * 0.6 }}>
          <PendingCards />
          <RestingLine taskId={taskId} chat={chat} session={session} />
          {move.failed !== null && (
            <MoveFailed move={move.failed} source={source} />
          )}
          <MoveSetup computer={serving} task={task} />
          {kept.auto === "late" && (
            <Banner
              tone="notice"
              title="Auto isn’t on yet."
              text="This chat may still run with Full access."
            />
          )}
          {move.moving !== null ? (
            <StatusLine text={move.moving} />
          ) : offline && resting === null ? (
            <StatusLine text="Reconnecting to the host — sending is paused" />
          ) : (
            unconfirmed && (
              <Banner
                tone="notice"
                title="Delivery not confirmed."
                text="The host has not acknowledged your message yet, and nothing was sent again."
              >
                <BannerButton
                  label="Check delivery"
                  onPress={() => session?.store.getState().checkSendDelivery()}
                />
              </Banner>
            )
          )}
          {work}
          {queue}
          {edit !== null && (
            <EditingLine
              sent={edit.kind === "sent"}
              clears={clears}
              cancel={saving ? null : endEdit}
            />
          )}
          <AppMessageLine epicId={taskId} chatId={chat.id} />
        </View>
      }
      context={
        <>
          {serving.remote !== null && (
            <TeamLine source={source} owner={computer} />
          )}
          <View style={styles.context}>
            <View style={styles.words}>
              <WorkspaceRow
                computer={computer}
                hostId={hostId}
                task={task}
                chat={chat}
                session={session}
                edit={queuedEdit}
              />
            </View>
            <ContextRing session={session} />
          </View>
          <PinnedContext session={session} />
        </>
      }
      menu={NO_MENU}
    />
  );
});

const NO_MENU = [] as const;

function StatusLine({ text }: { text: string }) {
  const { colors } = useAppearance();
  return (
    <Surface style={styles.line}>
      <ActivityIndicator size="small" color={colors.muted} />
      <AppText
        kind="footnote"
        tone="muted"
        accessibilityLiveRegion="polite"
        style={styles.words}
      >
        {text}
      </AppText>
    </Surface>
  );
}

function EditingLine({
  sent,
  clears,
  cancel,
}: {
  /** The message was sent, rather than still waiting. */
  sent: boolean;
  clears: boolean;
  /** Null while the edit is on its way. */
  cancel: (() => void) | null;
}) {
  const { colors } = useAppearance();
  return (
    <Surface style={styles.line}>
      <Symbol name="pencil" size={14} color={colors.muted} />
      <View style={styles.words}>
        <AppText kind="footnote" weight="500">
          {sent ? "Editing message" : "Editing queued message"}
        </AppText>
        {clears && (
          <AppText kind="caption" tone="muted">
            Sending replaces this and clears the messages after it.
          </AppText>
        )}
      </View>
      {cancel !== null && (
        <Pressable accessibilityRole="button" hitSlop={10} onPress={cancel}>
          <AppText kind="footnote" weight="600" tone="accent">
            Cancel
          </AppText>
        </Pressable>
      )}
    </Surface>
  );
}

/** The field holds words an app inside the chat asked to send. */
function AppMessageLine({
  epicId,
  chatId,
}: {
  epicId: string;
  chatId: string;
}) {
  const { colors } = useAppearance();
  const address = useMemo(() => ({ epicId, chatId }), [epicId, chatId]);
  const name = useAppMessageDraftName(address);
  if (name === null) return null;
  return (
    <Surface style={styles.line}>
      <Symbol name="macwindow" size={14} color={colors.accent} />
      <AppText
        kind="footnote"
        weight="500"
        numberOfLines={1}
        style={styles.words}
      >
        {`From the ${name} app`}
      </AppText>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Discard the message from the ${name} app`}
        hitSlop={10}
        onPress={() => discardAppMessageDraft(address)}
      >
        <AppText kind="footnote" weight="600" tone="accent">
          Discard
        </AppText>
      </Pressable>
    </Surface>
  );
}

const styles = StyleSheet.create({
  line: {
    minHeight: 38,
    borderRadius: 19,
    marginBottom: 8,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 9,
  },
  words: { flex: 1 },
  context: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
});
