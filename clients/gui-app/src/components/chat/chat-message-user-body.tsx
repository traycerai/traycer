import {
  ArrowUp,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ImagePlus,
  MoreHorizontal,
  Pencil,
  SendHorizontal,
  Trash2,
  X,
} from "lucide-react";
import { TRAYCER_SYSTEM_SENDER_AGENT_ID } from "@traycer/protocol/host/agent/system-sender";
import { peerSenderTitle } from "@traycer/protocol/agent/agent-sender-reservation";
import { useSampledNow } from "@/lib/relative-time";
import { ConnectionNote } from "@/components/chat/connection-note";
import { CourierQuoteStrip } from "@/components/courier/courier-quote-strip";
import { ReplyQuoteEditCard } from "@/components/courier/courier-reply-edit";
import { useReplyQuoteEdit } from "@/components/courier/use-reply-quote-edit";
import {
  COURIER_PERSON_REPLY_AUTHOR,
  COURIER_TEAMMATE_REPLY_AUTHOR,
  courierPersonName,
  courierReplyQuoteAuthor,
  courierReplyQuoteFirstBlock,
  courierReplyQuoteOf,
  replyQuoteTargetOf,
  type CourierReplyQuote,
} from "@/components/courier/courier-reply-quote";
import {
  useChatQuoteJump,
  useReplyQuoteSettlement,
  useReplyQuotePersonAuthor,
} from "@/components/chat/chat-quote-jump";
import {
  NO_QUOTED_ANSWERER,
  quotedAnswererOf,
  useQuotedAnswerPeople,
  userMessageDisplayContent,
  type QuotedAnswerer,
} from "@/components/chat/drawn-reply-quote";
import {
  useInDetailedView,
  useReplyQuoteBot,
} from "@/components/courier/detailed-bot-context";
import {
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import type { WebhookRequestDrawing } from "@traycer/protocol/environment/connector-webhooks";
import { connectorHeaderLabel } from "@traycer/protocol/environment/connector-provider-labels";
import type { KeyboardEvent } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type { ExternalMessageNote } from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  ComposerPromptEditor,
  type ComposerPromptEditorHandle,
} from "@/components/chat/composer/composer-prompt-editor";
import { ChatComposerAttachmentsStrip } from "@/components/chat/composer/chat-composer-attachments-strip";
import { REFUSING_DROP_ZONE_PROPS } from "@/components/chat/composer/composer-drop-scope";
import { ComposerContentRenderer } from "@/components/chat/composer/content-renderer";
import { createComposerPickerStore } from "@/components/chat/composer/picker/composer-picker-store";
import { useComposerPickerItems } from "@/components/chat/composer/picker/use-composer-picker-items";
import { useChatAgentSkillsScope } from "@/hooks/harnesses/use-agent-skills-query";
import { NO_LOCAL_SLASH_COMMANDS } from "@/hooks/composer/use-slash-commands";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTabHostClient } from "@/hooks/host/use-tab-host-client";
import {
  TabHostContext,
  useTabHostId,
} from "@/components/epic-canvas/hooks/use-tab-host-id";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  composerClipboardPlainText,
  copyComposerContentToClipboard,
} from "@/lib/composer/composer-clipboard";
import { bytesToBase64 } from "@/lib/composer/image-base64";
import {
  containsImageAtoms,
  hashOnlyImageHashes,
  inlineHashOnlyImageBytes,
} from "@/lib/composer/image-atoms";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import type { ChatNameJump } from "@/components/epic-canvas/dnd/dnd";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { ChatSendButton } from "@/components/chat/chat-send-button";
import { useChatSendOffReason } from "@/components/chat/chat-send-off-reason-context";
import { useCourierSkin } from "@/components/courier/courier-skin-context";
import {
  CourierOtherPersonContext,
  useCourierOtherPerson,
} from "@/components/courier/courier-other-person";
import {
  CourierPersonAvatar,
  FACE_COLUMN,
} from "@/components/courier/courier-row-author";
import {
  BubbleActionButton,
  CourierBubbleActions,
  CourierBubbleLine,
  CourierBubbleMore,
  type CourierBubbleMoreEntry,
} from "@/components/courier/courier-bubble-actions";
import {
  courierBubbleTabIndex,
  useCourierPointerBubbles,
  useCourierTouchLine,
} from "@/components/courier/use-courier-touch-line";
import { COURIER_PERSON_BUBBLE_WIDTH } from "@/components/courier/courier-cards";
import {
  CourierStampedBubble,
  type CourierBubbleWaiting,
} from "@/components/courier/courier-bubble-stamp";
import { CourierMessageDetailsButton } from "@/components/courier/courier-message-details";
import { useCourierThreadMarks } from "@/components/courier/courier-thread-context";
import {
  useCourierChatScope,
  type CourierChatScope,
} from "@/components/courier/courier-chat-scope";
import { courierIncidentsOf } from "@/components/courier/courier-incidents";
import { CourierQuietLine } from "@/components/courier/courier-quiet-line";
import { CourierThreadChip } from "@/components/courier/courier-thread-chips";
import { CourierPersonMessageReaction } from "@/components/courier/courier-reaction-marks";
import { useOutsideFoldBox } from "@/components/courier/outside-fold-box";
import { ConversationWords } from "@/components/chat/conversation-words";
import { externalBatchContent } from "@/components/chat/external-batch-content";
import {
  hasOpenCard,
  missedIncidentsOf,
  type MissedIncidents,
} from "@/components/chat/missed-incidents";
import { MissedIncidentsCard } from "@/components/chat/missed-incidents-view";
import {
  ExternalEventCard,
  IncidentsCard,
  TriedEventCard,
} from "@/components/chat/external-event-card";
import {
  drawnExternalEvent,
  drawnTriedEvent,
  externalBatchLine,
  externalHead,
  externalNoteSentence,
  externalSenderName,
  isOutsidePerson,
  isConnectionNote,
  isExternalNoteLine,
  omittedSlackFileNames,
  slackSenderName,
  type ExternalEvent,
  userMessageShownSentAt,
} from "@/components/chat/external-sender-label";
import { NumberedPlace } from "@/components/chat/numbered-place";
import { outsideBotName, useOutsideBot } from "@/components/chat/outside-bot";
import { ConnectorMarkImage } from "@/components/settings/environment/connector-mark";
import { ExternalProviderMark } from "@/components/task-bots/external-provider-mark";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import { deriveA2AReceivedCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import { moveChatTimelineScroller } from "@/components/chat/chat-timeline-follow-latch";
import {
  chatFindA2AReceivedBodyUnitId,
  chatFindAnnotationsUnitId,
  chatFindMessageContentUnitId,
  chatFindMessageSenderUnitId,
  chatFindOmittedFilesUnitId,
  chatFindReplyQuoteUnitId,
} from "@/components/chat/chat-find";
import type {
  ChatMessage as ChatMessageModel,
  ChatMessageSteerBadge,
} from "@/stores/composer/chat-store";
import {
  useA2AReceivedOpen,
  useSetA2AReceivedOpen,
} from "@/stores/chats/a2a-open-store-context";
import {
  useCardFind,
  useChatCollapsibleTileInstanceId,
  useChatFindForcedOpen,
  useOpenedByFind,
  useSetChatFindForcedOpen,
} from "@/stores/chats/chat-find-force-store-context";
import type {
  ChatMessageEditing,
  ChatMessageUserActions,
} from "./chat-message";
import { ChatMessageTimestamp } from "./chat-message-timestamp";
import { isUnstoredLocalSend } from "@/stores/composer/chat-store";
import {
  userRowStatus,
  userRowStatusLabel,
  type UserRowStatus,
} from "./user-row-status-label";
import { useSentMessageSelection } from "./sent-message-selection";
import {
  type HeldSend,
  type LocalSend,
  type ReconnectingSend,
  type UnsentSend,
  useHeldSend,
  useUnsentSend,
  useWaitingSend,
  type WaitingSendOffer,
} from "./waiting-send-context";
import {
  createSentImageBytes,
  SentImageBytesContext,
} from "@/lib/composer/sent-image-bytes";
import {
  ChatUserMessageContent,
  UserMessageBubble,
} from "./chat-user-message-content";
import { UserMessageAttachmentGallery } from "./user-message-attachment-gallery";
import { BrowserReferenceChips } from "./browser-reference-chips";
import { ComposerArea } from "@/components/home/composer/composer-shell";
import { useTimestampsShown } from "./use-timestamp-drawn";
import { useTabBodySelected } from "@/components/epic-canvas/canvas/tab-body-selected-context";
import { chatTileCatalogActivity } from "@/components/epic-canvas/renderers/chat-tile-surface-activity";
import { usePaneFocused } from "@/components/epic-tabs/pane-visibility-context";
import { LivePulse } from "@/components/ui/live-pulse";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { A2APeerPicture } from "./segments/a2a-peer-picture";
import { A2APeerLink } from "./segments/a2a-peer-link";
import { AgentMessageBody } from "./segments/agent-message-body";
import {
  ReplyExpectedIcon,
  ReplyExpectedNote,
} from "./segments/reply-expected";
import { SegmentCard } from "./segments/segment-card";
import { TraycerNotices } from "./segments/traycer-notices";
import { TriggerProposalContext } from "./segments/trigger-proposal-context";
import { WebhookRequest } from "./segments/webhook/webhook-request";
import { webhookBotOf } from "./segments/webhook/use-thread-bot";
import { WebhookRequestArrival } from "./segments/webhook/webhook-request-arrival";
import {
  webhookRequestCopyText,
  webhookRequestParts,
} from "./segments/webhook/webhook-request-parts";
import { outcomeLook } from "./segments/request-look";
import { denialNote } from "./segments/request-card-text";
import {
  requestIdOfAnswerMessage,
  useRecordedRequest,
  type RecordedRequest,
} from "./segments/use-request-session";
import { requestDayWord } from "./segments/request-answer-links";
import { settledAnswerLines } from "./segments/request-question-values";
import { useRequestJump } from "./use-open-chat-requests";
import { useTombstonedProfileLabel } from "./use-tombstoned-profile-label";
import { AccentDot } from "@/components/providers/accent-dot";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import type { ProviderId } from "@/components/home/data/landing-options";
import type { ReplyQuoteTarget } from "@/components/epic-canvas/renderers/chat-tile-jump-logic";
import { reportableErrorToast } from "@/lib/reportable-error-toast";
import { useCourierCopiedToast } from "@/components/courier/use-copy-text-entry";
import {
  composerAttachmentsHoldSend,
  useComposerHashPaste,
} from "@/hooks/composer/use-composer-paste";
import { useTypedPathsReach } from "@/hooks/composer/use-typed-paths-reach";
import { containsPendingFileAttachment } from "@/lib/composer/file-attachments";
import { useComposerPendingImageIngest } from "@/hooks/composer/use-composer-pending-image-ingest";
import { useWorkspaceMentionRoots } from "@/hooks/composer/use-workspace-mention-roots";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  hasLandingImageBytes,
  landingImageWithheld,
} from "@/lib/composer/landing-image-store";
import { useChatAttachmentByteReader } from "@/lib/attachments/use-chat-image-fetcher";
import { draftImageByteTargetForHost } from "@/lib/drafts/draft-image-byte-target";
import { resolveDraftImageBytes } from "@/lib/drafts/resolve-draft-image-bytes";
import { useRunnerHost } from "@/providers/use-runner-host";
import { usePersonIdentityResolver } from "@/hooks/identity/use-person-identity";

const NOOP: () => void = () => undefined;

function visibleUserSteerBadge(
  message: ChatMessageModel,
): ChatMessageSteerBadge | null {
  if (message.steerBadge === null) return null;
  if (message.steerBadge.status === "steered") return null;
  return message.steerBadge;
}

// Keep long prompts compact: ~3-4 lines (leading-7 ≈ 28px/line) stay visible
// before the bubble clamps and fades, with "Show more" revealing the rest.
const DISPLAY_MAX_HEIGHT_PX = 120;

const COPIED_RESET_MS = 1600;

const handleCopyError = (): void => {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
};

interface UserBodyProps {
  message: ChatMessageModel;
  actions: ChatMessageUserActions | null;
}

