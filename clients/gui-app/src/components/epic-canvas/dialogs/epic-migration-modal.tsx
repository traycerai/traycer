import { use, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturn } from "@/components/ui/overlay-focus-return";
import { Check } from "lucide-react";
import type { EpicMigrationPhase } from "@traycer/protocol/host/epic/subscribe";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { useBlockingLayerClaim } from "@/components/layout/shell/blocking-layer-claim";
import { createReportIssueContext } from "@/lib/report-issue-context";
import { WAITING_FOR_CONNECTION } from "@/lib/connection-copy";
import { ownValue } from "@/lib/own-value";
import { cn } from "@/lib/utils";
import {
  useEpicMigrationState,
  useEpicRetryMigration,
} from "@/lib/epic-selectors";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { redialHostForRetry } from "@/lib/host/session-connectivity";
import { EpicSessionPresentationContext } from "@/lib/registries/epic-session-registry";
import { LANDING_ROUTE } from "@/lib/routes";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { EpicMigrationSlice } from "@/stores/epics/open-epic/store";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";
import { WAITING_FOR_REMOVAL } from "../migration-wait-copy";
import { useInertEpicShell } from "./use-inert-epic-shell";

const TITLE_RUNNING = "Migrating your task";
const TITLE_ERROR = "Migration didn't finish";
const TITLE_NOT_ALLOWED = "This task needs an update";
const BODY_RUNNING = "This usually takes under a minute.";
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
const BODY_ERROR = "Something interrupted the migration. Your data is safe.";
const BODY_NOT_ALLOWED =
  "This task must be upgraded before it can open, and only an owner or editor can perform the upgrade. Ask an owner or editor to open it once, then try again.";

type StepKey = EpicMigrationPhase;
type StepState = "done" | "active" | "pending";

interface StepDefinition {
  readonly key: StepKey;
  readonly label: string;
}

const STEP_ORDER: ReadonlyArray<StepDefinition> = [
  { key: "prepare", label: "Prepare" },
  { key: "upload", label: "Upload data" },
  { key: "finalize", label: "Finalize" },
];

/**
 * Per-epic migration progress modal. Mounted inside an `EpicSessionProvider`
 * so it reads the per-tab open-epic store directly - multi-tab concurrency
 * is satisfied by the provider scoping, no global registry needed.
 *
 * Lifecycle is driven by `epic.subscribe@1.0` migration frames:
 *
 *   - `migration.status === "idle"`      → render nothing.
 *   - `migration.status === "running"`   → in-pane blocking modal, step
 *     indicator + determinate bar on the active Upload step.
 *   - `migration.status === "error"`     → same in-pane shell, error copy +
 *     Retry / Close buttons. No Retry for a task that is too large.
 *   - `migration.status === "not-allowed"` → same shell, viewer copy + a single
 *     Close-tab button (no Retry: this caller can never perform the migration).
 */
export interface EpicMigrationModalProps {
  readonly tabId: string;
}

