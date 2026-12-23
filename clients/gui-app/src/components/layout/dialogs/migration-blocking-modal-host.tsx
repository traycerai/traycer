import { useSignOutConfirmStore } from "@/stores/auth/sign-out-confirm-store";
import { useMemo, type ReactNode } from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { useDialogSurfaceRef } from "@/components/ui/dialog-surfaces";
import { useOverlayFocusReturn } from "@/components/ui/overlay-focus-return";
import { ReportIssueAction } from "@/components/report-issue/report-issue-action";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { createReportIssueContext } from "@/lib/report-issue-context";
import {
  epicsSeen,
  migrationModalRun,
  MIGRATION_RUN_IDLE,
  taskChainsSeen,
  useMigrationRunStore,
  type MigrationRunState,
} from "@/stores/migration/migration-run-store";
import { BackdropDimSource } from "@/components/ui/backdrop-dim-source";

const MIGRATION_PROGRESS_LABEL = "Migrating tasks";

/**
 * ONE modal for the whole app, whichever machine raised it: it blocks the app
 * while a migration runs, so a second host migrating at the same time is not a
 * second modal. `migrationModalRun` picks whose progress it shows - a live
 * migration first, then a failure nobody has acknowledged.
 */
export function MigrationBlockingModalHost(): ReactNode {
  const surfaceRef = useDialogSurfaceRef<HTMLDivElement>(null);
  // A migration opens this, never a trigger, so a modal Radix dialog would
  // leave focus on the body when it ends.
  const { ref: focusReturnRef, onCloseAutoFocus: returnFocusOnClose } =
    useOverlayFocusReturn(surfaceRef, undefined);
  const signOutQuestionOpen = useSignOutConfirmStore((state) => state.open);
  const runs = useMigrationRunStore((s) => s.runs);
  const remoteRunning = useMigrationRunStore((s) => s.remoteRunning);
  const reset = useMigrationRunStore((s) => s.reset);
  const entry = useMemo(() => migrationModalRun(runs), [runs]);

  const status = entry?.run.status ?? "idle";
  const isErrorAck = status === "error";
  const isRunning = status === "running" || remoteRunning;
  const open = isRunning || isErrorAck;

  if (!open || signOutQuestionOpen) {
    return null;
  }

  return (
    <DialogPrimitive.Root open modal>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          data-slot="dialog-overlay"
          data-testid="migration-blocking-overlay"
          className="fixed inset-0 isolate z-60 bg-black/40 transition-opacity duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0"
        >
          <BackdropDimSource strength="40" />
        </DialogPrimitive.Overlay>
        <DialogPrimitive.Content
          ref={focusReturnRef}
          data-slot="dialog-content"
          data-testid="migration-blocking-modal"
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
          // Safe centre on both axes, not the viewport's halfway marks: this
          // frame is portalled and `fixed`, so it centres over the status-bar
          // strip and the landscape sensor housing too unless it is told where
          // the app's part of the screen is.
          className="fixed top-safe-center-y left-safe-center-x z-60 flex w-[min(90vw,28rem,var(--safe-area-width))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-xl bg-background p-6 text-foreground ring-1 ring-foreground/10 shadow-2xl outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95"
        >
          {isRunning ? (
            <RunningBody
              status={status}
              totals={entry?.run.totals ?? null}
              counts={entry?.run.counts ?? MIGRATION_RUN_IDLE.counts}
              isRemote={status !== "running" && remoteRunning}
            />
          ) : (
            <ErrorBody
              finalSuccess={entry?.run.finalSuccess ?? null}
              // Acknowledges the failure this modal is showing, and only it:
              // another host's run is not this button's to retire.
              onAcknowledge={() => {
                if (entry !== null) reset(entry.hostId);
              }}
            />
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

interface RunningBodyProps {
  readonly status: MigrationRunState["status"];
  readonly totals: MigrationRunState["totals"];
  readonly counts: MigrationRunState["counts"];
  readonly isRemote: boolean;
}

function RunningBody(props: RunningBodyProps): ReactNode {
  const { status, totals, counts, isRemote } = props;
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        {MIGRATION_PROGRESS_LABEL}
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">
        {isRemote
          ? "A migration is running in another window. Please wait - it will finish shortly."
          : "Moving your local tasks to the cloud. Please don't close the app."}
      </p>
      <div className="flex items-center gap-3 rounded-md border border-border/60 bg-muted/40 px-3 py-2">
        <AgentSpinningDots
          className={undefined}
          testId="migration-blocking-spinner"
          variant={undefined}
        />
        <span className="text-sm font-mono">
          {progressLabel(status, totals, counts)}
        </span>
      </div>
    </>
  );
}

interface ErrorBodyProps {
  readonly finalSuccess: boolean | null;
  readonly onAcknowledge: () => void;
}

function ErrorBody(props: ErrorBodyProps): ReactNode {
  const { finalSuccess, onAcknowledge } = props;
  const message =
    finalSuccess === false
      ? "Migration finished with some incomplete items. You can re-attempt later from Settings."
      : "Migration connection was interrupted. The host-side state is preserved - re-open settings to retry.";
  return (
    <>
      <DialogPrimitive.Title
        data-slot="dialog-title"
        className="font-heading text-lg leading-none font-medium"
      >
        Migration interrupted
      </DialogPrimitive.Title>
      <p className="text-sm text-muted-foreground">{message}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <ReportIssueAction
          context={createReportIssueContext({
            title: "Migration interrupted",
            message: "The migration did not finish.",
            code: null,
            source: "Data migration",
          })}
          presentation="text"
          className={undefined}
        />
        <Button type="button" onClick={onAcknowledge}>
          Dismiss
        </Button>
      </div>
    </>
  );
}

function progressLabel(
  status: MigrationRunState["status"],
  totals: MigrationRunState["totals"],
  counts: MigrationRunState["counts"],
): string {
  if (status !== "running") {
    return "Waiting for live progress…";
  }
  if (totals === null) {
    return "Counting items…";
  }
  return `Legacy task chains ${taskChainsSeen(counts)}/${totals.totalTaskChains}, tasks ${epicsSeen(counts)}/${totals.totalLocalEpics}`;
}