export function UserMessageBody({
  actions,
  message,
}: UserBodyProps): ReactNode {
  const courierSkin = useCourierSkin();
  const editing = actions?.editing ?? null;

  if (message.role !== "user") {
    return (
      <>
        <UserMessageAttachmentGallery
          attachments={message.attachments}
          browserAnnotations={message.browserAnnotations}
          align="end"
        />
        <div className="w-full rounded-lg border border-border/40 bg-muted/20 px-4 py-3 text-ui leading-7 text-muted-foreground">
          <ChatUserMessageContent
            content={message.content}
            attachments={message.attachments}
            openMentions
          />
        </div>
      </>
    );
  }

  if (message.externalMessage !== undefined) {
    return (
      <ExternalMessageView
        message={message}
        external={message.externalMessage}
      />
    );
  }

  if (editing !== null) {
    return courierSkin ? (
      <CourierUserMessageEditor editing={editing} />
    ) : (
      <InlineUserMessageEditor editing={editing} />
    );
  }

  const tried = drawnTriedEvent(message);
  if (tried !== null) {
    return (
      <EventCardColumn>
        <TriedEventCard messageId={message.id} tried={tried} />
      </EventCardColumn>
    );
  }

  if (message.slackMessage !== undefined) {
    return (
      <>
        <UserMessageAttachmentGallery
          attachments={message.attachments}
          browserAnnotations={message.browserAnnotations}
          align="end"
        />
        <SlackMessageDisplayView
          messageId={message.id}
          messageText={message.content}
          slackMessage={message.slackMessage}
          sentAt={message.sentAt ?? message.createdAt}
        />
      </>
    );
  }

  if (message.agentSenderInfo?.agentId === TRAYCER_SYSTEM_SENDER_AGENT_ID) {
    const answeredRequestId = requestIdOfAnswerMessage(message.id);
    return answeredRequestId === null ? (
      <TraycerNotices message={message} />
    ) : (
      <RequestAnswerBubble
        messageId={message.id}
        requestId={answeredRequestId}
        sentAt={message.sentAt ?? message.createdAt}
      />
    );
  }

  if (message.agentSenderInfo !== null) {
    return (
      <>
        <UserMessageAttachmentGallery
          attachments={message.attachments}
          browserAnnotations={message.browserAnnotations}
          align="end"
        />
        <AgentMessageDisplayView
          messageId={message.id}
          messageText={message.content}
          agentMessage={message.agentMessage}
          agentSenderInfo={message.agentSenderInfo}
          sentAt={message.sentAt ?? message.createdAt}
          status={userRowStatusLabel(message, actions, null)}
        />
      </>
    );
  }

  return (
    <UserMessageDisplayView message={message} actions={actions} batch={false} />
  );
}

interface ExternalMessageProps {
  readonly message: ChatMessageModel;
  readonly external: NonNullable<ChatMessageModel["externalMessage"]>;
}

/** An outside message: an event's card, one of many, the line of several, or its text. */
function ExternalMessageView(props: ExternalMessageProps): ReactNode {
  const { message, external } = props;
  const courierSkin = useCourierSkin();
  const otherPerson = useCourierOtherPerson();
  const incidents = courierIncidentsOf(message);
  if (incidents !== null) {
    return (
      <EventCardColumn>
        <IncidentsCard
          messageId={message.id}
          provider={external.sender.provider}
          incidents={incidents}
        />
      </EventCardColumn>
    );
  }
  const event = drawnExternalEvent(message);
  if (event !== null) {
    return (
      <ExternalEventDisplayView
        message={message}
        sender={external.sender}
        event={event}
      />
    );
  }
  const missed = missedIncidentsOf(message);
  if (missed !== null) {
    return (
      <MissedIncidentsView
        message={message}
        provider={external.sender.provider}
        missed={missed}
      />
    );
  }
  const line = externalBatchLine(message);
  if (line === null) {
    return (
      // The Detailed view moves only what a person wrote to the start.
      <CourierOtherPersonContext value={courierSkin || otherPerson}>
        <ExternalMessageDisplayView {...props} />
      </CourierOtherPersonContext>
    );
  }
  return (
    <CourierOtherPersonContext value>
      <ExternalBatchDisplayView
        messageId={message.id}
        provider={external.sender.provider}
        line={line}
      >
        <UserMessageDisplayView message={message} actions={null} batch />
      </ExternalBatchDisplayView>
    </CourierOtherPersonContext>
  );
}

/** Incidents nobody was told of in time: a card of the open ones over the line of the rest. */
function MissedIncidentsView(props: {
  readonly message: ChatMessageModel;
  readonly provider: string;
  readonly missed: MissedIncidents;
}): ReactNode {
  const { provider, missed } = props;
  const messageId = props.message.id;
  return (
    <CourierOtherPersonContext value>
      <div className="flex w-full min-w-0 flex-col gap-1.5">
        {hasOpenCard(missed) ? (
          <MissedIncidentsCard
            messageId={messageId}
            provider={provider}
            kind="open"
            incidents={missed.open}
            more={missed.openMore}
          />
        ) : null}
        {missed.resolvedLine === null ? null : (
          <ExternalBatchDisplayView
            messageId={messageId}
            provider={provider}
            line={missed.resolvedLine}
          >
            <MissedIncidentsCard
              messageId={messageId}
              provider={provider}
              kind="resolved"
              incidents={missed.resolved}
              more={missed.resolvedMore}
            />
          </ExternalBatchDisplayView>
        )}
      </div>
    </CourierOtherPersonContext>
  );
}

/** A card nobody in this chat wrote, where the others' messages stand. */
function EventCardColumn(props: { readonly children: ReactNode }): ReactNode {
  return (
    <CourierOtherPersonContext value>
      <div className="w-full max-w-160 min-w-0 self-start">
        {props.children}
      </div>
    </CourierOtherPersonContext>
  );
}

/** Several events told in one message: one quiet line that opens to them. */
function ExternalBatchDisplayView(props: {
  readonly messageId: string;
  readonly provider: string;
  readonly line: string;
  readonly children: ReactNode;
}): ReactNode {
  const { messageId, provider, line } = props;
  const [open, setOpen] = useOpenedByFind(
    useCardFind(messageId),
    useState(false),
  );
  return (
    <div className="flex w-full min-w-0 flex-col gap-1.5">
      <CourierQuietLine
        provider={provider}
        text={line}
        findUnitId={chatFindMessageSenderUnitId(messageId)}
        onOpen={() => setOpen(!open)}
        expanded={open}
      />
      {open ? props.children : null}
    </div>
  );
}

function ExternalMessageDisplayView(props: ExternalMessageProps): ReactNode {
  const { message, external } = props;
  // A bot's conversation draws the time inside the bubble instead.
  const courierSkin = useCourierSkin();
  if (external.webhook !== undefined) {
    return (
      <WebhookMessageDisplayView message={message} request={external.webhook} />
    );
  }
  const { note } = external;
  if (note !== undefined && isConnectionNote(message))
    return (
      <ConnectionNote messageId={message.id} external={external} note={note} />
    );
  const senderUnitId = chatFindMessageSenderUnitId(message.id);
  const line = isExternalNoteLine(message);
  const row = (
    <div className="flex min-w-0 w-full flex-col gap-1.5">
      <div
        className={cn(
          "flex min-w-0 gap-1.5 text-ui-sm text-muted-foreground",
          // A note wraps, with the mark on its first line.
          note === undefined ? "items-center" : "items-start *:first:mt-0.5",
        )}
      >
        <ExternalProviderMark provider={external.sender.provider} />
        {note === undefined ? (
          <span
            data-chat-find-unit={senderUnitId}
            className={cn("flex min-w-0", !courierSkin && "flex-1")}
          >
            <ExternalMessageHead external={external} />
          </span>
        ) : (
          <span
            className={cn("min-w-0 wrap-anywhere", !courierSkin && "flex-1")}
          >
            <ExternalNoteWords
              external={external}
              note={note}
              content={message.content}
              findUnitId={senderUnitId}
            />
          </span>
        )}
        {courierSkin ? null : (
          <ChatMessageTimestamp
            timestamp={userMessageShownSentAt(message)}
            separated={false}
            instanceId={message.id}
          />
        )}
      </div>
      {line ? null : (
        <UserMessageDisplayView
          message={message}
          actions={null}
          batch={false}
        />
      )}
    </div>
  );
  if (courierSkin || line || !isOutsidePerson(external.sender)) return row;
  return <DetailedOutsideWriter message={message}>{row}</DetailedOutsideWriter>;
}

/**
 * In the Detailed view, a message a person wrote outside Traycer: their
 * picture, as a bot's conversation draws it, beside their name line and the
 * message under it, all at the start. Only the reader's own messages and
 * their teammates' stand at the end there.
 */
function DetailedOutsideWriter(props: {
  readonly message: ChatMessageModel;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <div className="flex w-full min-w-0 gap-2" data-outside-writer="">
      <div className={FACE_COLUMN}>
        <CourierPersonAvatar
          message={props.message}
          memberId={null}
          named={false}
        />
      </div>
      <CourierOtherPersonContext value>
        {props.children}
      </CourierOtherPersonContext>
    </div>
  );
}

/** Who wrote a message, and where. Cut short, it keeps the place's number. */
function ExternalMessageHead(props: {
  readonly external: NonNullable<ChatMessageModel["externalMessage"]>;
}): ReactNode {
  const { sender } = props.external;
  const { place, isReference, number } = externalHead(props.external);
  const writer = (
    <ExternalWriter name={externalSenderName(sender)} detail={sender.detail} />
  );
  if (isReference)
    return (
      <span className="min-w-0 truncate">
        <span className="inline-flex max-w-full align-bottom">
          <span className="min-w-0 truncate">{writer}</span>
          <span className="shrink-0 whitespace-pre">{place}</span>
        </span>
      </span>
    );
  if (number === null)
    return (
      <span className="min-w-0 truncate">
        <ConversationWords lead={writer} text={place} tail={null} />
      </span>
    );
  return (
    <NumberedPlace number={number}>
      {writer}
      {place}
    </NumberedPlace>
  );
}

function ExternalWriter(props: {
  readonly name: string;
  readonly detail: string | undefined;
}): ReactNode {
  const detail = connectorHeaderLabel(props.detail ?? "");
  if (detail === "")
    return <span className="font-medium text-foreground">{props.name}</span>;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="name-link"
          size="inline"
          className="max-w-full"
          data-find-include="true"
        >
          <span className="truncate font-medium text-foreground">
            {props.name}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="start" aria-label={props.name}>
        <p className="wrap-anywhere">{detail}</p>
      </PopoverContent>
    </Popover>
  );
}

/** A note's sentence. Find reads who did it, not the words around them. */
function ExternalNoteWords(props: {
  readonly external: NonNullable<ChatMessageModel["externalMessage"]>;
  readonly note: ExternalMessageNote;
  readonly content: string;
  readonly findUnitId: string;
}): ReactNode {
  const bot = useOutsideBot();
  const { who, words } = externalNoteSentence(
    props.external,
    props.note,
    outsideBotName(bot),
    props.content,
  );
  return (
    <>
      {who === null ? null : (
        <>
          <span data-chat-find-unit={props.findUnitId}>
            <ExternalWriter name={who} detail={props.external.sender.detail} />
          </span>{" "}
        </>
      )}
      <span data-find-skip="">{words}</span>
    </>
  );
}

/**
 * An event's card where its message stands. It offers what the message's own
 * bubble does: Copy, and in a bot's conversation Reply and a thread, with the
 * event's whole text.
 */
function ExternalEventDisplayView(props: {
  readonly message: ChatMessageModel;
  readonly sender: NonNullable<ChatMessageModel["externalMessage"]>["sender"];
  readonly event: ExternalEvent;
}): ReactNode {
  const { message, sender, event } = props;
  const [card, setCard] = useState<HTMLDivElement | null>(null);
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const courierSkin = useCourierSkin();
  const touch = useCourierTouchLine();
  const scoped = useCourierChatScope() !== null;
  const copyText = useMemo(() => userMessageCopyText(message), [message]);
  const courierLine: Omit<UserMessageCourierInput, "place"> = {
    messageId: message.id,
    at: message.sentAt ?? message.createdAt,
    unstored: false,
    steered: message.steerBadge?.status === "steered",
    copyText,
    structuredContent: message.structuredContent,
    onEdit: null,
    details: true,
    author: userMessageReplyAuthor(message),
    shownSentAt: userMessageShownSentAt(message),
    bubble: card,
    column,
  };
  return (
    // Nobody in this chat wrote it, so it stands where the others' messages do.
    <CourierOtherPersonContext value>
      <div
        ref={setColumn}
        className={userMessageColumnClass(courierSkin, true)}
        data-user-message-display=""
        data-courier-bubble-group=""
      >
        <div
          ref={setCard}
          data-courier-bubble-box=""
          tabIndex={userBubbleTabIndex({
            courierSkin,
            scoped,
            unstored: false,
            copyText,
            touch,
          })}
          className="relative w-full max-w-160 min-w-0 outline-none"
        >
          <ExternalEventCard
            messageId={message.id}
            sender={sender}
            event={event}
            sentAt={courierLine.shownSentAt}
          />
          <UserMessageCornerActions
            confirmingDelete={false}
            actions={null}
            copyText={copyText}
            structuredContent={message.structuredContent}
          />
          <UserMessageCourierLine place="edge" {...courierLine} />
        </div>
        <CourierPersonMessageReaction messageId={message.id} />
        <UserMessageCourierLine place="below" {...courierLine} />
      </div>
    </CourierOtherPersonContext>
  );
}

/**
 * A request a webhook received, in a box of its own at the start of the row.
 * It draws the request alone: the text the agent gets also holds what the
 * webhook is for. In a bot's conversation it has a message's actions on its
 * edge and its thread below it.
 */
