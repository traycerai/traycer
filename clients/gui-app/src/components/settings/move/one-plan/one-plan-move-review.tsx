import { useState, type ReactNode } from "react";
import {
  Blocks,
  Check,
  ChevronDown,
  ChevronUp,
  Cloud,
  KeyRound,
  Minus,
  Laptop,
  Network,
  Plug,
  Plus,
  Sparkles,
  SquareTerminal,
  Users,
} from "lucide-react";
import {
  AFTER_THE_MOVE,
  PLAN_CHANGED_NOTICE,
  REPLACED_CURRENT_COLUMN,
  REPLACED_SETTING_COLUMN,
  type MoveReview,
  type MoveReviewDestination,
  type MoveReviewGroup,
  type MoveReviewName,
  type MoveReviewReplacedRow,
  type MoveReviewSection,
} from "@/components/settings/move/one-plan/move-review-model";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function OnePlanMoveDialogFrame(props: {
  readonly children: ReactNode;
  readonly onClose: () => void;
}): ReactNode {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <DialogContent
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,42rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,42rem,var(--safe-area-width))]"
        data-testid="one-plan-move-dialog"
      >
        {props.children}
      </DialogContent>
    </Dialog>
  );
}

export function MoveIntro(props: {
  readonly lines: readonly string[];
}): ReactNode {
  return props.lines.map((line) => (
    <p key={line} className="text-ui-sm wrap-anywhere">
      {line}
    </p>
  ));
}

export function OnePlanMoveReviewView(props: {
  readonly review: MoveReview;
  readonly destination: MoveReviewDestination;
  readonly staleNotice: boolean;
  readonly confirmPending: boolean;
  readonly confirmDisabled: boolean;
  readonly confirmError: string | null;
  readonly extraContent: ReactNode;
  /** The warning mark that opens what a team receives, at the start of the footer line. */
  readonly footerWarning: ReactNode;
  readonly onBack: (() => void) | null;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}): ReactNode {
  const {
    review,
    destination,
    staleNotice,
    confirmPending,
    confirmDisabled,
    confirmError,
    extraContent,
    footerWarning,
    onBack,
    onClose,
    onConfirm,
  } = props;
  const cannotConfirm = confirmPending || confirmDisabled;

  return (
    <>
      <DialogHeader>
        <div className="flex items-center gap-3">
          <DestinationHeaderTile destination={destination} />
          <div className="min-w-0 flex-1">
            <DialogTitle className="wrap-anywhere">{review.title}</DialogTitle>
            {review.subtitle === null ? null : (
              <DialogDescription className="wrap-anywhere">
                {review.subtitle}
              </DialogDescription>
            )}
          </div>
        </div>
      </DialogHeader>
      <div
        className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-5 py-4"
        data-testid="one-plan-move-review-body"
      >
        {staleNotice ? (
          <p
            role="status"
            className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-ui-sm text-warning-foreground"
            data-testid="one-plan-move-stale-banner"
          >
            {PLAN_CHANGED_NOTICE}
          </p>
        ) : null}
        <MoveIntro lines={review.intro} />
        {review.sections.map((section) => (
          <ReviewSectionCard key={sectionKey(section)} section={section} />
        ))}
        {extraContent}
        {confirmError !== null ? (
          <p
            role="alert"
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-ui-sm text-destructive"
            data-testid="one-plan-move-error"
          >
            {confirmError}
          </p>
        ) : null}
      </div>
      <DialogFooter className="sm:items-center sm:justify-between">
        {/* One line, once: it describes the dialog when no subtitle does. */}
        {review.subtitle === null ? (
          <DialogDescription
            className="sm:mr-auto"
            data-testid="one-plan-move-footer-note"
          >
            {footerWarning}
            {review.footer}
          </DialogDescription>
        ) : (
          <span
            className="text-ui-xs text-muted-foreground sm:mr-auto"
            data-testid="one-plan-move-footer-note"
          >
            {footerWarning}
            {review.footer}
          </span>
        )}
        <div className="flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={confirmPending}
            data-testid={
              onBack !== null ? "one-plan-move-back" : "one-plan-move-cancel"
            }
            onClick={onBack ?? onClose}
          >
            {onBack !== null ? "Back" : "Not now"}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={cannotConfirm}
            data-testid="one-plan-move-confirm"
            onClick={() => {
              if (cannotConfirm) return;
              onConfirm();
            }}
          >
            {confirmPending ? (
              <AgentSpinningDots
                className={undefined}
                testId="one-plan-move-confirm-spinner"
                variant={undefined}
              />
            ) : null}
            {review.confirmLabel}
          </Button>
        </div>
      </DialogFooter>
    </>
  );
}

