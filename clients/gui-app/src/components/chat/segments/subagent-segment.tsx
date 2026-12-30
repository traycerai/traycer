import {
  ChevronDown,
  MessagesSquare,
  Workflow as WorkflowIcon,
} from "lucide-react";
import { useCallback, useContext, useMemo, type ReactNode } from "react";
import { ChatStickyOffsetContext } from "@/components/chat/chat-sticky-offset-context";
import { useMeasuredElementHeight } from "@/hooks/ui/use-measured-element-height";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { StartTruncatedText } from "@/components/ui/start-truncated-text";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LivePulse } from "@/components/ui/live-pulse";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { formatClockDuration } from "@/lib/format-duration";
import { cn } from "@/lib/utils";
import {
  scopedChatOpenId,
  useChatOpenStoreScope,
} from "@/stores/chats/open-store-scope";
import {
  useSubagentOpenStore,
  useSubagentOpenPreference,
} from "@/stores/chats/subagent-open-store";
import {
  deriveSubagentCollapsibleKey,
  type ChatCollapsibleKey,
} from "@/components/chat/chat-collapsible-key";
import {
  chatFindSubagentBodyUnitId,
  chatFindSubagentHeaderUnitId,
  chatFindSubagentResultUnitId,
} from "@/components/chat/chat-find";
import {
  useChatCollapsibleTileInstanceId,
  useChatFindForcedOpen,
  useSetChatFindForcedOpen,
} from "@/stores/chats/chat-find-force-store-context";
import type {
  ImageGenerationResult,
  WorkflowActivityEntry,
  WorkflowMeta,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { toolHeaderLine } from "@traycer/protocol/host/agent/gui/tool-input-summary";
import { connectorCatalogueName } from "./connector-proposal-policy";
import { proposedRepositoryTitle } from "./proposal-card-text";
import { ToolImageGallery } from "./tool-image-gallery";
import { firstLineOf, genericToolRowName } from "./tool-row-display";
import {
  cleanSubagentNotificationText,
  subagentHasChildText,
  subagentProgressItems,
  type ProgressUpdateItem,
} from "./subagent-display";
import { AgentReferenceMarkdown } from "./agent-reference-markdown";
import { SubagentAvatar } from "./subagent-avatar";
import { SubagentConversation } from "./subagent-conversation";
import { useOpenSubagentAsChat } from "./subagent-open-as-chat";
import { ElapsedTime } from "./segment-elapsed";
import { SegmentCard, SegmentCardHeaderActionCell } from "./segment-card";
import { SegmentPanel } from "./segment-panel";
import { SegmentRow } from "./segment-row";
import { SegmentEndStateBadge } from "./segment-end-state-badge";
import type {
  SegmentEndState,
  SubagentChildSegment,
} from "@/stores/composer/chat-store";

interface SubagentSegmentProps {
  /** Display identity for collapsible and find state, including promotion. */
  id: string;
  /** Durable expansion preference, shared only at tab close and reopen. */
  savedId?: string;
  /** Original transcript block identity for navigation and focus return. */
  cardId: string;
  sourceMessageId?: string;
  toolImageResults: ReadonlyArray<ImageGenerationResult>;
  name: string | null;
  agentType: string | null;
  task: string | null;
  progressUpdates: ReadonlyArray<string>;
  result: string | null;
  isStreaming: boolean;
  // Terminal outcome when the turn ended mid-run (else null): drives a neutral
  // "stopped"/"superseded" badge instead of a spinner.
  endState: SegmentEndState;
  // True when `status === "errored"` was an explicit stop rather than a
  // genuine failure - mirrors ToolSegment.stopped. Drives the same neutral
  // "stopped" badge in place of any destructive error treatment.
  stopped: boolean;
  // Immutable spawn time for the live elapsed heartbeat (null when unknown).
  startedAt: number | null;
  // Total run duration once finished; null while streaming / when unknown.
  durationMs: number | null;
  // Rich fleet data when this card is a workflow run's dual-written card
  // - null for an ordinary agent. Drives the dedicated workflow
  // rendering (header live line, Intent, Activity timeline, Result totals)
  // instead of the plain agent layout.
  workflowMeta: WorkflowMeta | null;
  // This agent's own conversation (prose, reasoning, tool calls, file changes,
  // commands, notices, errors AND further nested agents), keyed by
  // `parentId`, in block order. All of it renders as one ordered list through
  // `SubagentConversation` - recursion is bounded only by actual spawn depth.
  nested: ReadonlyArray<SubagentChildSegment>;
  variant: "card" | "row" | "promoted";
}

type CompactSubagentSegmentProps = Omit<
  SubagentSegmentProps,
  "variant" | "workflowMeta"
> & {
  variant: "card" | "row";
};

export function SubagentSegment(props: SubagentSegmentProps) {
  useSubagentOpenPreference(props.id, props.savedId);
  // Both child variants take the same props minus `variant`; spread the rest so
  // a new card field only needs adding to the interface, not to two hand-kept
  // forwarding lists.
  const { variant, workflowMeta, ...rest } = props;
  if (workflowMeta !== null) {
    return (
      <WorkflowCardSegment
        {...rest}
        workflowMeta={workflowMeta}
        variant={variant === "row" ? "row" : "card"}
      />
    );
  }
  if (variant === "promoted") {
    return <PromotedSubagentSegment {...rest} />;
  }
  return <CompactSubagentSegment {...rest} variant={variant} />;
}

function CompactSubagentSegment(props: CompactSubagentSegmentProps) {
  const {
    id,
    cardId,
    toolImageResults,
    name,
    agentType,
    task,
    progressUpdates,
    result,
    isStreaming,
    endState,
    stopped,
    startedAt,
    durationMs,
    nested,
    variant,
  } = props;
  const collapsibleKey = useSubagentCollapsibleKey(id);
  const headerFindUnitId = chatFindSubagentHeaderUnitId(id);
  const bodyFindUnitId = chatFindSubagentBodyUnitId(id);
  const openScope = useChatOpenStoreScope();
  const userOpen = useSubagentOpenStore((s) =>
    s.openIds.has(scopedChatOpenId(openScope, id)),
  );
  const findForcedOpen = useChatFindForcedOpen(collapsibleKey);
  const open = userOpen || findForcedOpen;
  const setOpen = useSubagentOpenStore((s) => s.setOpen);
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const handleOpenChange = useCallback(
    (newOpen: boolean) => {
      setOpen(openScope, id, newOpen);
      if (!newOpen) setFindForcedOpen(collapsibleKey, false);
    },
    [collapsibleKey, id, openScope, setFindForcedOpen, setOpen],
  );
  const displayProgressUpdates = useSubagentProgressItems(
    progressUpdates,
    nested,
  );
  const headerAction = useOpenAsChatHeaderAction(
    cardId,
    variant === "row" ? "bare" : "cell",
  );
  const imageGallery =
    toolImageResults.length === 0 ? null : (
      <ToolImageGallery
        id={cardId}
        sourceMessageId={props.sourceMessageId}
        imageResults={toolImageResults}
      />
    );

  const displayTask = cleanSubagentNotificationText(task);
  const displayName = cleanSubagentNotificationText(name) ?? "Subagent";
  const displayAgentType = cleanSubagentNotificationText(agentType);
  // Never the task: Task + full progress live in the expanded body.
  const summary = subagentCardLine(
    result,
    displayProgressUpdates,
    nested,
    isStreaming,
  );

  const header = (
    <>
      <SubagentAvatar
        seed={id}
        active={isStreaming}
        size={16}
        className={null}
      />
      <span className="shrink-0 font-mono text-code-sm font-medium text-foreground/85">
        {displayName}
      </span>
      {displayAgentType !== null ? (
        <Badge variant="secondary" className="shrink-0 capitalize">
          {displayAgentType}
        </Badge>
      ) : null}
      {summary !== null ? (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <SubagentLineText
            line={summary}
            className="min-w-0 flex-1 text-ui-sm text-muted-foreground"
          />
        </>
      ) : (
        <span aria-hidden className="flex-1" />
      )}
      <span data-find-skip className="contents">
        <ElapsedTime
          startedAt={startedAt}
          durationMs={durationMs}
          isStreaming={isStreaming}
        />
        <SegmentEndStateBadge endState={endState} stopped={stopped} />
      </span>
    </>
  );

  // The body's own find unit covers only Task + Progress. The conversation's
  // entries carry their own units and the Result its own, so no unit's root
  // holds another unit's text - a unit is painted by walking its root, and a
  // nested unit would shift every occurrence after it.
  const body = (
    <div className="flex flex-col gap-2 text-ui-sm">
      <div
        data-chat-find-unit={bodyFindUnitId}
        className="flex flex-col gap-2 empty:hidden"
      >
        {displayTask !== null ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Task
            </span>
            <p className="m-0 whitespace-pre-wrap text-foreground/85">
              {displayTask}
            </p>
          </div>
        ) : null}
        {displayProgressUpdates.length > 0 ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Progress
            </span>
            <ul className="m-0 flex list-none flex-col gap-1 pl-0">
              {displayProgressUpdates.map((update) => (
                <li
                  key={update.key}
                  className="relative pl-4 text-foreground/80 before:absolute before:left-1 before:top-[0.55em] before:size-1 before:rounded-full before:bg-muted-foreground/60"
                >
                  {update.text}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
      <SubagentConversation entries={nested} isStreaming={isStreaming} />
      <SubagentResultSection
        renderId={id}
        result={result}
        isStreaming={isStreaming}
        nested={nested}
      />
    </div>
  );

  if (variant === "row") {
    return (
      <SegmentRow
        headerAction={headerAction}
        open={open}
        onOpenChange={handleOpenChange}
        header={header}
        body={body}
        tone="default"
        stickyHeader
        expandable
        headerFindUnitId={headerFindUnitId}
        bodyFindUnitId={null}
        className={undefined}
        footer={imageGallery}
      />
    );
  }
  return (
    <SegmentCard
      footer={null}
      open={open}
      onOpenChange={handleOpenChange}
      header={header}
      headerAction={headerAction}
      collapsedPreview={imageGallery}
      body={
        imageGallery === null ? (
          body
        ) : (
          <div className="flex flex-col gap-2">
            {body}
            {imageGallery}
          </div>
        )
      }
      tone="default"
      headerPosition="normal"
      bodyOverflow="clip"
      expandable
      headerFindUnitId={headerFindUnitId}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}

function PromotedSubagentSegment(
  props: Omit<SubagentSegmentProps, "variant" | "workflowMeta">,
) {
  const {
    id,
    cardId,
    toolImageResults,
    name,
    agentType,
    task,
    progressUpdates,
    result,
    isStreaming,
    endState,
    stopped,
    startedAt,
    durationMs,
    nested,
  } = props;
  const stickyOffset = useContext(ChatStickyOffsetContext);
  const { setElement: setHeaderElement, height: headerHeight } =
    useMeasuredElementHeight(false);
  const collapsibleKey = useSubagentCollapsibleKey(id);
  const headerFindUnitId = chatFindSubagentHeaderUnitId(id);
  const bodyFindUnitId = chatFindSubagentBodyUnitId(id);
  const openScope = useChatOpenStoreScope();
  const userOpen = useSubagentOpenStore((s) =>
    s.openIds.has(scopedChatOpenId(openScope, id)),
  );
  const findForcedOpen = useChatFindForcedOpen(collapsibleKey);
  const open = userOpen || findForcedOpen;
  const setOpen = useSubagentOpenStore((s) => s.setOpen);
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const updateOpen = useCallback(
    (newOpen: boolean) => {
      setOpen(openScope, id, newOpen);
      if (!newOpen) setFindForcedOpen(collapsibleKey, false);
    },
    [collapsibleKey, id, openScope, setFindForcedOpen, setOpen],
  );
  const displayName = cleanSubagentNotificationText(name) ?? "Subagent";
  const displayAgentType = cleanSubagentNotificationText(agentType);
  const displayTask = cleanSubagentNotificationText(task);
  const dedupedProgress = useSubagentProgressItems(progressUpdates, nested);
  const headerAction = useOpenAsChatHeaderAction(cardId, "cell");
  const imageGallery =
    toolImageResults.length === 0 ? null : (
      <ToolImageGallery
        id={cardId}
        sourceMessageId={props.sourceMessageId}
        imageResults={toolImageResults}
      />
    );
  // Shown only while the subagent runs. Finished cards omit it because the
  // final result is visible in the expanded body and duplicates the title.
  const headerSummary = isStreaming
    ? subagentCardLine(result, dedupedProgress, nested, isStreaming)
    : null;

  return (
    <Collapsible
      open={open}
      onOpenChange={updateOpen}
      className={cn(
        open ? "overflow-visible" : "overflow-hidden",
        isStreaming ? "border-primary/35 bg-primary/5" : "border-border/45",
      )}
      variant="card"
    >
      {/* The sticky treatment lives on this row, not the trigger: the action
          beside the trigger has to pin with it, and a sticky element travels
          only within its containing block - which is this row for the
          trigger, and the card for the row. */}
      <div
        ref={open ? setHeaderElement : undefined}
        data-legend-list-anchor-skip={open ? "" : undefined}
        style={open ? { top: stickyOffset } : undefined}
        className={cn(
          "flex w-full items-stretch",
          open
            ? "sticky z-20 rounded-t-md border-b border-border/35 bg-background shadow-sm"
            : null,
        )}
      >
        <PromotedSubagentTrigger
          id={id}
          headerFindUnitId={headerFindUnitId}
          displayName={displayName}
          displayAgentType={displayAgentType}
          headerSummary={headerSummary}
          isStreaming={isStreaming}
          endState={endState}
          stopped={stopped}
          startedAt={startedAt}
          durationMs={durationMs}
          open={open}
        />
        {headerAction}
      </div>
      <CollapsibleContent className="isolate overflow-clip">
        <ChatStickyOffsetContext
          value={stickyOffset + (open ? headerHeight : 0)}
        >
          <div
            className={cn(
              "px-3 py-2.5",
              open ? null : "border-t border-border/35",
            )}
          >
            <SubagentDetails
              renderId={id}
              bodyFindUnitId={bodyFindUnitId}
              displayTask={displayTask}
              progressUpdates={dedupedProgress}
              result={result}
              isStreaming={isStreaming}
              nested={nested}
            />
          </div>
        </ChatStickyOffsetContext>
      </CollapsibleContent>
      {imageGallery === null ? null : (
        <div className="px-3 py-2.5">{imageGallery}</div>
      )}
    </Collapsible>
  );
}

interface PromotedSubagentTriggerProps {
  readonly id: string;
  readonly headerFindUnitId: string;
  readonly displayName: string;
  readonly displayAgentType: string | null;
  readonly headerSummary: SubagentCardLine | null;
  readonly isStreaming: boolean;
  readonly endState: SegmentEndState;
  readonly stopped: boolean;
  readonly startedAt: number | null;
  readonly durationMs: number | null;
  readonly open: boolean;
}

function useSubagentCollapsibleKey(renderId: string): ChatCollapsibleKey {
  const tileInstanceId = useChatCollapsibleTileInstanceId();
  return useMemo(
    () => deriveSubagentCollapsibleKey(tileInstanceId, renderId),
    [renderId, tileInstanceId],
  );
}

function PromotedSubagentTrigger(props: PromotedSubagentTriggerProps) {
  const {
    displayAgentType,
    displayName,
    durationMs,
    endState,
    headerFindUnitId,
    headerSummary,
    id,
    isStreaming,
    open,
    startedAt,
    stopped,
  } = props;
  const showHeaderSummary = headerSummary !== null;
  return (
    <CollapsibleTrigger
      aria-label="Subagent"
      data-find-include="true"
      data-chat-find-unit={headerFindUnitId}
      className={cn(
        "group/subagent flex min-w-0 flex-1 text-left",
        showHeaderSummary ? "items-start" : "items-center",
        // The sticky header floats over scrolled content, so its hover tint
        // must stay opaque - a translucent bg lets the content bleed through.
        open
          ? "rounded-t-md hover:bg-[color-mix(in_oklch,var(--muted)_35%,var(--background))]"
          : null,
      )}
      variant="panel"
    >
      <SubagentAvatar
        seed={id}
        active={isStreaming}
        size={16}
        className={showHeaderSummary ? "mt-[0.2rem]" : null}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 self-stretch">
        <span className="flex w-full min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-mono text-code-sm font-medium text-foreground/90">
            {displayName}
          </span>
          {displayAgentType !== null ? (
            <Badge variant="secondary" className="shrink-0 capitalize">
              {displayAgentType}
            </Badge>
          ) : null}
          <span
            data-find-skip
            className="ml-auto flex shrink-0 items-center gap-1.5"
          >
            <ElapsedTime
              startedAt={startedAt}
              durationMs={durationMs}
              isStreaming={isStreaming}
            />
            {isStreaming ? (
              <LivePulse
                size="xs"
                tone="active"
                running
                ariaLabel="Subagent running"
                className={undefined}
              />
            ) : null}
            <SegmentEndStateBadge endState={endState} stopped={stopped} />
            <ChevronDown
              aria-hidden
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground/70 transition-transform",
                "group-data-[state=open]/subagent:rotate-180",
              )}
            />
          </span>
        </span>
        {headerSummary !== null ? (
          <span className="flex w-full min-w-0 items-start gap-1.5 pl-2 text-muted-foreground">
            <span
              aria-hidden
              className="mt-[0.2rem] h-2.5 w-3 shrink-0 rounded-bl-sm border-b border-l border-muted-foreground/35"
            />
            <SubagentLineText line={headerSummary} className="min-w-0 flex-1" />
          </span>
        ) : null}
      </span>
    </CollapsibleTrigger>
  );
}

interface SubagentDetailsProps {
  readonly renderId: string;
  readonly bodyFindUnitId: string;
  readonly displayTask: string | null;
  readonly progressUpdates: ReadonlyArray<ProgressUpdateItem>;
  readonly result: string | null;
  readonly isStreaming: boolean;
  readonly nested: ReadonlyArray<SubagentChildSegment>;
}

function SubagentDetails(props: SubagentDetailsProps) {
  const { displayTask, isStreaming, nested, progressUpdates } = props;
  // A running card with a conversation already shows its liveness there; the
  // "Starting..." placeholder is for a card that has nothing else to show.
  const showProgress =
    progressUpdates.length > 0 || (isStreaming && nested.length === 0);
  return (
    <div className="flex flex-col gap-2 text-ui-sm">
      {/* Task + Progress only: see the compact card's body for why the
          conversation and the Result carry units of their own. */}
      <div
        data-chat-find-unit={props.bodyFindUnitId}
        className="flex flex-col gap-2 empty:hidden"
      >
        {displayTask !== null ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Task
            </span>
            <p className="m-0 whitespace-pre-wrap text-foreground/85">
              {displayTask}
            </p>
          </div>
        ) : null}
        {showProgress ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Progress
            </span>
            <ProgressTimeline
              updates={progressUpdates}
              isStreaming={isStreaming}
              emptyLabel="Starting..."
            />
          </div>
        ) : null}
      </div>
      <SubagentConversation entries={nested} isStreaming={isStreaming} />
      <SubagentResultSection
        renderId={props.renderId}
        result={props.result}
        isStreaming={isStreaming}
        nested={nested}
      />
    </div>
  );
}

/**
 * The Result presence rule, the one place every card reads it from - the
 * Result panel and each card's collapsed header alike: once the conversation
 * has text, the result (an import's is the spawn tool's output, under the
 * CLI's hand-back header) is not drawn as this card's answer anywhere.
 */
function shownSubagentResult(
  result: string | null,
  nested: ReadonlyArray<SubagentChildSegment>,
): string | null {
  return subagentHasChildText(nested) ? null : result;
}

/**
 * The line a subagent card's header draws, for every card variant: the result
 * (under the Result presence rule), else the newest progress line, else what
 * the newest entry in its conversation shows, else "Starting…" while it runs
 * with no such entry yet. A harness that sends progress lines keeps them here;
 * one that sends none shows its latest step instead.
 */
function subagentCardLine(
  result: string | null,
  progress: ReadonlyArray<ProgressUpdateItem>,
  nested: ReadonlyArray<SubagentChildSegment>,
  isStreaming: boolean,
): SubagentCardLine | null {
  const shownResult = shownSubagentResult(result, nested);
  if (shownResult !== null) return endTruncated(shownResult);
  const lastProgress = progress.at(-1)?.text ?? null;
  if (lastProgress !== null) return endTruncated(lastProgress);
  for (let index = nested.length - 1; index >= 0; index -= 1) {
    const line = subagentChildLine(nested[index]);
    if (line !== null) return line;
  }
  return isStreaming ? endTruncated("Starting…") : null;
}

/**
 * A card's header line and the end it is cut from when it overflows: a file
 * path loses its start, as the file row's own path does, so the file name
 * stays in view.
 */
interface SubagentCardLine {
  readonly text: string;
  readonly cutFrom: "start" | "end";
}

function endTruncated(text: string): SubagentCardLine {
  return { text, cutFrom: "end" };
}

function endTruncatedLine(text: string | null): SubagentCardLine | null {
  return text === null ? null : endTruncated(text);
}

function SubagentLineText(props: {
  readonly line: SubagentCardLine;
  readonly className: string;
}) {
  const { className, line } = props;
  if (line.cutFrom === "start") {
    return (
      <StartTruncatedText data-find-skip className={className}>
        {line.text}
      </StartTruncatedText>
    );
  }
  return (
    <span data-find-skip className={cn(className, "truncate")}>
      {line.text}
    </span>
  );
}

/**
 * One conversation entry as a single line, in the words its own row uses: a
 * tool by its row's name and input, a file change by its path, a command and
 * prose by their first line, a nested agent by its name. Reasoning has no line:
 * whether it is drawn at all is the reader's Thinking setting.
 */
function subagentChildLine(
  child: SubagentChildSegment,
): SubagentCardLine | null {
  switch (child.kind) {
    case "tool": {
      return subagentToolLine(child);
    }
    case "file_change":
      return { text: child.filePath, cutFrom: "start" };
    case "command":
      return endTruncatedLine(firstLineOf(child.command));
    case "text":
      return endTruncatedLine(firstLineOf(child.markdown));
    case "subagent":
      return endTruncated(
        cleanSubagentNotificationText(child.name) ?? "Subagent",
      );
    case "provider_notice":
      return endTruncatedLine(firstLineOf(child.title));
    case "error":
      return endTruncatedLine(firstLineOf(child.message));
    case "reasoning":
      return null;
    default: {
      const _exhaustive: never = child;
      void _exhaustive;
      return null;
    }
  }
}

/**
 * The Result panel under its own find unit, drawn only when the card has no
 * child text (`subagentHasChildText`): once the subagent's prose renders in the
 * conversation, its final message is already there, and a second copy would
 * read as the answer twice. The result is shown as-is, never stripped.
 */
function SubagentResultSection(props: {
  readonly renderId: string;
  readonly result: string | null;
  readonly isStreaming: boolean;
  readonly nested: ReadonlyArray<SubagentChildSegment>;
}) {
  const { isStreaming, nested, renderId } = props;
  const result = shownSubagentResult(props.result, nested);
  if (result === null) return null;
  return (
    <div data-chat-find-unit={chatFindSubagentResultUnitId(renderId)}>
      <SubagentResultPanel result={result} isStreaming={isStreaming} />
    </div>
  );
}

const OPEN_AS_CHAT_LABEL = "Open as an agent";

/**
 * The card header's open-as-chat control, or `null` when there is nowhere to
 * open it (no transcript in context). Offered on every subagent card, one
 * with no nested activity included: a subagent that only replied still has a
 * task and a result to read, and its view is where it is continued as a chat.
 * Returned as a node rather than rendered as a component so the card shells
 * can tell a real action from an empty one - they round the header's corner
 * on `headerAction === null`.
 */
function useOpenAsChatHeaderAction(
  id: string,
  placement: "cell" | "bare",
): ReactNode | null {
  const openAsChat = useOpenSubagentAsChat();
  if (openAsChat === null) return null;
  const button = (
    <TooltipWrapper
      label={OPEN_AS_CHAT_LABEL}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <Button
        type="button"
        variant="muted"
        size="icon-xs"
        aria-label={OPEN_AS_CHAT_LABEL}
        data-testid={`subagent-open-as-chat-${id}`}
        // Where focus returns when the reader steps back out of this card
        // (`queryOpenAsChatControl`).
        data-subagent-open-as-chat={id}
        onClick={() => openAsChat(id)}
      >
        <MessagesSquare aria-hidden />
      </Button>
    </TooltipWrapper>
  );
  return placement === "cell" ? (
    <SegmentCardHeaderActionCell>{button}</SegmentCardHeaderActionCell>
  ) : (
    button
  );
}

/**
 * {@link useOpenAsChatHeaderAction} for a workflow card, which still needs
 * nested activity: a workflow run is a fleet, not one conversation, so its
 * view has no task, no result and nothing to continue, and with no activity
 * yet it would open on an empty page.
 */
function useWorkflowOpenAsChatHeaderAction(
  id: string,
  nested: ReadonlyArray<SubagentChildSegment>,
  placement: "cell" | "bare",
): ReactNode | null {
  const action = useOpenAsChatHeaderAction(id, placement);
  return nested.length === 0 ? null : action;
}

export function SubagentResultPanel(props: {
  readonly result: string;
  readonly isStreaming: boolean;
}) {
  const { isStreaming, result } = props;
  return (
    <SegmentPanel
      label="Result"
      copyValue={result}
      tone="default"
      bodyChrome="framed"
      className={undefined}
    >
      <div className="px-3 py-2">
        <AgentReferenceMarkdown
          isStreaming={isStreaming}
          markdown={result}
          proseSize="compact"
          quotable={false}
          components={null}
        />
      </div>
    </SegmentPanel>
  );
}

interface ProgressTimelineProps {
  readonly updates: ReadonlyArray<ProgressUpdateItem>;
  readonly isStreaming: boolean;
  readonly emptyLabel: string;
}

function ProgressTimeline(props: ProgressTimelineProps) {
  const { emptyLabel, isStreaming, updates } = props;
  const newestKey = updates.at(-1)?.key ?? null;
  if (updates.length === 0) {
    if (!isStreaming) return null;
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        <span>{emptyLabel}</span>
      </div>
    );
  }

  return (
    <ol className="m-0 flex list-none flex-col gap-1 pl-0">
      {updates.map((update) => {
        const newest = update.key === newestKey;
        return (
          <li
            key={update.key}
            className={cn(
              "flex min-w-0 items-start gap-2",
              newest && isStreaming
                ? "text-foreground/90"
                : "text-muted-foreground",
            )}
          >
            <span className="mt-[0.35em] flex w-3 shrink-0 justify-center">
              {newest && isStreaming ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : (
                <span className="size-1 rounded-full bg-current opacity-55" />
              )}
            </span>
            <span className="min-w-0 whitespace-pre-wrap">{update.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

function useSubagentProgressItems(
  progressUpdates: ReadonlyArray<string>,
  nested: ReadonlyArray<SubagentChildSegment>,
): ReadonlyArray<ProgressUpdateItem> {
  return useMemo(
    () => subagentProgressItems(progressUpdates, nested),
    [nested, progressUpdates],
  );
}

interface WorkflowCardSegmentProps extends Omit<
  SubagentSegmentProps,
  "variant" | "workflowMeta"
> {
  readonly workflowMeta: WorkflowMeta;
  readonly variant: "card" | "row";
}

/**
 * The dedicated workflow card - rendered whenever a subagent block
 * carries `workflowMeta`, never as a separate segment/block-type branch. It
 * reuses the same segment-card primitives and open-store as an ordinary agent
 * card (a workflow IS a subagent block underneath), but replaces Task/Progress
 * with Intent/Activity and appends totals to the Result.
 */
function WorkflowCardSegment(props: WorkflowCardSegmentProps) {
  const {
    id,
    cardId,
    name,
    result,
    isStreaming,
    endState,
    stopped,
    startedAt,
    durationMs,
    workflowMeta,
    nested,
    variant,
  } = props;
  const collapsibleKey = useSubagentCollapsibleKey(id);
  const headerFindUnitId = chatFindSubagentHeaderUnitId(id);
  const bodyFindUnitId = chatFindSubagentBodyUnitId(id);
  const openScope = useChatOpenStoreScope();
  const userOpen = useSubagentOpenStore((s) =>
    s.openIds.has(scopedChatOpenId(openScope, id)),
  );
  const findForcedOpen = useChatFindForcedOpen(collapsibleKey);
  const open = userOpen || findForcedOpen;
  const setOpen = useSubagentOpenStore((s) => s.setOpen);
  const setFindForcedOpen = useSetChatFindForcedOpen();
  const handleOpenChange = useCallback(
    (newOpen: boolean) => {
      setOpen(openScope, id, newOpen);
      if (!newOpen) setFindForcedOpen(collapsibleKey, false);
    },
    [collapsibleKey, id, openScope, setFindForcedOpen, setOpen],
  );

  const headerAction = useWorkflowOpenAsChatHeaderAction(
    cardId,
    nested,
    variant === "row" ? "bare" : "cell",
  );

  const displayName = cleanSubagentNotificationText(name) ?? "Workflow";
  const liveLine = workflowLiveLine(workflowMeta);
  // Collapsed line prefers the result once available, mirroring the plain
  // agent card - under the same Result presence rule - and while running it
  // carries the fleet's aggregate story instead of a raw progress line
  // (workflows have none - see workflowLiveLine).
  const summary =
    shownSubagentResult(result, nested) ??
    liveLine ??
    (isStreaming ? "Starting…" : null);

  const header = (
    <>
      <span
        aria-hidden
        className="flex size-4 shrink-0 items-center justify-center rounded bg-primary text-primary-foreground"
      >
        <WorkflowIcon className="size-2.5" />
      </span>
      <span className="shrink-0 text-code-sm font-medium text-foreground/85">
        {displayName}
      </span>
      <Badge variant="secondary" className="shrink-0 uppercase">
        Workflow
      </Badge>
      {summary !== null ? (
        <>
          <span aria-hidden className="shrink-0 text-muted-foreground/40">
            ·
          </span>
          <span
            data-find-skip
            className="min-w-0 flex-1 truncate text-ui-sm text-muted-foreground"
          >
            {summary}
          </span>
        </>
      ) : (
        <span aria-hidden className="flex-1" />
      )}
      <span data-find-skip className="contents">
        <ElapsedTime
          startedAt={startedAt}
          durationMs={durationMs}
          isStreaming={isStreaming}
        />
        {isStreaming ? (
          <LivePulse
            size="xs"
            tone="active"
            running
            ariaLabel="Workflow running"
            className={undefined}
          />
        ) : null}
        <SegmentEndStateBadge endState={endState} stopped={stopped} />
      </span>
    </>
  );

  // Intent + Activity under the body unit; the conversation and the Result
  // carry their own (see the compact card's body).
  const body = (
    <div className="flex flex-col gap-2 text-ui-sm">
      <div
        data-chat-find-unit={bodyFindUnitId}
        className="flex flex-col gap-2 empty:hidden"
      >
        {workflowMeta.intent !== null ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Intent
            </span>
            <p className="m-0 whitespace-pre-wrap text-foreground/85">
              {workflowMeta.intent}
            </p>
          </div>
        ) : null}
        {workflowMeta.activity.length > 0 || isStreaming ? (
          <div className="flex flex-col gap-1">
            <span
              data-find-skip
              className="select-none font-medium uppercase text-overline text-muted-foreground/80"
            >
              Activity
            </span>
            <WorkflowActivityTimeline
              activity={workflowMeta.activity}
              isStreaming={isStreaming}
            />
          </div>
        ) : null}
      </div>
      <SubagentConversation entries={nested} isStreaming={isStreaming} />
      <SubagentResultSection
        renderId={id}
        result={result}
        isStreaming={isStreaming}
        nested={nested}
      />
      {result !== null && !isStreaming ? (
        <WorkflowResultTotals
          workflowMeta={workflowMeta}
          durationMs={durationMs}
        />
      ) : null}
    </div>
  );

  if (variant === "row") {
    return (
      <SegmentRow
        headerAction={headerAction}
        open={open}
        onOpenChange={handleOpenChange}
        header={header}
        body={body}
        tone="default"
        stickyHeader
        expandable
        headerFindUnitId={headerFindUnitId}
        bodyFindUnitId={null}
        className={undefined}
        footer={null}
      />
    );
  }
  return (
    <SegmentCard
      footer={null}
      open={open}
      onOpenChange={handleOpenChange}
      header={header}
      headerAction={headerAction}
      collapsedPreview={null}
      body={body}
      tone="primary"
      headerPosition="normal"
      bodyOverflow="clip"
      expandable
      headerFindUnitId={headerFindUnitId}
      bodyFindUnitId={null}
      className={undefined}
    />
  );
}

function latestActivityText(
  activity: ReadonlyArray<WorkflowActivityEntry>,
  kind: WorkflowActivityEntry["kind"],
): string | null {
  return activity.filter((entry) => entry.kind === kind).at(-1)?.text ?? null;
}

/**
 * The workflow card's live line (header + panel row): current phase, the most
 * recently active fleet-agent label, and finished/started counts. Derived
 * from the activity log itself, not a dedicated phase/activeLabel field -
 * those live only on the ephemeral BackgroundItem (panel row); the persisted
 * workflowMeta carries just the activity log + aggregate counts, so
 * "current phase" / "current label" are the latest entry of each kind.
 */
function workflowLiveLine(meta: WorkflowMeta): string | null {
  const phase = latestActivityText(meta.activity, "phase");
  const label = latestActivityText(meta.activity, "label");
  const counts =
    meta.agentsFinished !== null && meta.agentsStarted !== null
      ? `${meta.agentsFinished} / ${meta.agentsStarted} agents done`
      : null;
  const parts = [
    phase,
    label !== null ? `working on ${label}` : null,
    counts,
  ].filter((part): part is string => part !== null);
  return parts.length === 0 ? null : parts.join(" · ");
}

interface WorkflowActivityTimelineProps {
  readonly activity: ReadonlyArray<WorkflowActivityEntry>;
  readonly isStreaming: boolean;
}

/**
 * Reads as "what the fleet has been doing", not a per-agent ledger: phase
 * transitions render as bold milestones, interleaved with the rotating
 * agent-label sightings in muted text - the newest entry gets the live spinner
 * while the run is still going.
 */
function WorkflowActivityTimeline(props: WorkflowActivityTimelineProps) {
  const { activity, isStreaming } = props;
  if (activity.length === 0) {
    if (!isStreaming) return null;
    return (
      <div className="flex items-center gap-2 text-muted-foreground">
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
        <span>Starting…</span>
      </div>
    );
  }
  const rows = workflowActivityRows(activity);
  const newestKey = rows.at(-1)?.key ?? null;
  return (
    <ol className="m-0 flex list-none flex-col gap-1 pl-0">
      {rows.map((row) => {
        const newest = row.key === newestKey;
        const isPhase = row.kind === "phase";
        return (
          <li
            key={row.key}
            className={cn(
              "flex min-w-0 items-start gap-2",
              workflowActivityRowToneClass(isPhase, newest, isStreaming),
            )}
          >
            <span className="mt-[0.35em] flex w-3 shrink-0 justify-center">
              {newest && isStreaming ? (
                <AgentSpinningDots
                  className={undefined}
                  testId={undefined}
                  variant={undefined}
                />
              ) : (
                <span
                  className={cn(
                    "size-1 rounded-full bg-current",
                    isPhase ? "opacity-90" : "opacity-55",
                  )}
                />
              )}
            </span>
            <span className="min-w-0 whitespace-pre-wrap">{row.text}</span>
          </li>
        );
      })}
    </ol>
  );
}

interface WorkflowActivityRow extends WorkflowActivityEntry {
  readonly key: string;
}

// Activity entries carry no stable id and can legitimately repeat (a label
// sighted again later, non-consecutively) - key on content + nth-occurrence,
// mirroring the same pattern `adjacentDedupedProgressItems` uses for progress
// lines, so React reconciles in place instead of by array index.
function workflowActivityRows(
  activity: ReadonlyArray<WorkflowActivityEntry>,
): ReadonlyArray<WorkflowActivityRow> {
  const seenCounts = new Map<string, number>();
  return activity.map((entry) => {
    const identity = `${entry.kind}:${entry.text}`;
    const count = (seenCounts.get(identity) ?? 0) + 1;
    seenCounts.set(identity, count);
    return { ...entry, key: `${identity}:${count}` };
  });
}

function workflowActivityRowToneClass(
  isPhase: boolean,
  newest: boolean,
  isStreaming: boolean,
): string {
  if (isPhase) return "font-medium text-foreground/90";
  if (newest && isStreaming) return "text-foreground/90";
  return "text-muted-foreground";
}

function formatWorkflowTokens(value: number): string {
  return value.toLocaleString();
}

/**
 * Totals line under the Result panel once the run has settled: agents run,
 * tokens, and total duration. Omits whichever pieces the
 * host never populated instead of showing a placeholder.
 */
function WorkflowResultTotals(props: {
  readonly workflowMeta: WorkflowMeta;
  readonly durationMs: number | null;
}) {
  const { durationMs, workflowMeta } = props;
  const parts = [
    workflowMeta.agentsFinished === null
      ? null
      : `${workflowMeta.agentsFinished} agent${
          workflowMeta.agentsFinished === 1 ? "" : "s"
        } run`,
    workflowMeta.totalTokens === null
      ? null
      : `${formatWorkflowTokens(workflowMeta.totalTokens)} tokens`,
    durationMs === null
      ? null
      : formatClockDuration(Math.max(1, Math.floor(durationMs / 1000))),
  ].filter((part): part is string => part !== null);
  if (parts.length === 0) return null;
  return (
    <p data-find-skip className="m-0 text-ui-xs text-muted-foreground/80">
      {parts.join(" · ")}
    </p>
  );
}

function subagentToolLine(
  child: Extract<SubagentChildSegment, { kind: "tool" }>,
): SubagentCardLine | null {
  if (child.webhook !== undefined) {
    return child.webhook.state === "dismissed"
      ? null
      : endTruncated(child.webhook.name);
  }
  const proposal =
    child.deferredTriggerProposal ??
    child.triggerProposal ??
    child.connectorProposal;
  if (proposal !== undefined) {
    if (
      "state" in proposal ? proposal.state === "dismissed" : proposal.dismissed
    )
      return null;
    const repository = child.connectorProposal?.repository;
    const proposed =
      repository === undefined
        ? connectorCatalogueName(proposal.catalogueId)
        : proposedRepositoryTitle(repository);
    return proposed === null ? null : endTruncated(proposed);
  }
  const name = genericToolRowName(child.toolName);
  const input = toolHeaderLine(
    child.toolName,
    child.inputSummary,
    child.inputDetail,
  );
  return endTruncated(input === null ? name : `${name} · ${input}`);
}
