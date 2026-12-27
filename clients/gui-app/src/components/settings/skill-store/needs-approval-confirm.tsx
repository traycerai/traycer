import type { ReactNode } from "react";
import { Sparkles, XIcon } from "lucide-react";
import { MutedAgentSpinner } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { keepNoticesAbove } from "@/components/ui/notice-clearance";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { skillName } from "@/lib/skill-store/skill-store-answers";
import {
  NO_OWN_HOST_FOR_AGENT_REVIEW,
  competingChangePhrase,
  formatNaturalList,
  possessive,
  waitingSkillSummary,
} from "@/lib/skill-store/skill-store-words";
import {
  countingAlready,
  partitionWaitingRows,
  type BulkConfirmKind,
  type CustomizedUpdate,
  type PartitionedRows,
} from "./needs-approval-model";
import { declinedWhereMade, takenBackLines } from "./skill-dialog-words";
import type { WaitingRow } from "./skill-list-model";
import { unavailableAria } from "./unavailable-aria";
import { useFocusAfterClose } from "./use-focus-after-close";

interface BulkConfirmSpec {
  readonly title: string;
  readonly primaryLabel: string | null;
  readonly primaryTargets: readonly WaitingRow[];
  readonly competing: readonly WaitingRow[];
  readonly customizedCallouts: readonly CustomizedUpdate[];
  /** What declining takes back where it counts already, a line for each place. */
  readonly takesBack: readonly string[];
  readonly summaryLead: string | null;
  readonly summaryRows: readonly WaitingRow[];
}

function acceptConfirmPrimary(
  rows: readonly WaitingRow[],
  parts: PartitionedRows,
): {
  readonly label: string | null;
  readonly targets: readonly WaitingRow[];
} {
  if (parts.competing.length === 0) {
    return {
      label:
        rows.length === 1
          ? "Replace & approve"
          : `Replace & approve all ${String(rows.length)}`,
      targets: rows,
    };
  }
  if (parts.unambiguous.length === 0) {
    return { label: null, targets: [] };
  }
  const verb =
    parts.customizedUpdates.length > 0 ? "Replace & approve" : "Approve";
  return {
    label: `${verb} ${String(parts.unambiguous.length)}, skip ${String(parts.competing.length)}`,
    targets: parts.unambiguous,
  };
}

function declineConfirmPrimary(rows: readonly WaitingRow[]): string {
  const count = rows.flatMap(({ changes }) => changes).length;
  return count === 2 ? "Decline both" : `Decline all ${String(count)}`;
}

function bulkConfirmSummary(
  kind: BulkConfirmKind,
  parts: PartitionedRows,
): {
  readonly lead: string | null;
  readonly rows: readonly WaitingRow[];
} {
  if (kind === "decline") {
    if (parts.unambiguous.length === 0) return { lead: null, rows: [] };
    return {
      lead: parts.competing.length > 0 ? "Also declining:" : "Declining:",
      rows: parts.unambiguous,
    };
  }
  if (parts.competing.length > 0 && parts.unambiguous.length > 0) {
    return { lead: "Ready to approve now:", rows: parts.unambiguous };
  }
  if (parts.competing.length === 0 && parts.straightforward.length > 0) {
    return { lead: "Also approving:", rows: parts.straightforward };
  }
  return { lead: null, rows: [] };
}

function bulkConfirmSpec(
  kind: BulkConfirmKind,
  rows: readonly WaitingRow[],
): BulkConfirmSpec {
  const parts = partitionWaitingRows(rows);
  const summary = bulkConfirmSummary(kind, parts);
  const [row] = rows;
  if (kind === "decline" && rows.length === 1 && row.changes.length === 1)
    return {
      title: `Decline ${skillName(row.skill)}?`,
      primaryLabel: "Decline",
      primaryTargets: rows,
      competing: [],
      customizedCallouts: [],
      takesBack: [declinedWhereMade(row.skill, row.changes[0])],
      summaryLead: null,
      summaryRows: [],
    };
  if (kind === "decline") {
    return {
      title: "Decline selected changes?",
      primaryLabel: declineConfirmPrimary(rows),
      primaryTargets: rows,
      competing: parts.competing,
      customizedCallouts: [],
      takesBack: takenBackLines(rows.flatMap(countingAlready)),
      summaryLead: summary.lead,
      summaryRows: summary.rows,
    };
  }
  const primary = acceptConfirmPrimary(rows, parts);
  let title = "Approve selected changes?";
  if (parts.competing.length === 0) {
    title =
      rows.length === 1
        ? "Approve 1 selected change?"
        : `Approve ${String(rows.length)} selected changes?`;
  }
  return {
    title,
    primaryLabel: primary.label,
    primaryTargets: primary.targets,
    competing: parts.competing,
    customizedCallouts: parts.customizedUpdates,
    takesBack: [],
    summaryLead: summary.lead,
    summaryRows: summary.rows,
  };
}

