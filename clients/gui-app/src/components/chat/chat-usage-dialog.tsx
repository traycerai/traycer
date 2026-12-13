import { showHostUpdateNeededForGesture } from "@/lib/host-error-toast";
import { use, useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { UseQueryResult } from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import {
  buildUsageSummaryRequest,
  useUsageSummaryForClient,
  type UsageSummaryResponse,
} from "@/hooks/usage-analytics/use-usage-summary-query";
import { servedByScopeNote } from "@/lib/usage-analytics/cost-format";
import { UsageCostFigure } from "@/components/usage-analytics/usage-cost-figure";
import { UsageTurnDrilldown } from "@/components/usage-analytics/usage-turn-drilldown";
import {
  UsageDialogFrame,
  USAGE_DIALOG_SHEET_CLASSES,
} from "@/components/usage-analytics/usage-dialog-frame";
import {
  UsageDialogEmpty,
  UsageDialogErrorState,
  UsageDialogSkeleton,
  UsageDialogUnavailable,
} from "@/components/usage-analytics/usage-dialog-states";
import {
  useChatUsageDialogStore,
  type ChatUsageDialogTarget,
} from "@/stores/chats/chat-usage-dialog-store";
import { cn } from "@/lib/utils";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import {
  TaskChatMark,
  useOpenTaskHandle,
} from "@/components/task-bots/task-chat-mark-icon";
import { EpicSessionContext } from "@/lib/registries/epic-session-registry";
import { useChatTitleKind } from "@/lib/bots-in-tasks/use-chat-title-kind";
import { chatNoun } from "@/lib/display-title";

type UsageSummaryQueryResult = UseQueryResult<
  UsageSummaryResponse,
  HostRpcError
>;

const FILLER_WINDOW_DAYS = 30;

/**
 * The chat cost line: mounted ONCE (not per-tab), driven by
 * `useChatUsageDialogStore` - the tab strip's "Usage" context-menu item
 * writes a target there instead of threading dialog-open state through the
 * strip's own already-large prop chain. Always the chat's FULL lifetime
 * (`window: "epic"` bounded by `chatId`, per the wire's own naming for "the
 * epic/chat's own fact span") - a chat's cost line is "how much has this
 * chat cost", not a rolling window, so there is no window picker here.
 *
 * Same fixed-frame system as `EpicUsageDialog` (decision 5a: same width,
 * shorter height - the turn drilldown table is the one consumer that
 * benefits from the width). No footer: the chat scope has no Settings
 * destination.
 */
export function ChatUsageDialog(): ReactNode {
  const target = useChatUsageDialogStore((s) => s.target);
  const close = useChatUsageDialogStore((s) => s.close);
  const client = useHostClientForHostId(target?.hostId ?? null);
  // A stable, harmless placeholder request while `target` is null - never
  // actually sent, since `enabled` (below) is `false` in that state; this
  // just keeps `useUsageSummaryForClient` fed a real request object
  // unconditionally, matching every other call site's "real args, gate
  // through `enabled`" shape rather than nulling an argument.
  const request = useMemo(
    () =>
      buildUsageSummaryRequest({
        windowDays: FILLER_WINDOW_DAYS,
        epicId: null,
        chatId: target?.chatId ?? null,
        window: target === null ? undefined : "epic",
        // This dialog has not been given the verdict-less cohort - it opens
        // from a chat tab, which has its own auth gating - so it keeps the
        // released "host picks the reader" behavior. Stated rather than
        // defaulted; see `buildUsageSummaryRequest`.
        plane: null,
        // A chat's usage is every owner's the viewer can read in it.
        owner: null,
      }),
    [target],
  );
  const query = useUsageSummaryForClient(
    client,
    request,
    target !== null,
    false,
  );

  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className={cn(
          "flex h-[min(80dvh,34rem)] w-[min(92vw,48rem)] min-w-0 flex-col overflow-hidden sm:max-w-3xl",
          USAGE_DIALOG_SHEET_CLASSES,
        )}
        data-phone-sheet=""
        // On touch its 28px controls and close get a finger-sized hit area.
        data-mobile-shell-touch-scope=""
        data-testid="chat-usage-dialog"
      >
        {target === null ? null : (
          <ChatUsageDialogScope target={target} query={query} />
        )}
      </DialogContent>
    </Dialog>
  );
}

/**
 * Provides the target task's open session to the dialog body when the dialog
 * sits outside `EpicSessionContext` (its normal mount at the app root), so
 * both the chat's mark and its noun resolve reactively.
 */
