import {
  Check,
  CheckCircle2,
  CircleDashed,
  Clock,
  Copy,
  ExternalLink,
  FileWarning,
  Loader2,
  Sparkles,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import type {
  HostRpcError,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { guiHarnessIdSchema } from "@traycer/protocol/host/index";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { ChatSendButton } from "@/components/chat/chat-send-button";
import { useChatSendOffReason } from "@/components/chat/chat-send-off-reason-context";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  useChatPlanActions,
  type ChatPlanActionsContextValue,
} from "@/components/chat/chat-plan-actions-context";
import type { HostRpcRegistry } from "@/lib/host";
import { useAgentPlanQuery } from "@/hooks/agent/use-agent-plan-query";
import {
  payloadTruncationNotice,
  usePublishedChatSource,
  usePublishedPlanContent,
  type PayloadReadFailure,
  type PublishedChatSource,
} from "@/lib/chats/published-chat-source";
import { useClipboardCopy } from "@/hooks/ui/use-clipboard-copy";
import { TraycerMarkdown } from "@/markdown";
import { useResolvedTheme } from "@/providers/use-resolved-theme";
import type { PlanSegmentModel } from "@/stores/composer/chat-store";
import {
  STATUS_ICON_TONE,
  segmentStepLabel,
} from "@/lib/chat/todo-status-tones";
import {
  PLAN_PREVIEW_STEP_LIMIT,
  PLAN_STATUS_LABELS,
  planCardSubtitle,
  planFallbackMarkdown,
  planHeadline,
} from "./plan-display";
import { cn } from "@/lib/utils";
import { reportableErrorToast } from "@/lib/reportable-error-toast";

interface PlanSegmentProps {
  readonly segment: PlanSegmentModel;
  readonly findUnitId: string | null;
}

const COPIED_RESET_MS = 1600;

const STATUS_ICONS: Record<PlanSegmentModel["planStatus"], LucideIcon> = {
  drafting: Loader2,
  ready: CheckCircle2,
  awaiting_approval: Clock,
  approved: CheckCircle2,
  rejected: XCircle,
  superseded: FileWarning,
};

const handleCopyError = (): void => {
  reportableErrorToast("Couldn't copy to clipboard.", undefined, {
    title: "Could not copy to clipboard",
    message: null,
    code: null,
    source: "Clipboard",
  });
};

export function PlanSegment(props: PlanSegmentProps) {
  const { findUnitId, segment } = props;
  const [open, setOpen] = useState(false);
  const planActions = useChatPlanActions();
  const markdownFallback = useMemo(
    () => planFallbackMarkdown(segment),
    [segment],
  );
  const cardHeadline = planHeadline(segment, markdownFallback);
  // Uniform plan action across harnesses: a live plan card shows a single
  // Implement button that sends a follow-up "implement the plan" message. Plan
  // mode is non-blocking (no approval gate), so there is no Reject action.
  const actionsVisible =
    segment.planStatus === "drafting" || segment.planStatus === "ready";
  const actionsDisabled =
    planActions === null || !planActions.canSend || planActions.pending;
  const sendOffReason = useChatSendOffReason();
  const offReason =
    planActions === null || planActions.pending ? null : sendOffReason;
  const handleImplement = useCallback(() => {
    planActions?.onImplement();
  }, [planActions]);
  const handleExpand = useCallback(() => setOpen(true), []);

  return (
    <>
      <PlanCard
        segment={segment}
        findUnitId={findUnitId ?? null}
        cardHeadline={cardHeadline}
        actionsVisible={actionsVisible}
        actionsDisabled={actionsDisabled}
        offReason={offReason}
        onImplement={handleImplement}
        onExpand={handleExpand}
      />
      <PlanModal
        segment={segment}
        planActions={planActions}
        markdownFallback={markdownFallback}
        open={open}
        onOpenChange={setOpen}
        actionsVisible={actionsVisible}
        actionsDisabled={actionsDisabled}
        offReason={offReason}
        onImplement={handleImplement}
      />
    </>
  );
}

function PlanCard(props: {
  readonly segment: PlanSegmentModel;
  readonly findUnitId: string | null;
  readonly cardHeadline: string;
  readonly actionsVisible: boolean;
  readonly actionsDisabled: boolean;
  readonly offReason: string | null;
  readonly onImplement: () => void;
  readonly onExpand: () => void;
}) {
  const { segment, cardHeadline } = props;
  const cardSubtitle = planCardSubtitle(segment, cardHeadline);
  return (
    <article
      className={cn(
        "group/plan rounded-md border px-3 py-3 text-ui-sm shadow-sm transition-colors",
        planCardTone(segment.planStatus),
      )}
      data-testid="plan-segment"
      data-chat-find-unit={props.findUnitId ?? undefined}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <PlanHarnessIcon harnessId={segment.harnessId} />
            <h3 className="m-0 text-ui-lg font-semibold leading-snug text-foreground">
              {cardHeadline}
            </h3>
            <PlanStatusBadge
              planStatus={segment.planStatus}
              isStreaming={segment.isStreaming}
            />
          </div>
          {props.actionsVisible ? (
            <PlanActionButtons
              onImplement={props.onImplement}
              onExpand={props.onExpand}
              disabled={props.actionsDisabled}
              offReason={props.offReason}
              compact
            />
          ) : null}
        </div>

        {cardSubtitle !== null || segment.steps.length > 0 ? (
          <div className="space-y-2">
            <div>
              {cardSubtitle !== null ? (
                <p className="mt-1 m-0 text-ui-sm leading-6 text-foreground/80">
                  {cardSubtitle}
                </p>
              ) : null}
            </div>

            {segment.steps.length > 0 ? (
              <ul className="m-0 flex flex-col gap-1.5 p-0">
                {segment.steps
                  .slice(0, PLAN_PREVIEW_STEP_LIMIT)
                  .map((step, index) => (
                    <PlanStepRow
                      key={step.id ?? `${segment.id}:step:${index}`}
                      step={step}
                    />
                  ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function PlanStepRow(props: {
  readonly step: PlanSegmentModel["steps"][number];
}) {
  const { step } = props;
  const label = segmentStepLabel(step);
  return (
    <li className="flex min-w-0 items-start gap-2 text-foreground/85">
      <CircleDashed
        className={cn("mt-1 size-3.5 shrink-0", STATUS_ICON_TONE[step.status])}
        aria-hidden
      />
      <span className="min-w-0 leading-5">{label}</span>
    </li>
  );
}

interface PlanModalProps {
  readonly segment: PlanSegmentModel;
  readonly planActions: ChatPlanActionsContextValue | null;
  readonly markdownFallback: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly actionsVisible: boolean;
  readonly actionsDisabled: boolean;
  readonly offReason: string | null;
  readonly onImplement: () => void;
}

function PlanModal(props: PlanModalProps) {
  // Hookless dispatcher - see `FileChangeInlineDiff`'s note. A live plan must
  // not mount the cloud payload observer at all, so the two sources are
  // component boundaries rather than two disabled queries side by side.
  const published = usePublishedChatSource();
  if (published === null) return <LivePlanModal {...props} />;
  return <PublishedPlanModal {...props} source={published} />;
}

function LivePlanModal(props: PlanModalProps) {
  const { segment, planActions, markdownFallback, open } = props;
  const planQuery = useAgentPlanQuery({
    epicId: planActions?.epicId ?? "",
    chatId: planActions?.chatId ?? "",
    planId: segment.planId,
    contentIdentity: segment.contentIdentity,
    enabled: open && segment.fullContentRef !== null && planActions !== null,
  });
  const resolved = resolvePlanModalContent(planQuery, markdownFallback);
  return (
    <PlanModalView
      {...props}
      modalMarkdown={resolved.markdown}
      unavailable={resolved.unavailable}
      isFetching={planQuery.isFetching}
      truncationNotice={null}
      // Unchanged: the local path folds its own failure into `unavailable`, and
      // this change did not touch it.
      failure={null}
    />
  );
}

function PublishedPlanModal(
  props: PlanModalProps & { readonly source: PublishedChatSource },
) {
  const { segment, markdownFallback, open } = props;
  // The full markdown is a cloud payload the owning host uploaded; the reading
  // host's `agent.gui.getPlan` has never heard of this chat.
  const publishedPlan = usePublishedPlanContent({
    source: props.source,
    contentHash: segment.fullContentRef?.hash ?? null,
    enabled: open && segment.fullContentRef !== null,
  });
  return (
    <PlanModalView
      {...props}
      modalMarkdown={publishedPlan.markdown ?? markdownFallback}
      // A plan with no `fullContentRef` has no external content to be missing:
      // its saved preview IS the whole plan, and the payload query is disabled
      // on purpose. Without the first clause that disabled query's `null`
      // markdown read as "unavailable" and warned about content that was
      // already on screen - the live path gates the same way.
      //
      // The last clause is the same shape of mistake one layer up: a read that
      // FAILED also leaves `markdown === null`, and calling that "unavailable"
      // told the reader their plan was gone when the network was the only thing
      // missing. That case draws the retry below instead.
      unavailable={
        segment.fullContentRef !== null &&
        !publishedPlan.isLoading &&
        publishedPlan.markdown === null &&
        publishedPlan.failure === null
      }
      isFetching={publishedPlan.isLoading}
      truncationNotice={
        publishedPlan.truncation === null
          ? null
          : payloadTruncationNotice(publishedPlan.truncation)
      }
      failure={publishedPlan.failure}
    />
  );
}

/** The modal itself; only where its markdown came from differs by source. */
function PlanModalView(
  props: PlanModalProps & {
    readonly modalMarkdown: string;
    readonly unavailable: boolean;
    /** Whether the full markdown is still on its way, from either source. */
    readonly isFetching: boolean;
    /**
     * Set when the markdown is a PREFIX of the real plan. Null on the live
     * path; a cloud payload past the reader's preview bound arrives truncated,
     * and a plan cut mid-step must not read as the whole plan.
     */
    readonly truncationNotice: string | null;
    /**
     * Set when the full markdown's read FAILED on the wire. Null on the live
     * path. Drawn in place of the unavailable banner: the saved preview still
     * shows, but the reader is told the full plan is one request away rather
     * than gone.
     */
    readonly failure: PayloadReadFailure | null;
  },
) {
  const { segment, open, modalMarkdown, unavailable } = props;
  // The Dialog portals to <body>; re-assert the active theme on the modal so its
  // tokens (e.g. --primary-foreground for the Implement button) resolve to the
  // SAME values as the inline card, even if the portal escapes the themed root in
  // some shells.
  const { resolvedTheme, themePreset } = useResolvedTheme();
  const modalHeadline = planHeadline(segment, modalMarkdown);
  const modalBody = stripRedundantTitleHeading(modalMarkdown, modalHeadline);
  return (
    <Dialog open={open} onOpenChange={props.onOpenChange}>
      <DialogContent
        layout="banded"
        data-theme={themePreset}
        style={{ colorScheme: resolvedTheme }}
        className={cn(
          resolvedTheme === "dark" ? "dark" : null,
          "grid max-h-[min(86dvh,calc(100dvh-2rem))] w-[min(92vw,72rem)] grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden sm:max-w-[min(92vw,72rem)]",
        )}
      >
        <DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <PlanHarnessIcon harnessId={segment.harnessId} />
            <DialogTitle size="lg">{modalHeadline}</DialogTitle>
            <PlanStatusBadge
              planStatus={segment.planStatus}
              isStreaming={segment.isStreaming}
            />
          </div>
        </DialogHeader>
        <div className="min-h-0 overflow-y-auto px-5 py-4">
          {props.truncationNotice === null ? null : (
            <p
              className="mb-3 rounded-md border border-border/40 bg-foreground/3 px-3 py-2 text-ui-sm italic text-muted-foreground"
              data-testid="plan-truncated-notice"
            >
              {props.truncationNotice}
            </p>
          )}
          {props.isFetching ? (
            <div className="mb-3 flex items-center gap-2 rounded-md border border-border/40 bg-foreground/3 px-3 py-2 text-ui-sm text-muted-foreground">
              <AgentSpinningDots
                className={undefined}
                testId="plan-fetch-spinner"
                variant="dots"
                tone="muted"
              />
              Loading full plan
            </div>
          ) : null}
          {unavailable ? (
            <div className="mb-3 flex items-center gap-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground">
              <FileWarning className="size-3.5 shrink-0" aria-hidden />
              Full plan content is unavailable. Showing the saved preview.
            </div>
          ) : null}
          {props.failure === null ? null : (
            <div
              className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-border/40 bg-foreground/3 px-3 py-2 text-ui-sm text-muted-foreground"
              data-testid="plan-content-error"
            >
              <span>
                Couldn&apos;t load the full plan. Showing the saved preview.
              </span>
              <button
                type="button"
                onClick={props.failure.retry}
                data-testid="plan-content-retry"
                className={cn(
                  "underline underline-offset-2",
                  "hover:text-foreground focus-visible:outline-none focus-visible:text-foreground",
                )}
              >
                Retry
              </button>
            </div>
          )}
          <TraycerMarkdown
            className={null}
            proseSize="normal"
            components={null}
            remarkPlugins={null}
            rehypePlugins={null}
            quotable={false}
            isStreaming={false}
          >
            {modalBody}
          </TraycerMarkdown>
        </div>
        <DialogFooter className="sticky bottom-0 flex-col rounded-none sm:flex-row sm:items-center sm:justify-between">
          <PlanCopyButton markdown={modalMarkdown} />
          {props.actionsVisible ? (
            <PlanImplementButton
              onImplement={props.onImplement}
              disabled={props.actionsDisabled}
              offReason={props.offReason}
              compact={false}
            />
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function resolvePlanModalContent(
  planQuery: UseQueryResult<
    ResponseOfMethod<HostRpcRegistry, "agent.gui.getPlan">,
    HostRpcError
  >,
  markdownFallback: string,
): { readonly markdown: string; readonly unavailable: boolean } {
  if (
    planQuery.data !== undefined &&
    planQuery.data.unavailableReason === null
  ) {
    return { markdown: planQuery.data.markdown, unavailable: false };
  }
  const unavailable =
    planQuery.isError ||
    (planQuery.data !== undefined && planQuery.data.unavailableReason !== null);
  return { markdown: markdownFallback, unavailable };
}

function PlanHarnessIcon(props: { readonly harnessId: string }) {
  const parsed = guiHarnessIdSchema.safeParse(props.harnessId);
  if (parsed.success) {
    return <HarnessIcon harnessId={parsed.data} className="text-foreground" />;
  }
  return <Sparkles className="size-4 shrink-0 text-muted-foreground" />;
}

function PlanStatusBadge(props: {
  readonly planStatus: PlanSegmentModel["planStatus"];
  readonly isStreaming: boolean;
}) {
  // The awaiting-approval state is conveyed by the inline Implement/Reject
  // actions, so suppress its status badge to avoid a redundant label.
  if (props.planStatus === "awaiting_approval") return null;
  const Icon = STATUS_ICONS[props.planStatus];
  return (
    <span
      data-find-skip=""
      className={cn(
        "inline-flex min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-ui-xs",
        statusBadgeTone(props.planStatus),
      )}
    >
      <Icon
        className={cn(
          "size-3 shrink-0",
          props.isStreaming ? "animate-spin" : null,
        )}
        aria-hidden
      />
      <span className="truncate">{PLAN_STATUS_LABELS[props.planStatus]}</span>
    </span>
  );
}

function PlanActionButtons(props: {
  readonly onImplement: () => void;
  readonly onExpand: () => void;
  readonly disabled: boolean;
  readonly offReason: string | null;
  readonly compact: boolean;
}) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={props.onExpand}
      >
        <ExternalLink className="size-3.5" aria-hidden />
        Expand plan
      </Button>
      <PlanImplementButton
        onImplement={props.onImplement}
        disabled={props.disabled}
        offReason={props.offReason}
        compact={props.compact}
      />
    </div>
  );
}

function PlanImplementButton(props: {
  readonly onImplement: () => void;
  readonly disabled: boolean;
  readonly offReason: string | null;
  readonly compact: boolean;
}) {
  return (
    <ChatSendButton
      type="button"
      label={null}
      size={props.compact ? "sm" : "default"}
      variant="default"
      disabled={props.disabled}
      offReason={props.offReason}
      onClick={props.onImplement}
    >
      <Check className="size-3.5" aria-hidden />
      Implement
    </ChatSendButton>
  );
}

function PlanCopyButton(props: { readonly markdown: string }) {
  const { copied, copy } = useClipboardCopy({
    resetMs: COPIED_RESET_MS,
    onSuccess: null,
    onError: handleCopyError,
  });
  const handleCopy = useCallback(
    () => copy(props.markdown),
    [copy, props.markdown],
  );
  return (
    <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
      {copied ? (
        <Check className="size-3.5" aria-hidden />
      ) : (
        <Copy className="size-3.5" aria-hidden />
      )}
      {copied ? "Copied" : "Copy"}
    </Button>
  );
}

function planCardTone(status: PlanSegmentModel["planStatus"]): string {
  if (status === "awaiting_approval") {
    return "border-primary/45 bg-primary/5";
  }
  if (status === "approved") {
    return "border-emerald-500/25 bg-emerald-500/5";
  }
  if (status === "rejected" || status === "superseded") {
    // muted-fill-ok: plan card tone paints on the chat canvas backdrop, never card/popover
    return "border-border/35 bg-muted/20 opacity-85";
  }
  return "border-border/45 bg-card";
}

function statusBadgeTone(status: PlanSegmentModel["planStatus"]): string {
  if (status === "awaiting_approval") {
    return "border-primary/35 bg-primary/10 text-primary";
  }
  if (status === "approved") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (status === "rejected") {
    return "border-destructive/30 bg-destructive/10 text-destructive";
  }
  if (status === "superseded") {
    return "border-border/50 bg-foreground/5 text-muted-foreground";
  }
  return "border-border/50 bg-foreground/5 text-muted-foreground";
}

// Drop the leading markdown heading from the modal body ONLY when it duplicates
// the headline shown as the DialogTitle, so the title appears once, not twice.
function stripRedundantTitleHeading(
  markdown: string,
  headline: string,
): string {
  const lines = markdown.split("\n");
  let index = 0;
  while (index < lines.length && lines[index].trim().length === 0) index += 1;
  if (index >= lines.length) return markdown;
  const heading = lines[index].trim().match(/^#{1,3}\s+(.*)$/);
  if (heading === null || heading[1].trim() !== headline.trim())
    return markdown;
  lines.splice(index, 1);
  if (index < lines.length && lines[index].trim().length === 0) {
    lines.splice(index, 1);
  }
  return lines.join("\n").trim();
}
