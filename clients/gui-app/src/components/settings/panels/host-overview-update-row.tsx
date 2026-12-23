/**
 * Docs: see ../SETTINGS.md (Overview ▸ Updates).
 */
import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useSettingsDensity } from "@/providers/settings-density-context";

const ACTION_LABEL = {
  download: "Download",
  restart: "Restart",
  finish: "Finish update",
};

interface UpdateRowAction {
  readonly kind: keyof typeof ACTION_LABEL;
  readonly pending: boolean;
  readonly onClick: (() => void) | null;
}

export type UpdateRowSnapshot = {
  readonly title: string;
  readonly subject: "app" | "computer" | "sandbox";
  readonly currentVersion: string;
  readonly latestVersion: string | null;
  readonly installBlockedReason: string | null;
} & (
  | { readonly status: "available" | "ready"; readonly action: UpdateRowAction }
  | {
      readonly status: "downloading";
      readonly downloadProgress: number | null;
      readonly action: UpdateRowAction;
    }
  | {
      readonly status: "error";
      readonly errorMessage: string | null;
      readonly action: UpdateRowAction | null;
    }
);

export function HostOverviewUpdateRow(snapshot: UpdateRowSnapshot): ReactNode {
  const rowRef = useRef<HTMLDivElement>(null);
  const compact = useSettingsDensity() === "compact";
  // Read when it is called, not when it is made: by the time the whole row is
  // being removed its ref is already empty, and then nothing is moved.
  const focusRow = useCallback(() => {
    rowRef.current?.focus();
  }, []);
  const view = updateRowCopy(snapshot);
  const testId =
    snapshot.subject === "app"
      ? "host-overview-desktop-app"
      : "host-overview-machine-update";

  return (
    // Focusable from code only: where the focus goes when the control it was
    // on is withdrawn (see `UpdateRowActionButton`).
    <div
      ref={rowRef}
      role="group"
      aria-label={snapshot.title}
      tabIndex={-1}
      className={cn(
        "flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/60 bg-card/40 outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
        compact ? "px-4 py-2.5" : "px-5 py-3.5",
      )}
      data-testid={`${testId}-row`}
    >
      <div className="min-w-0 flex-1">
        <p className="text-ui-sm font-medium text-foreground">
          {snapshot.title}
        </p>
        <p
          className="text-ui-xs text-foreground"
          data-testid={`${testId}-state`}
        >
          {view.state}
        </p>
        <p className="text-ui-xs text-muted-foreground">{view.detail}</p>
        {/* STANDING, and empty when quiet: a polite region is announced when
            its content changes, not when it is inserted already filled, so
            it has to be here before the download or the restart begins. The
            button's own change (it goes `aria-disabled`, its dots hide
            themselves) announces nothing. */}
        <span
          role="status"
          className="sr-only"
          data-testid={`${testId}-status`}
        >
          {view.announcement}
        </span>
      </div>
      {snapshot.action === null ? null : (
        <UpdateRowActionButton
          action={snapshot.action}
          blocked={snapshot.installBlockedReason !== null}
          testId={testId}
          onWithdrawnWithFocus={focusRow}
        />
      )}
    </div>
  );
}

/**
 * The row's one control. It is ONE button from the update being found to the
 * restart: Download, the same button waiting while the download runs, then
 * Restart. Taking it away for the download would drop the focus of whoever
 * just pressed it out of the row, with nothing announcing that anything
 * started.
 *
 * While it waits it is `aria-disabled`, not `disabled`. Chromium moves the
 * focus to the document the moment a focused button becomes `disabled`, and
 * does not give it back when the button is enabled again (measured in the
 * app's engine, Chrome 148; jsdom keeps it, so a test cannot see this). An
 * `aria-disabled` button keeps the focus, so whoever pressed Download is
 * still on the button when it becomes Restart. Native `disabled` is kept for
 * the blocked install, which nobody can have just pressed.
 *
 * It still goes away when the update does (a download or an install that
 * fails, a candidate withdrawn). If it holds the focus at that moment the row
 * takes it, so the keyboard position stays on the state that replaced it
 * instead of falling back to the document.
 */
function UpdateRowActionButton(props: {
  readonly action: UpdateRowAction;
  readonly blocked: boolean;
  readonly testId: string;
  readonly onWithdrawnWithFocus: () => void;
}): ReactNode {
  const { action, testId, onWithdrawnWithFocus } = props;
  const buttonRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = buttonRef.current;
    // A layout effect's cleanup runs before the button leaves the document,
    // so it can still be asked whether it holds the focus.
    return () => {
      if (button !== null && document.activeElement === button) {
        onWithdrawnWithFocus();
      }
    };
  }, [onWithdrawnWithFocus]);

  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="default"
      size="sm"
      disabled={props.blocked || (!action.pending && action.onClick === null)}
      aria-disabled={action.pending ? true : undefined}
      className="aria-disabled:cursor-default aria-disabled:opacity-50"
      data-testid={`${testId}-action`}
      onClick={action.pending ? undefined : (action.onClick ?? undefined)}
    >
      <span className="inline-flex items-center gap-1.5">
        <span>{ACTION_LABEL[action.kind]}</span>
        {action.pending ? (
          <AgentSpinningDots
            className={undefined}
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </span>
    </Button>
  );
}

function updateRowCopy(snapshot: UpdateRowSnapshot): {
  readonly state: string;
  readonly detail: string;
  readonly announcement: string;
} {
  const runningLine = `This ${snapshot.subject} is on v${snapshot.currentVersion}.`;
  const version =
    snapshot.latestVersion === null ? "Update" : `v${snapshot.latestVersion}`;
  if (snapshot.status === "error" && snapshot.action === null) {
    return {
      state: "Update failed",
      detail: snapshot.errorMessage ?? runningLine,
      announcement: "",
    };
  }
  switch (snapshot.status) {
    case "available":
      return {
        state: `${version} available`,
        detail: snapshot.installBlockedReason ?? runningLine,
        announcement: "",
      };
    case "downloading":
      return {
        state:
          snapshot.downloadProgress === null
            ? "Downloading"
            : `Downloading ${snapshot.downloadProgress}%`,
        detail: runningLine,
        announcement: "Downloading the update",
      };
  }
  // Guidance can outlive the download it belongs to. Only a ready
  // snapshot identifies the version that is on disk.
  const state =
    snapshot.status === "ready" ? `${version} ready` : "Update not finished";
  const manualStep = snapshot.action?.kind === "finish";
  const instruction = manualStep
    ? "Finishing the update needs a manual step."
    : "Restart it to install the update.";
  const readyAnnouncement = manualStep ? `${state}. ${instruction}` : state;
  return {
    state,
    detail: snapshot.installBlockedReason ?? `${runningLine} ${instruction}`,
    announcement: snapshot.action?.pending
      ? "Restarting to install the update"
      : readyAnnouncement,
  };
}
