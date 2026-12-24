import { useRef } from "react";
import { Check, FilePenLine, X } from "lucide-react";
import type { ChatFileEditApprovalState } from "@traycer/protocol/host/agent/gui/subscribe";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  PENDING_CARD_HIGHLIGHT_CLASSNAME,
  useRestartHighlightPulse,
} from "@/components/chat/chat-navigation-highlight";
import {
  INDIVIDUAL_APPROVAL_MARKER,
  bulkAnswerLabel,
  individualApprovalCountLine,
} from "@/components/chat/segments/approval-card-disclosure";
import {
  fileEditApprovalHeading,
  fileEditBadgeLabel,
} from "@traycer/protocol/host/agent/gui/approval-text";
import { bareToolName } from "@traycer/protocol/host/agent/gui/activity-step-label";
import { ApprovalDisplayFacts } from "@/components/chat/segments/composer-slot-approval-queue";
import {
  approvalNeedsIndividualDecision,
  bulkApprovableFileEditApprovals,
} from "@/components/epic-canvas/renderers/chat-approval-visibility";
import { COURIER_BOT_BUBBLE } from "@/components/courier/courier-cards";
import { cn } from "@/lib/utils";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
interface ComposerSlotFileEditApprovalQueueProps {
  readonly approvals: ReadonlyArray<ChatFileEditApprovalState>;
  readonly canAct: boolean;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly highlightedApprovalId: string | null;
  readonly highlightedGeneration?: number;
}

/**
 * Every pending file-edit approval, one row each.
 *
 * "Allow all" leaves out a row stamped `cautious` - an edit a user's ask rule
 * forced to a person - and the header says how many it left, exactly as the
 * command queue does. "Deny all" takes them with the rest.
 */