/** Asked before a press on several skills drops or replaces something. */
export function BulkSettleConfirmDialog(props: {
  readonly kind: BulkConfirmKind;
  readonly personal: boolean;
  readonly rows: readonly WaitingRow[];
  readonly pending: boolean;
  readonly agentHidden: boolean;
  readonly agentAvailable: boolean;
  readonly onReviewWithAgent: () => void;
  readonly onConfirm: (targets: readonly WaitingRow[]) => void;
  readonly onClose: () => void;
}): ReactNode {
  const spec = bulkConfirmSpec(props.kind, props.rows);
  const noComputerReason =
    !props.pending && !props.agentAvailable
      ? NO_OWN_HOST_FOR_AGENT_REVIEW
      : null;
  const focusAfterClose = useFocusAfterClose(null, null);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !props.pending) props.onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={focusAfterClose}
        layout="banded"
        showCloseButton={false}
        aria-describedby={undefined}
        className="flex max-h-[min(86dvh,calc(100dvh-2rem),calc(var(--spacing-safe-dvh)-var(--spacing-safe-bottom)))] w-[min(92vw,34rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,34rem,var(--safe-area-width))]"
      >
        <div className="flex min-w-0 shrink-0 items-start gap-2.5 py-3 ps-5 pe-3">
          <DialogTitle className="min-w-0 flex-1">{spec.title}</DialogTitle>
          <DialogClose asChild>
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              disabled={props.pending}
              aria-label="Close"
            >
              <XIcon />
            </Button>
          </DialogClose>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 pb-4">
          {spec.competing.map((row) => (
            <Told
              key={row.skill.skillId}
              name={skillName(row.skill)}
              body={competingWords(props.kind, row)}
            />
          ))}
          {spec.customizedCallouts.map(({ row, source }) => (
            <Told
              key={row.skill.skillId}
              name={skillName(row.skill)}
              body={
                props.personal
                  ? `Approving replaces your edits with ${possessive(source)} version.`
                  : `Approving replaces your team's edits with ${possessive(source)} version.`
              }
            />
          ))}
          {spec.takesBack.map((line) => (
            <p key={line} className="text-ui-sm text-pretty">
              {line}
            </p>
          ))}
          {spec.summaryLead === null ? null : (
            <p className="text-ui-sm text-muted-foreground">
              {spec.summaryLead}{" "}
              {formatNaturalList(
                spec.summaryRows.map((row) =>
                  waitingSkillSummary(row.skill, row.changes),
                ),
              )}
              .
            </p>
          )}
        </div>
        <DialogFooter
          ref={keepNoticesAbove}
          className="flex-row flex-wrap items-center justify-end gap-2"
        >
          <Button
            type="button"
            variant="ghost"
            disabled={props.pending}
            onClick={props.onClose}
          >
            Cancel
          </Button>
          {props.agentHidden ? null : (
            <TooltipWrapper
              label={noComputerReason}
              side="top"
              sideOffset={undefined}
              align="center"
            >
              <Button
                type="button"
                variant="outline"
                disabled={props.pending}
                {...unavailableAria(noComputerReason)}
                className="aria-disabled:cursor-default aria-disabled:opacity-50"
                onClick={props.onReviewWithAgent}
              >
                <Sparkles className="size-3.5" aria-hidden />
                Review with an agent
              </Button>
            </TooltipWrapper>
          )}
          {spec.primaryLabel === null ? null : (
            <Button
              type="button"
              disabled={props.pending}
              onClick={() => props.onConfirm(spec.primaryTargets)}
            >
              {props.pending ? <MutedAgentSpinner /> : null}
              {spec.primaryLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A skill that takes more than a yes or no, and why. */
function Told(props: {
  readonly name: string;
  readonly body: string;
}): ReactNode {
  return (
    <p className="text-ui-sm text-pretty">
      <span className="font-medium">{props.name}.</span> {props.body}
    </p>
  );
}

function competingWords(kind: BulkConfirmKind, row: WaitingRow): string {
  const { skill, changes } = row;
  if (changes.length === 2) {
    const first = competingChangePhrase(skill, changes[0]);
    const second = competingChangePhrase(skill, changes[1]);
    return kind === "accept"
      ? `Both ${first} and ${second} need approval. Choose one or merge them first.`
      : `Declining drops both ${first} and ${second}.`;
  }
  return kind === "accept"
    ? `${String(changes.length)} competing changes need approval. Choose one or merge them first.`
    : `Declining drops all ${String(changes.length)} changes to this skill.`;
}