function WebhookMessageDisplayView(props: {
  readonly message: ChatMessageModel;
  readonly request: WebhookRequestDrawing;
}): ReactNode {
  const { message, request } = props;
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  const courierSkin = useCourierSkin();
  const scoped = useCourierChatScope() !== null;
  const touch = useCourierTouchLine();
  const session = use(TriggerProposalContext);
  const parts = useMemo(() => webhookRequestParts(request), [request]);
  const boxed = useOutsideFoldBox() !== null;
  const shownSentAt = userMessageShownSentAt(message);
  const line: Omit<UserMessageCourierInput, "place"> = {
    messageId: message.id,
    at: message.sentAt ?? message.createdAt,
    unstored: false,
    steered: message.steerBadge?.status === "steered",
    copyText: webhookRequestCopyText(parts),
    structuredContent: null,
    onEdit: null,
    details: true,
    author: parts.name,
    shownSentAt,
    bubble: box,
    column,
  };
  return (
    // It stands at the row's start in every chat, and so do its actions.
    <CourierOtherPersonContext value>
      <div
        ref={setColumn}
        className={userMessageColumnClass(courierSkin, true)}
        data-user-message-display=""
        data-courier-bubble-group=""
      >
        {session === null ? null : (
          <WebhookRequestArrival
            bot={webhookBotOf(session).key}
            receivedAt={shownSentAt}
          />
        )}
        <UserMessageSteerBadgeRow badge={visibleUserSteerBadge(message)} />
        <div
          ref={setBox}
          data-courier-bubble-box=""
          tabIndex={
            courierSkin && scoped ? courierBubbleTabIndex(touch) : undefined
          }
          className={cn(
            "relative w-full min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            !boxed &&
              "max-w-lg rounded-xl border border-input bg-foreground/3 px-3.5 py-3",
          )}
        >
          <WebhookRequest
            parts={parts}
            time={
              <ChatMessageTimestamp
                timestamp={shownSentAt}
                separated={false}
                instanceId={message.id}
              />
            }
            senderFindUnitId={chatFindMessageSenderUnitId(message.id)}
            contentFindUnitId={chatFindMessageContentUnitId(message.id)}
          />
          <UserMessageCornerActions
            confirmingDelete={false}
            actions={null}
            copyText={line.copyText}
            structuredContent={null}
          />
          <UserMessageCourierLine place="edge" {...line} />
        </div>
        <CourierPersonMessageReaction messageId={message.id} />
        <UserMessageCourierLine place="below" {...line} />
      </div>
    </CourierOtherPersonContext>
  );
}

/**
 * The message Traycer sent the agent with a person's answer to one of its
 * requests, drawn as the person's own message: a link up to the request, then
 * the answer in the person's words, never the words written for the agent,
 * and in a bot's conversation its time in the corner. Until the asking block
 * is loaded it names only that it answers an earlier request.
 *
 * In a bot's conversation an answer to a question offers what the person's
 * own message does, minus Edit, reacting and its details: Reply, which quotes
 * the answer, a thread started from it, and copying it. An answer to a
 * permission or a secret request offers nothing.
 */
function RequestAnswerBubble(props: {
  readonly messageId: string;
  readonly requestId: string;
  readonly sentAt: number;
}): ReactNode {
  const recorded = useRecordedRequest(props.requestId);
  const courierSkin = useCourierSkin();
  const scoped = useCourierChatScope() !== null;
  const otherPerson = useCourierOtherPerson();
  const columnClass = cn(
    "flex w-full min-w-0 flex-col",
    otherPerson ? "items-start" : "items-end",
  );
  const words = (
    <RequestAnswerContent messageId={props.messageId} recorded={recorded} />
  );
  if (
    courierSkin &&
    scoped &&
    recorded !== null &&
    recorded.kind === "question"
  ) {
    return (
      <ActionableRequestAnswer
        columnClass={columnClass}
        messageId={props.messageId}
        sentAt={props.sentAt}
        copyText={questionAnswerText(recorded)}
      >
        {words}
      </ActionableRequestAnswer>
    );
  }
  return (
    <div
      className={columnClass}
      data-user-message-display=""
      data-request-answer=""
    >
      <div className={userBubbleFrameClass(courierSkin, false, undefined)}>
        {words}
      </div>
    </div>
  );
}

/** The answer bubble's own content: the link up to the request, then the answer. */
function RequestAnswerContent(props: {
  readonly messageId: string;
  readonly recorded: RecordedRequest | null;
}): ReactNode {
  const { recorded } = props;
  // In a chat more than one person writes in, an answer not yet tied to its
  // request may be anyone's.
  const group = useCourierThreadMarks()?.group === true;
  const jump = useRequestJump();
  const now = useSampledNow();
  return (
    <UserMessageBubble>
      <UserMessageStamp
        messageId={props.messageId}
        status={null}
        waitingQueueItemId={null}
      >
        {recorded === null ? (
          <p className="m-0 text-ui-xs text-muted-foreground">
            {group
              ? "An answer to an earlier request"
              : "Your answer to an earlier request"}
          </p>
        ) : (
          <>
            <button
              type="button"
              onClick={() => jump(recorded.blockId)}
              className="mb-1.5 flex w-full items-center gap-1.5 rounded-sm border-b border-foreground/15 pb-1.5 text-left text-ui-xs text-muted-foreground outline-none pointer-fine:hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/40"
            >
              <ArrowUp className="size-3 shrink-0" aria-hidden />
              {`${ANSWER_KIND_LABEL[recorded.kind]} from ${requestDayWord(recorded.askedAt, now)}`}
            </button>
            <div
              data-chat-find-unit={chatFindMessageContentUnitId(
                props.messageId,
              )}
            >
              <RequestAnswerWords recorded={recorded} />
            </div>
          </>
        )}
      </UserMessageStamp>
    </UserMessageBubble>
  );
}

/**
 * A question's answer in a bot's conversation, which is drawn as the person's
 * own bubble with its actions: the same frame, width and focus, the actions
 * on its edge and its thread below it. Every other answer is drawn without
 * any of this.
 */
function ActionableRequestAnswer(props: {
  readonly columnClass: string;
  readonly messageId: string;
  readonly sentAt: number;
  readonly copyText: string;
  readonly children: ReactNode;
}): ReactNode {
  const [bubble, setBubble] = useState<HTMLDivElement | null>(null);
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  // Read once for the frame and its focus: off a touch screen the frame keeps
  // a pointer's width, as `useCourierPointerBubbles` has a person's own
  // bubble do in a bot's conversation.
  const touch = useCourierTouchLine();
  const otherPerson = useCourierOtherPerson();
  const line: AnswerCourierInput = {
    messageId: props.messageId,
    at: props.sentAt,
    unstored: false,
    steered: false,
    copyText: props.copyText,
    structuredContent: null,
    onEdit: null,
    details: false,
    shownSentAt: props.sentAt,
    bubble,
    column,
  };
  return (
    <div
      ref={setColumn}
      className={cn(props.columnClass, "group/courier-bubble")}
      data-user-message-display=""
      data-request-answer=""
      data-courier-bubble-group=""
    >
      <div
        ref={setBubble}
        data-courier-bubble-box=""
        tabIndex={courierBubbleTabIndex(touch)}
        className={userBubbleFrameClass(true, !touch, undefined)}
      >
        {props.children}
        {otherPerson ? (
          <OtherPersonAnswerActions line={line} />
        ) : (
          <CourierUserMessageLine
            place="edge"
            {...line}
            author={COURIER_PERSON_REPLY_AUTHOR}
          />
        )}
      </div>
      {/* The thread under the bubble names no one: only a reply does. */}
      <CourierUserMessageLine
        place="below"
        {...line}
        author={COURIER_PERSON_REPLY_AUTHOR}
      />
    </div>
  );
}

/** An answer's line, before the name a reply to it gives its author. */
type AnswerCourierInput = Omit<UserMessageCourierInput, "place" | "author">;

/**
 * Another person's answer's actions, whose Reply names them as their row
 * does (`CourierRowAuthor`): by their member id, or "Teammate" where the row
 * names no one, which looks no one up.
 */
function OtherPersonAnswerActions(props: {
  readonly line: AnswerCourierInput;
}): ReactNode {
  const memberId =
    useCourierThreadMarks()?.otherPersonRows.get(props.line.messageId) ?? null;
  if (memberId === null) {
    return (
      <CourierUserMessageLine
        place="edge"
        {...props.line}
        author={COURIER_TEAMMATE_REPLY_AUTHOR}
      />
    );
  }
  return <MemberAnswerActions line={props.line} memberId={memberId} />;
}

function MemberAnswerActions(props: {
  readonly line: AnswerCourierInput;
  readonly memberId: string;
}): ReactNode {
  return (
    <CourierUserMessageLine
      place="edge"
      {...props.line}
      author={useMemberName(props.memberId)}
    />
  );
}

/** A member's name as their row shows it, or "Teammate" for one unnamed. */
function useMemberName(memberId: string): string {
  const identify = usePersonIdentityResolver();
  return courierPersonName(identify(memberId)?.displayName ?? null, memberId);
}

/**
 * A question's answer as the bubble shows it, which a reply quotes and a
 * thread from it is named by: each field's answer on a line, or the verdict
 * where the question went unanswered.
 */
function questionAnswerText(
  recorded: Extract<RecordedRequest, { readonly kind: "question" }>,
): string {
  const { input, settlement } = recorded;
  if (settlement.outcome !== "answered") {
    return outcomeLook(settlement.outcome).verdict;
  }
  return settledAnswerLines(input, settlement)
    .map((line) => line.answer)
    .join("\n");
}

const ANSWER_KIND_LABEL: Record<RecordedRequest["kind"], string> = {
  question: "Question",
  permission: "Permission",
  secret: "Secret",
};

/** A name or command inside the person's answer, set apart in mono. */
function AnswerChip(props: { readonly children: string }): ReactNode {
  return (
    <span className="rounded-sm bg-foreground/8 px-1.5 py-px font-mono text-code-sm [overflow-wrap:anywhere]">
      {props.children}
    </span>
  );
}

/** The answer as the person gave it, by the kind of request. */
function RequestAnswerWords(props: {
  readonly recorded: RecordedRequest;
}): ReactNode {
  const { recorded } = props;
  const { settlement } = recorded;
  const verdict = outcomeLook(settlement.outcome).verdict;
  const note = denialNote(settlement);
  switch (recorded.kind) {
    case "question": {
      if (settlement.outcome !== "answered") {
        return (
          <>
            {settledAnswerLines(recorded.input, settlement).map((line) => (
              <p
                key={line.key}
                className="m-0 text-ui-sm text-muted-foreground"
              >
                {line.asked}
              </p>
            ))}
            <p className="m-0">{verdict}</p>
          </>
        );
      }
      return settledAnswerLines(recorded.input, settlement).map((line) => (
        <div key={line.key} className="flex min-w-0 flex-col">
          <p className="m-0 text-ui-sm text-muted-foreground">{line.asked}</p>
          <p className="m-0">{line.answer}</p>
        </div>
      ));
    }
    case "permission":
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <p data-find-skip="" className="m-0">
            {verdict}
          </p>
          <p className="m-0">
            <AnswerChip>{recorded.subject}</AnswerChip>
          </p>
          {note === null ? null : (
            <p className="m-0 whitespace-pre-wrap">{note}</p>
          )}
        </div>
      );
    case "secret":
      return (
        <p className="m-0">
          <span data-find-skip="">
            {settlement.outcome === "provided" ? "Saved" : "Skipped"}{" "}
          </span>
          <AnswerChip>{recorded.name}</AnswerChip>
        </p>
      );
  }
}

/**
 * Display variant for a `role: "user"` message whose sender was another
 * agent. It is rendered as operational agent traffic, not as a human-authored
 * user bubble; the visible body is the structured message body only.
 */
