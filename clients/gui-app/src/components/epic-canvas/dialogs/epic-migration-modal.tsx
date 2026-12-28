import { use, useEffect, useState, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { Check } from "lucide-react";
import type { EpicMigrationPhase } from "@traycer/protocol/host/epic/subscribe";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ChoosingLine } from "@/components/chat-choices/choosing-line";
import { ChangeWhenDone } from "@/components/chat-role-change/change-when-done";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import type { BeforeNowSide } from "@/components/migration-lesson/before-now-state";
import type { ShownSide } from "@/components/migration-lesson/before-now-view";
import { MigrationLessonContent } from "@/components/migration-lesson/migration-lesson-window";
import {
  MigrationProgress,
  MigrationWaitContent,
} from "@/components/migration-lesson/migration-wait-content";
import {
  useMigrationLessonWindow,
  type MigrationWaitWindow,
  type WaitList,
} from "@/components/migration-lesson/use-migration-lesson-window";
import {
  MIGRATION_STEPS,
  progressOf,
  STEP_LABELS,
} from "@/components/migration-lesson/wait-progress";
import { WindowPlaces } from "@/components/migration-lesson/window-places";
import { keptWords } from "@/lib/chat-choices/choice-words";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { WAITING_FOR_CONNECTION } from "@/lib/connection-copy";
import { ownValue } from "@/lib/own-value";
import { cn } from "@/lib/utils";
import {
  useEpicMigrationState,
  useEpicRetryMigration,
} from "@/lib/epic-selectors";
import type { CloudChatListAnswer } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { useCloseTabFlow } from "@/components/layout/dialogs/use-close-tab-flow";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import { useLocalUpdateCardDrawn } from "@/stores/host/drawn-door-cover-store";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";
import { WAITING_FOR_REMOVAL } from "../migration-wait-copy";
import { TaskWindowFrame } from "./task-window-frame";

const TITLE_RUNNING = "Migrating your task";
const TITLE_ERROR = "Migration didn't finish";
const TITLE_NOT_ALLOWED = "This task needs an update";
const WAIT_DESCRIPTION =
  "Chats an agent started inside another chat become workers. All others become bots.";
const CAN_CHOOSE = "You can already make any chat a bot, a thread or a worker.";
const BODY_RUNNING =
  "This usually takes under a minute. Your chats still run on the same computers.";
// It does not promise to go on by itself: a task kept only on a computer is
// uploaded while it is open.
const BODY_RUNNING_LONG =
  "This is taking longer than usual. You can work in other tasks meanwhile.";
const RUNNING_LONG_MS = 60_000;
const FAILURE_MESSAGES = {
  SOURCE: "This task couldn't be read.",
  BINDING: "This task changed while it was being updated.",
  OBJECT: "One of this task's files couldn't be loaded.",
  CHAT: "One of this task's conversations couldn't be moved.",
  PUBLISH: "The updated task couldn't be saved.",
};
// Trying again can't open these tasks, so no Retry is offered.
const FINAL_FAILURE_MESSAGES = {
  CONTENT_IN_NEW_TASK:
    "This task can't be opened. Its content is in a new task with the same name.",
  CONTENT_ON_OTHER_COMPUTER:
    "This task can't be opened here. Open it on the computer where it was created.",
  TOO_LARGE:
    "This task is too large to update right now. Nothing is lost, and it still opens in older versions.",
};
const REASON_NOT_KNOWN = "Something interrupted the migration.";
const REASSURANCE = "Your data is safe.";
const BODY_ERROR = `${REASON_NOT_KNOWN} ${REASSURANCE}`;
// Nobody asked the other computer whether it still has the content.
const REASSURANCE_ON_OTHER_COMPUTER: string | null = null;
const BODY_NOT_ALLOWED =
  "This task must be upgraded before it can open, and only an owner or editor can perform the upgrade. Ask an owner or editor to open it once, then try again.";

type StepState = "done" | "active" | "pending";

export interface EpicMigrationModalProps {
  readonly tabId: string;
  /** The server's list of the task's chats, as the task on the screen has it. */
  readonly cloudChats: CloudChatListAnswer;
}

/**
 * Everything the migration shows over a task, in one window: the wait, and the
 * lesson once the task is ready. Mounted inside an `EpicSessionProvider` so it
 * reads the per-tab open-epic store directly - multi-tab concurrency is
 * satisfied by the provider scoping, no global registry needed.
 */
