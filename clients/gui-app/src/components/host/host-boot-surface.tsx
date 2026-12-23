import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { BrandEntrance } from "@/components/auth/brand-entrance";
import { LOCAL_HOST_SLOW_START_THRESHOLD_MS } from "@/components/host/host-provisioning-controller";
import { useBootWaitElapsedMs } from "@/components/host/use-boot-wait";
import { HOST_PROGRESS_IDLE_HEADING } from "@/lib/host/host-progress-copy";
import { usePressStartActivation } from "@/lib/host/press-start-activation";

/**
 * What a launch shows while it waits: the animated Traycer mark, and nothing
 * else.
 *
 * A launch crosses three React trees that each draw this - the runtime
 * fallback, the gate's attach and auth-restore covers, and the window
 * narrator's cold start - so every wait looks the same and a hand-off between
 * them is invisible.
 *
 * `Open settings` appears once the wait has lasted
 * {@link LOCAL_HOST_SLOW_START_THRESHOLD_MS}, or as soon as there is a retry to
 * offer. It must never be removed: the gate frame's header has no navigation
 * and runtime startup can fail without reporting it, so on a stuck launch it is
 * the only route on screen to the page that fixes it. The timer is this
 * surface's own because no other clock covers every phase: the local host's
 * slow stage says nothing about a remote target or about the phases before the
 * host is known.
 */
export function HostBootSurface(props: {
  readonly testId: string;
  /** `null` until a retry could change anything. */
  readonly onRetry: (() => void) | null;
  readonly retryPending: boolean;
  readonly onOpenSettings: () => void;
}): ReactNode {
  const waitedMs = useBootWaitElapsedMs();
  const remainingMs = LOCAL_HOST_SLOW_START_THRESHOLD_MS - waitedMs;
  const [overdue, setOverdue] = useState(remainingMs <= 0);
  useEffect(() => {
    if (overdue) return;
    const timer = setTimeout(() => {
      setOverdue(true);
    }, remainingMs);
    return () => {
      clearTimeout(timer);
    };
  }, [overdue, remainingMs]);
  // Resumes the mark's arrival where the previous surface left it.
  const arrivalStyle: CSSProperties &
    Record<"--brand-arrival-elapsed", string> = {
    "--brand-arrival-elapsed": `${String(Math.round(waitedMs))}ms`,
  };
  return (
    <div
      data-testid={props.testId}
      style={arrivalStyle}
      className="flex flex-col items-center gap-6"
    >
      <div role="status">
        <span className="sr-only">{HOST_PROGRESS_IDLE_HEADING}</span>
        <BrandEntrance size="boot">
          <p
            aria-hidden
            className="brand-entrance-copy font-heading text-title-xs font-medium tracking-tight text-foreground"
          >
            traycer
          </p>
        </BrandEntrance>
      </div>
      {/* The row keeps its height while empty, so the mark does not move when
          the controls appear. */}
      <div className="pointer-events-auto flex h-6 items-center gap-4">
        {props.onRetry === null ? null : (
          <button
            type="button"
            onClick={props.onRetry}
            disabled={props.retryPending}
            data-testid="host-boot-retry"
            className="text-ui-xs text-muted-foreground hover:text-foreground disabled:opacity-50"
          >
            Retry
          </button>
        )}
        {overdue || props.onRetry !== null ? (
          <BootOpenSettingsButton onOpenSettings={props.onOpenSettings} />
        ) : null}
      </div>
    </div>
  );
}

/**
 * Activates on PRESS, not on click: this button's own surface is replaced
 * mid-launch, and a press whose element is removed before release produces no
 * click event at all. See `usePressStartActivation`.
 */
function BootOpenSettingsButton(props: {
  readonly onOpenSettings: () => void;
}): ReactNode {
  const activation = usePressStartActivation(props.onOpenSettings);
  return (
    <button
      type="button"
      {...activation}
      data-testid="host-boot-open-settings"
      className="text-ui-xs text-muted-foreground hover:text-foreground"
    >
      Open settings
    </button>
  );
}
