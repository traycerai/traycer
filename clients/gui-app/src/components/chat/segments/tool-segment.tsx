import type { AgentMessagePeerOrigin } from "@traycer/protocol/host/agent/message-peer";
import { CourierPersonReactionLines } from "@/components/courier/courier-reaction-marks";
import { useCourierSendReactions } from "@/components/courier/courier-reactions-context";
import { isSendToPerson } from "@traycer/protocol/persistence/chat-transcript/person-message";
import { Globe2, Wrench } from "lucide-react";
import { useCallback, useMemo } from "react";
import type { ReactNode } from "react";
import type {
  AgentMessageDelivery,
  AgentMessageReceipt,
  AgentMessageSend,
  BackgroundTaskOutput,
  ImageGenerationResult,
  ToolCallManagedCommand,
  ToolCallMcpAppStamp,
  ToolCallFeedbackDraftStamp,
  ToolCallSkillChange,
  ToolCallArtifactStamp,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import {
  a2aSendDeliveryView,
  type A2ASendDeliveryView,
} from "./a2a-send-delivery";
import type {
  SegmentEndState,
  AssistantMarkdownImageContext,
  ToolSegment as ToolSegmentData,
} from "@/stores/composer/chat-store";
import { deriveA2ASendCollapsibleKey } from "@/components/chat/chat-collapsible-key";
import { chatFindA2ASendBodyUnitId } from "@/components/chat/chat-find";
import { ChatMessageTimestamp } from "@/components/chat/chat-message-timestamp";
import { SegmentEndStateBadge } from "./segment-end-state-badge";
import { LivePulse } from "@/components/ui/live-pulse";
import { useA2AMessagePeer } from "@/hooks/agent/use-a2a-message-peer";
import {
  resolveToolInputDetail,
  type ToolInputDetail,
} from "@traycer/protocol/host/agent/gui/tool-input-detail";
import { cn } from "@/lib/utils";
import { collapseToSingleLine } from "@/lib/text/format-single-line";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { A2APeerPicture } from "./a2a-peer-picture";
import { A2APeerLink } from "./a2a-peer-link";
import { AgentHeaderLink } from "./agent-header-link";
import { a2aSendRefusalSentence } from "./a2a-send-refusal";
import { AgentMessageBody } from "./agent-message-body";
import { AgentReferenceMarkdown } from "./agent-reference-markdown";
import { ASSISTANT_IMAGE_COMPONENTS } from "./assistant-image-components";
import { AssistantMarkdownImageProvider } from "./assistant-markdown-image";
import { SPOKEN_TEXT_ATTR } from "@/lib/speech/spoken-reply-dom";
import { ReplyExpectedIcon, ReplyExpectedNote } from "./reply-expected";
import { ProposalRequestShell } from "./request-shell";
import { SegmentCard } from "./segment-card";
import { SegmentPanel } from "./segment-panel";
import { SegmentRow } from "./segment-row";
import { ToolInputPanel } from "./tool-input-panel";
import { StreamingActivityFooter } from "./streaming-activity-footer";
import {
  useA2ASendOpen,
  useSetA2ASendOpen,
} from "@/stores/chats/a2a-open-store-context";
import {
  useChatCollapsibleTileInstanceId,
  useChatFindForcedOpen,
  useSetChatFindForcedOpen,
} from "@/stores/chats/chat-find-force-store-context";
import { useToolOpenStore } from "@/stores/chats/tool-open-store";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import { ElapsedTime } from "./segment-elapsed";
import { ImageGenerationCard } from "./image-generation-card";
import { ManagedCommandRestartSegment } from "./managed-command-restart-segment";
import { ManagedCommandStartSegment } from "./managed-command-start-segment";
import { SkillChangeCard } from "./skill-change-card";
import { isTraycerBrowserReplToolName } from "@traycer/protocol/host/agent/gui/browser-tools";
import { McpAppRow } from "./mcp-app-row";
import { dashboardPreviewCall } from "@traycer/protocol/persistence/chat-transcript/dashboard-preview-call";
import { DashboardPreviewCard } from "./dashboard-preview-card";
import { FeedbackDraftCard } from "./feedback-draft-card";
import { ChannelRequest } from "./channel-request";
import { ConnectorProposalLive } from "./connector-proposal-live";
import { DeferredTriggerProposal } from "./deferred-trigger-proposal";
import { TriggerProposalLive } from "./trigger-proposal-live";
import { WebhookCardLive } from "./webhook/webhook-card-live";
import type {
  ConnectorProposalStamp,
  TriggerProposalStamp,
  DeferredTriggerProposalStamp,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import type { WebhookStamp } from "@traycer/protocol/environment/connector-webhooks";
import { ArtifactRow } from "./artifact-row";
import { ToolImageGallery } from "./tool-image-gallery";
import { genericToolRowName } from "./tool-row-display";
import {
  ExternalReplyStatus,
  NotDeliveredBadge,
} from "./external-reply-status";
import type { ExternalReplyStamp } from "@traycer/protocol/persistence/epic/content-blocks";

interface ToolSegmentProps {
  assistantImageContext?: ToolSegmentData["assistantImageContext"];
  sourceMessageId?: string;
  imageCardId?: string;
  id: string;
  toolName: string;
  // The shell a `traycer_run_shell` call created, stamped on the block at
  // completion. Non-null routes this call to the shell start card.
  managedCommand: ToolCallManagedCommand | null;
  // Precomputed on the host (raw input not persisted): the ≤80-char header
  // line and the optional expand body.
  inputSummary: string | null;
  inputDetail: ToolInputDetail | null;
  error: string | null;
  agentMessageSend: AgentMessageSend | null;
  externalReply?: ExternalReplyStamp;
  // Where that send landed in the receiver's transcript, stamped at
  // completion. Non-null lets the receiver link jump to the exact row.
  agentMessageReceipt: AgentMessageReceipt | null;
  // Where a cross-host send stands. Non-null adds the offline note or turns
  // the card to not-delivered for the receiving host (`a2aSendDeliveryView`).
  agentMessageDelivery: AgentMessageDelivery | null;
  // The block's own status, the only one that tells a completed call from one
  // that failed with no error text. A dashboard preview is drawn by it alone.
  status?: ToolSegmentData["status"];
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-call (else null): drives a neutral
  // "stopped"/"superseded" badge instead of a spinner.
  endState: SegmentEndState;
  // True when `status === "errored"` was an explicit stop (deadline-killed
  // Monitor, user-stopped command) rather than a genuine failure. Authoritative
  // signal from the host; `isStoppedToolError` below still sniffs the legacy
  // `"stopped: ..."` error-string convention as a fallback for blocks persisted
  // before this field existed.
  stopped: boolean;
  // Latest harness progress line for an in-flight call (null when none).
  progress: string | null;
  backgroundOutput: BackgroundTaskOutput | null;
  backgroundTask: boolean | null;
  // Wall-clock start (epoch ms) driving the elapsed heartbeat while streaming.
  startedAt: number;
  durationMs: number | null;
  imageResults: ReadonlyArray<ImageGenerationResult>;
  artifact: ToolCallArtifactStamp | null;
  // The MCP App the call rendered (null otherwise). Routes the call to the
  // app row.
  mcpApp: ToolCallMcpAppStamp | null;
  // The feedback the call drafted (null otherwise). Routes the call to the
  // draft's card.
  feedbackDraft: ToolCallFeedbackDraftStamp | null;
  // A connector the host proposed on this call. Routes the call to that card.
  // Absent for every other call and from an older host.
  connectorProposal?: ConnectorProposalStamp;
  triggerProposal?: TriggerProposalStamp;
  deferredTriggerProposal?: DeferredTriggerProposalStamp;
  // One of the bot's webhooks, as its card. Absent for every other call.
  webhook?: WebhookStamp;
  // The skill change of a block the host wrote for one (null otherwise).
  // Routes the block to the skill card.
  skillChange: ToolCallSkillChange | null;
  // The next steps a message to the person offers, drawn under its text in
  // the Detailed view. Absent for every other call.
  personNextSteps?: ReactNode;
  variant: "card" | "row";
  headerFindUnitId: string | null;
}

interface ToolBadgeProps {
  readonly state: ToolBadgeState;
  readonly endState: SegmentEndState;
}

interface GenericToolHeaderProps {
  readonly toolName: string;
  readonly summary: string | null;
  readonly progress: string | null;
  readonly badgeState: ToolBadgeState;
  readonly endState: SegmentEndState;
  readonly elapsed: ToolHeaderElapsed;
  readonly layout: ToolHeaderLayout;
}

interface ToolSegmentBodyProps {
  readonly expandDetail: ToolInputDetail | null;
  readonly error: string | null;
  readonly hasError: boolean;
  readonly backgroundOutput: BackgroundTaskOutput | null;
  readonly toolName: string;
}

type ToolBadgeState =
  | "background-complete"
  | "end-state"
  | "error"
  | "stopped"
  | "streaming";

type ToolHeaderLayout = "inline" | "stacked";

type ToolHeaderElapsed =
  | { readonly kind: "hidden" }
  | { readonly kind: "live"; readonly startedAt: number }
  | { readonly kind: "static"; readonly durationMs: number };

function sentMessageOrigin(
  receipt: AgentMessageReceipt | null,
): AgentMessagePeerOrigin | null {
  return receipt === null
    ? null
    : { direction: "sent", messageId: receipt.messageId };
}

function ToolBadge({ state, endState }: ToolBadgeProps) {
  if (state === "error") {
    return (
      <span className="shrink-0 rounded border border-destructive/40 bg-destructive/10 px-1 text-overline font-medium uppercase text-destructive">
        error
      </span>
    );
  }
  if (state === "streaming") {
    return (
      <LivePulse
        size="xs"
        tone="active"
        running
        ariaLabel="Tool running"
        className={undefined}
      />
    );
  }
  if (state === "stopped") {
    return <SegmentEndStateBadge endState={null} stopped />;
  }
  if (state === "background-complete") {
    return <ToolStateBadge label="completed" />;
  }
  return <SegmentEndStateBadge endState={endState} stopped={false} />;
}

function ToolStateBadge({ label }: { readonly label: string }) {
  return (
    <span className="shrink-0 rounded border border-border bg-muted px-1 text-overline font-medium uppercase text-muted-foreground">
      {label}
    </span>
  );
}

// Authoritative `stopped` field takes precedence; the legacy `"stopped: ..."`
// error-string prefix is a fallback for blocks persisted before the field
// existed (it parses as `stopped: false` via the schema default).
function isStoppedToolError(stopped: boolean, error: string | null): boolean {
  if (stopped) return true;
  return error !== null && error.toLowerCase().startsWith("stopped:");
}

function toolCardTone(
  hasError: boolean,
  isStreaming: boolean,
): "default" | "destructive" | "primary" {
  if (hasError) return "destructive";
  if (isStreaming) return "primary";
  return "default";
}

function hasBackgroundOutput(output: BackgroundTaskOutput | null): boolean {
  if (output === null) return false;
  if (output.stdout.length > 0) return true;
  if (output.stderr.length > 0) return true;
  return output.truncated;
}

function resolveToolBadgeState(props: {
  readonly hasError: boolean;
  readonly isBackgroundComplete: boolean;
  readonly isStreaming: boolean;
  readonly isStopped: boolean;
}): ToolBadgeState {
  if (props.hasError) return "error";
  if (props.isStreaming) return "streaming";
  if (props.isStopped) return "stopped";
  if (props.isBackgroundComplete) return "background-complete";
  return "end-state";
}

function resolveToolHeaderElapsed(props: {
  readonly durationMs: number | null;
  readonly isStreaming: boolean;
  readonly startedAt: number;
  readonly variant: ToolSegmentProps["variant"];
}): ToolHeaderElapsed {
  // A RUNNING row shows its elapsed inline, like the card always has. It used
  // to be pushed into the streaming footer, which put the number on a second
  // line under the header and read as a separate entry in the group.
  if (props.isStreaming) {
    return { kind: "live", startedAt: props.startedAt };
  }
  // A SETTLED row shows no total - unchanged, not newly dropped: the elapsed
  // only ever appeared while streaming, because it lived in the streaming
  // footer. Note the group header above does NOT make up for it; its summary
  // counts commands and files and carries a duration only for thinking. This is
  // a deliberate density call for a list of finished rows, not a deferral.
  if (props.variant !== "card") return { kind: "hidden" };
  if (props.durationMs !== null) {
    return { kind: "static", durationMs: props.durationMs };
  }
  return { kind: "hidden" };
}

function renderToolStreamingFooter(props: {
  readonly isStreaming: boolean;
  readonly progress: string | null;
  readonly stackedHeader: boolean;
}): ReactNode {
  if (!props.isStreaming || props.stackedHeader) return null;
  // Nothing to say, no second line. The footer carries only the progress line
  // now that the elapsed counter lives in the header, so a tool that reports no
  // progress (every command, and most tools) renders no footer at all.
  const { progress } = props;
  if (progress === null || progress.length === 0) return null;
  return <StreamingActivityFooter progress={progress} />;
}

function renderTriggerProposal(props: ToolSegmentProps) {
  if (props.webhook !== undefined) {
    return (
      <WebhookCardLive
        blockId={props.id}
        stamp={props.webhook}
        startedAt={props.startedAt}
      />
    );
  }
  if (props.deferredTriggerProposal !== undefined) {
    return (
      <DeferredTriggerProposal
        blockId={props.id}
        proposal={props.deferredTriggerProposal}
      />
    );
  }
  if (props.triggerProposal !== undefined) {
    return (
      <TriggerProposalLive
        blockId={props.id}
        proposal={props.triggerProposal}
      />
    );
  }
  return null;
}

function renderConnectorProposal(
  props: ToolSegmentProps,
  {
    catalogueId,
    channel,
    dismissed,
    place,
    purpose,
    repository,
  }: ConnectorProposalStamp,
) {
  if (channel !== undefined) {
    return (
      <ChannelRequest
        blockId={props.id}
        catalogueId={catalogueId}
        channel={channel}
        dismissed={dismissed}
        renderRequest={(request) => (
          <ProposalRequestShell
            blockId={props.id}
            request={request}
            askedAt={props.startedAt}
          />
        )}
      />
    );
  }
  return (
    <ConnectorProposalLive
      blockId={props.id}
      catalogueId={catalogueId}
      purpose={purpose}
      dismissed={dismissed}
      repository={repository}
      place={place}
      environmentResolver={undefined}
      connect={undefined}
      dismiss={undefined}
    />
  );
}

export function ToolSegment(props: ToolSegmentProps) {
  const proposal = renderTriggerProposal(props);
  if (proposal !== null) return proposal;
  if (props.connectorProposal !== undefined) {
    return renderConnectorProposal(props, props.connectorProposal);
  }
  if (props.toolName === "image_generation" && props.variant === "card") {
    return (
      <ImageGenerationCard
        id={props.imageCardId ?? props.id}
        sourceMessageId={props.sourceMessageId}
        inputSummary={props.inputSummary}
        inputDetail={props.inputDetail}
        error={props.error}
        isStreaming={props.isStreaming}
        endState={props.endState}
        stopped={props.stopped}
        imageResults={props.imageResults}
      />
    );
  }
  if (props.agentMessageSend !== null) {
    // A bot's message to the person reads as its own words in the Detailed
    // view: plain text in the flow, with no card around it.
    if (isMessageToPersonText(props.agentMessageSend, props.variant)) {
      return <PersonMessageSegment {...props} send={props.agentMessageSend} />;
    }
    return <A2ASendToolSegment {...props} send={props.agentMessageSend} />;
  }
  if (props.feedbackDraft !== null) {
    return (
      <FeedbackDraftCard
        id={props.id}
        draft={props.feedbackDraft}
        headerFindUnitId={props.headerFindUnitId}
      />
    );
  }
  // `isMcpAppToolCall`, spelled out so the stamp narrows.
  if (props.mcpApp !== null) {
    return (
      <McpAppRow
        id={props.id}
        app={props.mcpApp}
        // What a reader with no app to run sees, and what "Show original tool call"
        // reveals: the ordinary row. Find skips the app row, so this copy carries no find anchor.
        fallback={<GenericToolSegment {...props} headerFindUnitId={null} />}
      />
    );
  }
  if (props.artifact !== null) {
    return (
      <ArtifactRow
        toolCallId={props.id}
        artifact={props.artifact}
        fallback={<GenericToolSegment {...props} headerFindUnitId={null} />}
      />
    );
  }
  // Keyed off the stamp, which only the host's own block for a changed skill
  // carries: the agent's own call of the tool is not drawn at all.
  if (props.skillChange !== null) {
    return (
      <SkillChangeCard
        change={props.skillChange}
        findUnitId={props.headerFindUnitId}
      />
    );
  }
  // A shell is not a tool call that finished - it is an object that outlives
  // the turn - so the call site renders it as one, live status and all. Keyed
  // off the stamped payload rather than the tool name: the name alone would
  // also match a call from a host too old to correlate, which has no shell to
  // point at and belongs in the generic row. A restart is the other kind of
  // stamped call: not the shell's live card but the immutable record of one
  // relaunch, at the place in the transcript where it happened.
  if (props.managedCommand !== null) {
    if (props.managedCommand.event === "restarted") {
      return (
        <ManagedCommandRestartSegment
          id={props.id}
          restart={props.managedCommand}
          variant={props.variant}
          headerFindUnitId={props.headerFindUnitId}
        />
      );
    }
    return (
      <ManagedCommandStartSegment
        id={props.id}
        managedCommand={props.managedCommand}
        command={runShellCommand(props.inputDetail)}
        variant={props.variant}
        headerFindUnitId={props.headerFindUnitId}
      />
    );
  }
  const { status } = props;
  const previewed =
    status === undefined ? null : dashboardPreviewCall({ ...props, status });
  if (previewed !== null) {
    return (
      <DashboardPreviewCard
        call={previewed}
        renderRequest={undefined}
        fallback={<GenericToolSegment {...props} />}
      />
    );
  }
  return <GenericToolSegment {...props} />;
}

/**
 * The command a `traycer_run_shell` call asked for, off the block's own input.
 * `deriveToolInputDetail` short-circuits on the `command` field for this tool,
 * so the detail is always the `command` kind when the input was captured at
 * all - anything else is a block from before that, and has no command to show.
 */
function runShellCommand(detail: ToolInputDetail | null): string | null {
  if (detail === null || detail.kind !== "command") return null;
  return detail.command;
}

function GenericToolSegment(props: ToolSegmentProps) {
  const {
    toolName,
    inputSummary,
    inputDetail,
    error,
    isStreaming,
    endState,
    stopped,
    progress,
    backgroundOutput,
    backgroundTask,
    startedAt,
    durationMs,
    id,
  } = props;
  const { variant } = props;
  const isStopped = isStoppedToolError(stopped, error);
  const hasError = error !== null && error.length > 0 && !isStopped;
  const isBackgroundComplete =
    (backgroundTask || backgroundOutput !== null) &&
    endState === null &&
    !isStreaming &&
    !hasError &&
    !isStopped;
  const badgeState = resolveToolBadgeState({
    hasError,
    isBackgroundComplete,
    isStreaming,
    isStopped,
  });
  const openScope = useChatOpenStoreScope();
  const open = useToolOpenStore((state) =>
    state.openIds.has(scopedChatOpenId(openScope, id)),
  );
  const setToolOpen = useToolOpenStore((state) => state.setOpen);
  const setOpen = (next: boolean): void => setToolOpen(openScope, id, next);
  const summary = inputSummary;
  // The header shows the whole input on one line and its span truncates it at
  // the row's width (see `toolHeaderLine`); `summary` stays the persisted,
  // capped line for everything that compares against it below.
  const headerLine = toolHeaderLine(toolName, inputSummary, inputDetail);
  const stackedHeader = variant === "card" && isStreaming;
  const headerLayout: ToolHeaderLayout = stackedHeader ? "stacked" : "inline";
  const headerElapsed = resolveToolHeaderElapsed({
    durationMs,
    isStreaming,
    startedAt,
    variant,
  });
  const streamingFooter = renderToolStreamingFooter({
    isStreaming,
    progress,
    stackedHeader,
  });
  const imageGallery = genericToolImageGallery(props);

  const header = (
    <GenericToolHeader
      toolName={toolName}
      summary={headerLine}
      progress={progress}
      badgeState={badgeState}
      endState={endState}
      elapsed={headerElapsed}
      layout={headerLayout}
    />
  );

  // Hybrid input rendering: null when the header summary already captures the
  // whole call (segment stays header-only, non-expandable); otherwise a
  // humanized command/fields view - never a raw JSON dump. Operates on the
  // precomputed detail rather than re-deriving from raw input (no longer stored).
  const expandDetail = resolveToolInputDetail(inputDetail, summary);
  const expandable =
    expandDetail !== null || hasError || hasBackgroundOutput(backgroundOutput);

  const body = open ? (
    <ToolSegmentBody
      expandDetail={expandDetail}
      error={isStopped ? null : error}
      hasError={hasError}
      backgroundOutput={backgroundOutput}
      toolName={toolName}
    />
  ) : null;

  if (variant === "row") {
    // The streaming footer is the progress LINE only - the elapsed counter went
    // to the header row. It sits beneath the row via SegmentRow's `footer` slot,
    // visible whether or not the group is expanded, and is absent entirely when
    // the tool reports no progress.
    return (
      <SegmentRow
        headerAction={null}
        open={open}
        onOpenChange={setOpen}
        header={header}
        body={body}
        tone={hasError ? "destructive" : "default"}
        stickyHeader
        expandable={expandable}
        headerFindUnitId={props.headerFindUnitId}
        bodyFindUnitId={null}
        className={undefined}
        footer={renderToolFooter(streamingFooter, imageGallery)}
      />
    );
  }
  return (
    <SegmentCard
      footer={null}
      open={open}
      onOpenChange={setOpen}
      header={header}
      headerAction={null}
      collapsedPreview={imageGallery}
      body={renderToolCardBody(body, imageGallery)}
      tone={toolCardTone(hasError, isStreaming)}
      headerPosition="normal"
      bodyOverflow="hidden"
      expandable={expandable}
      headerFindUnitId={props.headerFindUnitId}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}

function genericToolImageGallery({
  id,
  toolName,
  imageResults,
  sourceMessageId,
}: ToolSegmentProps): ReactNode {
  if (toolName === "image_generation" || imageResults.length === 0) return null;
  return (
    <ToolImageGallery
      id={id}
      sourceMessageId={sourceMessageId}
      imageResults={imageResults}
    />
  );
}

function renderToolFooter(
  streamingFooter: ReactNode,
  imageGallery: ReactNode,
): ReactNode {
  if (streamingFooter === null && imageGallery === null) return null;
  return (
    <div className="flex flex-col gap-2">
      {streamingFooter}
      {imageGallery}
    </div>
  );
}

function renderToolCardBody(
  body: ReactNode,
  imageGallery: ReactNode,
): ReactNode {
  if (imageGallery === null) return body;
  return (
    <div className="flex flex-col gap-2">
      {body}
      {imageGallery}
    </div>
  );
}

function GenericToolHeader(props: GenericToolHeaderProps) {
  const Icon = isTraycerBrowserReplToolName(props.toolName) ? Globe2 : Wrench;
  const label = genericToolRowName(props.toolName);
  const status = (
    <span
      data-find-skip=""
      className="ml-auto flex shrink-0 items-center gap-1.5"
    >
      <ToolHeaderElapsedLabel elapsed={props.elapsed} />
      <ToolBadge state={props.badgeState} endState={props.endState} />
    </span>
  );

  if (props.layout === "stacked") {
    const runningLine = runningToolLine(props.summary, props.progress);
    return (
      <>
        <Icon
          className="mt-[0.2rem] size-3.5 shrink-0 text-muted-foreground/80"
          aria-hidden
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 self-stretch">
          <span className="flex w-full min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate font-mono text-code-sm font-medium text-foreground/85">
              {label}
            </span>
            {status}
          </span>
          <span className="flex w-full min-w-0 items-start gap-1.5 pl-2 text-muted-foreground">
            <span
              aria-hidden
              className="mt-[0.2rem] h-2.5 w-3 shrink-0 rounded-bl-sm border-b border-l border-muted-foreground/35"
            />
            <span className="min-w-0 flex-1 truncate font-mono text-code-sm">
              {runningLine}
            </span>
          </span>
        </span>
      </>
    );
  }

  return (
    <>
      <Icon
        className="size-3.5 shrink-0 text-muted-foreground/80"
        aria-hidden
      />
      <span className="shrink-0 font-mono text-code-sm font-medium text-foreground/85">
        {label}
      </span>
      {props.summary !== null ? (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-code-sm text-muted-foreground">
            {props.summary}
          </span>
        </>
      ) : (
        <span aria-hidden className="flex-1" />
      )}
      {status}
    </>
  );
}

// `data-find-skip`: the counter now sits INSIDE the row's find anchor, and it is
// ephemeral chrome the projection never indexes. Without the skip a find query
// on the digits would paint a highlight inside an anchor that counted no match,
// so paint and count would disagree.
function ToolHeaderElapsedLabel(props: {
  readonly elapsed: ToolHeaderElapsed;
}) {
  if (props.elapsed.kind === "live") {
    return (
      <ElapsedTime
        startedAt={props.elapsed.startedAt}
        durationMs={null}
        isStreaming
      />
    );
  }
  if (props.elapsed.kind === "static") {
    return (
      <ElapsedTime
        startedAt={null}
        durationMs={props.elapsed.durationMs}
        isStreaming={false}
      />
    );
  }
  return null;
}

function runningToolLine(
  summary: string | null,
  progress: string | null,
): string {
  if (progress !== null && progress.trim().length > 0) return progress;
  if (summary !== null && summary.trim().length > 0) {
    return `Running ${summary}`;
  }
  return "Running";
}

function ToolSegmentBody(props: ToolSegmentBodyProps) {
  const isMcpTool = props.toolName.startsWith("mcp__");
  const backgroundStdout = props.backgroundOutput?.stdout ?? "";
  const backgroundStderr = props.backgroundOutput?.stderr ?? "";
  return (
    <div className="flex flex-col gap-2">
      {props.expandDetail !== null ? (
        <ToolInputPanel detail={props.expandDetail} />
      ) : null}
      <BackgroundOutputPanels
        stdout={
          isMcpTool
            ? mcpResultDisplayContent(backgroundStdout)
            : backgroundStdout
        }
        stdoutLabel={isMcpTool ? "Result" : "Output"}
        stderr={backgroundStderr}
        truncated={props.backgroundOutput?.truncated === true}
      />
      {props.hasError ? (
        <SegmentPanel
          label="Error"
          copyValue={props.error}
          tone="destructive"
          bodyChrome="framed"
          className={undefined}
        >
          <pre className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-destructive">
            {props.error}
          </pre>
        </SegmentPanel>
      ) : null}
    </div>
  );
}

// A backgrounded MCP call's captured output is the tool's result payload, not
// shell output. When the tail parses as a JSON object/array, re-indent it so
// the panel shows structure instead of a single wrapped line; anything else
// (plain text, or a tail truncated mid-document) renders verbatim.
function mcpResultDisplayContent(stdout: string): string {
  const trimmed = stdout.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return stdout;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (typeof parsed !== "object" || parsed === null) return stdout;
    return JSON.stringify(parsed, null, 2);
  } catch {
    return stdout;
  }
}

function BackgroundOutputPanels(props: {
  readonly stdout: string;
  readonly stdoutLabel: string;
  readonly stderr: string;
  readonly truncated: boolean;
}) {
  return (
    <>
      {props.stdout.length > 0 ? (
        <SegmentPanel
          label={props.stdoutLabel}
          copyValue={props.stdout}
          tone="default"
          bodyChrome="framed"
          className={undefined}
        >
          <pre className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-foreground/90">
            {props.stdout}
          </pre>
        </SegmentPanel>
      ) : null}
      {props.stderr.length > 0 ? (
        <SegmentPanel
          label="Error output"
          copyValue={props.stderr}
          tone="destructive"
          bodyChrome="framed"
          className={undefined}
        >
          <pre className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-destructive">
            {props.stderr}
          </pre>
        </SegmentPanel>
      ) : null}
      {props.truncated ? (
        <div className="px-1 text-ui-xs text-muted-foreground">
          Output truncated
        </div>
      ) : null}
    </>
  );
}

/**
 * The send's receiver in the card's header, named and linked as the open
 * epic resolves it. A turn read outside an open epic has no epic to resolve
 * the receiver in or open it into: the card names it by its id, with nothing
 * to open.
 */
function A2ASendReceiverLink(props: {
  readonly send: AgentMessageSend;
  readonly receipt: AgentMessageReceipt | null;
  /**
   * Colours the agent glyph an unresolved receiver wears by how the send was
   * delivered. A receiver's mark is never tinted: the header's badge and the
   * card's tone carry the state.
   */
  readonly glyphClassName: string;
}): ReactNode {
  const { send, receipt, glyphClassName } = props;
  if (useMaybeOpenEpicHandle() === null) {
    return (
      <>
        <A2APeerPicture peer={null} glyphClassName={glyphClassName} />
        <AgentHeaderLink
          name={shortAgentName(send.receiverAgentId)}
          onOpen={null}
        />
      </>
    );
  }
  return (
    <EpicA2ASendReceiverLink
      send={send}
      receipt={receipt}
      glyphClassName={glyphClassName}
    />
  );
}

function EpicA2ASendReceiverLink(props: {
  readonly send: AgentMessageSend;
  readonly receipt: AgentMessageReceipt | null;
  readonly glyphClassName: string;
}): ReactNode {
  const { send, receipt } = props;
  /** The chat the receiver resolved to, `null` when it resolved none. */
  const receiver = useA2AMessagePeer(
    receipt?.receiverAgentId ?? send.receiverAgentId,
    sentMessageOrigin(receipt),
  );
  // The receipt is the receiver's own transcript message id, so the link lands
  // on the exact row the message was delivered as. A send without one (a
  // terminal receiver, or a block persisted before the host carried receipts)
  // just opens the tile.
  const landsOnMessage =
    receipt !== null &&
    receiver?.surface === "gui" &&
    receipt.receiverAgentId === receiver.agentId;
  return (
    <>
      <A2APeerPicture peer={receiver} glyphClassName={props.glyphClassName} />
      <A2APeerLink
        peer={receiver}
        name={receiver?.title ?? shortAgentName(send.receiverAgentId)}
        jump={
          landsOnMessage
            ? { kind: "message", messageId: receipt.messageId }
            : null
        }
      />
    </>
  );
}

function shortAgentName(agentId: string): string {
  return `${agentId.slice(0, 8)}...`;
}

function A2ASendToolSegment(
  props: ToolSegmentProps & { readonly send: AgentMessageSend },
) {
  const { id, error, isStreaming, endState, send, variant } = props;
  const receipt = props.agentMessageReceipt;
  const bodyFindUnitId = chatFindA2ASendBodyUnitId(id);
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  const collapsibleKey = useMemo(
    () => deriveA2ASendCollapsibleKey(tileInstanceId, id),
    [id, tileInstanceId],
  );
  const userOpen = useA2ASendOpen(id);
  const findForcedOpen = useChatFindForcedOpen(collapsibleKey);
  const open = userOpen || findForcedOpen;
  const setOpen = useSetA2ASendOpen();
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const handleOpenChange = useCallback(
    (next: boolean) => {
      setOpen(id, next);
      if (!next) setFindForcedOpen(collapsibleKey, false);
    },
    [collapsibleKey, id, setFindForcedOpen, setOpen],
  );
  const hasError = error !== null && error.length > 0;
  // A same-principal refusal is not a fault: it is the host's sentence, already
  // chosen by whether the person may open the target, and it shows as written
  // instead of as a raw error dump.
  const refusal = a2aSendRefusalSentence(error);
  const showsFault = hasError && refusal === null;
  // A refusal gets the ordinary end-state badge, not the error one: the send
  // was answered with a sentence, not broken.
  const badgeState = resolveToolBadgeState({
    hasError: showsFault,
    isBackgroundComplete: false,
    isStreaming,
    isStopped: false,
  });
  const refusalLine =
    refusal === null ? null : <A2ASendRefusalLine sentence={refusal} />;
  const delivery = useA2ASendDeliveryPresentation(
    props.agentMessageDelivery,
    refusal !== null,
    showsFault,
  );
  const destructive = sendSegmentIsDestructive(
    showsFault,
    delivery.undelivered,
    props.externalReply,
  );
  const awaitsReply = sendAwaitsReply(send, refusal !== null, destructive);

  // The header is one row and the receiver name is the only element allowed
  // to shrink, so every fixed-width neighbour costs name characters on a
  // phone card or a narrow desktop tile. "Sent message" is spoken, not
  // painted: "to" already says it. The reply-expected marker is an icon for
  // the same reason (see `ReplyExpectedIcon`). A bot's message to the person
  // is not addressed to an agent, so it names no receiver.
  const header = (
    <>
      <span className="sr-only">
        {externalReplySrLabel(props.externalReply, delivery.srLabel)}
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-ui-sm">
        {isSendToPerson(send) ? (
          <span className="min-w-0 truncate">Message to you</span>
        ) : (
          <>
            <span className="shrink-0 text-muted-foreground">to</span>
            <A2ASendReceiverLink
              send={send}
              receipt={receipt}
              glyphClassName={delivery.iconClassName}
            />
          </>
        )}
        {awaitsReply ? <ReplyExpectedIcon /> : null}
      </span>
      {externalReplyBadge(props.externalReply, delivery.badge, showsFault)}
      <ToolBadge state={badgeState} endState={endState} />
      <ChatMessageTimestamp
        timestamp={props.startedAt}
        separated={false}
        instanceId={id}
      />
    </>
  );

  const messagePreview = (
    <AgentMessagePreview message={send.message} tone="primary" />
  );
  // The card hides its preview while open, so the refusal rides both: it is
  // read without opening the card, and stays once it is opened. The row has
  // no preview; its footer shows the refusal open or closed.
  const preview =
    refusalLine === null ? (
      <>
        {delivery.note}
        {messagePreview}
      </>
    ) : (
      <div className="flex flex-col gap-1.5">
        {delivery.note}
        {refusalLine}
        {messagePreview}
      </div>
    );
  const body = open ? (
    <div className="flex flex-col gap-2">
      {delivery.note}
      {variant === "row" ? null : refusalLine}
      {awaitsReply ? <ReplyExpectedNote /> : null}
      <AgentMessageBody
        value={send.message}
        bodyFindUnitId={bodyFindUnitId}
        isStreaming={isStreaming}
      />
      {showsFault ? (
        <SegmentPanel
          label="Error"
          copyValue={error}
          tone="destructive"
          bodyChrome="framed"
          className={undefined}
        >
          <pre className="m-0 px-3 py-2 font-mono text-code-sm whitespace-pre-wrap text-destructive">
            {error}
          </pre>
        </SegmentPanel>
      ) : null}
    </div>
  ) : null;

  if (variant === "row") {
    return (
      <SegmentRow
        headerAction={null}
        open={open}
        onOpenChange={handleOpenChange}
        header={header}
        body={body}
        tone={destructive ? "destructive" : "default"}
        stickyHeader
        expandable
        headerFindUnitId={null}
        bodyFindUnitId={null}
        className={undefined}
        footer={refusalLine}
      />
    );
  }
  return (
    <SegmentCard
      footer={null}
      open={open}
      onOpenChange={handleOpenChange}
      header={header}
      headerAction={null}
      collapsedPreview={preview}
      body={body}
      tone={destructive ? "destructive" : "primary"}
      headerPosition="normal"
      bodyOverflow="hidden"
      expandable
      headerFindUnitId={null}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}

/** A message to the person outside an activity group's rows. */
function isMessageToPersonText(
  send: AgentMessageSend,
  variant: ToolSegmentProps["variant"],
): boolean {
  return isSendToPerson(send) && variant !== "row";
}

/**
 * A bot's message to the person in the Detailed view: what the send card
 * knew about its state, drawn as plain text (`PersonMessageText`) instead.
 */
function PersonMessageSegment(
  props: ToolSegmentProps & { readonly send: AgentMessageSend },
): ReactNode {
  const { id, error, isStreaming, endState, send } = props;
  const hasError = error !== null && error.length > 0;
  const refusal = a2aSendRefusalSentence(error);
  const showsFault = hasError && refusal === null;
  const badgeState = resolveToolBadgeState({
    hasError: showsFault,
    isBackgroundComplete: false,
    isStreaming,
    isStopped: false,
  });
  const delivery = useA2ASendDeliveryPresentation(
    props.agentMessageDelivery,
    refusal !== null,
    showsFault,
  );
  const destructive = sendSegmentIsDestructive(
    showsFault,
    delivery.undelivered,
    props.externalReply,
  );
  const settled = badgeState === "end-state" && endState === null;
  const reactions = useCourierSendReactions(
    props.sourceMessageId === undefined
      ? id
      : { blockId: id, sourceMessageId: props.sourceMessageId },
  );
  return (
    <PersonMessageText
      imageContext={props.assistantImageContext ?? null}
      message={send.message}
      bodyFindUnitId={chatFindA2ASendBodyUnitId(id)}
      isStreaming={isStreaming}
      awaitsReply={sendAwaitsReply(send, refusal !== null, destructive)}
      srLabel={externalReplySrLabel(props.externalReply, delivery.srLabel)}
      status={
        settled ? null : <ToolBadge state={badgeState} endState={endState} />
      }
      deliveryBadge={externalReplyBadge(
        props.externalReply,
        delivery.badge,
        showsFault,
      )}
      deliveryNote={delivery.note}
      refusalLine={
        refusal === null ? null : <A2ASendRefusalLine sentence={refusal} />
      }
      fault={showsFault ? error : null}
      nextSteps={props.personNextSteps ?? null}
      reactions={
        <CourierPersonReactionLines
          own={reactions.own}
          others={reactions.others}
        />
      }
    />
  );
}

function isRefusedExternalReply(
  stamp: ExternalReplyStamp | undefined,
): boolean {
  return stamp !== undefined && stamp.status === "refused";
}

function sendSegmentIsDestructive(
  showsFault: boolean,
  undelivered: boolean,
  stamp: ExternalReplyStamp | undefined,
): boolean {
  return showsFault || undelivered || isRefusedExternalReply(stamp);
}

/** A send that didn't go through promises no reply, whatever it asked for. */
function sendAwaitsReply(
  send: AgentMessageSend,
  refused: boolean,
  destructive: boolean,
): boolean {
  return send.expectReply && !refused && !destructive;
}

function externalReplySrLabel(
  stamp: ExternalReplyStamp | undefined,
  deliveryLabel: string,
): string {
  return isRefusedExternalReply(stamp) ? "Undelivered message" : deliveryLabel;
}

function externalReplyBadge(
  stamp: ExternalReplyStamp | undefined,
  existing: ReactNode,
  showsFault: boolean,
): ReactNode {
  if (stamp === undefined || showsFault) return existing;
  if (stamp.status !== "refused") return null;
  return <ExternalReplyStatus status={stamp.status} />;
}

/**
 * A bot's message to the person, drawn as the assistant's own text is: the
 * message in the same prose, quotable and read aloud with the turn, with no
 * border, header or chevron. Below it, only when there is something to say,
 * the small lines the card carried: still sending, failed or not delivered,
 * refused, the error, and that a reply is expected.
 */
function PersonMessageText(props: {
  readonly imageContext: AssistantMarkdownImageContext | null;
  readonly message: string;
  readonly bodyFindUnitId: string;
  readonly isStreaming: boolean;
  readonly awaitsReply: boolean;
  /** What the card told a screen reader: that this text was sent, and how it fared. */
  readonly srLabel: string;
  readonly status: ReactNode;
  readonly deliveryBadge: ReactNode;
  readonly deliveryNote: ReactNode;
  readonly refusalLine: ReactNode;
  readonly fault: string | null;
  /** The next steps the message offers the person, right under its text. */
  readonly nextSteps: ReactNode;
  /** The people's reactions to the message, one plain line each. */
  readonly reactions: ReactNode;
}): ReactNode {
  const statusLine =
    props.status === null && props.deliveryBadge === null ? null : (
      <div className="flex items-center gap-1.5">
        {props.deliveryBadge}
        {props.status}
      </div>
    );
  return (
    <div data-testid="person-message-text" className="flex flex-col gap-1">
      <span className="sr-only">{props.srLabel}</span>
      <div
        data-chat-find-unit={props.bodyFindUnitId}
        {...{ [SPOKEN_TEXT_ATTR]: "" }}
        className="text-ui leading-7 text-foreground"
      >
        <AssistantMarkdownImageProvider context={props.imageContext}>
          <AgentReferenceMarkdown
            isStreaming={props.isStreaming}
            markdown={props.message}
            proseSize="normal"
            quotable
            imageRendering={
              props.imageContext === null ? "standard" : "assistant"
            }
            components={
              props.imageContext === null ? null : ASSISTANT_IMAGE_COMPONENTS
            }
          />
        </AssistantMarkdownImageProvider>
      </div>
      {props.nextSteps}
      {statusLine}
      {props.deliveryNote}
      {props.refusalLine}
      {props.fault === null ? null : (
        <p
          data-testid="person-message-error"
          className="m-0 text-ui-xs leading-5 whitespace-pre-wrap text-destructive"
        >
          {props.fault}
        </p>
      )}
      {props.awaitsReply ? <ReplyExpectedNote /> : null}
      {props.reactions}
    </div>
  );
}

/** What the sent card shows for a send's delivery state, ready to render. */
interface A2ASendDeliveryPresentation {
  readonly undelivered: boolean;
  readonly iconClassName: string;
  readonly srLabel: string;
  readonly badge: ReactNode;
  readonly note: ReactNode;
}

function useA2ASendDeliveryPresentation(
  delivery: AgentMessageDelivery | null,
  refused: boolean,
  showsFault: boolean,
): A2ASendDeliveryPresentation {
  const hostEntry = useHostDirectoryEntry(delivery?.targetHostId ?? null);
  const view =
    delivery === null
      ? null
      : a2aSendDeliveryView(delivery, hostEntry?.label ?? null);
  if (view === null) {
    return {
      undelivered: false,
      iconClassName: showsFault ? "text-destructive" : "text-primary",
      srLabel: sendSrLabel("Sent message", refused, showsFault),
      badge: null,
      note: null,
    };
  }
  const undelivered = view.tone === "undelivered";
  return {
    undelivered,
    iconClassName: deliveryIconClassName(view, showsFault),
    srLabel: undelivered
      ? view.srLabel
      : sendSrLabel(view.srLabel, refused, showsFault),
    // A fault already carries the error badge; a second tag would only repeat
    // it. A refusal is not a fault (see `a2aSendRefusalSentence`).
    badge:
      view.badge === null || showsFault ? null : (
        <A2ADeliveryBadge label={view.badge} />
      ),
    note: <A2ADeliveryNote view={view} />,
  };
}

/**
 * The spoken label of a send no delivery failure is recorded for. A fault can
 * follow a message that arrived, so its label says only that the send failed.
 */
function sendSrLabel(
  sentLabel: string,
  refused: boolean,
  showsFault: boolean,
): string {
  if (showsFault) return "Failed message";
  return refused ? "Undelivered message" : sentLabel;
}

function deliveryIconClassName(
  view: A2ASendDeliveryView,
  showsFault: boolean,
): string {
  if (showsFault || view.tone === "undelivered") return "text-destructive";
  return "text-primary";
}

// The one tag a send carries is "not delivered".
function A2ADeliveryBadge(props: { readonly label: string }) {
  return <NotDeliveredBadge label={props.label} />;
}

// `data-find-skip`: the note names the receiving device from the host
// directory at paint time, which the find projection (a pure read of the
// segment) cannot reproduce. Indexed without it, a query would count matches
// the row cannot highlight; painted inside the row's anchor unindexed, a
// query on its words would highlight text that counted no match. So find
// reaches the message, as it always did, and not this status line.
function A2ADeliveryNote(props: { readonly view: A2ASendDeliveryView }) {
  return (
    <p
      data-find-skip
      className={cn(
        "m-0 text-ui-xs leading-5",
        props.view.tone === "undelivered"
          ? "text-destructive"
          : "text-muted-foreground",
      )}
    >
      {props.view.note}
    </p>
  );
}

/** A refused send's sentence, verbatim: what happened, and what to do. */
function A2ASendRefusalLine(props: { readonly sentence: string }) {
  return (
    <p
      className="m-0 text-ui-sm text-muted-foreground"
      data-testid="a2a-send-refusal"
    >
      {props.sentence}
    </p>
  );
}

function AgentMessagePreview(props: {
  readonly message: string;
  readonly tone: "default" | "primary";
}) {
  const { message, tone } = props;
  // Uncapped: `line-clamp-2` below cuts it at two lines of the row's width.
  const preview = collapseToSingleLine(message);
  if (preview.length === 0) return null;
  return (
    <p
      className={cn(
        "m-0 line-clamp-2 text-ui-sm leading-6",
        tone === "primary" ? "text-foreground/85" : "text-muted-foreground",
      )}
    >
      {preview}
    </p>
  );
}