function AgentMessageDisplayView({
  messageId,
  messageText,
  agentMessage,
  agentSenderInfo,
  sentAt,
  status,
}: {
  messageId: string;
  messageText: string;
  agentMessage: ChatMessageModel["agentMessage"];
  agentSenderInfo: NonNullable<ChatMessageModel["agentSenderInfo"]>;
  sentAt: number;
  status: string | null;
}): ReactNode {
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  const collapsibleKey = useMemo(
    () => deriveA2AReceivedCollapsibleKey(tileInstanceId, messageId),
    [messageId, tileInstanceId],
  );
  const bodyFindUnitId = chatFindA2AReceivedBodyUnitId(messageId);
  const userOpen = useA2AReceivedOpen(messageId);
  const findForcedOpen = useChatFindForcedOpen(collapsibleKey);
  const open = userOpen || findForcedOpen;
  const setOpen = useSetA2AReceivedOpen();
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(messageId, next);
      if (!next) setFindForcedOpen(collapsibleKey, false);
    },
    [collapsibleKey, messageId, setFindForcedOpen, setOpen],
  );

  const sender = useA2AMessagePeer(agentSenderInfo.agentId, {
    direction: "received",
    messageId,
  });
  // Every name a peer can be shown under passes the reserved-name rule: the
  // live one (`useA2AMessagePeer` applies it) and the ones the message stored,
  // which a host that predates the rule may have kept. Only Traycer's own
  // messages, rendered above, read as Traycer.
  const senderName =
    sender?.title ??
    peerSenderTitle(agentMessage?.senderTitle ?? null) ??
    peerSenderTitle(agentSenderInfo.senderTitle ?? null) ??
    `${agentSenderInfo.agentId.slice(0, 8)}…`;
  const expectReply =
    agentMessage?.reply.expectsReply ?? agentSenderInfo.expectReply;

  // Mirror of the sent card's receiver link. This row's own id IS the receipt
  // the sender's harness stamped on its send block, so the landing is the
  // exact "Sent message" card. A sender reported as a terminal has no
  // transcript, and a send persisted before receipts existed just leaves the
  // tile open at rest.
  const senderJump: ChatNameJump | null =
    sender?.surface === "gui" ? { kind: "receipt", messageId } : null;

  // Same shape as the sent card's header (`A2ASendToolSegment`): the sender
  // name is the only element allowed to shrink, so the direction words are
  // for assistive tech only and reply-expected is an icon. "from" carries
  // the direction for sighted users.
  //
  // The arrival stamp trails the row, past the `flex-1` name cell, so it lands
  // at the header's right edge. Agent-to-agent traffic is where a timeline is
  // hardest to reconstruct - these rows have no human send behind them - so it
  // is the one place the stamp is load-bearing rather than a convenience.
  const header = (
    <>
      <span className="sr-only">Received message</span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-ui-sm">
        <span className="shrink-0 text-muted-foreground">from</span>
        <A2APeerPicture peer={sender} glyphClassName="text-primary" />
        <A2APeerLink peer={sender} name={senderName} jump={senderJump} />
        {expectReply ? <ReplyExpectedIcon /> : null}
      </span>
      <ReceivedHeaderStamp
        status={status}
        sentAt={sentAt}
        messageId={messageId}
      />
    </>
  );

  const preview = (
    <p className="m-0 line-clamp-2 text-ui-sm leading-6 text-foreground/85">
      {/* Uncapped: `line-clamp-2` cuts it at two lines of the card's width. */}
      {collapseToSingleLine(messageText)}
    </p>
  );

  const body = open ? (
    <div className="flex flex-col gap-2">
      {expectReply ? <ReplyExpectedNote /> : null}
      <AgentMessageBody
        value={messageText}
        bodyFindUnitId={bodyFindUnitId}
        isStreaming={false}
      />
    </div>
  ) : null;

  return (
    <div className="w-full">
      <SegmentCard
        footer={null}
        open={open}
        onOpenChange={handleOpenChange}
        header={header}
        headerAction={null}
        collapsedPreview={preview}
        body={body}
        tone="primary"
        headerPosition="normal"
        bodyOverflow="hidden"
        expandable
        headerFindUnitId={null}
        bodyFindUnitId={null}
        className={undefined}
      />
    </div>
  );
}

/**
 * Display variant for a Slack message delivered to a bot's session: who wrote
 * it in Slack, when, its text, and the files it did not carry. The images it
 * did carry sit above it like any user row's.
 */
