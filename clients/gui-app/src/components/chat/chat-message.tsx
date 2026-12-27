import { useStableValue } from "@/hooks/ui/use-stable-value";
import { sameSendRecordIds } from "./chat-stable-rows";
import { memo, useCallback, type ReactElement, type ReactNode } from "react";
import { sendRecordIdOf } from "@/components/courier/courier-reaction-pairing";
import { ChatRowSendRecordContext } from "./chat-row-turn-context";
import { cn } from "@/lib/utils";
import type {
  ChatMessage as ChatMessageModel,
  MessageSegment,
} from "@/stores/composer/chat-store";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { GuiHarnessId } from "@traycer/protocol/host/index";
import { AssistantMessageBody } from "./chat-message-assistant-body";
import { chatFindSegmentUnitId } from "./chat-find";
import { ChatSenderOverline } from "./chat-message-timestamp";
import { rowPaintsNothing, singleSpecialSegment } from "./chat-special-segment";
import { UnsentSendActions, UserMessageBody } from "./chat-message-user-body";
import {
  type LocalSend,
  useHeldSend,
  useUnsentSend,
} from "./waiting-send-context";
import {
  userRowStatusLabel,
  useStatusWaitingFor,
} from "./user-row-status-label";
import { ForkedChatLinkSegment } from "./segments/forked-chat-link-segment";
import { ImportedChatMarkerSegment } from "./segments/imported-chat-marker-segment";
import { AutoJudgeUnattendedDenialSegment } from "./segments/auto-judge-unattended-denial-segment";
import type { InterviewDeliveryRetryAction } from "./segments/interview-delivery-retry-action";
import { SetupCardSegment } from "./segments/setup-card-segment";
import { PersonAvatar } from "@/components/identity/person-avatar";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import { useCourierOtherPerson } from "@/components/courier/courier-other-person";
import type { NextStepActionHandler } from "./segments/next-steps-action-group";
import type { TranscriptRowPart } from "@/stores/chats/assistant-turn-parts";

interface ChatMessageProps {
  message: ChatMessageModel;
  actions: ChatMessageActions | null;
  backgroundToolBlockIds: ReadonlySet<string>;
  nextStepActions: NextStepActionHandler | null;
  /**
   * Which slice of a long assistant turn this list item draws. Absent for a
   * row drawn whole, which is every row that is not a split assistant turn,
   * and every render outside the transcript list. Read only by the assistant
   * branch - no other role splits.
   */
  part?: TranscriptRowPart | null;
}

/**
 * How a fork is seeded.
 *
 *  - `plain` - the ordinary per-message fork button: source binding verbatim,
 *    no special question handling. Titled "Fork".
 *  - `cross-question` - a fork FROM a pending question: same working copy (its
 *    binding verbatim: local stays local, an existing worktree is adopted) to
 *    interrogate the assistant, with the question carried as inline reference
 *    and the composer immediately free. Titled "Cross Question". In a bot's or
 *    a thread's chat it is a thread of the bot instead, with the question
 *    quoted in its message box (`crossQuestionInThread`); it forks only where
 *    `/side` would.
 *  - `ab-worktree` - a fork FROM a pending question into NEW worktrees off each
 *    folder's current branch carrying uncommitted + staged changes, to proceed
 *    down an alternate path in parallel, with the question re-opened as an
 *    answerable card. Titled "A/B Fork".
 *
 * `cross-question` / `ab-worktree` are offered on pending-question cards and
 * resolved Q&A rows; the per-message footer button is always `plain`.
 */
export type ChatForkMode = "plain" | "cross-question" | "ab-worktree";

export interface ChatMessageEditing {
  readonly isActive: boolean;
  readonly initialContent: JsonContent;
  readonly currentContent: JsonContent;
  readonly pending: boolean;
  readonly canSubmit: boolean;
  readonly slashProviderId: GuiHarnessId;
  readonly slashProfileId: string | null;
  readonly mentionRoots: ReadonlyArray<string>;
  readonly fallbackToGlobalMentionRoots: boolean;
  readonly currentEpicId: string | null;
  /** The chat the edited message is re-sent to. */
  readonly currentChatId: string | null;
  /**
   * Whether sending clears any message after this one: one follows it, or not
   * every row below it is held.
   */
  readonly clearsLaterMessages: boolean;
  readonly onSnapshot: (
    content: JsonContent,
    selection: { from: number; to: number },
  ) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
}