export function EpicMigrationModal(props: EpicMigrationModalProps): ReactNode {
  const surfaceRef = useDialogSurfaceRef<HTMLDivElement>(null);
  // Migration frames open and close this, never a trigger, and a Radix dialog
  // gives focus back only to its trigger.
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturn(surfaceRef, undefined);
  const migration = useEpicMigrationState();
  const retryMigration = useEpicRetryMigration();
  const sessionHostId = useEpicSessionHostId();
  const session = use(EpicSessionPresentationContext);
  const navigate = useNavigate();
  const modalRootRef = useRef<HTMLDivElement | null>(null);
  const blocking = migration.status !== "idle";
  useInertEpicShell(modalRootRef, blocking);
  // The containment above is LOCAL - it inerts this epic's shell and nothing
  // else, which is what keeps the rest of the app usable behind a per-tab
  // migration. Document-level recognizers cannot see it, so this says out loud
  // what the `inert` attribute only says to one subtree: a surface the user is
  // required to address is up, and a gesture aimed past it is not theirs to
  // answer. Mounting the primitive with `modal={false}` is what makes this
  // necessary - the barrier every ordinary dialog raises is never raised here.
  useBlockingLayerClaim(blocking);

  if (migration.status === "idle") {
    return null;
  }

  const isRunning = migration.status === "running";

  const handleClose = (): void => {
    // Navigate FIRST, then hide the tab from the strip. If we closed the tab
    // before navigating, this route component and scoped modal could
    // be torn down mid-paint while TanStack-Router still pointed at the
    // `/epics/$epicId/$tabId` route. Navigating first lets the route change
    // commit before the tab leaves the visible header order.
    void navigate({ ...LANDING_ROUTE, replace: true });
    useEpicCanvasStore.getState().closeTab(props.tabId);
  };

  let body: ReactNode;
  if (migration.status === "running") {
    body = <RunningBody migration={migration} onClose={handleClose} />;
  } else if (migration.status === "not-allowed") {
    body = <NotAllowedBody onClose={handleClose} />;
  } else {
    const handleRetry = (): void => {
      // A failed session has ended its connections: only a new one can go on.
      if (session?.kind === "failed") {
        session.retry();
        return;
      }
      if (sessionHostId !== null) redialHostForRetry(sessionHostId);
      retryMigration();
    };
    const failureCode = migration.failureCode ?? "";
    const finalMessage = ownValue(FINAL_FAILURE_MESSAGES, failureCode);
    body = (
      <ErrorBody
        message={
          finalMessage ?? ownValue(FAILURE_MESSAGES, failureCode) ?? BODY_ERROR
        }
        onRetry={finalMessage === undefined ? handleRetry : null}
        onClose={handleClose}
      />
    );
  }

  return (
    <DialogPrimitive.Root open modal={false}>
      <div
        ref={modalRootRef}
        data-testid="epic-migration-layer"
        className="absolute inset-0 isolate z-40"
      >
        <div
          data-slot="dialog-overlay"
          data-testid="epic-migration-overlay"
          // Inside the epic surface, below the title band: the window's
          // overlay inset (`window-chrome.css`) would leave its top uncovered.
          // The joined tab is this surface's own, so it takes the dim too.
          data-overlay-scope="surface"
          // Open while mounted: its fade-in plays, as the tab's dim does.
          data-state="open"
          className="absolute inset-0 bg-black/40 transition-opacity duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0"
        >
          <BackdropDimSource strength="40" />
        </div>
        <DialogPrimitive.Content
          ref={focusReturnRef}
          data-slot="dialog-content"
          data-testid="epic-migration-modal"
          aria-describedby={undefined}
          onEscapeKeyDown={(event) => {
            if (isRunning) event.preventDefault();
          }}
          onPointerDownOutside={(event) => {
            if (isRunning) event.preventDefault();
          }}
          onInteractOutside={(event) => {
            if (isRunning) event.preventDefault();
          }}
          onCloseAutoFocus={returnFocusOnClose}
          className="absolute top-1/2 left-1/2 z-10 flex w-[min(90vw,28rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl bg-background p-6 text-foreground ring-1 ring-foreground/10 shadow-2xl outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {body}
        </DialogPrimitive.Content>
      </div>
    </DialogPrimitive.Root>
  );
}

interface RunningBodyProps {
  readonly migration: EpicMigrationSlice;
  readonly onClose: () => void;
}

// Mount only during work, so time spent waiting never ages the estimate.
function RunningEstimate(): ReactNode {
  const [takesLong, setTakesLong] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setTakesLong(true), RUNNING_LONG_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return takesLong ? BODY_RUNNING_LONG : BODY_RUNNING;
}

function RunningBody(props: RunningBodyProps): ReactNode {
  const activePhase = props.migration.phase;
  let line: ReactNode = <RunningEstimate />;
  if (props.migration.waitingForConnection) line = WAITING_FOR_CONNECTION;
  else if (props.migration.waitingFor === "removal") line = WAITING_FOR_REMOVAL;
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        {TITLE_RUNNING}
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">{line}</p>
      <ol className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/40 p-3">
        {STEP_ORDER.map((step) => (
          <StepRow
            key={step.key}
            step={step}
            state={resolveStepState(step.key, activePhase)}
            chunksDone={props.migration.chunksDone}
            chunksTotal={props.migration.chunksTotal}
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
  readonly step: StepDefinition;
  readonly state: StepState;
  readonly chunksDone: number;
  readonly chunksTotal: number;
}

function StepRow(props: StepRowProps): ReactNode {
  const { step, state, chunksDone, chunksTotal } = props;
  const percent =
    state === "active" && step.key === "upload" && chunksTotal > 0
      ? Math.min(100, Math.round((chunksDone / chunksTotal) * 100))
      : null;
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
          {step.label}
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
  step: StepKey,
  active: EpicMigrationPhase | null,
): StepState {
  if (active === null) {
    return step === "prepare" ? "active" : "pending";
  }
  const stepIndex = STEP_ORDER.findIndex((s) => s.key === step);
  const activeIndex = STEP_ORDER.findIndex((s) => s.key === active);
  if (stepIndex < activeIndex) return "done";
  if (stepIndex === activeIndex) return "active";
  return "pending";
}
