import { MODEL_KEY_ROW_PREFIX } from "@traycer/protocol/environment/move-plan";
import {
  useId,
  useRef,
  useState,
  useLayoutEffect,
  type ReactNode,
} from "react";
import {
  PLAN_CHANGED_NOTICE,
  type MoveReview,
  type MoveReviewGroup,
  type MoveReviewReplacedRow,
  type MoveReviewSection,
} from "./move-review-model";
import { Plug, Sparkles, TerminalSquare } from "lucide-react";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { cn } from "@/lib/utils";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";

export function OnePlanMoveDialogFrame(props: {
  readonly moving: boolean;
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
        showCloseButton={!props.moving}
        layout="banded"
        className="flex max-h-[min(85dvh,44rem)] w-[min(92vw,42rem,var(--safe-area-width))] flex-col overflow-hidden sm:max-w-[min(92vw,42rem,var(--safe-area-width))] has-data-move-review:max-h-[min(92dvh,var(--spacing-safe-dvh))] has-data-move-review:w-full has-data-move-review:sm:max-w-[min(37.5rem,var(--safe-area-width))] max-[28rem]:has-data-move-review:top-auto max-[28rem]:has-data-move-review:bottom-0 max-[28rem]:has-data-move-review:overflow-visible max-[28rem]:has-data-move-review:max-w-[var(--safe-area-width)] max-[28rem]:has-data-move-review:translate-y-0"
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
  return (
    <>
      {props.lines.map((line) => (
        <p key={line} className="text-ui-sm wrap-anywhere">
          {line}
        </p>
      ))}
    </>
  );
}

interface ReviewChoices {
  readonly ids: ReadonlySet<string>;
  readonly change: (id: string, keep: boolean) => void;
}

export function OnePlanMoveReviewView(props: {
  readonly review: MoveReview;
  readonly choices: ReviewChoices;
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
    choices,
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
  const hasDescription = review.subtitle !== null || review.intro.length > 0;
  const FooterNote = hasDescription ? "span" : DialogDescription;

  return (
    <>
      <header
        data-move-review=""
        className="flex shrink-0 flex-col gap-1 px-5 pt-5 pr-12 sm:pl-6"
      >
        <DialogTitle size="lg" className="wrap-anywhere">
          {review.title}
        </DialogTitle>
        {hasDescription ? (
          <DialogDescription className="wrap-anywhere text-pretty">
            {[review.subtitle, ...review.intro].filter(Boolean).join(" ")}
          </DialogDescription>
        ) : null}
      </header>
      <div
        className="flex min-h-0 flex-col gap-5 overflow-y-auto px-5 py-5 sm:px-6"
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
        {review.sections.map((section) => (
          <ReviewSectionCard
            key={section.kind}
            section={section}
            choices={choices}
            disabled={confirmPending}
          />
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
      {/* The phone footer paints through the bottom corners of the sheet. */}
      <div className="contents max-[28rem]:block max-[28rem]:shrink-0 max-[28rem]:bg-popover">
        <DialogFooter className="flex-col sm:items-center sm:justify-between max-[28rem]:rounded-b-none">
          <FooterNote
            className="text-ui-xs text-muted-foreground sm:mr-auto"
            data-testid="one-plan-move-footer-note"
          >
            {footerWarning}
            {review.footer}
          </FooterNote>
          <div className="flex min-w-0 items-center justify-end gap-2 max-[28rem]:pb-safe-bottom">
            <Button
              type="button"
              variant="outline"
              size="default-touch"
              className="min-w-0 max-sm:flex-1"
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
              size="default-touch"
              className="min-w-0 max-sm:flex-1"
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
              <span className="truncate">{review.confirmLabel}</span>
            </Button>
          </div>
        </DialogFooter>
      </div>
    </>
  );
}

function Card(props: {
  kind: MoveReviewSection["kind"];
  title: string;
  children: ReactNode;
}): ReactNode {
  return (
    <section
      className="flex shrink-0 flex-col gap-2 wrap-anywhere"
      data-testid={`one-plan-move-section-${props.kind.replace("_", "-")}`}
    >
      <h3 className="font-semibold">{props.title}</h3>
      <div className="divide-y overflow-hidden rounded-xl border">
        {props.children}
      </div>
    </section>
  );
}

function ReviewSectionCard(props: {
  readonly section: MoveReviewSection;
  readonly choices: ReviewChoices;
  readonly disabled: boolean;
}): ReactNode {
  const { section, choices, disabled } = props;
  switch (section.kind) {
    case "remote_access":
      return (
        <Card kind={section.kind} title="Who can reach this computer">
          <div className="flex items-center gap-3 px-3.5 py-3">
            <span className="text-muted-foreground">{section.before}</span>→
            <span className="font-semibold">{section.after}</span>
          </div>
        </Card>
      );
    case "choices":
      return (
        <Card kind={section.kind} title={"Different in " + section.destination}>
          {section.rows.map((row) => (
            <VariableChoice
              key={row.id}
              row={row}
              computer={section.computer}
              choices={choices}
              disabled={disabled}
            />
          ))}
        </Card>
      );
    case "replaced":
      return (
        <Card kind={section.kind} title={section.heading}>
          <table className="w-full table-fixed text-left">
            <thead className="bg-foreground/3 text-ui-xs text-muted-foreground">
              <tr className="*:px-3 *:py-2 *:font-medium">
                <th>Setting</th>
                <th>Now</th>
                <th>After the move</th>
              </tr>
            </thead>
            <tbody className="divide-y select-text">
              {section.rows.map((row) => (
                <tr key={row.id} className="align-top *:px-3 *:py-2.5">
                  <th scope="row" className="font-semibold">
                    {row.label}
                  </th>
                  <td className="text-muted-foreground">
                    <span className="font-mono text-ui-xs whitespace-pre-wrap">
                      {row.before}
                    </span>
                    {row.beforeDetail === null ? null : (
                      <div>{row.beforeDetail}</div>
                    )}
                  </td>
                  <td>
                    <span className="font-mono text-ui-xs whitespace-pre-wrap">
                      {row.after}
                    </span>
                    {row.afterDetail === null ? null : (
                      <div className="text-muted-foreground">
                        {row.afterDetail}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      );
    case "lost_skills":
    case "gain":
      return (
        <Card kind={section.kind} title={section.title}>
          <div className="px-3.5 py-3">
            <NameList
              names={section.names}
              limit={5}
              label={
                section.kind === "lost_skills"
                  ? section.title
                  : `Skills · ${section.title}`
              }
            />
          </div>
        </Card>
      );
    default:
      return (
        <Card kind={section.kind} title={section.heading}>
          {section.note === null ? null : (
            <p
              className="px-3.5 py-2 text-muted-foreground"
              data-testid="one-plan-move-offline-note"
            >
              {section.note}
            </p>
          )}
          {section.groups.map((group) => (
            <ReviewGroupRow
              key={group.id}
              group={group}
              section={section.heading}
            />
          ))}
        </Card>
      );
  }
}

function VariableChoice(props: {
  readonly row: MoveReviewReplacedRow;
  readonly computer: string;
  readonly choices: ReviewChoices;
  readonly disabled: boolean;
}): ReactNode {
  const { row, computer, choices, disabled } = props;
  const labelId = useId();
  const modelKey = row.id.startsWith(MODEL_KEY_ROW_PREFIX);
  const selected = choices.ids.has(row.id) ? "keep" : "personal";
  return (
    <div className="flex flex-col gap-2 px-3.5 py-3">
      <span
        id={labelId}
        className={cn("font-semibold", !modelKey && "font-mono")}
      >
        {row.label}
      </span>
      <div
        role="radiogroup"
        aria-labelledby={labelId}
        className="grid gap-2 sm:grid-cols-2"
      >
        {[
          {
            value: "personal",
            label: modelKey ? "Use " + row.after : "Use Personal's",
            text: modelKey ? "Replaces " + computer + "'s key" : row.after,
          },
          {
            value: "keep",
            label: `Keep ${computer}'s`,
            text: modelKey ? "Only on " + computer : row.before,
          },
        ].map((option) => (
          <label
            key={option.value}
            className={cn(
              "flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-3 py-2.5",
              selected === option.value && "border-primary bg-primary/5",
            )}
          >
            <input
              type="radio"
              className="mt-0.5 size-4 shrink-0 accent-primary"
              name={labelId}
              value={option.value}
              checked={selected === option.value}
              disabled={disabled}
              onChange={() => choices.change(row.id, option.value === "keep")}
            />
            <span className="min-w-0">
              {option.label}
              <span
                className={cn(
                  "block text-ui-xs whitespace-pre-wrap text-muted-foreground",
                  !modelKey && "font-mono",
                )}
              >
                {option.text}
              </span>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}

function NameList({
  names,
  limit,
  label,
}: {
  names: readonly string[];
  limit: number;
  label: string;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const list = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    if (expanded) list.current?.focus();
  }, [expanded]);
  if (names.length <= limit) return names.join(", ");
  const action = expanded ? "Show less" : "Show all";
  return (
    <>
      {!expanded && (
        <span>
          {names.slice(0, limit).join(", ")} and {names.length - limit} more
        </span>
      )}
      <ul
        id={id}
        hidden={!expanded}
        aria-label={label}
        // Keep the scroll area reachable on Shift+Tab from Show less.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        ref={list}
        className={cn(
          "max-h-[min(30dvh,14rem)] grid-cols-2 gap-x-3 gap-y-1 overflow-y-auto py-1 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
          expanded && "grid",
        )}
      >
        {expanded
          ? names.map((name, index) => (
              <li key={`${String(index)}:${name}`}>{name}</li>
            ))
          : null}
      </ul>{" "}
      <Button
        type="button"
        variant="link"
        size="inline"
        aria-expanded={expanded}
        aria-controls={id}
        aria-label={`${action} · ${label}`}
        onClick={() => setExpanded(!expanded)}
      >
        {action}
      </Button>
    </>
  );
}

function GroupIcon({ id }: { id: string }): ReactNode {
  switch (id) {
    case "shared:variable":
    case "shared:shell":
      return <TerminalSquare className="size-4" />;
    case "shared:connector":
      return <Plug className="size-4" />;
    case "shared:skill":
      return <Sparkles className="size-4" />;
    default:
      return <HarnessIcon harnessId={id} />;
  }
}

function ReviewGroupRow({
  group,
  section,
}: {
  group: MoveReviewGroup;
  section: string;
}): ReactNode {
  const listLabel = (list: string) =>
    group.title === list
      ? `${list} · ${section}`
      : `${group.title} · ${list} · ${section}`;
  return (
    <div
      data-testid={`move-group-${group.id}`}
      className="grid grid-cols-[auto_1fr] items-start gap-x-2.5 gap-y-1 px-3.5 py-3 select-text sm:grid-cols-[auto_23%_minmax(0,1fr)]"
    >
      <span
        aria-hidden
        className="grid size-6 place-items-center rounded-md border bg-foreground/5 text-ui-xs font-bold"
      >
        <GroupIcon id={group.id} />
      </span>
      <span className="font-semibold">{group.title}</span>
      <ul className="col-start-2 flex flex-col gap-0.5 text-muted-foreground sm:col-start-3">
        {group.lines.map((line, index) => (
          <li key={`${String(index)}:${line}`}>{line}</li>
        ))}
        {group.variables.length > 0 ? (
          <li>
            <NameList
              names={group.variables}
              limit={3}
              label={listLabel("Variables")}
            />
          </li>
        ) : null}
        {group.connectors.length > 0 ? (
          <li>
            {group.title === "Connectors" ? null : "Connectors: "}
            <NameList
              names={group.connectors}
              limit={5}
              label={listLabel("Connectors")}
            />
          </li>
        ) : null}
        {group.models.map((model, index) => (
          <li key={`${String(index)}:${model}`}>{model}</li>
        ))}
      </ul>
    </div>
  );
}