export interface ChatMessageForkAction {
  readonly enabled: boolean;
  readonly pending: boolean;
  /** Opens the fork dialog with the selected message-level or Q&A mode. */
  readonly onFork: (
    mode: ChatForkMode,
    interviewBlockId: string | null,
  ) => void;
}

/**
 * Where the host is with a row it has accepted and not yet started - the
 * chat's opening prompt, while its worktree and session are set up.
 */
export type ChatMessageDeliveryPhase = "pending" | "preparing";

export interface ChatMessageUserActions {
  readonly type: "user";
  /**
   * The phase a row the host is still delivering shows under it, `null`
   * otherwise. Such a row offers copy only (`enabled` is false and nothing is
   * being edited); it becomes an ordinary message when it starts. A preparing
   * row is also `null` while the chat's setup card or the pre-turn "Working…"
   * row is on screen, because either already shows that wait (see
   * `deliveringUserMessageActionsFor`).
   */
  readonly deliveryPhase: ChatMessageDeliveryPhase | null;
  readonly enabled: boolean;
  readonly confirmingDelete: boolean;
  readonly editing: ChatMessageEditing | null;
  /**
   * `null` on a message the person may not edit: another person's, or one with
   * another person's message loaded below it (`ownEditableMessageIds`).
   */
  readonly onEdit: (() => void) | null;
  /**
   * `null` where `onEdit` is null for the same reason: deleting from a message
   * removes every row after it too. The host refuses either across another
   * person's message, including one not loaded here.
   */
  readonly onDeleteRequest: (() => void) | null;
  readonly onDeleteConfirm: () => void;
  readonly onDeleteCancel: () => void;
}

export interface ChatMessageAssistantActions {
  readonly type: "assistant";
  readonly fork: ChatMessageForkAction | null;
  readonly interviewDeliveryRetry?: InterviewDeliveryRetryAction | null;
}

export type ChatMessageActions =
  | ChatMessageUserActions
  | ChatMessageAssistantActions;

const ROLE_LABELS: Record<ChatMessageModel["role"], string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
};

function messageAlignmentClass(message: ChatMessageModel): string {
  if (message.role === "system") return "items-center";
  if (message.role === "user" && message.agentSenderInfo !== null) {
    return "items-start";
  }
  if (message.role === "user") return "items-end";
  return "items-start";
}

// A synthesized row can carry a single full-width "special" segment (a
// setup-card, a forked-chat-link, an imported-chat-marker or an unattended
// auto-mode refusal) with no sender/body. Render it directly, bypassing the
// role branches below. A special row that paints nothing never gets here -
// see `rowPaintsNothing` in `ChatMessageImpl`.
function renderSpecialSegment(segment: MessageSegment): ReactElement | null {
  if (segment.kind === "setup-card") {
    return (
      <div className="flex w-full flex-col">
        <SetupCardSegment model={segment.model} viewTabId={segment.viewTabId} />
      </div>
    );
  }
  if (segment.kind === "forked-chat-link") {
    return (
      <div data-chat-find-unit={chatFindSegmentUnitId(segment.id)}>
        <ForkedChatLinkSegment
          viewTabId={segment.viewTabId}
          sourceChatId={segment.sourceChatId}
          sourceChatTitle={segment.sourceChatTitle}
          sourceHostId={segment.sourceHostId}
        />
      </div>
    );
  }
  if (segment.kind === "imported-chat-marker") {
    return (
      <ImportedChatMarkerSegment
        sourceProvider={segment.sourceProvider}
        importedAt={segment.importedAt}
        sourceCwd={segment.sourceCwd}
      />
    );
  }
  if (segment.kind === "auto-judge-unattended-denial") {
    return (
      <div data-chat-find-unit={chatFindSegmentUnitId(segment.id)}>
        <AutoJudgeUnattendedDenialSegment
          rule={segment.rule}
          reason={segment.reason}
        />
      </div>
    );
  }
  return null;
}