export function EpicMigrationModal(props: EpicMigrationModalProps): ReactNode {
  const { tabId, cloudChats } = props;
  const migration = useEpicMigrationState();
  const big = useMigrationLessonWindow(tabId, migration, cloudChats);
  const wait = big?.shows === "wait" ? big : null;
  const isPhone = useIsMobileViewport();
  // Held here, so that it stays from the wait to the lesson.
  const [side, setSide] = useState<BeforeNowSide>("now");
  const shown: ShownSide = { side, onSideChange: setSide };
  const line = useWaitLine(
    big === null ? migration.status === "running" : wait !== null,
    wait?.connectionIsLost ?? migration.waitingForConnection === true,
    migration.waitingFor,
  );
  // Keep the wait and lesson live, but give the update card the screen and
  // the keyboard. Escape must not dismiss a lesson behind the card.
  if (useLocalUpdateCardDrawn()) return null;
  if (big === null) {
    return (
      <TaskWindowFrame
        tabId={tabId}
        open={migration.status !== "idle"}
        view={null}
        onEscape={null}
        aria-describedby={undefined}
        className="w-[min(90vw,28rem)] gap-4 bg-background p-6 text-foreground"
      >
        <SmallMigration tabId={tabId} migration={migration} line={line} />
      </TaskWindowFrame>
    );
  }
  const isLesson = big.shows === "lesson";
  return (
    <TaskWindowFrame
      tabId={tabId}
      open
      view={big.shows}
      onEscape={isLesson ? big.dismiss : null}
      data-layout="banded"
      data-fills-screen={isPhone || undefined}
      data-mobile-shell-touch-scope={isPhone ? "" : undefined}
      className={cn(
        "group/dialog-content h-184 max-h-[calc(100%-2rem)] w-[min(66rem,calc(100%-2rem))] overflow-x-hidden overflow-y-auto bg-popover text-ui-sm text-popover-foreground",
        isPhone &&
          "inset-0 size-full max-h-none translate-none overscroll-contain rounded-none shadow-none ring-0",
      )}
    >
      <WindowPlaces
        side={side}
        lit={(isLesson ? big.visit : big.list).view.lit}
      >
        {isLesson ? (
          <MigrationLessonContent shown={shown} lesson={big} />
        ) : (
          <BigMigration
            shown={shown}
            tabId={tabId}
            migration={migration}
            line={line}
            wait={wait}
            list={big.list}
          />
        )}
      </WindowPlaces>
    </TaskWindowFrame>
  );
}

interface MigrationProps {
  readonly tabId: string;
  readonly migration: EpicMigrationSlice;
  /** What stands under a wait. */
  readonly line: string;
}

/**
 * The small wait. Its lifecycle is driven by `epic.subscribe@1.0` migration
 * frames:
 *
 *   - `migration.status === "running"`   → step indicator + determinate bar on
 *     the active Upload step.
 *   - `migration.status === "error"`     → error copy + Retry / Close buttons.
 *     No Retry for a task that is too large.
 *   - `migration.status === "not-allowed"` → viewer copy + a single Close-tab
 *     button (no Retry: this caller can never perform the migration).
 */
function SmallMigration(props: MigrationProps): ReactNode {
  const { migration } = props;
  const close = useCloseTask(props.tabId);
  const retry = useRetryMigration();
  if (migration.status === "running") {
    return (
      <RunningBody migration={migration} line={props.line} onClose={close} />
    );
  }
  if (migration.status === "not-allowed") {
    return <NotAllowedBody onClose={close} />;
  }
  const failure = failureOf(migration.failureCode);
  return (
    <ErrorBody
      message={failure.message}
      onRetry={failure.isFinal ? null : retry}
      onClose={close}
    />
  );
}

