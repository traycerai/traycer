import { moveSteps } from "@/lib/task-move/task-move-questions";
import { OfflineQuestion, SizeQuestion } from "./task-move-questions";
import { cn } from "@/lib/utils";
import { useId, type ReactNode } from "react";
import { Info, LockKeyhole, Plug } from "lucide-react";
import { ConnectorMarkBox } from "@/components/settings/environment/connector-mark";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useSampledNowWhen } from "@/lib/relative-time";
import { onlyViewerBots, teamPlace } from "@/lib/task-move/task-move-overview";
import type { MoveFacts } from "@/lib/task-move/task-move-facts";
import { requestTimeLeftLabel } from "@/lib/task-move/task-move-progress";
import {
  MoveRoute,
  MoveStrip,
  TaskMoveFrame,
  type TaskMoveRoute,
} from "./task-move-frame";
import { MoveComparison } from "./task-move-comparison";
import { ReviewRows, type ReviewActions } from "./task-move-review";
import { useSavedCopies } from "./use-saved-copies";
import { MoveWarnings, PermanentWarning } from "./task-move-warnings";
export { LabelledControl } from "./task-move-review-row";

export type TaskMoveReviewMode =
  | {
      readonly kind: "direct";
      readonly teamName: string;
      readonly source: TaskMoveRoute["from"];
    }
  | {
      readonly kind: "accept";
      readonly fromTeamName: string | null | undefined;
      readonly selfRequest: boolean;
      readonly askedBy: string | null;
      readonly expiresAt: number | null;
      readonly retryPersonal: (() => void) | null;
      readonly declining: boolean;
      readonly onDecline: () => void;
    };

interface TaskMoveOverviewProps {
  readonly taskTitle: string;
  readonly taskId: string;
  readonly mode: TaskMoveReviewMode;
  readonly overview: MoveFacts | null;
  readonly computerError: string | null;
  readonly rechecking: boolean;
  readonly starting: boolean;
  readonly resumedCopies?: ReadonlySet<string>;
  readonly previewPending: boolean;
  readonly polling: boolean;
  readonly reviewError: string | null;
  readonly setupOpen: boolean;
  readonly actions: ReviewActions;
}

function isBusy({ mode, starting }: TaskMoveOverviewProps) {
  return starting || (mode.kind === "accept" && mode.declining);
}

export function TaskMoveOverviewView(props: TaskMoveOverviewProps): ReactNode {
  const { overview, actions, mode, rechecking } = props;
  const route = reviewRoute(mode);
  const busy = isBusy(props);
  const step = overview ? moveSteps(overview) : null;
  const noteId = useId();
  const subtitle = (
    <>
      <MoveRoute {...route} />
      {step?.label ? (
        <span aria-live="polite" className="ml-2 shrink-0 border-l pl-4">
          {step.label}
        </span>
      ) : null}
    </>
  );
  const back = step?.back;
  const goBack = back ? () => actions.onChoices(back) : null;
  if (step && step.kind !== "review" && overview) {
    const next = step.next;
    return (
      <TaskMoveFrame
        key={step.kind}
        title={`Move “${props.taskTitle}”`}
        subtitle={subtitle}
        bodyTestId={`task-move-${step.kind}`}
        warnings={
          step.kind === "size"
            ? {
                id: noteId,
                content: <SizeNote facts={overview} />,
              }
            : null
        }
        strip={null}
        footer={
          <>
            <PreviousAction
              mode={mode}
              busy={busy}
              back={goBack}
              onCancel={actions.onCancel}
            />
            <Button
              type="button"
              disabled={!next || busy || rechecking}
              onClick={next ? () => actions.onChoices(next) : undefined}
            >
              Continue
            </Button>
          </>
        }
      >
        <ReviewDescription mode={mode} />
        {step.kind === "size" ? (
          <SizeQuestion
            selection={step.selection}
            taskId={props.taskId}
            team={overview.teamName}
            onChoices={actions.onChoices}
          />
        ) : (
          step.computers.map((computer) => (
            <OfflineQuestion
              key={computer.hostId}
              taskId={props.taskId}
              computer={computer}
              team={overview.teamName}
              onChoices={actions.onChoices}
              rechecking={rechecking}
              locked={busy}
              onCheckAgain={actions.onCheckAgain}
            />
          ))
        )}
      </TaskMoveFrame>
    );
  }
  return (
    <Review
      {...props}
      subtitle={subtitle}
      busy={busy}
      route={route}
      back={goBack}
    />
  );
}