// Assistant rows no longer carry a provider/model label above the bubble -
// that moved into the elapsed footer's info tooltip (see AssistantMessageBody).
function renderAssistantMessage(props: ChatMessageProps): ReactElement {
  const { actions, backgroundToolBlockIds, message, nextStepActions, part } =
    props;
  const assistantActions = actions?.type === "assistant" ? actions : null;
  return (
    <div
      className={cn(
        "group/message flex w-full flex-col gap-1.5",
        messageAlignmentClass(message),
      )}
    >
      <AssistantRowSendRecords message={message}>
        <AssistantMessageBody
          segments={message.segments}
          backgroundToolBlockIds={backgroundToolBlockIds}
          runState={message.runState}
          messageId={message.id}
          workingVerbSeed={message.workingVerbSeed}
          elapsedStartedAt={message.elapsedStartedAt ?? message.createdAt}
          turnHasOnlyAutonomousResumeSegments={
            message.turnHasOnlyAutonomousResumeSegments ?? false
          }
          autonomousResumeOwed={message.autonomousResumeOwed ?? false}
          foldedBackgroundEvents={message.foldedBackgroundEvents}
          showCompletionFooter={message.showCompletionFooter ?? true}
          pausedDurationMs={message.pausedDurationMs ?? 0}
          pausedSinceMs={message.pausedSinceMs ?? null}
          completedAt={message.completedAt}
          stopped={message.stopped}
          meta={message.assistantMeta}
          // The host turn this row is, for the error segment's manual-rung
          // affordances: they attach to the ONE attempt the host names and to no
          // other row. Absent on a legacy record with no turn identity, which
          // then correctly matches nothing.
          turnId={message.turnId ?? null}
          // And WHICH segment of this row they hang off. Resolved once per turn
          // at projection time over the pre-split block list, so a steered turn
          // rendered as several rows carries it on exactly one of them; absent
          // on all the others, and on every row with no failure at all.
          manualRungAnchorId={message.manualRungAnchorId ?? null}
          // And whether that segment's card absorbs the settled routing notice
          // on the same row - stamped by the same projection pass.
          routingSettledNoticeId={message.routingSettledNoticeId ?? null}
          nextStepActions={nextStepActions}
          forkAction={assistantActions?.fork ?? null}
          interviewDeliveryRetry={
            assistantActions?.interviewDeliveryRetry ?? null
          }
          part={part}
        />
      </AssistantRowSendRecords>
    </div>
  );
}

function senderStatusLabel(
  sender: string,
  status: string | null,
  belowBubble: boolean,
): string {
  return status === null || belowBubble ? sender : `${sender} - ${status}`;
}