function ChatUsageDialogScope(props: {
  readonly target: ChatUsageDialogTarget;
  readonly query: UsageSummaryQueryResult;
}): ReactNode {
  const current = use(EpicSessionContext);
  const epicId = props.target.epicId ?? null;
  const sameCurrent =
    epicId !== null && current !== null && current.epicId === epicId;
  const registered = useOpenTaskHandle(sameCurrent ? null : epicId);
  const body = (
    <ChatUsageDialogBody target={props.target} query={props.query} />
  );
  if (sameCurrent || registered === null) return body;
  return <EpicSessionContext value={registered}>{body}</EpicSessionContext>;
}

function ChatUsageDialogBody(props: {
  readonly target: ChatUsageDialogTarget;
  readonly query: UsageSummaryQueryResult;
}): ReactNode {
  const { target, query } = props;
  const [drilldownOpen, setDrilldownOpen] = useState(false);
  const noun = chatNoun(useChatTitleKind(target.chatId));

  return (
    <UsageDialogFrame
      title={
        <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 align-middle">
          <TaskChatMark
            chat={{
              chatId: target.chatId,
              ownerUserId: target.ownerUserId ?? null,
              hostId: target.hostId,
            }}
            className="size-4"
            fallback={null}
          />
          <span className="min-w-0 truncate">Usage — {target.chatTitle}</span>
        </span>
      }
      description={`Cost and token usage for this ${noun}'s full history.`}
      headerControls={null}
      footer={null}
    >
      <ChatUsageDialogContent
        noun={noun}
        hostId={target.hostId}
        query={query}
        drilldownOpen={drilldownOpen}
        onDrilldownOpenChange={setDrilldownOpen}
      />
    </UsageDialogFrame>
  );
}

function ChatUsageDialogContent(props: {
  /** What the chat is called: "bot", "thread" or "agent". */
  readonly noun: string;
  readonly hostId: string;
  readonly query: UsageSummaryQueryResult;
  readonly drilldownOpen: boolean;
  readonly onDrilldownOpenChange: (open: boolean) => void;
}): ReactNode {
  const { query, drilldownOpen, onDrilldownOpenChange } = props;

  if (query.isLoading) return <UsageDialogSkeleton variant="chat" />;
  if (query.error !== null) {
    return (
      <UsageDialogErrorState
        error={query.error}
        onRetry={() => {
          if (showHostUpdateNeededForGesture(props.hostId)) return;
          redialHostForRetry(props.hostId);
          void query.refetch();
        }}
      />
    );
  }
  if (query.data === undefined) return <UsageDialogUnavailable />;

  const { summary, coverage, servedBy } = query.data;
  // Full-lifetime read: unlike the epic dialog's empty state there is no
  // wider window to offer, so no chips.
  if (summary.totals.factCount === 0) {
    return (
      <UsageDialogEmpty
        headline="No usage recorded"
        hint={`Turns in this ${props.noun} haven't reported any usage yet.`}
        // Same qualification the loaded branch's figure carries: on the local
        // plane "no usage" is a claim about this machine only.
        note={servedByScopeNote(servedBy, null)}
      >
        {null}
      </UsageDialogEmpty>
    );
  }
  // Gate on the array the drilldown actually renders, not on `factCount`:
  // `turnRows` is nullable on the wire, so a host that answers with facts
  // but no per-turn rows would otherwise offer a "Show 0 turns" toggle onto
  // an empty body.
  const turnRows = summary.turnRows ?? [];
  const hasTurnRows = turnRows.length > 0;

  return (
    <div className="flex flex-col gap-3">
      <UsageCostFigure
        totals={summary.totals}
        coverage={coverage}
        servedBy={servedBy}
        // The host dimension is irrelevant at this scope: an epic's (or a
        // chat's) work is the same work wherever it ran.
        hostScopeName={null}
        size="default"
      />
      {hasTurnRows ? (
        <Collapsible open={drilldownOpen} onOpenChange={onDrilldownOpenChange}>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="w-fit"
              data-testid="chat-usage-drilldown-toggle"
            >
              <ChevronDown
                className={cn(
                  "size-3.5 transition-transform",
                  drilldownOpen && "rotate-180",
                )}
              />
              {drilldownOpen ? "Hide" : "Show"} {turnRows.length} turn
              {turnRows.length === 1 ? "" : "s"}
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="pt-2">
            <UsageTurnDrilldown
              rows={turnRows}
              truncated={summary.turnRowsTruncated}
            />
          </CollapsibleContent>
        </Collapsible>
      ) : null}
    </div>
  );
}