function DestinationHeaderTile(props: {
  readonly destination: MoveReviewDestination;
}): ReactNode {
  switch (props.destination.kind) {
    case "local":
      return (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-info/10 text-info-foreground">
          <Laptop className="size-4" aria-hidden="true" />
        </span>
      );
    case "personal":
      return (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
          <Cloud className="size-4" aria-hidden="true" />
        </span>
      );
    case "team":
      return (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/8 text-foreground">
          <Users className="size-4" aria-hidden="true" />
        </span>
      );
  }
}

function sectionKey(section: MoveReviewSection): string {
  switch (section.kind) {
    case "remote_access":
    case "replaced":
      return section.kind;
    case "lost_skills":
    case "gain":
    case "same":
      return `${section.kind}:${section.title}`;
    case "stay":
    case "move":
    case "keep":
    case "depart":
      return `${section.kind}:${section.heading}`;
  }
}

const COLLAPSIBLE_LIST_PREVIEW = 5;

function ReviewSectionCard(props: {
  readonly section: MoveReviewSection;
}): ReactNode {
  const { section } = props;
  switch (section.kind) {
    case "remote_access": {
      const changed = section.before !== section.after;
      return (
        <section
          className="rounded-xl border border-border/60 bg-foreground/3 p-3.5"
          data-testid="one-plan-move-section-remote-access"
        >
          <div className="flex items-start gap-3">
            <Network
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-ui-sm font-medium text-foreground">
                Who can reach this host
              </span>
              <span className="text-ui-xs text-muted-foreground">
                {section.before}
                {" → "}
                <span
                  className={
                    changed ? "font-medium text-foreground" : undefined
                  }
                >
                  {section.after}
                </span>
              </span>
            </div>
          </div>
        </section>
      );
    }
    case "replaced":
      return (
        <section
          className="shrink-0 overflow-hidden rounded-xl border border-border/60 bg-foreground/3"
          data-testid="one-plan-move-section-replaced"
        >
          <div className="border-b border-border/60 bg-foreground/5 px-3.5 py-2">
            <div className="text-ui-xs font-medium text-foreground">
              {section.heading}
            </div>
            <p className="text-ui-xs text-muted-foreground">
              {section.description}
            </p>
          </div>
          <div className="grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 border-b border-border/50 bg-foreground/3 px-3.5 py-1.5 text-ui-xs font-medium text-muted-foreground">
            <span>{REPLACED_SETTING_COLUMN}</span>
            <span>{REPLACED_CURRENT_COLUMN}</span>
            <span>{AFTER_THE_MOVE}</span>
          </div>
          <div className="divide-y divide-border/50">
            {section.rows.map((row) => (
              <ReplacedRowView key={row.id} row={row} />
            ))}
          </div>
        </section>
      );
    case "lost_skills":
      return (
        <SummaryNamesCard
          testId="one-plan-move-section-lost-skills"
          icon={
            <Minus
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          }
          title={section.title}
          names={section.names}
        />
      );
    case "gain":
      return (
        <SummaryNamesCard
          testId="one-plan-move-section-gain"
          icon={
            <Plus
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          }
          title={section.title}
          names={section.names}
        />
      );
    case "stay":
      if (section.groups.length === 0) return null;
      return (
        <section
          className="shrink-0 overflow-hidden rounded-xl border border-border/60 bg-foreground/3"
          data-testid="one-plan-move-section-stay"
        >
          <div className="border-b border-border/60 bg-foreground/5 px-3.5 py-2">
            <div className="text-ui-xs font-medium text-foreground">
              {section.heading}
            </div>
            <p className="text-ui-xs text-muted-foreground">
              {section.description}
            </p>
          </div>
          <div className="divide-y divide-border/50">
            {section.groups.map((group) => (
              <ReviewGroupRow key={group.id} group={group} />
            ))}
          </div>
        </section>
      );
    case "same":
      return (
        <SummaryNamesCard
          testId="one-plan-move-section-same"
          icon={
            <Check
              className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
          }
          title={section.title}
          names={section.names}
        />
      );
    case "move":
    case "keep":
    case "depart":
      if (section.groups.length === 0 && section.note === null) return null;
      return (
        <section
          className="shrink-0 overflow-hidden rounded-xl border border-border/60 bg-foreground/3"
          data-testid={`one-plan-move-section-${section.kind}`}
        >
          <div className="border-b border-border/60 bg-foreground/5 px-3.5 py-2 text-ui-xs font-medium text-muted-foreground">
            {section.heading}
          </div>
          {section.note !== null ? (
            <p
              className="border-b border-border/50 px-3.5 py-2 text-ui-xs text-muted-foreground"
              data-testid="one-plan-move-offline-note"
            >
              {section.note}
            </p>
          ) : null}
          {section.groups.length > 0 ? (
            <div className="divide-y divide-border/50">
              {section.groups.map((group) => (
                <ReviewGroupRow key={group.id} group={group} />
              ))}
            </div>
          ) : null}
        </section>
      );
  }
}