/** The wait that becomes the lesson, or its failure where `wait` is `null`. */
function BigMigration(
  props: MigrationProps & {
    readonly shown: ShownSide;
    readonly wait: MigrationWaitWindow | null;
    readonly list: WaitList;
  },
): ReactNode {
  const { migration, wait, list } = props;
  const isPhone = useIsMobileViewport();
  const hostId = useEpicSessionHostId();
  const close = useCloseTask(props.tabId);
  const retry = useRetryMigration();
  const kept = keptWords(list.choosing, wait === null);
  const closeButton = (
    <Button type="button" variant="ghost" onClick={close}>
      Close
    </Button>
  );
  if (wait !== null) {
    return (
      <MigrationWaitContent
        shown={props.shown}
        title={TITLE_RUNNING}
        description={
          list.choosing.moment === "now"
            ? `${WAIT_DESCRIPTION} ${CAN_CHOOSE}`
            : WAIT_DESCRIPTION
        }
        list={list}
        nowSlot={
          <ChoosingLine
            whenDone={
              hostId === null ? null : <ChangeWhenDone hostId={hostId} />
            }
            hasFailed={false}
          />
        }
        spoken={null}
        line={kept === null ? props.line : `${props.line} ${kept}`}
      >
        {closeButton}
        <MigrationProgress name={TITLE_RUNNING} progress={wait.progress} />
      </MigrationWaitContent>
    );
  }
  const failure = failureOf(migration.failureCode);
  return (
    <MigrationWaitContent
      shown={props.shown}
      title={TITLE_ERROR}
      description={failure.reason}
      list={list}
      nowSlot={<ChoosingLine whenDone={null} hasFailed />}
      spoken={`${TITLE_ERROR}. ${failure.reason}`}
      line={[failure.reassurance, kept].filter(Boolean).join(" ") || null}
    >
      {closeButton}
      <ReportFailure message={failure.message} />
      {failure.isFinal ? null : (
        <Button
          type="button"
          onClick={retry}
          className={isPhone ? "grow" : undefined}
        >
          Retry
        </Button>
      )}
    </MigrationWaitContent>
  );
}

/** What is said of a failure, in one text and in the two parts of it. */
function failureOf(failureCode: string | undefined): {
  readonly message: string;
  readonly reason: string;
  readonly reassurance: string | null;
  /** Trying again can't help. */
  readonly isFinal: boolean;
} {
  const code = failureCode ?? "";
  const final = ownValue(FINAL_FAILURE_MESSAGES, code);
  const known = final ?? ownValue(FAILURE_MESSAGES, code);
  return {
    message: known ?? BODY_ERROR,
    reason: known ?? REASON_NOT_KNOWN,
    reassurance:
      code === "CONTENT_ON_OTHER_COMPUTER"
        ? REASSURANCE_ON_OTHER_COMPUTER
        : REASSURANCE,
    isFinal: final !== undefined,
  };
}

function useCloseTask(tabId: string): () => void {
  const { requestCloseTab } = useCloseTabFlow();
  return () => {
    // The strip picks a neighbor before closing. Only after the tab is gone
    // can the landing route tell that it needs to open a start page.
    const tab = getHeaderTabs().find(
      (item) => item.kind === "epic" && item.id === tabId,
    );
    if (tab !== undefined) requestCloseTab(tab);
  };
}

function useRetryMigration(): () => void {
  const retryMigration = useEpicRetryMigration();
  const sessionHostId = useEpicSessionHostId();
  const session = use(EpicSessionPresentationContext);
  return () => {
    // A failed session has ended its connections: only a new one can go on.
    if (session?.kind === "failed") {
      session.retry();
      return;
    }
    if (sessionHostId !== null) redialHostForRetry(sessionHostId);
    retryMigration();
  };
}

interface RunningBodyProps {
  readonly migration: EpicMigrationSlice;
  readonly line: string;
  readonly onClose: () => void;
}

/**
 * What stands under a wait, in the small and the big window alike. Only work
 * ages the estimate: time spent waiting for something starts it again.
 */
function useWaitLine(
  waits: boolean,
  connectionIsLost: boolean,
  waitingFor: EpicMigrationSlice["waitingFor"],
): string {
  const [takesLong, setTakesLong] = useState(false);
  const works = waits && !connectionIsLost && waitingFor !== "removal";
  useEffect(() => {
    if (!works) return;
    const timer = window.setTimeout(() => setTakesLong(true), RUNNING_LONG_MS);
    return () => {
      window.clearTimeout(timer);
      setTakesLong(false);
    };
  }, [works]);
  if (connectionIsLost) return WAITING_FOR_CONNECTION;
  if (waitingFor === "removal") return WAITING_FOR_REMOVAL;
  return takesLong ? BODY_RUNNING_LONG : BODY_RUNNING;
}