function SizeNote({ facts }: { readonly facts: MoveFacts }): ReactNode {
  return (
    <p className="flex items-start gap-2 pb-5">
      <Info aria-hidden className="mt-0.5 size-3.75 shrink-0" />
      <span>
        A bot takes all its chats along.{" "}
        {onlyViewerBots(facts) &&
          `Bots that stay become private to you: ${facts.teamName} can’t see them.`}
      </span>
    </p>
  );
}

function Review(
  props: TaskMoveOverviewProps & {
    readonly subtitle: ReactNode;
    readonly busy: boolean;
    readonly route: TaskMoveRoute;
    readonly back: (() => void) | null;
  },
): ReactNode {
  const { overview, actions, mode, rechecking, computerError } = props;
  const { route, busy, subtitle } = props;
  const retry = mode.kind === "accept" ? mode.retryPersonal : null;
  const checking = !overview && !retry;
  const saved = useSavedCopies(overview, props.resumedCopies);
  const stripId = useId();
  const warningsId = useId();
  const warnings = overview ? (
    <MoveWarnings
      facts={overview}
      reviewError={props.reviewError}
      computerError={computerError}
      saved={saved}
      locked={busy}
      rechecking={rechecking}
      onCheckAgain={actions.onCheckAgain}
    />
  ) : null;

  const noteId = useId();
  const disabled = [
    busy,
    rechecking,
    retry,
    computerError,
    !overview?.ready.plan,
    props.previewPending,
    props.reviewError,
    !saved.confirmed,
  ].some(Boolean);
  return (
    <TaskMoveFrame
      title={`Move “${props.taskTitle}”`}
      subtitle={subtitle}
      bodyTestId="task-move-overview"
      warnings={warnings ? { id: warningsId, content: warnings } : null}
      strip={
        <MoveStrip
          testId="task-move-choices-left"
          id={stripId}
          pinned={!!overview}
        >
          {checking ? (
            <span
              className="flex items-center gap-2"
              data-testid="task-move-checking"
            >
              <Info aria-hidden className="size-3.75 shrink-0" />
              Checking what would change…
            </span>
          ) : null}
          {overview ? <PermanentWarning facts={overview} /> : null}
        </MoveStrip>
      }
      footer={
        <ReviewFooter
          back={props.back}
          mode={mode}
          actions={actions}
          busy={busy}
          starting={props.starting}
          guarded={disabled || props.polling}
          overview={overview}
          disabled={disabled}
          description={`${overview ? warningsId + " " : ""}${stripId} ${noteId}`}
        />
      }
    >
      <ReviewDescription mode={mode} />
      {retry ? (
        <div className="flex items-center justify-between gap-3">
          <p role="alert">Couldn’t load your personal computers.</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={retry}
          >
            Try again
          </Button>
        </div>
      ) : (
        <>
          <MoveComparison
            facts={overview}
            route={route}
            noteId={noteId}
            error={computerError}
            locked={busy}
            onPickTarget={actions.onPickTarget}
          />
          {overview ? (
            <ReviewRows
              confirmedCopies={saved.checked}
              facts={overview}
              actions={actions}
              taskId={props.taskId}
              setupOpen={props.setupOpen}
              locked={busy}
              rechecking={rechecking}
            />
          ) : (
            <div aria-hidden className="divide-y rounded-[0.625rem] border">
              {["w-[62%]", "w-[48%]", "w-[54%]"].map((width) => (
                <div key={width} className="px-3.5 py-3">
                  <Skeleton className={cn("my-1.25 h-2.5", width)} />
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </TaskMoveFrame>
  );
}
function ReviewDescription({
  mode,
}: {
  readonly mode: TaskMoveReviewMode;
}): ReactNode {
  const request = mode.kind === "accept" && !mode.selfRequest ? mode : null;
  const now = useSampledNowWhen(request !== null && request.expiresAt !== null);
  return (
    <DialogDescription className="sr-only">
      {request?.askedBy ? `Asked by ${request.askedBy}. ` : null}
      {request ? requestTimeLeftLabel(request.expiresAt, now) : null} Review
      what changes before moving this task.
    </DialogDescription>
  );
}

export function DeclineMove({
  mode,
  busy,
  hasNextAction,
}: {
  readonly hasNextAction: boolean;
  readonly mode: Extract<TaskMoveReviewMode, { kind: "accept" }>;
  readonly busy: boolean;
}): ReactNode {
  return (
    <Button
      type="button"
      variant={mode.selfRequest && !hasNextAction ? "secondary" : "ghost"}
      disabled={busy}
      onClick={mode.onDecline}
      data-testid="task-move-decline"
    >
      {mode.declining ? (
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      ) : null}
      {mode.selfRequest ? "Cancel" : "Decline"}
    </Button>
  );
}

function PreviousAction({
  mode,
  busy,
  back,
  onCancel,
}: {
  readonly mode: TaskMoveReviewMode;
  readonly busy: boolean;
  readonly back: (() => void) | null;
  readonly onCancel: () => void;
}): ReactNode {
  if (mode.kind === "accept" && !back)
    return <DeclineMove mode={mode} busy={busy} hasNextAction />;
  return (
    <Button
      type="button"
      variant="ghost"
      disabled={busy}
      onClick={back ?? onCancel}
    >
      {back ? "Back" : "Cancel"}
    </Button>
  );
}

function ReviewFooter(
  props: Pick<
    TaskMoveOverviewProps,
    "mode" | "actions" | "overview" | "starting"
  > & {
    readonly back: (() => void) | null;
    readonly disabled: boolean;
    readonly guarded: boolean;
    readonly busy: boolean;
    readonly description: string;
  },
): ReactNode {
  const { mode, actions, busy, overview, disabled } = props;
  return (
    <>
      <PreviousAction
        mode={mode}
        busy={busy}
        back={props.back}
        onCancel={actions.onCancel}
      />
      {overview === null && mode.kind === "direct" ? null : (
        <Button
          type="button"
          disabled={disabled}
          aria-disabled={props.guarded}
          aria-describedby={props.description}
          className={mode.kind === "direct" ? "min-w-0" : undefined}
          aria-busy={props.starting}
          onClick={props.guarded ? undefined : actions.onStart}
          data-testid="task-move-start"
        >
          {props.starting ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : null}
          {mode.kind === "accept" ? (
            <span>
              {mode.selfRequest ? "Move to Personal" : "Accept and move"}
            </span>
          ) : (
            <span className="inline-flex min-w-0 whitespace-pre">
              {"Move to "}
              <span className="truncate">{mode.teamName}</span>
            </span>
          )}
        </Button>
      )}
    </>
  );
}

export function TaskMoveReviewRoute({
  mode,
}: {
  readonly mode: TaskMoveReviewMode;
}): ReactNode {
  return <MoveRoute {...reviewRoute(mode)} />;
}

function reviewRoute(mode: TaskMoveReviewMode): TaskMoveRoute {
  const personal = { kind: "personal", name: "Personal" } as const;
  if (mode.kind === "accept") {
    return {
      from: teamPlace(mode.fromTeamName),
      to: personal,
    };
  }
  return {
    from: mode.source,
    to: { kind: "team", name: mode.teamName },
  };
}

export function SetupMarkBox(props: {
  readonly catalogueId: string | null;
  readonly fallbackName: string;
  readonly kind: "secret" | "connector";
}): ReactNode {
  if (props.kind === "secret") {
    return (
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-foreground/6 text-muted-foreground"
      >
        <LockKeyhole className="size-4" />
      </span>
    );
  }
  const initial = props.fallbackName.trim().slice(0, 1).toUpperCase();
  const fallback =
    initial.length > 0 ? (
      <span className="text-ui-xs font-semibold">{initial}</span>
    ) : (
      <Plug className="size-4" />
    );
  return (
    <ConnectorMarkBox
      id={props.catalogueId}
      className="size-8 rounded-md text-muted-foreground"
      fallback={fallback}
    />
  );
}