function ReplacedRowView(props: {
  readonly row: MoveReviewReplacedRow;
}): ReactNode {
  const { row } = props;
  return (
    <div className="grid grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 px-3.5 py-2.5 text-ui-xs">
      <span className="min-w-0 font-mono break-words text-foreground select-text">
        {row.label}
      </span>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-mono break-all whitespace-pre-wrap text-muted-foreground line-through select-text">
          {row.before}
        </span>
        {row.beforeDetail !== null ? (
          <span className="text-muted-foreground select-text">
            {row.beforeDetail}
          </span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="font-mono font-medium break-all whitespace-pre-wrap text-foreground select-text">
          {row.after}
        </span>
        {row.afterDetail !== null ? (
          <span className="text-muted-foreground select-text">
            {row.afterDetail}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A short list is written out. A longer one is a line of its first names until
 * it is opened, and then scrolls inside its own card, so a host with a hundred
 * skills never pushes the rest of the review out of reach.
 */
function NameList(props: {
  readonly names: readonly MoveReviewName[];
}): ReactNode {
  const { names } = props;
  const [expanded, setExpanded] = useState(false);
  if (names.length <= COLLAPSIBLE_LIST_PREVIEW)
    return <NameRows names={names} />;
  const preview = names.slice(0, COLLAPSIBLE_LIST_PREVIEW);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5">
      {expanded ? (
        <div className="max-h-[min(35dvh,16rem)] w-full overflow-y-auto">
          <NameRows names={names} />
        </div>
      ) : (
        <span className="text-ui-xs leading-relaxed text-muted-foreground wrap-anywhere">
          {preview.map((entry) => entry.name).join(", ")}
          {` and ${String(names.length - preview.length)} more`}
        </span>
      )}
      <Button
        type="button"
        variant="outline"
        size="xs"
        aria-expanded={expanded}
        onClick={() => setExpanded((current) => !current)}
      >
        {expanded ? "Hide list" : `Show all ${String(names.length)}`}
        {expanded ? (
          <ChevronUp className="size-3.5 shrink-0" aria-hidden="true" />
        ) : (
          <ChevronDown className="size-3.5 shrink-0" aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}

function NameRows(props: {
  readonly names: readonly MoveReviewName[];
}): ReactNode {
  return (
    <ul className="grid w-full grid-cols-[repeat(auto-fill,minmax(min(100%,10.5rem),1fr))] gap-x-4 gap-y-1.5 text-ui-xs">
      {props.names.map((entry, index) => (
        // Two accounts can carry one label, so the name alone is no key.
        <li
          key={`${String(index)}:${entry.name}`}
          className="flex min-w-0 flex-col"
        >
          <span className="wrap-anywhere text-foreground/80 select-text">
            {entry.name}
          </span>
          {entry.detail === null ? null : (
            <span className="wrap-anywhere text-muted-foreground">
              {entry.detail}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function SummaryNamesCard(props: {
  readonly testId: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly names: readonly MoveReviewName[];
}): ReactNode {
  return (
    <section
      className="rounded-xl border border-border/60 bg-foreground/3 p-3.5"
      data-testid={props.testId}
    >
      <div className="flex items-start gap-3">
        {props.icon}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-ui-sm font-medium text-foreground">
            {props.title}
          </span>
          <NameList names={props.names} />
        </div>
      </div>
    </section>
  );
}

function ReviewGroupRow(props: { readonly group: MoveReviewGroup }): ReactNode {
  const { group } = props;
  return (
    <div className="flex items-start gap-3 px-3.5 py-2.5">
      <GroupIcon id={group.id} />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="text-ui-sm font-medium wrap-anywhere text-foreground select-text">
          {group.title}
        </span>
        {group.names.length > 0 ? <NameList names={group.names} /> : null}
        {group.detail !== null ? (
          <span className="text-ui-xs text-muted-foreground select-text">
            {group.detail}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function GroupIcon(props: { readonly id: string }): ReactNode {
  const cls = "mt-0.5 size-4 shrink-0 text-muted-foreground";
  if (
    props.id === "variable" ||
    props.id === "shell" ||
    props.id === "provider_env"
  )
    return <SquareTerminal className={cls} aria-hidden="true" />;
  if (props.id === "connector" || props.id === "machine_connector")
    return <Plug className={cls} aria-hidden="true" />;
  if (props.id === "skill")
    return <Sparkles className={cls} aria-hidden="true" />;
  if (props.id === "provider_auto_judge" || props.id.includes("auto_judge"))
    return <KeyRound className={cls} aria-hidden="true" />;
  return <Blocks className={cls} aria-hidden="true" />;
}