export function ComposerSlotFileEditApprovalQueue(
  props: ComposerSlotFileEditApprovalQueueProps,
) {
  const count = props.approvals.length;
  if (count === 0) return null;
  const showBulk = count >= 2;
  const bulkApprovable = bulkApprovableFileEditApprovals(props.approvals);
  const individualCount = count - bulkApprovable.length;
  return (
    <div
      // A request the agent is blocked on is a bot bubble, as every request
      // is (`RequestShell`).
      className={cn("flex flex-col gap-2 text-ui-sm", COURIER_BOT_BUBBLE)}
      data-testid="file-edit-approval-prompt"
    >
      <div className="flex flex-wrap items-center gap-2">
        <FilePenLine
          className="size-3.5 shrink-0 text-warning-foreground"
          aria-hidden
        />
        <span className="select-none font-medium text-warning-foreground text-ui-xs">
          {fileEditQuestion(props.approvals)}
        </span>
        {showBulk ? (
          <>
            <span aria-hidden className="text-muted-foreground/40">
              ·
            </span>
            <span className="text-ui-xs text-muted-foreground">
              {count} pending
            </span>
            {individualCount > 0 ? (
              <>
                <span aria-hidden className="text-muted-foreground/40">
                  ·
                </span>
                <span
                  className="text-ui-xs text-muted-foreground"
                  data-testid="file-edit-approval-individual-count"
                >
                  {individualApprovalCountLine(individualCount)}
                </span>
              </>
            ) : null}
          </>
        ) : null}
      </div>
      <div className="flex flex-col divide-y divide-border/30">
        {props.approvals.map((approval) => (
          <FileEditApprovalRow
            key={approval.approvalId}
            approval={approval}
            canAct={props.canAct}
            onDecision={props.onDecision}
            navigationHighlighted={
              props.highlightedApprovalId === approval.approvalId
            }
            highlightGeneration={props.highlightedGeneration ?? 0}
            leftOutOfApproveAll={
              showBulk ? approvalNeedsIndividualDecision(approval) : false
            }
          />
        ))}
      </div>
      {showBulk ? (
        // After the rows it answers: the widest answer comes once they are read.
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border/30 pt-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!props.canAct}
            onClick={() => {
              for (const approval of props.approvals) {
                props.onDecision(approval.approvalId, false);
              }
            }}
          >
            <X className="size-3.5" aria-hidden />
            {bulkAnswerLabel("Deny", count, count)}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!props.canAct || bulkApprovable.length === 0}
            onClick={() => {
              for (const approval of bulkApprovable) {
                props.onDecision(approval.approvalId, true);
              }
            }}
          >
            <Check className="size-3.5" aria-hidden />
            {bulkAnswerLabel("Allow", bulkApprovable.length, count)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** Asks about as many files as the card lists, by what is done to them all. */
function fileEditQuestion(
  approvals: ReadonlyArray<ChatFileEditApprovalState>,
): string {
  const files = new Set(approvals.flatMap((approval) => approval.paths)).size;
  const [operation, ...others] = new Set(
    approvals.map((approval) => approval.operation),
  );
  const only = others.length === 0 ? operation : null;
  if (only === "create" || only === "delete") {
    const verb = only === "create" ? "creating" : "deleting";
    return files > 1
      ? `Allow ${verb} ${files} files?`
      : `Allow ${verb} this file?`;
  }
  const noun = only === "edit" ? "edit" : "change";
  if (files > 1) return `Allow ${noun}s to ${files} files?`;
  return approvals.length > 1 ? `Allow these ${noun}s?` : `Allow this ${noun}?`;
}

interface FileEditApprovalRowProps {
  readonly approval: ChatFileEditApprovalState;
  readonly canAct: boolean;
  readonly onDecision: (approvalId: string, approved: boolean) => void;
  readonly navigationHighlighted: boolean;
  readonly highlightGeneration: number;
  /** "Allow all" is showing and skips this row (`cautious`). */
  readonly leftOutOfApproveAll: boolean;
}

function FileEditApprovalRow(props: FileEditApprovalRowProps) {
  const rowRef = useRef<HTMLDivElement | null>(null);
  useRestartHighlightPulse(
    props.navigationHighlighted,
    props.highlightGeneration,
    rowRef,
  );
  return (
    <div
      ref={rowRef}
      data-approval-id={props.approval.approvalId}
      data-navigation-highlighted={
        props.navigationHighlighted ? "true" : undefined
      }
      data-navigation-highlight-generation={
        props.navigationHighlighted
          ? String(props.highlightGeneration)
          : undefined
      }
      className={cn(
        "flex min-w-0 flex-col gap-1.5 rounded-sm py-2 first:pt-0 last:pb-0 transition-[background-color,box-shadow] duration-300",
        props.navigationHighlighted && PENDING_CARD_HIGHLIGHT_CLASSNAME,
      )}
    >
      <FileEditApprovalDetails
        toolName={props.approval.toolName}
        operation={props.approval.operation}
        headline={fileEditApprovalHeading(props.approval)}
        paths={props.approval.paths}
        displayFacts={props.approval.displayFacts ?? []}
      />
      {props.leftOutOfApproveAll ? (
        <p
          className="m-0 text-ui-xs text-muted-foreground"
          data-testid="file-edit-approval-individual-marker"
        >
          {INDIVIDUAL_APPROVAL_MARKER}
        </p>
      ) : null}
      <div className="flex items-center justify-end gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!props.canAct}
          onClick={() => {
            props.onDecision(props.approval.approvalId, false);
          }}
        >
          <X className="size-3.5" aria-hidden />
          Deny
        </Button>
        <Button
          type="button"
          size="sm"
          variant="default"
          disabled={!props.canAct}
          onClick={() => {
            props.onDecision(props.approval.approvalId, true);
          }}
        >
          <Check className="size-3.5" aria-hidden />
          Allow
        </Button>
      </div>
    </div>
  );
}

/**
 * A file-edit approval's body: the tool and the operation, the heading when
 * the caller does not title it, the paths and the card's facts. The blocking
 * queue row and the permission request card both draw it.
 */
export function FileEditApprovalDetails(props: {
  readonly toolName: string | null;
  readonly operation: string;
  readonly headline: string | null;
  readonly paths: ReadonlyArray<string>;
  readonly displayFacts: NonNullable<ChatFileEditApprovalState["displayFacts"]>;
}) {
  const toolName =
    props.toolName === null ? null : bareToolName(props.toolName);
  const badge = fileEditBadgeLabel(props.operation, toolName);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {toolName === null || badge === toolName ? null : (
          <span className="font-mono text-code text-foreground/80">
            {toolName}
          </span>
        )}
        <Badge
          variant="outline"
          className={cn("h-4", operationBadgeClassName(props.operation))}
          size="sm"
        >
          {badge}
        </Badge>
      </div>
      {props.headline === null ? null : (
        <p className="m-0 text-foreground/85">{props.headline}</p>
      )}
      {props.paths.length > 0 ? (
        <ul className="m-0 flex min-w-0 flex-col gap-1 p-0">
          {props.paths.map((filePath) => (
            <TooltipWrapper
              key={filePath}
              label={filePath}
              side="top"
              sideOffset={undefined}
              align={undefined}
            >
              <li className="min-w-0 truncate rounded-sm bg-canvas/70 px-2 py-1 font-mono text-code text-canvas-foreground/80">
                {filePath}
              </li>
            </TooltipWrapper>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-muted-foreground">No file paths reported.</p>
      )}
      {props.displayFacts.length > 0 ? (
        <ApprovalDisplayFacts facts={props.displayFacts} />
      ) : null}
    </>
  );
}

function operationBadgeClassName(operation: string): string {
  if (operation === "create") {
    return "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (operation === "delete") {
    return "border-destructive/30 bg-destructive/10 text-destructive";
  }
  return "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300";
}