function SlackMessageDisplayView({
  messageId,
  messageText,
  slackMessage,
  sentAt,
}: {
  messageId: string;
  messageText: string;
  slackMessage: NonNullable<ChatMessageModel["slackMessage"]>;
  sentAt: number;
}): ReactNode {
  return (
    <div className="flex w-full flex-col gap-1.5 rounded-lg border border-border/40 px-4 py-3">
      <div className="flex min-w-0 items-center gap-1.5 text-ui-sm">
        <ConnectorMarkImage
          id="slack"
          className="size-3.5 shrink-0"
          fallback={null}
        />
        <span className="sr-only">Slack message from</span>
        <span
          data-chat-find-unit={chatFindMessageSenderUnitId(messageId)}
          className="min-w-0 flex-1 truncate font-medium text-foreground"
        >
          {slackSenderName(slackMessage)}
        </span>
        <ChatMessageTimestamp
          timestamp={sentAt}
          separated={false}
          instanceId={messageId}
        />
      </div>
      {messageText.length > 0 ? (
        <div
          data-chat-find-unit={chatFindMessageContentUnitId(messageId)}
          className="text-ui leading-7 break-words whitespace-pre-wrap"
        >
          {messageText}
        </div>
      ) : null}
      {slackMessage.omitted.length > 0 ? (
        <p className="m-0 text-ui-sm text-muted-foreground">
          Not carried:{" "}
          <span data-chat-find-unit={chatFindOmittedFilesUnitId(messageId)}>
            {omittedSlackFileNames(slackMessage)}
          </span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * A sent message's content as its bubble shows it; in a bot's conversation its
 * lines and paragraphs sit as close as the bot's.
 */
function UserMessageDisplayBody(props: {
  readonly message: ChatMessageModel;
  readonly displayContent: JsonContent | null;
}): ReactNode {
  const courierSkin = useCourierSkin();
  if (props.displayContent === null) {
    return (
      <ChatUserMessageContent
        content={props.message.content}
        attachments={props.message.attachments}
        openMentions
      />
    );
  }
  return (
    <ComposerContentRenderer
      content={props.displayContent}
      variant={undefined}
      className={courierSkin ? "gap-2 leading-normal" : undefined}
      testId={undefined}
    />
  );
}

/**
 * The quote a reply leads with, at the top of the person's bubble: the
 * message it answers, by the id the reply carries (`replyQuoteTargetOf`).
 */
function UserMessageReplyQuote(props: {
  readonly quote: CourierReplyQuote | null;
  readonly message: ChatMessageModel;
}): ReactNode {
  const { quote, message } = props;
  const repliedAt = message.sentAt ?? message.createdAt;
  const target = useMemo(
    () => (quote === null ? null : replyQuoteTargetOf(quote, repliedAt)),
    [quote, repliedAt],
  );
  const quotedId =
    quote?.quoted?.kind === "message" ? quote.quoted.messageId : null;
  const personAuthor = useReplyQuotePersonAuthor(useChatQuoteJump(), quotedId);
  const answerer = useQuotedAnswerer(quotedId);
  if (quote === null) return null;
  const strip: ReplyQuoteStripInput = {
    findUnitId: chatFindReplyQuoteUnitId(message.id),
    quote,
    target,
    repliedByViewer: message.senderUserId === undefined,
  };
  if (answerer.kind === "member") {
    return <MemberReplyQuoteStrip strip={strip} memberId={answerer.memberId} />;
  }
  return (
    <ReplyQuoteStrip
      strip={strip}
      quotedAuthor={answerer.kind === "author" ? answerer.author : personAuthor}
    />
  );
}

interface ReplyQuoteStripInput {
  readonly findUnitId: string;
  readonly quote: CourierReplyQuote;
  readonly target: ReplyQuoteTarget | null;
  /** Whether the viewer sent the reply. */
  readonly repliedByViewer: boolean;
}

/**
 * A reply's quote strip, naming the quoted message's writer for this reader
 * as `courierReplyQuoteAuthor` reads `quotedAuthor`.
 */
function ReplyQuoteStrip(props: {
  readonly strip: ReplyQuoteStripInput;
  readonly quotedAuthor: string | null | undefined;
}): ReactNode {
  const { quote, target, repliedByViewer } = props.strip;
  return (
    <CourierQuoteStrip
      side="person"
      author={courierReplyQuoteAuthor(
        quote,
        props.quotedAuthor,
        repliedByViewer,
      )}
      text={courierReplyQuoteFirstBlock(quote)}
      target={target}
      findUnitId={props.strip.findUnitId}
    />
  );
}

function MemberReplyQuoteStrip(props: {
  readonly strip: ReplyQuoteStripInput;
  readonly memberId: string;
}): ReactNode {
  return (
    <ReplyQuoteStrip
      strip={props.strip}
      quotedAuthor={useMemberName(props.memberId)}
    />
  );
}

/**
 * Who answered the request a reply's quote leads to, as the answer's row
 * shows it to this reader: the conversation's marks, or, in the Detailed view,
 * which has none, the same reading of the rows.
 */
function useQuotedAnswerer(messageId: string | null): QuotedAnswerer {
  const marks = useCourierThreadMarks();
  const detailed = useInDetailedView();
  const people = useQuotedAnswerPeople();
  const settlement = useReplyQuoteSettlement(useChatQuoteJump(), messageId);
  if (detailed) return quotedAnswererOf(settlement, people);
  if (
    messageId === null ||
    marks === null ||
    requestIdOfAnswerMessage(messageId) === null ||
    !marks.personBubbleTime.has(messageId)
  ) {
    return NO_QUOTED_ANSWERER;
  }
  if (!marks.otherPersonRows.has(messageId)) {
    return { kind: "author", author: null };
  }
  const memberId = marks.otherPersonRows.get(messageId) ?? null;
  return memberId === null
    ? { kind: "author", author: "" }
    : { kind: "member", memberId };
}

/**
 * In either view of a bot's chat or thread, the quote a reply leads with,
 * drawn as its own strip, a way to the message it answers, while the body
 * below it is what the person wrote. Copying the message still copies both, as
 * it was sent. In any other chat a quote is the message's own content, drawn
 * whole.
 */
function useCourierReplyQuote(
  displayContent: JsonContent | null,
): CourierReplyQuote | null {
  const inBotChat = useChatQuoteJump() !== null;
  const botName = useReplyQuoteBot()?.botName ?? null;
  return useMemo(
    () => (inBotChat ? courierReplyQuoteOf(displayContent, botName) : null),
    [botName, displayContent, inBotChat],
  );
}

/** The message as displayed, so each image is named by the label its chip shows. */
function userMessageCopyText(message: ChatMessageModel): string {
  const content = userMessageDisplayContent(message);
  return content === null
    ? message.content
    : composerClipboardPlainText(content);
}

function userMessageReplyAuthor(message: ChatMessageModel): string {
  return message.externalMessage === undefined
    ? courierBubbleAuthor(message)
    : externalSenderName(message.externalMessage.sender);
}

/**
 * A person's bubble frame is focusable only in a bot's conversation where it
 * draws actions, as `userMessageCourierLineActions` decides: in a chat scope,
 * and for a message the host has not stored yet only with text to copy.
 */
function userBubbleTabIndex(input: {
  readonly courierSkin: boolean;
  readonly scoped: boolean;
  readonly unstored: boolean;
  readonly copyText: string;
  readonly touch: boolean;
}): 0 | -1 | undefined {
  if (!input.courierSkin || !input.scoped) return undefined;
  if (input.unstored && input.copyText.trim().length === 0) return undefined;
  return courierBubbleTabIndex(input.touch);
}

/**
 * `batch`: the text tells of several events, so it stands at its full height,
 * as `externalBatchContent` draws it.
 */
function UserMessageDisplayView({
  message,
  actions,
  batch,
}: {
  message: ChatMessageModel;
  actions: ChatMessageUserActions | null;
  batch: boolean;
}): ReactNode {
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [bubble, setBubble] = useState<HTMLDivElement | null>(null);
  const [column, setColumn] = useState<HTMLDivElement | null>(null);
  // Null until measured, and capped until then: the transcript measures a row
  // in the commit that mounts it, and one first drawn at its full height moves
  // the reader by that height.
  const [isOverflowing, setIsOverflowing] = useState<boolean | null>(null);
  const findUnitId = chatFindMessageContentUnitId(message.id);
  const [expanded, setExpanded] = useOpenedByFind(
    useCardFind(findUnitId),
    useState(false),
  );
  const courierSkin = useCourierSkin();
  const pointerBubbles = useCourierPointerBubbles();
  const touch = useCourierTouchLine();
  const courierScope = useCourierChatScope();
  const otherPerson = useCourierOtherPerson();

  // The room a bot's conversation keeps for the corner is part of the text's
  // height, and its coming or going changes no box the observer sees once the
  // text is clamped: measured again whenever it can change, with the setting.
  const timesShown = useTimestampsShown();
  // On its way to the model until the bot takes it: drawn with the thin bar
  // on the bubble's edge, fainter until the host has it, and "Waiting" in
  // place of its time from then until the bot takes it.
  const held = useHeldSend(message.id);
  const unsent = useUnsentSend(message.id);
  const status = bubbleStatus(message, actions, held, unsent);
  // A replacement can cross the clamp in the same row. Waiting for
  // ResizeObserver would paint the new text with the old disclosure.
  useLayoutEffect(() => {
    const el = contentRef.current;
    if (el === null) return;
    const check = (): void => {
      const next = !batch && el.scrollHeight > DISPLAY_MAX_HEIGHT_PX;
      setIsOverflowing((prev) => (prev === next ? prev : next));
    };
    const observer = new ResizeObserver(check);
    observer.observe(el);
    check();
    // A font swap can make the text fit exactly at the cap. The box
    // then stays the same height, so ResizeObserver sees no change.
    const doc = el.ownerDocument;
    const fonts = "fonts" in doc ? doc.fonts : null;
    if (fonts?.status === "loading") {
      fonts.addEventListener("loadingdone", check, { once: true });
    }
    return () => {
      observer.disconnect();
      fonts?.removeEventListener("loadingdone", check);
    };
  }, [timesShown, batch, message.content, message.structuredContent]);

  const displayContent = useMemo(() => {
    const content = userMessageDisplayContent(message);
    return batch ? externalBatchContent(content) : content;
  }, [message, batch]);
  const replyQuote = useCourierReplyQuote(displayContent);
  const body = (
    <UserMessageDisplayBody
      message={message}
      displayContent={replyQuote?.rest ?? displayContent}
    />
  );

  const confirmingDelete = actions?.confirmingDelete === true;
  const visibleSteerBadge = visibleUserSteerBadge(message);
  // Only clamp while collapsed; expanding drops both the height cap and the
  // bottom fade so the full prompt is readable in place. The overflow probe
  // keeps measuring the (now uncapped) content, so the toggle stays visible.
  const clamped = isOverflowing === true && !expanded;
  const capped = isOverflowing !== false && !expanded;
  const copyText = useMemo(() => userMessageCopyText(message), [message]);
  const resolveImageBytes = useSentImageBytesResolver();
  const [imageBytes] = useState(createSentImageBytes);
  useSentMessageSelection(contentRef, resolveImageBytes, imageBytes);
  // The host has stored no message for it yet: in a bot's conversation it
  // offers only to copy its text.
  const unstored = isUnstoredLocalSend(message);
  // The line under the bubble in a bot's conversation, which draws on the
  // bubble's edge or below it.
  const courierLine: Omit<UserMessageCourierInput, "place"> = {
    messageId: message.id,
    at: message.sentAt ?? message.createdAt,
    unstored,
    steered: message.steerBadge?.status === "steered",
    copyText,
    structuredContent: message.structuredContent,
    onEdit: courierEditAction(actions),
    details: true,
    author: userMessageReplyAuthor(message),
    shownSentAt: userMessageShownSentAt(message),
    bubble,
    column,
  };

  return (
    <div
      ref={setColumn}
      className={userMessageColumnClass(courierSkin, otherPerson)}
      data-user-message-display=""
      data-courier-bubble-group=""
    >
      <UserMessageSteerBadgeRow badge={visibleSteerBadge} />
      <div
        // In a bot's conversation a bubble with actions takes focus from a
        // click or tap, and on a touch screen is the tab stop a key selects
        // it from (`courierBubbleTabIndex`). A markdown quote there is an
        // inset card on the chat's ground, without a side bar; the ground, not
        // a tint over the fill, keeps its text 4.5:1 in every preset.
        ref={setBubble}
        data-courier-bubble-box=""
        tabIndex={userBubbleTabIndex({
          courierSkin,
          scoped: courierScope !== null,
          unstored,
          copyText,
          touch,
        })}
        className={userBubbleFrameClass(courierSkin, pointerBubbles, unsent)}
      >
        <UserMessageBubble onItsWay={status !== null}>
          <UserMessageStamp
            messageId={message.id}
            status={status}
            waitingQueueItemId={message.waitingForTurn?.queueItemId ?? null}
          >
            <UserMessageAttachmentGallery
              messageId={message.id}
              attachments={message.attachments}
              browserAnnotations={message.browserAnnotations}
              align="start"
            />
            <BrowserReferenceChips
              findUnitId={chatFindAnnotationsUnitId(message.id)}
              annotations={message.browserAnnotations ?? []}
            />
            <UserMessageReplyQuote quote={replyQuote} message={message} />
            <div
              ref={contentRef}
              data-chat-find-unit={findUnitId}
              // Plain text is the person's own lines, which end the bubble's
              // last line of text where a time in its corner can share it.
              data-courier-stamp-text={displayContent === null ? "" : undefined}
              style={capped ? { maxHeight: DISPLAY_MAX_HEIGHT_PX } : undefined}
              // A key reaching a control under the fade shows all of it, so
              // the focus is never hidden, nor the text scrolled inside it.
              onFocus={
                clamped
                  ? (event) => {
                      if (!event.target.matches(":focus-visible")) return;
                      event.currentTarget.scrollTop = 0;
                      setExpanded(true);
                    }
                  : undefined
              }
              className={cn(
                "min-w-0",
                clamped && [
                  "overflow-hidden",
                  "[mask-image:linear-gradient(to_bottom,black_calc(100%-3rem),transparent)]",
                ],
              )}
            >
              <SentImageBytesContext.Provider value={imageBytes}>
                {body}
              </SentImageBytesContext.Provider>
            </div>
            {isOverflowing === true ? (
              <ShowMoreToggle
                expanded={expanded}
                onToggle={() => setExpanded(!expanded)}
              />
            ) : null}
          </UserMessageStamp>
        </UserMessageBubble>
        {/* The action chip floats over the bubble's bottom-right border instead
            of reserving a row beneath it, so the assistant reply sits close
            under the user message rather than after a tall hover gap. The copy
            button is rendered independently of `actions` so it stays available
            on hover even while a turn is streaming (when edit/delete are gated
            off and `actions` is null). A bot's conversation has its own, in the
            line under the bubble. */}
        <UserMessageCornerActions
          confirmingDelete={confirmingDelete}
          actions={actions}
          copyText={copyText}
          structuredContent={message.structuredContent}
        />
        <UserMessageCourierLine place="edge" {...courierLine} />
      </div>
      <HeldSendActions held={held} />
      <CourierPersonMessageReaction messageId={message.id} />
      <UserMessageCourierLine place="below" {...courierLine} />
      <UserMessageTombstonedProfileSlot sessionAnchor={message.sessionAnchor} />
    </div>
  );
}

function bubbleStatus(
  message: ChatMessageModel,
  actions: ChatMessageUserActions | null,
  held: HeldSend | undefined,
  unsent: LocalSend | undefined,
): UserRowStatus | null {
  return held || unsent ? null : userRowStatus(message, actions);
}

function HeldSendActions({
  held,
}: {
  readonly held: HeldSend | undefined;
}): ReactNode {
  if (!held) return null;
  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      <span aria-hidden>Held</span>
      {held.cancel ? (
        <Button
          type="button"
          variant="muted"
          size="xs"
          aria-label="Cancel held message"
          onClick={held.cancel}
        >
          Cancel
        </Button>
      ) : null}
    </div>
  );
}

function RetryUnsentMessage({
  unsent,
}: {
  readonly unsent: UnsentSend;
}): ReactNode {
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      aria-label={unsent.deliveryUnknown ? undefined : "Retry unsent message"}
      disabled={unsent.retry === null || unsent.retrying}
      onClick={unsent.retry ?? undefined}
    >
      {unsent.retrying ? (
        <AgentSpinningDots
          className={undefined}
          testId="unsent-retry-spinner"
          variant={undefined}
        />
      ) : null}
      {unsent.deliveryUnknown ? "Send again" : "Retry"}
    </Button>
  );
}

function EditReconnectingMessage({
  send,
}: {
  readonly send: ReconnectingSend;
}): ReactNode {
  const [editFailed, setEditFailed] = useState(false);
  return (
    <>
      {editFailed ? (
        <span
          role="alert"
          className="min-w-0 text-destructive [overflow-wrap:anywhere]"
        >
          Couldn’t open it to edit. Try again.
        </span>
      ) : null}
      <Button
        type="button"
        variant="muted"
        size="xs"
        onClick={() => {
          void Promise.resolve(send.edit()).then((ok) => setEditFailed(!ok));
        }}
      >
        Edit
      </Button>
    </>
  );
}

export function UnsentSendActions({
  unsent,
}: {
  readonly unsent: LocalSend | undefined;
}): ReactNode {
  if (!unsent) return null;
  const waiting = "waiting" in unsent;
  const failed = !waiting && !unsent.deliveryUnknown;
  return (
    <div className="flex max-w-full flex-wrap items-center justify-end gap-1 text-xs">
      {failed ? (
        <span
          aria-hidden={unsent.reason === null}
          className="min-w-0 text-destructive [overflow-wrap:anywhere]"
        >
          {unsent.reason === null ? "Not sent" : `Not sent: ${unsent.reason}`}
        </span>
      ) : null}
      {waiting ? (
        <EditReconnectingMessage send={unsent} />
      ) : (
        <RetryUnsentMessage unsent={unsent} />
      )}
      {!waiting ? (
        <Button
          type="button"
          variant="muted"
          size="xs"
          aria-label={failed ? "Edit unsent message" : undefined}
          onClick={unsent.edit}
        >
          Edit
        </Button>
      ) : null}
      <Button
        type="button"
        variant="muted"
        size="xs"
        aria-label={failed ? "Delete unsent message" : undefined}
        onClick={unsent.remove}
      >
        {failed ? "Delete" : "Remove"}
      </Button>
    </div>
  );
}

/** The message's steer badge over its bubble, until it has been steered. */
function UserMessageSteerBadgeRow(props: {
  readonly badge: ChatMessageSteerBadge | null;
}): ReactNode {
  if (props.badge === null) return null;
  return (
    <div className="mb-1.5">
      <UserMessageSteerBadge badge={props.badge} />
    </div>
  );
}

/** The footer naming a removed profile the message was sent under, if any. */
function UserMessageTombstonedProfileSlot(props: {
  readonly sessionAnchor: ChatMessageModel["sessionAnchor"];
}): ReactNode {
  const profileProvenance = useTombstonedProfileLabel(props.sessionAnchor);
  // Present whenever `profileProvenance` is (the resolver only returns a
  // verdict for an anchor with a non-null `profileId`) - re-derived separately
  // since the hook's return doesn't narrow `sessionAnchor` for TypeScript.
  const tombstoneIdentity = tombstoneFooterIdentity(props.sessionAnchor);
  if (profileProvenance === null || tombstoneIdentity === null) return null;
  return (
    <UserMessageTombstonedProfileFooter
      profileId={tombstoneIdentity.profileId}
      harnessId={tombstoneIdentity.harnessId}
      accentColor={tombstoneIdentity.accentColor}
      label={profileProvenance.label}
      removed={profileProvenance.removedOnThisHost}
    />
  );
}

/**
 * The column a person's message stands in: at the end, or at the start for
 * another person's in a bot's conversation, where a bubble is its own hover
 * group.
 */
function userMessageColumnClass(
  courierSkin: boolean,
  otherPerson: boolean,
): string {
  return cn(
    "group/user-message flex min-w-0 w-full flex-col",
    otherPerson ? "items-start" : "items-end",
    courierSkin && "group/courier-bubble",
  );
}

/**
 * A quote in the person's bubble in a bot's conversation, cut after its second
 * block (`COURIER_QUOTE_BLOCKS_SHOWN`, which find reads).
 */
const USER_BUBBLE_QUOTE =
  "[&_blockquote]:-mx-2 [&_blockquote]:-mt-1 [&_blockquote]:mb-2 [&_blockquote]:flex [&_blockquote]:flex-col [&_blockquote]:gap-px [&_blockquote]:rounded-md [&_blockquote]:border-l-0 [&_blockquote]:bg-background [&_blockquote]:px-2.5 [&_blockquote]:py-1.5 [&_blockquote]:text-ui-sm [&_blockquote>*]:truncate [&_blockquote>*:nth-child(n+3)]:hidden";

/**
 * The frame around the person's bubble. In a bot's conversation it caps the
 * bubble's width, a pointer's (`pointerBubbles`) or a touch screen's, and
 * draws a reply's quote.
 */
function userBubbleFrameClass(
  courierSkin: boolean,
  pointerBubbles: boolean,
  unsent: LocalSend | undefined,
): string {
  return cn(
    "relative min-w-0",
    unsent && "waiting" in unsent && "opacity-70",
    courierSkin
      ? [
          "outline-none",
          pointerBubbles ? COURIER_PERSON_BUBBLE_WIDTH : "max-w-[86%]",
          USER_BUBBLE_QUOTE,
        ]
      : "max-w-full",
  );
}

interface UserMessageActionsInput {
  readonly confirmingDelete: boolean;
  readonly actions: ChatMessageUserActions | null;
  readonly copyText: string;
  readonly structuredContent: JsonContent | null;
}

/** The action chip on the bubble's corner, and its touch menu; none in a bot's conversation. */
function UserMessageCornerActions(props: UserMessageActionsInput): ReactNode {
  const courierSkin = useCourierSkin();
  if (courierSkin) return null;
  return (
    <>
      <UserMessageActionOverlay
        confirmingDelete={props.confirmingDelete}
        actions={props.actions}
        copyText={props.copyText}
        structuredContent={props.structuredContent}
      />
      <UserMessageTouchMenu
        confirmingDelete={props.confirmingDelete}
        actions={props.actions}
        copyText={props.copyText}
        structuredContent={props.structuredContent}
      />
    </>
  );
}

/**
 * How far down the corner actions stand: astride the bubble's bottom edge, or
 * in an open fold's box, where the answer follows right under the message, on
 * the line of its time.
 */
function useUserMessageCornerPlace(): string {
  return useOutsideFoldBox() === null ? "top-full" : "top-2";
}

/** The name and tooltip of "Waiting", by the step a tap on it opens. */
const WAITING_STEP_LABEL: Readonly<Record<WaitingSendOffer["action"], string>> =
  {
    send_now: "Waiting. Send now",
    end_turn: "Waiting. End the turn and send",
  };

/**
 * In a bot's conversation, the bubble's content with its time in the corner,
 * drawn as a bot's bubble draws its own, from the first paint and whatever
 * the message's way to the model; the content alone anywhere else. Until the
 * host has the message its content is drawn fainter there (`faded`). While
 * the host holds it and the bot has not taken it, whatever the reason, it
 * shows the waiting bar there in place of its time. One that must wait for
 * the running turn makes the bar a button, named by what its question offers,
 * where this chat can answer it now.
 */
function UserMessageStamp(props: {
  readonly messageId: string;
  readonly status: UserRowStatus | null;
  /** The queue item of a message that must wait, else `null`. */
  readonly waitingQueueItemId: string | null;
  readonly children: ReactNode;
}): ReactNode {
  const courierSkin = useCourierSkin();
  const time = useCourierThreadMarks()?.personBubbleTime.get(props.messageId);
  const waitingSend = useWaitingSend();
  const { status, waitingQueueItemId } = props;
  const waiting = useMemo((): CourierBubbleWaiting | null => {
    if (status !== "waiting") return null;
    const offer =
      waitingQueueItemId === null
        ? undefined
        : waitingSend?.offers.get(waitingQueueItemId);
    if (waitingSend === null || offer === undefined) return { step: null };
    const { open } = waitingSend;
    return {
      step: {
        label: WAITING_STEP_LABEL[offer.action],
        pending: offer.pending,
        onOpen: () => open(offer.queueItemId),
      },
    };
  }, [status, waitingQueueItemId, waitingSend]);
  if (!courierSkin) return props.children;
  return (
    <CourierStampedBubble
      side="person"
      time={time ?? null}
      faded={status === "sending"}
      waiting={waiting}
    >
      {props.children}
    </CourierStampedBubble>
  );
}

/** What the line under the person's bubble in a bot's conversation reads. */
interface UserMessageCourierInput {
  /** Its actions, inside the bubble's frame, or its thread, below it. */
  readonly place: "edge" | "below";
  readonly messageId: string;
  readonly at: number;
  /** The host has stored no message for it yet: it offers only copying. */
  readonly unstored: boolean;
  /** Whether it was steered into the bot's running turn. */
  readonly steered: boolean;
  readonly copyText: string;
  readonly structuredContent: JsonContent | null;
  /** Opens the editor in place of the bubble, or `null` for no Edit. */
  readonly onEdit: (() => void) | null;
  /** Whether it offers Message details: not an answer Traycer delivered. */
  readonly details: boolean;
  /** Who a reply to it names: "You" for the viewer's own, else the writer. */
  readonly author: string;
  /** The send time Message details names; differs from `at` only for an external message. */
  readonly shownSentAt: number;
  /** The bubble's frame, beside which its actions stand. */
  readonly bubble: HTMLElement | null;
  /** The column the bubble stands in, where the room beside it is measured. */
  readonly column: HTMLElement | null;
}

/** Who a reply to a person's message names, as the viewer sees it. */
function courierBubbleAuthor(message: ChatMessageModel): string {
  if (message.senderUserId === undefined) return COURIER_PERSON_REPLY_AUTHOR;
  return courierPersonName(message.senderLabel, message.senderUserId);
}

/**
 * In a bot's conversation, what follows the person's bubble: the thread opened
 * from it below the bubble, and the same actions a bot's bubble has, drawn
 * from inside the bubble's frame (`place`), the last of which copies the
 * message's text, and Edit where the message offers it.
 * Deleting a message stays in the Detailed view, so a delete waiting there for
 * its confirm shows no Edit here, and one the host has stored no message for
 * yet offers only to copy its text.
 */
function UserMessageCourierLine(props: UserMessageCourierInput): ReactNode {
  const courierSkin = useCourierSkin();
  if (!courierSkin) return null;
  return <CourierUserMessageLine {...props} />;
}

function CourierUserMessageLine(props: UserMessageCourierInput): ReactNode {
  const scope = useCourierChatScope();
  const otherPerson = useCourierOtherPerson();
  return (
    <>
      {scope === null || props.place === "edge" ? null : (
        <div
          className={cn(
            "mt-2 flex max-w-[86%] min-w-0 empty:hidden",
            otherPerson ? "self-start" : "self-end",
          )}
        >
          <CourierThreadChip
            scope={scope}
            anchorId={props.messageId}
            align={otherPerson ? "start" : "end"}
          />
        </div>
      )}
      {props.place === "edge" ? (
        <CourierUserMessageActionsLine
          scope={scope}
          input={props}
          align={otherPerson ? "start" : "end"}
        />
      ) : null}
    </>
  );
}

function CourierUserMessageActionsLine(props: {
  readonly scope: CourierChatScope | null;
  readonly input: UserMessageCourierInput;
  /** The side the bubble stands on: the end for the viewer's own. */
  readonly align: "start" | "end";
}): ReactNode {
  const { input } = props;
  const { copied, onCopy } = useUserMessageCopy(
    input.copyText,
    input.structuredContent,
    useCourierCopiedToast(),
  );
  // With no text to copy, More would hold nothing: the bubble draws none.
  const more: ReadonlyArray<CourierBubbleMoreEntry> =
    input.copyText.trim().length > 0
      ? [{ kind: "copy-text", copied, onCopy }]
      : [];
  return (
    <CourierBubbleLine
      align={props.align}
      actions={userMessageCourierLineActions(props.scope, input, more)}
      bubble={input.bubble}
      column={input.column}
    />
  );
}

function userMessageCourierLineActions(
  scope: CourierChatScope | null,
  props: UserMessageCourierInput,
  more: ReadonlyArray<CourierBubbleMoreEntry>,
): ReactNode {
  if (scope === null) return null;
  if (props.unstored) {
    return more.length > 0 ? <CourierBubbleMore entries={more} /> : null;
  }
  return (
    <CourierBubbleActions
      scope={scope}
      author={props.author}
      anchor={{
        messageId: props.messageId,
        at: props.at,
        text: props.copyText,
        from: "person",
      }}
      rowId={null}
      quoted={{ kind: "message", messageId: props.messageId }}
      react={null}
      edit={
        props.onEdit === null ? null : (
          <CourierUserMessageEditButton onEdit={props.onEdit} />
        )
      }
      details={
        props.details ? (
          <CourierMessageDetailsButton
            details={{
              sentAt: props.shownSentAt,
              steered: props.steered,
              sentByStartedAgent: false,
              turn: null,
              openInDetailedView: null,
              detailedRowId: null,
            }}
          />
        ) : null
      }
      more={more}
    />
  );
}

/** Until the model has the message, its status stands where the time goes. */
function ReceivedHeaderStamp({
  status,
  sentAt,
  messageId,
}: {
  readonly status: string | null;
  readonly sentAt: number;
  readonly messageId: string;
}): ReactNode {
  if (status !== null) {
    return <span className="shrink-0 text-muted-foreground/50">{status}</span>;
  }
  return (
    <ChatMessageTimestamp
      timestamp={sentAt}
      separated={false}
      instanceId={messageId}
    />
  );
}

function UserMessageActionOverlay({
  confirmingDelete,
  actions,
  copyText,
  structuredContent,
}: {
  readonly confirmingDelete: boolean;
  readonly actions: ChatMessageUserActions | null;
  readonly copyText: string;
  readonly structuredContent: JsonContent | null;
}): ReactNode {
  const place = useUserMessageCornerPlace();
  return (
    <div
      className={cn(
        "absolute right-3 z-10 flex -translate-y-1/2 items-center gap-0.5 rounded-md border border-border/60 bg-background p-0.5 shadow-sm transition-opacity",
        place,
        // The group-focus-within reveal is fine-pointer-only: on coarse
        // pointers the touch "…" menu (UserMessageTouchMenu) replaces this
        // chip, and Radix returning focus to that trigger on menu close would
        // otherwise reveal the chip on top of it. The chip's own
        // focus-within reveal stays unscoped so tabbing into its buttons with
        // a hardware keyboard still shows them on any device.
        confirmingDelete
          ? "pointer-events-auto opacity-100"
          : "pointer-events-none opacity-0 group-hover/user-message:pointer-events-auto group-hover/user-message:opacity-100 pointer-fine:group-focus-within/user-message:pointer-events-auto pointer-fine:group-focus-within/user-message:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100",
      )}
    >
      <UserMessageActions
        confirmingDelete={confirmingDelete}
        actions={actions}
        copyText={copyText}
        structuredContent={structuredContent}
        size="icon-sm"
      />
    </div>
  );
}

/** Edit and delete, or their confirm, then copy whenever there is text. */
function UserMessageActions(
  props: UserMessageActionsInput & { readonly size: MessageActionIconSize },
): ReactNode {
  return (
    <>
      {props.actions !== null ? (
        <MessageActionBar actions={props.actions} size={props.size} />
      ) : null}
      {!props.confirmingDelete && props.copyText.trim().length > 0 ? (
        <MessageCopyButton
          text={props.copyText}
          structuredContent={props.structuredContent}
          size={props.size}
        />
      ) : null}
    </>
  );
}

// `message.sessionAnchor?.profileId ?? null` doesn't narrow the anchor's
// discriminated-union type for TypeScript, so the footer's other identity
// fields (harnessId, accentColor) need their own re-derivation - pulled into
// one helper instead of three inline optional chains in the render body.
function tombstoneFooterIdentity(
  sessionAnchor: ChatMessageModel["sessionAnchor"],
): {
  readonly profileId: string;
  readonly harnessId: ProviderId;
  readonly accentColor: string | null;
} | null {
  if (sessionAnchor === null) return null;
  if (sessionAnchor.profileId === null) return null;
  return {
    profileId: sessionAnchor.profileId,
    harnessId: sessionAnchor.harnessId,
    accentColor: sessionAnchor.accentColor,
  };
}

/**
 * `removed` separates a genuine local deletion (recorded in `removedProfiles`)
 * from a same-host profile id that is absent from `providers.list` without a
 * removal record. Foreign-host anchors return `null` from the resolver and do
 * not render this footer.
 */
function UserMessageTombstonedProfileFooter({
  profileId,
  harnessId,
  accentColor,
  label,
  removed,
}: {
  readonly profileId: string;
  readonly harnessId: ProviderId;
  readonly accentColor: string | null;
  readonly label: string;
  readonly removed: boolean;
}): ReactNode {
  const courierSkin = useCourierSkin();
  const touch = useCourierTouchLine();
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-ui-xs text-muted-foreground",
        // Under the actions pill, which hangs 8px below the bubble, it
        // stands lower by as much as it gives back below, so its row keeps
        // its height.
        courierSkin && !touch ? "mt-2 -mb-1" : "mt-1",
      )}
    >
      <HarnessIcon harnessId={harnessId} />
      <AccentDot
        profileId={profileId}
        accentColor={accentColor}
        label={null}
        variant="inline"
        size="default"
        className={undefined}
      />
      {removed ? `Ran on ${label} (removed)` : `Ran on ${label}`}
    </span>
  );
}