function ChatMessageImpl(props: ChatMessageProps) {
  const { actions, message } = props;
  // A bot's conversation draws the person's messages with no sender line.
  const courierSkin = useCourierSkin();
  const waitingFor = useStatusWaitingFor();
  const held = useHeldSend(message.id);
  const unsent = useUnsentSend(message.id);
  // Another person's message in a bot's group chat sits on the left.
  const otherPerson = useCourierOtherPerson();
  // The list withholds these rows (`withholdUnpaintedRows`); this is the same
  // predicate for a model that reaches a `ChatMessage` some other way. It
  // returns before the role branches below, so the row's `system` role and
  // timestamp cannot fall through to the sender overline either.
  if (rowPaintsNothing(message)) return null;
  const specialSegment = singleSpecialSegment(message.segments);
  if (specialSegment !== null) {
    return renderSpecialSegment(specialSegment);
  }
  if (message.role === "assistant") {
    return renderAssistantMessage(props);
  }

  const userActions = actions?.type === "user" ? actions : null;
  const senderLabel = message.senderLabel ?? ROLE_LABELS[message.role];
  const { status, belowBubble } = rowStatusLabel(
    courierSkin,
    held !== undefined,
    unsent,
    userRowStatusLabel(message, userActions, waitingFor),
  );
  const label = senderStatusLabel(senderLabel, status, belowBubble);
  // A row the model does not have yet has no send time to stamp, even
  // when the status is drawn under the bubble instead of beside the sender.
  // The stamp draws its own " · " so the two hang off one predicate: a
  // persisted row can carry an instant a `Date` cannot represent, and the
  // Timestamps setting can hide it, and a lone separator after the label is
  // worse than no stamp at all.
  const sentAt = message.sentAt ?? message.createdAt;
  const senderLine = (
    <ChatSenderOverline
      label={label}
      sentAt={sentAt}
      stamped={status === null}
      instanceId={message.id}
    />
  );
  // `senderUserId` is set only for another person.
  const overline =
    message.senderUserId === undefined ? (
      senderLine
    ) : (
      <span className="flex items-center gap-1.5">
        <PersonAvatar
          userId={message.senderUserId}
          name={senderLabel}
          avatarUrl={message.senderAvatarUrl ?? null}
          size="xs"
        />
        {senderLine}
      </span>
    );
  const alignment = otherPerson
    ? "items-start"
    : messageAlignmentClass(message);
  return (
    <div
      className={cn(
        "group/message flex w-full gap-1.5",
        belowBubble
          ? "flex-wrap items-center justify-end"
          : ["flex-col", alignment],
      )}
    >
      {message.agentSenderInfo === null &&
      message.externalMessage === undefined &&
      !courierSkin
        ? overline
        : null}
      <UserMessageBody message={message} actions={userActions} />
      {/* Keep the same live region as the message moves from waiting to
          sending. The sender line's clock would announce every tick. */}
      <span
        className={belowBubble ? "text-xs text-muted-foreground" : "sr-only"}
        role="status"
      >
        {status}
      </span>
      <UnsentSendActions unsent={unsent} />
    </div>
  );
}

function rowStatusLabel(
  courierSkin: boolean,
  held: boolean,
  unsent: LocalSend | undefined,
  label: string | null,
): { status: string | null; belowBubble: boolean } {
  if (unsent) {
    if ("waiting" in unsent)
      return {
        status: unsent.afterEarlier
          ? "Sends after the message above."
          : "Sends when reconnected",
        belowBubble: true,
      };
    if (unsent.deliveryUnknown)
      return {
        status: "Couldn't check whether this was sent.",
        belowBubble: true,
      };
    return { status: "Not sent", belowBubble: false };
  }
  // In a bot conversation there is no sender line to carry the status.
  return {
    status: held ? "Held" : label,
    belowBubble: courierSkin && !held && label === "Sending",
  };
}

/**
 * Collapsible open state lives in provider-scoped stores under `ChatMessages`;
 * toggling one card only re-renders the subscribing leaf segment, not every
 * visible row. That leaves `ChatMessage` free to bail on default shallow
 * equality whenever its render-driving props are reference-equal.
 */
export const ChatMessage = memo(ChatMessageImpl);

/**
 * The row's sends to the person, by the record each is stored in, for a
 * reaction to one of them to name (`ChatRowSendRecordContext`).
 */
function AssistantRowSendRecords(props: {
  readonly message: ChatMessageModel;
  readonly children: ReactNode;
}): ReactNode {
  const { persistentMessageId } = props.message;
  // Keyed on the record facts alone, the map held by its entries: a streamed
  // token gives the row new text and a new map with the same entries, and must
  // hand the row's reaction readers no new value.
  const sendRecordIds = useStableValue(
    props.message.sendRecordIds,
    sameSendRecordIds,
  );
  const recordOf = useCallback(
    (blockId: string) =>
      sendRecordIdOf(persistentMessageId, sendRecordIds, blockId),
    [persistentMessageId, sendRecordIds],
  );
  return (
    <ChatRowSendRecordContext value={recordOf}>
      {props.children}
    </ChatRowSendRecordContext>
  );
}