function RunningBody(props: RunningBodyProps): ReactNode {
  const { migration } = props;
  const progress = progressOf(migration);
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        {TITLE_RUNNING}
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">{props.line}</p>
      {/* muted-fill-ok: weak tint delimited by its own border-border/60 */}
      <ol className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/40 p-3">
        {MIGRATION_STEPS.map((step) => (
          <StepRow
            key={step}
            label={STEP_LABELS[step]}
            state={resolveStepState(step, progress.step)}
            percent={step === progress.step ? progress.percent : null}
          />
        ))}
      </ol>
      {/* Safety-net escape hatch - the escape-key / outside-click handlers
          preventDefault while running so a healthy migration isn't dismissed
          by accident, but if the modal ever ends up stuck (e.g., the host
          stops emitting progress frames or a transport blip after the
          optimistic Retry flip), the user still has a deliberate way out. */}
      <div className="flex justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={props.onClose}
          data-testid="epic-migration-running-close-button"
        >
          Close
        </Button>
      </div>
    </>
  );
}

interface ErrorBodyProps {
  readonly message: string;
  /** Null when trying again can't help. */
  readonly onRetry: (() => void) | null;
  readonly onClose: () => void;
}

function ErrorBody(props: ErrorBodyProps): ReactNode {
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        {TITLE_ERROR}
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">{props.message}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" onClick={props.onClose}>
          Close
        </Button>
        <ReportFailure message={props.message} />
        {props.onRetry !== null && (
          <Button
            type="button"
            onClick={props.onRetry}
            data-testid="epic-migration-retry-button"
          >
            Retry
          </Button>
        )}
      </div>
    </>
  );
}

function ReportFailure(props: { readonly message: string }): ReactNode {
  return (
    <ReportIssueAction
      context={createReportIssueContext({
        title: TITLE_ERROR,
        message: props.message,
        code: null,
        source: "Task migration",
      })}
      presentation="text"
      className={undefined}
    />
  );
}

interface NotAllowedBodyProps {
  readonly onClose: () => void;
}

function NotAllowedBody(props: NotAllowedBodyProps): ReactNode {
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        {TITLE_NOT_ALLOWED}
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">{BODY_NOT_ALLOWED}</p>
      <div className="flex justify-end">
        <Button
          type="button"
          onClick={props.onClose}
          data-testid="epic-migration-not-allowed-close-button"
        >
          Close tab
        </Button>
      </div>
    </>
  );
}

interface StepRowProps {
  readonly label: string;
  readonly state: StepState;
  readonly percent: number | null;
}

function StepRow(props: StepRowProps): ReactNode {
  const { label, state, percent } = props;
  return (
    <li className="flex flex-col gap-1.5">
      <div className="flex items-center gap-3">
        <StepIcon state={state} />
        <span
          className={cn(
            "text-sm",
            state === "pending" ? "text-muted-foreground" : "text-foreground",
          )}
        >
          {label}
        </span>
        {percent !== null && (
          <span className="ml-auto font-mono text-xs text-muted-foreground">
            {percent}%
          </span>
        )}
      </div>
      {percent !== null && (
        <div
          aria-hidden
          className="h-1 w-full overflow-hidden rounded-full bg-foreground/8"
        >
          <div
            className="h-full rounded-full bg-primary transition-all duration-150"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
    </li>
  );
}

interface StepIconProps {
  readonly state: StepState;
}

function StepIcon(props: StepIconProps): ReactNode {
  if (props.state === "done") {
    return (
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary"
      >
        <Check className="size-3" />
      </span>
    );
  }
  if (props.state === "active") {
    return (
      <span
        aria-hidden
        className="flex size-5 shrink-0 items-center justify-center"
      >
        <AgentSpinningDots
          className={undefined}
          testId={undefined}
          variant={undefined}
        />
      </span>
    );
  }
  return (
    <span
      aria-hidden
      className="size-5 shrink-0 rounded-full border border-border/80 bg-transparent"
    />
  );
}

function resolveStepState(
  step: EpicMigrationPhase,
  active: EpicMigrationPhase,
): StepState {
  const stepIndex = MIGRATION_STEPS.indexOf(step);
  const activeIndex = MIGRATION_STEPS.indexOf(active);
  if (stepIndex < activeIndex) return "done";
  if (stepIndex === activeIndex) return "active";
  return "pending";
}