/**
 * Bottom-anchored disclosure toggle for an overflowing user prompt. Only
 * mounts when the bubble was clamped, so the label flips between expanding the
 * full prompt and collapsing it back to the masked preview height.
 */
function ShowMoreToggle({
  expanded,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly onToggle: () => void;
}): ReactNode {
  return (
    // The time in a bot's conversation takes its own line after it, and the
    // room the text keeps for the time stays whether it is drawn or not.
    // The capsule of a bubble's actions never stands over it
    // (`data-courier-capsule-stop`).
    <div
      data-courier-stamp-skip=""
      data-courier-capsule-stop=""
      className="mt-1 flex justify-center"
    >
      <Button
        type="button"
        variant="muted"
        size="xs"
        aria-expanded={expanded}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onToggle}
      >
        {expanded ? (
          <ChevronUp className="size-3" aria-hidden />
        ) : (
          <ChevronDown className="size-3" aria-hidden />
        )}
        {expanded ? "Show less" : "Show more"}
      </Button>
    </div>
  );
}

function UserMessageSteerBadge({
  badge,
}: {
  readonly badge: ChatMessageSteerBadge;
}): ReactNode {
  const label = userMessageSteerBadgeLabel(badge);

  return (
    <div className="flex items-center gap-1 self-start px-1 text-overline font-medium uppercase text-muted-foreground/65">
      {badge.status === "steering" ? (
        <LivePulse
          size="xs"
          tone="active"
          running
          ariaLabel="Steering queued message"
          className={undefined}
        />
      ) : (
        <SendHorizontal className="size-3" aria-hidden />
      )}
      <span>{label}</span>
    </div>
  );
}

function userMessageSteerBadgeLabel(badge: ChatMessageSteerBadge): string {
  if (badge.status === "requested") return "Steer requested";
  if (badge.status === "steering") return "Steering";
  return "Steered";
}

/**
 * Edit on the person's bubble in a bot's conversation: while the message may
 * be changed now, and not while a delete waits for its confirm.
 */
function courierEditAction(
  actions: ChatMessageUserActions | null,
): (() => void) | null {
  if (actions === null || !actions.enabled || actions.confirmingDelete) {
    return null;
  }
  return actions.onEdit;
}

function CourierUserMessageEditButton(props: {
  readonly onEdit: () => void;
}): ReactNode {
  return (
    <BubbleActionButton label="Edit" onClick={props.onEdit}>
      <Pencil className="size-3.5" aria-hidden />
    </BubbleActionButton>
  );
}

/**
 * In a bot's conversation, the editor stands where the person's bubble was:
 * as wide as a bubble may be, the whole column on a phone, over a line saying
 * that sending clears what follows, when anything does.
 */
function CourierUserMessageEditor({
  editing,
}: {
  readonly editing: ChatMessageEditing;
}): ReactNode {
  const phone = useIsMobileViewport();
  return (
    <div
      className="flex w-full min-w-0 flex-col items-end gap-1.5"
      data-courier-user-message-editor=""
    >
      <div className={cn("w-full min-w-0", !phone && "max-w-[86%]")}>
        <InlineUserMessageEditor editing={editing} />
      </div>
      {editing.clearsLaterMessages ? (
        <p
          className={cn(
            "m-0 px-1 text-right text-ui-xs text-muted-foreground",
            !phone && "max-w-[86%]",
          )}
        >
          Sending replaces this and clears the messages after it.
        </p>
      ) : null}
    </div>
  );
}

function InlineUserMessageEditor(props: {
  editing: ChatMessageEditing;
}): ReactNode {
  const { editing, quote } = useReplyQuoteEdit(props.editing);
  const [pickerStore] = useState(() => createComposerPickerStore());
  const editorRef = useRef<ComposerPromptEditorHandle | null>(null);
  const paneFocused = usePaneFocused();
  const tabSelected = useTabBodySelected();
  const focused = chatTileCatalogActivity(
    paneFocused,
    tabSelected,
    editing.isActive,
  );
  const focusedRef = useRef(focused);
  const focusFrameRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    focusedRef.current = focused;
    // A pane can leave and return between frames. The old edit's mount
    // retry would then take the caret back or move it past a fresh click.
    if (!focused && focusFrameRef.current !== null) {
      cancelAnimationFrame(focusFrameRef.current);
      focusFrameRef.current = null;
    }
  }, [focused]);
  useEffect(() => {
    if (focused) return;
    editorRef.current?.dismissActiveSuggestion();
    pickerStore.getState().close();
  }, [focused, pickerStore]);
  const hostClient = useTabHostClient();
  const tabHostId = useTabHostId();
  const resolvedMentionRoots = useWorkspaceMentionRoots(
    editing.mentionRoots,
    editing.fallbackToGlobalMentionRoots,
    tabHostId,
  );
  const taskLoaded = useMaybeEpicStore((state) => state.snapshotLoaded, false);
  // A pasted hash-only node stays when its bytes are in this window's image
  // store. Before the task loads nothing is filtered, except a hash a draft
  // image collection may be deleting.
  const hasPastedImageBytes = useCallback(
    (hash: string) =>
      hasLandingImageBytes(hash) ||
      (!taskLoaded && !landingImageWithheld(hash)),
    [taskLoaded],
  );
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const visibilityFrameRef = useRef<number | null>(null);
  const runnerHost = useRunnerHost();
  const pathsReachTarget = useTypedPathsReach(tabHostId);
  const {
    onPaste,
    onDrop,
    onDragOver,
    attachImageFiles,
    isIngestingImages,
    isResolvingFilePaths,
    isAttachingFiles,
    runPendingImageJob,
  } = useComposerHashPaste(editorRef, {
    fileDrops: runnerHost.fileDrops,
    mentionRoots: resolvedMentionRoots,
    // An edit keeps the files its message already carries; it attaches none.
    fileRoute: null,
    pathsReachTarget,
  });
  const {
    ingestPastedComposerImages,
    reingestPendingImages,
    noteContentImages,
  } = useComposerPendingImageIngest({
    editorRef,
    runPendingImageJob,
    draftId: null,
  });
  // An edit attaches no files, but the message it edits can carry one that a
  // rich paste brought in unconfirmed; it holds the send as on any composer.
  const attachmentPending = composerAttachmentsHoldSend(
    { isIngestingImages, isResolvingFilePaths, isAttachingFiles },
    containsPendingFileAttachment(editing.currentContent),
  );

  // Without this, the picker opens empty - nothing writes items into the store.
  useComposerPickerItems({
    pickerStore,
    hostClient,
    settingsPending: false,
    harnessId: editing.slashProviderId,
    profileId: editing.slashProfileId,
    mentionRoots: resolvedMentionRoots,
    currentEpicId: editing.currentEpicId,
    currentChatId: editing.currentChatId,
    agentSkills: useChatAgentSkillsScope(
      editing.currentEpicId,
      editing.currentChatId,
    ),
    isActive: focused,
    // An edited message is re-sent to THIS chat; there is no fork to offer.
    localSlashCommands: NO_LOCAL_SLASH_COMMANDS,
  });

  const sendOffReason = useChatSendOffReason();
  const submit = useCallback(() => {
    if (editing.pending || attachmentPending) return;
    if (sendOffReason !== null) {
      toast(sendOffReason);
      return;
    }
    if (editing.canSubmit) editing.onSubmit();
  }, [attachmentPending, editing, sendOffReason]);

  const cancel = useCallback(() => {
    if (editing.pending) return;
    editing.onCancel();
  }, [editing]);

  const removeImageAttachment = useCallback((id: string) => {
    editorRef.current?.removeImageAttachmentById(id);
  }, []);

  const openImagePicker = useCallback(() => {
    const input = imageInputRef.current;
    if (input === null) return;
    input.value = "";
    input.click();
  }, []);

  const handleImageChange = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.currentTarget.files ?? []);
      event.currentTarget.value = "";
      attachImageFiles(files);
    },
    [attachImageFiles],
  );

  const scheduleVisibilityCheck = useCallback(() => {
    if (visibilityFrameRef.current !== null) {
      cancelAnimationFrame(visibilityFrameRef.current);
    }
    visibilityFrameRef.current = requestAnimationFrame(() => {
      visibilityFrameRef.current = null;
      scrollIntoViewOnlyIfNeeded(containerRef.current);
    });
  }, []);

  const onDocumentChange = useCallback(
    (content: JsonContent, selection: { from: number; to: number }) => {
      editing.onSnapshot(content, selection);
      // See `chat-composer.tsx` for why an on-change caller is needed at all:
      // a b64 node can enter long after mount without going through a paste.
      noteContentImages(content);
      scheduleVisibilityCheck();
    },
    [editing, noteContentImages, scheduleVisibilityCheck],
  );

  // Inline message editing tracks no persisted selection of its own (unlike
  // the chat/landing/modal composer drafts) - a caret move only needs the
  // same visibility nudge a real edit gets, never a content dispatch.
  const onSelectionChange = useCallback(() => {
    scheduleVisibilityCheck();
  }, [scheduleVisibilityCheck]);

  useLayoutEffect(() => {
    const focusFrame = focusFrameRef;
    const visibilityFrame = visibilityFrameRef;
    // ComposerMenu is now caret-anchored (portal'd to body, positioned by
    // floating-ui), so it picks the best direction at open-time on its own.
    // No headroom-reserving scroll needed.
    let attempt = 0;
    const focusWhenReady = (): void => {
      if (!focusedRef.current) {
        focusFrameRef.current = null;
        return;
      }
      // Loading older messages can move the list between frames. Undo
      // only the movement caused by this focus attempt.
      const scrollSnapshot = captureScrollSnapshot(containerRef.current);
      editorRef.current?.focusAtEnd("hold-view");
      restoreScrollSnapshot(scrollSnapshot);
      attempt += 1;
      if (attempt >= 4) {
        focusFrameRef.current = null;
        return;
      }
      focusFrameRef.current = requestAnimationFrame(focusWhenReady);
    };
    focusWhenReady();
    return () => {
      if (focusFrame.current !== null) {
        cancelAnimationFrame(focusFrame.current);
      }
      if (visibilityFrame.current !== null) {
        cancelAnimationFrame(visibilityFrame.current);
      }
    };
  }, []);
  const handleEditorKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancel();
    },
    [cancel],
  );
  const editor = useMemo(
    () => (
      <ComposerPromptEditor
        ref={editorRef}
        pickerStore={pickerStore}
        initialContent={editing.initialContent}
        initialSelection={null}
        slashProviderId={editing.slashProviderId}
        hasPastedImageBytes={hasPastedImageBytes}
        ingestPastedComposerImages={ingestPastedComposerImages}
        isActive={focused}
        disabled={editing.pending}
        placeholder="Edit message"
        // The reply's card is text beside the editor, so the editor says
        // whose message it answers.
        accessibleName={
          quote === null ? "Edit message" : `Edit reply to ${quote.author}`
        }
        editorClassName="max-h-[min(60vh,18rem)] min-h-9 overflow-y-auto text-ui leading-7 text-foreground"
        stabilizeImageAttachmentCaret={false}
        onDocumentChange={onDocumentChange}
        onSelectionChange={onSelectionChange}
        onSubmit={submit}
        onPaste={onPaste}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onKeyDown={handleEditorKeyDown}
        onFocus={NOOP}
        onBlur={NOOP}
        onEditorReady={reingestPendingImages}
      />
    ),
    [
      editing,
      focused,
      handleEditorKeyDown,
      ingestPastedComposerImages,
      onDragOver,
      onDrop,
      onPaste,
      onDocumentChange,
      onSelectionChange,
      pickerStore,
      hasPastedImageBytes,
      quote,
      reingestPendingImages,
      submit,
    ],
  );
  const editorSlot = useMemo(
    () => (
      <>
        {quote === null ? null : (
          <ReplyQuoteEditCard quote={quote} chatId={editing.currentChatId} />
        )}
        <ChatComposerAttachmentsStrip
          draftAddress={null}
          hostId={null}
          content={editing.currentContent}
          editingQueueItemId={null}
          onCancelQueueEdit={null}
          queueEditNote={null}
          onRemoveImage={removeImageAttachment}
        />
        {editor}
      </>
    ),
    [
      editing.currentChatId,
      editing.currentContent,
      editor,
      quote,
      removeImageAttachment,
    ],
  );
  const toolbar = useMemo(
    () => (
      <div className="flex items-center gap-1 px-4 pb-3 pt-2">
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          tabIndex={-1}
          aria-hidden="true"
          className="hidden"
          onChange={handleImageChange}
        />
        <MessageActionButton
          label="Attach image"
          variant="muted"
          size="icon-sm"
          tooltip
          disabled={editing.pending}
          className="mr-auto"
          onClick={openImagePicker}
        >
          <ImagePlus className="size-4" aria-hidden />
        </MessageActionButton>
        <MessageActionButton
          label="Cancel edit"
          variant="secondary"
          size="default"
          tooltip
          disabled={editing.pending}
          className={undefined}
          onClick={cancel}
        >
          Cancel
        </MessageActionButton>
        <ChatSendButton
          type="button"
          label="Send edit"
          aria-label="Send edit"
          disabled={!editing.canSubmit || editing.pending || attachmentPending}
          offReason={
            editing.pending || attachmentPending ? null : sendOffReason
          }
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={submit}
        >
          {attachmentPending ? (
            <AgentSpinningDots
              className={undefined}
              testId="edit-attachment-pending"
              variant={undefined}
            />
          ) : null}
          Send
        </ChatSendButton>
      </div>
    ),
    [
      cancel,
      editing.canSubmit,
      editing.pending,
      handleImageChange,
      openImagePicker,
      attachmentPending,
      sendOffReason,
      submit,
    ],
  );

  return (
    <div ref={containerRef} className="w-full" {...REFUSING_DROP_ZONE_PROPS}>
      <ComposerArea
        pickerStore={pickerStore}
        overlay={null}
        utilityRail={null}
        attachmentsStrip={null}
        editor={editorSlot}
        toolbar={toolbar}
        // An edit in place stays in place: the message it replaces is the
        // context for it.
        expansion={null}
      />
    </div>
  );
}

type MessageActionIconSize = "icon-sm" | "icon-xs";

function MessageActionBar({
  actions,
  size,
}: {
  actions: ChatMessageUserActions;
  size: MessageActionIconSize;
}): ReactNode {
  if (!actions.enabled && actions.editing === null) return null;

  if (actions.confirmingDelete) {
    return (
      <>
        <MessageActionButton
          label="Confirm delete"
          variant="success-ghost"
          size={size}
          tooltip={false}
          disabled={!actions.enabled}
          className={undefined}
          onClick={actions.onDeleteConfirm}
        >
          <Check className="size-3.5" aria-hidden />
        </MessageActionButton>
        <MessageActionButton
          label="Cancel delete"
          variant="destructive-ghost"
          size={size}
          tooltip={false}
          disabled={!actions.enabled}
          className={undefined}
          onClick={actions.onDeleteCancel}
        >
          <X className="size-3.5" aria-hidden />
        </MessageActionButton>
      </>
    );
  }

  return (
    <>
      {actions.onEdit === null ? null : (
        <MessageActionButton
          label="Edit message"
          variant="ghost"
          size={size}
          tooltip={false}
          disabled={!actions.enabled}
          className={undefined}
          onClick={actions.onEdit}
        >
          <Pencil className="size-3.5" aria-hidden />
        </MessageActionButton>
      )}
      {actions.onDeleteRequest === null ? null : (
        <MessageActionButton
          label="Delete message"
          variant="destructive-ghost"
          size={size}
          tooltip={false}
          disabled={!actions.enabled}
          className={undefined}
          onClick={actions.onDeleteRequest}
        >
          <Trash2 className="size-3.5" aria-hidden />
        </MessageActionButton>
      )}
    </>
  );
}

function MessageActionButton(props: {
  readonly label: string;
  readonly variant:
    | "default"
    | "ghost"
    | "muted"
    | "secondary"
    | "destructive-ghost"
    | "success-ghost";
  readonly size: "default" | MessageActionIconSize;
  readonly tooltip: boolean;
  readonly disabled: boolean;
  readonly className: string | undefined;
  /** It works while the chat's host still asks for access (`HeldPresses`). */
  readonly beforeAccess?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  const button = (
    <Button
      type="button"
      data-before-access={props.beforeAccess === true ? "" : undefined}
      variant={props.variant}
      size={props.size}
      disabled={props.disabled}
      aria-label={props.label}
      className={props.className}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
      onClick={props.onClick}
    >
      {props.children}
    </Button>
  );
  // The pencil/trash glyphs are self-explanatory, so the action chip skips the
  // hover tooltip; text buttons (editor Cancel/Send) keep theirs.
  if (!props.tooltip) return button;
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      {button}
    </TooltipWrapper>
  );
}

/**
 * Rewrite each hash-only `imageAttachment` node to carry inline `b64content`
 * (resolved from the epic's attachments store) so the copied clipboard payload
 * is self-contained. A hash whose bytes are unresolvable (a dangling ref) is
 * left hash-only — the destination composer's paste validation strips it.
 */
async function inlineCopiedImageBytes(
  content: JsonContent,
  resolveBytes: (hash: string) => Promise<Uint8Array | null>,
): Promise<JsonContent> {
  const hashes = hashOnlyImageHashes(content);
  if (hashes.length === 0) return content;
  const base64ByHash = new Map<string, string>();
  await Promise.all(
    hashes.map(async (hash) => {
      const bytes = await resolveBytes(hash);
      if (bytes !== null) base64ByHash.set(hash, bytesToBase64(bytes));
    }),
  );
  return inlineHashOnlyImageBytes(content, base64ByHash);
}

/**
 * Resolves a sent message's image hash to its bytes, for a copy that has to
 * carry them: the message's Copy button, and a selection copied out of the
 * message. Chat-plane read with the reader's own bound: the bytes are not
 * answerable synchronously, so a timeout keeps a missing hash from hanging the
 * clipboard write, and a hash that does not resolve stays hash-only, which
 * downstream paste validation drops.
 */
function useSentImageBytesResolver(): (
  hash: string,
) => Promise<Uint8Array | null> {
  const readChatAttachmentBytes = useChatAttachmentByteReader();
  // The tab's host, read through the context directly rather than
  // `useTabHostId()`: a copy is not a tile-only affordance, and the right
  // answer outside one is "no host to ask", not a thrown render.
  const tabHostId = use(TabHostContext);
  // Chat plane first, draft custody behind it. The chat reader answers for a
  // SENT image; a hash the message carries that a composer is still holding -
  // one copied out of a draft, or re-copied before its send settled - is in
  // neither the chat plane nor the epic doc, and a bare hash pasted elsewhere
  // resolves nowhere. Purely additive: this leg only runs where the chat
  // reader already answered `null`.
  return useCallback(
    async (hash: string): Promise<Uint8Array | null> => {
      const fromChat = await readChatAttachmentBytes(hash);
      if (fromChat !== null) return fromChat;
      return resolveDraftImageBytes(
        hash,
        draftImageByteTargetForHost(tabHostId),
      );
    },
    [readChatAttachmentBytes, tabHostId],
  );
}

/**
 * Copy behavior shared by the hover chip's copy button and the coarse-pointer
 * "…" menu's Copy item, so both entry points write the identical clipboard
 * payload (rich composer content with re-inlined image bytes when the message
 * is structured, plain text otherwise).
 */
function useUserMessageCopy(
  text: string,
  structuredContent: JsonContent | null,
  onCopied: (() => void) | null,
): { readonly copied: boolean; readonly onCopy: () => void } {
  const { copied, copy, copyWith } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: onCopied,
    onError: handleCopyError,
  });
  const resolveAttachmentBytes = useSentImageBytesResolver();
  const onCopy = useCallback(() => {
    if (structuredContent === null) {
      copy(text);
      return;
    }
    // Re-inline each hash-only image node's bytes as `b64content` before writing
    // to the clipboard, so a paste onto the start page (or into another epic's
    // chat) carries real bytes instead of a bare hash that resolves nowhere.
    copyWith(async () => {
      const content = await inlineCopiedImageBytes(
        structuredContent,
        resolveAttachmentBytes,
      );
      const result = await copyComposerContentToClipboard({
        content,
        plainText: text,
      });
      // Plain text names each image but cannot carry it, so a rich-write
      // failure that silently degrades to plain text would drop every image
      // while still resolving "copied". Surface that instead of a clean-looking
      // success.
      if (!result.richContentWritten && containsImageAtoms(content)) {
        reportableErrorToast(
          "Images weren't copied",
          {
            description:
              "The text was copied, but this device couldn't place the images on the clipboard.",
          },
          {
            title: "Images were not copied",
            message: null,
            code: null,
            source: "Message",
          },
        );
      }
    });
  }, [copy, copyWith, resolveAttachmentBytes, structuredContent, text]);

  return { copied, onCopy };
}

/**
 * Copy-to-clipboard button for the user message action chip. Sits alongside
 * edit/delete but stays available even while a turn is streaming (when those
 * two are gated off), so a user can always grab their own prompt text.
 */
function MessageCopyButton({
  text,
  structuredContent,
  size,
}: {
  text: string;
  structuredContent: JsonContent | null;
  size: MessageActionIconSize;
}): ReactNode {
  const { copied, onCopy } = useUserMessageCopy(text, structuredContent, null);

  return (
    <MessageActionButton
      label={copied ? "Copied" : "Copy message"}
      variant="ghost"
      size={size}
      tooltip={false}
      disabled={false}
      beforeAccess
      className={undefined}
      onClick={onCopy}
    >
      {copied ? (
        <Check className="size-3.5" aria-hidden />
      ) : (
        <Copy className="size-3.5" aria-hidden />
      )}
    </MessageActionButton>
  );
}

/**
 * Coarse-pointer replacement for the hover action chip: a single muted "…"
 * trigger straddling the bubble's bottom-right border (the chip's exact spot)
 * opening a menu with Edit / Copy / Delete wired to the same handlers the chip
 * uses. Hidden on fine pointers via `hidden pointer-coarse:flex`, so
 * hover-capable desktops keep today's chip untouched; hover reveals never
 * apply on coarse pointers (Tailwind gates `hover:` behind
 * `@media (hover: hover)`), which is exactly the gap this menu fills.
 *
 * Delete hands off to the existing confirm flow: `onDeleteRequest` sets the
 * chip's `confirmingDelete` state, which force-reveals the inline check/cross
 * confirm on every pointer type - so this trigger unmounts while that confirm
 * occupies the same corner, and no second confirm surface is introduced.
 *
 * Mirrors the chip's gating: Edit/Delete only while `actions` is present and
 * enabled (`canModifyMessages`, not pending), each only on a message that
 * offers it (`onEdit`, `onDeleteRequest`); Copy whenever there is text,
 * including mid-stream when `actions` is null.
 */
function UserMessageTouchMenu({
  confirmingDelete,
  actions,
  copyText,
  structuredContent,
}: {
  readonly confirmingDelete: boolean;
  readonly actions: ChatMessageUserActions | null;
  readonly copyText: string;
  readonly structuredContent: JsonContent | null;
}): ReactNode {
  const { onCopy } = useUserMessageCopy(copyText, structuredContent, null);
  const place = useUserMessageCornerPlace();
  const canModify = actions !== null && actions.enabled;
  const onEdit = canModify ? actions.onEdit : null;
  const onDeleteRequest = canModify ? actions.onDeleteRequest : null;
  const canCopy = copyText.trim().length > 0;
  if (
    confirmingDelete ||
    (onEdit === null && onDeleteRequest === null && !canCopy)
  ) {
    return null;
  }

  return (
    // Tucked onto the bubble's bottom-right corner, straddling the border
    // (`top-full -translate-y-1/2`): the glyph's upper half only ever covers
    // the bubble's bottom padding, so it can't collide with message text on
    // short or multi-line bubbles, and it reads as attached to the bubble
    // edge rather than floating beneath it. The confirming-delete chip takes
    // this same corner region while this trigger is unmounted.
    <div
      className={cn(
        "absolute right-1 z-10 hidden -translate-y-1/2 pointer-coarse:flex",
        place,
      )}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            aria-label="Message actions"
            // Resting bg-muted matches ghost's aria-expanded open surface,
            // so the glyph reads as a button before it is tapped. The
            // invisible ::after slop widens the 24px visual control to the
            // 44px touch-target guideline without painting anything (Button
            // renders no ::after of its own, so nothing merges with it).
            // muted-fill-ok: transcript row renders on bg-background/canvas
            className="relative bg-muted after:absolute after:-inset-2.5 after:content-[''] opacity-70"
          >
            <MoreHorizontal className="size-3.5" aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {onEdit !== null ? (
            <DropdownMenuItem onSelect={onEdit}>
              <Pencil className="size-3.5" />
              Edit
            </DropdownMenuItem>
          ) : null}
          {canCopy ? (
            <DropdownMenuItem onSelect={onCopy}>
              <Copy className="size-3.5" />
              Copy
            </DropdownMenuItem>
          ) : null}
          {onDeleteRequest !== null ? (
            <>
              {onEdit !== null || canCopy ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem
                variant="destructive"
                onSelect={onDeleteRequest}
              >
                <Trash2 className="size-3.5" />
                Delete
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function scrollIntoViewOnlyIfNeeded(element: HTMLElement | null): void {
  if (element === null) return;
  const rect = element.getBoundingClientRect();
  const scrollContainer = nearestScrollContainer(element);
  const containerRect = scrollContainer?.getBoundingClientRect() ?? null;
  const viewportBottom =
    containerRect?.bottom ??
    window.visualViewport?.height ??
    document.documentElement.clientHeight;
  const viewportTop = containerRect?.top ?? 0;
  const padding = 16;
  if (rect.bottom > viewportBottom - padding) {
    scrollByAmount(scrollContainer, rect.bottom - viewportBottom + padding);
    return;
  }
  if (rect.top < viewportTop + padding) {
    scrollByAmount(scrollContainer, rect.top - viewportTop - padding);
  }
}

type ScrollSnapshot = {
  readonly container: HTMLElement | null;
  readonly left: number;
  readonly top: number;
};

function captureScrollSnapshot(element: HTMLElement | null): ScrollSnapshot {
  const scrollContainer =
    element === null ? null : nearestScrollContainer(element);
  if (scrollContainer === null) {
    return { container: null, left: window.scrollX, top: window.scrollY };
  }
  return {
    container: scrollContainer,
    left: scrollContainer.scrollLeft,
    top: scrollContainer.scrollTop,
  };
}

function restoreScrollSnapshot(snapshot: ScrollSnapshot): void {
  if (snapshot.container === null) {
    window.scrollTo(snapshot.left, snapshot.top);
    return;
  }
  const { container } = snapshot;
  moveChatTimelineScroller(container, snapshot.top, () => {
    container.scrollLeft = snapshot.left;
    container.scrollTop = snapshot.top;
  });
}

function nearestScrollContainer(element: HTMLElement): HTMLElement | null {
  let parent = element.parentElement;
  while (parent !== null) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (
      overflowY === "auto" ||
      overflowY === "scroll" ||
      overflowY === "overlay"
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

/**
 * Written as an absolute target rather than a relative `scrollBy`: iOS WebKit
 * applies a relative scroll twice (the synchronous move, then the same delta
 * again on the next scroll event), so the reveal overshot by double on the
 * phone. An absolute `scrollTo` lands once on every engine.
 */
function scrollByAmount(element: HTMLElement | null, top: number): void {
  if (element === null) {
    window.scrollTo({ top: window.scrollY + top, behavior: "auto" });
    return;
  }
  const target = element.scrollTop + top;
  moveChatTimelineScroller(element, target, () => {
    element.scrollTo({ top: target, behavior: "auto" });
  });
}
